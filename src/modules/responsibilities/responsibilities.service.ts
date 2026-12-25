import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, type EntityManager, In, Not, Repository } from 'typeorm';

import { Role } from '../../common/enums/role.enum';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { assertRootSuperAdmin } from '../../common/utils/root-admin.util';
import { Crime } from '../applications/crimes/crime.entity';
import { CrimeMethod } from '../applications/crimes/methods/crime-method.entity';
import { Auth } from '../auth/auth.entity';
import { NotificationsService } from '../notifications/notifications.service';
import { User } from '../users/user.entity';
import type { BulkResponsibilitiesDto } from './dto/responsibility.dto';
import {
  ENTITY_LABELS,
  formatSum,
  RESPONSIBILITY_ENTITY_TYPES,
  type ResponsibilityEntityType,
  type ResponsibilityInput,
  responsibilityKey,
  type ResponsibilitySource,
} from './responsibility.types';
import { RECORD_TABLES } from './responsibility-match.util';
import { UserResponsibility } from './user-responsibility.entity';

export interface ResponsibilityView {
  entity_type: ResponsibilityEntityType;
  criterion: UserResponsibility['criterion'];
  crime_method_id: string | null;
  crime_id: string | null;
  min_amount: number | null;
  source: ResponsibilitySource;
  /** Ko'rsatish uchun tayyor nom: "Usul: Fishing" */
  label: string;
}

interface ChangeSet {
  added: ResponsibilityView[];
  removed: ResponsibilityView[];
}

const MAX_LISTED = 15;

@Injectable()
export class ResponsibilitiesService {
  private readonly logger = new Logger(ResponsibilitiesService.name);

  constructor(
    @InjectRepository(UserResponsibility)
    private readonly repo: Repository<UserResponsibility>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    @InjectRepository(Auth)
    private readonly authRepo: Repository<Auth>,
    private readonly dataSource: DataSource,
    private readonly notifications: NotificationsService,
  ) {}

  // ===== O'qish =====

  async getForAuth(authId: string): Promise<{ items: ResponsibilityView[] }> {
    const user = await this.userRepo.findOne({ where: { auth_id: authId }, select: { id: true } });
    return { items: user ? await this.load(this.repo.manager, user.id) : [] };
  }

  async getForUser(currentUser: JwtAccessPayload, authId: string) {
    await assertRootSuperAdmin(this.authRepo, currentUser);
    const user = await this.requireUser(authId);
    return { items: await this.load(this.repo.manager, user.id) };
  }

  /** Usul/modda bo'yicha mas'ullar, egasizlari va 30 kunlik yuklama (admin jadvali) */
  async getOverview(currentUser: JwtAccessPayload) {
    await assertRootSuperAdmin(this.authRepo, currentUser);
    const [users, assignments, ...counts] = await Promise.all([
      this.dataSource.query<Array<Record<string, unknown>>>(
        `SELECT a.id, a.username, a.role::text AS role, u.first_name, u.last_name,
                (SELECT COUNT(*)::int FROM user_assigned_districts d WHERE d.user_id = u.id) AS districts_count
         FROM users u JOIN auth a ON a.id = u.auth_id
         ORDER BY u.last_name NULLS LAST, u.first_name NULLS LAST, a.username`,
      ),
      this.dataSource.query<Array<Record<string, unknown>>>(
        `SELECT u.auth_id AS user_id, r.entity_type, r.criterion, r.crime_method_id, r.crime_id,
                r.min_amount::float8 AS min_amount, r.source
         FROM user_responsibilities r JOIN users u ON u.id = r.user_id`,
      ),
      ...RESPONSIBILITY_ENTITY_TYPES.map((kind) =>
        this.dataSource.query<Array<Record<string, unknown>>>(
          `SELECT '${kind}' AS entity_type, crime_method_id, crime_id, COUNT(*)::int AS count
             FROM ${RECORD_TABLES[kind]}
             WHERE is_deleted = false AND created_at >= now() - interval '30 days'
             GROUP BY crime_method_id, crime_id`,
        ),
      ),
    ]);
    return { users, assignments, counts: counts.flat() };
  }

  // ===== Hodimning o'zi =====

  /**
   * Hodim o'z mas'uliyatini to'liq ro'yxat sifatida saqlaydi. Admin belgilagani olib tashlansa va
   * tasdiqlanmagan bo'lsa — 409 (o'zgaradiganlar ro'yxati bilan), hech narsa saqlanmaydi.
   */
  async saveMine(authId: string, items: ResponsibilityInput[], confirmed: boolean) {
    const user = await this.requireUser(authId);
    const change = await this.replace(user.id, items, 'SELF', user.id, (diff) => {
      const locked = diff.removed.filter((r) => r.source === 'ADMIN');
      if (locked.length > 0 && !confirmed) {
        throw new ConflictException({
          code: 'ADMIN_RESPONSIBILITY',
          message: 'Bu mas’uliyatlarni admin sizga belgilagan',
          items: locked,
        });
      }
    });

    if (change.removed.some((r) => r.source === 'ADMIN')) {
      await this.notifyAdmins(user, change);
    }
    return this.getForAuth(authId);
  }

  // ===== Admin =====

  async saveForUser(currentUser: JwtAccessPayload, authId: string, items: ResponsibilityInput[]) {
    await assertRootSuperAdmin(this.authRepo, currentUser);
    const [actor, user] = await Promise.all([
      this.requireUser(currentUser.sub),
      this.requireUser(authId),
    ]);
    const change = await this.replace(user.id, items, 'ADMIN', actor.id);
    if (user.id !== actor.id) await this.notifyAssignee(user, change);
    return { items: await this.load(this.repo.manager, user.id) };
  }

  /**
   * Eski `assigned_crime_method_ids` maydoni (hodim oynasi): murojaatlar bo'yicha usullarni almashtiradi,
   * boshqa mas'uliyatlarga tegmaydi.
   */
  async replaceApplicationMethods(
    authId: string,
    methodIds: string[],
    actorAuthId: string,
    source: ResponsibilitySource,
  ): Promise<void> {
    const user = await this.requireUser(authId);
    const current = await this.load(this.repo.manager, user.id);
    const others = current.filter(
      (r) => !(r.entity_type === 'APPLICATION' && r.criterion === 'CRIME_METHOD'),
    );
    const methods = methodIds.map((id) => ({
      entity_type: 'APPLICATION' as const,
      criterion: 'CRIME_METHOD' as const,
      crime_method_id: id,
    }));
    const items = [...others, ...methods];
    if (source === 'SELF') {
      await this.saveMine(authId, items, false);
      return;
    }
    const actor = await this.requireUser(actorAuthId);
    const change = await this.replace(user.id, items, 'ADMIN', actor.id);
    if (user.id !== actor.id) await this.notifyAssignee(user, change);
  }

  async bulk(currentUser: JwtAccessPayload, dto: BulkResponsibilitiesDto) {
    await assertRootSuperAdmin(this.authRepo, currentUser);
    const actor = await this.requireUser(currentUser.sub);
    const authIds = [...new Set(dto.user_ids)];
    const users = await this.userRepo.find({ where: { auth_id: In(authIds) } });
    if (users.length !== authIds.length) throw new NotFoundException('Ayrim hodimlar topilmadi');

    const keys = new Set(dto.items.map(responsibilityKey));
    // Summa chegarasi har tur uchun bitta: yangisi eskisini almashtiradi
    const amountKinds = new Set(
      dto.items.filter((i) => i.criterion === 'MIN_AMOUNT').map((i) => i.entity_type),
    );
    let changedUsers = 0;
    for (const user of users) {
      const change = await this.replace(
        user.id,
        (current) => {
          const rest = current.filter(
            (r) =>
              !keys.has(responsibilityKey(r)) &&
              !(
                dto.action === 'add' &&
                r.criterion === 'MIN_AMOUNT' &&
                amountKinds.has(r.entity_type)
              ),
          );
          return dto.action === 'add' ? [...rest, ...dto.items] : rest;
        },
        'ADMIN',
        actor.id,
      );
      if (change.added.length + change.removed.length === 0) continue;
      changedUsers++;
      if (user.id !== actor.id) await this.notifyAssignee(user, change);
    }
    return { changed_users: changedUsers };
  }

  // ===== Ichki =====

  private async requireUser(authId: string): Promise<User> {
    const user = await this.userRepo.findOne({ where: { auth_id: authId } });
    if (!user) throw new NotFoundException('Hodim topilmadi');
    return user;
  }

  private async load(manager: EntityManager, userId: string): Promise<ResponsibilityView[]> {
    const rows = await manager.getRepository(UserResponsibility).find({
      where: { user_id: userId },
      relations: { crime_method: true, crime: true },
      order: { entity_type: 'ASC', criterion: 'ASC', created_at: 'ASC' },
    });
    return rows.map((r) => this.toView(r));
  }

  private toView(r: UserResponsibility): ResponsibilityView {
    const label =
      r.criterion === 'CRIME_METHOD'
        ? `Usul: ${r.crime_method?.name ?? '—'}`
        : r.criterion === 'CRIME'
          ? `Modda: ${r.crime?.article || r.crime?.title || '—'}`
          : r.criterion === 'MIN_AMOUNT'
            ? `Zarar ${formatSum(Number(r.min_amount))} va undan yuqori`
            : 'Takroriy murojaat yoki karta';
    return {
      entity_type: r.entity_type,
      criterion: r.criterion,
      crime_method_id: r.crime_method_id,
      crime_id: r.crime_id,
      min_amount: r.min_amount === null ? null : Number(r.min_amount),
      source: r.source,
      label,
    };
  }

  /**
   * Ro'yxatni to'liq almashtiradi (faqat farq yoziladi): o'zgarmagan qatorlar o'z manbasini
   * (admin / o'zi) saqlab qoladi. `guard` farqni yozishdan oldin tekshiradi.
   */
  private async replace(
    userId: string,
    next: ResponsibilityInput[] | ((current: ResponsibilityView[]) => ResponsibilityInput[]),
    source: ResponsibilitySource,
    actorId: string,
    guard?: (change: ChangeSet) => void,
  ): Promise<ChangeSet> {
    return this.dataSource.transaction(async (manager) => {
      // Bir hodimga bir vaqtda ikki joydan yozilsa, navbat bilan bajariladi
      await manager.query(`SELECT id FROM users WHERE id = $1 FOR UPDATE`, [userId]);
      const repo = manager.getRepository(UserResponsibility);
      const before = await this.load(manager, userId);
      const items = typeof next === 'function' ? next(before) : next;

      const wanted = new Map(items.map((i) => [responsibilityKey(i), i]));
      const amounts = [...wanted.values()].filter((i) => i.criterion === 'MIN_AMOUNT');
      if (new Set(amounts.map((i) => i.entity_type)).size !== amounts.length) {
        throw new BadRequestException('Har bir bo‘lim uchun faqat bitta zarar chegarasi bo‘ladi');
      }
      const existingKeys = new Set(before.map(responsibilityKey));
      const toAdd = [...wanted.entries()].filter(([k]) => !existingKeys.has(k)).map(([, i]) => i);
      const removed = before.filter((r) => !wanted.has(responsibilityKey(r)));
      await this.assertReferences(manager, toAdd);
      guard?.({ added: [], removed });

      if (removed.length > 0) {
        const removedKeys = new Set(removed.map(responsibilityKey));
        const rows = await repo.find({ where: { user_id: userId } });
        await repo.remove(rows.filter((r) => removedKeys.has(responsibilityKey(r))));
      }
      if (toAdd.length > 0) {
        await repo.save(
          toAdd.map((i) =>
            repo.create({
              user_id: userId,
              entity_type: i.entity_type,
              criterion: i.criterion,
              crime_method_id: i.criterion === 'CRIME_METHOD' ? i.crime_method_id : null,
              crime_id: i.criterion === 'CRIME' ? i.crime_id : null,
              min_amount: i.criterion === 'MIN_AMOUNT' ? i.min_amount : null,
              source,
              assigned_by_id: actorId,
            }),
          ),
        );
      }
      const addedKeys = new Set(toAdd.map(responsibilityKey));
      const after = toAdd.length > 0 ? await this.load(manager, userId) : [];
      return { added: after.filter((r) => addedKeys.has(responsibilityKey(r))), removed };
    });
  }

  private async assertReferences(manager: EntityManager, items: ResponsibilityInput[]) {
    const methodIds = [
      ...new Set(items.flatMap((i) => (i.criterion === 'CRIME_METHOD' && i.crime_method_id) || [])),
    ];
    const crimeIds = [
      ...new Set(items.flatMap((i) => (i.criterion === 'CRIME' && i.crime_id) || [])),
    ];
    const [methods, crimes] = await Promise.all([
      methodIds.length
        ? manager.getRepository(CrimeMethod).countBy({ id: In(methodIds), is_active: true })
        : 0,
      crimeIds.length ? manager.getRepository(Crime).countBy({ id: In(crimeIds) }) : 0,
    ]);
    if (methods !== methodIds.length || crimes !== crimeIds.length) {
      throw new BadRequestException(
        'Tanlangan jinoyat usuli yoki moddasi ma’lumotnomada yo‘q (sahifani yangilang)',
      );
    }
  }

  private describe(change: ChangeSet): string {
    const lines: string[] = [];
    for (const kind of RESPONSIBILITY_ENTITY_TYPES) {
      const section = (title: string, list: ResponsibilityView[]) => {
        const own = list.filter((r) => r.entity_type === kind);
        if (own.length === 0) return;
        const shown = own.slice(0, MAX_LISTED).map((r) => r.label);
        if (own.length > MAX_LISTED) shown.push(`yana ${own.length - MAX_LISTED} ta`);
        lines.push(`${ENTITY_LABELS[kind]} — ${title}: ${shown.join('; ')}`);
      };
      section('olib tashlandi', change.removed);
      section('qo‘shildi', change.added);
    }
    return lines.join('\n');
  }

  /** Bildirishnoma xatosi saqlangan mas'uliyatni bekor qilmaydi */
  private async notifyAdmins(user: User, change: ChangeSet): Promise<void> {
    try {
      const name = [user.last_name, user.first_name].filter(Boolean).join(' ') || 'Hodim';
      const admins = await this.userRepo.find({
        where: { auth: { role: Role.SUPER_ADMIN }, id: Not(user.id) },
        relations: { auth: true },
      });
      for (const admin of admins) {
        await this.notifications.notifyUser(admin, {
          type: 'RESPONSIBILITY_CHANGED',
          priority: 'WARNING',
          title: `${name} siz belgilagan mas’uliyatni o‘zgartirdi`.slice(0, 255),
          message: this.describe(change),
          link_url: '/responsibilities',
          metadata: { user_id: user.auth_id },
        });
      }
    } catch (err) {
      this.logger.warn(`Adminga mas'uliyat xabari yuborilmadi: ${(err as Error).message}`);
    }
  }

  private async notifyAssignee(user: User, change: ChangeSet): Promise<void> {
    if (change.added.length + change.removed.length === 0) return;
    try {
      await this.notifications.notifyUser(user, {
        type: 'RESPONSIBILITY_ASSIGNED',
        priority: 'WARNING',
        title: 'Admin mas’uliyatingizni belgiladi',
        message: this.describe(change),
        link_url: '/profile?tab=notifications',
      });
    } catch (err) {
      this.logger.warn(`Hodimga mas'uliyat xabari yuborilmadi: ${(err as Error).message}`);
    }
  }
}

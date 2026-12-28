import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { isUUID } from 'class-validator';
import { ILike, In, Repository, type SelectQueryBuilder } from 'typeorm';

import { Role } from '../../common/enums/role.enum';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import {
  assertDistrictAccess,
  getAllowedDistrictIds,
  isDistrictScopedRole,
} from '../../common/utils/district-scope.util';
import { escapeLikePattern } from '../../common/utils/normalization.util';
import { recordSoftDeleteBatch } from '../audit/audit-change.helper';
import { IntelligenceSyncService } from '../intelligence/intelligence-sync.service';
import { SlaQueueService } from '../notifications/sla-queue.service';
import { User } from '../users/user.entity';
import { Application } from './application.entity';
import { ApplicationStatusHistory } from './application-status-history.entity';
import { ApplicationsChainService } from './applications-chain.service';
import {
  ALLOWED_ROW_COLORS,
  type ApplicationRowColor,
  ApplicationsRealtimeService,
} from './applications-realtime.service';
import { ApplicationsRelationsService } from './applications-relations.service';
import type { BulkUpdateStatusDto } from './dto/bulk-update-status.dto';
import type { BulkApplicationSelectionDto } from './dto/update-row-color.dto';
import { ApplicationRowColorItem } from './row-colors/application-row-color.entity';
import { ApplicationStatus, ApplicationStatusCategory } from './statuses/application-status.entity';

export interface BulkFilterQueryBuilderFn {
  (
    params: Record<string, string | number | undefined>,
    currentUser?: JwtAccessPayload,
  ): Promise<{
    qb: SelectQueryBuilder<Application>;
    allowedDistrictIds: string[] | null;
  }>;
}

export interface BulkTargetAppRow {
  id: string;
  district_id: string | null;
  created_by_id: string | null;
  parent_application_id: string | null;
  root_application_id: string | null;
}

@Injectable()
export class ApplicationsBulkService {
  private readonly logger = new Logger(ApplicationsBulkService.name);

  constructor(
    @InjectRepository(Application)
    private readonly applicationRepo: Repository<Application>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly intelligenceSync: IntelligenceSyncService,
    private readonly slaQueueService: SlaQueueService,
    private readonly relationsService: ApplicationsRelationsService,
    private readonly realtimeService: ApplicationsRealtimeService,
    private readonly chainService: ApplicationsChainService,
    @Optional()
    @InjectRepository(ApplicationRowColorItem)
    private readonly rowColorRepo?: Repository<ApplicationRowColorItem>,
  ) {}

  async normalizeRowColor(raw?: string | null): Promise<ApplicationRowColor | null> {
    if (raw === null || raw === undefined) return null;
    const trimmed = String(raw).trim().toLowerCase();
    if (!trimmed) return null;

    if (this.rowColorRepo) {
      const found = await this.rowColorRepo.findOne({
        where: { code: ILike(escapeLikePattern(trimmed)), is_active: true },
      });
      if (found) return found.code;
      throw new BadRequestException(`Noto'g'ri yoki nofaol rang kodi: ${trimmed}`);
    }

    if (!(ALLOWED_ROW_COLORS as readonly string[]).includes(trimmed)) {
      throw new BadRequestException(
        `Noto'g'ri rang qiymati. Ruxsat etilgan ranglar: ${ALLOWED_ROW_COLORS.join(', ')}`,
      );
    }
    return trimmed;
  }

  async resolveActorDisplayName(currentUser?: JwtAccessPayload): Promise<string | null> {
    if (!currentUser) return null;
    const user = await this.userRepo.findOne({
      where: { auth_id: currentUser.sub },
      select: { id: true, first_name: true, last_name: true },
    });
    const full = [user?.last_name, user?.first_name].filter(Boolean).join(' ').trim();
    return full || currentUser.username || null;
  }

  async updateRowColor(
    id: string,
    rawColor: string | null | undefined,
    currentUser?: JwtAccessPayload,
  ): Promise<{
    id: string;
    row_color: ApplicationRowColor | null;
    row_color_by: string | null;
    row_color_updated_at: string | null;
  }> {
    if (currentUser?.role === Role.BOSS) {
      throw new ForbiddenException(
        "Rahbar (Boss) hisobi faqat ma'lumotlarni ko'rish (read-only) rejimida ishlaydi",
      );
    }

    const color = await this.normalizeRowColor(rawColor);

    const app = await this.applicationRepo.findOne({
      where: { id, is_deleted: false },
      select: { id: true, district_id: true },
    });
    if (!app) {
      throw new NotFoundException(`Ariza (ID: ${id}) topilmadi`);
    }

    if (currentUser && isDistrictScopedRole(currentUser.role)) {
      const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
      assertDistrictAccess(
        allowedDistrictIds,
        app.district_id,
        "Siz faqat o'zingizga biriktirilgan tuman(lar) arizalarini belgilashingiz mumkin",
      );
    }

    const actorName = await this.resolveActorDisplayName(currentUser);
    const now = color ? new Date() : null;
    const actorBy = color ? actorName : null;

    await this.applicationRepo.update(id, {
      row_color: color,
      row_color_by: actorBy,
      row_color_updated_at: now,
    });

    const updatedAtIso = now ? now.toISOString() : null;
    this.realtimeService.broadcastRowColorUpdate({
      type: 'row_color_updated',
      items: [
        {
          id: app.id,
          district_id: app.district_id ?? null,
          row_color: color,
          row_color_by: actorBy,
          row_color_updated_at: updatedAtIso,
        },
      ],
      actor_auth_id: currentUser?.sub ?? null,
      actor_name: actorName,
    });

    return {
      id: app.id,
      row_color: color,
      row_color_by: actorBy,
      row_color_updated_at: updatedAtIso,
    };
  }

  async resolveBulkTargetApps(
    input: string[] | BulkApplicationSelectionDto,
    buildFilterQuery: BulkFilterQueryBuilderFn,
    currentUser?: JwtAccessPayload,
  ): Promise<BulkTargetAppRow[]> {
    const payload: BulkApplicationSelectionDto = Array.isArray(input)
      ? { mode: 'ids', ids: input }
      : input;
    const mode = payload.mode || 'ids';

    if (mode === 'filter') {
      const filters = (payload.filters || {}) as Record<string, string | number | undefined>;
      const relationsFilter =
        typeof filters.relations_filter === 'string' ? filters.relations_filter : undefined;
      const excludedSet = new Set(
        (payload.excluded_ids || []).filter((id) => typeof id === 'string' && isUUID(id)),
      );

      const { qb, allowedDistrictIds } = await buildFilterQuery(
        {
          search: typeof filters.search === 'string' ? filters.search : undefined,
          status: typeof filters.status === 'string' ? filters.status : undefined,
          status_id: typeof filters.status_id === 'string' ? filters.status_id : undefined,
          district_id: typeof filters.district_id === 'string' ? filters.district_id : undefined,
          crime_id: typeof filters.crime_id === 'string' ? filters.crime_id : undefined,
          crime_method_id:
            typeof filters.crime_method_id === 'string' ? filters.crime_method_id : undefined,
          application_number:
            typeof filters.application_number === 'string' ? filters.application_number : undefined,
          citizen_name: typeof filters.citizen_name === 'string' ? filters.citizen_name : undefined,
          card_number: typeof filters.card_number === 'string' ? filters.card_number : undefined,
          phone_number: typeof filters.phone_number === 'string' ? filters.phone_number : undefined,
          description: typeof filters.description === 'string' ? filters.description : undefined,
          date: typeof filters.date === 'string' ? filters.date : undefined,
          date_from: typeof filters.date_from === 'string' ? filters.date_from : undefined,
          date_to: typeof filters.date_to === 'string' ? filters.date_to : undefined,
          min_amount: filters.min_amount,
          max_amount: filters.max_amount,
          sla_filter: typeof filters.sla_filter === 'string' ? filters.sla_filter : undefined,
          repeat_type: typeof filters.repeat_type === 'string' ? filters.repeat_type : undefined,
          awareness_status_id:
            typeof filters.awareness_status_id === 'string'
              ? filters.awareness_status_id
              : undefined,
          external_system_id:
            typeof filters.external_system_id === 'string' ? filters.external_system_id : undefined,
          external_system_status:
            typeof filters.external_system_status === 'string'
              ? filters.external_system_status
              : undefined,
          missing_external_system_id:
            typeof filters.missing_external_system_id === 'string'
              ? filters.missing_external_system_id
              : undefined,
          row_color: typeof filters.row_color === 'string' ? filters.row_color : undefined,
          has_criminal_case:
            typeof filters.has_criminal_case === 'string' ? filters.has_criminal_case : undefined,
          informed: typeof filters.informed === 'string' ? filters.informed : undefined,
          mine: typeof filters.mine === 'string' ? filters.mine : undefined,
          // Tur tekshiruvi filtrning o'zida: noto'g'ri qiymat jimgina "hammasi" bo'lib qolmaydi
          quality_issue: filters.quality_issue,
        },
        currentUser,
      );

      // OOM oldini olish: faqat minimal ustunlarni tanlaymiz (50,000 ta to'liq graf gidratsiyasisiz)
      const matchedRows = await qb
        .select([
          'app.id',
          'app.district_id',
          'app.created_by_id',
          'app.parent_application_id',
          'app.root_application_id',
          'app.citizen_id',
          'app.card_id',
          'app.transfer_id',
        ])
        .getMany();

      let candidateRows = matchedRows.filter((a) => !excludedSet.has(a.id));

      if (
        candidateRows.length > 0 &&
        (relationsFilter === 'with_relations' ||
          relationsFilter === 'fraud_card' ||
          relationsFilter === 'fraud_clue' ||
          relationsFilter === 'cross_role')
      ) {
        const BATCH = 500;
        const filteredByRelations: Application[] = [];
        for (let i = 0; i < candidateRows.length; i += BATCH) {
          const batch = candidateRows.slice(i, i + BATCH);
          await this.relationsService.attachRelationsSummaries(batch, allowedDistrictIds);
          for (const item of batch) {
            const rs = item.relations_summary;
            if (!rs) continue;
            if (
              (relationsFilter === 'with_relations' &&
                (rs.total > 0 || (rs.detected_crimes_count || 0) > 0)) ||
              (relationsFilter === 'fraud_card' && (rs.cards > 0 || rs.has_fraud_card_link)) ||
              (relationsFilter === 'fraud_clue' && (rs.suspects || 0) > 0) ||
              (relationsFilter === 'cross_role' && Boolean(rs.has_cross_role_collision))
            ) {
              filteredByRelations.push(item);
            }
          }
        }
        candidateRows = filteredByRelations;
      }

      return candidateRows.map((a) => ({
        id: a.id,
        district_id: a.district_id ?? null,
        created_by_id: a.created_by_id ?? null,
        parent_application_id: a.parent_application_id ?? null,
        root_application_id: a.root_application_id ?? null,
      }));
    }

    const uniqueIds = Array.from(new Set((payload.ids || []).filter((id) => isUUID(id))));
    if (uniqueIds.length === 0) {
      throw new BadRequestException('Kamida bitta ariza tanlanishi shart');
    }

    const apps = await this.applicationRepo.find({
      where: { id: In(uniqueIds), is_deleted: false },
      select: {
        id: true,
        district_id: true,
        created_by_id: true,
        parent_application_id: true,
        root_application_id: true,
      },
    });

    if (currentUser && isDistrictScopedRole(currentUser.role)) {
      const allowedDistrictIds = (await getAllowedDistrictIds(this.userRepo, currentUser)) ?? [];
      const scoped = apps.filter(
        (a) => a.district_id !== null && allowedDistrictIds.includes(a.district_id),
      );
      if (scoped.length === 0) {
        throw new ForbiddenException(
          "Siz faqat o'zingizga biriktirilgan tuman(lar) arizalarini boshqarishingiz mumkin",
        );
      }
      return scoped.map((a) => ({
        id: a.id,
        district_id: a.district_id ?? null,
        created_by_id: a.created_by_id ?? null,
        parent_application_id: a.parent_application_id ?? null,
        root_application_id: a.root_application_id ?? null,
      }));
    }

    return apps.map((a) => ({
      id: a.id,
      district_id: a.district_id ?? null,
      created_by_id: a.created_by_id ?? null,
      parent_application_id: a.parent_application_id ?? null,
      root_application_id: a.root_application_id ?? null,
    }));
  }

  async bulkRemove(
    input: string[] | BulkApplicationSelectionDto,
    buildFilterQuery: BulkFilterQueryBuilderFn,
    currentUser?: JwtAccessPayload,
  ): Promise<{ success: boolean; affected: number }> {
    if (currentUser?.role === Role.BOSS || currentUser?.role === Role.USER) {
      throw new ForbiddenException(
        "Ushbu foydalanuvchi hisobi faqat ma'lumotlarni ko'rish (read-only) rejimida ishlaydi",
      );
    }

    const selectionMode = Array.isArray(input) ? 'ids' : input.mode || 'ids';
    const targetApps = await this.resolveBulkTargetApps(input, buildFilterQuery, currentUser);
    if (targetApps.length === 0) {
      return { success: true, affected: 0 };
    }

    const actor = currentUser
      ? await this.userRepo.findOne({ where: { auth_id: currentUser.sub } })
      : null;

    let authorizedApps = targetApps;
    if (currentUser && currentUser.role !== Role.SUPER_ADMIN && currentUser.role !== Role.ADMIN) {
      const currentUserId = actor?.id;
      authorizedApps = targetApps.filter(
        (a) =>
          Boolean(a.created_by_id) && Boolean(currentUserId) && a.created_by_id === currentUserId,
      );
      if (
        authorizedApps.length === 0 ||
        (selectionMode === 'ids' && authorizedApps.length !== targetApps.length)
      ) {
        throw new ForbiddenException("Faqat o'zingiz yaratgan arizalarni o'chira olasiz");
      }
    }

    const now = new Date();
    const targetIds = authorizedApps.map((a) => a.id);
    const CHUNK = 1000;
    for (let i = 0; i < targetIds.length; i += CHUNK) {
      const chunk = targetIds.slice(i, i + CHUNK);
      await this.applicationRepo
        .createQueryBuilder()
        .update(Application)
        .set({
          is_deleted: true,
          deleted_at: now,
          deleted_by_id: actor?.id || null,
        })
        .where('id IN (:...chunk)', { chunk })
        .execute();
    }
    // QueryBuilder subscriberni chetlab o'tadi: har bir arizaga alohida SOFT_DELETE yozuvi
    await recordSoftDeleteBatch(
      this.applicationRepo.manager,
      'application',
      targetIds.map((id) => ({ id })),
    );

    // Zanjir yaxlitligi, 360° intelligence bog'lanishlari va SLA joblarini tozalash
    for (const deletedApp of authorizedApps) {
      await this.chainService.detachDeletedApplicationFromChain(deletedApp as Application);
      await this.intelligenceSync.syncApplicationById(deletedApp.id);
      void this.slaQueueService.cancelForApplication(deletedApp.id);
    }

    return { success: true, affected: targetIds.length };
  }

  /**
   * Tanlangan arizalar holatini bitta tranzaksiyada o'zgartiradi. Har bir arizada yakka tahrirdagi
   * (`ApplicationsService.update`) bilan bir xil iz qoladi; muddat o'zgarmaydi.
   */
  async bulkUpdateStatus(
    dto: BulkUpdateStatusDto,
    currentUser?: JwtAccessPayload,
  ): Promise<{ updated: number; skipped: number }> {
    if (currentUser?.role === Role.BOSS) {
      throw new ForbiddenException(
        "Rahbar (Boss) hisobi faqat ma'lumotlarni ko'rish (read-only) rejimida ishlaydi",
      );
    }
    const officerDistrictIds =
      currentUser && isDistrictScopedRole(currentUser.role)
        ? ((await getAllowedDistrictIds(this.userRepo, currentUser)) ?? [])
        : null;
    const actor = currentUser
      ? await this.userRepo.findOne({ where: { auth_id: currentUser.sub } })
      : null;
    const note = dto.note?.trim() || null;

    const changed = await this.applicationRepo.manager.transaction(async (manager) => {
      const statusRepo = manager.getRepository(ApplicationStatus);
      const appRepo = manager.getRepository(Application);
      const historyRepo = manager.getRepository(ApplicationStatusHistory);

      const target = await statusRepo.findOne({ where: { id: dto.status_id } });
      if (!target) {
        throw new BadRequestException(`Tanlangan ariza statusi (ID: ${dto.status_id}) topilmadi`);
      }
      if (target.requires_decision || target.requires_rejection_reason) {
        throw new BadRequestException(
          `«${target.name}» holati qaror yoki rad etish sababini talab qiladi — uni har bir arizada alohida o'zgartiring`,
        );
      }
      if (target.category === ApplicationStatusCategory.EXTENDED) {
        throw new BadRequestException(
          `«${target.name}» holati yangi muddatni talab qiladi — muddatni har bir arizada alohida uzaytiring`,
        );
      }

      const apps = await appRepo.find({
        where: { id: In(dto.ids), is_deleted: false },
        lock: { mode: 'pessimistic_write' },
      });
      if (apps.length !== dto.ids.length) {
        throw new NotFoundException(
          `${dto.ids.length - apps.length} ta ariza topilmadi yoki o'chirilgan`,
        );
      }
      if (officerDistrictIds !== null) {
        for (const app of apps) {
          assertDistrictAccess(
            officerDistrictIds,
            app.district_id,
            "Siz faqat o'zingizga biriktirilgan tuman(lar) arizalarini tahrirlashingiz mumkin",
          );
        }
      }

      const pending = apps.filter((a) => a.status_id !== target.id);
      if (pending.length === 0) return [];

      const oldStatusIds = [...new Set(pending.flatMap((a) => a.status_id ?? []))];
      const oldNames = new Map(
        (oldStatusIds.length > 0
          ? await statusRepo.find({ where: { id: In(oldStatusIds) } })
          : []
        ).map((s) => [s.id, s.name]),
      );
      const isClosed = target.category === ApplicationStatusCategory.CLOSED;
      const now = new Date();

      const result: Array<{ id: string; deadlineMs: number | undefined }> = [];
      for (const app of pending) {
        const fromStatusId = app.status_id;
        const fromStatusName = (fromStatusId && oldNames.get(fromStatusId)) || app.status || null;
        app.status_id = target.id;
        app.status = target.code || target.name;
        app.closed_at = isClosed ? app.closed_at || now : null;
        // `save` — audit subscriber o'zgarishni shu tranzaksiyada jurnalga yozadi
        await appRepo.save(app);
        await historyRepo.save(
          historyRepo.create({
            application_id: app.id,
            action: isClosed ? 'CLOSED' : 'STATUS_CHANGED',
            from_status_id: fromStatusId,
            from_status_name: fromStatusName,
            to_status_id: target.id,
            to_status_name: target.name,
            old_deadline_at: app.deadline_at,
            new_deadline_at: app.deadline_at,
            decision_number: app.decision_number,
            decision_date: app.decision_date,
            note: note || app.decision_note || null,
            changed_by_id: actor?.id || null,
          }),
        );
        result.push({ id: app.id, deadlineMs: app.deadline_at?.getTime() });
      }
      return result;
    });

    for (const { id, deadlineMs } of changed) {
      void this.slaQueueService.scheduleForApplication(id, undefined, undefined, deadlineMs);
    }
    // 200 tagacha ariza: hodim kutib qolmasligi uchun bog'liqliklar fonda, ketma-ket yangilanadi
    void this.syncInBackground(changed.map((c) => c.id));

    return { updated: changed.length, skipped: dto.ids.length - changed.length };
  }

  private async syncInBackground(ids: string[]): Promise<void> {
    for (const id of ids) {
      try {
        await this.intelligenceSync.syncApplicationById(id);
      } catch (err) {
        this.logger.warn(`Bog'liqliklarni yangilab bo'lmadi (${id}): ${String(err)}`);
      }
    }
  }

  async bulkUpdateRowColor(
    input: string[] | BulkApplicationSelectionDto,
    rawColor: string | null | undefined,
    buildFilterQuery: BulkFilterQueryBuilderFn,
    currentUser?: JwtAccessPayload,
  ): Promise<{
    updatedCount: number;
    items: Array<{
      id: string;
      row_color: ApplicationRowColor | null;
      row_color_by: string | null;
      row_color_updated_at: string | null;
    }>;
  }> {
    if (currentUser?.role === Role.BOSS) {
      throw new ForbiddenException(
        "Rahbar (Boss) hisobi faqat ma'lumotlarni ko'rish (read-only) rejimida ishlaydi",
      );
    }

    const color = await this.normalizeRowColor(rawColor);
    const targetApps = await this.resolveBulkTargetApps(input, buildFilterQuery, currentUser);

    if (targetApps.length === 0) {
      throw new NotFoundException('Tanlangan arizalar topilmadi');
    }

    const actorName = await this.resolveActorDisplayName(currentUser);
    const now = color ? new Date() : null;
    const actorBy = color ? actorName : null;
    const updatedAtIso = now ? now.toISOString() : null;

    const targetIds = targetApps.map((a) => a.id);
    const CHUNK = 1000;
    for (let i = 0; i < targetIds.length; i += CHUNK) {
      const chunk = targetIds.slice(i, i + CHUNK);
      await this.applicationRepo.update(
        { id: In(chunk) },
        {
          row_color: color,
          row_color_by: actorBy,
          row_color_updated_at: now,
        },
      );
    }

    const broadcastItems = targetApps.slice(0, 500).map((app) => ({
      id: app.id,
      district_id: app.district_id ?? null,
      row_color: color,
      row_color_by: actorBy,
      row_color_updated_at: updatedAtIso,
    }));
    this.realtimeService.broadcastRowColorUpdate({
      type: 'row_color_updated',
      items: broadcastItems,
      actor_auth_id: currentUser?.sub ?? null,
      actor_name: actorName,
    });

    return {
      updatedCount: targetApps.length,
      items: targetApps.slice(0, 500).map((app) => ({
        id: app.id,
        row_color: color,
        row_color_by: actorBy,
        row_color_updated_at: updatedAtIso,
      })),
    };
  }
}

import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { Brackets, type EntityManager, In, Repository } from 'typeorm';

import { Role } from '../../common/enums/role.enum';
import type { PaginatedResult } from '../../common/interfaces/pagination.interface';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import {
  buildDualScriptLikeParam,
  normalizeForDualScriptSearch,
  sqlDualScriptLike,
} from '../../common/utils/dual-script-search.util';
import { escapeLikePattern } from '../../common/utils/normalization.util';
import { Region } from '../applications/regions/region.entity';
import { SuspectFieldConfig } from '../applications/suspect-fields/suspect-field-config.entity';
import { User } from '../users/user.entity';
import type { ListWatchNotesQueryDto, SaveWatchNoteDto } from './dto/watch-note.dto';
import { WatchNote } from './entities/watch-note.entity';
import { WatchNoteItem } from './entities/watch-note-item.entity';
import { WatchObject } from './entities/watch-object.entity';
import { type NoteMatchView, WatchMatchService } from './watch-match.service';
import {
  BUILTIN_WATCH_TYPES,
  TEXT_ONLY_TYPES,
  type WatchRelation,
  type WatchRole,
} from './watch-note.types';
import { normalizeWatchValue } from './watch-value.util';

export interface WatchNoteItemView {
  id: string;
  parent_id: string | null;
  type: string;
  value: string;
  role: WatchRole | null;
  relation: WatchRelation;
  amount: number | null;
  currency: string | null;
  transferred_on: string | null;
}

export interface WatchNoteSummary {
  id: string;
  reason: string;
  region_id: string | null;
  region_name: string | null;
  case_number: string | null;
  created_at: Date;
  author_name: string | null;
  can_edit: boolean;
  items_count: number;
  root: WatchNoteItemView | null;
  /** Qidiruv asosiy izda emas, ulangan izda topilgan bo'lsa */
  matched: WatchNoteItemView | null;
}

export interface WatchNoteDetail extends Omit<
  WatchNoteSummary,
  'items_count' | 'root' | 'matched'
> {
  items: WatchNoteItemView[];
  /** Shu izlar uchragan yozuvlarimiz */
  matches: NoteMatchView[];
  matches_total: number;
}

interface Actor {
  userId: string | null;
  isAdmin: boolean;
}

function toItemView(i: WatchNoteItem): WatchNoteItemView {
  return {
    id: i.id,
    parent_id: i.parent_id,
    type: i.type,
    value: i.value,
    role: i.role,
    relation: i.relation,
    amount: i.amount,
    currency: i.currency,
    transferred_on: i.transferred_on,
  };
}

@Injectable()
export class WatchNotesService {
  constructor(
    @InjectRepository(WatchNote)
    private readonly noteRepo: Repository<WatchNote>,
    @InjectRepository(WatchNoteItem)
    private readonly itemRepo: Repository<WatchNoteItem>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly matches: WatchMatchService,
  ) {}

  private async actorOf(user: JwtAccessPayload): Promise<Actor> {
    const row = await this.userRepo.findOne({
      where: { auth_id: user.sub },
      select: { id: true },
    });
    return {
      userId: row?.id ?? null,
      isAdmin: user.role === Role.SUPER_ADMIN || user.role === Role.ADMIN,
    };
  }

  private canEdit(note: WatchNote, actor: Actor): boolean {
    return actor.isAdmin || (actor.userId !== null && note.created_by_id === actor.userId);
  }

  private head(note: WatchNote, actor: Actor) {
    const u = note.created_by;
    return {
      id: note.id,
      reason: note.reason,
      region_id: note.region_id,
      region_name: note.region?.name ?? null,
      case_number: note.case_number,
      created_at: note.created_at,
      author_name: `${u?.last_name ?? ''} ${u?.first_name ?? ''}`.trim() || null,
      can_edit: this.canEdit(note, actor),
    };
  }

  async list(
    query: ListWatchNotesQueryDto,
    user: JwtAccessPayload,
  ): Promise<PaginatedResult<WatchNoteSummary>> {
    const actor = await this.actorOf(user);
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const search = query.search?.trim() ?? '';

    const qb = this.noteRepo
      .createQueryBuilder('n')
      .leftJoinAndSelect('n.region', 'region')
      .leftJoin('n.created_by', 'author')
      .addSelect(['author.id', 'author.first_name', 'author.last_name'])
      .orderBy('n.created_at', 'DESC')
      .addOrderBy('n.id', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);

    if (query.mine) {
      if (!actor.userId) return this.pageOf([], 0, page, limit);
      qb.andWhere('n.created_by_id = :me', { me: actor.userId });
    }

    const itemMatch = this.itemMatchSql(search);
    if (search) {
      qb.andWhere(
        new Brackets((w) => {
          w.where(
            `EXISTS (SELECT 1 FROM watch_note_items i LEFT JOIN watch_objects o ON o.id = i.object_id
                     WHERE i.note_id = n.id AND ${itemMatch.sql})`,
          ).orWhere('n.case_number ILIKE :likeQ');
          if (itemMatch.hasText) w.orWhere(sqlDualScriptLike('n.reason', 'dualQ'));
        }),
        itemMatch.params,
      );
    }

    const [notes, total] = await qb.getManyAndCount();
    if (notes.length === 0) return this.pageOf([], total, page, limit);

    const ids = notes.map((n) => n.id);
    const [roots, counts, hits] = await Promise.all([
      this.itemRepo
        .createQueryBuilder('i')
        .where('i.note_id IN (:...ids) AND i.parent_id IS NULL', { ids })
        .getMany(),
      this.itemRepo
        .createQueryBuilder('i')
        .select('i.note_id', 'note_id')
        .addSelect('COUNT(*)::int', 'cnt')
        .where('i.note_id IN (:...ids)', { ids })
        .groupBy('i.note_id')
        .getRawMany<{ note_id: string; cnt: number }>(),
      search
        ? this.itemRepo
            .createQueryBuilder('i')
            .leftJoin('i.object', 'o')
            .where('i.note_id IN (:...ids)', { ids })
            .andWhere(itemMatch.sql, itemMatch.params)
            .orderBy('i.position', 'ASC')
            .getMany()
        : Promise.resolve([]),
    ]);
    const rootOf = new Map(roots.map((r) => [r.note_id, r]));
    const countOf = new Map(counts.map((c) => [c.note_id, c.cnt]));

    const items = notes.map((note): WatchNoteSummary => {
      const root = rootOf.get(note.id);
      const own = hits.filter((h) => h.note_id === note.id);
      const matched = own.some((h) => h.id === root?.id) ? undefined : own[0];
      return {
        ...this.head(note, actor),
        items_count: countOf.get(note.id) ?? 0,
        root: root ? toItemView(root) : null,
        matched: matched ? toItemView(matched) : null,
      };
    });
    return this.pageOf(items, total, page, limit);
  }

  /** `i` — watch_note_items, `o` — watch_objects */
  private itemMatchSql(search: string): {
    sql: string;
    params: Record<string, string>;
    hasText: boolean;
  } {
    const handle = search
      .replace(/^(https?:\/\/)?(www\.)?(t\.me|telegram\.me|instagram\.com|tiktok\.com)\//i, '')
      .replace(/^@+/, '')
      .trim();
    const digits = search.replace(/\D/g, '');
    // Harf aralash qidiruvda ("ali77") faqat raqamlarini solishtirish yolg'on natija beradi
    const numeric = digits.length >= 4 && /^[\d\s()+-]+$/.test(search);
    const hasText = normalizeForDualScriptSearch(search).length > 0;
    const parts = ['o.normalized_value ILIKE :handleQ', 'i.value ILIKE :likeQ'];
    if (numeric) parts.push('o.normalized_value LIKE :digitsQ');
    if (hasText) {
      parts.push(sqlDualScriptLike('i.value', 'dualQ'));
    }
    return {
      sql: `(${parts.join(' OR ')})`,
      params: {
        likeQ: `%${escapeLikePattern(search)}%`,
        handleQ: `%${escapeLikePattern(handle || search)}%`,
        digitsQ: `%${digits}%`,
        dualQ: buildDualScriptLikeParam(search),
      },
      hasText,
    };
  }

  private pageOf(
    items: WatchNoteSummary[],
    total: number,
    page: number,
    limit: number,
  ): PaginatedResult<WatchNoteSummary> {
    const totalPages = Math.ceil(total / limit) || 1;
    return {
      items,
      meta: {
        total,
        page,
        limit,
        totalPages,
        hasNextPage: page < totalPages,
        hasPreviousPage: page > 1,
      },
    };
  }

  private async load(id: string): Promise<WatchNote> {
    const note = await this.noteRepo.findOne({
      where: { id },
      relations: { region: true, created_by: true },
    });
    if (!note) throw new NotFoundException('Eslatma topilmadi');
    return note;
  }

  async getOne(id: string, user: JwtAccessPayload): Promise<WatchNoteDetail> {
    const [note, actor] = await Promise.all([this.load(id), this.actorOf(user)]);
    const [items, found] = await Promise.all([
      this.itemRepo.find({ where: { note_id: id }, order: { position: 'ASC' } }),
      this.matches.forNote(id),
    ]);
    return { ...this.head(note, actor), items: items.map(toItemView), ...found };
  }

  async create(dto: SaveWatchNoteDto, user: JwtAccessPayload): Promise<WatchNoteDetail> {
    const actor = await this.actorOf(user);
    const id = await this.noteRepo.manager.transaction(async (m) => {
      const note = await m.save(
        m.create(WatchNote, { ...(await this.fields(m, dto)), created_by_id: actor.userId }),
      );
      await this.writeItems(m, note.id, dto);
      return note.id;
    });
    // Iz bazamizda allaqachon bo'lsa, hodim buni saqlashi bilanoq ko'radi
    await this.matches.sweep(actor.userId);
    return this.getOne(id, user);
  }

  async update(id: string, dto: SaveWatchNoteDto, user: JwtAccessPayload) {
    const actor = await this.actorOf(user);
    await this.noteRepo.manager.transaction(async (m) => {
      // Bir vaqtda ikki saqlash izlarni ikki marta yozib qo'ymasin
      const note = await m.findOne(WatchNote, {
        where: { id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!note) throw new NotFoundException('Eslatma topilmadi');
      this.assertCanEdit(note, actor);
      await m.save(m.merge(WatchNote, note, await this.fields(m, dto)));
      await m.delete(WatchNoteItem, { note_id: id });
      await this.writeItems(m, id, dto);
    });
    await this.matches.sweep(actor.userId);
    return this.getOne(id, user);
  }

  async remove(id: string, user: JwtAccessPayload): Promise<{ success: true }> {
    const [note, actor] = await Promise.all([this.load(id), this.actorOf(user)]);
    this.assertCanEdit(note, actor);
    await this.noteRepo.softRemove(note);
    return { success: true };
  }

  private assertCanEdit(note: WatchNote, actor: Actor): void {
    if (!this.canEdit(note, actor)) {
      throw new ForbiddenException(
        'Eslatmani faqat uni yozgan hodim yoki administrator o‘zgartiradi',
      );
    }
  }

  private async fields(m: EntityManager, dto: SaveWatchNoteDto) {
    const region_id = dto.region_id || null;
    if (region_id && !(await m.existsBy(Region, { id: region_id }))) {
      throw new BadRequestException('Tanlangan viloyat topilmadi');
    }
    return { reason: dto.reason, region_id, case_number: dto.case_number || null };
  }

  private async writeItems(m: EntityManager, noteId: string, dto: SaveWatchNoteDto): Promise<void> {
    const idOf = new Map<string, string>();
    const values: Array<string | null> = [];
    const custom = [...new Set(dto.items.map((i) => i.type))].filter(
      (t) => !BUILTIN_WATCH_TYPES.has(t),
    );
    const known = new Set(
      custom.length
        ? (await m.find(SuspectFieldConfig, { where: { key: In(custom) } })).map((c) => c.key)
        : [],
    );

    dto.items.forEach((item, index) => {
      if (idOf.has(item.key)) throw new BadRequestException('Iz kaliti takrorlangan');
      // Ota iz ro'yxatda oldin turishi shart: shu bilan halqa (sikl) ham bo'lmaydi
      const isRoot = !item.parent_key;
      if (isRoot !== (index === 0) || (!isRoot && !idOf.has(item.parent_key!))) {
        throw new BadRequestException('Izlar bog‘lanishi noto‘g‘ri');
      }
      if (!BUILTIN_WATCH_TYPES.has(item.type) && !known.has(item.type)) {
        throw new BadRequestException(`Noma’lum iz turi: ${item.type}`);
      }
      if (TEXT_ONLY_TYPES.has(item.type)) {
        values.push(null);
      } else {
        const res = normalizeWatchValue(item.type, item.value);
        if (!res.ok) throw new BadRequestException(`«${item.value}»: ${res.error}`);
        values.push(res.value);
      }
      idOf.set(item.key, randomUUID());
    });

    const objectIds = await this.resolveObjects(
      m,
      dto.items.flatMap((item, i) => (values[i] ? [{ type: item.type, value: values[i] }] : [])),
    );
    const rows = dto.items.map((item, position) => {
      const isTransfer = Boolean(item.parent_key) && (item.relation ?? 'LINK') !== 'LINK';
      const amount = isTransfer ? (item.amount ?? null) : null;
      return {
        id: idOf.get(item.key)!,
        note_id: noteId,
        parent_id: item.parent_key ? idOf.get(item.parent_key)! : null,
        type: item.type,
        object_id: values[position] ? objectIds.get(`${item.type}:${values[position]}`)! : null,
        value: item.value,
        role: item.role ?? null,
        relation: isTransfer ? item.relation! : ('LINK' as const),
        amount,
        currency: amount === null ? null : item.currency || 'UZS',
        transferred_on: isTransfer ? item.transferred_on || null : null,
        position,
      };
    });
    await m.insert(WatchNoteItem, rows);
  }

  /** Har iz `watch_objects` da bitta qator: mavjudi ishlatiladi, yo'g'i yaratiladi */
  private async resolveObjects(
    m: EntityManager,
    wanted: Array<{ type: string; value: string }>,
  ): Promise<Map<string, string>> {
    if (wanted.length === 0) return new Map();
    const unique = [...new Map(wanted.map((w) => [`${w.type}:${w.value}`, w])).values()];
    // Barqaror tartib: parallel saqlashlarda deadlock bo'lmaydi
    unique.sort((a, b) => (`${a.type}:${a.value}` < `${b.type}:${b.value}` ? -1 : 1));
    await m
      .createQueryBuilder()
      .insert()
      .into(WatchObject)
      .values(unique.map((u) => ({ type: u.type, normalized_value: u.value })))
      .orIgnore()
      .execute();
    const rows = await m.find(WatchObject, {
      where: unique.map((u) => ({ type: u.type, normalized_value: u.value })),
    });
    return new Map(rows.map((r) => [`${r.type}:${r.normalized_value}`, r.id]));
  }
}

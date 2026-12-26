import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Subscription } from 'rxjs';
import { DataSource, In, Repository } from 'typeorm';

import { Role } from '../../common/enums/role.enum';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { getAllowedDistrictIds } from '../../common/utils/district-scope.util';
import { runAsSystem } from '../audit/audit-context';
import { extractSuspectRows } from '../intelligence/utils/suspect-tree.util';
import { NotificationsService } from '../notifications/notifications.service';
import { RECORD_SECTIONS } from '../notifications/record-sections';
import type { ResponsibilityEntityType } from '../responsibilities/responsibility.types';
import { ResponsibilityMatchService } from '../responsibilities/responsibility-match.service';
import { districtColumns, RECORD_TABLES } from '../responsibilities/responsibility-match.util';
import { User } from '../users/user.entity';
import { WatchMatch } from './entities/watch-match.entity';
import { WatchNote } from './entities/watch-note.entity';
import {
  TEXT_ONLY_TYPES,
  WATCH_NOTE_ROLES,
  type WatchMatchStatus,
  type WatchRole,
} from './watch-note.types';
import {
  evidenceTrace,
  identifierTypesOf,
  isComparable,
  maskLongNumbers,
  maskTrace,
  normalizeWatchValue,
  type RawTrace,
  sourceUrlTrace,
  traceClass,
} from './watch-value.util';

/** Saqlashdan keyin ketma-ket so'rovlar bitta tekshiruvga yig'iladi */
const SWEEP_DELAY_MS = 2_000;
const SWEEP_INTERVAL_MS = 15 * 60_000;
const MAX_NOTE_MATCHES = 50;
const MAX_CHECK_HITS = 5;

/** Bazaga yozilgan yangi moslik */
export interface FreshMatch {
  note_id: string;
  object_id: string;
  record_kind: ResponsibilityEntityType;
  record_id: string;
}

export interface MatchedTrace {
  type: string;
  value: string;
  role: WatchRole | null;
}

interface NoteHead {
  note_id: string;
  reason: string;
  region_name: string | null;
  author_name: string | null;
  created_at: Date;
}

/** Yozuv sahifasidagi tasma: bitta eslatma — bitta qator */
export interface RecordWatchMatch extends NoteHead {
  match_ids: string[];
  traces: MatchedTrace[];
}

/** Formadagi belgi */
export interface WatchHit extends NoteHead, MatchedTrace {}

/** Eslatma ichida: iz qaysi yozuvlarda uchragan */
export interface NoteMatchView {
  id: string;
  status: WatchMatchStatus;
  record_kind: ResponsibilityEntityType;
  record_id: string;
  number: string | null;
  link_url: string;
  type: string;
  value: string;
  created_at: Date;
}

const sectionOf = (kind: ResponsibilityEntityType) => RECORD_SECTIONS.find((s) => s.kind === kind)!;
const numberColumn = (kind: ResponsibilityEntityType) =>
  kind === 'APPLICATION' ? 'application_number' : 'case_number';
const KINDS = RECORD_SECTIONS.map((s) => s.kind);

/** Mavjud (o'chirilmagan) yozuvlar: `kind`, `id`, `number` */
const RECORDS_SQL = KINDS.map(
  (k) =>
    `SELECT '${k}'::text AS kind, id, ${numberColumn(k)}::text AS number FROM ${RECORD_TABLES[k]} WHERE is_deleted = false`,
).join(' UNION ALL ');

const AUTHOR_SQL = `NULLIF(TRIM(CONCAT(u.last_name, ' ', u.first_name)), '')`;

/**
 * Kuzatilayotgan izlardan boshlab yozuvlarga boradi (izlar oz, yozuvlar ko'p).
 * $1 — izlar [{id, cls, val, types}], $2 — JSON ichidan topilganlari [{oid, kind, rid}].
 */
const SWEEP_SQL = `
WITH wo AS (
  SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(id uuid, cls text, val text, types text[])
), cd AS (
  SELECT wo.id AS oid, c.id FROM wo JOIN cards c ON wo.cls = 'card' AND c.card_number = wo.val
), ph AS (
  SELECT wo.id AS oid, p.id FROM wo JOIN phones p ON wo.cls = 'phone' AND p.phone_number = wo.val
), di AS (
  SELECT wo.id AS oid, d.id FROM wo
  JOIN digital_identifiers d ON d.normalized_value = wo.val AND d.type = ANY(wo.types)
), ct AS (
  SELECT wo.id AS oid, c.id FROM wo JOIN citizens c ON
    (wo.cls = 'passport' AND c.passport = wo.val) OR (wo.cls = 'pinfl' AND c.pinfl = wo.val)
  UNION
  SELECT wo.id, c.id FROM wo
  JOIN citizens c ON wo.cls = 'phone'
    AND RIGHT(regexp_replace(c.phone_number, '\\D', '', 'g'), 9) = RIGHT(wo.val, 9)
    AND regexp_replace(c.phone_number, '\\D', '', 'g') IN (wo.val, RIGHT(wo.val, 9))
), tr AS (
  SELECT cd.oid, t.id, t.application_id, t.criminal_case_id, t.detected_crime_id
  FROM cd JOIN transfers t ON cd.id IN (t.sender_card_id, t.receiver_card_id, t.card_id)
  UNION
  SELECT di.oid, t.id, t.application_id, t.criminal_case_id, t.detected_crime_id
  FROM di JOIN transfers t ON t.receiver_identifier_id = di.id
), hits AS (
  SELECT cd.oid, 'APPLICATION'::text AS kind, l.application_id AS rid
    FROM cd JOIN entity_application_links l ON l.card_id = cd.id
  UNION SELECT ph.oid, 'APPLICATION', l.application_id
    FROM ph JOIN entity_application_links l ON l.phone_id = ph.id
  UNION SELECT di.oid, 'APPLICATION', l.application_id
    FROM di JOIN entity_application_links l ON l.identifier_id = di.id
  UNION SELECT ct.oid, 'APPLICATION', l.application_id
    FROM ct JOIN entity_application_links l ON l.citizen_id = ct.id
  UNION SELECT cd.oid, 'APPLICATION', a.id FROM cd JOIN applications a ON a.card_id = cd.id
  UNION SELECT ct.oid, 'APPLICATION', a.id FROM ct JOIN applications a ON a.citizen_id = ct.id
  UNION SELECT tr.oid, 'APPLICATION', a.id FROM tr JOIN applications a ON a.transfer_id = tr.id
  UNION SELECT tr.oid, 'APPLICATION', tr.application_id FROM tr
  UNION SELECT tr.oid, 'CRIMINAL_CASE', tr.criminal_case_id FROM tr
  UNION SELECT tr.oid, 'DETECTED_CRIME', tr.detected_crime_id FROM tr
  UNION SELECT cd.oid, 'CRIMINAL_CASE', x.criminal_case_id
    FROM cd JOIN criminal_case_cards x ON x.card_id = cd.id
  UNION SELECT ph.oid, 'CRIMINAL_CASE', x.criminal_case_id
    FROM ph JOIN criminal_case_phones x ON x.phone_id = ph.id
  UNION SELECT ct.oid, 'CRIMINAL_CASE', x.id
    FROM ct JOIN criminal_cases x ON x.victim_citizen_id = ct.id
  UNION SELECT ct.oid, 'DETECTED_CRIME', x.detected_crime_id
    FROM ct JOIN detected_crime_suspects x ON x.citizen_id = ct.id
  UNION SELECT ct.oid, 'DETECTED_CRIME', x.detected_crime_id
    FROM ct JOIN detected_crime_evidences x ON x.seized_from_citizen_id = ct.id
  UNION SELECT j.oid, j.kind, j.rid
    FROM jsonb_to_recordset($2::jsonb) AS j(oid uuid, kind text, rid uuid)
), pairs AS (
  SELECT DISTINCT i.note_id, h.oid, h.kind, h.rid
  FROM hits h
  JOIN (${RECORDS_SQL}) r ON r.kind = h.kind AND r.id = h.rid
  JOIN watch_note_items i ON i.object_id = h.oid
  JOIN watch_notes n ON n.id = i.note_id AND n.deleted_at IS NULL
), gone AS (
  DELETE FROM watch_matches m WHERE m.status = 'NEW' AND NOT EXISTS (
    SELECT 1 FROM pairs p WHERE p.note_id = m.note_id AND p.oid = m.object_id
      AND p.kind = m.record_kind AND p.rid = m.record_id)
)
INSERT INTO watch_matches (note_id, object_id, record_kind, record_id)
SELECT note_id, oid, kind, rid FROM pairs
ON CONFLICT DO NOTHING
RETURNING note_id, object_id, record_kind, record_id`;

@Injectable()
export class WatchMatchService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WatchMatchService.name);
  private timer: ReturnType<typeof setTimeout> | null = null;
  private interval: ReturnType<typeof setInterval> | null = null;
  private imports: Subscription | null = null;
  /** Tekshiruvlar navbat bilan: parallel ishlasa bir-birining natijasini o'chirib yuborishi mumkin */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly ds: DataSource,
    @InjectRepository(WatchMatch) private readonly matchRepo: Repository<WatchMatch>,
    @InjectRepository(WatchNote) private readonly noteRepo: Repository<WatchNote>,
    @InjectRepository(User) private readonly userRepo: Repository<User>,
    private readonly responsibility: ResponsibilityMatchService,
    private readonly notifications: NotificationsService,
  ) {}

  onModuleInit(): void {
    this.imports = this.notifications.recordsImported$.subscribe(() => this.schedule());
    if (process.env.DISABLE_BACKGROUND_JOBS === 'true') return;
    this.interval = setInterval(() => void this.sweep(), SWEEP_INTERVAL_MS);
    this.interval.unref?.();
  }

  onModuleDestroy(): void {
    this.imports?.unsubscribe();
    if (this.timer) clearTimeout(this.timer);
    if (this.interval) clearInterval(this.interval);
  }

  /** Yozuv o'zgardi — birozdan keyin bir marta tekshiriladi */
  schedule(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.sweep();
    }, SWEEP_DELAY_MS);
    this.timer.unref?.();
  }

  /** Tekshiradi va xabarlarni fonda yuboradi. Xato saqlash yoki sahifani to'xtatmaydi. */
  async sweep(skipUserId: string | null = null): Promise<void> {
    try {
      const fresh = await this.findNew();
      if (fresh.length === 0) return;
      void runAsSystem('WATCH_MATCH', () => this.notify(fresh, skipUserId)).catch((err: Error) =>
        this.logger.warn(`Eslatma xabari yuborilmadi: ${err.message}`),
      );
    } catch (err) {
      this.logger.warn(`Eslatmalarni solishtirish xatosi: ${(err as Error).message}`);
    }
  }

  /** Mosliklarni bazaga moslaydi va faqat YANGI topilganlarini qaytaradi */
  findNew(): Promise<FreshMatch[]> {
    const run = this.queue.then(() => this.compare());
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async compare(): Promise<FreshMatch[]> {
    const rows: Array<{ id: string; type: string; normalized_value: string }> = await this.ds.query(
      `SELECT DISTINCT o.id, o.type, o.normalized_value FROM watch_objects o
       JOIN watch_note_items i ON i.object_id = o.id
       JOIN watch_notes n ON n.id = i.note_id AND n.deleted_at IS NULL`,
    );
    const watched = rows
      .filter((r) => isComparable(r.normalized_value))
      .map((r) => ({
        id: r.id,
        cls: traceClass(r.type),
        val: r.normalized_value,
        types: identifierTypesOf(r.type),
      }));
    const inJson = watched.length > 0 ? await this.findInJson(watched) : [];
    return this.ds.query(SWEEP_SQL, [JSON.stringify(watched), JSON.stringify(inJson)]);
  }

  /** Yozuvning o'zida (JSON / matn) turadigan, asosiy jadvalga bog'lanmagan izlar */
  private async findInJson(
    watched: ReadonlyArray<{ id: string; cls: string; val: string }>,
  ): Promise<Array<{ oid: string; kind: ResponsibilityEntityType; rid: string }>> {
    const idsOf = new Map<string, string[]>();
    for (const w of watched) {
      const key = `${w.cls}:${w.val}`;
      idsOf.set(key, [...(idsOf.get(key) ?? []), w.id]);
    }
    const [trees, evidences, urls] = await Promise.all([
      this.ds.query<Array<{ kind: ResponsibilityEntityType; id: string; tree: unknown }>>(
        (['CRIMINAL_CASE', 'DETECTED_CRIME'] as const)
          .map(
            (k) => `SELECT '${k}'::text AS kind, id, suspect_tree AS tree FROM ${RECORD_TABLES[k]}
                    WHERE is_deleted = false AND jsonb_typeof(suspect_tree) = 'array' AND suspect_tree <> '[]'::jsonb`,
          )
          .join(' UNION ALL '),
      ),
      this.ds.query<Array<{ id: string; evidence_type: string; value: string }>>(
        `SELECT detected_crime_id AS id, evidence_type, identifier_value AS value
         FROM detected_crime_evidences WHERE identifier_value <> ''`,
      ),
      this.ds.query<Array<{ id: string; url: string }>>(
        `SELECT id, channel_or_source_url AS url FROM detected_crimes
         WHERE is_deleted = false AND channel_or_source_url <> ''`,
      ),
    ]);

    const found: Array<{ oid: string; kind: ResponsibilityEntityType; rid: string }> = [];
    const probe = (kind: ResponsibilityEntityType, rid: string, trace: RawTrace | null) => {
      if (!trace || TEXT_ONLY_TYPES.has(trace.type)) return;
      const res = normalizeWatchValue(trace.type, trace.value);
      if (!res.ok) return;
      for (const oid of idsOf.get(`${traceClass(trace.type)}:${res.value}`) ?? []) {
        found.push({ oid, kind, rid });
      }
    };
    for (const t of trees) {
      for (const row of extractSuspectRows(t.tree)) {
        probe(t.kind, t.id, { type: row.field_key.toLowerCase().trim(), value: row.value });
      }
    }
    for (const e of evidences) {
      probe('DETECTED_CRIME', e.id, evidenceTrace(e.evidence_type, e.value.trim()));
    }
    for (const u of urls) probe('DETECTED_CRIME', u.id, sourceUrlTrace(u.url.trim()));
    return found;
  }

  /** Eslatma muallifi va yozuvga mas'ul hodimlar: har eslatma bo'yicha kishiga bitta xabar */
  async notify(fresh: readonly FreshMatch[], skipUserId: string | null = null): Promise<void> {
    const notes = await this.noteRepo.find({
      where: { id: In([...new Set(fresh.map((f) => f.note_id))]) },
      relations: { region: true, created_by: { auth: true }, items: true },
    });
    const responsible = new Map<string, string[]>();
    for (const kind of KINDS) {
      const ids = [...new Set(fresh.flatMap((f) => (f.record_kind === kind ? f.record_id : [])))];
      for (const m of await this.responsibility.findMatches(kind, ids)) {
        responsible.set(m.record_id, [...(responsible.get(m.record_id) ?? []), m.user_id]);
      }
    }
    const numbers = await this.recordNumbers(fresh);
    const users = new Map(
      (await this.userRepo.findBy({ id: In([...new Set([...responsible.values()].flat())]) })).map(
        (u) => [u.id, u],
      ),
    );

    for (const note of notes) {
      const mine = fresh.filter((f) => f.note_id === note.id);
      const author =
        note.created_by && WATCH_NOTE_ROLES.includes(note.created_by.auth?.role)
          ? note.created_by
          : null;
      const recipients = new Map<string, { user: User; rows: FreshMatch[] }>();
      if (author) recipients.set(author.id, { user: author, rows: mine });
      for (const row of mine) {
        for (const id of responsible.get(row.record_id) ?? []) {
          const user = users.get(id);
          if (!user || id === author?.id) continue;
          const own = recipients.get(id) ?? { user, rows: [] };
          own.rows.push(row);
          recipients.set(id, own);
        }
      }
      for (const { user, rows } of recipients.values()) {
        if (user.id === skipUserId) continue;
        await this.notifications.notifyUser(user, {
          type: 'WATCH_MATCH',
          priority: 'WARNING',
          ...this.render(note, rows, numbers),
        });
      }
    }
  }

  private render(note: WatchNote, rows: FreshMatch[], numbers: ReadonlyMap<string, string>) {
    const records = [...new Map(rows.map((r) => [r.record_id, r])).values()];
    const first = records[0];
    const nameOf = (r: FreshMatch) =>
      `${sectionOf(r.record_kind).noun} № ${numbers.get(r.record_id) ?? 'raqamsiz'}`;
    const objects = new Set(rows.map((r) => r.object_id));
    const traces = [
      ...new Set(
        (note.items ?? []).flatMap((i) =>
          i.object_id && objects.has(i.object_id) ? maskTrace(i.type, i.value) : [],
        ),
      ),
    ];
    const reason = maskLongNumbers(note.reason);
    const author = `${note.created_by?.last_name ?? ''} ${note.created_by?.first_name ?? ''}`;
    const date = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Asia/Tashkent' }).format(
      note.created_at,
    );
    return {
      title:
        records.length === 1
          ? `Eslatmadagi iz topildi: ${nameOf(first)}`
          : `Eslatmadagi iz ${records.length} ta yozuvda topildi`,
      message: [
        `Iz: ${traces.slice(0, 5).join(', ')}`,
        records.length > 1 &&
          `Yozuvlar: ${records.slice(0, 5).map(nameOf).join(', ')}${records.length > 5 ? ` va yana ${records.length - 5} ta` : ''}`,
        `Nega saqlangan: ${reason.length > 300 ? `${reason.slice(0, 299)}…` : reason}`,
        [note.region?.name, author.trim(), date].filter(Boolean).join(' · '),
      ]
        .filter(Boolean)
        .join('\n'),
      link_url: `${sectionOf(first.record_kind).path}/${first.record_id}`,
      metadata: { note_id: note.id, count: records.length },
    };
  }

  private async recordNumbers(rows: readonly FreshMatch[]): Promise<Map<string, string>> {
    const found: Array<{ id: string; number: string | null }> = await this.ds.query(
      `SELECT r.id, r.number FROM (${RECORDS_SQL}) r WHERE r.id = ANY($1::uuid[])`,
      [[...new Set(rows.map((r) => r.record_id))]],
    );
    return new Map(found.flatMap((f) => (f.number ? [[f.id, f.number] as const] : [])));
  }

  /** Formada yozilayotgan qiymat eslatmalarda bormi */
  async check(type: string, raw: string): Promise<WatchHit[]> {
    if (TEXT_ONLY_TYPES.has(type)) return [];
    const res = normalizeWatchValue(type, raw);
    if (!res.ok || !isComparable(res.value)) return [];
    const rows: WatchHit[] = await this.ds.query(
      `SELECT i.type, i.value, i.role, n.id AS note_id, n.reason, n.created_at,
              g.name AS region_name, ${AUTHOR_SQL} AS author_name
       FROM watch_objects o
       JOIN watch_note_items i ON i.object_id = o.id
       JOIN watch_notes n ON n.id = i.note_id AND n.deleted_at IS NULL
       LEFT JOIN regions g ON g.id = n.region_id
       LEFT JOIN users u ON u.id = n.created_by_id
       WHERE o.normalized_value = $1
       ORDER BY n.created_at DESC, i.position`,
      [res.value],
    );
    const same = rows.filter((r) => traceClass(r.type) === traceClass(type));
    return [...new Map(same.map((r) => [r.note_id, r])).values()].slice(0, MAX_CHECK_HITS);
  }

  /** Yozuv sahifasi: hali javob berilmagan mosliklar */
  async forRecord(
    kind: ResponsibilityEntityType,
    recordId: string,
    user: JwtAccessPayload,
  ): Promise<RecordWatchMatch[]> {
    await this.assertRecordAccess(kind, recordId, user);
    // Endigina saqlangan yozuv ochilgan bo'lsa, navbatdagi tekshiruv kutilmaydi
    if (this.timer) await this.sweep();
    const rows: Array<NoteHead & MatchedTrace & { id: string }> = await this.ds.query(
      `SELECT m.id, i.type, i.value, i.role, n.id AS note_id, n.reason, n.created_at,
              g.name AS region_name, ${AUTHOR_SQL} AS author_name
       FROM watch_matches m
       JOIN watch_notes n ON n.id = m.note_id AND n.deleted_at IS NULL
       JOIN watch_note_items i ON i.note_id = n.id AND i.object_id = m.object_id
       LEFT JOIN regions g ON g.id = n.region_id
       LEFT JOIN users u ON u.id = n.created_by_id
       WHERE m.record_kind = $1 AND m.record_id = $2 AND m.status = 'NEW'
       ORDER BY n.created_at DESC, i.position`,
      [kind, recordId],
    );
    const byNote = new Map<string, RecordWatchMatch>();
    for (const { id, type, value, role, ...head } of rows) {
      const entry = byNote.get(head.note_id) ?? { ...head, match_ids: [], traces: [] };
      if (!entry.match_ids.includes(id)) {
        entry.match_ids.push(id);
        entry.traces.push({ type, value, role });
      }
      byNote.set(head.note_id, entry);
    }
    return [...byNote.values()];
  }

  async forNote(noteId: string): Promise<{ matches: NoteMatchView[]; matches_total: number }> {
    const rows: Array<Omit<NoteMatchView, 'link_url'> & { total: number }> = await this.ds.query(
      `SELECT m.id, m.status, m.record_kind, m.record_id, r.number, m.created_at,
              i.type, i.value, (COUNT(*) OVER ())::int AS total
       FROM watch_matches m
       JOIN (${RECORDS_SQL}) r ON r.kind = m.record_kind AND r.id = m.record_id
       JOIN LATERAL (SELECT type, value FROM watch_note_items
                     WHERE note_id = m.note_id AND object_id = m.object_id
                     ORDER BY position LIMIT 1) i ON true
       WHERE m.note_id = $1
       ORDER BY (m.status = 'REJECTED'), m.created_at DESC, m.id
       LIMIT ${MAX_NOTE_MATCHES}`,
      [noteId],
    );
    return {
      matches: rows.map(({ total: _total, ...m }) => ({
        ...m,
        link_url: `${sectionOf(m.record_kind).path}/${m.record_id}`,
      })),
      matches_total: rows[0]?.total ?? 0,
    };
  }

  async decide(
    noteId: string,
    ids: string[],
    status: WatchMatchStatus,
    user: JwtAccessPayload,
  ): Promise<{ success: true }> {
    const rows = await this.matchRepo.findBy({ id: In(ids), note_id: noteId });
    if (rows.length === 0) throw new NotFoundException('Moslik topilmadi');
    for (const row of new Map(rows.map((r) => [r.record_id, r])).values()) {
      await this.assertRecordAccess(row.record_kind, row.record_id, user);
    }
    const me = await this.userRepo.findOne({ where: { auth_id: user.sub }, select: { id: true } });
    const open = status === 'NEW';
    await this.matchRepo.update(
      { id: In(rows.map((r) => r.id)) },
      {
        status,
        decided_by_id: open ? null : (me?.id ?? null),
        decided_at: open ? null : new Date(),
      },
    );
    return { success: true };
  }

  /** Tuman hodimi faqat o'z tumanidagi yozuv bo'yicha ko'radi */
  private async assertRecordAccess(
    kind: ResponsibilityEntityType,
    recordId: string,
    user: JwtAccessPayload,
  ): Promise<void> {
    const allowed = await getAllowedDistrictIds(this.userRepo, user);
    if (allowed === null) return;
    const rows: unknown[] = await this.ds.query(
      `SELECT 1 FROM ${RECORD_TABLES[kind]} a WHERE a.id = $1 AND (${districtColumns(kind, 'a')
        .map((c) => `${c} = ANY($2::uuid[])`)
        .join(' OR ')})`,
      [recordId, allowed],
    );
    if (rows.length === 0) {
      throw new ForbiddenException(
        "Siz faqat o'zingizga biriktirilgan tuman(lar) ma'lumotlariga kira olasiz",
      );
    }
  }
}

/** Tuman hodimlari ham o'z yozuvidagi moslikni ko'radi va javob beradi */
export const RECORD_MATCH_ROLES: Role[] = [
  ...WATCH_NOTE_ROLES,
  Role.DISTRICT_OFFICER,
  Role.OPERATOR,
];

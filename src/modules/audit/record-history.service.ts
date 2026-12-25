import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In } from 'typeorm';

import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { normalizePagination } from '../../common/utils/pagination.util';
import { AuditChangeService, HISTORY_SCOPE } from './audit-change.service';
import type { AuditSource } from './audit-context';
import { AuditDisplayService, type DisplayField, type DisplayNames } from './audit-display.service';
import { ENTITY_TYPE_LABELS_UZ, HISTORY_HIDDEN_FIELDS, SOURCE_LABELS_UZ } from './audit-labels';
import { type EntityChangeAction, EntityChangeLog } from './entity-change-log.entity';

export type HistoryAction = EntityChangeAction | 'LINK' | 'UNLINK';

export interface HistoryChange {
  entity_type: string;
  entity: string;
  action: HistoryAction;
  /** Bog'liq yozuv nomi (karta raqami, fuqaro F.I.Sh.); o'zi uchun null */
  record: string | null;
  fields: DisplayField[];
}

/** Bitta saqlash: bir so'rovdagi hamma o'zgarishlar birga */
export interface HistoryBlock {
  id: string;
  at: Date;
  actor: string;
  role: string;
  /** Hodimning o'zi kiritmagan bo'lsa (import, fon ishi) — manba nomi */
  source: string | null;
  action: HistoryAction;
  title: string;
  changes: HistoryChange[];
}

interface Interval {
  type: string;
  id: string;
  from: Date | null;
  to: Date | null;
}

/** Yozuvga bog'langan jadvallar: qaysi ustun shu yozuvga ishora qiladi */
const LINK_COLUMN: Record<string, string> = {
  application: 'application_id',
  criminal_case: 'criminal_case_id',
  detected_crime: 'detected_crime_id',
};
const LINKED_TABLES = { transfer: 'transfers', application_damage: 'application_damages' } as const;
const PRIMARY_TYPES = Object.keys(LINK_COLUMN);
const HIDDEN = new Set(HISTORY_HIDDEN_FIELDS);
const TITLE_PARTS = 4;
/** Ulash bilan bitta saqlashdagi oldingi qator (alohida tranzaksiya) ham kirsin */
const LINK_TOLERANCE_MS = 5_000;

const ACTION_VERBS: Record<HistoryAction, string> = {
  CREATE: 'qo‘shildi',
  UPDATE: 'o‘zgartirildi',
  DELETE: 'o‘chirildi',
  SOFT_DELETE: 'o‘chirildi',
  RESTORE: 'tiklandi',
  LINK: 'biriktirildi',
  UNLINK: 'ajratildi',
};

type LogRow = Pick<
  EntityChangeLog,
  | 'id'
  | 'created_at'
  | 'entity_type'
  | 'entity_id'
  | 'action'
  | 'changes'
  | 'user_id'
  | 'username'
  | 'role'
  | 'source'
  | 'summary'
>;

/**
 * Bir saqlashda bitta yozuv bir necha marta yozilishi mumkin (yaratildi, keyin to'ldirildi).
 * Bitta qatorga yig'iladi: birinchi eski va oxirgi yangi qiymat. Natijada hech narsa
 * o'zgarmagan bo'lsa null.
 */
export function mergeLogs(rows: readonly LogRow[]): LogRow | null {
  const first = rows[0];
  const last = rows[rows.length - 1];
  if (rows.length === 1) return first;
  const created = rows.some((r) => r.action === 'CREATE');
  const deleted = last.action === 'DELETE';
  if (created && deleted) return null;
  if (deleted) return last;

  const changes: NonNullable<LogRow['changes']> = {};
  for (const row of rows) {
    for (const [field, change] of Object.entries(row.changes ?? {})) {
      changes[field] = { old: changes[field] ? changes[field].old : change.old, new: change.new };
    }
  }
  for (const [field, c] of Object.entries(changes)) {
    if (JSON.stringify(c.old) === JSON.stringify(c.new)) delete changes[field];
  }
  const action = created
    ? 'CREATE'
    : (rows.findLast((r) => r.action !== 'UPDATE')?.action ?? 'UPDATE');
  if (action === 'UPDATE' && Object.keys(changes).length === 0) return null;
  return { ...last, action, changes };
}

@Injectable()
export class RecordHistoryService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly changes: AuditChangeService,
    private readonly display: AuditDisplayService,
  ) {}

  async getHistory(
    q: { entity_type: string; entity_id: string; page?: number; limit?: number },
    currentUser: JwtAccessPayload,
  ) {
    const type = q.entity_type;
    const id = q.entity_id.toLowerCase();
    const allowedDistrictIds = await this.changes.assertCanViewHistory(type, id, currentUser);
    const { page, limit } = normalizePagination(q.page, q.limit, 10, 50);

    const [intervals, requests] = await Promise.all([
      this.linkedIntervals(type, id),
      this.ownRequests(type, id),
    ]);
    const { sql, params } = this.rowsQuery(type, id, intervals, requests);

    const blocks: Array<{ key: string; ids: string[]; total: number }> =
      await this.dataSource.query(
        `WITH r AS (${sql})
       SELECT key, array_agg(id::text) AS ids, (count(*) OVER ())::int AS total
       FROM r GROUP BY key
       ORDER BY max(created_at) DESC, key
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, (page - 1) * limit],
      );
    const total = blocks[0]?.total ?? 0;
    const logs = blocks.length
      ? await this.dataSource.getRepository(EntityChangeLog).find({
          where: { id: In(blocks.flatMap((b) => b.ids)) },
          order: { created_at: 'ASC' },
        })
      : [];
    const names = await this.display.load(logs, allowedDistrictIds);
    const byId = new Map(logs.map((l) => [l.id, l]));

    const totalPages = Math.ceil(total / limit) || 1;
    return {
      items: blocks
        .map((b) => {
          const rows = b.ids.map((x) => byId.get(x)).filter((x): x is EntityChangeLog => !!x);
          return this.toBlock(b.key, rows, { type, id }, names);
        })
        .filter((b): b is HistoryBlock => b !== null),
      tracked_since: await this.trackedSince(type, id),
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

  /** Yozuv jurnal yuritilishidan oldin yaratilgan bo'lsa — jurnal boshlangan sana, aks holda null */
  private async trackedSince(type: string, id: string): Promise<Date | null> {
    const [row] = await this.dataSource.query<Array<{ since: Date | null }>>(
      `SELECT l.since FROM (SELECT min(created_at) AS since FROM entity_change_logs) l
       JOIN "${HISTORY_SCOPE[type].table}" t ON t.id = $1::uuid AND t.created_at < l.since`,
      [id],
    );
    return row?.since ?? null;
  }

  /**
   * Shu yozuvning o'zini saqlagan so'rovlar. Fuqaro va karta o'zgarishi faqat shu so'rovlardan
   * olinadi: aks holda boshqa murojaatdagi tahrir bu yerda chiqib qoladi.
   */
  private async ownRequests(type: string, id: string): Promise<string[]> {
    if (!LINK_COLUMN[type]) return [];
    const rows = await this.dataSource.query<Array<{ request_id: string }>>(
      `SELECT request_id FROM audit_logs
       WHERE entity_type = $1 AND entity_id = $2 AND method <> 'GET' AND is_success
         AND request_id IS NOT NULL
       UNION
       SELECT c.request_id FROM entity_change_logs c
       WHERE c.entity_type = $1 AND c.entity_id = $2 AND c.source = 'HTTP'
         AND c.request_id IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM entity_change_logs o
           WHERE o.request_id = c.request_id AND o.entity_type = ANY($3)
             AND (o.entity_type, o.entity_id) <> (c.entity_type, c.entity_id))`,
      [type, id, PRIMARY_TYPES],
    );
    return rows.map((r) => r.request_id);
  }

  /** O'tkazma va zararlar: qaysi vaqt oralig'ida shu yozuvga tegishli bo'lgani */
  private async linkedIntervals(type: string, id: string): Promise<Interval[]> {
    const column = LINK_COLUMN[type];
    if (!column) return [];
    const [events, transfers, damages] = await Promise.all([
      this.dataSource.query<
        Array<{ t: string; id: string; action: string; at: Date; o: string; n: string }>
      >(
        `SELECT entity_type AS t, entity_id AS id, action, created_at AS at,
                changes->'${column}'->>'old' AS o, changes->'${column}'->>'new' AS n
         FROM entity_change_logs
         WHERE entity_type IN ('transfer', 'application_damage')
           AND (changes @> $1::jsonb OR changes @> $2::jsonb)
         ORDER BY created_at`,
        [JSON.stringify({ [column]: { new: id } }), JSON.stringify({ [column]: { old: id } })],
      ),
      this.dataSource.query<Array<{ id: string }>>(
        `SELECT id::text FROM transfers WHERE "${column}" = $1` +
          (type === 'application'
            ? ' UNION SELECT transfer_id::text FROM applications WHERE id = $1 AND transfer_id IS NOT NULL'
            : ''),
        [id],
      ),
      this.dataSource.query<Array<{ id: string }>>(
        `SELECT id::text FROM ${LINKED_TABLES.application_damage} WHERE "${column}" = $1`,
        [id],
      ),
    ]);

    const out: Interval[] = [];
    const open = new Map<string, Interval>();
    const start = (t: string, rowId: string, from: Date | null) => {
      const interval: Interval = { type: t, id: rowId, from, to: null };
      out.push(interval);
      open.set(`${t}:${rowId}`, interval);
      return interval;
    };
    for (const e of events) {
      const key = `${e.t}:${e.id}`;
      if (e.o === id) {
        // Date millisekundgacha, bazada mikrosekund: ajratilgan qatorning o'zi ham kirsin
        (open.get(key) ?? start(e.t, e.id, null)).to = new Date(e.at.getTime() + 1);
        open.delete(key);
      }
      if (e.n === id && !open.has(key)) {
        start(e.t, e.id, new Date(e.at.getTime() - LINK_TOLERANCE_MS));
      }
    }
    for (const r of transfers) if (!open.has(`transfer:${r.id}`)) start('transfer', r.id, null);
    for (const r of damages) {
      if (!open.has(`application_damage:${r.id}`)) start('application_damage', r.id, null);
    }
    return out;
  }

  private rowsQuery(type: string, id: string, intervals: Interval[], requests: string[]) {
    // Faqat texnik maydonlari o'zgargan saqlash (masalan qayta import) tarixga chiqmaydi
    const visible = `(c.action <> 'UPDATE' OR (c.changes - $3::text[]) <> '{}'::jsonb)`;
    const key = `COALESCE(c.request_id, c.id::text) AS key`;
    const select = `SELECT c.id, c.created_at, ${key} FROM entity_change_logs c`;
    const params: unknown[] = [type, id, [...HISTORY_HIDDEN_FIELDS]];
    const parts = [`${select} WHERE c.entity_type = $1 AND c.entity_id = $2 AND ${visible}`];
    if (intervals.length > 0) {
      const n = params.push(
        intervals.map((i) => i.type),
        intervals.map((i) => i.id),
        intervals.map((i) => i.from),
        intervals.map((i) => i.to),
      );
      parts.push(`${select}
        JOIN unnest($${n - 3}::text[], $${n - 2}::text[], $${n - 1}::timestamptz[], $${n}::timestamptz[])
          AS l(t, id, f, u) ON c.entity_type = l.t AND c.entity_id = l.id
        WHERE (l.f IS NULL OR c.created_at >= l.f) AND (l.u IS NULL OR c.created_at <= l.u)
          AND ${visible}`);
    }
    if (requests.length > 0) {
      const n = params.push(requests);
      parts.push(`${select}
        WHERE c.request_id = ANY($${n}::text[]) AND c.entity_type IN ('citizen', 'card') AND ${visible}`);
    }
    // UNION: bitta qator ikki yo'l bilan topilsa ham bir marta
    return { sql: parts.join('\nUNION\n'), params };
  }

  /** Bitta saqlashdagi qatorlar -> tarix bloki (hodimlar faoliyati lentasi ham shundan foydalanadi) */
  toBlock(
    key: string,
    rows: EntityChangeLog[],
    record: { type: string; id: string },
    names: DisplayNames,
  ): HistoryBlock | null {
    const groups = new Map<string, EntityChangeLog[]>();
    for (const row of rows.sort((a, b) => a.created_at.getTime() - b.created_at.getTime())) {
      const k = `${row.entity_type}:${row.entity_id}`;
      groups.set(k, [...(groups.get(k) ?? []), row]);
    }
    const isOwn = (r: { entity_type: string; entity_id: string }) =>
      r.entity_type === record.type && r.entity_id === record.id;
    const linkColumn = LINK_COLUMN[record.type];

    const changes: HistoryChange[] = [];
    let own: HistoryChange | null = null;
    for (const group of groups.values()) {
      const merged = mergeLogs(group);
      if (!merged) continue;
      const shown = names.describe(merged);
      const link = merged.changes?.[linkColumn];
      let action: HistoryAction = merged.action;
      if (!isOwn(merged) && action === 'UPDATE' && link) {
        if (link.new === record.id) action = 'LINK';
        else if (link.old === record.id) action = 'UNLINK';
      }
      const change: HistoryChange = {
        entity_type: merged.entity_type,
        entity: ENTITY_TYPE_LABELS_UZ[merged.entity_type] ?? shown.entity,
        action,
        record: isOwn(merged) ? null : shown.record,
        fields: shown.fields.filter(
          (f) =>
            !HIDDEN.has(f.field) &&
            (f.old ?? '') !== (f.new ?? '') &&
            (isOwn(merged) || f.field !== linkColumn),
        ),
      };
      if (action === 'UPDATE' && change.fields.length === 0) continue;
      if (isOwn(merged)) own = change;
      else changes.push(change);
    }
    const all = own ? [own, ...changes] : changes;
    const last = rows[rows.length - 1];
    if (all.length === 0 || !last) return null;
    const author = names.describe(last);
    return {
      id: key,
      at: last.created_at,
      actor: author.actor,
      role: author.role,
      source: last.source === ('HTTP' satisfies AuditSource) ? null : SOURCE_LABELS_UZ[last.source],
      // Faqat bog'liq yozuvlar o'zgargan bo'lsa — ularning umumiy harakati
      action: all.every((c) => c.action === all[0].action)
        ? all[0].action
        : (own?.action ?? 'UPDATE'),
      title: blockTitle(own, changes, record.type),
      changes: all,
    };
  }
}

/** "Murojaat kiritildi" yoki "Usul, Muddat; O‘tkazma: Summa" */
export function blockTitle(
  own: HistoryChange | null,
  related: readonly HistoryChange[],
  recordType: string,
): string {
  const entity = ENTITY_TYPE_LABELS_UZ[recordType] ?? 'Yozuv';
  if (own && own.action !== 'UPDATE') {
    return `${entity} ${own.action === 'CREATE' ? 'kiritildi' : ACTION_VERBS[own.action]}`;
  }
  const parts = (own?.fields ?? []).map((f) => f.label);
  const counted = new Map<string, number>();
  for (const c of related) {
    if (c.action === 'UPDATE') {
      parts.push(...c.fields.map((f) => `${c.entity}: ${f.label.toLowerCase()}`));
    } else {
      const text = `${c.entity} ${ACTION_VERBS[c.action]}`;
      counted.set(text, (counted.get(text) ?? 0) + 1);
    }
  }
  for (const [text, n] of counted) parts.push(n > 1 ? `${text} (${n} ta)` : text);
  const unique = [...new Set(parts)];
  const rest = unique.length - TITLE_PARTS;
  return unique.slice(0, TITLE_PARTS).join(', ') + (rest > 0 ? ` va yana ${rest} ta` : '');
}

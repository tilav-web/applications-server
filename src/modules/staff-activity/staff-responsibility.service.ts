import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { normalizePagination } from '../../common/utils/pagination.util';
import { loadStaffDirectory } from '../../common/utils/staff-identity.util';
import { AuditDisplayService } from '../audit/audit-display.service';
import { ENTITY_TYPE_LABELS_UZ } from '../audit/audit-labels';
import {
  RESPONSIBILITY_ENTITY_TYPES,
  type ResponsibilityEntityType,
} from '../responsibilities/responsibility.types';
import { ResponsibilityMatchService } from '../responsibilities/responsibility-match.service';
import { RECORD_TABLES } from '../responsibilities/responsibility-match.util';
import type { StaffResponsibilityQueryDto } from './dto/staff-activity-query.dto';
import { type ResolvedPeriod, resolvePeriod } from './staff-period.util';
import { WORKS_CTE, worksParams } from './staff-works.sql';

/**
 * `changed` — o'zi kiritgan yoki o'zgartirgan; `opened` — faqat ochib ko'rgan;
 * `other` — o'zi tegmagan, lekin boshqa mas'ul kiritgan yoki o'zgartirgan; `untouched` — hech kim.
 */
export type ResponsibleState = 'changed' | 'opened' | 'other' | 'untouched';

export interface ResponsibleTotals {
  total: number;
  changed: number;
  opened: number;
  other: number;
  untouched: number;
  /** Muddati o'tgan va hali yopilmagan murojaatlar */
  overdue: number;
}

export interface ResponsibleRecord {
  entity_type: string;
  entity_id: string;
  created_at: Date;
  deadline_at: Date | null;
  overdue: boolean;
  state: ResponsibleState;
  reasons: string[];
  /** Ustida ishlagan boshqa mas'ullar (users.id) */
  others: string[];
}

const ENTITY_TYPE: Record<ResponsibilityEntityType, string> = {
  APPLICATION: 'application',
  CRIMINAL_CASE: 'criminal_case',
  DETECTED_CRIME: 'detected_crime',
};

export const emptyTotals = (): ResponsibleTotals => ({
  total: 0,
  changed: 0,
  opened: 0,
  other: 0,
  untouched: 0,
  overdue: 0,
});

export function sumResponsible(records: readonly ResponsibleRecord[]): ResponsibleTotals {
  const out = emptyTotals();
  for (const r of records) {
    out.total++;
    out[r.state]++;
    if (r.overdue) out.overdue++;
  }
  return out;
}

@Injectable()
export class StaffResponsibilityService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly matcher: ResponsibilityMatchService,
    private readonly display: AuditDisplayService,
  ) {}

  /**
   * users.id -> davrda tushgan va hozirgi mas'uliyatiga mos yozuvlar. Mas'uliyati bor hodim har doim
   * ro'yxatda (bo'sh bo'lsa ham). Ish davr tugagandan keyin qilingan bo'lsa ham hisobga olinadi.
   */
  async collect(period: ResolvedPeriod): Promise<Map<string, ResponsibleRecord[]>> {
    const assigned = await this.dataSource.query<
      Array<{ user_id: string; entity_type: ResponsibilityEntityType }>
    >('SELECT DISTINCT user_id, entity_type FROM user_responsibilities');
    const out = new Map<string, ResponsibleRecord[]>(assigned.map((r) => [r.user_id, []]));
    // Hech kimga biriktirilmagan tur uchun minglab yozuvni tekshirib o'tirmaymiz
    const kinds = RESPONSIBILITY_ENTITY_TYPES.filter((k) =>
      assigned.some((r) => r.entity_type === k),
    );
    if (kinds.length === 0) return out;

    const [touched, ...perKind] = await Promise.all([
      this.touches(period),
      ...kinds.map(async (kind) => {
        const records = await this.records(kind, period);
        const matches = await this.matcher.findMatches(
          kind,
          records.map((r) => r.id),
        );
        return { kind, records: new Map(records.map((r) => [r.id, r])), matches };
      }),
    ]);

    for (const { kind, records, matches } of perKind) {
      const owners = new Map<string, string[]>();
      for (const m of matches) {
        owners.set(m.record_id, [...(owners.get(m.record_id) ?? []), m.user_id]);
      }
      for (const m of matches) {
        const rec = records.get(m.record_id);
        if (!rec) continue;
        const work = touched.get(`${ENTITY_TYPE[kind]}:${m.record_id}`);
        const mine = work?.get(m.user_id);
        const others = (owners.get(m.record_id) ?? []).filter(
          (u) => u !== m.user_id && work?.get(u) === 'changed',
        );
        const list = out.get(m.user_id) ?? [];
        list.push({
          entity_type: ENTITY_TYPE[kind],
          entity_id: m.record_id,
          created_at: rec.created_at,
          deadline_at: rec.deadline_at,
          overdue: rec.overdue,
          state: mine ?? (others.length > 0 ? 'other' : 'untouched'),
          reasons: m.reasons,
          others,
        });
        out.set(m.user_id, list);
      }
    }
    return out;
  }

  /** Bitta hodim: sonlar va yozuvlar ro'yxati (eng eskisi birinchi — uzoq kutgani) */
  async getForUser(authId: string, q: StaffResponsibilityQueryDto) {
    const { page, limit } = normalizePagination(q.page, q.limit, 20, 100);
    return this.list(authId, q, page, limit);
  }

  async list(authId: string, q: StaffResponsibilityQueryDto, page: number, limit: number) {
    const [all, staff] = await Promise.all([
      this.collect(resolvePeriod(q)),
      loadStaffDirectory(this.dataSource),
    ]);
    const records = all.get(staff.fromLog(authId)?.user_id ?? '');
    const shown = (records ?? [])
      .filter((r) => !q.state || (q.state === 'overdue' ? r.overdue : r.state === q.state))
      .sort((a, b) => a.created_at.getTime() - b.created_at.getTime());
    const part = shown.slice((page - 1) * limit, page * limit);
    const names = await this.display.recordNames(part);
    return {
      /** Mas'uliyat biriktirilganmi */
      assigned: records !== undefined,
      totals: sumResponsible(records ?? []),
      items: part.map((r) => ({
        ...r,
        entity: ENTITY_TYPE_LABELS_UZ[r.entity_type],
        record: names.get(`${r.entity_type}:${r.entity_id}`)?.name ?? null,
        others: r.others.map((id) => staff.fromUserId(id)?.name ?? 'Hodim'),
      })),
      meta: { total: shown.length, page, limit, hasNextPage: page * limit < shown.length },
    };
  }

  private records(kind: ResponsibilityEntityType, period: ResolvedPeriod) {
    const isApp = kind === 'APPLICATION';
    return this.dataSource.query<
      Array<{ id: string; created_at: Date; deadline_at: Date | null; overdue: boolean }>
    >(
      // Muddat qoidasi murojaatlar ro'yxatidagi "Muddati o'tgan" filtri bilan bir xil
      `SELECT a.id, a.created_at,
              ${isApp ? 'a.deadline_at' : 'NULL::timestamptz AS deadline_at'},
              ${isApp ? 'COALESCE((s.tracks_sla OR s.id IS NULL) AND a.deadline_at < now(), false)' : 'false'} AS overdue
       FROM ${RECORD_TABLES[kind]} a
       ${isApp ? 'LEFT JOIN application_statuses s ON s.id = a.status_id' : ''}
       WHERE a.is_deleted = false AND a.created_at BETWEEN $1 AND $2`,
      [period.start, period.end],
    );
  }

  /** `tur:id` -> users.id -> nima qilgan (davr boshidan hozirgacha) */
  private async touches(
    period: ResolvedPeriod,
  ): Promise<Map<string, Map<string, 'changed' | 'opened'>>> {
    const rows = await this.dataSource.query<
      Array<{ user_id: string; entity_type: string; entity_id: string; changed: boolean }>
    >(
      `WITH ${WORKS_CTE}
       SELECT w.user_id, w.entity_type, w.entity_id, bool_or(w.kind <> 'viewed') AS changed
       FROM works w
       WHERE w.kind IN ('created', 'changed', 'status', 'viewed')
         AND w.entity_type IN ('application', 'criminal_case', 'detected_crime')
         AND w.entity_id IS NOT NULL
       GROUP BY 1, 2, 3`,
      worksParams({ start: period.start, end: new Date() }),
    );
    const out = new Map<string, Map<string, 'changed' | 'opened'>>();
    for (const r of rows) {
      const key = `${r.entity_type}:${r.entity_id}`;
      const users = out.get(key) ?? new Map<string, 'changed' | 'opened'>();
      out.set(key, users.set(r.user_id, r.changed ? 'changed' : 'opened'));
    }
    return out;
  }
}

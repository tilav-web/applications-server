import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { loadStaffDirectory, type StaffIdentity } from '../../common/utils/staff-identity.util';
import { tashkentDayStart, toTashkentYmd } from '../../common/utils/tashkent-date.util';
import { roleLabel } from '../audit/audit-labels';
import type { StaffPeriodDto } from './dto/staff-activity-query.dto';
import { type ResolvedPeriod, resolvePeriod } from './staff-period.util';
import { StaffResponsibilityService, sumResponsible } from './staff-responsibility.service';
import { ACTION_KINDS, NOT_REPEATED, WORKS_CTE, worksParams } from './staff-works.sql';

/** Ko'rsatkichlar; `null` — davrda bu ma'lumot hali yig'ilmagan */
export interface StaffMetrics {
  active_minutes: number | null;
  created: number;
  changed: number | null;
  status_changed: number;
  viewed: number | null;
  exported: number | null;
  imported: number;
}

export interface StaffRow extends StaffMetrics {
  /** auth.id — "Hodimlar" sahifasidagi bilan bir xil */
  id: string;
  name: string;
  role: string;
  role_label: string;
  /** Daqiqagacha yaxlitlangan (ETag buzilmasin); null — hech qachon kirmagan */
  last_active_at: string | null;
  /** Davrda biror ish qilgan yoki kirgan */
  active: boolean;
}

export interface StaffOverviewRow extends StaffRow {
  /** Mas'uliyatiga mos yozuvlar va shundan ishlagani; null — mas'uliyat belgilanmagan */
  responsible: { total: number; worked: number } | null;
}

/** Har ko'rsatkich qaysi kundan yig'ilgani (Toshkent, YYYY-MM-DD) */
export interface TrackedSince {
  changed: string | null;
  audit: string | null;
  active: string | null;
}

const EMPTY_WORKS = {
  created: 0,
  changed: 0,
  status_changed: 0,
  viewed: 0,
  exported: 0,
  imported: 0,
};
type WorkCounts = typeof EMPTY_WORKS;

const METRICS_SQL = `
  (count(DISTINCT (w.entity_type, w.entity_id)) FILTER (WHERE w.kind = 'created'))::int AS created,
  (count(DISTINCT (w.entity_type, w.entity_id)) FILTER (WHERE w.kind = 'changed'))::int AS changed,
  (count(DISTINCT w.entity_id) FILTER (WHERE w.kind = 'status'))::int AS status_changed,
  (count(DISTINCT (w.entity_type, w.entity_id)) FILTER (WHERE w.kind = 'viewed'))::int AS viewed,
  (count(*) FILTER (WHERE w.kind = 'export'))::int AS exported,
  (count(*) FILTER (WHERE w.kind = 'import'))::int AS imported`;

const IS_ACTION = `w.kind IN (${ACTION_KINDS.map((k) => `'${k}'`).join(', ')}) AND ${NOT_REPEATED}`;
const LOCAL = `(w.at AT TIME ZONE 'Asia/Tashkent')`;
const DAY_MS = 24 * 3600_000;

const toMinute = (at: Date | null): string | null =>
  at ? new Date(Math.floor(at.getTime() / 60_000) * 60_000).toISOString() : null;

@Injectable()
export class StaffOverviewService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly responsibility: StaffResponsibilityService,
  ) {}

  async getOverview(q: StaffPeriodDto) {
    const period = resolvePeriod(q);
    const [directory, since, works, minutes, last, responsible] = await Promise.all([
      loadStaffDirectory(this.dataSource),
      this.trackedSince(),
      this.dataSource.query<Array<WorkCounts & { user_id: string }>>(
        `WITH ${WORKS_CTE} SELECT w.user_id, ${METRICS_SQL} FROM works w GROUP BY w.user_id`,
        worksParams(period),
      ),
      this.dataSource.query<Array<{ user_id: string; minutes: number }>>(
        `SELECT user_id, sum(active_minutes)::int AS minutes FROM user_activity_days
         WHERE day BETWEEN $1::date AND $2::date GROUP BY user_id`,
        [period.start_day, period.end_day],
      ),
      this.lastActivity(),
      this.responsibility.collect(period),
    ]);
    const worksOf = new Map(works.map((r) => [r.user_id, r]));
    const minutesOf = new Map(minutes.map((r) => [r.user_id, r.minutes]));

    const responsibleOf = (userId: string) => {
      const records = responsible.get(userId);
      if (!records) return null;
      const t = sumResponsible(records);
      return { total: t.total, worked: t.changed + t.opened };
    };

    const items: StaffOverviewRow[] = directory.all
      .map((s) => ({
        ...this.person(s, last.get(s.user_id) ?? null),
        // Davrda qatori bor hodimning kirishi ham faollik
        active: worksOf.has(s.user_id) || minutesOf.has(s.user_id),
        ...this.metrics(
          worksOf.get(s.user_id) ?? EMPTY_WORKS,
          minutesOf.get(s.user_id) ?? 0,
          period,
          since,
        ),
        responsible: responsibleOf(s.user_id),
      }))
      .sort((a, b) => a.name.localeCompare(b.name, 'uz'));

    return {
      period: { start_day: period.start_day, end_day: period.end_day },
      tracked_since: since,
      items,
    };
  }

  async getUser(authId: string, q: StaffPeriodDto) {
    const period = resolvePeriod(q);
    const staff = await this.findStaff(authId);
    const params = worksParams(period, staff.user_id);
    const [since, [counts], cells, days, last] = await Promise.all([
      this.trackedSince(),
      this.dataSource.query<WorkCounts[]>(
        `WITH ${WORKS_CTE} SELECT ${METRICS_SQL} FROM works w`,
        params,
      ),
      this.dataSource.query<Array<{ day: string; hour: number; works: number; viewed: number }>>(
        `WITH ${WORKS_CTE}
         SELECT ${LOCAL}::date::text AS day, extract(hour FROM ${LOCAL})::int AS hour,
                (count(*) FILTER (WHERE ${IS_ACTION}))::int AS works,
                (count(*) FILTER (WHERE w.kind = 'viewed'))::int AS viewed
         FROM works w GROUP BY 1, 2`,
        params,
      ),
      this.dataSource.query<
        Array<{
          day: string;
          minutes: number;
          sections: Record<string, number>;
          hours: Record<string, number>;
        }>
      >(
        `SELECT day::text, active_minutes AS minutes, sections, hours FROM user_activity_days
         WHERE user_id = $1 AND day BETWEEN $2::date AND $3::date`,
        [staff.user_id, period.start_day, period.end_day],
      ),
      this.lastActivity(staff.user_id),
    ]);

    const minutesByDay = new Map(days.map((d) => [d.day, d.minutes]));
    const workByDay = new Map<string, { works: number; viewed: number }>();
    const hours = Array.from({ length: 24 }, (_, hour) => ({
      hour,
      minutes: 0,
      works: 0,
      viewed: 0,
    }));
    for (const c of cells) {
      const day = workByDay.get(c.day) ?? { works: 0, viewed: 0 };
      day.works += c.works;
      day.viewed += c.viewed;
      workByDay.set(c.day, day);
      hours[c.hour].works += c.works;
      hours[c.hour].viewed += c.viewed;
    }
    const sections = new Map<string, number>();
    for (const d of days) {
      for (const [h, n] of Object.entries(d.hours)) if (hours[+h]) hours[+h].minutes += n;
      for (const [s, n] of Object.entries(d.sections)) sections.set(s, (sections.get(s) ?? 0) + n);
    }

    return {
      period: { start_day: period.start_day, end_day: period.end_day },
      tracked_since: since,
      user: {
        ...this.person(staff, last.get(staff.user_id) ?? null),
        active: cells.length > 0 || days.length > 0,
        ...this.metrics(
          counts ?? EMPTY_WORKS,
          days.reduce((sum, d) => sum + d.minutes, 0),
          period,
          since,
        ),
      },
      days: this.dayList(period, since, workByDay.keys()).map((day) => ({
        day,
        minutes: since.active && day >= since.active ? (minutesByDay.get(day) ?? 0) : null,
        works: workByDay.get(day)?.works ?? 0,
        viewed: since.audit && day >= since.audit ? (workByDay.get(day)?.viewed ?? 0) : null,
      })),
      hours,
      sections: [...sections]
        .map(([section, m]) => ({ section, minutes: m }))
        .sort((a, b) => b.minutes - a.minutes),
    };
  }

  async findStaff(authId: string): Promise<StaffIdentity> {
    const staff = (await loadStaffDirectory(this.dataSource)).fromLog(authId);
    if (!staff) throw new NotFoundException('Hodim topilmadi');
    return staff;
  }

  async trackedSince(): Promise<TrackedSince> {
    const [row] = await this.dataSource.query<
      Array<{ changed: Date | null; audit: Date | null; active: string | null }>
    >(
      `SELECT (SELECT min(created_at) FROM entity_change_logs) AS changed,
              (SELECT min(created_at) FROM audit_logs) AS audit,
              (SELECT min(day)::text FROM user_activity_days) AS active`,
    );
    return {
      changed: row.changed && toTashkentYmd(row.changed),
      audit: row.audit && toTashkentYmd(row.audit),
      active: row.active,
    };
  }

  /** Butun davr bo'yicha eng oxirgi faollik; fon so'rovlari (AI token, sozlama) hisobga olinmaydi */
  private async lastActivity(userId: string | null = null): Promise<Map<string, Date>> {
    const rows = await this.dataSource.query<Array<{ user_id: string; at: Date }>>(
      `WITH staff AS (
         SELECT u.id AS user_id, a.id::text AS auth_id, lower(a.username) AS login
         FROM users u JOIN auth a ON a.id = u.auth_id WHERE $1::uuid IS NULL OR u.id = $1::uuid
       )
       SELECT user_id, max(at) AS at FROM (
         SELECT user_id, last_active_at AS at FROM user_activity_days
         UNION ALL
         -- Guruhlab olinadi: har hodimga alohida max() hech narsa qilmagan hodim uchun butun
         -- jurnalni o'qib chiqardi (0.5 s)
         SELECT s.user_id, max(c.created_at) FROM entity_change_logs c
         JOIN staff s ON s.auth_id = c.user_id WHERE c.source = 'HTTP' GROUP BY 1
         UNION ALL
         SELECT changed_by_id, max(created_at) FROM application_status_history GROUP BY 1
         UNION ALL
         SELECT s.user_id, max(a.created_at) FROM audit_logs a JOIN staff s ON s.auth_id = a.user_id
         WHERE a.is_success AND a.path NOT LIKE '/auth/agent-token%'
           AND a.action NOT IN ('AGENT_TOKEN_ISSUED', 'AI_AGENT_QUERY', 'PROFILE_UPDATE') GROUP BY 1
         UNION ALL
         SELECT s.user_id, a.created_at FROM audit_logs a JOIN staff s ON s.login = lower(a.username)
         WHERE a.action = 'LOGIN_SUCCESS' AND a.is_success AND a.user_id IS NULL
       ) x WHERE at IS NOT NULL AND user_id IN (SELECT user_id FROM staff) GROUP BY user_id`,
      [userId],
    );
    return new Map(rows.map((r) => [r.user_id, r.at]));
  }

  private person(s: StaffIdentity, last: Date | null) {
    return {
      id: s.auth_id,
      name: s.name,
      role: s.role,
      role_label: roleLabel(s.role),
      last_active_at: toMinute(last),
    };
  }

  private metrics(
    w: WorkCounts,
    minutes: number,
    period: ResolvedPeriod,
    since: TrackedSince,
  ): StaffMetrics {
    const collected = (from: string | null) => from !== null && period.end_day >= from;
    return {
      active_minutes: collected(since.active) ? minutes : null,
      created: w.created,
      changed: collected(since.changed) ? w.changed : null,
      status_changed: w.status_changed,
      viewed: collected(since.audit) ? w.viewed : null,
      exported: collected(since.audit) ? w.exported : null,
      imported: w.imported,
    };
  }

  /** Davrdagi hamma kun; tizim ishlamagan eski kunlar tushirib qoldiriladi */
  private dayList(period: ResolvedPeriod, since: TrackedSince, worked: Iterable<string>): string[] {
    const first = [since.audit, since.changed, since.active, ...worked]
      .filter((d): d is string => !!d)
      .sort()[0];
    const from = first && first > period.start_day ? first : period.start_day;
    const out: string[] = [];
    for (
      let t = tashkentDayStart(from).getTime();
      t <= tashkentDayStart(period.end_day).getTime();
      t += DAY_MS
    ) {
      out.push(toTashkentYmd(new Date(t)));
    }
    return out;
  }
}

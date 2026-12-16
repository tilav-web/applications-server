import {
  resolveTashkentRange,
  tashkentDayEnd,
  tashkentDayStart,
  toTashkentYmd,
} from '../../common/utils/tashkent-date.util';
import type { AgentPeriod } from './dto/agent-query.dto';

/**
 * Agent periods use the same windows as the site's statistics (`resolveTashkentRange`):
 * `week` is the last 7 days including today, `month` and `year` are calendar ones.
 * So "Bu oy" in the agent and "Dekabr" on the statistics page give the same numbers.
 */
export function agentPeriodStart(period: AgentPeriod = 'all', now: Date = new Date()): Date | null {
  return resolveTashkentRange(period, undefined, undefined, now)?.start ?? null;
}

/** Start of the period as `YYYY-MM-DD` (Tashkent), for `date_from` filters. */
export function agentPeriodStartYmd(
  period: AgentPeriod = 'all',
  now: Date = new Date(),
): string | undefined {
  const start = agentPeriodStart(period, now);
  return start ? toTashkentYmd(start) : undefined;
}

const UZ_MONTHS = [
  'yanvar',
  'fevral',
  'mart',
  'aprel',
  'may',
  'iyun',
  'iyul',
  'avgust',
  'sentabr',
  'oktabr',
  'noyabr',
  'dekabr',
] as const;

function dayMonth(ymd: string): { day: number; month: string } {
  return { day: Number(ymd.slice(8, 10)), month: UZ_MONTHS[Number(ymd.slice(5, 7)) - 1] ?? '' };
}

/**
 * Period with its dates, so the reader knows exactly what was counted:
 * "Bugun, 16-dekabr", "Oxirgi 7 kun, 10–16-dekabr", "1–16-dekabr", "2026-yil", "Jami davr".
 */
export function agentPeriodLabel(period: AgentPeriod = 'all', now: Date = new Date()): string {
  const today = toTashkentYmd(now);
  const t = dayMonth(today);
  switch (period) {
    case 'today':
      return `Bugun, ${t.day}-${t.month}`;
    case 'week': {
      const start = agentPeriodStart('week', now);
      const s = dayMonth(start ? toTashkentYmd(start) : today);
      const range =
        s.month === t.month
          ? `${s.day}–${t.day}-${t.month}`
          : `${s.day}-${s.month} – ${t.day}-${t.month}`;
      return `Oxirgi 7 kun, ${range}`;
    }
    case 'month':
      return t.day === 1 ? `1-${t.month}` : `1–${t.day}-${t.month}`;
    case 'year':
      return `${today.slice(0, 4)}-yil`;
    default:
      return 'Jami davr';
  }
}

export interface AgentRange {
  start: Date | null;
  end: Date | null;
  label: string;
  custom: boolean;
  dateFrom?: string;
  dateTo?: string;
}

/** Optional explicit calendar-day range (Tashkent) that overrides `period`. */
export interface AgentDateRangeInput {
  dateFrom?: string;
  dateTo?: string;
}

function validYmd(s?: string | null): string | undefined {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return undefined;
  const t = Date.parse(`${s}T00:00:00.000Z`);
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== s) return undefined;
  return s;
}

function customLabel(from: string, to: string): string {
  const f = dayMonth(from);
  const t = dayMonth(to);
  const fy = from.slice(0, 4);
  const ty = to.slice(0, 4);
  if (from === to) return `${f.day}-${f.month} ${fy}`;
  const lastDay = new Date(Date.UTC(Number(fy), Number(from.slice(5, 7)), 0)).getUTCDate();
  if (from.slice(0, 7) === to.slice(0, 7) && f.day === 1 && t.day === lastDay) {
    return `${fy}-yil ${f.month}`;
  }
  if (fy === ty) return `${f.day}-${f.month} – ${t.day}-${t.month} ${ty}`;
  return `${f.day}-${f.month} ${fy} – ${t.day}-${t.month} ${ty}`;
}

/**
 * Resolves the window an agent endpoint should use. Valid `dateFrom`/`dateTo`
 * (YYYY-MM-DD, Tashkent days) win over `period`; otherwise the period applies.
 */
export function resolveAgentRange(
  period: AgentPeriod = 'all',
  dateFrom?: string,
  dateTo?: string,
  now: Date = new Date(),
): AgentRange {
  let from = validYmd(dateFrom);
  let to = validYmd(dateTo);
  if (!from && !to) {
    return {
      start: agentPeriodStart(period, now),
      end: null,
      label: agentPeriodLabel(period, now),
      custom: false,
    };
  }
  const today = toTashkentYmd(now);
  if (from && to && from > to) [from, to] = [to, from];
  const labelFrom = from ?? '1970-01-01';
  const effTo = to ?? today;
  const label = from
    ? customLabel(labelFrom, effTo)
    : `${dayMonth(effTo).day}-${dayMonth(effTo).month} ${effTo.slice(0, 4)} gacha`;
  return {
    start: from ? tashkentDayStart(from) : null,
    end: tashkentDayEnd(effTo),
    label,
    custom: true,
    dateFrom: from,
    dateTo: to ?? (from ? effTo : undefined),
  };
}

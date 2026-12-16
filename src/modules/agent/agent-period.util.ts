import { resolveTashkentRange, toTashkentYmd } from '../../common/utils/tashkent-date.util';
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

/**
 * Asia/Tashkent (UTC+5, no DST) date helpers.
 * Pure functions: independent of process TZ.
 */

export const TASHKENT_OFFSET_HOURS = 5;
export const TASHKENT_OFFSET_MS = TASHKENT_OFFSET_HOURS * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export function tashkentDayStart(ymd: string): Date {
  return new Date(`${ymd}T00:00:00.000+05:00`);
}

export function tashkentDayEnd(ymd: string): Date {
  return new Date(`${ymd}T23:59:59.999+05:00`);
}

/** YYYY-MM-DD of the instant as seen in Tashkent. */
export function toTashkentYmd(d: Date): string {
  return new Date(d.getTime() + TASHKENT_OFFSET_MS).toISOString().slice(0, 10);
}

/** Hour (0-23) of the instant in Tashkent. */
export function tashkentHour(d: Date): number {
  return new Date(d.getTime() + TASHKENT_OFFSET_MS).getUTCHours();
}

function addDaysYmd(ymd: string, days: number): string {
  const t = Date.parse(`${ymd}T00:00:00.000Z`) + days * DAY_MS;
  return new Date(t).toISOString().slice(0, 10);
}

function isValidYmd(s: string | undefined | null): s is string {
  if (!s || !/^\d{4}-\d{2}-\d{2}/.test(s)) return false;
  const ymd = s.slice(0, 10);
  const t = Date.parse(`${ymd}T00:00:00.000Z`);
  // round-trip: 2026-02-30 would roll over to 2026-03-02
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === ymd;
}

/**
 * Resolve a period key into an inclusive [start, end] range in Tashkent time.
 * Returns null for 'all' (unbounded) or unknown/invalid custom input.
 * - today: today 00:00 .. 23:59:59.999
 * - week: last 7 days inclusive of today (today-6 .. today)
 * - month / year: current calendar month / year
 * - custom: startDate..endDate (YYYY-MM-DD or ISO; first 10 chars), either side optional
 */
export function resolveTashkentRange(
  period: string | undefined,
  startDate?: string,
  endDate?: string,
  now: Date = new Date(),
): { start: Date; end: Date } | null {
  const key = (period || '').toLowerCase();
  const today = toTashkentYmd(now);

  switch (key) {
    case 'today':
      return { start: tashkentDayStart(today), end: tashkentDayEnd(today) };
    case 'week':
      return { start: tashkentDayStart(addDaysYmd(today, -6)), end: tashkentDayEnd(today) };
    case 'month': {
      const ym = today.slice(0, 7);
      const [y, m] = ym.split('-').map(Number);
      const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
      return {
        start: tashkentDayStart(`${ym}-01`),
        end: tashkentDayEnd(`${ym}-${String(lastDay).padStart(2, '0')}`),
      };
    }
    case 'year': {
      const y = today.slice(0, 4);
      return { start: tashkentDayStart(`${y}-01-01`), end: tashkentDayEnd(`${y}-12-31`) };
    }
    case 'custom': {
      const s = isValidYmd(startDate) ? startDate.slice(0, 10) : null;
      const e = isValidYmd(endDate) ? endDate.slice(0, 10) : null;
      if (!s && !e) return null;
      let start = s ? tashkentDayStart(s) : null;
      let end = e ? tashkentDayEnd(e) : null;
      if (start && end && end.getTime() < start.getTime()) {
        const ss = e as string;
        const ee = s as string;
        start = tashkentDayStart(ss);
        end = tashkentDayEnd(ee);
      }
      return {
        start: start ?? tashkentDayStart('1970-01-01'),
        end: end ?? tashkentDayEnd(today),
      };
    }
    default:
      return null;
  }
}

/**
 * Previous comparison period. today -> yesterday; week -> preceding 7 days;
 * month -> previous calendar month clipped to the same elapsed day-of-month;
 * year -> previous year clipped to the same month/day; anything else -> equal-length preceding window.
 */
export function previousTashkentRange(
  period: string | undefined,
  range: { start: Date; end: Date },
  now: Date = new Date(),
): { start: Date; end: Date } | null {
  const key = (period || '').toLowerCase();
  if (key === 'all') return null;
  const today = toTashkentYmd(now);
  const [y, m, d] = today.split('-').map(Number);
  if (key === 'today') {
    const prev = addDaysYmd(today, -1);
    return { start: tashkentDayStart(prev), end: tashkentDayEnd(prev) };
  }
  if (key === 'week') {
    return {
      start: tashkentDayStart(addDaysYmd(today, -13)),
      end: tashkentDayEnd(addDaysYmd(today, -7)),
    };
  }
  if (key === 'month') {
    const py = m === 1 ? y - 1 : y;
    const pm = m === 1 ? 12 : m - 1;
    const lastDay = new Date(Date.UTC(py, pm, 0)).getUTCDate();
    const ym = `${py}-${String(pm).padStart(2, '0')}`;
    return {
      start: tashkentDayStart(`${ym}-01`),
      end: tashkentDayEnd(`${ym}-${String(Math.min(d, lastDay)).padStart(2, '0')}`),
    };
  }
  if (key === 'year') {
    const lastDay = new Date(Date.UTC(y - 1, m, 0)).getUTCDate();
    const mm = String(m).padStart(2, '0');
    return {
      start: tashkentDayStart(`${y - 1}-01-01`),
      end: tashkentDayEnd(`${y - 1}-${mm}-${String(Math.min(d, lastDay)).padStart(2, '0')}`),
    };
  }
  if (key === 'custom') {
    // Aynan bitta to'liq kalendar oy (1-sana .. oxirgi sana) -> oldingi kalendar oy
    const sYmd = toTashkentYmd(range.start);
    const eYmd = toTashkentYmd(range.end);
    const [sy, sm, sd] = sYmd.split('-').map(Number);
    const lastDay = new Date(Date.UTC(sy, sm, 0)).getUTCDate();
    if (sd === 1 && sYmd.slice(0, 7) === eYmd.slice(0, 7) && Number(eYmd.slice(8)) === lastDay) {
      const py = sm === 1 ? sy - 1 : sy;
      const pm = sm === 1 ? 12 : sm - 1;
      const ym = `${py}-${String(pm).padStart(2, '0')}`;
      const pLast = new Date(Date.UTC(py, pm, 0)).getUTCDate();
      return {
        start: tashkentDayStart(`${ym}-01`),
        end: tashkentDayEnd(`${ym}-${String(pLast).padStart(2, '0')}`),
      };
    }
  }
  const duration = Math.max(range.end.getTime() - range.start.getTime() + 1, 1000);
  return {
    start: new Date(range.start.getTime() - duration),
    end: new Date(range.start.getTime() - 1),
  };
}

/**
 * ExcelJS returns date cells as Date objects whose UTC components hold the sheet's wall-clock
 * time (and serial numbers have no zone either). Interpret that wall-clock as Tashkent time.
 */
export function excelWallClockToTashkent(d: Date): Date {
  return new Date(d.getTime() - TASHKENT_OFFSET_MS);
}

/** Excel serial number (days since 1899-12-30, fraction = time of day) -> Tashkent instant. */
export function excelSerialToTashkent(serial: number): Date {
  const wallMs = Math.round((Date.UTC(1899, 11, 30) + serial * 86400000) / 1000) * 1000;
  return excelWallClockToTashkent(new Date(wallMs));
}

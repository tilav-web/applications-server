import {
  excelSerialToTashkent,
  excelWallClockToTashkent,
  previousTashkentRange,
  resolveTashkentRange,
  tashkentDayEnd,
  tashkentDayStart,
  tashkentHour,
  toTashkentYmd,
} from './tashkent-date.util';

describe('tashkent-date.util', () => {
  it('day start/end are +05:00 bounds', () => {
    expect(tashkentDayStart('2026-12-12').toISOString()).toBe('2026-12-11T19:00:00.000Z');
    expect(tashkentDayEnd('2026-12-12').toISOString()).toBe('2026-12-12T18:59:59.999Z');
  });

  it('toTashkentYmd handles the 00:00-05:00 window where UTC date is previous day', () => {
    expect(toTashkentYmd(new Date('2026-11-30T19:00:00Z'))).toBe('2026-12-01');
    expect(toTashkentYmd(new Date('2026-11-30T23:59:59Z'))).toBe('2026-12-01');
    expect(toTashkentYmd(new Date('2026-11-30T18:59:59.999Z'))).toBe('2026-11-30');
    expect(toTashkentYmd(new Date('2026-12-01T00:00:00Z'))).toBe('2026-12-01');
  });

  it('tashkentHour returns Tashkent hour', () => {
    expect(tashkentHour(new Date('2026-12-11T19:00:00Z'))).toBe(0);
    expect(tashkentHour(new Date('2026-12-12T00:00:00Z'))).toBe(5);
    expect(tashkentHour(new Date('2026-12-12T18:59:59Z'))).toBe(23);
  });

  it('month: case on 1st 00:00 Tashkent belongs to the new month', () => {
    const now = new Date('2026-12-12T10:00:00Z');
    const r = resolveTashkentRange('month', undefined, undefined, now)!;
    const caseAt = new Date('2026-12-01T00:00:00+05:00'); // 2026-11-30T19:00Z
    expect(caseAt.getTime()).toBeGreaterThanOrEqual(r.start.getTime());
    expect(caseAt.getTime()).toBeLessThanOrEqual(r.end.getTime());
    expect(r.start.toISOString()).toBe('2026-11-30T19:00:00.000Z');
    expect(r.end.toISOString()).toBe('2026-12-31T18:59:59.999Z');
    const prev = new Date('2026-11-30T23:59:59+05:00');
    expect(prev.getTime()).toBeLessThan(r.start.getTime());
  });

  it('month uses Tashkent date even when UTC is still the previous month', () => {
    const now = new Date('2026-11-30T20:00:00Z'); // 01:00 Dec 1 Tashkent
    const r = resolveTashkentRange('month', undefined, undefined, now)!;
    expect(toTashkentYmd(r.start)).toBe('2026-12-01');
  });

  it('month handles February (leap year)', () => {
    const r = resolveTashkentRange(
      'month',
      undefined,
      undefined,
      new Date('2028-02-10T00:00:00Z'),
    )!;
    expect(toTashkentYmd(r.end)).toBe('2028-02-29');
  });

  it('year is the calendar year', () => {
    const r = resolveTashkentRange('year', undefined, undefined, new Date('2026-12-12T00:00:00Z'))!;
    expect(r.start.toISOString()).toBe('2025-12-31T19:00:00.000Z');
    expect(toTashkentYmd(r.end)).toBe('2026-12-31');
  });

  it('week is last 7 days inclusive of today', () => {
    const r = resolveTashkentRange('week', undefined, undefined, new Date('2026-12-12T10:00:00Z'))!;
    expect(toTashkentYmd(r.start)).toBe('2026-12-06');
    expect(toTashkentYmd(r.end)).toBe('2026-12-12');
    const days = Math.round((r.end.getTime() + 1 - r.start.getTime()) / 86400000);
    expect(days).toBe(7);
  });

  it('week crossing month boundary', () => {
    const r = resolveTashkentRange('week', undefined, undefined, new Date('2026-12-02T10:00:00Z'))!;
    expect(toTashkentYmd(r.start)).toBe('2026-11-26');
  });

  it('today in the 00:00-05:00 Tashkent window', () => {
    const now = new Date('2026-12-11T20:30:00Z'); // 01:30 Dec 12 Tashkent
    const r = resolveTashkentRange('today', undefined, undefined, now)!;
    expect(toTashkentYmd(r.start)).toBe('2026-12-12');
    expect(r.start.toISOString()).toBe('2026-12-11T19:00:00.000Z');
  });

  it('custom is inclusive of the end day, accepts ISO strings', () => {
    const r = resolveTashkentRange('custom', '2026-12-01T00:00:00.000Z', '2026-12-10')!;
    expect(r.start.toISOString()).toBe('2026-11-30T19:00:00.000Z');
    expect(r.end.toISOString()).toBe('2026-12-10T18:59:59.999Z');
  });

  it('custom swaps reversed bounds and handles open ends', () => {
    const r = resolveTashkentRange('custom', '2026-12-10', '2026-12-01')!;
    expect(toTashkentYmd(r.start)).toBe('2026-12-01');
    expect(toTashkentYmd(r.end)).toBe('2026-12-10');
    expect(resolveTashkentRange('custom')).toBeNull();
    expect(resolveTashkentRange('custom', 'garbage')).toBeNull();
    const open = resolveTashkentRange(
      'custom',
      '2026-12-01',
      undefined,
      new Date('2026-12-12T00:00:00Z'),
    )!;
    expect(toTashkentYmd(open.end)).toBe('2026-12-12');
  });

  it('all / unknown return null', () => {
    expect(resolveTashkentRange('all')).toBeNull();
    expect(resolveTashkentRange(undefined)).toBeNull();
  });

  it('applications UTC-midnight date lands on the right Tashkent day/month', () => {
    const appDate = new Date('2026-12-12T00:00:00Z');
    const inRange = (r: { start: Date; end: Date } | null) =>
      !!r && appDate >= r.start && appDate <= r.end;
    expect(
      inRange({ start: tashkentDayStart('2026-12-12'), end: tashkentDayEnd('2026-12-12') }),
    ).toBe(true);
    expect(
      inRange({ start: tashkentDayStart('2026-12-11'), end: tashkentDayEnd('2026-12-11') }),
    ).toBe(false);
    expect(
      inRange({ start: tashkentDayStart('2026-12-13'), end: tashkentDayEnd('2026-12-13') }),
    ).toBe(false);
    expect(
      inRange(
        resolveTashkentRange('month', undefined, undefined, new Date('2026-12-20T00:00:00Z')),
      ),
    ).toBe(true);
    expect(
      inRange(
        resolveTashkentRange('month', undefined, undefined, new Date('2026-11-20T00:00:00Z')),
      ),
    ).toBe(false);
    // first of month stays in its month
    const first = new Date('2026-12-01T00:00:00Z');
    const dec = resolveTashkentRange(
      'month',
      undefined,
      undefined,
      new Date('2026-12-20T00:00:00Z'),
    )!;
    const nov = resolveTashkentRange(
      'month',
      undefined,
      undefined,
      new Date('2026-11-20T00:00:00Z'),
    )!;
    expect(first >= dec.start && first <= dec.end).toBe(true);
    expect(first >= nov.start && first <= nov.end).toBe(false);
  });
});

describe('excel wall-clock helpers', () => {
  it('Date holding wall-clock as UTC becomes the Tashkent instant', () => {
    const d = excelWallClockToTashkent(new Date('2026-12-01T00:00:00Z'));
    expect(d.toISOString()).toBe('2026-11-30T19:00:00.000Z');
    expect(toTashkentYmd(d)).toBe('2026-12-01');
  });

  it('serial numbers: integer is midnight Tashkent, fraction is time of day', () => {
    // 46357 = 2026-12-01
    const d = excelSerialToTashkent(46357);
    expect(toTashkentYmd(d)).toBe('2026-12-01');
    expect(d.toISOString()).toBe('2026-11-30T19:00:00.000Z');
    const noon = excelSerialToTashkent(46357.5);
    expect(noon.toISOString()).toBe('2026-12-01T07:00:00.000Z');
  });
});

describe('previousTashkentRange / validation', () => {
  const now = new Date('2026-12-12T10:00:00Z');
  const cur = (p: string) => resolveTashkentRange(p, undefined, undefined, now)!;

  it('month compares Dec 1-12 with Nov 1-12', () => {
    const p = previousTashkentRange('month', cur('month'), now)!;
    expect(toTashkentYmd(p.start)).toBe('2026-11-01');
    expect(toTashkentYmd(p.end)).toBe('2026-11-12');
  });

  it('month clips to last day of shorter previous month and wraps year', () => {
    const n = new Date('2026-03-31T10:00:00Z');
    const p = previousTashkentRange(
      'month',
      resolveTashkentRange('month', undefined, undefined, n)!,
      n,
    )!;
    expect(toTashkentYmd(p.end)).toBe('2026-02-28');
    const j = new Date('2026-01-15T10:00:00Z');
    const pj = previousTashkentRange(
      'month',
      resolveTashkentRange('month', undefined, undefined, j)!,
      j,
    )!;
    expect(toTashkentYmd(pj.start)).toBe('2025-12-01');
    expect(toTashkentYmd(pj.end)).toBe('2025-12-15');
  });

  it('year is YTD vs same span last year (Feb 29 clipped)', () => {
    const p = previousTashkentRange('year', cur('year'), now)!;
    expect(toTashkentYmd(p.start)).toBe('2025-01-01');
    expect(toTashkentYmd(p.end)).toBe('2025-12-12');
    const leap = new Date('2028-02-29T10:00:00Z');
    const pl = previousTashkentRange(
      'year',
      resolveTashkentRange('year', undefined, undefined, leap)!,
      leap,
    )!;
    expect(toTashkentYmd(pl.end)).toBe('2027-02-28');
  });

  it('week and today are preceding equal windows; custom is equal-length preceding', () => {
    const w = previousTashkentRange('week', cur('week'), now)!;
    expect(toTashkentYmd(w.start)).toBe('2026-11-29');
    expect(toTashkentYmd(w.end)).toBe('2026-12-05');
    const t = previousTashkentRange('today', cur('today'), now)!;
    expect(toTashkentYmd(t.start)).toBe('2026-12-11');
    const c = resolveTashkentRange('custom', '2026-12-05', '2026-12-10', now)!;
    const pc = previousTashkentRange('custom', c, now)!;
    expect(pc.end.getTime()).toBe(c.start.getTime() - 1);
    expect(pc.end.getTime() - pc.start.getTime()).toBe(c.end.getTime() - c.start.getTime());
  });

  it('custom with only one bound is an open range', () => {
    const onlyEnd = resolveTashkentRange('custom', undefined, '2026-12-10', now)!;
    expect(toTashkentYmd(onlyEnd.end)).toBe('2026-12-10');
    const onlyStart = resolveTashkentRange('custom', '2026-12-01', undefined, now)!;
    expect(toTashkentYmd(onlyStart.start)).toBe('2026-12-01');
  });

  it('rejects rolled-over dates', () => {
    expect(resolveTashkentRange('custom', '2026-02-30', undefined, now)).toBeNull();
    expect(resolveTashkentRange('custom', '2026-13-01')).toBeNull();
    expect(resolveTashkentRange('custom', '2028-02-29', '2028-02-29')).not.toBeNull();
  });
});

describe('previousTashkentRange edge cases', () => {
  const now = new Date('2026-12-12T10:00:00Z');
  it("returns null for 'all'", () => {
    const r = { start: new Date(0), end: now };
    expect(previousTashkentRange('all', r, now)).toBeNull();
  });
  it('custom covering exactly one calendar month maps to the previous calendar month', () => {
    const c = resolveTashkentRange('custom', '2026-03-01', '2026-03-31', now)!;
    const p = previousTashkentRange('custom', c, now)!;
    expect(toTashkentYmd(p.start)).toBe('2026-02-01');
    expect(toTashkentYmd(p.end)).toBe('2026-02-28');
    const jan = resolveTashkentRange('custom', '2026-01-01', '2026-01-31', now)!;
    const pj = previousTashkentRange('custom', jan, now)!;
    expect(toTashkentYmd(pj.start)).toBe('2025-12-01');
    expect(toTashkentYmd(pj.end)).toBe('2025-12-31');
  });
  it('partial-month custom stays an equal-length window', () => {
    const c = resolveTashkentRange('custom', '2026-03-01', '2026-03-30', now)!;
    const p = previousTashkentRange('custom', c, now)!;
    expect(p.end.getTime()).toBe(c.start.getTime() - 1);
  });
});

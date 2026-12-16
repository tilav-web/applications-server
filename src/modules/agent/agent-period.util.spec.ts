import {
  agentPeriodLabel,
  agentPeriodStart,
  agentPeriodStartYmd,
  resolveAgentRange,
} from './agent-period.util';

// 2026-12-16 17:21 in Tashkent (UTC+5).
const NOW = new Date('2026-12-16T12:21:00Z');

describe('agent periods match the site statistics', () => {
  it('uses calendar month and year, and the last 7 days including today', () => {
    expect(agentPeriodStartYmd('today', NOW)).toBe('2026-12-16');
    expect(agentPeriodStartYmd('week', NOW)).toBe('2026-12-10');
    expect(agentPeriodStartYmd('month', NOW)).toBe('2026-12-01');
    expect(agentPeriodStartYmd('year', NOW)).toBe('2026-01-01');
    expect(agentPeriodStart('all', NOW)).toBeNull();
  });

  it('starts a Tashkent day at local midnight', () => {
    // 00:30 on 1 December in Tashkent is still 30 November in UTC.
    const earlyMorning = new Date('2026-11-30T19:30:00Z');
    expect(agentPeriodStart('today', earlyMorning)?.toISOString()).toBe('2026-11-30T19:00:00.000Z');
    expect(agentPeriodStartYmd('month', earlyMorning)).toBe('2026-12-01');
  });

  it('labels the period with its dates', () => {
    expect(agentPeriodLabel('today', NOW)).toBe('Bugun, 16-dekabr');
    expect(agentPeriodLabel('week', NOW)).toBe('Oxirgi 7 kun, 10–16-dekabr');
    expect(agentPeriodLabel('month', NOW)).toBe('1–16-dekabr');
    expect(agentPeriodLabel('year', NOW)).toBe('2026-yil');
    expect(agentPeriodLabel('all', NOW)).toBe('Jami davr');
    expect(agentPeriodLabel('week', new Date('2026-12-02T07:00:00Z'))).toBe(
      'Oxirgi 7 kun, 26-noyabr – 2-dekabr',
    );
    expect(agentPeriodLabel('month', new Date('2026-12-01T07:00:00Z'))).toBe('1-dekabr');
  });
});

describe('resolveAgentRange', () => {
  it('labels a whole calendar month', () => {
    const r = resolveAgentRange('all', '2026-01-01', '2026-01-31', NOW);
    expect(r.custom).toBe(true);
    expect(r.label).toBe('2026-yil yanvar');
    expect(r.start?.toISOString()).toBe('2025-12-31T19:00:00.000Z');
    expect(r.end?.toISOString()).toBe('2026-01-31T18:59:59.999Z');
    expect(r.dateFrom).toBe('2026-01-01');
    expect(r.dateTo).toBe('2026-01-31');
  });

  it('handles a single day', () => {
    const r = resolveAgentRange('month', '2026-12-15', '2026-12-15', NOW);
    expect(r.label).toBe('15-dekabr 2026');
    expect(r.start?.toISOString()).toBe('2026-12-14T19:00:00.000Z');
  });

  it('labels ranges inside one year and across years', () => {
    expect(resolveAgentRange('all', '2026-01-01', '2026-02-15', NOW).label).toBe(
      '1-yanvar – 15-fevral 2026',
    );
    expect(resolveAgentRange('all', '2025-12-20', '2026-01-05', NOW).label).toBe(
      '20-dekabr 2025 – 5-yanvar 2026',
    );
  });

  it('swaps reversed dates', () => {
    const r = resolveAgentRange('all', '2026-02-15', '2026-01-01', NOW);
    expect(r.dateFrom).toBe('2026-01-01');
    expect(r.dateTo).toBe('2026-02-15');
  });

  it('defaults the missing side', () => {
    const fromOnly = resolveAgentRange('all', '2026-12-01', undefined, NOW);
    expect(fromOnly.dateTo).toBe('2026-12-16');
    expect(fromOnly.end?.toISOString()).toBe('2026-12-16T18:59:59.999Z');
    const toOnly = resolveAgentRange('all', undefined, '2026-01-31', NOW);
    expect(toOnly.start).toBeNull();
    expect(toOnly.custom).toBe(true);
  });

  it('falls back to the period when dates are missing or invalid', () => {
    const r = resolveAgentRange('month', undefined, undefined, NOW);
    expect(r).toEqual({
      start: agentPeriodStart('month', NOW),
      end: null,
      label: agentPeriodLabel('month', NOW),
      custom: false,
    });
    expect(resolveAgentRange('week', '2026-02-30', 'abc', NOW).custom).toBe(false);
  });
});

import { agentPeriodLabel, agentPeriodStart, agentPeriodStartYmd } from './agent-period.util';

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

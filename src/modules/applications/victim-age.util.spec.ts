import { victimAgeGroup } from './victim-age.util';

describe('victimAgeGroup', () => {
  const at = new Date('2026-12-25T10:00:00+05:00');

  it.each([
    ['2010-12-26', '0-15'],
    ['2010-12-25', '16-17'],
    ['2008-12-26', '16-17'],
    ['2008-12-25', '18-29'],
    ['1996-12-26', '18-29'],
    ['1996-12-25', '30-59'],
    ['1966-12-26', '30-59'],
    ['1966-12-25', '60+'],
  ])('%s → %s', (birth, group) => {
    expect(victimAgeGroup(birth, at)).toBe(group);
  });

  it('uses the Tashkent calendar day', () => {
    // UTC bo'yicha hali 24-dekabr, Toshkentda 25-dekabr
    expect(victimAgeGroup('2008-12-25', new Date('2026-12-24T20:00:00Z'))).toBe('18-29');
  });

  it('returns null for missing or impossible dates', () => {
    for (const v of [null, undefined, '', '2027-01-01', '1800-01-01'])
      expect(victimAgeGroup(v, at)).toBeNull();
  });
});

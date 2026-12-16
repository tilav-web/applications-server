import { describeDailyBreakdown } from './agent.service';

const base = {
  district_name: 'Qarshi sh.',
  daily_total: 0,
  daily_fraud: 0,
  daily_theft: 0,
  daily_insult: 0,
  daily_photo_distribution: 0,
  daily_mistake_transfer: 0,
  daily_other: 0,
};

describe('describeDailyBreakdown', () => {
  it('reports no applications today', () => {
    expect(describeDailyBreakdown(base)).toBe('Qarshi sh. bo‘yicha bugun ariza kelib tushmagan.');
  });

  it('lists crime types with their counts', () => {
    expect(
      describeDailyBreakdown({
        ...base,
        daily_total: 11,
        daily_fraud: 3,
        daily_theft: 4,
        daily_other: 4,
      }),
    ).toBe(
      'Qarshi sh. bo‘yicha bugun 11 ta ariza kelib tushgan: ulardan 3 tasi firibgarlik, 4 tasi o‘g‘rilik va 4 tasi boshqa turdagi.',
    );
  });

  it('keeps a single category sentence simple', () => {
    expect(describeDailyBreakdown({ ...base, daily_total: 2, daily_fraud: 2 })).toBe(
      'Qarshi sh. bo‘yicha bugun 2 ta ariza kelib tushgan: ulardan 2 tasi firibgarlik.',
    );
  });

  it('omits the breakdown when only uncategorised applications exist', () => {
    expect(describeDailyBreakdown({ ...base, daily_total: 5, daily_other: 5 })).toBe(
      'Qarshi sh. bo‘yicha bugun 5 ta ariza kelib tushgan.',
    );
  });
});

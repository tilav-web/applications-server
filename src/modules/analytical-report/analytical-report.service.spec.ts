import { BadRequestException } from '@nestjs/common';

import { AnalyticalReportService } from './analytical-report.service';

type Rows = Record<string, unknown>[];

/** Zanjirli (fluent) QueryBuilder mock'i. */
function qbMock(result: { count?: number; rows?: Rows }) {
  const qb: Record<string, jest.Mock> = {};
  for (const m of [
    'where',
    'andWhere',
    'leftJoin',
    'innerJoin',
    'select',
    'addSelect',
    'groupBy',
    'addGroupBy',
  ]) {
    qb[m] = jest.fn(() => qb);
  }
  qb.getCount = jest.fn(() => Promise.resolve(result.count ?? 0));
  qb.getRawMany = jest.fn(() => Promise.resolve(result.rows ?? []));
  return qb;
}

function makeService() {
  const appQbs = [
    qbMock({ count: 120 }), // o'tgan yil murojaatlari
    qbMock({
      rows: [
        { bucket: 'from18to30', count: '7' },
        { bucket: 'over60', count: '2' },
      ],
    }),
  ];
  const ccQbs = [
    qbMock({
      rows: [
        { article: '168-modda', title: 'Firibgarlik', raw_article: null, count: '10', solved: '4' },
        { article: '169-modda', title: "O'g'irlik", raw_article: null, count: '6', solved: '1' },
        {
          article: '140-modda',
          title: 'Haqorat qilish',
          raw_article: null,
          count: '2',
          solved: '0',
        },
      ],
    }),
    qbMock({ rows: [{ article: '168-modda', title: 'Firibgarlik', count: '8', solved: '0' }] }),
  ];
  const applicationRepo = { createQueryBuilder: jest.fn(() => appQbs.shift()) };
  const criminalCaseRepo = { createQueryBuilder: jest.fn(() => ccQbs.shift()) };
  const userRepo = { findOne: jest.fn() };
  const stats = {
    getStatistics: jest.fn(() =>
      Promise.resolve({
        summary: { totalApplications: 100, totalLoss: 2_500_000_000 },
        byRepeatType: { primary: 90, repeat: 6, duplicate: 3, supplemental: 1 },
        byDistrict: [
          { name: 'Qarshi sh.', count: 40 },
          { name: "G'uzor t.", count: 25 },
        ],
        byCrimeAndMethod: [
          { methods: [{ name: 'Onlayn savdo', count: 30 }] },
          {
            methods: [
              { name: 'Onlayn savdo', count: 5 },
              { name: 'Pul ko‘paytirish', count: 20 },
            ],
          },
        ],
      }),
    ),
  };
  const service = new AnalyticalReportService(
    applicationRepo as never,
    criminalCaseRepo as never,
    userRepo as never,
    stats as never,
  );
  return { service, stats };
}

describe('AnalyticalReportService', () => {
  it('noto‘g‘ri sanalarni rad etadi', async () => {
    const { service } = makeService();
    await expect(service.getSummary('2026-13', '2026-01-01')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.getSummary('2026-05-01', '2026-01-01')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('ko‘rsatkichlarni jamlaydi va kirillga o‘giradi', async () => {
    const { service, stats } = makeService();
    const r = await service.getSummary('2026-01-01', '2026-11-30');

    expect(stats.getStatistics).toHaveBeenCalledWith(
      'custom',
      '2026-01-01',
      '2026-11-30',
      undefined,
    );
    expect(r.applications).toEqual({
      total: 100,
      prevTotal: 120,
      repeat: 10,
      topDistricts: [
        { label: 'Қарши ш.', count: 40 },
        { label: 'Ғузор т.', count: 25 },
      ],
    });
    expect(r.crimes).toMatchObject({ total: 18, prevTotal: 8, fraud: 10, theft: 6, otherRest: 0 });
    expect(r.crimes.otherArticles).toEqual([{ label: 'ҳақорат қилиш (140-модда)', count: 2 }]);
    expect(r.solved).toEqual({ operative: 5, ic: null });
    expect(r.methods).toEqual([
      { label: 'онлайн савдо', count: 35 },
      { label: 'пул кўпайтириш', count: 20 },
    ]);
    expect(r.methodsOther).toBe(45);
    expect(r.damage).toEqual({ total: 2_500_000_000, recovered: null });
    expect(r.victimsAge).toMatchObject({ from18to30: 7, over60: 2, under18: 0 });
  });
});

import { Role } from '../../common/enums/role.enum';
import { CriminalCasesStatisticsService } from './criminal-cases-statistics.service';

describe('CriminalCasesStatisticsService', () => {
  it('aggregates criminal cases by district, JK article, method, procedural stage, and UZS loss', async () => {
    const rawCases = [
      {
        id: 'cc-1',
        district_id: 'd-qarshi',
        district_name: 'Qarshi sh.',
        cyber_district_id: null,
        cyber_district_name: null,
        crime_id: 'cr-168',
        crime_article: '168-modda',
        crime_title: 'Firibgarlik',
        crime_sort_order: 1,
        crime_method_id: 'm-tg',
        crime_method_name: 'Telegram orqali',
        crime_method_group: 'Ijtimoiy tarmoq',
        crime_method_sort_order: 1,
        is_solved: true,
        procedural_stage: 'SENT_TO_COURT',
        damage_amount: '5000000',
        damage_currency: 'UZS',
        has_apps: true,
      },
      {
        id: 'cc-2',
        district_id: 'd-qarshi',
        district_name: 'Qarshi sh.',
        cyber_district_id: null,
        cyber_district_name: null,
        crime_id: 'cr-168',
        crime_article: '168-modda',
        crime_title: 'Firibgarlik',
        crime_sort_order: 1,
        crime_method_id: null,
        crime_method_name: null,
        crime_method_group: null,
        crime_method_sort_order: null,
        is_solved: false,
        procedural_stage: 'IN_INVESTIGATION',
        damage_amount: '3000000',
        damage_currency: 'UZS',
        has_apps: false,
      },
      {
        id: 'cc-3',
        district_id: null,
        district_name: null,
        cyber_district_id: null,
        cyber_district_name: null,
        crime_id: null,
        crime_article: null,
        crime_title: null,
        crime_sort_order: null,
        crime_method_id: null,
        crime_method_name: null,
        crime_method_group: null,
        crime_method_sort_order: null,
        is_solved: false,
        procedural_stage: 'SUSPENDED_UNKNOWN',
        damage_amount: '100',
        damage_currency: 'USD', // Non-UZS excluded from UZS totals
        has_apps: false,
      },
    ];

    const ccQb = {
      leftJoin: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockResolvedValue(rawCases),
    };

    const criminalCaseRepo = {
      createQueryBuilder: jest.fn(() => ccQb),
    } as never;

    const districtRepo = {
      find: jest.fn().mockResolvedValue([
        { id: 'd-qarshi', name: 'Qarshi sh.', region: { code: 'QASHQADARYO' } },
        { id: 'd-koson', name: 'Koson t.', region: { code: 'QASHQADARYO' } },
      ]),
    } as never;

    const userRepo = {
      findOne: jest.fn().mockResolvedValue(null),
    } as never;

    const service = new CriminalCasesStatisticsService(criminalCaseRepo, districtRepo, userRepo);

    const report = await service.getDistrictReport('custom', '2026-12-01', '2026-12-31', {
      sub: 'admin-1',
      role: Role.ADMIN,
    } as never);

    expect(report.summary.totalCount).toBe(3);
    expect(report.summary.solvedCount).toBe(1);
    expect(report.summary.solvedRate).toBe(33);
    expect(report.summary.linkedCount).toBe(1);
    expect(report.summary.sentToCourtCount).toBe(1);
    expect(report.summary.inInvestigationCount).toBe(1);
    expect(report.summary.suspendedCount).toBe(1);
    expect(report.summary.unspecifiedCrimeCount).toBe(1);
    expect(report.summary.totalLoss).toBe(8_000_000);
    expect(report.summary.resolvedLoss).toBe(5_000_000);

    expect(report.crimeCatalog).toHaveLength(1);
    expect(report.crimeCatalog[0]?.article).toBe('168-modda');
    expect(report.crimeCatalog[0]?.methods[0]).toMatchObject({
      id: 'm-tg',
      name: 'Telegram orqali',
      count: 1,
    });

    const qarshi = report.rows.find((r) => r.districtId === 'd-qarshi');
    expect(qarshi).toMatchObject({
      totalCount: 2,
      solvedCount: 1,
      linkedCount: 1,
      totalLoss: 8_000_000,
      resolvedLoss: 5_000_000,
    });
    expect(qarshi?.methodCounts['cr-168']?.['m-tg']).toBe(1);
    expect(qarshi?.methodCounts['cr-168']?.__unspecified).toBe(1);

    const unassigned = report.rows.find((r) => r.districtId === '__UNASSIGNED__');
    expect(unassigned?.totalCount).toBe(1);
    expect(report.rows[report.rows.length - 1]?.districtId).toBe('__UNASSIGNED__');
  });
});

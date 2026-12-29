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

  it('filters criminal cases district report by damage range (1M-12M), stage, platform, solved, and linkState', async () => {
    const rawCases = [
      {
        id: 'cc-small',
        district_id: 'd-qarshi',
        district_name: 'Qarshi sh.',
        cyber_district_id: null,
        cyber_district_name: null,
        crime_id: 'cr-168',
        crime_article: '168-modda',
        crime_title: 'Firibgarlik',
        crime_sort_order: 1,
        crime_method_id: 'm-tg',
        crime_method_name: 'Telegram',
        crime_method_group: 'Ijtimoiy tarmoq',
        crime_method_sort_order: 1,
        is_solved: true,
        procedural_stage: 'SENT_TO_COURT',
        platform: 'TELEGRAM',
        damage_amount: '700000',
        damage_currency: 'UZS',
        has_apps: true,
      },
      {
        id: 'cc-mid',
        district_id: 'd-qarshi',
        district_name: 'Qarshi sh.',
        cyber_district_id: null,
        cyber_district_name: null,
        crime_id: 'cr-168',
        crime_article: '168-modda',
        crime_title: 'Firibgarlik',
        crime_sort_order: 1,
        crime_method_id: 'm-tg',
        crime_method_name: 'Telegram',
        crime_method_group: 'Ijtimoiy tarmoq',
        crime_method_sort_order: 1,
        is_solved: false,
        procedural_stage: 'IN_INVESTIGATION',
        platform: 'INSTAGRAM',
        damage_amount: '6000000',
        damage_currency: 'UZS',
        has_apps: false,
      },
      {
        id: 'cc-high',
        district_id: 'd-koson',
        district_name: 'Koson t.',
        cyber_district_id: null,
        cyber_district_name: null,
        crime_id: 'cr-169',
        crime_article: '169-modda',
        crime_title: "O'g'rilik",
        crime_sort_order: 2,
        crime_method_id: null,
        crime_method_name: null,
        crime_method_group: null,
        crime_method_sort_order: null,
        is_solved: true,
        procedural_stage: 'SENT_TO_COURT',
        platform: 'TELEGRAM',
        damage_amount: '40000000',
        damage_currency: 'UZS',
        has_apps: true,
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
    const service = new CriminalCasesStatisticsService(
      { createQueryBuilder: jest.fn(() => ccQb) } as never,
      {
        find: jest.fn().mockResolvedValue([
          { id: 'd-qarshi', name: 'Qarshi sh.', region: { code: 'QASHQADARYO' } },
          { id: 'd-koson', name: 'Koson t.', region: { code: 'QASHQADARYO' } },
        ]),
      } as never,
      { findOne: jest.fn().mockResolvedValue(null) } as never,
    );

    const midReport = await service.getDistrictReport(
      'month',
      undefined,
      undefined,
      { sub: 'admin-1', role: Role.ADMIN } as never,
      { minAmount: 1_000_000, maxAmount: 12_000_000 },
    );
    expect(midReport.summary.totalCount).toBe(1);
    expect(midReport.summary.totalLoss).toBe(6_000_000);
    expect(midReport.crimeCatalog.map((c) => c.id)).toEqual(['cr-168']);

    const platformSolvedReport = await service.getDistrictReport(
      'month',
      undefined,
      undefined,
      { sub: 'admin-1', role: Role.ADMIN } as never,
      {
        platform: 'TELEGRAM',
        isSolved: 'true',
        linkState: 'linked',
        proceduralStage: 'SENT_TO_COURT',
        crimeId: 'cr-169',
      },
    );
    expect(platformSolvedReport.summary.totalCount).toBe(1);
    expect(platformSolvedReport.summary.totalLoss).toBe(40_000_000);
    expect(platformSolvedReport.rows.find((r) => r.districtId === 'd-koson')?.totalCount).toBe(1);
  });

  it('aggregates map stats by district (including cyber_district fallback) and neighborhood', async () => {
    const rawCases = [
      {
        id: 'cc-1',
        district_id: 'd-qarshi',
        district_name: 'Qarshi sh.',
        cyber_district_id: null,
        cyber_district_name: null,
        neighborhood_id: 'm-1',
        neighborhood_name: 'Mustaqillik MFY',
        neighborhood_district_id: 'd-qarshi',
        neighborhood_latitude: '38.861',
        neighborhood_longitude: '65.792',
        damage_amount: '5000000',
        damage_currency: 'UZS',
      },
      {
        id: 'cc-2',
        district_id: null,
        district_name: null,
        cyber_district_id: 'd-koson',
        cyber_district_name: 'Koson t.',
        neighborhood_id: null,
        neighborhood_name: null,
        neighborhood_district_id: null,
        neighborhood_latitude: null,
        neighborhood_longitude: null,
        damage_amount: '2500000',
        damage_currency: 'UZS',
        card_status: 'Тўхтатилган ',
        case_result: '',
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

    const service = new CriminalCasesStatisticsService(
      { createQueryBuilder: jest.fn(() => ccQb) } as never,
      {
        find: jest.fn().mockResolvedValue([
          {
            id: 'd-qarshi',
            name: 'Qarshi sh.',
            region_id: 'reg-1',
            latitude: 38.86,
            longitude: 65.79,
            population: 280000,
            region: { code: 'QASHQADARYO' },
          },
          {
            id: 'd-koson',
            name: 'Koson t.',
            region_id: 'reg-1',
            latitude: 39.03,
            longitude: 65.58,
            population: 310000,
            region: { code: 'QASHQADARYO' },
          },
        ]),
      } as never,
      { findOne: jest.fn().mockResolvedValue(null) } as never,
    );

    const mapStats = await service.getMapStats({ period: 'month' }, {
      sub: 'admin-1',
      role: Role.ADMIN,
    } as never);

    expect(mapStats.byOutcome).toEqual([
      { status: null, result: null, district_id: 'd-qarshi', count: 1 },
      { status: "To'xtatilgan", result: null, district_id: 'd-koson', count: 1 },
    ]);
    expect(mapStats.total).toBe(2);
    expect(mapStats.unassignedCount).toBe(0);
    expect(mapStats.totalDamage).toBe(7_500_000);
    expect(mapStats.byDistrict.find((d) => d.id === 'd-qarshi')).toMatchObject({
      count: 1,
      totalLoss: 5_000_000,
      percent: 50,
    });
    expect(mapStats.byDistrict.find((d) => d.id === 'd-koson')).toMatchObject({
      count: 1,
      totalLoss: 2_500_000,
      percent: 50,
    });
    expect(mapStats.byNeighborhood).toEqual([
      {
        id: 'm-1',
        name: 'Mustaqillik MFY',
        district_id: 'd-qarshi',
        district_name: 'Qarshi sh.',
        latitude: 38.861,
        longitude: 65.792,
        count: 1,
        totalLoss: 5_000_000,
        percent: 50,
        crimeBreakdown: { fraud: 0, theft: 0, other: 1 },
        crimeLoss: { fraud: 0, theft: 0, other: 5_000_000 },
      },
    ]);
  });

  it('map stats: counts cases with neither district_id nor cyber_district_id as unassigned so totals add up', async () => {
    const mk = (id: string, d: string | null, cd: string | null) => ({
      id,
      district_id: d,
      district_name: null,
      cyber_district_id: cd,
      cyber_district_name: null,
      neighborhood_id: null,
      neighborhood_name: null,
      neighborhood_district_id: null,
      neighborhood_latitude: null,
      neighborhood_longitude: null,
      damage_amount: '0',
      damage_currency: 'UZS',
    });
    const ccQb = {
      leftJoin: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getRawMany: jest
        .fn()
        .mockResolvedValue([mk('a', 'd-1', null), mk('b', null, null), mk('c', null, null)]),
    };
    const service = new CriminalCasesStatisticsService(
      { createQueryBuilder: jest.fn(() => ccQb) } as never,
      {
        find: jest.fn().mockResolvedValue([
          {
            id: 'd-1',
            name: 'Qarshi sh.',
            region_id: 'r',
            latitude: 1,
            longitude: 1,
            population: 1,
            region: { code: 'QASHQADARYO' },
          },
        ]),
      } as never,
      { findOne: jest.fn().mockResolvedValue(null) } as never,
    );
    const res = await service.getMapStats({ period: 'month' }, {
      sub: 'a',
      role: Role.ADMIN,
    } as never);
    expect(res.total).toBe(3);
    expect(res.unassignedCount).toBe(2);
    expect(res.byDistrict.reduce((s, d) => s + d.count, 0) + res.unassignedCount).toBe(res.total);
  });

  it('caches the district report under both criminal_cases and applications domains (has_apps depends on applications)', async () => {
    const getOrCompute = jest.fn((opts: { compute: () => Promise<unknown> }) => opts.compute());
    const ccQb = {
      leftJoin: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockResolvedValue([]),
    };
    const service = new CriminalCasesStatisticsService(
      { createQueryBuilder: jest.fn(() => ccQb) } as never,
      { find: jest.fn().mockResolvedValue([]) } as never,
      { findOne: jest.fn().mockResolvedValue(null) } as never,
      { getOrCompute, buildScopeKey: jest.fn(() => 'all') } as never,
    );

    await service.getDistrictReport('month', undefined, undefined, {
      sub: 'admin-1',
      role: Role.ADMIN,
    } as never);

    expect(getOrCompute).toHaveBeenCalledTimes(1);
    const opts = getOrCompute.mock.calls[0][0] as unknown as {
      domains: string[];
      endpoint: string;
    };
    expect(opts.endpoint).toBe('cc-district-report');
    expect(opts.domains).toEqual(expect.arrayContaining(['criminal_cases', 'applications']));
  });
});

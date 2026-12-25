import type { Repository } from 'typeorm';

import { ApplicationRepeatType } from '../../common/enums/appeal-classification.enum';
import { ApplicationStatus } from '../../common/enums/application-status.enum';
import { Role } from '../../common/enums/role.enum';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import type { User } from '../users/user.entity';
import type { Application } from './application.entity';
import { ApplicationsStatisticsService } from './applications-statistics.service';
import type { ApplicationDamage } from './damages/application-damage.entity';
import type { District } from './districts/district.entity';
import { ApplicationStatusCategory } from './statuses/application-status.entity';
import type { Transfer } from './transfers/transfer.entity';

interface MockQb {
  leftJoin: jest.Mock;
  leftJoinAndSelect: jest.Mock;
  innerJoin: jest.Mock;
  select: jest.Mock;
  addSelect: jest.Mock;
  where: jest.Mock;
  andWhere: jest.Mock;
  setParameters: jest.Mock;
  orderBy: jest.Mock;
  addOrderBy: jest.Mock;
  take: jest.Mock;
  getMany: jest.Mock;
  getRawOne: jest.Mock;
}

function createMockQb(overrides?: Partial<MockQb>): MockQb {
  const qb: MockQb = {
    leftJoin: jest.fn(),
    leftJoinAndSelect: jest.fn(),
    innerJoin: jest.fn(),
    select: jest.fn(),
    addSelect: jest.fn(),
    where: jest.fn(),
    andWhere: jest.fn(),
    setParameters: jest.fn(),
    orderBy: jest.fn(),
    addOrderBy: jest.fn(),
    take: jest.fn(),
    getMany: jest.fn().mockResolvedValue([]),
    getRawOne: jest.fn().mockResolvedValue(null),
    ...overrides,
  };
  for (const key of [
    'leftJoin',
    'leftJoinAndSelect',
    'innerJoin',
    'select',
    'addSelect',
    'where',
    'andWhere',
    'setParameters',
    'orderBy',
    'addOrderBy',
    'take',
  ] as const) {
    if (!overrides?.[key]) qb[key].mockReturnValue(qb);
  }
  return qb;
}

const ADMIN_USER: JwtAccessPayload = { sub: 'auth-admin', username: 'admin', role: Role.ADMIN };
const OFFICER_USER: JwtAccessPayload = {
  sub: 'auth-officer',
  username: 'officer',
  role: Role.DISTRICT_OFFICER,
};

describe('ApplicationsStatisticsService', () => {
  let service: ApplicationsStatisticsService;
  let applicationRepo: { createQueryBuilder: jest.Mock };
  let transferRepo: { find: jest.Mock; createQueryBuilder: jest.Mock };
  let damageRepo: { find: jest.Mock; createQueryBuilder: jest.Mock };
  let districtRepo: { find: jest.Mock };
  let userRepo: { findOne: jest.Mock };

  beforeEach(() => {
    applicationRepo = { createQueryBuilder: jest.fn() };
    transferRepo = {
      find: jest.fn().mockResolvedValue([]),
      createQueryBuilder: jest.fn(() =>
        createMockQb({ getRawOne: jest.fn().mockResolvedValue({ loss: '0' }) }),
      ),
    };
    damageRepo = {
      find: jest.fn().mockResolvedValue([]),
      createQueryBuilder: jest.fn(() =>
        createMockQb({ getRawOne: jest.fn().mockResolvedValue({ loss: '0' }) }),
      ),
    };
    districtRepo = { find: jest.fn().mockResolvedValue([]) };
    userRepo = { findOne: jest.fn().mockResolvedValue(null) };

    service = new ApplicationsStatisticsService(
      applicationRepo as unknown as Repository<Application>,
      transferRepo as unknown as Repository<Transfer>,
      damageRepo as unknown as Repository<ApplicationDamage>,
      districtRepo as unknown as Repository<District>,
      userRepo as unknown as Repository<User>,
    );
  });

  describe('getSlaOverview', () => {
    it('returns empty zeros immediately without querying applications when DISTRICT_OFFICER has no districts', async () => {
      userRepo.findOne.mockResolvedValue({ assigned_districts: [] });

      const res = await service.getSlaOverview(OFFICER_USER);

      expect(res).toEqual({
        totalActive: 0,
        overdueCount: 0,
        due24hCount: 0,
        due72hCount: 0,
        extendedCount: 0,
        onTrackCount: 0,
        urgentItems: [],
      });
      expect(applicationRepo.createQueryBuilder).not.toHaveBeenCalled();
    });

    it('applies district filter to both queries and computes hours_remaining for urgent items', async () => {
      userRepo.findOne.mockResolvedValue({ assigned_districts: [{ id: 'dist-1' }] });
      const now = Date.now();
      const aggQb = createMockQb({
        getRawOne: jest.fn().mockResolvedValue({
          totalActive: '12',
          overdueCount: '2',
          due24hCount: '3',
          due72hCount: '4',
          extendedCount: '1',
          onTrackCount: '3',
        }),
      });
      const urgentQb = createMockQb({
        getMany: jest.fn().mockResolvedValue([
          {
            id: 'app-overdue',
            application_number: '2026-00001',
            deadline_at: new Date(now - 5 * 60 * 60 * 1000),
            sla_days: 10,
            extended_until: null,
            district: { name: 'Qarshi sh.' },
            citizen: { full_name: 'Ali Valiyev' },
            application_status: { name: 'Jarayonda', color: 'amber' },
          },
        ]),
      });
      applicationRepo.createQueryBuilder.mockReturnValueOnce(aggQb).mockReturnValueOnce(urgentQb);

      const res = await service.getSlaOverview(OFFICER_USER);

      expect(aggQb.andWhere).toHaveBeenCalledWith('app.district_id IN (:...userDistricts)', {
        userDistricts: ['dist-1'],
      });
      expect(urgentQb.andWhere).toHaveBeenCalledWith('app.district_id IN (:...userDistricts)', {
        userDistricts: ['dist-1'],
      });
      expect(res.totalActive).toBe(12);
      expect(res.overdueCount).toBe(2);
      expect(res.urgentItems[0].hours_remaining).toBeLessThanOrEqual(-4);
    });
  });

  describe('getStatistics', () => {
    it('excludes DUPLICATE applications from totalLoss, timeline loss, and provider totalAmount while deduplicating transfers and ignoring USD', async () => {
      const today = new Date();
      const apps: Partial<Application>[] = [
        {
          id: 'app-1',
          application_number: '2026-00001',
          status: ApplicationStatus.HAL_QILINDI,
          application_status: {
            code: 'HAL_QILINDI',
            category: ApplicationStatusCategory.CLOSED,
          } as never,
          repeat_type: ApplicationRepeatType.PRIMARY,
          date: today,
          created_at: today,
          district: { id: 'd1', name: 'Qarshi sh.', region_id: 'r1' } as never,
          crime: { id: 'c1', article: '168-modda', title: 'Firibgarlik' } as never,
          awareness_status: { id: 'aw-1', name: 'Xabardor', is_informed: true } as never,
          transfer: {
            id: 'tr-1',
            amount: 1_000_000,
            currency: 'UZS',
            payment_provider: { name: 'Click' },
          } as never,
        },
        {
          id: 'app-dup',
          application_number: '2026-00002',
          status: ApplicationStatus.YANGI,
          application_status: { code: 'YANGI', category: ApplicationStatusCategory.OPEN } as never,
          repeat_type: ApplicationRepeatType.DUPLICATE,
          date: today,
          created_at: today,
          district: { id: 'd1', name: 'Qarshi sh.', region_id: 'r1' } as never,
          awareness_status: { id: 'aw-2', name: 'Xabarsiz', is_informed: false } as never,
          transfer: {
            id: 'tr-dup',
            amount: 9_000_000,
            currency: 'UZS',
            payment_provider: { name: 'Click' },
          } as never,
        },
      ];

      const appsQb = createMockQb({ getMany: jest.fn().mockResolvedValue(apps) });
      const prevQb = createMockQb({ getRawOne: jest.fn().mockResolvedValue({ count: '1' }) });
      applicationRepo.createQueryBuilder.mockReturnValueOnce(appsQb).mockReturnValueOnce(prevQb);

      // tr-1 returned again in extraTransfers (must NOT be double-counted!), plus a USD transfer (must be excluded from UZS!)
      transferRepo.find.mockResolvedValue([
        {
          id: 'tr-1',
          application_id: 'app-1',
          amount: 1_000_000,
          currency: 'UZS',
          payment_provider: { name: 'Click' },
        },
        {
          id: 'tr-usd',
          application_id: 'app-1',
          amount: 500,
          currency: 'USD',
          payment_provider: { name: 'Payme' },
        },
        {
          id: 'tr-transit-hop',
          application_id: 'app-1',
          amount: 1_000_000,
          currency: 'UZS',
          is_transit: true, // transit hop -> must NOT inflate totalLoss or provider stolen amount!
          payment_provider: { name: 'Click' },
        },
      ]);
      // Non-card damage: 500_000 UZS on app-1 + 3_000_000 UZS on app-dup (excluded!)
      damageRepo.find.mockResolvedValue([
        { id: 'dmg-1', application_id: 'app-1', amount: 500_000, currency: 'UZS' },
        { id: 'dmg-dup', application_id: 'app-dup', amount: 3_000_000, currency: 'UZS' },
      ]);
      transferRepo.createQueryBuilder.mockReturnValue(
        createMockQb({ getRawOne: jest.fn().mockResolvedValue({ loss: '500000' }) }),
      );
      damageRepo.createQueryBuilder.mockReturnValue(
        createMockQb({ getRawOne: jest.fn().mockResolvedValue({ loss: '500000' }) }),
      );
      districtRepo.find.mockResolvedValue([
        { id: 'd1', name: 'Qarshi sh.', population: 295000, region: { code: 'QASHQADARYO' } },
        { id: 'd2', name: 'Koson t.', population: 310000, region: { code: 'QASHQADARYO' } },
        { id: 'd-other-region', name: 'Toshkent', region: { code: 'TOSHKENT' } },
      ]);

      const stats = await service.getStatistics('week', undefined, undefined, ADMIN_USER);

      expect(stats.summary.totalApplications).toBe(2);
      expect(stats.summary.resolvedApplications).toBe(1);
      expect(stats.summary.newApplications).toBe(1);
      expect(stats.summary.cardTransfersLoss).toBe(1_000_000);
      expect(stats.summary.nonCardDamagesLoss).toBe(500_000);
      expect(stats.summary.totalLoss).toBe(1_500_000);
      expect(stats.summary.resolvedLoss).toBe(1_500_000);
      expect(stats.summary.comparison.totalPercentChange).toBe(100); // 1 -> 2 = +100%
      expect(stats.summary.comparison.lossPercentChange).toBe(50); // 1_000_000 -> 1_500_000 = +50%

      // Timeline loss MUST match summary.totalLoss (DUPLICATE excluded!)
      const timelineLossSum = stats.timeline.reduce((s, t) => s + t.loss, 0);
      expect(timelineLossSum).toBe(1_500_000);

      // Provider totalAmount MUST exclude DUPLICATE loss (1_000_000, NOT 10_000_000!)
      const clickStats = stats.byPaymentProvider.find((p) => p.name === 'Click');
      expect(clickStats?.totalAmount).toBe(1_000_000);

      // Awareness percentage computed over known statuses (1 informed / 2 known = 50%)
      expect(stats.byAwarenessStatus.informedPercent).toBe(50);
      expect(stats.byAwareness.reduce((n, r) => n + (r.informed === true ? r.count : 0), 0)).toBe(
        stats.byAwarenessStatus.informedCount,
      );
      expect(stats.byAwareness.reduce((n, r) => n + (r.informed === false ? r.count : 0), 0)).toBe(
        stats.byAwarenessStatus.notInformedCount,
      );
      expect(stats.byAwareness.reduce((n, r) => n + (r.informed === null ? r.count : 0), 0)).toBe(
        stats.byAwarenessStatus.unspecifiedCount,
      );

      // Only Qashqadaryo districts prefilled with 0s (Toshkent excluded) + population preserved
      expect(stats.byDistrict.map((d) => d.id)).toEqual(['d1', 'd2']);
      expect(stats.byDistrict.find((d) => d.id === 'd2')?.population).toBe(310000);
    });

    it('swaps reversed custom startDate/endDate, clamps > 5-year spans, and handles empty results with 0s', async () => {
      const appsQb = createMockQb({ getMany: jest.fn().mockResolvedValue([]) });
      const prevQb = createMockQb({ getRawOne: jest.fn().mockResolvedValue({ count: '0' }) });
      applicationRepo.createQueryBuilder.mockReturnValueOnce(appsQb).mockReturnValueOnce(prevQb);

      const stats = await service.getStatistics('custom', '2026-11-28', '2015-01-01', ADMIN_USER);

      const startMs = new Date(stats.startDate).getTime();
      const endMs = new Date(stats.endDate).getTime();
      expect(startMs).toBeLessThan(endMs);
      // Clamped to <= 5 years + 1 day tolerance
      const spanDays = (endMs - startMs) / (1000 * 60 * 60 * 24);
      expect(spanDays).toBeLessThanOrEqual(5 * 366 + 1);
      expect(stats.summary.totalApplications).toBe(0);
      expect(stats.summary.avgLoss).toBe(0);
      expect(stats.summary.resolutionRate).toBe(0);
      expect(stats.summary.comparison.totalPercentChange).toBe(0);
    });

    it('builds 12 two-hour timeline buckets for period = today and handles string dates in recentApplications', async () => {
      const todayIso = new Date().toISOString();
      const appsQb = createMockQb({
        getMany: jest.fn().mockResolvedValue([
          {
            id: 'app-str-date',
            status: ApplicationStatus.RAD_ETILDI,
            date: todayIso as unknown as Date,
            created_at: todayIso as unknown as Date,
          },
        ]),
      });
      const prevQb = createMockQb({ getRawOne: jest.fn().mockResolvedValue({ count: '0' }) });
      applicationRepo.createQueryBuilder.mockReturnValueOnce(appsQb).mockReturnValueOnce(prevQb);

      const stats = await service.getStatistics('today', undefined, undefined, ADMIN_USER);

      expect(stats.timeline).toHaveLength(12);
      expect(stats.summary.rejectedApplications).toBe(1);
      expect(stats.recentApplications[0].date).toBe(new Date(todayIso).toISOString());
    });
  });

  describe("regression: Bo'lim 6", () => {
    function mkApp(id: string, district: unknown, nb?: unknown) {
      return {
        id,
        repeat_type: ApplicationRepeatType.PRIMARY,
        status: ApplicationStatus.YANGI,
        date: new Date('2026-11-10T05:00:00Z'),
        created_at: new Date('2026-11-10T05:00:00Z'),
        district,
        district_id: (district as { id?: string } | null)?.id ?? null,
        citizen: nb ? { neighborhood: nb } : null,
        crime: null,
        transfer: null,
        application_status: null,
        awareness_status: null,
      };
    }

    it('returns unassignedCount so district rows + unassigned = total, and takes mahalla district_name from the mahalla district', async () => {
      const d1 = { id: 'd1', name: 'Qarshi sh.' };
      const nb = {
        id: 'n1',
        name: 'Yangi MFY',
        district_id: 'd2',
        district: { id: 'd2', name: 'Koson t.' },
      };
      const appsQb = createMockQb({
        getMany: jest
          .fn()
          .mockResolvedValue([mkApp('a1', d1, nb), mkApp('a2', null), mkApp('a3', null)]),
      });
      applicationRepo.createQueryBuilder
        .mockReturnValueOnce(appsQb)
        .mockImplementation(() =>
          createMockQb({ getRawOne: jest.fn().mockResolvedValue({ count: '0' }) }),
        );

      const res = await service.getStatistics('custom', '2026-11-01', '2026-11-30', ADMIN_USER);

      expect(res.summary.totalApplications).toBe(3);
      expect(res.unassignedCount).toBe(2);
      expect(res.byDistrict.reduce((s, d) => s + d.count, 0) + res.unassignedCount).toBe(3);
      expect(res.byNeighborhood[0].district_name).toBe('Koson t.');
    });

    it('applies crimeMethodId to the previous-period comparison queries too', async () => {
      const appsQb = createMockQb();
      const prevQb = createMockQb({ getRawOne: jest.fn().mockResolvedValue({ count: '0' }) });
      applicationRepo.createQueryBuilder.mockReturnValueOnce(appsQb).mockReturnValueOnce(prevQb);
      const lossQb = createMockQb({ getRawOne: jest.fn().mockResolvedValue({ loss: '0' }) });
      const dmgQb = createMockQb({ getRawOne: jest.fn().mockResolvedValue({ loss: '0' }) });
      transferRepo.createQueryBuilder.mockReturnValue(lossQb);
      damageRepo.createQueryBuilder.mockReturnValue(dmgQb);

      await service.getStatistics('custom', '2026-11-01', '2026-11-30', ADMIN_USER, 'method-1');

      for (const qb of [prevQb, lossQb, dmgQb]) {
        const clauses = qb.andWhere.mock.calls.map((c: unknown[]) => String(c[0]));
        expect(clauses).toContain('app.crime_method_id = :crimeMethodId');
      }
    });

    it('getNeighborhoodApplications applies take(250) only after the category filter', async () => {
      const mk = (id: string, article: string) => ({
        id,
        description: null,
        repeat_type: ApplicationRepeatType.PRIMARY,
        date: new Date('2026-11-10T05:00:00Z'),
        created_at: new Date('2026-11-10T05:00:00Z'),
        crime: { article, title: null },
        citizen: { full_name: 'A' },
        transfer: null,
      });
      const rows = [
        ...Array.from({ length: 300 }, (_, i) => mk(`o${i}`, '100-modda')),
        ...Array.from({ length: 300 }, (_, i) => mk(`f${i}`, '168-modda')),
      ];
      const qb = createMockQb({ getMany: jest.fn().mockResolvedValue(rows) });
      applicationRepo.createQueryBuilder.mockReturnValue(qb);

      const res = await service.getNeighborhoodApplications(
        'nb-1',
        { crimeCategory: 'fraud', period: 'all' },
        ADMIN_USER,
      );
      expect(qb.take).not.toHaveBeenCalled();
      expect(res).toHaveLength(250);
      expect(res.every((r) => r.id.startsWith('f'))).toBe(true);
      expect(qb.addOrderBy).toHaveBeenCalledWith('app.id', 'ASC');
    });
  });

  describe('getDistrictReport', () => {
    it('aggregates district rows, crime & method counts, statuses, SLA overdue, and excludes duplicate loss', async () => {
      const now = new Date();
      const pastDeadline = new Date(now.getTime() - 24 * 60 * 60 * 1000);

      districtRepo.find.mockResolvedValue([
        { id: 'd-qarshi', name: 'Qarshi sh.', region: { code: 'QASHQADARYO' } },
        { id: 'd-koson', name: 'Koson t.', region: { code: 'QASHQADARYO' } },
      ]);

      const appsQb = createMockQb({
        getMany: jest.fn().mockResolvedValue([
          {
            id: 'a1',
            status: ApplicationStatus.HAL_QILINDI,
            repeat_type: ApplicationRepeatType.PRIMARY,
            date: now,
            created_at: now,
            closed_at: now,
            deadline_at: pastDeadline,
            district: { id: 'd-qarshi', name: 'Qarshi sh.' },
            crime: { id: 'c-fraud', article: 'Firibgarlik', title: 'Firibgarlik', sort_order: 1 },
            crime_method: { id: 'm-tg', name: 'Telegram', sort_order: 1 },
            awareness_status: { id: 'aw1', is_informed: true },
            transfer: { id: 't1', amount: 1_500_000, currency: 'UZS', is_transit: false },
          },
          {
            id: 'a2',
            status: ApplicationStatus.JARAYONDA,
            repeat_type: ApplicationRepeatType.DUPLICATE,
            date: now,
            created_at: now,
            closed_at: null,
            deadline_at: pastDeadline,
            criminal_case_id: 'cc-1',
            district: { id: 'd-qarshi', name: 'Qarshi sh.' },
            crime: { id: 'c-theft', article: "O'g'rilik", title: "O'g'rilik", sort_order: 2 },
            crime_method: { id: 'm-apk', name: 'Zararli APK', sort_order: 1 },
            awareness_status: { id: 'aw2', is_informed: false },
            transfer: { id: 't2', amount: 9_000_000, currency: 'UZS', is_transit: false },
          },
        ]),
      });
      applicationRepo.createQueryBuilder.mockReturnValueOnce(appsQb);

      const report = await service.getDistrictReport('month', undefined, undefined, ADMIN_USER);

      expect(report.rows).toHaveLength(2);
      const qarshi = report.rows.find((r) => r.districtId === 'd-qarshi')!;
      const koson = report.rows.find((r) => r.districtId === 'd-koson')!;

      expect(qarshi.totalCount).toBe(2);
      expect(qarshi.resolvedCount).toBe(1);
      expect(qarshi.inProgressCount).toBe(1);
      expect(qarshi.repeatCount).toBe(1);
      expect(qarshi.slaOverdueCount).toBe(1);
      expect(qarshi.criminalCaseCount).toBe(1);
      expect(qarshi.criminalCaseRate).toBe(50);
      expect(qarshi.crimeCriminalCaseCounts['c-fraud']).toBeUndefined();
      expect(qarshi.crimeCriminalCaseCounts['c-theft']).toBe(1);
      expect(qarshi.methodCriminalCaseCounts['c-theft']['m-apk']).toBe(1);
      expect(qarshi.informedCount).toBe(1);
      // Duplicate a2 zarar summasiga kirmasligi kerak -> faqat 1,500,000
      expect(qarshi.totalLoss).toBe(1_500_000);
      expect(qarshi.crimeCounts['c-fraud']).toBe(1);
      expect(qarshi.crimeCounts['c-theft']).toBe(1);
      expect(qarshi.methodCounts['c-fraud']['m-tg']).toBe(1);
      expect(koson.totalCount).toBe(0);
      expect(report.summary.totalCount).toBe(2);
      expect(report.crimeCatalog.map((c) => c.id)).toEqual(['c-fraud', 'c-theft']);
    });

    it('filters district report by amount range (1M-12M), crime, status, repeatType, hasCriminalCase, sla, and informed', async () => {
      const now = new Date();
      const pastDeadline = new Date(now.getTime() - 48 * 60 * 60 * 1000);

      districtRepo.find.mockResolvedValue([
        { id: 'd-qarshi', name: 'Qarshi sh.', region: { code: 'QASHQADARYO' } },
      ]);

      const mockApps = [
        {
          id: 'a-small',
          status: ApplicationStatus.HAL_QILINDI,
          repeat_type: ApplicationRepeatType.PRIMARY,
          date: now,
          created_at: now,
          closed_at: now,
          deadline_at: null,
          district: { id: 'd-qarshi', name: 'Qarshi sh.' },
          crime: { id: 'c-fraud', article: 'Firibgarlik', title: 'Firibgarlik', sort_order: 1 },
          crime_method: { id: 'm-tg', name: 'Telegram', sort_order: 1 },
          awareness_status: { id: 'aw1', is_informed: true },
          transfer: { id: 't-s', amount: 500_000, currency: 'UZS', is_transit: false },
        },
        {
          id: 'a-mid',
          status: ApplicationStatus.JARAYONDA,
          repeat_type: ApplicationRepeatType.PRIMARY,
          date: now,
          created_at: now,
          closed_at: null,
          deadline_at: pastDeadline,
          criminal_case_id: 'cc-1',
          district: { id: 'd-qarshi', name: 'Qarshi sh.' },
          crime: { id: 'c-fraud', article: 'Firibgarlik', title: 'Firibgarlik', sort_order: 1 },
          crime_method: { id: 'm-tg', name: 'Telegram', sort_order: 1 },
          awareness_status: { id: 'aw1', is_informed: true },
          transfer: { id: 't-m', amount: 4_500_000, currency: 'UZS', is_transit: false },
        },
        {
          id: 'a-large',
          status: ApplicationStatus.YANGI,
          repeat_type: ApplicationRepeatType.REPEAT,
          date: now,
          created_at: now,
          closed_at: null,
          deadline_at: null,
          district: { id: 'd-qarshi', name: 'Qarshi sh.' },
          crime: { id: 'c-theft', article: "O'g'rilik", title: "O'g'rilik", sort_order: 2 },
          crime_method: { id: 'm-apk', name: 'APK', sort_order: 1 },
          awareness_status: { id: 'aw2', is_informed: false },
          transfer: { id: 't-l', amount: 25_000_000, currency: 'UZS', is_transit: false },
        },
      ];

      // Each call to getDistrictReport executes createQueryBuilder once
      applicationRepo.createQueryBuilder.mockImplementation(() =>
        createMockQb({ getMany: jest.fn().mockResolvedValue(mockApps) }),
      );

      const midRange = await service.getDistrictReport('month', undefined, undefined, ADMIN_USER, {
        minAmount: 1_000_000,
        maxAmount: 12_000_000,
      });
      expect(midRange.summary.totalCount).toBe(1);
      expect(midRange.summary.totalLoss).toBe(4_500_000);

      const overdueCriminal = await service.getDistrictReport(
        'month',
        undefined,
        undefined,
        ADMIN_USER,
        {
          hasCriminalCase: 'true',
          slaFilter: 'overdue',
          informed: 'true',
          status: 'IN_PROGRESS',
          repeatType: 'PRIMARY',
          crimeId: 'c-fraud',
          crimeMethodId: 'm-tg',
        },
      );
      expect(overdueCriminal.summary.totalCount).toBe(1);
      expect(overdueCriminal.crimeCatalog.map((c) => c.id)).toEqual(['c-fraud']);

      const repeatUninformed = await service.getDistrictReport(
        'month',
        undefined,
        undefined,
        ADMIN_USER,
        {
          minAmount: 12_000_001,
          repeatType: 'ALL_REPEAT',
          hasCriminalCase: 'false',
          informed: 'false',
        },
      );
      expect(repeatUninformed.summary.totalCount).toBe(1);
      expect(repeatUninformed.summary.totalLoss).toBe(25_000_000);
    });
  });
});

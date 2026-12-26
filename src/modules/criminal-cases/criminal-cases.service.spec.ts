import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';

import { Role } from '../../common/enums/role.enum';
import { ApplicationStatusCategory } from '../applications/statuses/application-status.entity';
import { CriminalCasesService } from './criminal-cases.service';

describe('CriminalCasesService', () => {
  function buildService() {
    const ccData = {
      id: 'cc-1',
      external_stat_id: '5877663',
      case_number: 'M0011/2026-232',
      district_id: 'dist-koson',
      cyber_district_id: null,
      initiated_at: new Date('2026-06-12T00:00:00Z'),
      committed_at: new Date('2026-05-16T00:00:00Z'),
      fabula: 'Фуқаро Тиловов Жасурнинг 8600 0417 2046 8516 картасидан пул ечилган',
      fabula_search_latin: 'Fuqaro Tilovov Jasurning 8600 0417 2046 8516 kartasidan pul yechilgan',
      extracted_card_numbers: ['8600041720468516'],
      is_deleted: false,
      previous_case_numbers: [],
    };

    const savedApps: Array<Record<string, unknown>> = [];
    const savedHistory: Array<Record<string, unknown>> = [];

    const criminalCaseRepo = {
      findOne: jest.fn(({ where }: { where: { id?: string } }) =>
        Promise.resolve(where?.id === 'cc-1' ? { ...ccData } : null),
      ),
      find: jest.fn(() => Promise.resolve([{ ...ccData }])),
      create: jest.fn((data: Record<string, unknown>) => ({ id: 'cc-new', ...data })),
      save: jest.fn((data: Record<string, unknown>) => Promise.resolve(data)),
      update: jest.fn(() => Promise.resolve({ affected: 1 })),
      createQueryBuilder: jest.fn(() => {
        const qb = {
          leftJoin: () => qb,
          select: () => qb,
          update: () => qb,
          set: () => qb,
          where: () => qb,
          andWhere: () => qb,
          getRawMany: () => Promise.resolve([]),
          execute: () => Promise.resolve({ affected: 1 }),
        };
        return qb;
      }),
      manager: {} as Record<string, unknown>,
    };
    const txManager = {
      query: jest.fn(() => Promise.resolve([])),
      createQueryBuilder: () => criminalCaseRepo.createQueryBuilder(),
      getRepository: (entity: { name: string }) =>
        entity.name === 'Application'
          ? applicationRepo
          : entity.name === 'ApplicationStatusHistory'
            ? statusHistoryRepo
            : Object.assign(criminalCaseRepo, {
                manager: { ...criminalCaseRepo.manager, ...txManager },
              }),
    };
    criminalCaseRepo.manager = {
      // Kartochkada ko'rinadigan «Aniqlangan» bog'lanishi
      getRepository: () => ({ findOne: () => Promise.resolve(null) }),
      transaction: (fn: (m: unknown) => Promise<unknown>) => fn(txManager),
    };

    const applicationRepo = {
      find: jest.fn((): Promise<Array<Record<string, unknown>>> => Promise.resolve([])),
      save: jest.fn((app: Record<string, unknown>) => {
        savedApps.push({ ...app });
        return Promise.resolve(app);
      }),
      findOne: jest.fn(() => Promise.resolve(null)),
      update: jest.fn(() => Promise.resolve({ affected: 1 })),
      createQueryBuilder: jest.fn(),
    };

    const statusRepo = {
      find: jest.fn(() =>
        Promise.resolve([
          {
            id: 'st-rad',
            code: 'RAD_ETILDI',
            name: "Jinoyat ishi qo'zg'atish rad etildi",
            category: ApplicationStatusCategory.CLOSED,
          },
          {
            id: 'st-init',
            code: 'JINOYAT_ISHI_QOZGATILDI',
            name: "Jinoyat ishi qo'zg'atildi",
            category: ApplicationStatusCategory.IN_PROGRESS,
          },
          {
            id: 'st-new',
            code: 'YANGI',
            name: 'Yangi',
            is_default: true,
            category: ApplicationStatusCategory.OPEN,
          },
          {
            id: 'st-prev',
            code: 'JARAYONDA',
            name: 'Jarayonda',
            category: ApplicationStatusCategory.IN_PROGRESS,
          },
        ]),
      ),
    };

    const statusHistoryRepo = {
      findOne: jest.fn((): Promise<Record<string, unknown> | null> => Promise.resolve(null)),
      create: jest.fn((x: Record<string, unknown>) => x),
      save: jest.fn((x: Record<string, unknown>) => {
        savedHistory.push(x);
        return Promise.resolve(x);
      }),
    };

    const userRepo = {
      findOne: jest.fn(({ where }: { where: { auth_id?: string } }) => {
        if (where?.auth_id === 'auth-district-qarshi') {
          return Promise.resolve({
            id: 'u-qarshi',
            auth_id: 'auth-district-qarshi',
            assigned_districts: [{ id: 'dist-qarshi' }],
          });
        }
        if (where?.auth_id === 'auth-district-koson') {
          return Promise.resolve({
            id: 'u-koson',
            auth_id: 'auth-district-koson',
            assigned_districts: [{ id: 'dist-koson' }],
          });
        }
        return Promise.resolve({ id: 'u-admin', auth_id: 'auth-admin', assigned_districts: [] });
      }),
    };

    const enrichmentService = {
      syncCardsAndPhonesForCases: jest.fn(() =>
        Promise.resolve({ linkedCardsCount: 0, linkedPhonesCount: 0 }),
      ),
    };

    const emptyRepo = { findOne: jest.fn(() => Promise.resolve(null)) };

    const service = new CriminalCasesService(
      criminalCaseRepo as never,
      applicationRepo as never,
      statusRepo as never,
      statusHistoryRepo as never,
      emptyRepo as never,
      emptyRepo as never,
      emptyRepo as never,
      emptyRepo as never,
      emptyRepo as never,
      userRepo as never,
      undefined,
      enrichmentService as never,
    );

    return {
      service,
      criminalCaseRepo,
      applicationRepo,
      statusHistoryRepo,
      enrichmentService,
      savedApps,
      savedHistory,
    };
  }

  it('enforces strict 1:N — rejects linking an application already attached to another criminal case', async () => {
    const { service, applicationRepo } = buildService();
    applicationRepo.find
      .mockResolvedValueOnce([]) // findOne linked apps
      .mockResolvedValueOnce([
        {
          id: 'app-1',
          application_number: '2026-00101',
          district_id: 'dist-koson',
          criminal_case_id: 'cc-other',
          criminal_case: { id: 'cc-other', case_number: 'M0099/2026-001' },
        },
      ]);

    await expect(
      service.linkApplications('cc-1', ['app-1'], {
        sub: 'auth-admin',
        role: Role.ADMIN,
      } as never),
    ).rejects.toThrow(ConflictException);
  });

  it('auto-syncs application status, decision_number, and status_history on link', async () => {
    const { service, applicationRepo, savedApps, savedHistory } = buildService();
    applicationRepo.find
      .mockResolvedValueOnce([]) // initial findOne
      .mockResolvedValueOnce([
        {
          id: 'app-1',
          application_number: '2026-00105',
          district_id: 'dist-koson',
          criminal_case_id: null,
          status: 'YANGI',
          status_id: 'st-new',
          decision_number: null,
          decision_date: null,
          application_status: {
            id: 'st-new',
            name: 'Yangi',
            category: ApplicationStatusCategory.OPEN,
          },
        },
      ])
      .mockResolvedValueOnce([]); // final findOne

    await service.linkApplications('cc-1', ['app-1'], {
      sub: 'auth-admin',
      role: Role.ADMIN,
    } as never);

    expect(savedApps).toHaveLength(1);
    expect(savedApps[0].criminal_case_id).toBe('cc-1');
    expect(savedApps[0].status_id).toBe('st-init');
    expect(savedApps[0].status).toBe('JINOYAT_ISHI_QOZGATILDI');
    expect(savedApps[0].decision_number).toBe('M0011/2026-232');
    expect(savedHistory).toHaveLength(1);
    expect(savedHistory[0].to_status_id).toBe('st-init');
  });

  describe('unlink / remove restores linked application state', () => {
    const linkedApp = () => ({
      id: 'app-1',
      district_id: 'dist-koson',
      criminal_case_id: 'cc-1',
      status_id: 'st-init',
      status: 'JINOYAT_ISHI_QOZGATILDI',
      decision_number: 'M0011/2026-232',
      decision_date: new Date('2026-06-12T00:00:00Z'),
    });
    const admin = { sub: 'auth-admin', role: Role.ADMIN } as never;

    it('unlinkApplication restores the pre-link status from history, clears decision fields, writes history', async () => {
      const { service, applicationRepo, statusHistoryRepo, savedHistory } = buildService();
      applicationRepo.findOne.mockResolvedValueOnce(linkedApp() as never);
      applicationRepo.find
        .mockResolvedValueOnce([]) // findOne(cc) linked apps
        .mockResolvedValueOnce([linkedApp()]) // release lookup
        .mockResolvedValueOnce([]); // final findOne
      statusHistoryRepo.findOne.mockResolvedValueOnce({ from_status_id: 'st-prev' });

      await service.unlinkApplication('cc-1', 'app-1', admin);

      expect(applicationRepo.update).toHaveBeenCalledWith(
        'app-1',
        expect.objectContaining({
          criminal_case_id: null,
          status_id: 'st-prev',
          status: 'JARAYONDA',
          decision_number: null,
          decision_date: null,
        }),
      );
      expect(savedHistory).toHaveLength(1);
      expect(savedHistory[0].to_status_id).toBe('st-prev');
      expect(String(savedHistory[0].note)).toContain('bekor qilindi');
    });

    it('falls back to the default status and keeps a foreign decision_number', async () => {
      const { service, applicationRepo } = buildService();
      applicationRepo.findOne.mockResolvedValueOnce(linkedApp() as never);
      applicationRepo.find
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ ...linkedApp(), decision_number: 'OTHER-1' }])
        .mockResolvedValueOnce([]);

      await service.unlinkApplication('cc-1', 'app-1', admin);

      const patch = (
        applicationRepo.update.mock.calls as unknown as Array<[string, Record<string, unknown>]>
      )[0][1];
      expect(patch.status_id).toBe('st-new');
      expect(patch.status).toBe('YANGI');
      expect(patch).not.toHaveProperty('decision_number');
    });

    it('does not touch the status when the application has already moved on', async () => {
      const { service, applicationRepo, savedHistory } = buildService();
      applicationRepo.findOne.mockResolvedValueOnce(linkedApp() as never);
      applicationRepo.find
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ ...linkedApp(), status_id: 'st-rad' }])
        .mockResolvedValueOnce([]);

      await service.unlinkApplication('cc-1', 'app-1', admin);

      const patch = (
        applicationRepo.update.mock.calls as unknown as Array<[string, Record<string, unknown>]>
      )[0][1];
      expect(patch).not.toHaveProperty('status_id');
      expect(savedHistory).toHaveLength(0);
    });

    it('remove() restores linked applications before soft-deleting the case', async () => {
      const { service, applicationRepo, statusHistoryRepo } = buildService();
      applicationRepo.find
        .mockResolvedValueOnce([]) // findOne(cc)
        .mockResolvedValueOnce([linkedApp()]); // release lookup
      statusHistoryRepo.findOne.mockResolvedValueOnce({ from_status_id: 'st-prev' });

      await service.remove('cc-1', admin);

      expect(applicationRepo.update).toHaveBeenCalledWith(
        'app-1',
        expect.objectContaining({ criminal_case_id: null, status_id: 'st-prev' }),
      );
    });

    it('bulkRemove() restores linked applications', async () => {
      const { service, applicationRepo } = buildService();
      applicationRepo.find.mockResolvedValueOnce([linkedApp()]);

      await service.bulkRemove(['cc-1'], admin);

      expect(applicationRepo.update).toHaveBeenCalledWith(
        'app-1',
        expect.objectContaining({ criminal_case_id: null, status_id: 'st-new' }),
      );
    });
  });

  describe('manual case damage + card enrichment', () => {
    const admin = { sub: 'auth-admin', role: Role.ADMIN } as never;

    let lastSql = '';
    const managerQuerySql = () => lastSql;

    function withManager(
      criminalCaseRepo: Record<string, unknown>,
      linkedTotal: number,
    ): { updates: Array<Record<string, unknown>> } {
      const updates: Array<Record<string, unknown>> = [];
      const manager = {
        query: jest.fn((sql: string) => {
          lastSql = sql;
          return Promise.resolve([{ total: linkedTotal }]);
        }),
        getRepository: jest.fn(() => ({
          save: jest.fn((e: Record<string, unknown>) => Promise.resolve({ ...e, id: 'cc-1' })),
          update: jest.fn((_id: string, patch: Record<string, unknown>) => {
            updates.push(patch);
            return Promise.resolve({ affected: 1 });
          }),
        })),
        createQueryBuilder: jest.fn(),
      };
      criminalCaseRepo.manager = {
        getRepository: () => ({ findOne: () => Promise.resolve(null) }),
        transaction: (fn: (m: unknown) => Promise<unknown>) => fn(manager),
      };
      return { updates };
    }

    it('create() sets damage_amount from linked damages/transfers and links fabula cards', async () => {
      const { service, criminalCaseRepo, enrichmentService } = buildService();
      const { updates } = withManager(criminalCaseRepo, 2_500_000);

      await service.create(
        {
          case_number: 'M1/2026-1',
          fabula: 'Карта 8600 0417 2046 8516 дан 500 000 сўм ечилган',
        },
        admin,
      );

      expect(updates).toEqual([{ damage_amount: '2500000.00', damage_currency: 'UZS' }]);
      expect(managerQuerySql()).toContain('is_transit');
      expect(enrichmentService.syncCardsAndPhonesForCases).toHaveBeenCalledWith([
        expect.objectContaining({
          criminalCaseId: 'cc-1',
          cards: [expect.objectContaining({ cardNumber: '8600041720468516' })],
        }),
      ]);
    });

    it('create() falls back to the damage extracted from fabula when nothing is linked', async () => {
      const { service, criminalCaseRepo } = buildService();
      const { updates } = withManager(criminalCaseRepo, 0);

      await service.create(
        { case_number: 'M1/2026-2', fabula: 'Фуқаро 3.641.000 сўм зарар кўрган' },
        admin,
      );

      expect(updates).toEqual([{ damage_amount: '3641000.00', damage_currency: 'UZS' }]);
    });

    it('create() keeps damage untouched when neither linked nor extractable', async () => {
      const { service, criminalCaseRepo } = buildService();
      const { updates } = withManager(criminalCaseRepo, 0);

      await service.create({ case_number: 'M1/2026-3', fabula: 'Суммаси номаълум' }, admin);

      expect(updates).toEqual([]);
    });

    it('update() adjusts procedural_stage when is_solved is changed manually', async () => {
      const { service, criminalCaseRepo } = buildService();
      withManager(criminalCaseRepo, 0);
      let savedStage: unknown = 'unset';
      (criminalCaseRepo as unknown as { manager: { transaction: unknown } }).manager.transaction = (
        fn: (m: unknown) => Promise<unknown>,
      ) =>
        fn({
          query: jest.fn(() => Promise.resolve([{ total: 0 }])),
          getRepository: () => ({
            save: (e: { procedural_stage?: unknown }) => {
              savedStage = e.procedural_stage;
              return Promise.resolve(e);
            },
            update: jest.fn(),
          }),
        });
      (criminalCaseRepo.findOne as jest.Mock).mockImplementation(() =>
        Promise.resolve({
          id: 'cc-1',
          district_id: 'dist-koson',
          procedural_stage: 'SENT_TO_COURT',
          is_solved: true,
          is_deleted: false,
          previous_case_numbers: [],
        }),
      );

      await service.update('cc-1', { is_solved: false }, admin);

      expect(savedStage).toBe('IN_INVESTIGATION');
    });
  });

  describe('list filter / stats consistency', () => {
    it('band filter normalises both sides to Latin so "v" matches stored Latin and Cyrillic bands', () => {
      const { service } = buildService();
      const calls: Array<[string, Record<string, unknown> | undefined]> = [];
      const qb: { andWhere: jest.Mock } = {
        andWhere: jest.fn((sql: string, params?: Record<string, unknown>): unknown => {
          calls.push([sql, params]);
          return qb;
        }),
      };
      (
        service as unknown as {
          applyListFilters: (q: unknown, query: unknown, allowed: string[] | null) => void;
        }
      ).applyListFilters(qb, { crime_band: 'в, v, б' }, null);

      const bandCall = calls.find(([sql]) => sql.includes('crime_band'));
      expect(bandCall).toBeDefined();
      expect(bandCall![0]).toContain('uz_search_norm(COALESCE(cc.crime_band');
      expect(bandCall![1]).toEqual({ crimeBands: ['v', 'b'] });
    });

    it('findAll strips heavy fields from list rows and returns a 200-char fabula_preview', async () => {
      const { service, criminalCaseRepo, applicationRepo } = buildService();
      const qb: Record<string, jest.Mock> = {};
      for (const m of [
        'leftJoinAndSelect',
        'where',
        'andWhere',
        'orderBy',
        'addOrderBy',
        'skip',
        'take',
      ]) {
        qb[m] = jest.fn(() => qb);
      }
      qb.getManyAndCount = jest.fn(() =>
        Promise.resolve([
          [
            {
              id: 'cc-1',
              fabula: 'x'.repeat(500),
              fabula_search_latin: 'y',
              suspect_tree: [{}],
              officer_notes: 'n',
              stat_flags: { a: 1 },
              case_number: 'M1',
            },
          ],
          1,
        ]),
      );
      criminalCaseRepo.createQueryBuilder.mockReturnValueOnce(qb as never);
      const cntQb: Record<string, jest.Mock> = {};
      for (const m of ['select', 'addSelect', 'where', 'andWhere', 'groupBy']) {
        cntQb[m] = jest.fn(() => cntQb);
      }
      cntQb.getRawMany = jest.fn(() => Promise.resolve([]));
      applicationRepo.createQueryBuilder.mockReturnValueOnce(cntQb as never);

      const res = await service.findAll({}, { sub: 'auth-admin', role: Role.ADMIN } as never);

      const item = res.items[0] as unknown as Record<string, unknown>;
      expect(item.fabula_preview).toBe('x'.repeat(200));
      for (const k of [
        'fabula',
        'fabula_search_latin',
        'suspect_tree',
        'officer_notes',
        'stat_flags',
      ]) {
        expect(item).not.toHaveProperty(k);
      }
      expect(item.case_number).toBe('M1');
    });

    it('stage list filter treats NULL stage like the stats (by is_solved)', () => {
      const { service } = buildService();
      const calls: Array<[string, Record<string, unknown> | undefined]> = [];
      const qb: { andWhere: jest.Mock } = {
        andWhere: jest.fn((sql: string, params?: Record<string, unknown>): unknown => {
          calls.push([sql, params]);
          return qb;
        }),
      };
      (
        service as unknown as {
          applyListFilters: (q: unknown, query: unknown, allowed: string[] | null) => void;
        }
      ).applyListFilters(qb, { procedural_stage: 'SENT_TO_COURT' }, null);
      const c = calls.find(([sql]) => sql.includes('proceduralStage'));
      expect(c![0]).toContain('COALESCE(cc.procedural_stage');
      expect(c![0]).toContain('cc.is_solved');
    });

    it('getStats.byDistrict groups by district_id OR cyber_district_id like the list filter', async () => {
      const { service, criminalCaseRepo, applicationRepo } = buildService();
      const row = (over: Record<string, unknown>) => ({
        id: 'x',
        crime_id: null,
        crime_article: '168-modda',
        crime_part: null,
        crime_band: null,
        is_solved: false,
        procedural_stage: null,
        damage_amount: null,
        damage_currency: 'UZS',
        crime_method_id: null,
        crime_method_name: 'Aniqlanmagan',
        platform: null,
        has_dq_warning: false,
        district_id: null,
        cyber_district_id: null,
        district_name: 'Aniqlanmagan',
        has_apps: false,
        ...over,
      });
      const ccQb: Record<string, jest.Mock> = {};
      for (const m of ['leftJoin', 'select', 'addSelect', 'where', 'andWhere']) {
        ccQb[m] = jest.fn(() => ccQb);
      }
      ccQb.getRawMany = jest.fn(() =>
        Promise.resolve([
          row({ district_id: 'dist-koson', district_name: 'Koson' }),
          row({ cyber_district_id: 'dist-koson', district_name: 'Koson' }),
          row({}),
        ]),
      );
      criminalCaseRepo.createQueryBuilder.mockReturnValueOnce(ccQb as never);
      const appQb: Record<string, jest.Mock> = {};
      for (const m of ['select', 'addSelect', 'where', 'andWhere']) {
        appQb[m] = jest.fn(() => appQb);
      }
      appQb.getRawOne = jest.fn(() => Promise.resolve({ total_apps: '0', linked_apps: '0' }));
      applicationRepo.createQueryBuilder.mockReturnValueOnce(appQb as never);

      const stats = await service.getStats({}, { sub: 'auth-admin', role: Role.ADMIN } as never);

      const koson = stats.byDistrict.find((d) => d.district_id === 'dist-koson');
      expect(koson?.total).toBe(2);
      expect(stats.byDistrict.find((d) => d.district_id === null)?.total).toBe(1);
      // NULL bosqich is_solved ga qarab (hammasi fosh etilmagan) — ro'yxat filtri bilan bir xil
      expect(stats.byProceduralStage).toEqual([{ stage: 'SUSPENDED_UNKNOWN', count: 3 }]);
    });
  });

  it('blocks DISTRICT_OFFICER from viewing criminal cases outside their assigned district', async () => {
    const { service } = buildService();
    await expect(
      service.findOne('cc-1', {
        sub: 'auth-district-qarshi',
        role: Role.DISTRICT_OFFICER,
      } as never),
    ).rejects.toThrow(ForbiddenException);
  });

  it('ranks suggested applications by card match, dual-script F.I.O match, and district', async () => {
    const { service, applicationRepo } = buildService();
    applicationRepo.find.mockResolvedValueOnce([]); // findOne
    const candidates = [
      {
        id: 'app-district-only',
        district_id: 'dist-koson',
        date: new Date('2026-05-20T00:00:00Z'),
        citizen: { full_name: 'Karimov Alisher' },
        card: { card_number: '9860000011112222' },
      },
      {
        id: 'app-exact-card-and-name',
        district_id: 'dist-koson',
        date: new Date('2026-05-18T00:00:00Z'),
        citizen: { full_name: 'Tilovov Jasur' },
        card: { card_number: '8600041720468516' },
      },
    ];
    const mockQb = {
      leftJoinAndSelect: () => mockQb,
      where: () => mockQb,
      andWhere: () => mockQb,
      orderBy: () => mockQb,
      take: () => mockQb,
      getMany: () => Promise.resolve(candidates),
    };
    applicationRepo.createQueryBuilder.mockReturnValue(mockQb);

    const suggestions = await service.getSuggestedApplications('cc-1', {
      sub: 'auth-admin',
      role: Role.ADMIN,
    } as never);

    expect(suggestions).toHaveLength(2);
    expect(suggestions[0].application.id).toBe('app-exact-card-and-name');
    expect(suggestions[0].score).toBeGreaterThan(suggestions[1].score);
    expect(suggestions[0].match_reasons.some((r) => r.includes('Karta mos'))).toBe(true);
    expect(suggestions[0].match_reasons.some((r) => r.includes('F.I.O mos'))).toBe(true);
  });

  it('supports bulkUpdateSolved and blocks DISTRICT_OFFICER on other districts in bulkRemove', async () => {
    const { service } = buildService();

    const solvedRes = await service.bulkUpdateSolved(['cc-1'], true, {
      sub: 'auth-admin',
      role: Role.ADMIN,
    } as never);
    expect(solvedRes).toEqual({ success: true, affected: 1 });

    await expect(
      service.bulkRemove(['cc-1'], {
        sub: 'auth-district-qarshi',
        role: Role.DISTRICT_OFFICER,
      } as never),
    ).rejects.toThrow(ForbiddenException);
  });

  it('supports filter-based bulkUpdateSolved with excluded_ids', async () => {
    const { service, criminalCaseRepo } = buildService();
    const andWhereCalls: Array<[string, Record<string, unknown> | undefined]> = [];
    const filterQb: {
      leftJoin: jest.Mock;
      select: jest.Mock;
      where: jest.Mock;
      andWhere: jest.Mock;
      getRawMany: jest.Mock;
    } = {
      leftJoin: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn((sql: string, params?: Record<string, unknown>) => {
        andWhereCalls.push([sql, params]);
        return filterQb;
      }),
      getRawMany: jest.fn().mockResolvedValue([{ id: 'cc-1' }, { id: 'cc-2' }]),
    };
    const updateQb = {
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue({ affected: 2 }),
    };
    criminalCaseRepo.createQueryBuilder
      .mockReturnValueOnce(filterQb as never)
      .mockReturnValueOnce(updateQb as never);

    const res = await service.bulkUpdateSolved(
      {
        mode: 'filter',
        excluded_ids: ['cc-excluded-1'],
        filters: { is_solved: 'false', district_id: '11111111-1111-4111-8111-111111111111' },
      },
      true,
      { sub: 'auth-admin', role: Role.ADMIN } as never,
    );

    expect(res).toEqual({ success: true, affected: 2 });
    expect(andWhereCalls.some(([sql]) => sql.includes('NOT IN (:...excludedIds)'))).toBe(true);
    expect(andWhereCalls.some(([sql]) => sql.includes('cc.is_solved = false'))).toBe(true);
    expect(updateQb.execute).toHaveBeenCalledTimes(1);
  });

  it('blocks DISTRICT_OFFICER from creating a criminal case in another district before save', async () => {
    const { service, criminalCaseRepo } = buildService();

    await expect(
      service.create(
        {
          case_number: 'M0011/2026-999',
          district_id: 'dist-koson',
        },
        { sub: 'auth-district-qarshi', role: Role.DISTRICT_OFFICER } as never,
      ),
    ).rejects.toThrow(ForbiddenException);

    expect(criminalCaseRepo.save).not.toHaveBeenCalled();
  });

  it('blocks non-admin from filter-based bulkRemove and rejects malformed UUID filters', async () => {
    const { service } = buildService();

    await expect(
      service.bulkRemove({ mode: 'filter', filters: {} }, {
        sub: 'auth-district-koson',
        role: Role.STAFF,
      } as never),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      service.bulkUpdateSolved(
        { mode: 'filter', filters: { district_id: 'not-a-valid-uuid' } },
        true,
        { sub: 'auth-admin', role: Role.ADMIN } as never,
      ),
    ).rejects.toThrow(BadRequestException);
  });
});

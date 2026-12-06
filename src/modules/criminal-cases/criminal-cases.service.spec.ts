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
        ]),
      ),
    };

    const statusHistoryRepo = {
      create: jest.fn((x: Record<string, unknown>) => x),
      save: jest.fn((x: Record<string, unknown>) => {
        savedHistory.push(x);
        return Promise.resolve(x);
      }),
    };

    const decisionTypeRepo = {
      find: jest.fn(() =>
        Promise.resolve([
          { id: 'dt-rad', name: 'Rad etilgan', is_active: true },
          { id: 'dt-init', name: "Jinoyat ishi qo'zg'atilgan (X/Y)", is_active: true },
        ]),
      ),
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

    const emptyRepo = { findOne: jest.fn(() => Promise.resolve(null)) };

    const service = new CriminalCasesService(
      criminalCaseRepo as never,
      applicationRepo as never,
      statusRepo as never,
      statusHistoryRepo as never,
      decisionTypeRepo as never,
      emptyRepo as never,
      emptyRepo as never,
      emptyRepo as never,
      emptyRepo as never,
      emptyRepo as never,
      userRepo as never,
    );

    return { service, criminalCaseRepo, applicationRepo, savedApps, savedHistory };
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

  it('auto-syncs application status, decision_type, decision_number, and status_history on link', async () => {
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
          decision_type_id: null,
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
    expect(savedApps[0].decision_type_id).toBe('dt-init');
    expect(savedApps[0].decision_number).toBe('M0011/2026-232');
    expect(savedHistory).toHaveLength(1);
    expect(savedHistory[0].to_status_id).toBe('st-init');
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
    const filterQb = {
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

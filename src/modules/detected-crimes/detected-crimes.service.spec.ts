import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import type { Response } from 'express';
import type { Repository } from 'typeorm';

import { Role } from '../../common/enums/role.enum';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import type { Citizen } from '../applications/citizens/citizen.entity';
import type { District } from '../applications/districts/district.entity';
import type { ApplicationStatus } from '../applications/statuses/application-status.entity';
import type { IntelligenceSyncService } from '../intelligence/intelligence-sync.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { SlaQueueService } from '../notifications/sla-queue.service';
import type { User } from '../users/user.entity';
import { DetectedCrimesService } from './detected-crimes.service';
import { DetectedCrime, DetectedCrimeQualification } from './entities/detected-crime.entity';
import { DetectedCrimeEvidence } from './entities/detected-crime-evidence.entity';
import type { DetectedCrimeStatus } from './entities/detected-crime-status.entity';
import { DetectedCrimeSuspect } from './entities/detected-crime-suspect.entity';

interface MockQb {
  leftJoin: jest.Mock;
  innerJoin: jest.Mock;
  leftJoinAndSelect: jest.Mock;
  innerJoinAndSelect: jest.Mock;
  select: jest.Mock;
  addSelect: jest.Mock;
  where: jest.Mock;
  andWhere: jest.Mock;
  setParameters: jest.Mock;
  orderBy: jest.Mock;
  addOrderBy: jest.Mock;
  skip: jest.Mock;
  take: jest.Mock;
  getMany: jest.Mock;
  getManyAndCount: jest.Mock;
  getRawOne: jest.Mock;
}

function createMockQb(overrides?: Partial<MockQb>): MockQb {
  const qb: MockQb = {
    leftJoin: jest.fn(),
    innerJoin: jest.fn(),
    leftJoinAndSelect: jest.fn(),
    innerJoinAndSelect: jest.fn(),
    select: jest.fn(),
    addSelect: jest.fn(),
    where: jest.fn(),
    andWhere: jest.fn(),
    setParameters: jest.fn(),
    orderBy: jest.fn(),
    addOrderBy: jest.fn(),
    skip: jest.fn(),
    take: jest.fn(),
    getMany: jest.fn().mockResolvedValue([]),
    getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
    getRawOne: jest.fn().mockResolvedValue(null),
    ...overrides,
  };
  for (const key of [
    'leftJoin',
    'innerJoin',
    'leftJoinAndSelect',
    'innerJoinAndSelect',
    'select',
    'addSelect',
    'where',
    'andWhere',
    'setParameters',
    'orderBy',
    'addOrderBy',
    'skip',
    'take',
  ] as const) {
    if (!overrides?.[key]) qb[key].mockReturnValue(qb);
  }
  return qb;
}

/** Umumiy maydonlar jinoyat ishidan o'qiladi: yozuv doim ishi bilan yuklanadi */
const dcOf = (criminalCase: Record<string, unknown>, own: Record<string, unknown> = {}) =>
  Object.assign(new DetectedCrime(), {
    id: 'dc-1',
    criminal_case_id: 'cc-1',
    criminal_case: { id: 'cc-1', ...criminalCase },
    suspects: [],
    evidences: [],
    ...own,
  });

const ADMIN_USER: JwtAccessPayload = { sub: 'auth-admin', username: 'admin', role: Role.ADMIN };
const BOSS_USER: JwtAccessPayload = { sub: 'auth-boss', username: 'boss', role: Role.BOSS };
const OFFICER_USER: JwtAccessPayload = {
  sub: 'auth-officer',
  username: 'officer',
  role: Role.DISTRICT_OFFICER,
};

describe('DetectedCrimesService', () => {
  let service: DetectedCrimesService;
  let repo: {
    findOne: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    update: jest.Mock;
    createQueryBuilder: jest.Mock;
    manager: { transaction: jest.Mock; query: jest.Mock; getRepository: jest.Mock };
  };
  let suspectRepo: {
    create: jest.Mock;
    save: jest.Mock;
    delete: jest.Mock;
    createQueryBuilder: jest.Mock;
    manager: unknown;
  };
  let evidenceRepo: {
    create: jest.Mock;
    save: jest.Mock;
    delete: jest.Mock;
    manager: unknown;
  };
  let statusRepo: { findOne: jest.Mock };
  let crimeStatusRepo: { findOne: jest.Mock };
  let districtRepo: { find: jest.Mock };
  let citizenRepo: Record<string, jest.Mock>;
  let userRepo: { findOne: jest.Mock };
  let slaQueueService: {
    scheduleForDetectedCrime: jest.Mock;
    cancelForDetectedCrime: jest.Mock;
  };
  let notificationsService: Record<'onDeadlineExtended' | 'onRecordCreated', jest.Mock>;
  let intelligenceSyncService: { syncDetectedCrimeById: jest.Mock };

  beforeEach(() => {
    suspectRepo = {
      create: jest.fn((d: Record<string, unknown>) => ({ ...d })),
      save: jest.fn().mockResolvedValue([]),
      delete: jest.fn().mockResolvedValue(undefined),
      createQueryBuilder: jest.fn(() => createMockQb()),
      manager: {},
    };
    evidenceRepo = {
      create: jest.fn((d: Record<string, unknown>) => ({ ...d })),
      save: jest.fn().mockResolvedValue([]),
      delete: jest.fn().mockResolvedValue(undefined),
      manager: {},
    };
    statusRepo = { findOne: jest.fn().mockResolvedValue(null) };
    crimeStatusRepo = { findOne: jest.fn().mockResolvedValue(null) };
    districtRepo = { find: jest.fn().mockResolvedValue([]) };
    citizenRepo = {};
    userRepo = { findOne: jest.fn().mockResolvedValue(null) };
    slaQueueService = {
      scheduleForDetectedCrime: jest.fn().mockResolvedValue(undefined),
      cancelForDetectedCrime: jest.fn().mockResolvedValue(undefined),
    };
    notificationsService = {
      onDeadlineExtended: jest.fn().mockResolvedValue(undefined),
      onRecordCreated: jest.fn().mockResolvedValue(undefined),
    };
    intelligenceSyncService = {
      syncDetectedCrimeById: jest.fn().mockResolvedValue(undefined),
    };

    const txQuery = jest.fn().mockResolvedValue([]);
    repo = {
      findOne: jest.fn(),
      create: jest.fn((d: Record<string, unknown>) => ({ ...d })),
      save: jest.fn((e: Record<string, unknown>) => Promise.resolve({ id: 'dc-1', ...e })),
      update: jest.fn().mockResolvedValue(undefined),
      createQueryBuilder: jest.fn(() => createMockQb()),
      manager: {
        query: txQuery,
        getRepository: jest.fn(() => ({ find: jest.fn().mockResolvedValue([]) })),
        transaction: jest.fn(async (cb: (mgr: Record<string, unknown>) => Promise<unknown>) => {
          const mgr = {
            query: txQuery,
            getRepository: jest.fn((entity: unknown) => {
              if (entity === DetectedCrime) return repo;
              if (entity === DetectedCrimeSuspect) return suspectRepo;
              if (entity === DetectedCrimeEvidence) return evidenceRepo;
              return repo;
            }),
          };
          return cb(mgr);
        }),
      },
    };

    service = new DetectedCrimesService(
      repo as unknown as Repository<DetectedCrime>,
      suspectRepo as unknown as Repository<DetectedCrimeSuspect>,
      evidenceRepo as unknown as Repository<DetectedCrimeEvidence>,
      statusRepo as unknown as Repository<ApplicationStatus>,
      crimeStatusRepo as unknown as Repository<DetectedCrimeStatus>,
      districtRepo as unknown as Repository<District>,
      citizenRepo as unknown as Repository<Citizen>,
      userRepo as unknown as Repository<User>,
      slaQueueService as unknown as SlaQueueService,
      notificationsService as unknown as NotificationsService,
      intelligenceSyncService as unknown as IntelligenceSyncService,
    );
  });

  describe('BOSS read-only enforcement & RBAC', () => {
    it('blocks BOSS role from update and extendDeadline', async () => {
      repo.findOne.mockResolvedValue(dcOf({ district_id: 'd1' }));
      await expect(service.update('dc-1', { decision_note: 'x' }, BOSS_USER)).rejects.toThrow(
        ForbiddenException,
      );
      await expect(service.extendDeadline('dc-1', { reason: 'Sabab' }, BOSS_USER)).rejects.toThrow(
        ForbiddenException,
      );
      expect(repo.save).not.toHaveBeenCalled();
    });

    it.each([
      ['DISTRICT_OFFICER', OFFICER_USER],
      ['OPERATOR', { sub: 'auth-op', username: 'operator1', role: Role.OPERATOR }],
    ])('%s sees and edits only records whose case is in an assigned district', async (_r, user) => {
      userRepo.findOne.mockResolvedValue({ id: 'u1', assigned_districts: [{ id: 'dist-1' }] });

      repo.findOne.mockResolvedValue(dcOf({ district_id: 'dist-other' }));
      await expect(service.findOne('dc-1', user)).rejects.toThrow(ForbiddenException);
      await expect(service.update('dc-1', { decision_note: 'x' }, user)).rejects.toThrow(
        ForbiddenException,
      );
      expect(repo.save).not.toHaveBeenCalled();

      // Ish kiber hudud bo'yicha ochiq bo'lsa, aniqlangan yozuvi ham ochiq
      repo.findOne.mockResolvedValue(
        dcOf({ district_id: 'dist-other', cyber_district_id: 'dist-1' }),
      );
      await expect(service.findOne('dc-1', user)).resolves.toMatchObject({ id: 'dc-1' });
    });
  });

  describe('findAll & repeat/citizen lookups', () => {
    it('escapes LIKE wildcards in search, caps limit at 200, and fails closed for officer without districts', async () => {
      const qb = createMockQb({ getManyAndCount: jest.fn().mockResolvedValue([[], 0]) });
      repo.createQueryBuilder.mockReturnValue(qb);

      const res = await service.findAll(
        { page: -2, limit: 500, search: 'AJ_2026%', status_id: 'st-1' },
        ADMIN_USER,
      );

      expect(qb.andWhere).toHaveBeenCalledWith(
        expect.stringContaining('ILIKE :q'),
        expect.objectContaining({
          q: '%AJ\\_2026\\%%',
        }),
      );
      expect(qb.andWhere).toHaveBeenCalledWith('dc.crime_status_id = :cstId', { cstId: 'st-1' });
      expect(res.meta.page).toBe(1);
      expect(res.meta.limit).toBe(200);

      userRepo.findOne.mockResolvedValue({ assigned_districts: [] });
      const officerQb = createMockQb();
      repo.createQueryBuilder.mockReturnValue(officerQb);
      await service.findAll({}, OFFICER_USER);
      expect(officerQb.andWhere).toHaveBeenCalledWith('1 = 0');
    });

    it('returns empty repeat history / citizen crimes immediately when DISTRICT_OFFICER has empty districts', async () => {
      userRepo.findOne.mockResolvedValue({ assigned_districts: [] });

      expect(await service.checkCitizenRepeatHistory('cit-1', undefined, OFFICER_USER)).toEqual({
        isRepeat: false,
        count: 0,
        items: [],
      });
      expect(await service.findByCitizenId('cit-1', OFFICER_USER)).toEqual([]);
      expect(suspectRepo.createQueryBuilder).not.toHaveBeenCalled();
    });
  });

  describe('update & extendDeadline', () => {
    it('rejects an invalid date and saves only its own columns', async () => {
      const existing = dcOf(
        { case_number: 'J-1', district: { id: 'd1' } },
        { deadline_at: new Date('2026-12-01'), closed_at: null },
      );
      repo.findOne.mockResolvedValue(existing);
      await expect(service.update('dc-1', { report_date: 'bad-date' }, ADMIN_USER)).rejects.toThrow(
        BadRequestException,
      );

      crimeStatusRepo.findOne.mockResolvedValue({ id: 'cst-done', is_final: true });
      await service.update(
        'dc-1',
        { crime_status_id: 'cst-done', kusp_number: ' K-7 ' },
        ADMIN_USER,
      );
      expect(repo.save).toHaveBeenCalledWith({
        id: 'dc-1',
        kusp_number: 'K-7',
        crime_status_id: 'cst-done',
        closed_at: expect.any(Date) as Date,
      });
      expect(slaQueueService.cancelForDetectedCrime).toHaveBeenCalledWith(
        'dc-1',
        new Date('2026-12-01').getTime(),
      );
      expect(intelligenceSyncService.syncDetectedCrimeById).toHaveBeenCalledWith('dc-1');
    });

    it('deduplicates suspects, queries repeat history only when it is not given, skips blank evidences', async () => {
      repo.findOne.mockResolvedValue(dcOf({}));
      suspectRepo.createQueryBuilder.mockReturnValue(
        createMockQb({
          getMany: jest.fn().mockResolvedValue([{ id: 'p-1', detected_crime: { id: 'dc-old' } }]),
        }),
      );
      await service.update(
        'dc-1',
        {
          suspects: [
            { citizen_id: 'cit-1', is_repeat_offender: false },
            { citizen_id: 'cit-1', is_repeat_offender: true },
            { citizen_id: 'cit-2' },
          ],
          evidences: [
            { title: '   ' },
            { title: 'iPhone 15', identifier_value: '356938035643809' },
          ],
        },
        ADMIN_USER,
      );
      expect(suspectRepo.createQueryBuilder).toHaveBeenCalledTimes(1);
      expect(suspectRepo.save).toHaveBeenCalledWith([
        expect.objectContaining({ citizen_id: 'cit-1', is_repeat_offender: false }),
        expect.objectContaining({ citizen_id: 'cit-2', is_repeat_offender: true }),
      ]);
      expect(evidenceRepo.save).toHaveBeenCalledWith([
        expect.objectContaining({ title: 'iPhone 15', identifier_value: '356938035643809' }),
      ]);
    });

    it('extendDeadline rejects empty reason and reschedules SLA + sends notification on valid request', async () => {
      const item = dcOf({}, { detected_at: new Date('2026-11-01') });
      repo.findOne.mockResolvedValue(item);

      await expect(service.extendDeadline('dc-1', { reason: '   ' }, ADMIN_USER)).rejects.toThrow(
        BadRequestException,
      );

      statusRepo.findOne.mockResolvedValue({ id: 'st-ext' });
      await service.extendDeadline(
        'dc-1',
        { reason: 'Ekspertiza', extend_days: 500, prosecutor_approval_number: 'P-9' },
        ADMIN_USER,
      );

      expect(repo.update).toHaveBeenCalledWith(
        'dc-1',
        expect.objectContaining({
          sla_days: 365, // clamped at 365 max
          extension_reason: 'Ekspertiza',
          prosecutor_approval_number: 'P-9',
          status_id: 'st-ext',
        }),
      );
      expect(slaQueueService.scheduleForDetectedCrime).toHaveBeenCalledWith('dc-1');
      expect(notificationsService.onDeadlineExtended).toHaveBeenCalled();
    });

    it('extendDeadline on an overdue historical case extends into the future rather than computing a past date from detected_at', async () => {
      const sixtyDaysAgo = new Date(Date.now() - 60 * 24 * 3600 * 1000);
      const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 3600 * 1000);
      repo.findOne.mockResolvedValue(
        dcOf({}, { id: 'dc-old', detected_at: sixtyDaysAgo, deadline_at: thirtyDaysAgo }),
      );
      statusRepo.findOne.mockResolvedValue({ id: 'st-ext' });

      const beforeMs = Date.now();
      await service.extendDeadline(
        'dc-old',
        { reason: 'Tergov uzaytirildi', extend_days: 15 },
        ADMIN_USER,
      );

      const updatePatch = (repo.update.mock.calls[0] as [string, { deadline_at: Date }])[1];
      expect(updatePatch.deadline_at.getTime()).toBeGreaterThanOrEqual(
        beforeMs + 14 * 24 * 3600 * 1000,
      );
    });

    it('findOne throws NotFoundException when record is missing', async () => {
      repo.findOne.mockResolvedValue(null);
      await expect(service.findOne('missing', ADMIN_USER)).rejects.toThrow(NotFoundException);
    });
  });

  describe('getStats, getMapStats & exportExcel', () => {
    it('getStats returns instant zeros for officer without districts and clamps inProgressCount >= 0', async () => {
      userRepo.findOne.mockResolvedValue({ assigned_districts: [] });
      const zeroStats = await service.getStats(OFFICER_USER);
      expect(zeroStats.total).toBe(0);
      expect(repo.createQueryBuilder).not.toHaveBeenCalled();

      repo.createQueryBuilder.mockReturnValue(
        createMockQb({
          getRawOne: jest.fn().mockResolvedValue({
            total: '10',
            criminalCount: '6',
            adminCount: '3',
            preInvCount: '1',
            finalCount: '4',
            overdueCount: '2',
          }),
        }),
      );
      const stats = await service.getStats(ADMIN_USER);
      expect(stats).toEqual({
        total: 10,
        criminalCount: 6,
        adminCount: 3,
        preInvCount: 1,
        finalCount: 4,
        inProgressCount: 6,
        overdueCount: 2,
      });
    });

    it('getMapStats swaps reversed custom dates, ignores invalid dates, and deduplicates suspect neighborhoods per crime', async () => {
      const qb = createMockQb({
        getMany: jest.fn().mockResolvedValue([
          dcOf(
            { district_id: 'd1', damage_amount: 1_000_000 },
            {
              suspects: [
                // Two suspects in the SAME neighborhood must count the crime ONCE!
                { citizen: { neighborhood: { id: 'nb-1', name: 'Navro‘z', district_id: 'd1' } } },
                { citizen: { neighborhood: { id: 'nb-1', name: 'Navro‘z', district_id: 'd1' } } },
              ],
            },
          ),
        ]),
      });
      repo.createQueryBuilder.mockReturnValue(qb);
      districtRepo.find.mockResolvedValue([
        { id: 'd1', name: 'Qarshi sh.', region: { code: 'QASHQADARYO' } },
        { id: 'd-tosh', name: 'Toshkent', region: { code: 'TOSHKENT' } },
      ]);

      const res = await service.getMapStats(
        { period: 'custom', startDate: '2026-11-28', endDate: '2026-11-01' },
        ADMIN_USER,
      );

      const fromCall = qb.andWhere.mock.calls.find(
        (c: unknown[]) => typeof c[0] === 'string' && c[0].includes(':fromDate'),
      ) as [string, { fromDate: Date }];
      const toCall = qb.andWhere.mock.calls.find(
        (c: unknown[]) => typeof c[0] === 'string' && c[0].includes(':toDate'),
      ) as [string, { toDate: Date }];
      expect(fromCall[1].fromDate.getTime()).toBeLessThan(toCall[1].toDate.getTime());

      expect(res.total).toBe(1);
      expect(res.totalDamage).toBe(1_000_000);
      expect(res.byDistrict.map((d) => d.id)).toEqual(['d1']);
      expect(res.byNeighborhood).toHaveLength(1);
      expect(res.byNeighborhood[0].count).toBe(1);
    });

    it('getMapStats returns unassignedCount and takes mahalla district_name from the mahalla own district', async () => {
      const qb = createMockQb({
        getMany: jest.fn().mockResolvedValue([
          dcOf(
            {
              district_id: 'd1',
              district: { id: 'd1', name: 'Qarshi sh.' },
              damage_amount: 100,
              neighborhood: { id: 'nb-9', name: 'Yangi MFY', district_id: 'd2' },
            },
            {
              suspects: [
                { citizen: { neighborhood: { id: 'nb-x', name: 'X', district_id: 'd1' } } },
              ],
            },
          ),
          dcOf({ district_id: null, damage_amount: 50 }, { id: 'dc-2' }),
          dcOf({ district_id: null, damage_amount: 0 }, { id: 'dc-3' }),
        ]),
      });
      repo.createQueryBuilder.mockReturnValue(qb);
      districtRepo.find.mockResolvedValue([
        { id: 'd1', name: 'Qarshi sh.', region: { code: 'QASHQADARYO' } },
        { id: 'd2', name: 'Koson t.', region: { code: 'QASHQADARYO' } },
      ]);

      const res = await service.getMapStats({ period: 'all' }, ADMIN_USER);

      expect(res.total).toBe(3);
      expect(res.unassignedCount).toBe(2);
      expect(res.byDistrict.reduce((s, d) => s + d.count, 0) + res.unassignedCount).toBe(res.total);
      // dc o'z mahallasiga ega bo'lsa gumonlanuvchi mahallasi qo'shilmaydi (ko'paytirilmaydi)
      expect(res.byNeighborhood).toHaveLength(1);
      expect(res.byNeighborhood[0]).toMatchObject({
        id: 'nb-9',
        count: 1,
        district_name: 'Koson t.',
      });
    });

    it('getNeighborhoodCrimes applies take(250) only after the category filter (no SQL limit when filtering)', async () => {
      const mk = (id: string, article: string) =>
        dcOf({ damage_amount: 1, crime: { article, title: null } }, { id });
      const rows = [
        ...Array.from({ length: 300 }, (_, i) => mk(`o${i}`, '100-modda')),
        ...Array.from({ length: 300 }, (_, i) => mk(`f${i}`, '168-modda')),
      ];
      const qb = createMockQb({ getMany: jest.fn().mockResolvedValue(rows) });
      repo.createQueryBuilder.mockReturnValue(qb);

      const filtered = await service.getNeighborhoodCrimes(
        'nb-1',
        { crimeCategory: 'fraud', period: 'all' },
        ADMIN_USER,
      );
      expect(qb.take).not.toHaveBeenCalled();
      expect(filtered).toHaveLength(250);
      expect(filtered.every((r) => String(r.id).startsWith('f'))).toBe(true);

      const qb2 = createMockQb({ getMany: jest.fn().mockResolvedValue([]) });
      repo.createQueryBuilder.mockReturnValue(qb2);
      await service.getNeighborhoodCrimes('nb-1', { period: 'all' }, ADMIN_USER);
      expect(qb2.take).toHaveBeenCalledWith(250);
    });

    it('exportExcel builds 3 sheets, sanitizes formula injection, escapes search wildcards, and adds SUM formulas', async () => {
      const qb = createMockQb({
        getMany: jest.fn().mockResolvedValue([
          dcOf(
            { case_number: '=CMD|calc', damage_amount: 750_000 },
            {
              case_number: 'AJ-2026-0001',
              detected_at: new Date('2026-11-20T00:00:00.000Z'),
              qualification_type: DetectedCrimeQualification.CRIMINAL,
              suspects: [
                {
                  role_in_crime: 'TASHKILOTCHI',
                  detention_status: 'USHLANGAN',
                  is_repeat_offender: true,
                  citizen: { full_name: 'Ali Valiyev', passport: 'AA1234567' },
                },
              ],
              evidences: [
                { evidence_type: 'PHONE', title: 'Samsung S24', identifier_value: 'IMEI-123' },
              ],
            },
          ),
        ]),
      });
      repo.createQueryBuilder.mockReturnValue(qb);

      const chunks: Buffer[] = [];
      const setHeader = jest.fn();
      const end = jest.fn();
      const res = {
        setHeader,
        end,
        write: jest.fn((c: Buffer | Uint8Array | string) => {
          chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
          return true;
        }),
        on: jest.fn(),
        once: jest.fn(),
        emit: jest.fn(),
      } as unknown as Response;

      await service.exportExcel({ search: '100%_test' }, res, ADMIN_USER);

      expect(qb.andWhere).toHaveBeenCalledWith(
        expect.stringContaining('ILIKE :q'),
        expect.objectContaining({
          q: '%100\\%\\_test%',
        }),
      );
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(Buffer.concat(chunks) as unknown as ExcelJS.Buffer);
      expect(wb.worksheets.map((w) => w.name)).toEqual([
        'Aniqlangan jinoyatlar',
        'Gumonlanuvchilar',
        'Ashyoviy dalillar',
      ]);
      const ws1 = wb.getWorksheet('Aniqlangan jinoyatlar')!;
      expect(ws1.getRow(2).getCell(4).value).toBe("'=CMD|calc");
      expect(ws1.getRow(3).getCell(22).value).toEqual({ formula: 'SUM(V2:V2)' });
      expect(end).toHaveBeenCalled();
    });
  });

  describe('stats filters', () => {
    it('getStats applies the same list filters (search, district, status, period) as findAll', async () => {
      const qb = createMockQb({
        getRawOne: jest.fn().mockResolvedValue({ total: '3' }),
      });
      repo.createQueryBuilder.mockReturnValue(qb);
      const stats = await service.getStats(ADMIN_USER, {
        search: 'firibgarlik',
        district_id: 'dist-1',
        status_id: 'cst-1',
        date_from: '2026-01-01',
        date_to: '2026-01-31',
      });
      expect(stats.total).toBe(3);
      const clauses = qb.andWhere.mock.calls.map((c: unknown[]) => String(c[0])).join(' | ');
      expect(clauses).toContain('dc.case_number ILIKE :q');
      expect(clauses).toContain('cc.district_id = :dId');
      expect(clauses).toContain('dc.crime_status_id = :cstId');
      expect(clauses).toContain('dc.detected_at >= :dateFrom');
      expect(clauses).toContain('dc.detected_at <= :dateTo');
      // Qidiruv ishlatadigan join'lar mavjud
      const joins = qb.leftJoin.mock.calls.map((c: unknown[]) => String(c[1]));
      expect(joins).toEqual(expect.arrayContaining(['neighborhood', 'organ', 'investigator']));
    });
  });
});

import { Readable } from 'node:stream';

import { ForbiddenException } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { DataSource } from 'typeorm';

import { ApplicationRepeatType } from '../../src/common/enums/appeal-classification.enum';
import { Role } from '../../src/common/enums/role.enum';
import type { JwtAccessPayload } from '../../src/common/types/jwt-payload.interface';
import { Application } from '../../src/modules/applications/application.entity';
import { ApplicationsStatisticsService } from '../../src/modules/applications/applications-statistics.service';
import { Citizen } from '../../src/modules/applications/citizens/citizen.entity';
import { Crime } from '../../src/modules/applications/crimes/crime.entity';
import { ApplicationDamage } from '../../src/modules/applications/damages/application-damage.entity';
import { District } from '../../src/modules/applications/districts/district.entity';
import { Neighborhood } from '../../src/modules/applications/neighborhoods/neighborhood.entity';
import { ApplicationsReportsService } from '../../src/modules/applications/reports/applications-reports.service';
import {
  ApplicationStatus,
  ApplicationStatusCategory,
} from '../../src/modules/applications/statuses/application-status.entity';
import { Card } from '../../src/modules/applications/transfers/cards/card.entity';
import { Transfer } from '../../src/modules/applications/transfers/transfer.entity';
import { Auth } from '../../src/modules/auth/auth.entity';
import { CriminalCasesStatisticsService } from '../../src/modules/criminal-cases/criminal-cases-statistics.service';
import { CriminalCase } from '../../src/modules/criminal-cases/entities/criminal-case.entity';
import { DetectedCrimesService } from '../../src/modules/detected-crimes/detected-crimes.service';
import { DetectedCrime } from '../../src/modules/detected-crimes/entities/detected-crime.entity';
import { DetectedCrimeEvidence } from '../../src/modules/detected-crimes/entities/detected-crime-evidence.entity';
import { DetectedCrimeStatus } from '../../src/modules/detected-crimes/entities/detected-crime-status.entity';
import { DetectedCrimeSuspect } from '../../src/modules/detected-crimes/entities/detected-crime-suspect.entity';
import type { FinancialFlowService } from '../../src/modules/financial-flow/financial-flow.service';
import { DigitalIdentifierEntity } from '../../src/modules/intelligence/entities/digital-identifier.entity';
import { EntityApplicationLink } from '../../src/modules/intelligence/entities/entity-application-link.entity';
import { PhoneEntity } from '../../src/modules/intelligence/entities/phone.entity';
import { IntelligenceSearchService } from '../../src/modules/intelligence/intelligence-search.service';
import { MinioController } from '../../src/modules/minio/minio.controller';
import type { MinioService } from '../../src/modules/minio/minio.service';
import { UploadedFile } from '../../src/modules/minio/uploaded-file.entity';
import type { NotificationsService } from '../../src/modules/notifications/notifications.service';
import type { SlaQueueService } from '../../src/modules/notifications/sla-queue.service';
import { User } from '../../src/modules/users/user.entity';
import { createIntegrationDataSource, resetAndMigrateDatabase } from './pg-test-harness';

describe('Real PostgreSQL Map Stats, Reports, Search & MinIO SQL Fallback', () => {
  let dataSource: DataSource;
  let districtA: District;
  let districtB: District;
  let neighborhoodA: Neighborhood;
  let crimeFraud: Crime;
  let crimeTheft: Crime;
  let crimeOther: Crime;
  let citizenA: Citizen;
  let officerAUser: User;
  let officerAAuth: JwtAccessPayload;
  let superAdminAuth: JwtAccessPayload;
  let legacyEvidenceKey: string;

  beforeAll(async () => {
    dataSource = createIntegrationDataSource();
    await dataSource.initialize();
    await resetAndMigrateDatabase(dataSource);

    const districtRepo = dataSource.getRepository(District);
    const neighborhoodRepo = dataSource.getRepository(Neighborhood);
    const crimeRepo = dataSource.getRepository(Crime);
    const statusRepo = dataSource.getRepository(ApplicationStatus);
    const citizenRepo = dataSource.getRepository(Citizen);
    const cardRepo = dataSource.getRepository(Card);
    const transferRepo = dataSource.getRepository(Transfer);
    const appRepo = dataSource.getRepository(Application);
    const damageRepo = dataSource.getRepository(ApplicationDamage);
    const ccRepo = dataSource.getRepository(CriminalCase);
    const dcRepo = dataSource.getRepository(DetectedCrime);
    const authRepo = dataSource.getRepository(Auth);
    const userRepo = dataSource.getRepository(User);

    districtA = await districtRepo.save(
      districtRepo.create({
        name: 'Qarshi sh.',
        latitude: 38.86,
        longitude: 65.79,
        population: 280000,
      }),
    );
    districtB = await districtRepo.save(
      districtRepo.create({
        name: "G'uzor t.",
        latitude: 38.62,
        longitude: 66.25,
        population: 210000,
      }),
    );

    neighborhoodA = await neighborhoodRepo.save(
      neighborhoodRepo.create({
        name: 'Mustaqillik MFY',
        district_id: districtA.id,
        latitude: 38.861,
        longitude: 65.792,
      }),
    );

    crimeFraud = await crimeRepo.save(
      crimeRepo.create({
        article: '168-modda',
        title: 'Firibgarlik',
        scope: 'APPLICATION',
      }),
    );
    crimeTheft = await crimeRepo.save(
      crimeRepo.create({
        article: '169-modda',
        title: "O'g'rilik",
        scope: 'APPLICATION',
      }),
    );
    crimeOther = await crimeRepo.save(
      crimeRepo.create({
        article: '278/8-modda',
        title: 'Kiberjinoyat',
        scope: 'APPLICATION',
      }),
    );

    const activeStatus = await statusRepo.save(
      statusRepo.create({
        name: 'Jarayonda (Test)',
        code: 'IN_PROGRESS_TEST',
        category: ApplicationStatusCategory.IN_PROGRESS,
        color: 'blue',
      }),
    );

    citizenA = await citizenRepo.save(
      citizenRepo.create({
        full_name: "G'ulomov Sardorbek",
        passport: 'AB1234567',
        pinfl: '31001901234567',
        phone_number: '+998901112233',
        district_id: districtA.id,
        neighborhood_id: neighborhoodA.id,
      }),
    );

    const fraudCard = await cardRepo.save(
      cardRepo.create({
        card_number: '8600123456789012',
        full_name: "G'ulomov Sardorbek",
        citizen_id: citizenA.id,
      }),
    );

    const now = new Date();

    const trFraud = await transferRepo.save(
      transferRepo.create({
        amount: 2_000_000,
        currency: 'UZS',
        receiver_card_id: fraudCard.id,
        is_transit: false,
      }),
    );

    legacyEvidenceKey = 'evidence/legacy-proof.png';

    const appFraud = await appRepo.save(
      appRepo.create({
        application_number: 'INT-APP-001',
        date: now,
        district_id: districtA.id,
        citizen_id: citizenA.id,
        crime_id: crimeFraud.id,
        status_id: activeStatus.id,
        status: 'in_progress',
        transfer_id: trFraud.id,
        repeat_type: ApplicationRepeatType.PRIMARY,
        description: "G'uzor tumanida plastik kartadan firibgarlik yo'li bilan pul yechilgan",
        suspect_tree: [
          {
            id: 'node-1',
            label: 'Soxta kanal',
            photo: legacyEvidenceKey,
          },
        ] as unknown as Application['suspect_tree'],
        deadline_at: new Date(now.getTime() + 12 * 60 * 60 * 1000),
        sla_days: 10,
      }),
    );

    const appTheft = await appRepo.save(
      appRepo.create({
        application_number: 'INT-APP-002',
        date: now,
        district_id: districtA.id,
        citizen_id: citizenA.id,
        crime_id: crimeTheft.id,
        status_id: activeStatus.id,
        status: 'in_progress',
        repeat_type: ApplicationRepeatType.PRIMARY,
        description: "O'g'rilik holati bo'yicha murojaat",
      }),
    );

    await damageRepo.save(
      damageRepo.create({
        application_id: appTheft.id,
        amount: 500_000,
        currency: 'UZS',
      }),
    );

    // Other crime in districtB
    const appOther = await appRepo.save(
      appRepo.create({
        application_number: 'INT-APP-003',
        date: now,
        district_id: districtB.id,
        citizen_id: citizenA.id,
        crime_id: crimeOther.id,
        status_id: activeStatus.id,
        status: 'in_progress',
        repeat_type: ApplicationRepeatType.PRIMARY,
      }),
    );
    await damageRepo.save(
      damageRepo.create({
        application_id: appOther.id,
        amount: 300_000,
        currency: 'UZS',
      }),
    );

    // Soft-deleted application must NEVER be counted in map stats
    await appRepo.save(
      appRepo.create({
        application_number: 'INT-APP-DELETED',
        date: now,
        district_id: districtA.id,
        crime_id: crimeFraud.id,
        is_deleted: true,
      }),
    );

    // Criminal cases (including raw article fallback without crime_id — exact 42703 regression!)
    await ccRepo.save([
      ccRepo.create({
        case_number: 'CC-INT-001',
        card_approval_status: 'Тўхтатилган',
        investigation_result: 'ЖПКнинг 364-моддаси  (айбланувчи номалум)',
        initiated_at: now,
        district_id: districtA.id,
        neighborhood_id: neighborhoodA.id,
        crime_id: crimeFraud.id,
        damage_amount: '4000000',
        damage_currency: 'UZS',
      }),
      ccRepo.create({
        case_number: 'CC-INT-002',
        card_approval_status: "To'xtatilgan",
        investigation_result: 'JPKning 364-moddasi (ayblanuvchi nomalum)',
        initiated_at: now,
        district_id: districtA.id,
        neighborhood_id: neighborhoodA.id,
        crime_id: crimeTheft.id,
        damage_amount: '1500000',
        damage_currency: 'UZS',
      }),
      ccRepo.create({
        case_number: 'CC-INT-003',
        initiated_at: now,
        district_id: districtB.id,
        crime_id: null,
        crime_article_raw: '278/8-modda 2-qism',
        damage_amount: '750000',
        damage_currency: 'UZS',
      }),
    ]);

    // Detected crimes
    const solvedCases = await ccRepo.save([
      ccRepo.create({
        case_number: 'DC-INT-001',
        is_solved: true,
        // Ish sanasi hisobot davridan tashqarida: jinoyat ishlari sonlariga aralashmaydi
        initiated_at: new Date('2020-01-15T00:00:00Z'),
        district_id: districtA.id,
        neighborhood_id: neighborhoodA.id,
        crime_id: crimeFraud.id,
        damage_amount: '1200000',
        damage_currency: 'UZS',
      }),
      ccRepo.create({
        case_number: 'DC-INT-002',
        is_solved: true,
        initiated_at: new Date('2020-01-15T00:00:00Z'),
        district_id: districtA.id,
        crime_id: crimeTheft.id,
        damage_amount: '800000',
        damage_currency: 'UZS',
      }),
      ccRepo.create({
        case_number: 'DC-INT-003',
        is_solved: true,
        initiated_at: new Date('2020-01-15T00:00:00Z'),
        district_id: districtB.id,
        crime_id: crimeOther.id,
        damage_amount: '450000',
        damage_currency: 'UZS',
      }),
    ]);
    await dcRepo.save(
      solvedCases.map((c) =>
        dcRepo.create({ criminal_case_id: c.id, case_number: c.case_number, detected_at: now }),
      ),
    );

    // Seed District Officer bound ONLY to districtA for RBAC/IDOR checks
    const officerAuthRecord = await authRepo.save(
      authRepo.create({
        username: 'officer_a_int',
        password: 'hashed_password_placeholder',
        role: Role.DISTRICT_OFFICER,
      }),
    );
    officerAUser = await userRepo.save(
      userRepo.create({
        auth_id: officerAuthRecord.id,
        first_name: 'Tuman',
        last_name: 'Xodimi',
        assigned_districts: [districtA],
      }),
    );

    officerAAuth = {
      sub: officerAUser.auth_id,
      username: 'officer_a',
      role: Role.DISTRICT_OFFICER,
    };
    superAdminAuth = {
      sub: '00000000-0000-4000-8000-000000000001',
      username: 'superadmin',
      role: Role.SUPER_ADMIN,
    };

    expect(appFraud.id).toBeTruthy();
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      await dataSource.destroy();
    }
  });

  it('runs ApplicationsStatisticsService.getStatistics, getDistrictReport, and getSlaOverview on real PostgreSQL', async () => {
    const service = new ApplicationsStatisticsService(
      dataSource.getRepository(Application),
      dataSource.getRepository(Transfer),
      dataSource.getRepository(ApplicationDamage),
      dataSource.getRepository(District),
      dataSource.getRepository(User),
    );

    const stats = await service.getStatistics('month', undefined, undefined, superAdminAuth);
    expect(stats.summary.totalApplications).toBe(3);
    expect(stats.summary.totalLoss).toBe(2_800_000);

    const qarshi = stats.byDistrict.find((d) => d.id === districtA.id);
    expect(qarshi).toBeDefined();
    expect(qarshi?.count).toBe(2);
    expect(qarshi?.crimeBreakdown).toEqual({ fraud: 1, theft: 1, other: 0 });
    expect(qarshi?.crimeLoss).toEqual({ fraud: 2_000_000, theft: 500_000, other: 0 });

    const guzor = stats.byDistrict.find((d) => d.id === districtB.id);
    expect(guzor?.count).toBe(1);
    expect(guzor?.crimeBreakdown).toEqual({ fraud: 0, theft: 0, other: 1 });
    expect(guzor?.crimeLoss).toEqual({ fraud: 0, theft: 0, other: 300_000 });

    // District officer scoping only sees districtA
    const scoped = await service.getStatistics('month', undefined, undefined, officerAAuth);
    expect(scoped.summary.totalApplications).toBe(2);

    const report = await service.getDistrictReport('month', undefined, undefined, superAdminAuth);
    expect(report.summary.totalCount).toBe(3);

    const sla = await service.getSlaOverview(superAdminAuth);
    expect(sla.totalActive).toBeGreaterThanOrEqual(1);
    expect(sla.due24hCount).toBeGreaterThanOrEqual(1);
  });

  it('runs CriminalCasesStatisticsService.getMapStats and getDistrictReport on real PostgreSQL (cc.crime_article_raw regression)', async () => {
    const service = new CriminalCasesStatisticsService(
      dataSource.getRepository(CriminalCase),
      dataSource.getRepository(District),
      dataSource.getRepository(User),
    );

    const mapStats = await service.getMapStats({ period: 'month' }, superAdminAuth);
    expect(mapStats.total).toBe(3);
    expect(mapStats.totalDamage).toBe(6_250_000);

    const qarshi = mapStats.byDistrict.find((d) => d.id === districtA.id);
    expect(qarshi?.count).toBe(2);
    expect(qarshi?.crimeBreakdown).toEqual({ fraud: 1, theft: 1, other: 0 });
    expect(qarshi?.crimeLoss).toEqual({ fraud: 4_000_000, theft: 1_500_000, other: 0 });

    const guzor = mapStats.byDistrict.find((d) => d.id === districtB.id);
    expect(guzor?.count).toBe(1);
    expect(guzor?.crimeBreakdown).toEqual({ fraud: 0, theft: 0, other: 1 });
    expect(guzor?.crimeLoss).toEqual({ fraud: 0, theft: 0, other: 750_000 });

    // Kirill va lotincha bir xil status bitta guruhda
    expect(mapStats.byOutcome).toHaveLength(2);
    expect(mapStats.byOutcome).toEqual(
      expect.arrayContaining([
        {
          status: "To'xtatilgan",
          result: 'JPKning 364-moddasi (ayblanuvchi nomalum)',
          district_id: districtA.id,
          count: 2,
        },
        { status: null, result: null, district_id: districtB.id, count: 1 },
      ]),
    );

    const districtReport = await service.getDistrictReport(
      'month',
      undefined,
      undefined,
      superAdminAuth,
    );
    expect(districtReport.summary.totalCount).toBe(3);
  });

  it('runs DetectedCrimesService.getMapStats on real PostgreSQL', async () => {
    const service = new DetectedCrimesService(
      dataSource.getRepository(DetectedCrime),
      dataSource.getRepository(DetectedCrimeSuspect),
      dataSource.getRepository(DetectedCrimeEvidence),
      dataSource.getRepository(ApplicationStatus),
      dataSource.getRepository(DetectedCrimeStatus),
      dataSource.getRepository(District),
      dataSource.getRepository(Citizen),
      dataSource.getRepository(User),
      {} as unknown as SlaQueueService,
      {} as unknown as NotificationsService,
    );

    const mapStats = await service.getMapStats({ period: 'month' }, superAdminAuth);
    expect(mapStats.total).toBe(3);
    expect(mapStats.totalDamage).toBe(2_450_000);

    const qarshi = mapStats.byDistrict.find((d) => d.id === districtA.id);
    expect(qarshi?.count).toBe(2);
    expect(qarshi?.crimeBreakdown).toEqual({ fraud: 1, theft: 1, other: 0 });
    expect(qarshi?.crimeLoss).toEqual({ fraud: 1_200_000, theft: 800_000, other: 0 });

    const guzor = mapStats.byDistrict.find((d) => d.id === districtB.id);
    expect(guzor?.count).toBe(1);
    expect(guzor?.crimeBreakdown).toEqual({ fraud: 0, theft: 0, other: 1 });
    expect(guzor?.crimeLoss).toEqual({ fraud: 0, theft: 0, other: 450_000 });
  });

  it('runs ApplicationsReportsService.getOperationalMatrix on real PostgreSQL', async () => {
    const service = new ApplicationsReportsService(
      dataSource.getRepository(Application),
      dataSource.getRepository(District),
      dataSource.getRepository(Crime),
      dataSource.getRepository(User),
    );

    const matrix = await service.getOperationalMatrix({}, superAdminAuth);
    expect(matrix.total.year_total).toBeGreaterThanOrEqual(3);
    expect(matrix.total.m168_year).toBeGreaterThanOrEqual(1);
    expect(matrix.total.m169_year).toBeGreaterThanOrEqual(1);
  });

  it('runs IntelligenceSearchService.globalSearch using real PostgreSQL uz_search_norm() dual-script search', async () => {
    const service = new IntelligenceSearchService(
      dataSource.getRepository(PhoneEntity),
      dataSource.getRepository(DigitalIdentifierEntity),
      dataSource.getRepository(EntityApplicationLink),
      dataSource.getRepository(Citizen),
      dataSource.getRepository(Card),
      dataSource.getRepository(Transfer),
      dataSource.getRepository(Application),
      dataSource.getRepository(User),
      { identifyBank: () => 'Uzcard' } as unknown as FinancialFlowService,
      dataSource.getRepository(DetectedCrime),
      dataSource.getRepository(DetectedCrimeSuspect),
      dataSource.getRepository(DetectedCrimeEvidence),
    );

    // Search in Cyrillic for a Latin-stored citizen ("G'ulomov Sardorbek")
    const byName = await service.globalSearch('Ғуломов', undefined, 20, superAdminAuth);
    expect(byName.countsByCategory.citizens).toBeGreaterThanOrEqual(1);

    // Search by 16-digit card number
    const byCard = await service.globalSearch('8600123456789012', undefined, 20, superAdminAuth);
    expect(byCard.countsByCategory.cards).toBeGreaterThanOrEqual(1);
  });

  it('executes MinioController legacy SQL fallback cleanly on real PostgreSQL and enforces district IDOR', async () => {
    const getFileStreamMock = jest
      .fn()
      .mockImplementation(() =>
        Promise.resolve(Readable.from(Buffer.from([0x89, 0x50, 0x4e, 0x47]))),
      );
    const minioServiceStub = {
      getStat: jest.fn().mockResolvedValue({ size: 4, metaData: {} }),
      getFileStream: getFileStreamMock,
    } as unknown as MinioService;

    const controller = new MinioController(
      minioServiceStub,
      dataSource.getRepository(UploadedFile),
      dataSource.getRepository(User),
    );

    const makeRes = () => {
      const headers: Record<string, string> = {};
      return {
        setHeader: jest.fn((k: string, v: string) => {
          headers[k.toLowerCase()] = v;
        }),
        on: jest.fn(),
        once: jest.fn(),
        emit: jest.fn(),
        write: jest.fn(),
        end: jest.fn(),
        headers,
      } as unknown as Response;
    };

    // Officer A owns districtA where legacyEvidenceKey is referenced in app.suspect_tree -> ALLOWED
    const reqAllowed = { user: officerAAuth } as unknown as Request;
    const resAllowed = makeRes();
    await expect(
      controller.viewFile(legacyEvidenceKey, resAllowed, reqAllowed),
    ).resolves.toBeUndefined();
    expect(getFileStreamMock).toHaveBeenCalledWith(legacyEvidenceKey);

    // Unreferenced legacy key -> FORBIDDEN for district officer (fail-closed)
    await expect(
      controller.viewFile('evidence/other-district-secret.png', makeRes(), reqAllowed),
    ).rejects.toThrow(ForbiddenException);
  });
});

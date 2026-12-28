import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { DataSource, Repository } from 'typeorm';

import { Role } from '../../common/enums/role.enum';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import type { IntelligenceService } from '../intelligence/intelligence.service';
import type { User } from '../users/user.entity';
import { AgentResourcesService } from './agent-resources.service';
import { AGENT_REFERENCE_TYPES, AGENT_TOOLS_CATALOG } from './agent-tools.catalog';

type MockQb = Record<string, jest.Mock>;

function createMockQb(rows: unknown[] = [], total = rows.length): MockQb {
  const qb: MockQb = {
    leftJoin: jest.fn().mockReturnThis(),
    leftJoinAndSelect: jest.fn().mockReturnThis(),
    innerJoinAndSelect: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn((sort: string) => {
      if (/\bCOALESCE\s*\(/i.test(sort)) {
        throw new Error(`TypeORMError: "${sort}" alias was not found`);
      }
      return qb;
    }),
    addOrderBy: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    take: jest.fn().mockReturnThis(),
    getManyAndCount: jest.fn().mockResolvedValue([rows, total]),
  };
  return qb;
}

describe('AgentResourcesService (diverse queries & security)', () => {
  const districtOfficer: JwtAccessPayload = {
    sub: 'auth-officer',
    username: 'officer1',
    role: Role.DISTRICT_OFFICER,
    is_root: false,
    scope: 'agent:read',
  };

  const bossUser: JwtAccessPayload = {
    sub: 'auth-boss',
    username: 'boss1',
    role: Role.BOSS,
    is_root: false,
    scope: 'agent:read',
  };

  const userRepo = {
    findOne: jest.fn(),
  };
  const intelligenceService = {
    getCitizenDossier: jest.fn(),
    getCardDossier: jest.fn(),
    getPhoneDossier: jest.fn(),
    getIdentifierDossier: jest.fn(),
  };

  let mockRepo: { createQueryBuilder: jest.Mock; findOne: jest.Mock; find: jest.Mock };
  let dataSource: { getRepository: jest.Mock };
  let service: AgentResourcesService;

  beforeEach(() => {
    jest.clearAllMocks();
    mockRepo = {
      createQueryBuilder: jest.fn(),
      findOne: jest.fn(),
      find: jest.fn().mockResolvedValue([]),
    };
    dataSource = {
      getRepository: jest.fn().mockReturnValue(mockRepo),
    };
    service = new AgentResourcesService(
      dataSource as unknown as DataSource,
      userRepo as unknown as Repository<User>,
      intelligenceService as unknown as IntelligenceService,
    );
  });

  // ---------------------------------------------------------------------------
  // APPLICATIONS
  // ---------------------------------------------------------------------------
  it('enforces district-scope and combines loss, provider, bank, card, phone, SLA, date & Cyrillic search on findAllApplications', async () => {
    userRepo.findOne.mockResolvedValue({
      auth_id: 'auth-officer',
      assigned_districts: [{ id: 'dist-1' }],
    });
    const qb = createMockQb([
      {
        id: 'app-1',
        application_number: '101/2026',
        created_at: new Date('2026-12-01T00:00:00Z'),
        deadline_at: new Date('2026-12-05T00:00:00Z'),
        status: 'IN_PROGRESS',
        application_status: { name: 'Jarayonda' },
        citizen_id: 'cit-1',
        citizen: { full_name: 'ҲАСАНОВ АЛИШЕР' },
        district_id: 'dist-1',
        district: { name: 'Qarshi sh.' },
        crime_id: 'cr-1',
        crime: { article: '168-modda' },
        crime_method: { name: 'Telegram firibgarlik' },
        source: { name: '102' },
        transfer: { amount: 55_000_000, currency: 'UZS', payment_provider: { name: 'Click' } },
        criminal_case_id: 'cc-1',
        description: 'A'.repeat(300),
      },
    ]);
    mockRepo.createQueryBuilder.mockReturnValue(qb);

    const res = await service.findAllApplications(
      {
        district_id: 'dist-1',
        citizen_id: 'cit-1',
        crime_id: 'cr-1',
        crime_method_id: 'cm-1',
        status_id: 'st-1',
        source_id: 'src-1',
        provider_id: 'prov-1',
        bank_id: 'bank-1',
        card_id: 'card-1',
        card_number: '8600 1234 5678 9012',
        phone: '+998 90 123 45 67',
        min_loss: 50_000_000,
        max_loss: 100_000_000,
        date_from: '2026-11-01',
        date_to: '2026-12-07',
        sla_filter: 'overdue',
        has_criminal_case: true,
        unresolved_only: true,
        search: 'Ҳасанов',
        limit: 99, // must clamp to 25
      },
      districtOfficer,
    );

    expect(res.resource).toBe('applications');
    expect(res.limit).toBe(25);
    expect(res.total).toBe(1);
    expect(res.items[0].route).toBe('/applications/app-1');
    expect((res.items[0].fabula_excerpt as string).length).toBe(220);

    const clauses = qb.andWhere.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(clauses.some((c) => c.includes('a.district_id IN'))).toBe(true);
    expect(clauses.some((c) => c.includes('t.payment_provider_id = :providerId'))).toBe(true);
    expect(clauses.some((c) => c.includes('sc.bank_id = :bankId'))).toBe(true);
    expect(clauses.some((c) => c.includes('sc.card_number ILIKE :cardPat'))).toBe(true);
    expect(clauses.some((c) => c.includes('p.phone_number ILIKE :phonePat'))).toBe(true);
    expect(clauses.some((c) => c.includes('a.deadline_at < :now'))).toBe(true);
    expect(clauses.some((c) => c.includes('a.criminal_case_id IS NOT NULL'))).toBe(true);
    expect(clauses.some((c) => c.includes('uz_search_norm(a.application_number)'))).toBe(true);
  });

  it('supports due_24h, due_72h, active SLA filters and has_criminal_case=false', async () => {
    for (const sla of ['due_24h', 'due_72h', 'active'] as const) {
      const qb = createMockQb([]);
      mockRepo.createQueryBuilder.mockReturnValue(qb);
      await service.findAllApplications({ sla_filter: sla, has_criminal_case: false }, bossUser);
      const clauses = qb.andWhere.mock.calls.map((c: unknown[]) => String(c[0]));
      expect(clauses.some((c) => c.includes('a.criminal_case_id IS NULL'))).toBe(true);
    }
  });

  it('returns empty list immediately when DISTRICT_OFFICER has no assigned districts', async () => {
    userRepo.findOne.mockResolvedValue({ auth_id: 'auth-officer', assigned_districts: [] });

    for (const call of [
      () => service.findAllApplications({}, districtOfficer),
      () => service.findAllCitizens({}, districtOfficer),
      () => service.findAllCards({}, districtOfficer),
      () => service.findAllTransfers({}, districtOfficer),
      () => service.findAllCriminalCases({}, districtOfficer),
      () => service.findAllDetectedCrimes({}, districtOfficer),
      () => service.findAllPhones({}, districtOfficer),
      () => service.findAllIdentifiers({}, districtOfficer),
    ]) {
      const res = await call();
      expect(res.total).toBe(0);
      expect(res.items).toEqual([]);
    }
    expect(dataSource.getRepository).not.toHaveBeenCalled();
  });

  it('blocks cross-district findOneApplication and loads multi-hop transfers for authorized access', async () => {
    userRepo.findOne.mockResolvedValue({
      auth_id: 'auth-officer',
      assigned_districts: [{ id: 'dist-1' }],
    });
    mockRepo.findOne.mockResolvedValueOnce({
      id: 'app-other',
      district_id: 'dist-999',
      is_deleted: false,
    });
    await expect(service.findOneApplication('app-other', districtOfficer)).rejects.toThrow(
      ForbiddenException,
    );

    mockRepo.findOne.mockResolvedValueOnce({
      id: 'app-ok',
      application_number: '55/2026',
      district_id: 'dist-1',
      district: { id: 'dist-1', name: 'Qarshi sh.' },
      citizen: { id: 'c-1', full_name: 'KARIMOV A.', phone_number: '+998901112233' },
      crime: { id: 'cr-1', article: '168-modda' },
      is_deleted: false,
    });
    mockRepo.find.mockResolvedValueOnce([
      {
        id: 'tr-1',
        amount: 12_000_000,
        currency: 'UZS',
        destination_type: 'CARD',
        payment_provider: { name: 'Payme' },
        sender_card_id: 'sc-1',
        sender_card: { card_number: '8600111122223333' },
        receiver_card_id: 'rc-1',
        receiver_card: { card_number: '9860444455556666' },
      },
    ]);

    const detail = await service.findOneApplication('app-ok', districtOfficer);
    expect(detail.application_number).toBe('55/2026');
    expect((detail.transfers as unknown[]).length).toBe(1);
    expect(detail.route).toBe('/applications/app-ok');
  });

  it('throws NotFoundException when application does not exist', async () => {
    mockRepo.findOne.mockResolvedValue(null);
    await expect(service.findOneApplication('missing-id', bossUser)).rejects.toThrow(
      NotFoundException,
    );
  });

  // ---------------------------------------------------------------------------
  // CITIZENS & CARDS
  // ---------------------------------------------------------------------------
  it('filters citizens by gender, birth year range, district, neighborhood, occupation, and passport/name search', async () => {
    const qb = createMockQb([
      {
        id: 'cit-1',
        full_name: 'KARIMOV BOBUR',
        phone_number: '+998901234567',
        birth_date: '1992-05-10',
        gender: 'male',
        district_id: 'd-1',
        district: { name: 'Koson t.' },
        neighborhood: { name: 'Mustaqillik MFY' },
      },
    ]);
    mockRepo.createQueryBuilder.mockReturnValue(qb);

    const res = await service.findAllCitizens(
      {
        search: 'AB1234567',
        district_id: 'd-1',
        neighborhood_id: 'n-1',
        gender: 'male',
        birth_year_from: 1990,
        birth_year_to: 1995,
        occupation_id: 'occ-1',
      },
      bossUser,
    );

    expect(res.resource).toBe('citizens');
    expect(res.items[0].route).toBe('/citizens/cit-1');
    const clauses = qb.andWhere.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(clauses.some((c) => c.includes('c.gender = :gender'))).toBe(true);
    expect(clauses.some((c) => c.includes('EXTRACT(YEAR FROM c.birth_date) >= :byFrom'))).toBe(
      true,
    );
    expect(clauses.some((c) => c.includes('c.passport ILIKE :rawPat'))).toBe(true);
  });

  it('filters cards by bank, citizen, card_type, card_status, and card number digits', async () => {
    const qb = createMockQb([
      {
        id: 'card-1',
        card_number: '8600123456789012',
        full_name: 'ALIYEV VALI',
        card_type: 'UZCARD',
        card_status: 'BLOCKED',
        bank_id: 'b-1',
        bank: { name: 'Agrobank' },
        citizen_id: 'cit-1',
        citizen: { full_name: 'ALIYEV VALI' },
      },
    ]);
    mockRepo.createQueryBuilder.mockReturnValue(qb);

    const res = await service.findAllCards(
      {
        search: '8600 1234',
        bank_id: 'b-1',
        citizen_id: 'cit-1',
        card_type: 'uzcard',
        card_status: 'blocked',
      },
      bossUser,
    );

    expect(res.resource).toBe('cards');
    expect(res.items[0].bank_name).toBe('Agrobank');
    expect(res.items[0].route).toBe('/cards/card-1');
    expect(qb.andWhere).toHaveBeenCalledWith('card.card_type = :cardType', {
      cardType: 'UZCARD',
    });
    expect(qb.andWhere).toHaveBeenCalledWith('card.card_status = :cardStatus', {
      cardStatus: 'BLOCKED',
    });
  });

  // ---------------------------------------------------------------------------
  // TRANSFERS
  // ---------------------------------------------------------------------------
  it('filters transfers by cards, provider, bank, destination_type, amount range, and enforces district access on findOneTransfer', async () => {
    const qb = createMockQb([
      {
        id: 'tr-1',
        application_id: 'app-1',
        amount: 25_000_000,
        currency: 'UZS',
        transfer_date: '2026-12-01',
        destination_type: 'CRYPTO',
        is_transit: true,
        payment_provider: { name: 'Click' },
        sender_card_id: 'sc-1',
        sender_card: { card_number: '8600000011112222' },
        receiver_card_id: 'rc-1',
        receiver_card: { card_number: '9860000033334444' },
      },
    ]);
    mockRepo.createQueryBuilder.mockReturnValue(qb);

    const res = await service.findAllTransfers(
      {
        application_id: 'app-1',
        sender_card_id: 'sc-1',
        receiver_card_id: 'rc-1',
        card_number: '86000000',
        provider_id: 'prov-1',
        bank_id: 'bank-1',
        destination_type: 'crypto',
        min_amount: 10_000_000,
        max_amount: 30_000_000,
        date_from: '2026-11-01',
        date_to: '2026-12-07',
      },
      bossUser,
    );
    expect(res.resource).toBe('transfers');
    expect(res.items[0].is_transit).toBe(true);
    expect(qb.andWhere).toHaveBeenCalledWith('t.destination_type = :destType', {
      destType: 'CRYPTO',
    });

    // Cross-district check on findOneTransfer
    userRepo.findOne.mockResolvedValue({
      auth_id: 'auth-officer',
      assigned_districts: [{ id: 'dist-1' }],
    });
    mockRepo.findOne.mockResolvedValueOnce({
      id: 'tr-other',
      application: { district_id: 'dist-other' },
    });
    await expect(service.findOneTransfer('tr-other', districtOfficer)).rejects.toThrow(
      ForbiddenException,
    );
  });

  // ---------------------------------------------------------------------------
  // CRIMINAL CASES & DETECTED CRIMES
  // ---------------------------------------------------------------------------
  it('filters criminal cases by platform, stage, solved flag, card/phone/app links, and loads linked apps in findOneCriminalCase', async () => {
    const qb = createMockQb([
      {
        id: 'cc-1',
        case_number: 'M0011/2026-232',
        initiated_at: new Date('2026-12-02T00:00:00Z'),
        district_id: 'd-1',
        district: { name: 'Chiroqchi t.' },
        crime: { article: '169-modda' },
        crime_method: { name: 'APK zararli dastur' },
        is_solved: false,
        procedural_stage: 'IN_INVESTIGATION',
        platform: 'TELEGRAM',
        damage_amount: 80_000_000,
        victim_full_name: 'RUSTAMOV S.',
        fabula: 'Telegram orqali APK yuborilgan',
      },
    ]);
    mockRepo.createQueryBuilder.mockReturnValue(qb);

    const res = await service.findAllCriminalCases(
      {
        district_id: 'd-1',
        crime_id: 'cr-1',
        crime_method_id: 'cm-1',
        platform: 'telegram',
        procedural_stage: 'in_investigation',
        is_solved: false,
        linked_only: true,
        application_id: 'app-1',
        card_id: 'card-1',
        phone_id: 'ph-1',
        min_damage: 50_000_000,
        search: 'APK',
      },
      bossUser,
    );
    expect(res.resource).toBe('criminal-cases');
    expect(res.items[0].route).toBe('/criminal-cases/cc-1');
    expect(qb.andWhere).toHaveBeenCalledWith('cc.platform = :platform', { platform: 'TELEGRAM' });
    expect(qb.andWhere).toHaveBeenCalledWith('cc.is_solved = :isSolved', { isSolved: false });

    mockRepo.findOne.mockResolvedValueOnce({
      id: 'cc-1',
      case_number: 'M0011/2026-232',
      district_id: 'd-1',
      is_deleted: false,
    });
    mockRepo.find.mockResolvedValueOnce([{ id: 'app-1', application_number: '101/2026' }]);
    const detail = await service.findOneCriminalCase('cc-1', bossUser);
    expect((detail.linked_applications as unknown[]).length).toBe(1);
  });

  it('filters detected crimes by district, crime, status, investigator, organ, and KUSP search', async () => {
    const qb = createMockQb([
      {
        id: 'dc-1',
        title: 'Kiber firibgarlik fosh etildi',
        case_number: 'DC-77',
        kusp_number: 'KUSP-99',
        detected_at: new Date('2026-12-03T00:00:00Z'),
        district_id: 'd-1',
        district: { name: 'Shahrisabz sh.' },
        crime: { article: '168-modda' },
        crime_status: { name: 'Tergovda' },
        investigator: { full_name: 'Tergovchi A.' },
        investigating_organ: { name: 'IIV TB' },
      },
    ]);
    mockRepo.createQueryBuilder.mockReturnValue(qb);

    const res = await service.findAllDetectedCrimes(
      {
        district_id: 'd-1',
        crime_id: 'cr-1',
        status_id: 'st-1',
        investigator_id: 'inv-1',
        organ_id: 'org-1',
        search: 'KUSP-99',
      },
      bossUser,
    );
    expect(res.resource).toBe('detected-crimes');
    expect(res.items[0].status).toBe('Tergovda');
    expect(res.items[0].route).toBe('/detected-crimes/dc-1');
  });

  // ---------------------------------------------------------------------------
  // PHONES & IDENTIFIERS
  // ---------------------------------------------------------------------------
  it('filters phones and digital identifiers and delegates findOne to IntelligenceService', async () => {
    const qbPhones = createMockQb([
      {
        id: 'ph-1',
        phone_number: '998901234567',
        formatted_number: '+998 90 123 45 67',
        operator: 'Beeline',
        citizen_id: 'cit-1',
        citizen: { full_name: 'ALIYEV V.' },
      },
    ]);
    mockRepo.createQueryBuilder.mockReturnValueOnce(qbPhones);
    const phRes = await service.findAllPhones(
      { search: '+998 90 123', operator: 'Beeline', citizen_id: 'cit-1' },
      bossUser,
    );
    expect(phRes.items[0].route).toBe('/dossier/phone/ph-1');

    const qbIdents = createMockQb([
      {
        id: 'id-1',
        type: 'telegram',
        type_label: 'Telegram',
        raw_value: '@scammer_uz',
        citizen_id: 'cit-1',
        citizen: { full_name: 'ALIYEV V.' },
      },
    ]);
    mockRepo.createQueryBuilder.mockReturnValueOnce(qbIdents);
    const idRes = await service.findAllIdentifiers(
      { search: 'scammer', type: 'telegram', citizen_id: 'cit-1' },
      bossUser,
    );
    expect(idRes.items[0].route).toBe('/dossier/identifier/id-1');

    intelligenceService.getPhoneDossier.mockResolvedValue({
      entityType: 'phone',
      phone: { phone_number: '998901234567' },
      citizen: null,
      stats: { totalApplications: 3 },
    });
    const phDetail = await service.findOnePhone('ph-1', bossUser);
    expect(phDetail.route).toBe('/dossier/phone/ph-1');
  });

  // ---------------------------------------------------------------------------
  // ALL 14 REFERENCE LOOKUPS + TOOLS CATALOG
  // ---------------------------------------------------------------------------
  it('supports all 14 reference lookup types and rejects unauthorized/unknown tables', async () => {
    for (const refType of AGENT_REFERENCE_TYPES) {
      const qb = createMockQb(
        [{ id: `${refType}-1`, name: 'Test', article: '168', full_name: 'Inv' }],
        1,
      );
      mockRepo.createQueryBuilder.mockReturnValueOnce(qb);
      const res = await service.lookupReference(
        refType,
        { search: 'test', district_id: 'd-1', crime_id: 'c-1', limit: 10 },
        bossUser,
      );
      expect(res.type).toBe(refType);
      expect(res.total).toBe(1);
    }

    await expect(service.lookupReference('auth', {}, bossUser)).rejects.toThrow(
      BadRequestException,
    );
    await expect(service.lookupReference('users', {}, bossUser)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('builds unified daily brief with apps, cases, detected crimes, suspicious cards, and RBAC-gated audit', async () => {
    const superAdmin: JwtAccessPayload = {
      sub: 'auth-sa',
      username: 'super',
      role: Role.SUPER_ADMIN,
      is_root: true,
      scope: 'agent:read',
    };

    mockRepo.createQueryBuilder
      .mockReturnValueOnce(
        createMockQb(
          [
            {
              id: 'app-1',
              application_number: '501/2026',
              citizen_id: 'c-1',
              citizen: { full_name: 'KARIMOV A.' },
              transfer: { amount: 25_000_000, currency: 'UZS' },
            },
          ],
          3,
        ),
      ) // todayApps
      .mockReturnValueOnce(createMockQb([], 2)) // overdueApps
      .mockReturnValueOnce(
        createMockQb([{ id: 'cc-1', case_number: 'M1/2026', is_solved: true }], 1),
      ) // todayCases
      .mockReturnValueOnce(createMockQb([{ id: 'dc-1', title: 'APK firibgarlik' }], 2)) // todayDetected
      .mockReturnValueOnce(
        createMockQb(
          [{ id: 'card-1', card_number: '9860080314509367', card_status: 'BLOCKED' }],
          4,
        ),
      ); // suspiciousCards

    const saRes = await service.getDailyBrief(superAdmin, {
      summary: 'Audit ok',
      kpis: [],
      facts: { todayLogs: 42, failedAuth24h: 1, blockedIpsCount: 0 },
    });

    expect(saRes.facts.today_applications).toBe(3);
    expect(saRes.facts.today_criminal_cases).toBe(1);
    expect(saRes.facts.today_detected_crimes).toBe(2);
    expect(saRes.facts.suspicious_cards_total).toBe(4);
    expect(saRes.facts.audit).toEqual({ todayLogs: 42, failedAuth24h: 1, blockedIpsCount: 0 });
    expect(saRes.links.some((l) => l.route === '/audit')).toBe(true);

    // Non-SUPER_ADMIN MUST NOT receive audit details even if auditBrief is passed
    for (let i = 0; i < 5; i++) {
      mockRepo.createQueryBuilder.mockReturnValueOnce(createMockQb([], 0));
    }
    const bossRes = await service.getDailyBrief(bossUser, {
      summary: 'Secret',
      kpis: [],
      facts: { todayLogs: 99 },
    });
    expect(bossRes.facts.audit).toBeNull();
    expect(bossRes.links.some((l) => l.route === '/audit')).toBe(false);
  });

  it('builds cross-model topic brief for APK (applications, affected citizens, criminal cases, detected crimes)', async () => {
    mockRepo.createQueryBuilder
      .mockReturnValueOnce(createMockQb([{ id: 'cm-apk', name: 'APK zararli dastur' }], 1)) // crime-methods
      .mockReturnValueOnce(
        createMockQb(
          [
            {
              id: 'app-apk-1',
              application_number: '701/2026',
              citizen_id: 'cit-1',
              citizen: { full_name: 'RUSTAMOV S.' },
            },
            {
              id: 'app-apk-2',
              application_number: '702/2026',
              citizen_id: 'cit-1', // duplicate citizen must be deduplicated
              citizen: { full_name: 'RUSTAMOV S.' },
            },
          ],
          2,
        ),
      ) // applications
      .mockReturnValueOnce(
        createMockQb([{ id: 'cc-apk-1', case_number: 'M0110229/2026-18695' }], 1),
      ) // criminal-cases
      .mockReturnValueOnce(createMockQb([{ id: 'dc-apk-1', title: 'APK fosh etildi' }], 1)); // detected-crimes

    const res = await service.getTopicBrief('APK', 'today', bossUser);
    expect(res.facts.applications_total).toBe(2);
    expect((res.facts.affected_citizens as unknown[]).length).toBe(1);
    expect(res.facts.criminal_cases_total).toBe(1);
    expect(res.facts.detected_crimes_total).toBe(1);
    expect(res.summary).toContain('APK');
    expect(res.links.some((l) => l.route === '/citizens/cit-1')).toBe(true);

    await expect(service.getTopicBrief('   ', 'all', bossUser)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('exposes complete read-only tools catalog for multi-step agent chaining', () => {
    expect(AGENT_REFERENCE_TYPES).toHaveLength(14);
    expect(AGENT_TOOLS_CATALOG.every((t) => t.method === 'GET')).toBe(true);
    expect(AGENT_TOOLS_CATALOG.map((t) => t.id)).toEqual(
      expect.arrayContaining([
        'daily_brief',
        'topic_brief',
        'lookup_reference',
        'list_applications',
        'get_application',
        'list_citizens',
        'list_cards',
        'list_transfers',
        'list_criminal_cases',
        'list_detected_crimes',
        'list_phones',
        'list_identifiers',
      ]),
    );
  });
});

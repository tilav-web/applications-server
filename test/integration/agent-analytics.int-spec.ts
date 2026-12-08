import type { DataSource } from 'typeorm';

import { Role } from '../../src/common/enums/role.enum';
import { TransferDestinationType } from '../../src/common/enums/transfer-destination-type.enum';
import type { JwtAccessPayload } from '../../src/common/types/jwt-payload.interface';
import { AgentAnalyticsService } from '../../src/modules/agent/agent-analytics.service';
import { Application } from '../../src/modules/applications/application.entity';
import type { ApplicationsService } from '../../src/modules/applications/applications.service';
import type { ApplicationsChainService } from '../../src/modules/applications/applications-chain.service';
import { Citizen } from '../../src/modules/applications/citizens/citizen.entity';
import { Crime } from '../../src/modules/applications/crimes/crime.entity';
import { CrimeMethod } from '../../src/modules/applications/crimes/methods/crime-method.entity';
import { District } from '../../src/modules/applications/districts/district.entity';
import { Card } from '../../src/modules/applications/transfers/cards/card.entity';
import { CardPhone } from '../../src/modules/applications/transfers/cards/card-phone.entity';
import { Transfer } from '../../src/modules/applications/transfers/transfer.entity';
import { Auth } from '../../src/modules/auth/auth.entity';
import { CriminalCase } from '../../src/modules/criminal-cases/entities/criminal-case.entity';
import { CriminalCaseCard } from '../../src/modules/criminal-cases/entities/criminal-case-card.entity';
import { DetectedCrime } from '../../src/modules/detected-crimes/entities/detected-crime.entity';
import { DetectedCrimeSuspect } from '../../src/modules/detected-crimes/entities/detected-crime-suspect.entity';
import type { FinancialFlowService } from '../../src/modules/financial-flow/financial-flow.service';
import { DigitalIdentifierEntity } from '../../src/modules/intelligence/entities/digital-identifier.entity';
import { EntityApplicationLink } from '../../src/modules/intelligence/entities/entity-application-link.entity';
import { PhoneEntity } from '../../src/modules/intelligence/entities/phone.entity';
import type { IntelligenceService } from '../../src/modules/intelligence/intelligence.service';
import { User } from '../../src/modules/users/user.entity';
import { createIntegrationDataSource, resetAndMigrateDatabase } from './pg-test-harness';

describe('Real PostgreSQL Agent Deep Analytics (Fraudsters, Clusters, Hidden Links, Anomalies)', () => {
  let dataSource: DataSource;
  let analyticsService: AgentAnalyticsService;

  let districtA: District;
  let districtB: District;
  let cardDropper1: Card;
  let cardTransit2: Card;
  let cardUnlinkedForPhoneMatch: Card;
  let cardUnlinkedForNameMatch: Card;
  let cardMasked: Card;
  let citizenSuspectOwner: Citizen;
  let cryptoWallet: DigitalIdentifierEntity;

  let superAdminAuth: JwtAccessPayload;
  let officerAAuth: JwtAccessPayload;

  beforeAll(async () => {
    dataSource = createIntegrationDataSource();
    await dataSource.initialize();
    await resetAndMigrateDatabase(dataSource);

    const districtRepo = dataSource.getRepository(District);
    const crimeRepo = dataSource.getRepository(Crime);
    const methodRepo = dataSource.getRepository(CrimeMethod);
    const citizenRepo = dataSource.getRepository(Citizen);
    const cardRepo = dataSource.getRepository(Card);
    const cardPhoneRepo = dataSource.getRepository(CardPhone);
    const phoneRepo = dataSource.getRepository(PhoneEntity);
    const identifierRepo = dataSource.getRepository(DigitalIdentifierEntity);
    const transferRepo = dataSource.getRepository(Transfer);
    const appRepo = dataSource.getRepository(Application);
    const linkRepo = dataSource.getRepository(EntityApplicationLink);
    const ccRepo = dataSource.getRepository(CriminalCase);
    const ccCardRepo = dataSource.getRepository(CriminalCaseCard);
    const dcRepo = dataSource.getRepository(DetectedCrime);
    const dcSuspectRepo = dataSource.getRepository(DetectedCrimeSuspect);
    const authRepo = dataSource.getRepository(Auth);
    const userRepo = dataSource.getRepository(User);

    districtA = await districtRepo.save(districtRepo.create({ name: 'Qarshi sh.' }));
    districtB = await districtRepo.save(districtRepo.create({ name: 'Koson t.' }));

    const crime168 = await crimeRepo.save(
      crimeRepo.create({ article: '168-modda', description: 'Firibgarlik' }),
    );
    const methodApk = await methodRepo.save(
      methodRepo.create({ name: 'APK zararli dastur', code: 'APK_TEST', crimes: [crime168] }),
    );

    const authSa = await authRepo.save(
      authRepo.create({
        username: 'sa_analytics',
        password: 'hashed-password',
        role: Role.SUPER_ADMIN,
        is_root: true,
      }),
    );
    await userRepo.save(
      userRepo.create({
        auth_id: authSa.id,
        first_name: 'Super',
        last_name: 'Admin',
        assigned_districts: [],
      }),
    );
    superAdminAuth = {
      sub: authSa.id,
      username: authSa.username,
      role: Role.SUPER_ADMIN,
      is_root: true,
      scope: 'agent:read',
    };

    const authOffA = await authRepo.save(
      authRepo.create({
        username: 'officer_a_analytics',
        password: 'hashed-password',
        role: Role.DISTRICT_OFFICER,
        is_root: false,
      }),
    );
    await userRepo.save(
      userRepo.create({
        auth_id: authOffA.id,
        first_name: 'Officer',
        last_name: 'Qarshi',
        assigned_districts: [districtA],
      }),
    );
    officerAAuth = {
      sub: authOffA.id,
      username: authOffA.username,
      role: Role.DISTRICT_OFFICER,
      is_root: false,
      scope: 'agent:read',
    };

    // Citizens
    const victim1 = await citizenRepo.save(
      citizenRepo.create({ full_name: 'Aliyev Rustam', district_id: districtA.id }),
    );
    const victim2 = await citizenRepo.save(
      citizenRepo.create({ full_name: 'Karimova Nodira', district_id: districtB.id }),
    );
    const victim3 = await citizenRepo.save(
      citizenRepo.create({ full_name: 'Tursunov Bekzod', district_id: districtA.id }),
    );
    citizenSuspectOwner = await citizenRepo.save(
      citizenRepo.create({ full_name: 'Sattorov Sardor', district_id: districtA.id }),
    );
    await citizenRepo.save(
      citizenRepo.create({ full_name: 'Rahimov Jasur', district_id: districtA.id }),
    );

    // Cards & phones & crypto wallet
    const victimCard1 = await cardRepo.save(
      cardRepo.create({ card_number: '8600010101010101', full_name: 'Aliyev Rustam' }),
    );
    cardDropper1 = await cardRepo.save(
      cardRepo.create({
        card_number: '9860123456789012',
        full_name: 'Dropper One',
        citizen_id: citizenSuspectOwner.id,
      }),
    );
    cardTransit2 = await cardRepo.save(
      cardRepo.create({ card_number: '9860999988887777', full_name: 'Transit Two' }),
    );
    cardUnlinkedForPhoneMatch = await cardRepo.save(
      cardRepo.create({ card_number: '8600555566667777', full_name: 'Nomalum Karta' }),
    );
    cardUnlinkedForNameMatch = await cardRepo.save(
      cardRepo.create({ card_number: '8600444433332222', full_name: 'Рахимов Жасур' }),
    );
    cardMasked = await cardRepo.save(
      cardRepo.create({
        card_number: null,
        masked_number: '986012******9012',
        full_name: 'Dropper One',
      }),
    );

    const sharedPhone = await phoneRepo.save(
      phoneRepo.create({ phone_number: '998901234567', citizen_id: citizenSuspectOwner.id }),
    );
    await cardPhoneRepo.save(
      cardPhoneRepo.create({
        card_id: cardTransit2.id,
        phone_id: sharedPhone.id,
        is_active: true,
      }),
    );
    await cardPhoneRepo.save(
      cardPhoneRepo.create({
        card_id: cardUnlinkedForPhoneMatch.id,
        phone_id: sharedPhone.id,
        is_active: true,
      }),
    );

    cryptoWallet = await identifierRepo.save(
      identifierRepo.create({
        type: 'crypto_wallet',
        raw_value: 'TXyz998877665544332211',
      }),
    );

    const now = new Date();
    const recentDate = new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000);
    const parentTime = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const rapidTransitTime = new Date(parentTime.getTime() + 10 * 60 * 1000); // +10 minutes

    // 3 recent primary transfers into cardDropper1 (triggers fan-in + district spike + cross-district)
    const dupFabula =
      'Telegram orqali soxta APK fayl yuborilib jabrlanuvchining plastik kartasidan pul yechib olingan holat.';

    const tr1 = await transferRepo.save(
      transferRepo.create({
        amount: 15_000_000,
        sender_card_id: victimCard1.id,
        receiver_card_id: cardDropper1.id,
        is_transit: false,
        transfer_at: parentTime,
      }),
    );
    const app1 = await appRepo.save(
      appRepo.create({
        application_number: '2026-1001',
        citizen_id: victim1.id,
        district_id: districtA.id,
        crime_id: crime168.id,
        crime_method_id: methodApk.id,
        transfer_id: tr1.id,
        description: dupFabula,
        date: recentDate,
      }),
    );
    await transferRepo.update(tr1.id, { application_id: app1.id });

    // Rapid transit transfer (+10 min): cardDropper1 -> cardTransit2 -> cryptoWallet
    await transferRepo.save(
      transferRepo.create({
        amount: 14_500_000,
        application_id: app1.id,
        sender_card_id: cardDropper1.id,
        receiver_card_id: cardTransit2.id,
        receiver_identifier_id: cryptoWallet.id,
        destination_type: TransferDestinationType.CRYPTO,
        destination_label: 'Binance USDT',
        is_transit: true,
        parent_transfer_id: tr1.id,
        transfer_at: rapidTransitTime,
      }),
    );

    // App 2 in District B (cross-district for cardDropper1 + duplicate fabula)
    const tr2 = await transferRepo.save(
      transferRepo.create({
        amount: 12_000_000,
        sender_card_id: victimCard1.id,
        receiver_card_id: cardDropper1.id,
        is_transit: false,
        transfer_at: recentDate,
      }),
    );
    const app2 = await appRepo.save(
      appRepo.create({
        application_number: '2026-1002',
        citizen_id: victim2.id,
        district_id: districtB.id,
        crime_id: crime168.id,
        crime_method_id: methodApk.id,
        transfer_id: tr2.id,
        description: dupFabula,
        date: recentDate,
      }),
    );
    await transferRepo.update(tr2.id, { application_id: app2.id });

    // App 3 in District A (3rd primary transfer -> triggers fan-in >=3 & district spike >=3)
    const tr3 = await transferRepo.save(
      transferRepo.create({
        amount: 8_000_000,
        sender_card_id: victimCard1.id,
        receiver_card_id: cardDropper1.id,
        is_transit: false,
        transfer_at: recentDate,
      }),
    );
    const app3 = await appRepo.save(
      appRepo.create({
        application_number: '2026-1003',
        citizen_id: victim3.id,
        district_id: districtA.id,
        crime_id: crime168.id,
        crime_method_id: methodApk.id,
        transfer_id: tr3.id,
        date: recentDate,
      }),
    );
    await transferRepo.update(tr3.id, { application_id: app3.id });

    // App 4 in District A: high damage (>= 10M) WITHOUT receiver card (triggers DQ signal + spike)
    const tr4 = await transferRepo.save(
      transferRepo.create({
        amount: 25_000_000,
        sender_card_id: victimCard1.id,
        receiver_card_id: null,
        is_transit: false,
        transfer_at: recentDate,
      }),
    );
    const app4 = await appRepo.save(
      appRepo.create({
        application_number: '2026-1004',
        citizen_id: victim1.id,
        district_id: districtA.id,
        crime_id: crime168.id,
        crime_method_id: methodApk.id,
        transfer_id: tr4.id,
        date: recentDate,
      }),
    );
    await transferRepo.update(tr4.id, { application_id: app4.id });

    // Entity application links (including cross-role collision on cardDropper1: DROPPER in app1/2/3 AND VICTIM in app4)
    await linkRepo.save([
      linkRepo.create({ application_id: app1.id, card_id: cardDropper1.id, role: 'DROPPER' }),
      linkRepo.create({ application_id: app1.id, card_id: cardTransit2.id, role: 'TRANSIT' }),
      linkRepo.create({ application_id: app2.id, card_id: cardDropper1.id, role: 'DROPPER' }),
      linkRepo.create({ application_id: app3.id, card_id: cardDropper1.id, role: 'DROPPER' }),
      linkRepo.create({ application_id: app4.id, card_id: cardDropper1.id, role: 'VICTIM' }),
    ]);

    // Silo 2: Criminal Case linked to cardDropper1
    const cc1 = await ccRepo.save(
      ccRepo.create({
        case_number: 'M001/2026-99',
        district_id: districtA.id,
        crime_id: crime168.id,
        crime_method_id: methodApk.id,
        damage_amount: '20000000',
        is_solved: true,
        initiated_at: recentDate,
      }),
    );
    await ccCardRepo.save(
      ccCardRepo.create({
        criminal_case_id: cc1.id,
        card_id: cardDropper1.id,
        role: 'SUSPECT',
      }),
    );

    // Silo 3: Detected Crime linked to citizenSuspectOwner
    const dc1 = await dcRepo.save(
      dcRepo.create({
        title: 'Uyushgan APK guruhi aniqlandi',
        district_id: districtA.id,
        crime_id: crime168.id,
        crime_method_id: methodApk.id,
        estimated_damage: 30_000_000,
        is_solved: true,
        detected_at: recentDate,
      }),
    );
    await dcSuspectRepo.save(
      dcSuspectRepo.create({
        detected_crime_id: dc1.id,
        citizen_id: citizenSuspectOwner.id,
        role_in_crime: 'TASHKILOTCHI',
      }),
    );

    analyticsService = new AgentAnalyticsService(
      dataSource,
      userRepo,
      {} as FinancialFlowService,
      {} as ApplicationsService,
      {} as ApplicationsChainService,
      {} as IntelligenceService,
    );
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      await dataSource.destroy();
    }
  });

  it('ranks cross-silo fraudsters and masks external districts for DISTRICT_OFFICER', async () => {
    const saRes = await analyticsService.getFraudstersLeaderboard(
      { sort_by: 'risk' },
      superAdminAuth,
    );
    const items = saRes.facts.items as Array<{
      entity_type: string;
      entity_id: string;
      application_count: number;
      criminal_case_count: number;
      districts: string[];
      total_damage_uzs: number;
    }>;

    const dropper = items.find((i) => i.entity_id === cardDropper1.id);
    expect(dropper).toBeDefined();
    expect(dropper?.application_count).toBe(3);
    expect(dropper?.criminal_case_count).toBe(1);
    expect(dropper?.districts).toEqual(expect.arrayContaining(['Qarshi sh.', 'Koson t.']));
    expect(dropper?.total_damage_uzs).toBe(55_000_000); // 15M + 12M + 8M + 20M CC

    // DISTRICT_OFFICER (Qarshi only) must see Koson t. masked as "Boshqa tuman"
    const offRes = await analyticsService.getFraudstersLeaderboard({}, officerAAuth);
    const offItems = offRes.facts.items as Array<{ entity_id: string; districts: string[] }>;
    const offDropper = offItems.find((i) => i.entity_id === cardDropper1.id);
    expect(offDropper).toBeDefined();
    expect(offDropper?.districts).toContain('Qarshi sh.');
    expect(offDropper?.districts).toContain('Boshqa tuman');
    expect(offDropper?.districts).not.toContain('Koson t.');
  });

  it('detects unified OCG clusters across transfers, card_phones, and crypto wallets', async () => {
    const res = await analyticsService.getFraudClusters({ min_size: 3 }, superAdminAuth);
    const clusters = res.facts.clusters as Array<{
      size: number;
      member_cards: Array<{ id: string }>;
      member_identifiers: Array<{ id: string }>;
      districts_spread: string[];
    }>;

    expect(clusters.length).toBeGreaterThanOrEqual(1);
    const mainCluster = clusters[0];
    expect(mainCluster.size).toBeGreaterThanOrEqual(4);
    expect(mainCluster.member_cards.map((c) => c.id)).toEqual(
      expect.arrayContaining([cardDropper1.id, cardTransit2.id]),
    );
    expect(mainCluster.member_identifiers.map((i) => i.id)).toContain(cryptoWallet.id);
    expect(mainCluster.districts_spread).toEqual(
      expect.arrayContaining(['Qarshi sh.', 'Koson t.']),
    );
  });

  it('finds multi-hop shortest path, cross-role collisions, and all 3 probable match signals', async () => {
    // 1. Shortest path: cardDropper1 -> cryptoWallet
    const pathRes = await analyticsService.getHiddenLinks(
      {
        mode: 'shortest_path',
        entity_type: 'card',
        entity_id: cardDropper1.id,
        target_type: 'identifier',
        target_id: cryptoWallet.id,
        max_hops: 3,
      },
      superAdminAuth,
    );
    expect(pathRes.facts.found).toBe(true);
    expect(pathRes.facts.hops).toBe(1);

    // 2. Cross-role collisions: cardDropper1 is DROPPER (apps 1-3) + VICTIM (app 4)
    const collRes = await analyticsService.getHiddenLinks(
      { mode: 'cross_role_collisions' },
      superAdminAuth,
    );
    const collItems = collRes.facts.items as Array<{
      entity_id: string;
      victim_apps: number;
      suspect_apps: number;
    }>;
    const hit = collItems.find((i) => i.entity_id === cardDropper1.id);
    expect(hit).toBeDefined();
    expect(hit?.victim_apps).toBe(1);
    expect(hit?.suspect_apps).toBe(3);

    // 3. Probable matches: phone->citizen, uz_search_norm name match, and masked card match
    const matchRes = await analyticsService.getHiddenLinks(
      { mode: 'probable_matches' },
      superAdminAuth,
    );
    const matchItems = matchRes.facts.items as Array<{ signal: string; source_route: string }>;
    expect(
      matchItems.some(
        (m) =>
          m.signal === 'CARD_PHONE_TO_CITIZEN' &&
          m.source_route === `/cards/${cardUnlinkedForPhoneMatch.id}`,
      ),
    ).toBe(true);
    expect(
      matchItems.some(
        (m) =>
          m.signal === 'SIMILAR_CITIZEN_NAME' &&
          m.source_route === `/cards/${cardUnlinkedForNameMatch.id}`,
      ),
    ).toBe(true);
    expect(
      matchItems.some(
        (m) => m.signal === 'MASKED_CARD_DIGITS' && m.source_route === `/cards/${cardMasked.id}`,
      ),
    ).toBe(true);
  });

  it('detects temporal spikes, rapid cashout velocity, fan-in smurfing, and DQ anomalies', async () => {
    const res = await analyticsService.getAnomalies({ days: 14 }, superAdminAuth);
    const spikes = res.facts.district_spikes as Array<{
      district_id: string;
      recent_count: number;
      spike_ratio: number;
    }>;
    const cashouts = res.facts.rapid_cashouts as Array<{
      delay_minutes: number;
      destination_type: string;
    }>;
    const fanIn = res.facts.fan_in_smurfing as Array<{ card_id: string; transfer_count: number }>;
    const dq = res.facts.data_quality as {
      high_damage_unlinked_cards: Array<{ amount_uzs: number }>;
      duplicate_fabulas: Array<{ app_count: number }>;
    };

    expect(spikes.some((s) => s.district_id === districtA.id && s.spike_ratio >= 3)).toBe(true);
    expect(
      cashouts.some(
        (c) =>
          c.delay_minutes === 10 &&
          c.destination_type === (TransferDestinationType.CRYPTO as string),
      ),
    ).toBe(true);
    expect(fanIn.some((f) => f.card_id === cardDropper1.id && f.transfer_count >= 3)).toBe(true);
    expect(dq.high_damage_unlinked_cards.some((u) => u.amount_uzs === 25_000_000)).toBe(true);
    expect(dq.duplicate_fabulas.some((d) => d.app_count === 2)).toBe(true);
  });

  it('computes 3-silo district comparison with strict DISTRICT_OFFICER scoping', async () => {
    const saRes = await analyticsService.getDistrictComparison('month', superAdminAuth);
    const saRows = saRes.facts.districts as Array<{
      district_id: string;
      applications_total: number;
      criminal_cases_total: number;
      criminal_cases_solve_rate_pct: number;
      detected_crimes_total: number;
    }>;
    const qarshi = saRows.find((r) => r.district_id === districtA.id);
    expect(qarshi?.applications_total).toBe(3);
    expect(qarshi?.criminal_cases_total).toBe(1);
    expect(qarshi?.criminal_cases_solve_rate_pct).toBe(100);
    expect(qarshi?.detected_crimes_total).toBe(1);

    const offRes = await analyticsService.getDistrictComparison('month', officerAAuth);
    const offRows = offRes.facts.districts as Array<{ district_id: string }>;
    expect(offRows.map((r) => r.district_id)).toEqual([districtA.id]);
  });
});

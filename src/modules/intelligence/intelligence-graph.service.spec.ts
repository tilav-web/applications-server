import type { Repository } from 'typeorm';

import { ApplicationRepeatType } from '../../common/enums/appeal-classification.enum';
import { Role } from '../../common/enums/role.enum';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import type { Application } from '../applications/application.entity';
import type { Citizen } from '../applications/citizens/citizen.entity';
import type { Card } from '../applications/transfers/cards/card.entity';
import type { Transfer } from '../applications/transfers/transfer.entity';
import type { FinancialFlowService } from '../financial-flow/financial-flow.service';
import type { User } from '../users/user.entity';
import type { DigitalIdentifierEntity } from './entities/digital-identifier.entity';
import type { EntityApplicationLink } from './entities/entity-application-link.entity';
import type { PhoneEntity } from './entities/phone.entity';
import type { IntelligenceDossierService } from './intelligence-dossier.service';
import { IntelligenceGraphService } from './intelligence-graph.service';
import type { IntelligenceSearchService } from './intelligence-search.service';

describe('IntelligenceGraphService', () => {
  let service: IntelligenceGraphService;
  let phoneRepo: { find: jest.Mock };
  let identifierRepo: { find: jest.Mock };
  let linkRepo: { find: jest.Mock };
  let citizenRepo: { find: jest.Mock };
  let cardRepo: { find: jest.Mock };
  let transferRepo: { find: jest.Mock };
  let appRepo: { findOne: jest.Mock; find: jest.Mock; createQueryBuilder: jest.Mock };
  let userRepo: { findOne: jest.Mock };
  let dossierService: {
    getCitizenDossier: jest.Mock;
    getCardDossier: jest.Mock;
    getPhoneDossier: jest.Mock;
    getIdentifierDossier: jest.Mock;
  };
  let searchService: {
    findDetectedCrimesForEntities: jest.Mock;
  };

  const adminUser: JwtAccessPayload = {
    sub: 'admin-sub',
    username: 'admin',
    role: Role.SUPER_ADMIN,
  };

  const districtOfficer: JwtAccessPayload = {
    sub: 'officer-sub',
    username: 'officer_a',
    role: Role.DISTRICT_OFFICER,
  };

  beforeEach(() => {
    phoneRepo = { find: jest.fn().mockResolvedValue([]) };
    identifierRepo = { find: jest.fn().mockResolvedValue([]) };
    linkRepo = { find: jest.fn().mockResolvedValue([]) };
    citizenRepo = { find: jest.fn().mockResolvedValue([]) };
    cardRepo = { find: jest.fn().mockResolvedValue([]) };
    transferRepo = { find: jest.fn().mockResolvedValue([]) };
    appRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      find: jest.fn().mockResolvedValue([]),
      createQueryBuilder: jest.fn(),
    };
    userRepo = {
      findOne: jest.fn().mockResolvedValue({
        auth_id: 'officer-sub',
        assigned_districts: [{ id: 'dist-a' }],
      }),
    };
    dossierService = {
      getCitizenDossier: jest
        .fn()
        .mockResolvedValue({ networkGraph: { nodes: [{ id: 'citizen:1' }], edges: [] } }),
      getCardDossier: jest
        .fn()
        .mockResolvedValue({ networkGraph: { nodes: [{ id: 'card:1' }], edges: [] } }),
      getPhoneDossier: jest
        .fn()
        .mockResolvedValue({ networkGraph: { nodes: [{ id: 'phone:1' }], edges: [] } }),
      getIdentifierDossier: jest
        .fn()
        .mockResolvedValue({ networkGraph: { nodes: [{ id: 'identifier:1' }], edges: [] } }),
    };
    searchService = {
      findDetectedCrimesForEntities: jest.fn().mockResolvedValue([]),
    };

    service = new IntelligenceGraphService(
      phoneRepo as unknown as Repository<PhoneEntity>,
      identifierRepo as unknown as Repository<DigitalIdentifierEntity>,
      linkRepo as unknown as Repository<EntityApplicationLink>,
      citizenRepo as unknown as Repository<Citizen>,
      cardRepo as unknown as Repository<Card>,
      transferRepo as unknown as Repository<Transfer>,
      appRepo as unknown as Repository<Application>,
      userRepo as unknown as Repository<User>,
      { identifyBank: jest.fn().mockReturnValue('Uzcard') } as unknown as FinancialFlowService,
      dossierService as unknown as IntelligenceDossierService,
      searchService as unknown as IntelligenceSearchService,
    );
  });

  it('delegates CITIZEN, CARD, PHONE, and IDENTIFIER graph expansion to dossierService and handles unknown node types safely', async () => {
    expect((await service.expandGraphNode('citizen', 'c-1', adminUser)).nodes[0].id).toBe(
      'citizen:1',
    );
    expect((await service.expandGraphNode('CARD', 'card-1', adminUser)).nodes[0].id).toBe('card:1');
    expect((await service.expandGraphNode('phone', 'p-1', adminUser)).nodes[0].id).toBe('phone:1');
    expect((await service.expandGraphNode('identifier', 'i-1', adminUser)).nodes[0].id).toBe(
      'identifier:1',
    );
    expect(await service.expandGraphNode('UNKNOWN_TYPE', 'x', adminUser)).toEqual({
      nodes: [],
      edges: [],
    });
  });

  it('blocks DISTRICT_OFFICER from expanding an APPLICATION node belonging to another district', async () => {
    appRepo.findOne.mockResolvedValueOnce({
      id: 'app-other',
      application_number: '999',
      district_id: 'dist-b',
      is_deleted: false,
    });

    const graph = await service.expandGraphNode('APPLICATION', 'app-other', districtOfficer);
    expect(graph).toEqual({ nodes: [], edges: [] });
    expect(linkRepo.find).not.toHaveBeenCalled();
  });

  it('expands an authorized APPLICATION node into citizen, card, phone, and identifier nodes/edges', async () => {
    appRepo.findOne.mockResolvedValueOnce({
      id: 'app-1',
      application_number: '2026/01',
      district_id: 'dist-a',
      district: { name: 'Qarshi sh.' },
      transfer: { amount: 1_500_000 },
    });
    linkRepo.find.mockResolvedValueOnce([
      {
        role: 'VICTIM',
        citizen: { id: 'cit-1', full_name: 'Karimov Sardor' },
      },
      {
        role: 'DROPPER',
        card: {
          id: 'crd-1',
          card_number: '8600123456789012',
          masked_number: '8600 12** **** 9012',
          bank: { name: 'Agrobank' },
        },
      },
      {
        role: 'SUSPECT',
        phone: { id: 'ph-1', phone_number: '998901112233', formatted_number: '+998 90 111 22 33' },
      },
      {
        role: 'SUSPECT',
        identifier: {
          id: 'id-1',
          type: 'telegram_username',
          type_label: 'Telegram',
          raw_value: '@scammer',
        },
      },
    ]);

    const graph = await service.expandGraphNode('APPLICATION', 'app-1', districtOfficer);
    expect(graph.nodes).toHaveLength(5);
    expect(graph.edges).toHaveLength(4);
    expect(graph.nodes.map((n) => n.nodeType).sort()).toEqual([
      'APPLICATION',
      'CARD',
      'CITIZEN',
      'IDENTIFIER',
      'PHONE',
    ]);
    expect(graph.edges.find((e) => e.to === 'card:crd-1')?.relationType).toBe('SUSPECT_CLUE');
    expect(graph.edges.find((e) => e.to === 'citizen:cit-1')?.relationType).toBe('VICTIM_LINK');
  });

  it('filters out VICTIM<->VICTIM noise and same-chain DUPLICATE apps in getEnhancedApplicationIntelligence while preserving fraud cross-matches', async () => {
    // 1st findOne: meta lookup; 2nd findOne: expandGraphNode('APPLICATION', 'app-cur')
    appRepo.findOne
      .mockResolvedValueOnce({
        id: 'app-cur',
        repeat_type: ApplicationRepeatType.PRIMARY,
        root_application_id: null,
      })
      .mockResolvedValueOnce({
        id: 'app-cur',
        application_number: 'CUR-2026',
        district_id: 'dist-a',
        district: { name: 'Qarshi sh.' },
        transfer: { amount: 1_000_000 },
      });

    const currentLinksFixture = [
      {
        application_id: 'app-cur',
        role: 'VICTIM',
        phone_id: 'ph-v',
        phone: { id: 'ph-v', phone_number: '998901000001', formatted_number: '+998 90 100 00 01' },
      },
      {
        application_id: 'app-cur',
        role: 'SUSPECT',
        phone_id: 'ph-f',
        phone: { id: 'ph-f', phone_number: '998909999999', formatted_number: '+998 90 999 99 99' },
      },
      {
        application_id: 'app-cur',
        role: 'DROPPER',
        card_id: 'card-f',
        card: { id: 'card-f', card_number: '8600999999999999', bank: { name: 'Ipak Yuli' } },
      },
    ];

    linkRepo.find
      // 1st find: current app links
      .mockResolvedValueOnce(currentLinksFixture)
      // 2nd find: other links across DB
      .mockResolvedValueOnce([
        // VICTIM <-> VICTIM noise on ph-v -> MUST BE EXCLUDED
        {
          application_id: 'app-noise',
          role: 'VICTIM',
          phone_id: 'ph-v',
          phone: { id: 'ph-v', phone_number: '998901000001' },
        },
        // Same-chain DUPLICATE on ph-f -> MUST BE EXCLUDED
        {
          application_id: 'app-dup',
          role: 'SUSPECT',
          phone_id: 'ph-f',
          phone: { id: 'ph-f', phone_number: '998909999999' },
        },
        // Real cross-application fraud match on ph-f + card-f -> MUST BE INCLUDED
        {
          application_id: 'app-fraud-match',
          role: 'SUSPECT',
          phone_id: 'ph-f',
          phone: { id: 'ph-f', phone_number: '998909999999' },
        },
        {
          application_id: 'app-fraud-match',
          role: 'DROPPER',
          card_id: 'card-f',
          card: { id: 'card-f', card_number: '8600999999999999', bank: { name: 'Ipak Yuli' } },
        },
      ])
      // 3rd find: links inside expandGraphNode('APPLICATION', 'app-cur')
      .mockResolvedValueOnce(currentLinksFixture);

    appRepo.find.mockResolvedValueOnce([
      {
        id: 'app-dup',
        application_number: 'DUP-1',
        repeat_type: ApplicationRepeatType.DUPLICATE,
        root_application_id: 'app-cur',
        district_id: 'dist-a',
        is_deleted: false,
      },
      {
        id: 'app-fraud-match',
        application_number: 'MATCH-2026',
        repeat_type: ApplicationRepeatType.PRIMARY,
        root_application_id: null,
        district_id: 'dist-b',
        district: { name: "G'uzor t." },
        transfer: { amount: 2_500_000, currency: 'UZS' },
        created_at: new Date('2026-12-01T10:00:00Z'),
        is_deleted: false,
      },
    ]);

    const res = await service.getEnhancedApplicationIntelligence('app-cur', districtOfficer);
    const linkedIds = res.clue_relations.flatMap((cr) =>
      cr.linked_applications.map((app) => app.id),
    );
    expect(linkedIds).toEqual(['app-fraud-match']);
    expect(linkedIds).not.toContain('app-noise');
    expect(linkedIds).not.toContain('app-dup');

    // Cross-district match node in network_graph must be masked for DISTRICT_OFFICER
    const matchedNode = res.network_graph.nodes.find((n) => n.id === 'application:app-fraud-match');
    expect(matchedNode?.label).toBe('Boshqa tuman');
    expect(res.network_graph.nodes.some((n) => n.id === 'application:app-dup')).toBe(false);
  });
});

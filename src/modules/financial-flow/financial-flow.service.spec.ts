import type { Repository } from 'typeorm';

import { Role } from '../../common/enums/role.enum';
import { TransferDestinationType } from '../../common/enums/transfer-destination-type.enum';
import type { Application } from '../applications/application.entity';
import type { Bank } from '../applications/transfers/banks/bank.entity';
import type { Card } from '../applications/transfers/cards/card.entity';
import type { Transfer } from '../applications/transfers/transfer.entity';
import type { User } from '../users/user.entity';
import { FinancialFlowService } from './financial-flow.service';

describe('FinancialFlowService', () => {
  let service: FinancialFlowService;

  beforeEach(() => {
    service = new FinancialFlowService(
      {} as Repository<Card>,
      {} as Repository<Transfer>,
      {} as Repository<Application>,
      {} as Repository<Bank>,
      {} as Repository<User>,
    );
  });

  it('identifies specific 6-digit Uzcard/Humo BINs before generic 4-digit prefixes', () => {
    expect(service.identifyBank('8600 1234 5678 9012')).toBe('Milliy Bank (NBU)');
    expect(service.identifyBank('8600 4800 1111 2222')).toBe('Anorbank');
    expect(service.identifyBank('9860 6001 2222 3333')).toBe('Uzum Bank');
    expect(service.identifyBank('9860 0301 4444 5555')).toBe('Ipak Yo‘li Banki');
    expect(service.identifyBank('8600 9900 1111 2222')).toBe('Uzcard');
    expect(service.identifyBank('9860 9900 1111 2222')).toBe('Humo');
  });

  it('connects Card -> Crypto -> Card and Crypto -> Crypto chains via unified identifier keys', async () => {
    const cardA = { id: 'card-a', card_number: '8600120000001111', bank: null, citizen: null };
    const cardB = { id: 'card-b', card_number: '9860030000002222', bank: null, citizen: null };
    const cryptoIdentA = {
      id: 'ident-crypto-1',
      type: 'crypto_wallet',
      type_label: 'Binance (TRC-20)',
      raw_value: 'TX9aK111111111',
    };
    const cryptoIdentB = {
      id: 'ident-crypto-2',
      type: 'crypto_wallet',
      type_label: 'Bybit (TRC-20)',
      raw_value: 'TY8bM222222222',
    };

    const transfers = [
      {
        id: 'tr-1',
        amount: 12000000,
        currency: 'UZS',
        transfer_date: '2026-11-27',
        sender_card_id: 'card-a',
        sender_card: cardA,
        receiver_card_id: null,
        receiver_card: null,
        destination_type: TransferDestinationType.CRYPTO,
        receiver_identifier_id: cryptoIdentA.id,
        receiver_identifier: cryptoIdentA,
        destination_label: 'Binance (TRC-20): TX9aK111111111',
        destination_details: {
          platform: 'Binance',
          network: 'TRC-20',
          value: 'TX9aK111111111',
        },
      },
      {
        id: 'tr-2',
        amount: 950,
        currency: 'USDT',
        transfer_date: '2026-11-27',
        sender_card_id: null,
        sender_card: null,
        receiver_card_id: null,
        receiver_card: null,
        destination_type: TransferDestinationType.CRYPTO,
        receiver_identifier_id: cryptoIdentB.id,
        receiver_identifier: cryptoIdentB,
        destination_label: 'Bybit (TRC-20): TY8bM222222222',
        destination_details: {
          source_type: TransferDestinationType.CRYPTO,
          source_platform: 'Binance',
          source_network: 'TRC-20',
          source_value: 'TX9aK111111111',
          source_label: 'Binance (TRC-20): TX9aK111111111',
          source_identifier_id: cryptoIdentA.id,
          platform: 'Bybit',
          network: 'TRC-20',
          value: 'TY8bM222222222',
        },
      },
      {
        id: 'tr-3',
        amount: 11500000,
        currency: 'UZS',
        transfer_date: '2026-11-27',
        sender_card_id: null,
        sender_card: null,
        receiver_card_id: 'card-b',
        receiver_card: cardB,
        destination_type: TransferDestinationType.CARD,
        receiver_identifier_id: null,
        receiver_identifier: null,
        destination_details: {
          source_type: TransferDestinationType.CRYPTO,
          source_platform: 'Bybit',
          source_network: 'TRC-20',
          source_value: 'TY8bM222222222',
          source_label: 'Bybit (TRC-20): TY8bM222222222',
          source_identifier_id: cryptoIdentB.id,
        },
      },
    ];

    const flowService = new FinancialFlowService(
      {
        find: jest.fn().mockResolvedValue([cardA, cardB]),
        createQueryBuilder: jest.fn(() => ({
          leftJoin: jest.fn().mockReturnThis(),
          select: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          orWhere: jest.fn().mockReturnThis(),
          take: jest.fn().mockReturnThis(),
          getMany: jest.fn().mockResolvedValue([cardA]),
        })),
      } as unknown as Repository<Card>,
      { find: jest.fn().mockResolvedValue(transfers) } as unknown as Repository<Transfer>,
      { find: jest.fn().mockResolvedValue([]) } as unknown as Repository<Application>,
      {} as Repository<Bank>,
      {} as Repository<User>,
    );

    const graph = await flowService.getNetworkGraph({});

    expect(graph.nodes).toHaveLength(4);
    expect(graph.edges).toHaveLength(3);

    const e1 = graph.edges.find((e) => e.id === 'tr-1');
    const e2 = graph.edges.find((e) => e.id === 'tr-2');
    const e3 = graph.edges.find((e) => e.id === 'tr-3');

    expect(e1).toMatchObject({ from: 'card-a', to: 'ident__ident-crypto-1', currency: 'UZS' });
    expect(e2).toMatchObject({
      from: 'ident__ident-crypto-1',
      to: 'ident__ident-crypto-2',
      currency: 'USDT',
      displayAmount: 950,
    });
    expect(e3).toMatchObject({ from: 'ident__ident-crypto-2', to: 'card-b', currency: 'UZS' });

    // Regression: filtering by a single card (searchCard) MUST keep its full multi-hop downstream flow chain!
    const searchedSubgraph = await flowService.getNetworkGraph({ searchCard: '8600120000001111' });
    expect(searchedSubgraph.edges.map((e) => e.id)).toEqual(
      expect.arrayContaining(['tr-1', 'tr-2', 'tr-3']),
    );
    expect(searchedSubgraph.nodes.map((n) => n.id)).toEqual(
      expect.arrayContaining([
        'card-a',
        'ident__ident-crypto-1',
        'ident__ident-crypto-2',
        'card-b',
      ]),
    );

    // Regression: filtering by CRYPTO channel MUST keep incoming/outgoing edges and adjacent card nodes!
    const cryptoSubgraph = await flowService.getNetworkGraph({ riskLevel: 'CRYPTO' });
    expect(cryptoSubgraph.edges).toHaveLength(3);
    expect(cryptoSubgraph.nodes).toHaveLength(4);
  });

  it('includes primary transfers linked via applications.transfer_id for DISTRICT_OFFICER even when transfer.application_id is null', async () => {
    const victimCard = { id: 'card-v', card_number: '8600111122223333', bank: null, citizen: null };
    const dropperCard = {
      id: 'card-d',
      card_number: '9860444455556666',
      bank: null,
      citizen: null,
    };
    const primaryTransfer = {
      id: 'tr-primary-1',
      amount: 3000000,
      currency: 'UZS',
      transfer_date: '2026-11-28',
      application_id: null,
      sender_card_id: 'card-v',
      sender_card: victimCard,
      receiver_card_id: 'card-d',
      receiver_card: dropperCard,
      destination_type: TransferDestinationType.CARD,
    };

    const transferFindMock = jest.fn().mockResolvedValue([primaryTransfer]);
    const flowService = new FinancialFlowService(
      {
        find: jest.fn().mockResolvedValue([victimCard, dropperCard]),
      } as unknown as Repository<Card>,
      { find: transferFindMock } as unknown as Repository<Transfer>,
      {
        find: jest.fn().mockResolvedValue([
          {
            id: 'app-qarshi-1',
            district_id: 'dist-qarshi',
            transfer_id: 'tr-primary-1',
            card_id: 'card-v',
            transfer: primaryTransfer,
          },
        ]),
      } as unknown as Repository<Application>,
      {} as Repository<Bank>,
      {
        findOne: jest.fn().mockResolvedValue({ assigned_districts: [{ id: 'dist-qarshi' }] }),
      } as unknown as Repository<User>,
    );

    const graph = await flowService.getNetworkGraph(
      {},
      { sub: 'auth-off', username: 'off', role: Role.DISTRICT_OFFICER },
    );

    expect(transferFindMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.arrayContaining([
          expect.objectContaining({ id: expect.anything() as unknown }),
        ]) as unknown,
      }),
    );
    expect(graph.edges).toHaveLength(1);
    expect(graph.nodes).toHaveLength(2);
  });

  it('preserves full upstream+downstream Victim -> Dropper -> Transit -> Cashout chain on searchCard without leaking unrelated droppers', async () => {
    const victim1 = { id: 'card-v1', card_number: '8600010000000001', bank: null, citizen: null };
    const dropper1 = { id: 'card-d1', card_number: '9860167674539327', bank: null, citizen: null };
    const transit1 = { id: 'card-t1', card_number: '8600020000000001', bank: null, citizen: null };
    const cashout1 = { id: 'card-c1', card_number: '8600030000000001', bank: null, citizen: null };
    const unrelatedDropper = {
      id: 'card-d2',
      card_number: '9860999988887777',
      bank: null,
      citizen: null,
    };

    const allTransfers = [
      {
        id: 'tr-v1-d1',
        amount: 5_000_000,
        currency: 'UZS',
        transfer_date: '2026-12-01',
        sender_card_id: victim1.id,
        sender_card: victim1,
        receiver_card_id: dropper1.id,
        receiver_card: dropper1,
        destination_type: TransferDestinationType.CARD,
      },
      {
        id: 'tr-d1-t1',
        amount: 4_500_000,
        currency: 'UZS',
        transfer_date: '2026-12-01',
        sender_card_id: dropper1.id,
        sender_card: dropper1,
        receiver_card_id: transit1.id,
        receiver_card: transit1,
        destination_type: TransferDestinationType.CARD,
      },
      {
        id: 'tr-t1-c1',
        amount: 4_000_000,
        currency: 'UZS',
        transfer_date: '2026-12-01',
        sender_card_id: transit1.id,
        sender_card: transit1,
        receiver_card_id: cashout1.id,
        receiver_card: cashout1,
        destination_type: TransferDestinationType.CARD,
      },
      {
        id: 'tr-d2-t1',
        amount: 3_000_000,
        currency: 'UZS',
        transfer_date: '2026-12-01',
        sender_card_id: unrelatedDropper.id,
        sender_card: unrelatedDropper,
        receiver_card_id: transit1.id,
        receiver_card: transit1,
        destination_type: TransferDestinationType.CARD,
      },
    ];

    const flowService = new FinancialFlowService(
      {
        find: jest
          .fn()
          .mockResolvedValue([victim1, dropper1, transit1, cashout1, unrelatedDropper]),
        createQueryBuilder: jest.fn(() => ({
          leftJoin: jest.fn().mockReturnThis(),
          select: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          orWhere: jest.fn().mockReturnThis(),
          take: jest.fn().mockReturnThis(),
          getMany: jest.fn().mockResolvedValue([dropper1]),
        })),
      } as unknown as Repository<Card>,
      { find: jest.fn().mockResolvedValue(allTransfers) } as unknown as Repository<Transfer>,
      { find: jest.fn().mockResolvedValue([]) } as unknown as Repository<Application>,
      {} as Repository<Bank>,
      {} as Repository<User>,
    );

    const graph = await flowService.getNetworkGraph({ searchCard: '9860 1676 7453 9327' });

    expect(graph.nodes.map((n) => n.id)).toEqual(
      expect.arrayContaining(['card-v1', 'card-d1', 'card-t1', 'card-c1']),
    );
    expect(graph.nodes.map((n) => n.id)).not.toContain('card-d2');
    expect(graph.edges.map((e) => e.id)).toEqual(
      expect.arrayContaining(['tr-v1-d1', 'tr-d1-t1', 'tr-t1-c1']),
    );
    expect(graph.edges.map((e) => e.id)).not.toContain('tr-d2-t1');

    // Transit card keeps TRANSIT role (not wrongly downgraded to MULE_DROPPER!)
    const transitNode = graph.nodes.find((n) => n.id === 'card-t1');
    expect(transitNode?.role).toBe('TRANSIT');
  });

  it('populates linkedApplications on every card participating in multi-transfer applications without duplicates', async () => {
    const victimCard = { id: 'card-v', card_number: '8600120011112222', bank: null, citizen: null };
    const transitCard = {
      id: 'card-t',
      card_number: '9860030033334444',
      bank: null,
      citizen: null,
    };
    const dropperCard = {
      id: 'card-d',
      card_number: '8600480055556666',
      bank: null,
      citizen: null,
    };
    const appMulti = {
      id: 'app-multi-1',
      application_number: '2026-00999',
      status: 'JARAYONDA',
      is_deleted: false,
      date: '2026-12-03T10:00:00.000Z',
      citizen: { full_name: 'Karimov Jasur', phone_number: '+998901234567' },
      application_status: { name: 'Tergovda', color: '#f59e0b' },
      description: 'Ikki bosqichli firibgarlik',
    };

    const primaryTr = {
      id: 'tr-1',
      amount: 7_000_000,
      currency: 'UZS',
      transfer_date: '2026-12-03',
      application_id: appMulti.id,
      application: appMulti,
      sender_card_id: victimCard.id,
      sender_card: victimCard,
      receiver_card_id: transitCard.id,
      receiver_card: transitCard,
      destination_type: TransferDestinationType.CARD,
    };
    const secondaryTr = {
      id: 'tr-2',
      amount: 6_500_000,
      currency: 'UZS',
      transfer_date: '2026-12-03',
      application_id: appMulti.id,
      application: appMulti,
      sender_card_id: transitCard.id,
      sender_card: transitCard,
      receiver_card_id: dropperCard.id,
      receiver_card: dropperCard,
      destination_type: TransferDestinationType.CARD,
    };

    const flowService = new FinancialFlowService(
      {
        find: jest.fn().mockResolvedValue([victimCard, transitCard, dropperCard]),
      } as unknown as Repository<Card>,
      {
        find: jest.fn().mockResolvedValue([primaryTr, secondaryTr]),
      } as unknown as Repository<Transfer>,
      {
        find: jest.fn().mockResolvedValue([
          {
            ...appMulti,
            transfer_id: primaryTr.id,
            transfer: primaryTr,
            card_id: victimCard.id,
            card: victimCard,
          },
        ]),
      } as unknown as Repository<Application>,
      {} as Repository<Bank>,
      {} as Repository<User>,
    );

    const graph = await flowService.getNetworkGraph({});

    const vNode = graph.nodes.find((n) => n.id === victimCard.id);
    const tNode = graph.nodes.find((n) => n.id === transitCard.id);
    const dNode = graph.nodes.find((n) => n.id === dropperCard.id);

    expect(vNode?.linkedApplications).toHaveLength(1);
    expect(vNode?.linkedApplications?.[0]).toMatchObject({
      id: 'app-multi-1',
      application_number: '2026-00999',
      role_in_that_app: 'SENDER',
    });

    // Transit card was receiver in primaryTr and sender in secondaryTr — still 1 deduplicated application!
    expect(tNode?.linkedApplications).toHaveLength(1);
    expect(tNode?.reportsCount).toBe(1);

    // Dropper card ONLY appeared in secondaryTr (not app.transfer) — MUST still have app-multi-1!
    expect(dNode?.linkedApplications).toHaveLength(1);
    expect(dNode?.linkedApplications?.[0]).toMatchObject({
      id: 'app-multi-1',
      application_number: '2026-00999',
      role_in_that_app: 'RECEIVER',
      transfer_amount: 6_500_000,
    });
  });

  describe('getCardDetails', () => {
    it('returns empty shape for blank or non-existent card numbers', async () => {
      const cardRepo = { findOne: jest.fn().mockResolvedValue(null) };
      const flowService = new FinancialFlowService(
        cardRepo as unknown as Repository<Card>,
        {} as Repository<Transfer>,
        {} as Repository<Application>,
        {} as Repository<Bank>,
        {} as Repository<User>,
      );

      expect(await flowService.getCardDetails('   ')).toEqual({
        card: null,
        node: undefined,
        linkedApplications: [],
      });
      expect(await flowService.getCardDetails('8600 0000 0000 0000')).toEqual({
        card: null,
        node: undefined,
        linkedApplications: [],
      });
    });

    it('enforces district isolation in getCardDetails for DISTRICT_OFFICER and returns enriched details when authorized', async () => {
      const cardEntity = {
        id: 'card-det-1',
        card_number: '8600123456789012',
        bank: { name: 'Milliy Bank (NBU)' },
        citizen: { id: 'cit-1', full_name: 'Karimov Ali', district_id: 'dist-b' },
      };

      const directAppsQb = {
        leftJoinAndSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        getMany: jest.fn(),
      };

      const flowService = new FinancialFlowService(
        { findOne: jest.fn().mockResolvedValue(cardEntity) } as unknown as Repository<Card>,
        {
          find: jest.fn().mockResolvedValue([
            {
              id: 'tr-det-1',
              amount: 2_000_000,
              currency: 'UZS',
              receiver_card_id: 'card-det-1',
              sender_card_id: 'card-sender',
              created_at: new Date('2026-12-01'),
            },
          ]),
        } as unknown as Repository<Transfer>,
        {
          createQueryBuilder: jest.fn(() => directAppsQb),
        } as unknown as Repository<Application>,
        {} as Repository<Bank>,
        {
          findOne: jest.fn().mockResolvedValue({
            auth_id: 'off-a',
            assigned_districts: [{ id: 'dist-a' }],
          }),
        } as unknown as Repository<User>,
      );

      // 1) Officer in dist-a has 0 linked apps in dist-a AND card owner is in dist-b -> hidden (IDOR protection)
      directAppsQb.getMany.mockResolvedValueOnce([]);
      const blocked = await flowService.getCardDetails('8600 1234 5678 9012', {
        sub: 'off-a',
        username: 'off_a',
        role: Role.DISTRICT_OFFICER,
      });
      expect(blocked.card).toBeNull();
      expect(blocked.linkedApplications).toEqual([]);

      // 2) Authorized SUPER_ADMIN gets full card, node metrics, and linked applications
      directAppsQb.getMany.mockResolvedValueOnce([
        {
          id: 'app-det-1',
          application_number: '2026-555',
          district_id: 'dist-b',
          created_at: new Date('2026-12-01'),
          citizen: { full_name: 'Karimov Ali' },
          transfer: { amount: 2_000_000, currency: 'UZS', receiver_card_id: 'card-det-1' },
        },
      ]);
      const allowed = await flowService.getCardDetails('8600 1234 5678 9012', {
        sub: 'sa-1',
        username: 'admin',
        role: Role.SUPER_ADMIN,
      });
      expect(allowed.card?.id).toBe('card-det-1');
      expect(allowed.linkedApplications).toHaveLength(1);
      expect(allowed.linkedApplications[0].id).toBe('app-det-1');
    });
  });
});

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

    // Regression: filtering by a single card (searchCard) MUST keep its connected flow edge + neighbor node!
    const searchedSubgraph = await flowService.getNetworkGraph({ searchCard: '8600120000001111' });
    expect(searchedSubgraph.edges.map((e) => e.id)).toEqual(['tr-1']);
    expect(searchedSubgraph.nodes.map((n) => n.id)).toEqual(
      expect.arrayContaining(['card-a', 'ident__ident-crypto-1']),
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
});

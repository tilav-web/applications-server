import type { Repository } from 'typeorm';

import type { Application } from '../applications/application.entity';
import type { Citizen } from '../applications/citizens/citizen.entity';
import type { SuspectFieldConfig } from '../applications/suspect-fields/suspect-field-config.entity';
import type { Bank } from '../applications/transfers/banks/bank.entity';
import type { Card } from '../applications/transfers/cards/card.entity';
import type { Transfer } from '../applications/transfers/transfer.entity';
import type { DetectedCrime } from '../detected-crimes/entities/detected-crime.entity';
import type { DigitalIdentifierEntity } from './entities/digital-identifier.entity';
import { EntityApplicationLink } from './entities/entity-application-link.entity';
import type { PhoneEntity } from './entities/phone.entity';
import { IntelligenceSyncService } from './intelligence-sync.service';

function createSyncTestHarness() {
  const deleteMock = jest.fn().mockResolvedValue(undefined);
  const executeMock = jest.fn().mockResolvedValue(undefined);
  const orIgnoreMock = jest.fn().mockReturnValue({ execute: executeMock });
  const valuesMock = jest.fn().mockReturnValue({ orIgnore: orIgnoreMock });
  const intoMock = jest.fn().mockReturnValue({ values: valuesMock });
  const insertMock = jest.fn().mockReturnValue({ into: intoMock });
  const txManager = {
    delete: deleteMock,
    createQueryBuilder: jest.fn().mockReturnValue({ insert: insertMock }),
  };

  const linkRepo = {
    delete: jest.fn(),
    manager: {
      transaction: jest.fn(async (cb: (m: typeof txManager) => Promise<void>) => cb(txManager)),
    },
  } as unknown as Repository<EntityApplicationLink>;

  const phonesStore: PhoneEntity[] = [];
  const phoneRepo = {
    findOne: jest.fn(({ where }: { where: { phone_number: string } }) =>
      Promise.resolve(phonesStore.find((p) => p.phone_number === where.phone_number) || null),
    ),
    create: jest.fn((data: Partial<PhoneEntity>) => ({
      id: `phone-${phonesStore.length + 1}`,
      ...data,
    })),
    save: jest.fn((entity: PhoneEntity) => {
      phonesStore.push(entity);
      return Promise.resolve(entity);
    }),
  } as unknown as Repository<PhoneEntity>;

  const identStore: DigitalIdentifierEntity[] = [];
  const identifierRepo = {
    findOne: jest.fn(({ where }: { where: { type: string; normalized_value: string } }) =>
      Promise.resolve(
        identStore.find(
          (i) => i.type === where.type && i.normalized_value === where.normalized_value,
        ) || null,
      ),
    ),
    create: jest.fn((data: Partial<DigitalIdentifierEntity>) => ({
      id: `ident-${identStore.length + 1}`,
      ...data,
    })),
    save: jest.fn((entity: DigitalIdentifierEntity) => {
      identStore.push(entity);
      return Promise.resolve(entity);
    }),
  } as unknown as Repository<DigitalIdentifierEntity>;

  return {
    deleteMock,
    executeMock,
    orIgnoreMock,
    valuesMock,
    linkRepo,
    phoneRepo,
    identifierRepo,
    phonesStore,
    identStore,
  };
}

describe('IntelligenceSyncService', () => {
  it('syncs application links atomically with ON CONFLICT DO NOTHING preserving manual links', async () => {
    const h = createSyncTestHarness();

    const appRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: 'app-1',
        is_deleted: false,
        citizen_id: 'cit-1',
        citizen: { id: 'cit-1', phone_number: null },
        card: { id: 'card-1', citizen_id: 'cit-1' },
        transfer: {
          id: 'tr-1',
          sender_card: { id: 'card-1', citizen_id: 'cit-1' },
          receiver_card: { id: 'card-2', citizen_id: null },
          receiver_identifier: { id: 'ident-1', citizen_id: null },
          destination_label: 'USDT wallet',
        },
        custom_fields: [],
        suspect_tree: [],
      }),
    } as unknown as Repository<Application>;

    const transferRepo = {
      find: jest.fn().mockResolvedValue([]),
    } as unknown as Repository<Transfer>;

    const service = new IntelligenceSyncService(
      h.phoneRepo,
      h.identifierRepo,
      h.linkRepo,
      {} as Repository<Citizen>,
      {} as Repository<Card>,
      {} as Repository<Bank>,
      appRepo,
      transferRepo,
    );

    await service.syncApplicationById('app-1');

    expect(h.deleteMock).toHaveBeenCalledWith(EntityApplicationLink, {
      application_id: 'app-1',
      source: 'AUTO_SYNC',
    });
    expect(h.orIgnoreMock).toHaveBeenCalled();
    expect(h.executeMock).toHaveBeenCalled();
    const firstCallArgs = h.valuesMock.mock.calls[0] as [Array<Record<string, unknown>>];
    const insertedValues = firstCallArgs[0];
    expect(insertedValues.some((v) => v.identifier_id === 'ident-1' && v.role === 'DROPPER')).toBe(
      true,
    );
  });

  it('assigns TRANSIT role (never VICTIM) to sender_card on transit transfers so dropper cards do not get false CROSS_ROLE collisions', async () => {
    const h = createSyncTestHarness();

    const appRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: 'app-chain',
        is_deleted: false,
        citizen_id: 'cit-victim',
        citizen: { id: 'cit-victim', phone_number: null },
        card: { id: 'card-victim', citizen_id: 'cit-victim' },
        transfer: {
          id: 'tr-primary',
          is_transit: false,
          sender_card: { id: 'card-victim', citizen_id: 'cit-victim' },
          receiver_card: { id: 'card-dropper-1', citizen_id: 'cit-dropper-1' },
        },
        custom_fields: [],
        suspect_tree: [],
      }),
    } as unknown as Repository<Application>;

    const transferRepo = {
      find: jest.fn().mockResolvedValue([
        {
          id: 'tr-hop-2',
          application_id: 'app-chain',
          is_transit: true,
          sender_card: { id: 'card-dropper-1', citizen_id: 'cit-dropper-1' },
          receiver_card: { id: 'card-transit-2', citizen_id: null },
          receiver_identifier: { id: 'ident-binance', citizen_id: null },
        },
      ]),
    } as unknown as Repository<Transfer>;

    const service = new IntelligenceSyncService(
      h.phoneRepo,
      h.identifierRepo,
      h.linkRepo,
      {} as Repository<Citizen>,
      {} as Repository<Card>,
      {} as Repository<Bank>,
      appRepo,
      transferRepo,
    );

    await service.syncApplicationById('app-chain');

    const inserted = (h.valuesMock.mock.calls[0] as [Array<Record<string, unknown>>])[0];
    const dropper1Roles = inserted.filter((v) => v.card_id === 'card-dropper-1').map((v) => v.role);

    expect(dropper1Roles).toContain('DROPPER');
    expect(dropper1Roles).toContain('TRANSIT');
    expect(dropper1Roles).not.toContain('VICTIM');

    expect(inserted.some((v) => v.card_id === 'card-victim' && v.role === 'VICTIM')).toBe(true);
    expect(inserted.some((v) => v.card_id === 'card-transit-2' && v.role === 'TRANSIT')).toBe(true);
    expect(inserted.some((v) => v.identifier_id === 'ident-binance' && v.role === 'TRANSIT')).toBe(
      true,
    );
  });

  it('assigns TRANSIT role to custom_fields transfers marked is_transit=true', async () => {
    const h = createSyncTestHarness();

    const appRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: 'app-cf-transit',
        is_deleted: false,
        citizen_id: 'cit-victim',
        citizen: { id: 'cit-victim', phone_number: null },
        card: { id: 'card-victim', citizen_id: 'cit-victim' },
        transfer: null,
        custom_fields: [
          {
            id: 'cf-tr-1',
            type: 'TRANSFER',
            entity_role: 'TRANSIT',
            label: 'Tranzit o‘tkazma #1.1',
            transfer: {
              id: 'tr-cf-transit',
              is_transit: true,
              sender_card: { id: 'card-dropper-1', citizen_id: null },
              receiver_card: { id: 'card-transit-2', citizen_id: null },
              receiver_identifier: null,
            },
          },
        ],
        suspect_tree: [],
      }),
    } as unknown as Repository<Application>;

    const transferRepo = {
      find: jest.fn().mockResolvedValue([]),
    } as unknown as Repository<Transfer>;

    const service = new IntelligenceSyncService(
      h.phoneRepo,
      h.identifierRepo,
      h.linkRepo,
      {} as Repository<Citizen>,
      {} as Repository<Card>,
      {} as Repository<Bank>,
      appRepo,
      transferRepo,
    );

    await service.syncApplicationById('app-cf-transit');

    const inserted = (h.valuesMock.mock.calls[0] as [Array<Record<string, unknown>>])[0];
    const senderRoles = inserted.filter((v) => v.card_id === 'card-dropper-1').map((v) => v.role);
    const receiverRoles = inserted.filter((v) => v.card_id === 'card-transit-2').map((v) => v.role);

    expect(senderRoles).toEqual(['TRANSIT']);
    expect(receiverRoles).toEqual(['TRANSIT']);
  });

  it('skips non-linkable suspect fields (telegram_bio, other_info, and DB is_linkable=false) during sync', async () => {
    const h = createSyncTestHarness();

    const appRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: 'app-2',
        is_deleted: false,
        citizen_id: 'cit-1',
        citizen: { id: 'cit-1', phone_number: null },
        card: null,
        transfer: null,
        custom_fields: [],
        suspect_tree: [
          { field_key: 'telegram_bio', field_label: 'Telegram Bio', value: 'Online savdo 24/7' },
          { field_key: 'other_info', field_label: 'Boshqa izoh', value: 'Telefon qilib aldadi' },
          { field_key: 'custom_note', field_label: 'Maxsus izoh', value: 'Oddiy matn izoh' },
          {
            field_key: 'telegram_username',
            field_label: 'Telegram Username',
            value: 'https://t.me/Scam_Bot',
          },
        ],
      }),
    } as unknown as Repository<Application>;

    const transferRepo = {
      find: jest.fn().mockResolvedValue([]),
    } as unknown as Repository<Transfer>;

    const suspectFieldRepo = {
      find: jest.fn().mockResolvedValue([
        { key: 'telegram_bio', is_linkable: false },
        { key: 'other_info', is_linkable: false },
        { key: 'custom_note', is_linkable: false },
      ]),
    } as unknown as Repository<SuspectFieldConfig>;

    const service = new IntelligenceSyncService(
      h.phoneRepo,
      h.identifierRepo,
      h.linkRepo,
      {} as Repository<Citizen>,
      {} as Repository<Card>,
      {} as Repository<Bank>,
      appRepo,
      transferRepo,
      suspectFieldRepo,
    );

    await service.syncApplicationById('app-2');

    // Only telegram_username should be created as a digital identifier
    expect(h.identStore).toHaveLength(1);
    expect(h.identStore[0].type).toBe('telegram_username');
    expect(h.identStore[0].normalized_value).toBe('scam_bot');

    const insertedValues = (h.valuesMock.mock.calls[0] as [Array<Record<string, unknown>>])[0];
    const identifierLinks = insertedValues.filter((v) => v.identifier_id);
    expect(identifierLinks).toHaveLength(1);
    expect(identifierLinks[0].role).toBe('SUSPECT');
  });

  it('normalizes whatsapp_number to 998 phone record with SUSPECT role and respects explicit entity_role / Cyrillic labels', async () => {
    const h = createSyncTestHarness();

    const appRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: 'app-3',
        is_deleted: false,
        citizen_id: 'cit-victim',
        citizen: { id: 'cit-victim', phone_number: null },
        card: null,
        transfer: null,
        custom_fields: [
          {
            type: 'CITIZEN',
            label: 'Qo‘shimcha shaxs',
            entity_role: 'DROPPER',
            citizen_id: 'cit-dropper',
            citizen: { id: 'cit-dropper', phone_number: '+998 90 111-22-33' },
          },
          {
            type: 'CITIZEN',
            label: 'Гумонланувчи (Шерик)',
            entity_role: null,
            citizen_id: 'cit-cyrillic-suspect',
            citizen: { id: 'cit-cyrillic-suspect', phone_number: null },
          },
        ],
        suspect_tree: [
          {
            field_key: 'whatsapp_number',
            field_label: 'WhatsApp raqami',
            value: '+998 (99) 555-66-77',
          },
        ],
      }),
    } as unknown as Repository<Application>;

    const transferRepo = {
      find: jest.fn().mockResolvedValue([]),
    } as unknown as Repository<Transfer>;

    const service = new IntelligenceSyncService(
      h.phoneRepo,
      h.identifierRepo,
      h.linkRepo,
      {} as Repository<Citizen>,
      {} as Repository<Card>,
      {} as Repository<Bank>,
      appRepo,
      transferRepo,
    );

    await service.syncApplicationById('app-3');

    const insertedValues = (h.valuesMock.mock.calls[0] as [Array<Record<string, unknown>>])[0];

    // WhatsApp number routed to phones table as 998995556677 with SUSPECT role
    const waPhone = h.phonesStore.find((p) => p.phone_number === '998995556677');
    expect(waPhone).toBeDefined();
    expect(insertedValues.some((v) => v.phone_id === waPhone?.id && v.role === 'SUSPECT')).toBe(
      true,
    );

    // Explicit entity_role = DROPPER preserved
    expect(
      insertedValues.some(
        (v) => v.citizen_id === 'cit-dropper' && v.role === 'DROPPER' && !v.phone_id,
      ),
    ).toBe(true);

    // Cyrillic label 'Гумонланувчи (Шерик)' inferred as SUSPECT
    expect(
      insertedValues.some(
        (v) => v.citizen_id === 'cit-cyrillic-suspect' && v.role === 'SUSPECT' && !v.phone_id,
      ),
    ).toBe(true);
  });

  it('syncDetectedCrimeById indexes seized BANK_CARD, PHONE, 15-digit IMEI, CRYPTO_WALLET, channel URL, and suspect_tree into master tables', async () => {
    const h = createSyncTestHarness();
    const cardsStore: Card[] = [];
    const cardRepo = {
      findOne: jest.fn(({ where }: { where: { card_number?: string; id?: string } }) =>
        Promise.resolve(
          cardsStore.find(
            (c) =>
              (where.card_number && c.card_number === where.card_number) ||
              (where.id && c.id === where.id),
          ) || null,
        ),
      ),
      create: jest.fn((data: Partial<Card>) => ({ id: `card-${cardsStore.length + 1}`, ...data })),
      save: jest.fn((entity: Card) => {
        const idx = cardsStore.findIndex((c) => c.id === entity.id);
        if (idx >= 0) cardsStore[idx] = entity;
        else cardsStore.push(entity);
        return Promise.resolve(entity);
      }),
      manager: { query: jest.fn().mockResolvedValue([{ is_fraud: false }]) },
    } as unknown as Repository<Card>;

    const bankRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn((d: Partial<Bank>) => ({ id: 'bank-1', ...d })),
      save: jest.fn((d: Bank) => Promise.resolve(d)),
    } as unknown as Repository<Bank>;

    const detectedCrimeRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: 'dc-100',
        case_number: 'AJ-2026-0100',
        title: 'Kiber guruh fosh etildi',
        is_deleted: false,
        channel_or_source_url: 'https://t.me/FakeInvestUz',
        suspects: [
          {
            citizen: {
              id: 'cit-susp-1',
              full_name: 'Karimov Bekzod',
              phone_number: '+998901234567',
            },
          },
        ],
        suspect_tree: [
          {
            field_key: 'telegram_username',
            field_label: 'Telegram profil',
            value: '@Dark_Admin',
          },
        ],
        evidences: [
          {
            title: 'Humo plastik karta',
            evidence_type: 'BANK_CARD',
            identifier_value: '9860 1201 3344 5566',
            seized_from_citizen_id: 'cit-susp-1',
          },
          {
            title: 'iPhone 15 Pro IMEI',
            evidence_type: 'PHONE',
            identifier_value: '35-693803-564380-9',
            seized_from_citizen_id: 'cit-susp-1',
          },
          {
            title: 'SIM karta raqami',
            evidence_type: 'SIM_CARD',
            identifier_value: '93 777-88-99',
            seized_from_citizen_id: 'cit-susp-1',
          },
          {
            title: 'USDT TRC20 hamyon',
            evidence_type: 'CRYPTO_WALLET',
            identifier_value: 'TXyzAbC1234567890DeFgHiJkLmNoPqRsT',
            seized_from_citizen_id: 'cit-susp-1',
          },
        ],
      }),
    } as unknown as Repository<DetectedCrime>;

    const service = new IntelligenceSyncService(
      h.phoneRepo,
      h.identifierRepo,
      h.linkRepo,
      {} as Repository<Citizen>,
      cardRepo,
      bankRepo,
      {} as Repository<Application>,
      {} as Repository<Transfer>,
      undefined,
      detectedCrimeRepo,
    );

    await service.syncDetectedCrimeById('dc-100');

    // Seized bank card stored in master cards table with suspect citizen_id
    expect(cardsStore).toHaveLength(1);
    expect(cardsStore[0].card_number).toBe('9860120133445566');
    expect(cardsStore[0].citizen_id).toBe('cit-susp-1');

    // Suspect primary phone + seized SIM phone stored in master phones table
    expect(h.phonesStore.map((p) => p.phone_number)).toEqual(
      expect.arrayContaining(['998901234567', '998937778899']),
    );

    // Suspect Telegram, source channel, 15-digit IMEI, and Crypto wallet stored in master digital_identifiers
    expect(
      h.identStore.map((i) => ({
        type: i.type,
        val: i.normalized_value,
        cit: i.citizen_id ?? null,
      })),
    ).toEqual(
      expect.arrayContaining([
        { type: 'telegram_username', val: 'dark_admin', cit: null },
        { type: 'telegram_channel', val: 'fakeinvestuz', cit: null },
        { type: 'imei', val: '356938035643809', cit: 'cit-susp-1' },
        { type: 'crypto_wallet', val: 'TXyzAbC1234567890DeFgHiJkLmNoPqRsT', cit: 'cit-susp-1' },
      ]),
    );
  });

  it('prunes stale CONFIRMED_MATCH links whose clue was removed from the application while keeping active CONFIRMED_MATCH links', async () => {
    const h = createSyncTestHarness();
    const txFindMock = jest.fn().mockResolvedValue([
      { id: 'cm-keep', application_id: 'app-1', card_id: 'card-active', source: 'CONFIRMED_MATCH' },
      {
        id: 'cm-stale',
        application_id: 'app-1',
        card_id: 'card-removed-typo',
        source: 'CONFIRMED_MATCH',
      },
    ]);
    (h.linkRepo.manager.transaction as jest.Mock).mockImplementationOnce(
      async (cb: (m: Record<string, unknown>) => Promise<void>) =>
        cb({
          delete: h.deleteMock,
          find: txFindMock,
          createQueryBuilder: jest.fn().mockReturnValue({
            insert: jest.fn().mockReturnValue({
              into: jest.fn().mockReturnValue({ values: h.valuesMock }),
            }),
          }),
        }),
    );

    const appRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: 'app-1',
        is_deleted: false,
        citizen_id: 'cit-1',
        citizen: { id: 'cit-1', phone_number: null },
        card: { id: 'card-active', citizen_id: 'cit-1' },
        transfer: null,
        custom_fields: [],
        suspect_tree: [],
      }),
    } as unknown as Repository<Application>;

    const transferRepo = {
      find: jest.fn().mockResolvedValue([]),
    } as unknown as Repository<Transfer>;

    const service = new IntelligenceSyncService(
      h.phoneRepo,
      h.identifierRepo,
      h.linkRepo,
      {} as Repository<Citizen>,
      {} as Repository<Card>,
      {} as Repository<Bank>,
      appRepo,
      transferRepo,
    );

    await service.syncApplicationById('app-1');

    expect(h.deleteMock).toHaveBeenCalledWith(EntityApplicationLink, { id: 'cm-stale' });
    expect(h.deleteMock).not.toHaveBeenCalledWith(EntityApplicationLink, { id: 'cm-keep' });
  });

  it('demotes previous primary PhoneEntity (is_primary=false) when citizen changes phone_number', async () => {
    const h = createSyncTestHarness();
    const oldPhone = {
      id: 'ph-old',
      phone_number: '998901111111',
      citizen_id: 'cit-1',
      is_primary: true,
    } as unknown as PhoneEntity;
    h.phonesStore.push(oldPhone);
    (h.phoneRepo as unknown as { find: jest.Mock }).find = jest
      .fn()
      .mockResolvedValueOnce([oldPhone]);

    const service = new IntelligenceSyncService(
      h.phoneRepo,
      h.identifierRepo,
      h.linkRepo,
      {} as Repository<Citizen>,
      {} as Repository<Card>,
      {} as Repository<Bank>,
      {} as Repository<Application>,
      {} as Repository<Transfer>,
    );

    await service.syncCitizenEntity({
      id: 'cit-1',
      phone_number: '+998 90 222-33-44',
    } as Citizen);

    expect(oldPhone.is_primary).toBe(false);
    const newPrimary = h.phonesStore.find((p) => p.phone_number === '998902223344');
    expect(newPrimary?.is_primary).toBe(true);
  });
});

describe('IntelligenceSyncService.upsertCard (16-digit rule)', () => {
  function build() {
    const cards: Array<Record<string, unknown>> = [];
    const cardRepo = {
      findOne: jest.fn(({ where }: { where: Record<string, unknown> }) =>
        Promise.resolve(
          cards.find((c) => Object.entries(where).every(([k, v]) => c[k] === v)) ?? null,
        ),
      ),
      create: jest.fn((d: Record<string, unknown>) => ({ ...d })),
      save: jest.fn((c: Record<string, unknown>) => {
        const saved = { ...c, id: c.id || `card-${cards.length + 1}` };
        cards.push(saved);
        return Promise.resolve(saved);
      }),
    };
    const h = createSyncTestHarness();
    const service = new IntelligenceSyncService(
      h.phoneRepo,
      h.identifierRepo,
      h.linkRepo,
      {} as Repository<Citizen>,
      cardRepo as unknown as Repository<Card>,
      {} as Repository<Bank>,
      {} as Repository<Application>,
      {} as Repository<Transfer>,
    );
    return { service, cards };
  }

  it('upserts only exactly 16 digit cards and returns null for partial numbers', async () => {
    const { service, cards } = build();
    expect(await service.upsertCard('86001234')).toBeNull();
    expect(await service.upsertCard('8600 1234 5678 9012 3')).toBeNull();
    const full = await service.upsertCard('8600 1234 5678 9012');
    expect(full?.card_number).toBe('8600123456789012');
    expect(cards).toHaveLength(1);
  });

  it('stores masked cards with NULL card_number and reuses the same masked row for the same citizen', async () => {
    const { service, cards } = build();
    const a = await service.upsertCard('8600****1234', { citizenId: 'cit-1', allowMasked: true });
    expect(a?.card_number).toBeNull();
    expect(a?.masked_number).toBe('8600********1234');
    const b = await service.upsertCard('8600 xxxx xxxx 1234', {
      citizenId: 'cit-1',
      allowMasked: true,
    });
    expect(b?.id).toBe(a?.id);
    await service.upsertCard('8600****1234', { citizenId: 'cit-2', allowMasked: true });
    expect(cards).toHaveLength(2);
  });

  it('never creates masked cards from background syncs (allowMasked defaults to false)', async () => {
    const { service, cards } = build();
    expect(await service.upsertCard('8600****1234')).toBeNull();
    expect(await service.upsertCard('8600****1234', { citizenId: 'cit-1' })).toBeNull();
    expect(cards).toHaveLength(0);
  });
});

describe('IntelligenceSyncService.syncApplicationById with masked suspect card', () => {
  it('does not create masked cards or SUSPECT card links on repeated syncs', async () => {
    const h = createSyncTestHarness();
    const cards: Array<Record<string, unknown>> = [];
    const cardRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn((d: Record<string, unknown>) => ({ ...d })),
      save: jest.fn((c: Record<string, unknown>) => {
        cards.push(c);
        return Promise.resolve({ ...c, id: `card-${cards.length}` });
      }),
    };
    const appRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: 'app-masked',
        is_deleted: false,
        citizen_id: null,
        citizen: null,
        card: null,
        transfer: null,
        custom_fields: [],
        suspect_tree: [{ field_key: 'card_number', field_label: 'Karta', value: '8600****1234' }],
      }),
    } as unknown as Repository<Application>;
    const transferRepo = {
      find: jest.fn().mockResolvedValue([]),
    } as unknown as Repository<Transfer>;

    const service = new IntelligenceSyncService(
      h.phoneRepo,
      h.identifierRepo,
      h.linkRepo,
      {} as Repository<Citizen>,
      cardRepo as unknown as Repository<Card>,
      {} as Repository<Bank>,
      appRepo,
      transferRepo,
    );

    await service.syncApplicationById('app-masked');
    await service.syncApplicationById('app-masked');

    expect(cards).toHaveLength(0);
    for (const call of h.valuesMock.mock.calls as Array<[Array<Record<string, unknown>>]>) {
      expect(call[0].some((v) => v.card_id)).toBe(false);
    }
  });
});

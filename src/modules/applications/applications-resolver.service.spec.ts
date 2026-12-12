import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import type { EntityManager, Repository } from 'typeorm';

import { CustomFieldType } from '../../common/enums/custom-field-type.enum';
import { DigitalIdentifierEntity } from '../intelligence/entities/digital-identifier.entity';
import { PhoneEntity } from '../intelligence/entities/phone.entity';
import { Application } from './application.entity';
import { ApplicationsResolverService } from './applications-resolver.service';
import { Citizen } from './citizens/citizen.entity';
import { Crime } from './crimes/crime.entity';
import { ApplicationCustomField } from './custom-fields/application-custom-field.entity';
import { District } from './districts/district.entity';
import { Neighborhood } from './neighborhoods/neighborhood.entity';
import { ApplicationStatus } from './statuses/application-status.entity';
import { Bank } from './transfers/banks/bank.entity';
import { Card } from './transfers/cards/card.entity';
import { CardPhone } from './transfers/cards/card-phone.entity';
import { TransferCustomField } from './transfers/custom-fields/transfer-custom-field.entity';
import { PaymentProvider } from './transfers/payment_providers/payment_provider.entity';
import { Transfer } from './transfers/transfer.entity';
import type { WorkplacesService } from './workplaces/workplaces.service';

interface MockStore {
  transfers: Map<string, Partial<Transfer>>;
  cards: Map<string, Partial<Card>>;
  banks: Map<string, Partial<Bank>>;
  providers: Map<string, Partial<PaymentProvider>>;
  citizens: Map<string, Partial<Citizen>>;
  applications: Map<string, Partial<Application>>;
  districts: Map<string, Partial<District>>;
  identifiers: Map<string, Partial<DigitalIdentifierEntity>>;
  phones: Map<string, Partial<PhoneEntity>>;
  cardPhones: Map<string, Partial<CardPhone>>;
  fraudCardIds: Set<string>;
}

function createMockManager(store: MockStore): EntityManager {
  let seq = 0;
  const nextId = (prefix: string) => `${prefix}-gen-${++seq}`;

  const repos = new Map<unknown, Record<string, jest.Mock>>();

  repos.set(Transfer, {
    findOne: jest.fn(({ where }: { where: { id?: string; transaction_id?: string } }) => {
      if (where?.id) return Promise.resolve(store.transfers.get(where.id) ?? null);
      if (where?.transaction_id) {
        for (const tr of store.transfers.values()) {
          if (tr.transaction_id === where.transaction_id) return Promise.resolve(tr);
        }
      }
      return Promise.resolve(null);
    }),
    create: jest.fn((data: Partial<Transfer>) => ({ ...data })),
    save: jest.fn((entity: Partial<Transfer>) => {
      const id = entity.id || nextId('tr');
      const saved = { ...entity, id };
      store.transfers.set(id, saved);
      return Promise.resolve(saved);
    }),
    update: jest.fn((id: string, patch: Partial<Transfer>) => {
      const existing = store.transfers.get(id);
      if (existing) store.transfers.set(id, { ...existing, ...patch });
      return Promise.resolve({ affected: existing ? 1 : 0 });
    }),
  });

  repos.set(Card, {
    findOne: jest.fn(({ where }: { where: { id?: string; card_number?: string } }) => {
      if (where?.id) return Promise.resolve(store.cards.get(where.id) ?? null);
      if (where?.card_number) {
        for (const c of store.cards.values()) {
          if (c.card_number === where.card_number) return Promise.resolve(c);
        }
      }
      return Promise.resolve(null);
    }),
    create: jest.fn((data: Partial<Card>) => ({ ...data })),
    save: jest.fn((entity: Partial<Card>) => {
      const id = entity.id || nextId('card');
      const saved = { ...entity, id };
      store.cards.set(id, saved);
      return Promise.resolve(saved);
    }),
  });

  repos.set(Bank, {
    findOne: jest.fn(() => Promise.resolve(null)),
    create: jest.fn((data: Partial<Bank>) => ({ ...data })),
    save: jest.fn((entity: Partial<Bank>) => {
      const id = entity.id || nextId('bank');
      const saved = { ...entity, id };
      store.banks.set(id, saved);
      return Promise.resolve(saved);
    }),
  });

  repos.set(PaymentProvider, {
    findOne: jest.fn(() => Promise.resolve(null)),
    create: jest.fn((data: Partial<PaymentProvider>) => ({ ...data })),
    save: jest.fn((entity: Partial<PaymentProvider>) => {
      const id = entity.id || nextId('prov');
      const saved = { ...entity, id };
      store.providers.set(id, saved);
      return Promise.resolve(saved);
    }),
  });

  repos.set(Application, {
    findOne: jest.fn(({ where }: { where: { id?: string } }) =>
      Promise.resolve(where?.id ? (store.applications.get(where.id) ?? null) : null),
    ),
  });

  repos.set(Citizen, {
    find: jest.fn(({ where }: { where: Partial<Citizen> }) => {
      const out: Partial<Citizen>[] = [];
      for (const c of store.citizens.values()) {
        if (where?.phone_number && c.phone_number === where.phone_number) out.push(c);
      }
      return Promise.resolve(out);
    }),
    findOne: jest.fn(({ where }: { where: Partial<Citizen> }) => {
      if (where?.id) return Promise.resolve(store.citizens.get(where.id) ?? null);
      for (const c of store.citizens.values()) {
        if (where?.passport && c.passport === where.passport) return Promise.resolve(c);
        if (where?.pinfl && c.pinfl === where.pinfl) return Promise.resolve(c);
        if (where?.phone_number && c.phone_number === where.phone_number) return Promise.resolve(c);
      }
      return Promise.resolve(null);
    }),
    create: jest.fn((data: Partial<Citizen>) => ({ ...data })),
    save: jest.fn((entity: Partial<Citizen>) => {
      const id = entity.id || nextId('cit');
      const saved = { ...entity, id };
      store.citizens.set(id, saved);
      return Promise.resolve(saved);
    }),
    update: jest.fn((id: string, patch: Partial<Citizen>) => {
      const existing = store.citizens.get(id);
      if (existing) store.citizens.set(id, { ...existing, ...patch });
      return Promise.resolve({ affected: existing ? 1 : 0 });
    }),
  });

  repos.set(District, {
    findOne: jest.fn(() => {
      for (const d of store.districts.values()) {
        return Promise.resolve(d);
      }
      return Promise.resolve(null);
    }),
    create: jest.fn((data: Partial<District>) => ({ ...data })),
    save: jest.fn((entity: Partial<District>) => {
      const id = entity.id || nextId('dist');
      const saved = { ...entity, id };
      store.districts.set(id, saved);
      return Promise.resolve(saved);
    }),
  });

  repos.set(DigitalIdentifierEntity, {
    findOne: jest.fn(({ where }: { where: { type?: string; normalized_value?: string } }) => {
      for (const ident of store.identifiers.values()) {
        if (ident.type === where?.type && ident.normalized_value === where?.normalized_value) {
          return Promise.resolve(ident);
        }
      }
      return Promise.resolve(null);
    }),
    create: jest.fn((data: Partial<DigitalIdentifierEntity>) => ({ ...data })),
    save: jest.fn((entity: Partial<DigitalIdentifierEntity>) => {
      const id = entity.id || nextId('ident');
      const saved = { ...entity, id };
      store.identifiers.set(id, saved);
      return Promise.resolve(saved);
    }),
  });

  repos.set(PhoneEntity, {
    findOne: jest.fn(({ where }: { where: { id?: string; phone_number?: string } }) => {
      if (where?.id) return Promise.resolve(store.phones.get(where.id) ?? null);
      if (where?.phone_number) {
        for (const p of store.phones.values()) {
          if (p.phone_number === where.phone_number) return Promise.resolve(p);
        }
      }
      return Promise.resolve(null);
    }),
    create: jest.fn((data: Partial<PhoneEntity>) => ({ ...data })),
    save: jest.fn((entity: Partial<PhoneEntity>) => {
      const id = entity.id || nextId('phone');
      const saved = { ...entity, id };
      store.phones.set(id, saved);
      return Promise.resolve(saved);
    }),
  });

  repos.set(CardPhone, {
    find: jest.fn(({ where }: { where: { card_id?: string } }) => {
      const out: Partial<CardPhone>[] = [];
      for (const cp of store.cardPhones.values()) {
        if (!where?.card_id || cp.card_id === where.card_id) out.push(cp);
      }
      return Promise.resolve(out);
    }),
    create: jest.fn((data: Partial<CardPhone>) => ({ ...data })),
    save: jest.fn((entity: Partial<CardPhone> | Partial<CardPhone>[]) => {
      const list = Array.isArray(entity) ? entity : [entity];
      const savedList = list.map((item) => {
        const id = item.id || nextId('cp');
        const saved = { ...item, id };
        store.cardPhones.set(id, saved);
        return saved;
      });
      return Promise.resolve(Array.isArray(entity) ? savedList : savedList[0]);
    }),
  });

  const noopRepo = () => ({
    findOne: jest.fn(() => Promise.resolve(null)),
    create: jest.fn((data: Record<string, unknown>) => ({ ...data })),
    save: jest.fn((data: Record<string, unknown>) => Promise.resolve(data)),
    update: jest.fn(() => Promise.resolve({ affected: 0 })),
  });

  for (const cls of [
    ApplicationCustomField,
    Crime,
    Neighborhood,
    TransferCustomField,
    ApplicationStatus,
  ]) {
    repos.set(cls, noopRepo());
  }

  return {
    getRepository: jest.fn((entity: unknown) => repos.get(entity)),
    query: jest.fn((_sql: string, params: unknown[]) => {
      const cardId = typeof params?.[0] === 'string' ? params[0] : '';
      return Promise.resolve([{ is_fraud: store.fraudCardIds.has(cardId) }]);
    }),
  } as unknown as EntityManager;
}

describe('ApplicationsResolverService (multi-transfer create & edit)', () => {
  let service: ApplicationsResolverService;
  let store: MockStore;
  let manager: EntityManager;

  beforeEach(() => {
    store = {
      transfers: new Map(),
      cards: new Map(),
      banks: new Map(),
      providers: new Map(),
      citizens: new Map(),
      applications: new Map(),
      districts: new Map(),
      identifiers: new Map(),
      phones: new Map(),
      cardPhones: new Map(),
      fraudCardIds: new Set(),
    };
    manager = createMockManager(store);
    const appRepo = { manager } as unknown as Repository<Application>;
    const workplacesService = { findOrCreate: jest.fn() } as unknown as WorkplacesService;
    service = new ApplicationsResolverService(appRepo, workplacesService);
  });

  it('updates existing extra transfers on edit when transfer_id is already set (fixes 0 UZS bug)', async () => {
    store.cards.set('card-victim', {
      id: 'card-victim',
      card_number: '4097830014808923',
    });
    store.transfers.set('tr-existing-3', {
      id: 'tr-existing-3',
      amount: null,
      currency: 'UZS',
      transfer_date: null,
      transfer_time: null,
      sender_card_id: 'card-victim',
      receiver_card_id: null,
      payment_provider_id: null,
      application_id: 'app-1',
    });
    store.transfers.set('tr-existing-4', {
      id: 'tr-existing-4',
      amount: null,
      currency: 'UZS',
      transfer_date: null,
      transfer_time: null,
      sender_card_id: null,
      receiver_card_id: null,
      payment_provider_id: null,
      application_id: 'app-1',
    });

    const fields = await service.processCustomFields(
      [
        {
          type: CustomFieldType.TRANSFER,
          label: "Qo'shimcha o'tkazma #3",
          key: 'transfer_3',
          card_id: 'card-victim',
          transfer_id: 'tr-existing-3',
          inline_transfer: {
            amount: '1 500 000',
            currency: 'UZS',
            transfer_date: '2026-11-22',
            transfer_time: '14:20',
            payment_provider_name: 'Click',
            receiver_card_number: '9860 1201 3456 7890',
            receiver_card_full_name: 'ALIYEV VALI',
          },
          order: 0,
        },
        {
          type: CustomFieldType.TRANSFER,
          label: "Qo'shimcha o'tkazma #4",
          key: 'transfer_4',
          card_id: 'card-victim',
          transfer_id: 'tr-existing-4',
          inline_transfer: {
            amount: 1420000,
            currency: 'UZS',
            transfer_date: '2026-11-23',
            transfer_time: '09:15',
          },
          order: 1,
        },
      ],
      'app-1',
      manager,
    );

    expect(fields).toHaveLength(2);
    expect(fields[0].transfer_id).toBe('tr-existing-3');
    expect(fields[1].transfer_id).toBe('tr-existing-4');

    const updated3 = store.transfers.get('tr-existing-3');
    expect(updated3?.amount).toBe(1500000);
    expect(updated3?.transfer_date).toBe('2026-11-22');
    expect(updated3?.transfer_time).toBe('14:20');
    expect(updated3?.payment_provider_id).toBeTruthy();
    expect(updated3?.receiver_card_id).toBeTruthy();

    const updated4 = store.transfers.get('tr-existing-4');
    expect(updated4?.amount).toBe(1420000);
    expect(updated4?.sender_card_id).toBe('card-victim');
    expect(updated4?.transfer_date).toBe('2026-11-23');
    expect(updated4?.transfer_time).toBe('09:15');
  });

  it('updates primary transfer amount, date, and receiver card on edit', async () => {
    store.cards.set('card-1', {
      id: 'card-1',
      card_number: '8600111122223333',
    });
    store.transfers.set('tr-primary', {
      id: 'tr-primary',
      amount: 100000,
      currency: 'UZS',
      transfer_date: '2026-11-20',
      transfer_time: null,
      sender_card_id: 'card-1',
      receiver_card_id: null,
      application_id: 'app-1',
    });
    store.applications.set('app-1', {
      id: 'app-1',
      card_id: 'card-1',
      transfer_id: 'tr-primary',
    });

    const resolved = await service.resolvePrimaryModels(
      {
        card_id: 'card-1',
        transfer_id: 'tr-primary',
        transfer_data: {
          amount: '2 750 000',
          currency: 'UZS',
          transfer_date: '2026-11-25',
          transfer_time: '18:05',
          receiver_card_number: '9860999988887777',
        },
      },
      'app-1',
      manager,
    );

    expect(resolved.transfer_id).toBe('tr-primary');
    const updatedPrimary = store.transfers.get('tr-primary');
    expect(updatedPrimary?.amount).toBe(2750000);
    expect(updatedPrimary?.transfer_date).toBe('2026-11-25');
    expect(updatedPrimary?.transfer_time).toBe('18:05');
    expect(updatedPrimary?.receiver_card_id).toBeTruthy();
  });

  it('updates existing extra citizen fields on edit when citizen_id is already linked', async () => {
    store.citizens.set('cit-extra-1', {
      id: 'cit-extra-1',
      full_name: 'Eski Ism',
      phone_number: null,
      passport: null,
      address: null,
      district_id: 'dist-old',
      neighborhood_id: 'mah-old',
    });

    const fields = await service.processCustomFields(
      [
        {
          type: CustomFieldType.CITIZEN,
          label: 'GUMONLANUVCHI',
          key: 'citizen_1',
          citizen_id: 'cit-extra-1',
          inline_citizen: {
            full_name: 'KARIMOV SARDOR',
            phone_number: '+998901234567',
            passport: 'AB1234567',
            address: 'Qarshi sh., 5-uy',
            district_id: 'dist-new',
            neighborhood_id: null,
          },
          order: 0,
        },
      ],
      'app-1',
      manager,
    );

    expect(fields[0].citizen_id).toBe('cit-extra-1');
    const updated = store.citizens.get('cit-extra-1');
    expect(updated?.full_name).toBe('Karimov Sardor');
    expect(updated?.phone_number).toBe('998901234567');
    expect(updated?.passport).toBe('AB1234567');
    expect(updated?.address).toBe('Qarshi sh., 5-uy');
    expect(updated?.district_id).toBe('dist-new');
    expect(updated?.neighborhood_id).toBeNull();
  });

  it('creates a new citizen instead of overwriting old citizen when unlinked on edit', async () => {
    store.citizens.set('cit-old', {
      id: 'cit-old',
      full_name: 'Aliyev Vali',
      phone_number: '+998901111111',
    });
    store.applications.set('app-1', {
      id: 'app-1',
      citizen_id: 'cit-old',
      district_id: 'dist-1',
      crime_id: 'crime-1',
    });

    const resolved = await service.resolvePrimaryModels(
      {
        citizen_id: null,
        citizen_data: {
          full_name: 'TOSHEV BEKZOD',
          phone_number: '+998909999999',
        },
        district_id: null,
        crime_id: null,
      },
      'app-1',
      manager,
    );

    expect(resolved.citizen_id).toBeTruthy();
    expect(resolved.citizen_id).not.toBe('cit-old');
    expect(store.citizens.get('cit-old')?.full_name).toBe('Aliyev Vali');
    expect(store.citizens.get(resolved.citizen_id!)?.full_name).toBe('Toshev Bekzod');
    expect(resolved.district_id).toBeNull();
    expect(resolved.crime_id).toBeNull();
  });

  it('does NOT merge family members sharing the same phone number when full_name differs, while merging same citizen', async () => {
    store.citizens.set('cit-father', {
      id: 'cit-father',
      full_name: 'Karimov Alisher',
      phone_number: '998901234567',
      passport: 'AA1112233',
    });

    // Spouse/child with same household phone -> must create separate Citizen
    const spouseResolved = await service.resolvePrimaryModels(
      {
        citizen_data: {
          full_name: 'KARIMOVA MALIKA',
          phone_number: '+998 90 123-45-67',
        },
      },
      undefined,
      manager,
    );

    expect(spouseResolved.citizen_id).toBeTruthy();
    expect(spouseResolved.citizen_id).not.toBe('cit-father');
    expect(store.citizens.get('cit-father')?.passport).toBe('AA1112233');
    expect(store.citizens.get(spouseResolved.citizen_id!)?.full_name).toBe('Karimova Malika');

    // Same citizen returning with phone + name -> reuses cit-father
    const sameResolved = await service.resolvePrimaryModels(
      {
        citizen_data: {
          full_name: 'karimov alisher',
          phone_number: '90 123 45 67',
        },
      },
      undefined,
      manager,
    );
    expect(sameResolved.citizen_id).toBe('cit-father');
  });

  it('throws ConflictException on partial citizen identifier collisions (passport vs pinfl)', async () => {
    store.citizens.set('cit-a', {
      id: 'cit-a',
      full_name: 'Ali Valiyev',
      passport: 'AB1111111',
      pinfl: null,
    });
    store.citizens.set('cit-b', {
      id: 'cit-b',
      full_name: 'Olim Hasanov',
      passport: null,
      pinfl: '30101900010099',
    });

    await expect(
      service.resolvePrimaryModels(
        {
          citizen_data: {
            full_name: 'Ali Valiyev',
            passport: 'ab 1111111',
            pinfl: '30101900010099',
          },
        },
        undefined,
        manager,
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('preserves existing Citizen passport, workplace_id, and work_position when application sends empty strings or null workplace', async () => {
    store.citizens.set('cit-1', {
      id: 'cit-1',
      full_name: 'Ergashev Rustam',
      passport: 'AD7654321',
      pinfl: '31505920010012',
      phone_number: '998912223344',
      workplace_id: 'wp-school-12',
      work_position: "O'qituvchi",
    });

    const resolved = await service.resolvePrimaryModels(
      {
        citizen_id: 'cit-1',
        citizen_data: {
          full_name: 'ERGASHEV RUSTAM',
          passport: '',
          pinfl: '',
        },
        workplace_id: null,
        work_position: '',
      },
      undefined,
      manager,
    );

    expect(resolved.workplace_id).toBeNull();
    expect(resolved.work_position).toBeNull();
    const cit = store.citizens.get('cit-1');
    expect(cit?.passport).toBe('AD7654321');
    expect(cit?.pinfl).toBe('31505920010012');
    expect(cit?.workplace_id).toBe('wp-school-12');
    expect(cit?.work_position).toBe("O'qituvchi");
  });

  it('never auto-creates fake District rows from unknown district_name / district_data (AGENTS.md 1.A.1)', async () => {
    const resolved = await service.resolvePrimaryModels(
      {
        citizen_data: {
          full_name: 'Test Fuqaro',
          district_name: 'Qarshi tumanii (typo)',
        },
        district_data: {
          name: 'Nomalum Tuman',
        },
      },
      undefined,
      manager,
    );

    expect(resolved.district_id).toBeNull();
    expect(store.districts.size).toBe(0);
  });

  it('rejects partial (< 8 digits) card numbers and blocks fraudster card from being claimed by victim citizen', async () => {
    await expect(
      service.resolvePrimaryModels(
        {
          card_data: { card_number: '8600 12' },
        },
        undefined,
        manager,
      ),
    ).rejects.toThrow(BadRequestException);

    store.cards.set('card-dropper', {
      id: 'card-dropper',
      card_number: '9860111122223333',
      citizen_id: null,
    });
    store.fraudCardIds.add('card-dropper');

    const resolved = await service.resolvePrimaryModels(
      {
        citizen_id: 'cit-victim',
        card_data: {
          card_number: '9860 1111 2222 3333',
        },
      },
      undefined,
      manager,
    );

    expect(resolved.card_id).toBe('card-dropper');
    expect(store.cards.get('card-dropper')?.citizen_id).toBeNull();
  });

  it('maps Telegram platform transfer destination to canonical telegram_username DigitalIdentifier', async () => {
    const resolved = await service.resolvePrimaryModels(
      {
        transfer_data: {
          amount: 500000,
          currency: 'UZS',
          destination_type: 'PLATFORM',
          destination_platform: 'Telegram Wallet',
          destination_value: 'https://t.me/@Scam_Admin?start=1',
        },
      },
      'app-tg',
      manager,
    );

    expect(resolved.transfer_id).toBeTruthy();
    const idents = Array.from(store.identifiers.values());
    expect(idents).toHaveLength(1);
    expect(idents[0].type).toBe('telegram_username');
    expect(idents[0].normalized_value).toBe('scam_admin');
  });

  it('links multi-hop transit transfers in processCustomFields using parent_client_key and deduplicates cards', async () => {
    const primary = await service.resolvePrimaryModels(
      {
        card_data: { card_number: '8600 1111 2222 3333', bank_name: 'Uzcard' },
        transfer_data: {
          amount: 1000000,
          currency: 'UZS',
          receiver_card_number: '9860 4444 5555 6666',
          receiver_bank_name: 'Humo',
        },
      },
      undefined,
      manager,
    );

    expect(primary.transfer_id).toBeTruthy();

    const cfEntities = await service.processCustomFields(
      [
        {
          type: CustomFieldType.TRANSFER,
          label: 'Tranzit o‘tkazma #1.1',
          key: 'transfer_hop_1_1',
          entity_role: 'TRANSIT',
          client_key: 'hop_1_1',
          inline_transfer: {
            is_transit: true,
            parent_client_key: '__primary__',
            sender_card_number: '9860 4444 5555 6666',
            sender_bank_name: 'Humo',
            amount: 950000,
            currency: 'UZS',
            receiver_card_number: '8600 7777 8888 9999',
            receiver_bank_name: 'Kapitalbank',
          },
          order: 1,
        },
        {
          type: CustomFieldType.TRANSFER,
          label: 'Tranzit o‘tkazma #1.1.1',
          key: 'transfer_hop_1_1_1',
          entity_role: 'TRANSIT',
          client_key: 'hop_1_1_1',
          inline_transfer: {
            is_transit: true,
            parent_client_key: 'hop_1_1',
            sender_card_number: '8600 7777 8888 9999',
            amount: 900000,
            currency: 'UZS',
            destination_type: 'CRYPTO',
            destination_platform: 'Binance',
            destination_value: 'UID 12345678',
          },
          order: 2,
        },
      ],
      'app-chain-1',
      manager,
      { primaryTransferId: primary.transfer_id },
    );

    expect(cfEntities).toHaveLength(2);
    const hop11 = store.transfers.get(cfEntities[0].transfer_id!);
    const hop111 = store.transfers.get(cfEntities[1].transfer_id!);

    expect(hop11?.is_transit).toBe(true);
    expect(hop11?.parent_transfer_id).toBe(primary.transfer_id);
    expect(hop11?.sender_card_id).toBe(store.transfers.get(primary.transfer_id!)?.receiver_card_id);

    expect(hop111?.is_transit).toBe(true);
    expect(hop111?.parent_transfer_id).toBe(hop11?.id);
    expect(hop111?.sender_card_id).toBe(hop11?.receiver_card_id);
    expect(hop111?.destination_type).toBe('CRYPTO');

    // Kartalar dublikatlanmagan (faqat 3 ta unikal karta: 8600..3333, 9860..6666, 8600..9999)
    expect(store.cards.size).toBe(3);
  });

  it('rejects transit transfer when sender and receiver cards are identical', async () => {
    await expect(
      service.processCustomFields(
        [
          {
            type: CustomFieldType.TRANSFER,
            entity_role: 'TRANSIT',
            inline_transfer: {
              is_transit: true,
              sender_card_number: '9860 4444 5555 6666',
              receiver_card_number: '9860 4444 5555 6666',
              amount: 100000,
            },
          },
        ],
        'app-same',
        manager,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('blocks IDOR overwrite of a transfer belonging to another application', async () => {
    store.transfers.set('tr-victim-other', {
      id: 'tr-victim-other',
      application_id: 'app-other-district',
      amount: 5000000,
    });

    await expect(
      service.processCustomFields(
        [
          {
            type: CustomFieldType.TRANSFER,
            transfer_id: 'tr-victim-other',
            inline_transfer: {
              amount: 1,
              receiver_card_number: '8600 1111 2222 3333',
            },
          },
        ],
        'app-attacker',
        manager,
      ),
    ).rejects.toThrow(ForbiddenException);

    // Original transfer must remain untouched
    expect(store.transfers.get('tr-victim-other')?.amount).toBe(5000000);
  });

  it('rejects self-referencing and cross-application parent_transfer_id', async () => {
    store.transfers.set('tr-own', {
      id: 'tr-own',
      application_id: 'app-1',
      amount: 100000,
    });
    store.transfers.set('tr-foreign', {
      id: 'tr-foreign',
      application_id: 'app-other',
      amount: 200000,
    });

    await expect(
      service.processCustomFields(
        [
          {
            type: CustomFieldType.TRANSFER,
            transfer_id: 'tr-own',
            inline_transfer: {
              is_transit: true,
              parent_transfer_id: 'tr-own',
              amount: 100000,
            },
          },
        ],
        'app-1',
        manager,
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.processCustomFields(
        [
          {
            type: CustomFieldType.TRANSFER,
            inline_transfer: {
              is_transit: true,
              parent_transfer_id: 'tr-foreign',
              amount: 100000,
            },
          },
        ],
        'app-1',
        manager,
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('resolves parent_client_key even when child transit hop appears before parent in custom_fields', async () => {
    const cfEntities = await service.processCustomFields(
      [
        {
          type: CustomFieldType.TRANSFER,
          entity_role: 'TRANSIT',
          client_key: 'child_hop',
          inline_transfer: {
            is_transit: true,
            parent_client_key: 'parent_hop',
            sender_card_number: '8600 7777 8888 9999',
            receiver_card_number: '9860 1111 2222 3333',
            amount: 300000,
          },
          order: 1,
        },
        {
          type: CustomFieldType.TRANSFER,
          entity_role: 'TRANSIT',
          client_key: 'parent_hop',
          inline_transfer: {
            is_transit: true,
            sender_card_number: '8600 1111 2222 3333',
            receiver_card_number: '8600 7777 8888 9999',
            amount: 500000,
          },
          order: 2,
        },
      ],
      'app-out-of-order',
      manager,
    );

    const childTransfer = store.transfers.get(cfEntities[0].transfer_id!);
    const parentTransfer = store.transfers.get(cfEntities[1].transfer_id!);
    expect(parentTransfer?.id).toBeDefined();
    expect(childTransfer?.parent_transfer_id).toBe(parentTransfer?.id);
  });

  it('persists card owner, linked phone, and phone owner for both sender card_data and receiver transfer_data without duplicates', async () => {
    const resolved = await service.resolvePrimaryModels(
      {
        card_data: {
          card_number: '8600 1234 5678 9012',
          owner: {
            full_name: 'Karimov Jasur',
            passport: 'AA1234567',
          },
          phone_number: '+998 90 111 22 33',
          phone_link_type: 'SMS_INFORMING',
          phone_owner: {
            full_name: 'Karimova Dilnoza',
            pinfl: '41201950120034',
          },
        },
        transfer_data: {
          amount: 1500000,
          currency: 'UZS',
          receiver_card_number: '9860 9999 8888 7777',
          receiver_owner: {
            full_name: 'Sobirov Rustam',
            passport: 'AB7654321',
          },
          receiver_phone_number: '998915556677',
          receiver_phone_link_type: 'MOBILE_BANKING',
          receiver_phone_owner: {
            full_name: 'Aliyev Sardor',
          },
        },
      },
      'app-owners-phones',
      manager,
    );

    const senderCard = store.cards.get(resolved.card_id!);
    const transfer = store.transfers.get(resolved.transfer_id!);
    const receiverCard = store.cards.get(transfer!.receiver_card_id!);

    expect(senderCard?.citizen_id).toBeDefined();
    expect(store.citizens.get(senderCard!.citizen_id!)?.passport).toBe('AA1234567');
    expect(receiverCard?.citizen_id).toBeDefined();
    expect(store.citizens.get(receiverCard!.citizen_id!)?.passport).toBe('AB7654321');

    const senderPhone = Array.from(store.phones.values()).find(
      (p) => p.phone_number === '998901112233',
    );
    const receiverPhone = Array.from(store.phones.values()).find(
      (p) => p.phone_number === '998915556677',
    );
    expect(senderPhone?.citizen_id).toBeDefined();
    expect(store.citizens.get(senderPhone!.citizen_id!)?.pinfl).toBe('41201950120034');
    expect(receiverPhone?.citizen_id).toBeDefined();
    expect(store.citizens.get(receiverPhone!.citizen_id!)?.full_name).toBe('Aliyev Sardor');

    const senderLink = Array.from(store.cardPhones.values()).find(
      (cp) => cp.card_id === senderCard!.id && cp.phone_id === senderPhone!.id,
    );
    const receiverLink = Array.from(store.cardPhones.values()).find(
      (cp) => cp.card_id === receiverCard!.id && cp.phone_id === receiverPhone!.id,
    );
    expect(senderLink?.is_active).toBe(true);
    expect(senderLink?.link_type).toBe('SMS_INFORMING');
    expect(receiverLink?.is_active).toBe(true);
    expect(receiverLink?.link_type).toBe('MOBILE_BANKING');
  });

  it('throws ConflictException (409) when transaction_id is duplicated within the same application custom_fields', async () => {
    store.transfers.set('tr-primary', {
      id: 'tr-primary',
      application_id: 'app-dup-same',
      transaction_id: '92800892',
      amount: 500000,
    });

    await expect(
      service.processCustomFields(
        [
          {
            type: CustomFieldType.TRANSFER,
            label: 'Qo‘shimcha o‘tkazma #2',
            key: 'transfer_extra_1',
            inline_transfer: {
              transaction_id: '92800892',
              amount: 250000,
              currency: 'UZS',
              receiver_card_number: '9860 1111 2222 3333',
            },
          },
        ],
        'app-dup-same',
        manager,
        { primaryTransferId: 'tr-primary' },
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('throws ConflictException (409) when transaction_id already belongs to another active application', async () => {
    store.applications.set('app-active-other', {
      id: 'app-active-other',
      is_deleted: false,
    });
    store.transfers.set('tr-other-active', {
      id: 'tr-other-active',
      application_id: 'app-active-other',
      transaction_id: '92800892',
      amount: 1000000,
    });

    await expect(
      service.processCustomFields(
        [
          {
            type: CustomFieldType.TRANSFER,
            label: 'Qo‘shimcha o‘tkazma #2',
            key: 'transfer_extra_1',
            inline_transfer: {
              transaction_id: '92800892',
              amount: 1000000,
              currency: 'UZS',
            },
          },
        ],
        'app-new',
        manager,
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('releases transaction_id from a soft-deleted application transfer when no active references remain', async () => {
    store.applications.set('app-soft-deleted', {
      id: 'app-soft-deleted',
      is_deleted: true,
    });
    store.transfers.set('tr-deleted-app', {
      id: 'tr-deleted-app',
      application_id: 'app-soft-deleted',
      transaction_id: '92800892',
      amount: 1000000,
    });

    const fields = await service.processCustomFields(
      [
        {
          type: CustomFieldType.TRANSFER,
          label: 'Qo‘shimcha o‘tkazma #2',
          key: 'transfer_extra_1',
          inline_transfer: {
            transaction_id: '92800892',
            amount: 1000000,
            currency: 'UZS',
          },
        },
      ],
      'app-fresh',
      manager,
    );

    expect(store.transfers.get('tr-deleted-app')?.transaction_id).toBeNull();
    expect(fields[0].transfer_id).toBeDefined();
    expect(store.transfers.get(fields[0].transfer_id!)?.transaction_id).toBe('92800892');
  });

  it('maps concurrent PG 23505 unique violation during transfer save to ConflictException (not HTTP 500)', async () => {
    const transferRepo = manager.getRepository(Transfer) as unknown as { save: jest.Mock };
    transferRepo.save.mockRejectedValueOnce({ code: '23505' });

    await expect(
      service.processCustomFields(
        [
          {
            type: CustomFieldType.TRANSFER,
            label: 'Qo‘shimcha o‘tkazma #2',
            key: 'transfer_extra_1',
            inline_transfer: {
              transaction_id: '92800892',
              amount: 300000,
              currency: 'UZS',
            },
          },
        ],
        'app-race',
        manager,
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('allows updating an existing transfer without changing its own transaction_id', async () => {
    store.transfers.set('tr-own', {
      id: 'tr-own',
      application_id: 'app-edit-own',
      transaction_id: '92800892',
      amount: 500000,
    });

    const resolved = await service.resolvePrimaryModels(
      {
        transfer_id: 'tr-own',
        transfer_data: {
          transaction_id: '92800892',
          amount: 750000,
          currency: 'UZS',
        },
      },
      'app-edit-own',
      manager,
    );

    expect(resolved.transfer_id).toBe('tr-own');
    expect(store.transfers.get('tr-own')?.amount).toBe(750000);
    expect(store.transfers.get('tr-own')?.transaction_id).toBe('92800892');
  });

  describe('audit section 3 regressions', () => {
    it('keeps stored status when update DTO has neither status_id nor status', async () => {
      store.applications.set('app-1', {
        id: 'app-1',
        status_id: 'st-1',
        status: 'JARAYONDA',
      });

      const resolved = await service.resolvePrimaryModels(
        { description: 'yangi tavsif' },
        'app-1',
        manager,
      );

      expect('status_id' in resolved).toBe(false);
      expect('status' in resolved).toBe(false);
      const merged = Object.assign(
        { id: 'app-1', status_id: 'st-1', status: 'JARAYONDA' },
        { description: 'yangi tavsif' },
        resolved,
      );
      expect(merged.status_id).toBe('st-1');
      expect(merged.status).toBe('JARAYONDA');
    });

    it('creates real cards only from exactly 16 digits and rejects partial numbers', async () => {
      const ok = await service.resolvePrimaryModels(
        { card_data: { card_number: '8600 1111 2222 3333' } },
        undefined,
        manager,
      );
      expect(store.cards.get(ok.card_id!)?.card_number).toBe('8600111122223333');

      for (const bad of ['86001234', '86001111222233334', '8600 **** **** 1']) {
        await expect(
          service.resolvePrimaryModels({ card_data: { card_number: bad } }, undefined, manager),
        ).rejects.toThrow("Karta raqami 16 ta raqamdan iborat bo'lishi kerak");
      }
      await expect(
        service.resolvePrimaryModels(
          { transfer_data: { amount: 1000, receiver_card_number: '1234' } },
          undefined,
          manager,
        ),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.processCustomFields(
          [{ type: CustomFieldType.CARD, inline_card: { card_number: '12345' } }],
          'app-1',
          manager,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(store.cards.size).toBe(1);
    });

    it('stores masked SMS cards with card_number NULL (no global unique lookup) and reuses the own one', async () => {
      const r1 = await service.resolvePrimaryModels(
        { card_data: { card_number: '8600 12** **** 3333' } },
        undefined,
        manager,
      );
      const created = store.cards.get(r1.card_id!);
      expect(created?.card_number).toBeNull();
      expect(created?.masked_number).toBe('860012******3333');

      // Boshqa arizada o'sha niqob alohida qator bo'ladi (global unikal emas)
      const r2 = await service.resolvePrimaryModels(
        { card_data: { card_number: '860012xxxxxx3333' } },
        undefined,
        manager,
      );
      expect(r2.card_id).not.toBe(r1.card_id);

      // Shu arizaning o'z kartasi qayta ishlatiladi
      store.applications.set('app-m', { id: 'app-m', card_id: r1.card_id });
      const r3 = await service.resolvePrimaryModels(
        { card_data: { card_number: '860012******3333' } },
        'app-m',
        manager,
      );
      expect(r3.card_id).toBe(r1.card_id);

      const transfer = await service.resolvePrimaryModels(
        { transfer_data: { amount: 1000, receiver_card_number: '8600****1234' } },
        undefined,
        manager,
      );
      expect(transfer.transfer_id).toBeTruthy();
    });

    it('re-saving an application whose existing card has 8 digits does not fail', async () => {
      store.cards.set('card-legacy', { id: 'card-legacy', card_number: '86001234' });
      store.applications.set('app-legacy', {
        id: 'app-legacy',
        card_id: 'card-legacy',
      });

      // card_id yuborilgan holat
      const withId = await service.resolvePrimaryModels(
        { card_id: 'card-legacy', card_data: { card_number: '8600 1234' } },
        'app-legacy',
        manager,
      );
      expect(withId.card_id).toBe('card-legacy');

      // card_id yuborilmagan, raqam o'zgarmagan holat
      const withoutId = await service.resolvePrimaryModels(
        { card_data: { card_number: '8600 1234' } },
        'app-legacy',
        manager,
      );
      expect(withoutId.card_id).toBe('card-legacy');

      // Raqam o'zgartirilgan va noto'g'ri bo'lsa rad etiladi
      await expect(
        service.resolvePrimaryModels(
          { card_data: { card_number: '8600 9999' } },
          'app-legacy',
          manager,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('does not reject unchanged legacy citizen passport/PINFL on re-save but rejects new bad ones', async () => {
      store.citizens.set('cit-old', {
        id: 'cit-old',
        full_name: 'Test Person',
        passport: 'AD338738',
        pinfl: '1234567890123',
      });
      const ok = await service.resolvePrimaryModels(
        {
          citizen_id: 'cit-old',
          citizen_data: { passport: 'AD338738', pinfl: '1234567890123', address: 'x' },
        },
        undefined,
        manager,
      );
      expect(ok.citizen_id).toBe('cit-old');

      await expect(
        service.resolvePrimaryModels(
          { citizen_id: 'cit-old', citizen_data: { passport: 'AD33873' } },
          undefined,
          manager,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('explicit status_id/status null in the update DTO does not wipe the stored status', async () => {
      store.applications.set('app-s', {
        id: 'app-s',
        status_id: 'st-1',
        status: 'JARAYONDA',
      });
      const resolved = await service.resolvePrimaryModels(
        { status_id: null, status: null } as never,
        'app-s',
        manager,
      );
      expect('status_id' in resolved).toBe(false);
    });

    it('rejects a DTO transfer_id owned by another application even without a card', async () => {
      store.transfers.set('tr-foreign', { id: 'tr-foreign', application_id: 'app-other' });
      store.transfers.set('tr-free', { id: 'tr-free', application_id: null });

      await expect(
        service.resolvePrimaryModels({ transfer_id: 'tr-foreign' }, 'app-mine', manager),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        service.resolvePrimaryModels({ transfer_id: 'tr-foreign' }, undefined, manager),
      ).rejects.toThrow(ForbiddenException);

      const free = await service.resolvePrimaryModels(
        { transfer_id: 'tr-free' },
        'app-mine',
        manager,
      );
      expect(free.transfer_id).toBe('tr-free');
    });

    describe('citizen name-only matching', () => {
      const existing = {
        id: 'cit-name',
        full_name: 'Курбонов Шахзод Тулкин угли',
        birth_date: '1990-01-02',
      } as Partial<Citizen>;
      let getMany: jest.Mock;
      let qbFactory: jest.Mock;

      beforeEach(() => {
        getMany = jest.fn().mockResolvedValue([existing]);
        const qb: Record<string, jest.Mock> = {};
        for (const k of ['where', 'andWhere', 'orderBy', 'take']) qb[k] = jest.fn(() => qb);
        qb.getMany = getMany;
        qbFactory = jest.fn(() => qb);
        (
          manager.getRepository(Citizen) as unknown as { createQueryBuilder: jest.Mock }
        ).createQueryBuilder = qbFactory;
        store.citizens.set('cit-name', existing);
      });

      const run = (inline: Record<string, unknown>) =>
        service.processCustomFields(
          [{ type: CustomFieldType.CITIZEN, inline_citizen: inline }],
          'app-1',
          manager,
        );

      it('links to the existing citizen when birth dates are equal (any word order/script)', async () => {
        await run({ full_name: 'Shahzod Kurbonov Tulkin ugli', birth_date: '1990-01-02' });
        expect(getMany).toHaveBeenCalled();
        expect(store.citizens.size).toBe(1);
      });

      it('never matches by name when the incoming birth date is missing', async () => {
        await run({ full_name: 'Kurbonov Shahzod Tulkin ugli' });
        expect(qbFactory).not.toHaveBeenCalled();
        expect(store.citizens.size).toBe(2);
      });

      it("does not name-match when only 2 real words remain after the patronymic suffix (Ali Valiyev o'g'li)", async () => {
        store.citizens.set('cit-valiyev', {
          id: 'cit-valiyev',
          full_name: 'Valiyev Ali',
          birth_date: '1990-01-02',
        });
        getMany.mockResolvedValue([store.citizens.get('cit-valiyev')]);
        await run({ full_name: "Ali Valiyev o'g'li", birth_date: '1990-01-02' });
        expect(qbFactory).not.toHaveBeenCalled();
        expect(store.citizens.size).toBe(3);
      });

      it('never matches by name when the stored birth date is missing', async () => {
        getMany.mockResolvedValue([{ ...existing, birth_date: null }]);
        await run({ full_name: 'Kurbonov Shahzod Tulkin ugli', birth_date: '1990-01-02' });
        expect(store.citizens.size).toBe(2);
      });

      it('picks the oldest candidate when several identical ones match', async () => {
        getMany.mockResolvedValue([existing, { ...existing, id: 'cit-name-2' }]);
        await run({ full_name: 'Kurbonov Shahzod Tulkin ugli', birth_date: '1990-01-02' });
        expect(store.citizens.size).toBe(1);
      });
    });

    it('links a new bank name with an existing MFO to the existing bank', async () => {
      const bankRepo = manager.getRepository(Bank) as unknown as { findOne: jest.Mock };
      bankRepo.findOne.mockImplementation(({ where }: { where: unknown }) =>
        !Array.isArray(where) && (where as { mfo?: string }).mfo === '00014'
          ? Promise.resolve({ id: 'bank-existing', name: 'Xalq banki', mfo: '00014' })
          : Promise.resolve(null),
      );

      const resolved = await service.resolvePrimaryModels(
        { card_data: { card_number: '8600 1111 2222 3333', bank_name: 'NBU', bank_mfo: '00014' } },
        undefined,
        manager,
      );

      expect(store.cards.get(resolved.card_id!)?.bank_id).toBe('bank-existing');
      expect(store.banks.size).toBe(0);
    });

    it('rejects malformed PINFL / passport / gender in citizen_data', async () => {
      for (const citizen_data of [
        { full_name: 'Test Person', pinfl: '123' },
        { full_name: 'Test Person', passport: 'A123' },
        { full_name: 'Test Person', gender: 'x' },
      ]) {
        await expect(
          service.resolvePrimaryModels({ citizen_data }, undefined, manager),
        ).rejects.toThrow(BadRequestException);
      }
    });
  });
});

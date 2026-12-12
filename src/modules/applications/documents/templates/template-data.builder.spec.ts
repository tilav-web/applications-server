import { ApplicationRepeatType } from '../../../../common/enums/appeal-classification.enum';
import { ApplicationDamageType } from '../../../../common/enums/damage-type.enum';
import type { Application } from '../../application.entity';
import type { Transfer } from '../../transfers/transfer.entity';
import { buildTemplateContext } from './template-data.builder';

describe('buildTemplateContext (Official Word Document Data Builder)', () => {
  it('sums primary transfer + extra transfers + custom_field transfers + UZS damages while deduplicating IDs and excluding transit & USD', () => {
    const primaryTr = {
      id: 'tr-1',
      amount: 2_000_000,
      currency: 'UZS',
      is_transit: false,
    } as Transfer;

    const app = {
      id: 'app-1',
      application_number: '2026-00101',
      transfer: primaryTr,
      custom_fields: [
        {
          id: 'cf-1',
          transfer: { id: 'tr-cf', amount: 5_000_000, currency: 'UZS', is_transit: false },
        },
      ],
      damages: [
        {
          id: 'dmg-1',
          damage_type: ApplicationDamageType.ONLINE_CREDIT,
          amount: 10_000_000,
          currency: 'UZS',
        },
        {
          id: 'dmg-usd',
          damage_type: ApplicationDamageType.ONLINE_CREDIT,
          amount: 500,
          currency: 'USD',
        },
      ],
    } as unknown as Application;

    const allTransfers = [
      primaryTr,
      { id: 'tr-2', amount: 8_000_000, currency: 'UZS', is_transit: false } as Transfer,
      { id: 'tr-transit', amount: 15_000_000, currency: 'UZS', is_transit: true } as Transfer,
      { id: 'tr-usd', amount: 1_000, currency: 'USD', is_transit: false } as Transfer,
    ];

    const ctx = buildTemplateContext(app, allTransfers, null, 'lotin');

    expect(ctx.total_amount.replace(/\s+/g, ' ')).toBe('25 000 000');
    expect(ctx.total_stolen_amount.replace(/\s+/g, ' ')).toBe('25 000 000');
    expect(ctx.total_amount_words.toLowerCase()).toContain('yigirma besh million');
  });

  it('computes non-zero total_amount for online-credit-only applications without card transfers (lotin & krill)', () => {
    const app = {
      id: 'app-credit',
      transfer: null,
      damages: [
        {
          id: 'dmg-1',
          damage_type: ApplicationDamageType.ONLINE_CREDIT,
          amount: 18_000_000,
          currency: 'UZS',
        },
      ],
    } as unknown as Application;

    const lotinCtx = buildTemplateContext(app, [], null, 'lotin');
    const krillCtx = buildTemplateContext(app, [], null, 'krill');

    expect(lotinCtx.total_amount.replace(/\s+/g, ' ')).toBe('18 000 000');
    expect(krillCtx.total_amount.replace(/\s+/g, ' ')).toBe('18 000 000');
    expect(krillCtx.total_amount_words).toContain('миллион');
  });

  it('prints masked cards (card_number NULL) from masked_number instead of blanks', () => {
    const masked = { id: 'c1', card_number: null, masked_number: '860012******1234' };
    const transfer = {
      id: 'tr-1',
      amount: 1000,
      currency: 'UZS',
      sender_card: masked,
      receiver_card: { id: 'c2', card_number: null, masked_number: '9860********5678' },
    } as unknown as Transfer;
    const app = { id: 'app-masked', card: masked, transfer } as unknown as Application;

    const ctx = buildTemplateContext(app, [transfer], null, 'lotin') as unknown as {
      transfers: Array<{ from_card: string; to_card: string }>;
      victim_card: { masked_number: string };
    };
    const json = JSON.stringify(ctx);
    expect(json).toContain('860012******1234');
    expect(json).toContain('9860********5678');
    expect(ctx.transfers[0].from_card).toBe('860012******1234');
    expect(ctx.transfers[0].to_card).toBe('9860********5678');
    expect(ctx.victim_card.masked_number).toBe('860012******1234');
  });

  it('falls back to primary foreign-currency transfer amount when no UZS loss exists, unless primary is transit', () => {
    const usdApp = {
      id: 'app-usd',
      transfer: { id: 'tr-usd', amount: 1_500, currency: 'USD', is_transit: false },
      damages: [],
    } as unknown as Application;
    expect(buildTemplateContext(usdApp, []).total_amount.replace(/\s+/g, ' ')).toBe('1 500');

    const transitOnlyApp = {
      id: 'app-transit-only',
      transfer: { id: 'tr-t', amount: 9_000_000, currency: 'UZS', is_transit: true },
      damages: [],
    } as unknown as Application;
    expect(buildTemplateContext(transitOnlyApp, []).total_amount).toBe('0');
  });

  it('normalizes Cyrillic DB values into Latin when script=lotin and populates universal record.*, occupation, workplace, and repeat fields', () => {
    const app = {
      id: 'app-rel-1',
      application_number: 'M-2026-777',
      date: new Date('2026-11-28T10:00:00Z'),
      repeat_type: ApplicationRepeatType.REPEAT,
      parent_application: {
        id: 'app-parent-1',
        application_number: 'M-2026-100',
        date: new Date('2026-10-05T10:00:00Z'),
      },
      district: { id: 'd-1', name: 'Қарши шаҳри' },
      crime: { id: 'c-1', article: '168-модда', title: 'Фирибгарлик' },
      crime_method: { id: 'cm-1', name: 'Зарарли АПК илова', group_name: 'АПК' },
      awareness_status: { id: 'aw-1', name: 'Хабардор бўлмаган' },
      source: { id: 's-1', name: '102 тизими' },
      workplace: { id: 'w-1', name: '15-мактаб' },
      work_position: 'Ўқитувчи',
      officer_notes: 'Такрорий мурожаат',
      citizen: {
        id: 'cit-1',
        full_name: 'Алиев Вали Каримович',
        phone_number: '+998901234567',
        district: { id: 'd-1', name: 'Қарши шаҳри' },
        neighborhood: { id: 'm-1', name: 'Наво МФЙ' },
        occupation: { id: 'occ-1', name: 'Педагог' },
      },
      damages: [
        {
          id: 'dmg-apk',
          damage_type: ApplicationDamageType.ONLINE_CREDIT,
          amount: 12_500_000,
          currency: 'UZS',
        },
      ],
    } as unknown as Application;

    const lotinCtx = buildTemplateContext(app, [], null, 'lotin');
    const record = lotinCtx.record as Record<string, string>;
    const appBlock = lotinCtx.application as Record<string, string>;

    expect(lotinCtx.crime_method).toContain('Zararli APK ilova');
    expect(lotinCtx.occupation).toContain('Pedagog');
    expect(lotinCtx.workplace).toContain('15-maktab');
    expect(lotinCtx.awareness_status).toContain('Xabardor');
    expect(appBlock.parent_number).toBe('M-2026-100');
    expect(record.entity_type).toBe('application');
    expect(record.number).toBe('M-2026-777');
    expect(record.district_name).toContain('Qarshi');
    expect(record.damage_amount.replace(/\s+/g, ' ')).toBe('12 500 000');

    const krillCtx = buildTemplateContext(app, [], null, 'krill');
    expect(krillCtx.crime_method).toBe('Зарарли АПК илова');
    expect((krillCtx.record as Record<string, string>).district_name).toBe('Қарши шаҳри');
  });
});

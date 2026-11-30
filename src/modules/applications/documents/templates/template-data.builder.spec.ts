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
      primaryTr, // duplicate of application.transfer -> counted once
      { id: 'tr-2', amount: 8_000_000, currency: 'UZS', is_transit: false } as Transfer,
      { id: 'tr-transit', amount: 15_000_000, currency: 'UZS', is_transit: true } as Transfer, // transit hop -> excluded!
      { id: 'tr-usd', amount: 1_000, currency: 'USD', is_transit: false } as Transfer, // USD -> excluded from UZS sum
    ];

    const ctx = buildTemplateContext(app, allTransfers, null, 'lotin');

    // 2M + 8M + 5M + 10M = 25,000,000 UZS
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
});

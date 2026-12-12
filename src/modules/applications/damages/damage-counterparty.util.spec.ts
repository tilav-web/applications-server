import { ApplicationDamageType } from '../../../common/enums/damage-type.enum';
import { pickDamageCounterparty } from './damage-counterparty.util';

describe('pickDamageCounterparty', () => {
  it('never returns both bank and provider', () => {
    for (const type of Object.values(ApplicationDamageType)) {
      const r = pickDamageCounterparty(type, 'bank-1', 'prov-1');
      expect(Boolean(r.bank_id) && Boolean(r.payment_provider_id)).toBe(false);
    }
  });

  it('prefers provider for installment/goods and bank for credit/cash', () => {
    expect(pickDamageCounterparty(ApplicationDamageType.INSTALLMENT, 'b', 'p')).toEqual({
      bank_id: null,
      payment_provider_id: 'p',
    });
    expect(pickDamageCounterparty(ApplicationDamageType.ONLINE_CREDIT, 'b', 'p')).toEqual({
      bank_id: 'b',
      payment_provider_id: null,
    });
  });

  it('keeps the single matched side untouched', () => {
    expect(pickDamageCounterparty(ApplicationDamageType.OTHER, null, 'p')).toEqual({
      bank_id: null,
      payment_provider_id: 'p',
    });
    expect(pickDamageCounterparty(ApplicationDamageType.OTHER, 'b', null)).toEqual({
      bank_id: 'b',
      payment_provider_id: null,
    });
  });
});

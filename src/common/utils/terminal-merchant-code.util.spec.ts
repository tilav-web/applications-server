import { normalizeTerminalMerchantCode } from './terminal-merchant-code.util';

describe('normalizeTerminalMerchantCode', () => {
  it('maps differently typed variants of the same code to one value', () => {
    expect(normalizeTerminalMerchantCode(' ab 1234 ')).toBe('AB1234');
    expect(normalizeTerminalMerchantCode('AB1234')).toBe('AB1234');
    expect(normalizeTerminalMerchantCode('ab-12_34')).toBe('AB-12_34');
  });

  it('strips unsupported characters and returns null for empty input', () => {
    expect(normalizeTerminalMerchantCode('90#51.00/21914')).toBe('90510021914');
    expect(normalizeTerminalMerchantCode('   ')).toBeNull();
    expect(normalizeTerminalMerchantCode(null)).toBeNull();
    expect(normalizeTerminalMerchantCode(undefined)).toBeNull();
  });

  it('caps the code at 64 characters (column length)', () => {
    expect(normalizeTerminalMerchantCode('A'.repeat(100))).toHaveLength(64);
  });
});

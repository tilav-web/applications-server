import {
  classifyCardInput,
  escapeLikePattern,
  getApostropheVariants,
  isPgUniqueViolation,
  isValidCardNumber,
  normalizeApostrophes,
  normalizeCardNumber,
  normalizePassport,
  normalizePinfl,
  normalizeUzPhone,
  validateCitizenIdentifiers,
} from './normalization.util';

describe('normalization.util', () => {
  it('normalizes passport numbers by stripping spaces/hyphens and uppercasing', () => {
    expect(normalizePassport(' ab 123-4567 ')).toBe('AB1234567');
    expect(normalizePassport('aa1234567')).toBe('AA1234567');
    expect(normalizePassport('   ')).toBeNull();
    expect(normalizePassport(null)).toBeNull();
  });

  it('normalizes PINFL to digits only', () => {
    expect(normalizePinfl('3 120595 123 0014')).toBe('31205951230014');
    expect(normalizePinfl('abc')).toBeNull();
    expect(normalizePinfl(undefined)).toBeNull();
  });

  it('normalizes Uzbekistan 9-digit and 12-digit phone numbers consistently', () => {
    expect(normalizeUzPhone('90 123-45-67')).toBe('998901234567');
    expect(normalizeUzPhone('+998 (90) 123 45 67')).toBe('998901234567');
    expect(normalizeUzPhone('+7 999 123 45 67')).toBe('79991234567');
    expect(normalizeUzPhone('')).toBeNull();
  });

  it('converts 10-digit local numbers starting with 0 to 998 format', () => {
    expect(normalizeUzPhone('0901234567')).toBe('998901234567');
    expect(normalizeUzPhone('0 90 123-45-67')).toBe('998901234567');
  });

  it('validates PINFL (14 digits), passport format and gender only when provided', () => {
    expect(validateCitizenIdentifiers({})).toBeNull();
    expect(
      validateCitizenIdentifiers({
        pinfl: '31205951230014',
        passport: 'ac 1234567',
        gender: 'Male',
      }),
    ).toBeNull();
    expect(validateCitizenIdentifiers({ pinfl: '1234' })).toContain('14');
    expect(validateCitizenIdentifiers({ passport: 'A1234567' })).toContain('Pasport');
    expect(validateCitizenIdentifiers({ passport: 'AC12345678' })).toContain('Pasport');
    expect(validateCitizenIdentifiers({ gender: 'other' })).toContain('Jinsi');
    expect(validateCitizenIdentifiers({ pinfl: '', passport: null, gender: '' })).toBeNull();
  });

  it('classifies card input: full, masked (6-15 visible digits), empty and invalid', () => {
    expect(classifyCardInput('8600 1234 5678 9012')).toEqual({
      kind: 'full',
      cardNumber: '8600123456789012',
    });
    expect(classifyCardInput('8600****1234')).toEqual({
      kind: 'masked',
      masked: '8600********1234',
    });
    expect(classifyCardInput('8600 12** **** 1234')).toEqual({
      kind: 'masked',
      masked: '860012******1234',
    });
    expect(classifyCardInput('860012xxxxxx1234').kind).toBe('masked');
    expect(classifyCardInput('   ').kind).toBe('empty');
    expect(classifyCardInput('8600 1234').kind).toBe('invalid');
    expect(classifyCardInput('8600 **** **** 1').kind).toBe('invalid');
    expect(classifyCardInput('****').kind).toBe('invalid');
    expect(classifyCardInput('86001234567890123').kind).toBe('invalid');
  });

  it('maps Cyrillic look-alike letters in passports and skips unchanged stored values', () => {
    expect(normalizePassport('\u0410E4724080')).toBe('AE4724080');
    expect(normalizePassport('\u0410\u0412 6606513')).toBe('AB6606513');
    expect(validateCitizenIdentifiers({ passport: '\u0410E4724080' })).toBeNull();
    expect(validateCitizenIdentifiers({ passport: 'AD338738' })).toContain('Pasport');
    expect(
      validateCitizenIdentifiers({ passport: 'AD338738' }, { passport: 'AD338738' }),
    ).toBeNull();
    expect(
      validateCitizenIdentifiers({ pinfl: '1234567890123' }, { pinfl: '1234567890123' }),
    ).toBeNull();
    expect(
      validateCitizenIdentifiers({ pinfl: '1234567890123' }, { pinfl: '31205951230014' }),
    ).toContain('14');
  });

  it('accepts only exactly 16 digit card numbers as real cards', () => {
    expect(isValidCardNumber('8600 1234-5678 9012')).toBe(true);
    expect(isValidCardNumber('8600 **** **** 9012')).toBe(false);
    expect(isValidCardNumber('8600xxxxxxxx9012')).toBe(false);
    expect(isValidCardNumber('86001234')).toBe(false);
    expect(isValidCardNumber('86001234567890123')).toBe(false);
    expect(isValidCardNumber('')).toBe(false);
    expect(isValidCardNumber(null)).toBe(false);
  });

  it('normalizes card numbers to digits only', () => {
    expect(normalizeCardNumber('8600 1234-5678 9012')).toBe('8600123456789012');
    expect(normalizeCardNumber('----')).toBeNull();
  });

  it('escapes LIKE/ILIKE wildcard characters safely', () => {
    expect(escapeLikePattern('100%_test\\path')).toBe('100\\%\\_test\\\\path');
  });

  it('detects PostgreSQL unique_violation error code 23505', () => {
    expect(isPgUniqueViolation({ code: '23505' })).toBe(true);
    expect(isPgUniqueViolation({ driverError: { code: '23505' } })).toBe(true);
    expect(isPgUniqueViolation({ code: '22P02' })).toBe(false);
    expect(isPgUniqueViolation(null)).toBe(false);
  });

  it('normalizes Uzbek apostrophe variants (ʻ, ʼ, ‘, ’, `) to canonical ASCII apostrophe and generates lookup variants', () => {
    expect(normalizeApostrophes('G‘uzor tumani Oʻzbekiston ko`chasi')).toBe(
      "G'uzor tumani O'zbekiston ko'chasi",
    );
    const variants = getApostropheVariants('G‘uzor tumani');
    expect(variants).toContain("G'uzor tumani");
    expect(variants).toContain('G‘uzor tumani');
    expect(variants).toContain('Gʻuzor tumani');
    expect(getApostropheVariants('Qarshi shahri')).toEqual(['Qarshi shahri']);
  });
});

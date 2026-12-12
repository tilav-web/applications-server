import { parseLocaleAmount } from './amount-parse.util';

describe('parseLocaleAmount', () => {
  it.each([
    ['1 500 000,00', 1500000],
    ['1.500.000', 1500000],
    ['1,500,000', 1500000],
    ["500 000 so'm", 500000],
    ['500 000 сўм', 500000],
    ['500000 UZS', 500000],
    ['1 500 000', 1500000],
    ["1'500'000", 1500000],
    ['1 500 000.50', 1500000.5],
    ['1.500.000,5', 1500000.5],
    ['1,500.75', 1500.75],
    ['2.5', 2.5],
    ['150', 150],
    ['1,5 mln', 1500000],
    ['2 млн', 2000000],
    ['300 ming', 300000],
    ['300 тыс', 300000],
    ['$100', 100],
    ['0', 0],
  ])('%s -> %s', (raw, expected) => {
    expect(parseLocaleAmount(raw)).toBe(expected);
  });

  it('numbers pass through', () => {
    expect(parseLocaleAmount(12345.5)).toBe(12345.5);
    expect(parseLocaleAmount(-1)).toBeNull();
    expect(parseLocaleAmount(NaN)).toBeNull();
  });

  it.each([
    null,
    undefined,
    '',
    '   ',
    'abc',
    'mln',
    '-5',
    '12abc34',
    '1.500.00',
    '1,500,50',
    '1..',
    ',',
    "so'm",
  ])('%p -> null', (raw) => {
    expect(parseLocaleAmount(raw as string)).toBeNull();
  });
});

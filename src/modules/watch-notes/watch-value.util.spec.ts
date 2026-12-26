import { normalizeWatchValue } from './watch-value.util';

describe('normalizeWatchValue', () => {
  it.each([
    ['card_number', '8600 0000 0000 1234', '8600000000001234'],
    ['card_number', '8600 00** **** 1234', '860000******1234'],
    ['phone_number', '90 000 11 22', '998900001122'],
    ['whatsapp_number', '+998 90 000-11-22', '998900001122'],
    ['pinfl', '30000 000000 000', '30000000000000'],
    ['passport', 'aa 0000001', 'AA0000001'],
    ['telegram_username', 'https://t.me/Namuna_Savdo?x=1', 'namuna_savdo'],
    ['telegram_id', '123456', '123456'],
    ['ip_address', '10.0.0.1', '10.0.0.1'],
    ['car_plate', '70 a 000 aa', '70A000AA'],
    ['website_domain', 'https://www.Namuna.uz/', 'namuna.uz'],
  ])('%s: %s -> %s', (type, raw, value) => {
    expect(normalizeWatchValue(type, raw)).toEqual({ ok: true, value });
  });

  it.each([
    ['card_number', '8600 1234'],
    ['phone_number', '123'],
    ['pinfl', '123'],
    ['passport', 'A'],
    ['ip_address', '10.0.0.999'],
    ['telegram_username', '@a'],
    ['email', '  '],
  ])('%s: %s rad etiladi', (type, raw) => {
    expect(normalizeWatchValue(type, raw).ok).toBe(false);
  });
});

import { isIP } from 'node:net';

import { classifyCardInput, normalizePassport } from '../../common/utils/normalization.util';
import {
  isCardLikeFieldKey,
  isPhoneLikeFieldKey,
  normalizeIdentifierValue,
  normalizePhoneDigits,
} from '../intelligence/utils/identifier-normalizer.util';

export type WatchValueResult = { ok: true; value: string } | { ok: false; error: string };

const fail = (error: string): WatchValueResult => ({ ok: false, error });
const done = (value: string): WatchValueResult => ({ ok: true, value });

/** Izni bazadagi asosiy jadvallar bilan solishtirsa bo'ladigan ko'rinishga keltiradi. */
export function normalizeWatchValue(type: string, raw: string): WatchValueResult {
  const text = raw.trim();
  if (!text) return fail('Qiymat bo‘sh');

  if (isCardLikeFieldKey(type)) {
    const card = classifyCardInput(text);
    if (card.kind === 'full') return done(card.cardNumber!);
    if (card.kind === 'masked') return done(card.masked!);
    return fail('Karta raqami 16 ta raqam bo‘lishi kerak (yashirin qismi * bilan)');
  }
  if (isPhoneLikeFieldKey(type)) {
    const digits = normalizePhoneDigits(text);
    return digits.length >= 7 ? done(digits) : fail('Telefon raqami to‘liq emas');
  }
  if (type === 'pinfl') {
    const digits = text.replace(/[\s-]+/g, '');
    return /^\d{14}$/.test(digits) ? done(digits) : fail('JSHSHIR 14 ta raqam bo‘lishi kerak');
  }
  if (type === 'passport') {
    const doc = normalizePassport(text) ?? '';
    return /^[A-Z0-9]{6,20}$/.test(doc) ? done(doc) : fail('Pasport raqami noto‘g‘ri');
  }
  const value = normalizeIdentifierValue(type, text);
  if (type === 'ip_address' && !isIP(value)) return fail('IP manzil noto‘g‘ri');
  if (value.length < 3) return fail('Qiymat juda qisqa');
  return done(value);
}

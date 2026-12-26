import { isIP } from 'node:net';

import { maskCardNumberForAlert } from '../../common/utils/district-scope.util';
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

const TELEGRAM_HANDLE_TYPES = ['telegram_username', 'telegram_bot', 'telegram_channel'];

/** Bir xil narsaning turlicha nomlangan turlari (telefon / WhatsApp, Telegram profil / kanal) bitta sinf */
export function traceClass(type: string): string {
  if (isPhoneLikeFieldKey(type)) return 'phone';
  if (isCardLikeFieldKey(type)) return 'card';
  return TELEGRAM_HANDLE_TYPES.includes(type) ? 'telegram' : type;
}

/** `digital_identifiers.type` da shu izga teng turlar */
export function identifierTypesOf(type: string): string[] {
  return TELEGRAM_HANDLE_TYPES.includes(type) ? TELEGRAM_HANDLE_TYPES : [type];
}

/** Yashirin raqamli karta bilan aniq solishtirib bo'lmaydi */
export const isComparable = (value: string): boolean => !value.includes('*');

export interface RawTrace {
  type: string;
  value: string;
}

/** Aniqlangan jinoyatning ashyoviy dalili qaysi iz ekani (IntelligenceSyncService bilan bir xil qoida) */
export function evidenceTrace(evidenceType: string, value: string): RawTrace | null {
  switch (evidenceType) {
    case 'BANK_CARD':
      return { type: 'card_number', value };
    case 'CRYPTO_WALLET':
      return { type: 'crypto_wallet', value };
    case 'PHONE':
    case 'SIM_CARD': {
      const digits = value.replace(/\D/g, '');
      const isImei = digits.length === 15 && !digits.startsWith('998');
      return isImei ? { type: 'imei', value: digits } : { type: 'phone_number', value };
    }
    default:
      return null;
  }
}

export function sourceUrlTrace(url: string): RawTrace {
  const lower = url.toLowerCase();
  if (lower.includes('t.me/') || lower.includes('telegram') || url.startsWith('@')) {
    return { type: 'telegram_channel', value: url };
  }
  if (lower.includes('instagram.com')) return { type: 'instagram_username', value: url };
  if (lower.includes('tiktok.com')) return { type: 'tiktok_username', value: url };
  return { type: 'website_domain', value: url };
}

/** Xabarda (Telegram tashqi xizmat) karta va hujjat raqamlari to'liq ko'rinmaydi */
export function maskTrace(type: string, value: string): string {
  if (traceClass(type) === 'card') return maskCardNumberForAlert(value);
  if (type === 'pinfl' || type === 'passport' || type === 'bank_account') {
    return `••••${value.replace(/\s+/g, '').slice(-4)}`;
  }
  return value;
}

/** Erkin matn ichidagi karta / JSHSHIR kabi uzun raqamlarni niqoblash */
export function maskLongNumbers(text: string): string {
  return text.replace(/\d(?:[ -]?\d){13,19}/g, (n) => `••••${n.replace(/\D/g, '').slice(-4)}`);
}

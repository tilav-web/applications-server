/**
 * Yagona master ob'ektlar (fuqaro, karta, telefon, pasport, JSHSHIR) uchun
 * barcha servis va entity hook'larida bir xil normalizatsiya qoidalari.
 */

/**
 * Fuqaro F.I.SH. ni yagona toza formatga keltirish.
 * `full_name` berilgan bo'lsa uni ishlatadi; aks holda eski formatdagi
 * `last_name`, `first_name`, `middle_name` bo'laklarini birlashtirib beradi.
 */
export function normalizeCitizenFullName(
  input?:
    | string
    | {
        full_name?: string | null;
        last_name?: string | null;
        first_name?: string | null;
        middle_name?: string | null;
      }
    | null,
): string | null {
  if (!input) return null;
  const raw =
    typeof input === 'string'
      ? input
      : input.full_name?.trim() ||
        [input.last_name, input.first_name, input.middle_name]
          .map((p) => (p || '').trim())
          .filter(Boolean)
          .join(' ');
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  return cleaned.length > 0 ? cleaned.slice(0, 255) : null;
}

/**
 * Yagona `full_name` satridan familiya, ism va otasining ismini ajratib olish
 * (faqat Word shablonlar va orqaga moslik uchun).
 */
export function splitFullNameParts(fullName?: string | null): {
  last_name: string;
  first_name: string;
  middle_name: string;
} {
  const cleaned = (fullName || '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return { last_name: '', first_name: '', middle_name: '' };
  const parts = cleaned.split(' ');
  if (parts.length === 1) {
    return { last_name: parts[0], first_name: '', middle_name: '' };
  }
  if (parts.length === 2) {
    return { last_name: parts[0], first_name: parts[1], middle_name: '' };
  }
  return {
    last_name: parts[0],
    first_name: parts[1],
    middle_name: parts.slice(2).join(' '),
  };
}

/**
 * Pasport seriya va raqami: bo'shliqlar va chiziqchalarsiz, KATTA harflarda (masalan: "AB1234567").
 */
const CYRILLIC_LOOKALIKES: Record<string, string> = {
  '\u0410': 'A',
  '\u0412': 'B',
  '\u0421': 'C',
  '\u0415': 'E',
  '\u041A': 'K',
  '\u041C': 'M',
  '\u041D': 'H',
  '\u041E': 'O',
  '\u0420': 'P',
  '\u0422': 'T',
  '\u0425': 'X',
};

/** Kirill harflarning lotinga o'xshash juftlarini (А В С Е К М Н О Р Т Х) lotinga o'giradi. */
export function mapCyrillicLookalikes(value: string): string {
  return value.replace(
    /[\u0410\u0412\u0421\u0415\u041A\u041C\u041D\u041E\u0420\u0422\u0425]/g,
    (ch) => CYRILLIC_LOOKALIKES[ch] ?? ch,
  );
}

export function normalizePassport(value?: string | null): string | null {
  if (!value) return null;
  const cleaned = mapCyrillicLookalikes(value.replace(/[\s-]+/g, '').toUpperCase());
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * JSHSHIR (PINFL): faqat raqamlar (14 xonali).
 */
export function normalizePinfl(value?: string | null): string | null {
  if (!value) return null;
  const cleaned = value.replace(/\D/g, '');
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * O'zbekiston telefon raqami: faqat raqamlar, '+' siz;
 * 9 xonali lokal raqam (masalan 901234567) avtomatik 998 bilan to'ldiriladi -> 998901234567.
 */
export function normalizeUzPhone(value?: string | null): string | null {
  if (!value) return null;
  let cleaned = value.replace(/\D/g, '');
  if (!cleaned) return null;
  if (cleaned.length === 9) {
    cleaned = `998${cleaned}`;
  } else if (cleaned.length === 10 && cleaned.startsWith('0')) {
    // 0901234567 -> 998901234567
    cleaned = `998${cleaned.slice(1)}`;
  }
  return cleaned.slice(0, 20);
}

/**
 * Plastik karta raqami: faqat raqamlar (bo'shliq va chiziqchalarsiz).
 */
export function normalizeCardNumber(value?: string | null): string | null {
  if (!value) return null;
  const cleaned = value.replace(/\D/g, '');
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * Karta raqami haqiqiy (to'liq) bo'lishi uchun tozalangandan keyin aynan 16 ta raqam bo'lishi shart.
 * Yashirin/qisman (`8600 **** **** 1234`) qiymatlar haqiqiy karta hisoblanmaydi.
 */
export function isValidCardNumber(value?: string | null): boolean {
  if (!value) return false;
  if (/[*xX\u0445\u0425]/.test(value)) return false;
  return /^\d{16}$/.test(value.replace(/\D/g, ''));
}

export type CardInputKind = 'empty' | 'full' | 'masked' | 'invalid';

export interface CardInputClassification {
  kind: CardInputKind;
  /** kind === 'full': 16 xonali toza raqam */
  cardNumber?: string;
  /** kind === 'masked': 16 belgili normallashtirilgan niqob (masalan 860012******1234) */
  masked?: string;
}

const CARD_MASK_CHARS = /[*xX\u0445\u0425\u2022]/;

/**
 * Karta kiritishini tasniflash:
 * - 16 raqam -> 'full' (card_number bo'yicha find-or-create)
 * - niqoblangan (*, x, х) va 6..15 ta ko'rinadigan raqam -> 'masked' (card_number NULL, masked_number)
 * - bo'sh -> 'empty'; qolgan hammasi 'invalid'.
 */
export function classifyCardInput(value?: string | null): CardInputClassification {
  const raw = (value ?? '').trim();
  if (!raw) return { kind: 'empty' };
  if (!CARD_MASK_CHARS.test(raw)) {
    const digits = raw.replace(/\D/g, '');
    return digits.length === 16 ? { kind: 'full', cardNumber: digits } : { kind: 'invalid' };
  }
  const compact = raw.replace(/[\s-]+/g, '').replace(/[xX\u0445\u0425\u2022]/g, '*');
  if (/[^\d*]/.test(compact)) return { kind: 'invalid' };
  const visible = compact.replace(/\D/g, '').length;
  if (visible < 6 || visible > 15) return { kind: 'invalid' };
  const m = /^(\d*)\*+(\d*)$/.exec(compact);
  if (m) {
    return { kind: 'masked', masked: `${m[1]}${'*'.repeat(16 - visible)}${m[2]}` };
  }
  if (compact.length === 16) return { kind: 'masked', masked: compact };
  return { kind: 'invalid' };
}

export const CARD_NUMBER_16_MESSAGE = "Karta raqami 16 ta raqamdan iborat bo'lishi kerak";

/**
 * Fuqaro identifikatorlarini (faqat berilgan bo'lsa) tekshiradi: JSHSHIR — aynan 14 ta raqam,
 * pasport — 2 ta lotin harf + 7 ta raqam, jins — 'male' | 'female'.
 * Birinchi topilgan xato matnini (yoki `null`) qaytaradi.
 */
export function validateCitizenIdentifiers(
  data: {
    passport?: unknown;
    pinfl?: unknown;
    gender?: unknown;
  },
  stored?: { passport?: string | null; pinfl?: string | null } | null,
): string | null {
  // Bazadagi (eski) qiymat o'zgarmagan bo'lsa qayta saqlashda rad etilmaydi
  if (typeof data.pinfl === 'string' && data.pinfl.trim()) {
    const same =
      Boolean(stored?.pinfl) && normalizePinfl(data.pinfl) === normalizePinfl(stored?.pinfl);
    if (!same && !/^\d{14}$/.test(data.pinfl.replace(/[\s-]+/g, ''))) {
      return "JShShIR (PINFL) 14 ta raqam bo'lishi kerak";
    }
  }
  if (typeof data.passport === 'string' && data.passport.trim()) {
    const same =
      Boolean(stored?.passport) &&
      normalizePassport(data.passport) === normalizePassport(stored?.passport);
    if (!same && !/^[A-Z]{2}\d{7}$/.test(normalizePassport(data.passport) || '')) {
      return "Pasport formati to'g'ri emas (masalan: AC1234567)";
    }
  }
  if (typeof data.gender === 'string' && data.gender.trim()) {
    const g = data.gender.trim().toLowerCase();
    if (g !== 'male' && g !== 'female') {
      return "Jinsi faqat 'male' yoki 'female' bo'lishi mumkin";
    }
  }
  return null;
}

/**
 * O'zbek lotin yozuvidagi turli tutuq belgisi va apostroflarni (‘, ’, ʻ, ʼ, `, ´)
 * yagona standart ASCII apostrofga (') keltirish.
 */
export function normalizeApostrophes(value: string): string {
  return value.replace(/[\u2018\u2019\u02BB\u02BC\u0060\u00B4]/g, "'");
}

/**
 * Qidiruvda ASCII (') va tipografik (‘) apostrof variantlarini qaytaradi.
 */
export function getApostropheVariants(value: string): string[] {
  const ascii = normalizeApostrophes(value).trim();
  if (!ascii) return [];
  if (!ascii.includes("'")) return [ascii];
  return [
    ascii,
    ascii.replace(/'/g, '\u2018'),
    ascii.replace(/'/g, '\u2019'),
    ascii.replace(/'/g, '\u02BB'),
    ascii.replace(/'/g, '\u02BC'),
  ];
}

/**
 * PostgreSQL LIKE / ILIKE qidiruvlarida wildcard belgilarni (`%`, `_`, `\`) zararsizlantirish.
 */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * PostgreSQL unique_violation (23505) xatoligini aniqlash.
 */
export function isPgUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; driverError?: { code?: string } };
  return e.code === '23505' || e.driverError?.code === '23505';
}

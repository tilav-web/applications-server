/**
 * Fayldan o'qilgan qiymatlarni tanish va normallashtirish (Excel va PDF o'quvchilari uchun umumiy).
 * Sof funksiyalar — DB va Nest'ga bog'liq emas.
 */

const TASHKENT_OFFSET = '+05:00';

export type FlowValueKind = 'card' | 'amount' | 'datetime' | 'code' | 'text' | 'empty';

/** `'5614…'` kabi apostrof/qo'shtirnoq bilan saqlangan matnlarni tozalash */
export function cleanRaw(raw: string | null | undefined): string {
  if (raw === null || raw === undefined) return '';
  return String(raw)
    .replace(/^[\s'"`]+|[\s'"`]+$/g, '')
    .replace(/[\u00A0\u202F]/g, ' ')
    .trim();
}

export function digitsOnly(raw: string): string {
  return raw.replace(/\D/g, '');
}

export function isCardLike(raw: string): boolean {
  const c = cleanRaw(raw);
  return /^[\d\s-]+$/.test(c) && digitsOnly(c).length === 16;
}

/** Luhn nazorat raqami (karta raqamidagi OCR/qo'lda kiritish xatolarini ushlaydi) */
export function luhnValid(card: string): boolean {
  const d = digitsOnly(card);
  if (d.length < 12) return false;
  let sum = 0;
  let dbl = false;
  for (let i = d.length - 1; i >= 0; i--) {
    let n = d.charCodeAt(i) - 48;
    if (dbl) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

const DATETIME_ISO = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/;
const DATETIME_DMY = /^(\d{2})[./](\d{2})[./](\d{4})[,\s]*(\d{1,2}):(\d{2})(?::(\d{2}))?$/;

export interface ParsedDateTime {
  iso: string;
  precision: 'second' | 'minute';
}

function pad(n: number | string): string {
  return String(n).padStart(2, '0');
}

function buildIso(
  y: string,
  mo: string,
  d: string,
  h: string,
  mi: string,
  s?: string,
): ParsedDateTime | null {
  const yy = Number(y);
  const mm = Number(mo);
  const dd = Number(d);
  const hh = Number(h);
  const mn = Number(mi);
  const ss = s !== undefined ? Number(s) : 0;
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31 || hh > 23 || mn > 59 || ss > 59) return null;
  if (yy < 2000 || yy > 2100) return null;
  const check = new Date(Date.UTC(yy, mm - 1, dd));
  if (check.getUTCDate() !== dd) return null;
  return {
    iso: `${yy}-${pad(mm)}-${pad(dd)}T${pad(hh)}:${pad(mn)}:${pad(ss)}${TASHKENT_OFFSET}`,
    precision: s !== undefined ? 'second' : 'minute',
  };
}

/** `2026-11-08 15:54:53`, `08.11.2026 15:54`, `08.11.202615:54`, `10/11/2026, 13:59` */
export function parseDateTime(raw: string): ParsedDateTime | null {
  const c = cleanRaw(raw);
  if (!c) return null;
  let m = DATETIME_ISO.exec(c);
  if (m) return buildIso(m[1], m[2], m[3], m[4], m[5], m[6]);
  m = DATETIME_DMY.exec(c);
  if (m) return buildIso(m[3], m[2], m[1], m[4], m[5], m[6]);
  return null;
}

/** Excel Date qiymati (devor soati UTC sifatida kodlangan) → Toshkent ISO */
export function excelDateToIso(d: Date): ParsedDateTime | null {
  if (Number.isNaN(d.getTime())) return null;
  return buildIso(
    String(d.getUTCFullYear()),
    String(d.getUTCMonth() + 1),
    String(d.getUTCDate()),
    String(d.getUTCHours()),
    String(d.getUTCMinutes()),
    String(d.getUTCSeconds()),
  );
}

/** Summa ko'rinishi: ajratgichli (`2 758 000,00`), kasr qismli yoki valyuta belgili bo'lishi shart */
const AMOUNT_RE =
  /^-?\d{1,3}(?:[ .,]\d{3})*(?:[.,]\d{1,2})?(?:\s*(?:сум|so['ʻ’]?m|uzs|sum))?$|^-?\d+[.,]\d{1,2}(?:\s*(?:сум|so['ʻ’]?m|uzs|sum))?$|^-?\d+\s*(?:сум|so['ʻ’]?m|uzs|sum)$/i;

export function looksLikeAmount(raw: string, isNumericCell = false): boolean {
  if (isNumericCell) return true;
  const c = cleanRaw(raw);
  if (!c || !/\d/.test(c)) return false;
  // Ajratgichsiz sof raqam (terminal/merchant ID) summa emas
  if (/^\d+$/.test(c)) return false;
  return AMOUNT_RE.test(c);
}

export function parseAmount(raw: string): number | null {
  let c = cleanRaw(raw)
    .replace(/(сум|so['ʻ’]?m|uzs|sum)$/i, '')
    .replace(/\s+/g, '');
  if (!c) return null;
  const lastComma = c.lastIndexOf(',');
  const lastDot = c.lastIndexOf('.');
  const decimalSep = lastComma > lastDot ? ',' : lastDot > lastComma ? '.' : null;
  if (decimalSep) {
    const idx = c.lastIndexOf(decimalSep);
    const fraction = c.slice(idx + 1);
    if (fraction.length <= 2) {
      c = c.slice(0, idx).replace(/[.,]/g, '') + '.' + fraction;
    } else {
      c = c.replace(/[.,]/g, '');
    }
  }
  const n = Number(c);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

/** Terminal / merchant ID: bo'sh joysiz harf-raqam */
export function looksLikeCode(raw: string): boolean {
  const c = cleanRaw(raw);
  return /^[0-9A-Za-z]{4,24}$/.test(c) && /\d/.test(c) && !isCardLike(c);
}

export function classifyValue(
  raw: string,
  opts?: { numeric?: boolean; date?: boolean },
): FlowValueKind {
  const c = cleanRaw(raw);
  if (!c) return 'empty';
  if (opts?.date) return 'datetime';
  if (isCardLike(c)) return 'card';
  if (parseDateTime(c)) return 'datetime';
  if (looksLikeAmount(c, opts?.numeric)) return 'amount';
  if (looksLikeCode(c)) return 'code';
  return 'text';
}

const CASH_RE = /(налич|банкомат|bankomat|naqd|cash|atm\b|снятия)/i;
const PAYMENT_RE = /(^tulov$|^to['ʻ’]?lov$|cross\s*pay|оплата|^payment$|xarid|покупка)/i;

/** Zanjir oxiridagi belgini tanish: bankomat / to'lov / erkin izoh */
export function classifyTerminalMarker(raw: string): 'CASH' | 'PLATFORM' | 'NOTE' | null {
  const c = cleanRaw(raw);
  if (!c) return null;
  if (CASH_RE.test(c)) return 'CASH';
  if (PAYMENT_RE.test(c)) return 'PLATFORM';
  return 'NOTE';
}

/**
 * Qabul qiluvchi karta yo'q qatorda tavsif bo'yicha xizmat turini aniqlash:
 * kripto-birja/hamyon (Ucoin, Binance, USDT, "WALLET" …) yoki to'lov/merchant xizmati.
 */
const CRYPTO_RE =
  /(ucoin|wallet|binance|bybit|\bokx\b|\bhtx\b|huobi|kucoin|\bmexc\b|bitget|gate\.?io|usdt|tether|crypto|kripto|крипто|bitcoin|\bbtc\b|trc-?20|\bcoin\b|exchange|обмен)/i;

export function classifyServiceTarget(description: string | null): 'CRYPTO' | 'PLATFORM' | null {
  const c = cleanRaw(description);
  if (!c) return null;
  if (CRYPTO_RE.test(c)) return 'CRYPTO';
  return 'PLATFORM';
}

/** Merchant tavsifidan to'lov ilovasini taxmin qilish ("ALIF UZ U2U 075" → Alif) */
const PROVIDER_PATTERNS: Array<[RegExp, string]> = [
  [/\balif\b/i, 'Alif'],
  [/\bpayme\b/i, 'Payme'],
  [/\bclick\b/i, 'Click'],
  [/\bpaynet\b/i, 'Paynet'],
  [/\buzum\b/i, 'Uzum'],
  [/\bxazna\b/i, 'Xazna'],
  [/\banor\b|\banb\b/i, 'Anorbank'],
  [/\bucoin\b/i, 'Ucoin'],
  [/\bapelsin\b/i, 'Apelsin'],
  [/\bbeepul\b/i, 'Beepul'],
  [/\boson\b/i, 'Oson'],
  [/\bmunis\b/i, 'Munis'],
];

export function guessProvider(description: string | null): string | null {
  if (!description) return null;
  for (const [re, name] of PROVIDER_PATTERNS) {
    if (re.test(description)) return name;
  }
  return null;
}

/** FIO dagi "None" qoldiqlari va ortiqcha bo'shliqlarni tozalash */
export function cleanPersonName(raw: string | null | undefined): string | null {
  const c = cleanRaw(raw)
    .replace(/\bNone\b/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return c.length >= 2 ? c : null;
}

export function cleanPinfl(raw: string | null | undefined): string | null {
  const d = digitsOnly(cleanRaw(raw));
  return d.length > 0 ? d : null;
}

export function cleanPhone(raw: string | null | undefined): string | null {
  let d = digitsOnly(cleanRaw(raw));
  if (!d) return null;
  if (d.length === 9) d = `998${d}`;
  return d.length >= 9 ? d : null;
}

/** 1-indeksli ustun raqamini harfga (`1` → `A`, `27` → `AA`) */
export function colLetter(col: number): string {
  let s = '';
  let n = col;
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export function cellAddress(row: number, col: number): string {
  return `${colLetter(col)}${row}`;
}

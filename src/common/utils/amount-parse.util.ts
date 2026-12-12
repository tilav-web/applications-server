/**
 * Lokalga mos summa parseri (UZ/RU/EN formatlari).
 *
 * - Valyuta so'zlari/belgilari olib tashlanadi: so'm, сўм, сум, sum, uzs, руб, $, usd, eur ...
 * - Bo'shliq / nbsp / apostrof / pastki chiziq minglik ajratgich.
 * - Oxirgi `,` yoki `.` dan keyin aynan 1-2 ta raqam bo'lsa - kasr ajratgich; qolgan `,` `.` minglik.
 * - Ko'paytirgichlar: mln/million/млн, ming/тыс/ming, mlrd/млрд/milliard.
 * - O'qib bo'lmasa `null`.
 */

const MULTIPLIERS: Array<[RegExp, number]> = [
  [/(mlrd|milliard|млрд|миллиард)\.?$/i, 1_000_000_000],
  [/(mln|million|млн|миллион)\.?$/i, 1_000_000],
  [/(ming|тыс|минг|мин)\.?$/i, 1_000],
];

const CURRENCY_WORDS =
  /(so['‘’ʻʼ`´]?m|sum|som|uzs|сўм|сум|ум|руб(?:лей|\.)?|rub|usd|eur|dollar|доллар|\$|€|₽)/giu;

export function parseLocaleAmount(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) && raw >= 0 ? raw : null;

  let s = String(raw).toLowerCase().trim();
  if (!s) return null;

  s = s.replace(CURRENCY_WORDS, ' ').replace(/\s+/g, ' ').trim();

  let mult = 1;
  for (const [re, m] of MULTIPLIERS) {
    if (re.test(s)) {
      s = s.replace(re, '').trim();
      mult = m;
      break;
    }
  }
  if (!s) return null;

  // Minglik ajratgichlar: bo'shliq, nbsp, ingichka bo'shliq, apostrof, pastki chiziq
  s = s.replace(/[\s\u00a0\u202f\u2009'‘’ʻʼ`_]/g, '');
  if (!/^\d[\d.,]*$/.test(s) && !/^[.,]\d+$/.test(s)) return null;

  if (/[.,]{2}|[.,]$/.test(s)) return null;
  let intPart = s;
  let fracPart = '';
  const m = /^(.*)([.,])(\d{1,2})$/.exec(s);
  // Oxirgi ajratgich kasr bo'lishi uchun: undan keyin 1-2 raqam va xuddi shu belgi boshqa uchramasligi kerak
  // ("1.500.00" - ikkita nuqta: minglik deb qaraladi).
  if (m) {
    // "1.500.00": kasr ajratgichi bilan bir xil belgi oldin ham uchrasa - noaniq, o'qilmaydi
    if (m[1].includes(m[2])) return null;
    intPart = m[1];
    fracPart = m[3];
  }
  intPart = intPart.replace(/[.,]/g, '');
  if (!intPart && !fracPart) return null;
  const num = Number(`${intPart || '0'}${fracPart ? `.${fracPart}` : ''}`);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num * mult * 100) / 100;
}

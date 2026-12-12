import { escapeLikePattern } from './normalization.util';

const CYR_SINGLE_TRANSLATE: Record<string, string> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  е: 'e',
  ж: 'j',
  з: 'z',
  и: 'i',
  й: 'y',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'x',
  ҳ: 'x',
  қ: 'q',
  э: 'e',
  ы: 'i',
};

/**
 * PostgreSQL `uz_search_norm(text)` IMMUTABLE funksiyasi bilan 1:1 bir xil
 * ikki alifboli (Kirill <-> Lotin) yumshoq o'zbekcha qidiruv normalizatsiyasi:
 * - Barcha kirill harf va digraflarni lotinga o'giradi (`ш/щ->sh`, `ч->ch`, `ё->yo`, `ю->yu`, `я->ya`, `ц->ts`, `ў->o`, `ғ->g`)
 * - Barcha apostrof turlarini (`'`, `‘`, `’`, `ʻ`, `ʼ`, `` ` ``, `´`) va `ъ/ь` ni olib tashlaydi
 * - So'z boshidagi `ye` -> `e` (`Ешонқудуқ` == `Yeshonquduq` == `Eshonquduq`)
 * - `sh`/`ch` digraflarini buzmagan holda `h` -> `x` (`Hasanov` == `Xasanov` == `Ҳасанов` == `Хасанов`)
 */
export function normalizeForDualScriptSearch(input: string | null | undefined): string {
  if (!input) return '';

  let s = input.toLowerCase();

  // 1) Ko'p harfli kirill digraflar va o'zbek maxsus harflari
  s = s
    .replace(/ш/g, 'sh')
    .replace(/щ/g, 'sh')
    .replace(/ч/g, 'ch')
    .replace(/ё/g, 'yo')
    .replace(/ю/g, 'yu')
    .replace(/я/g, 'ya')
    .replace(/ц/g, 'ts')
    .replace(/ў/g, 'o')
    .replace(/ғ/g, 'g');

  // 2) Bir harfli kirill -> lotin
  let translated = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    translated += CYR_SINGLE_TRANSLATE[ch] ?? ch;
  }
  s = translated;

  // 3) Yumshatish/ayirish belgilari va barcha apostrof turlarini olib tashlash
  s = s.replace(/[ъь'‘’ʻʼ`´]/g, '');

  // 4) So'z boshidagi "ye" -> "e"
  s = s.replace(/(^|[^a-z])ye/g, '$1e');

  // 5) sh va ch digraflarini himoyalab qolgan h -> x
  s = s
    .replace(/sh/g, '\u0001')
    .replace(/ch/g, '\u0002')
    .replace(/h/g, 'x')
    .replaceAll('\u0001', 'sh')
    .replaceAll('\u0002', 'ch');

  // 6) Bo'shliqlarni bittaga qisqartirish
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * TypeORM QueryBuilder uchun `uz_search_norm(col) ILIKE :param` SQL ifodasi.
 */
export function sqlDualScriptLike(columnExpr: string, paramName: string): string {
  return `uz_search_norm(${columnExpr}) ILIKE :${paramName}`;
}

/**
 * TypeORM QueryBuilder uchun aniq tenglik: `uz_search_norm(col) = :param`
 */
export function sqlDualScriptEquals(columnExpr: string, paramName: string): string {
  return `uz_search_norm(${columnExpr}) = :${paramName}`;
}

/**
 * Qidiruv parametri uchun escape qilingan `%norm%` qiymat.
 */
export function buildDualScriptLikeParam(raw: string): string {
  const norm = normalizeForDualScriptSearch(raw);
  if (!norm) {
    return '__NO_DUAL_SCRIPT_MATCH__';
  }
  return `%${escapeLikePattern(norm)}%`;
}

/** Otasining ismi qo'shimchalari (normalizatsiyadan keyin): o'g'li/ўғли/угли, qizi/қизи/кизи */
const PATRONYMIC_SUFFIXES = new Set(['ogli', 'ugli', 'ogly', 'qizi', 'kizi']);

function nameTokensWithoutSuffix(text: string | null | undefined): string[] {
  const all = normalizeForDualScriptSearch(text).split(' ').filter(Boolean);
  const stripped = all.filter((t) => !PATRONYMIC_SUFFIXES.has(t));
  return stripped.length > 0 ? stripped : all;
}

const NAME_TOKEN_MIN_LENGTH = 2;
const NAME_TOKEN_MAX_COUNT = 5;

/**
 * F.I.SH. matnini so'zlarga ajratib (har biri normalizatsiya qilingan), qisqa (< 2) so'zlarni
 * tashlab, ko'pi bilan 5 ta so'zni qaytaradi.
 */
export function splitNormalizedNameTokens(text: string | null | undefined): string[] {
  return nameTokensWithoutSuffix(text)
    .filter((t) => t.length >= NAME_TOKEN_MIN_LENGTH)
    .slice(0, NAME_TOKEN_MAX_COUNT);
}

/**
 * Ikki F.I.SH. bir xil so'zlar to'plamidan iboratmi (tartibdan va alifbodan qat'i nazar).
 * "Familiya Ism" == "Ism Familiya", "Курбонов Шахзод" == "Shahzod Kurbonov".
 */
export function isSameNameIgnoringOrder(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const ta = nameTokensWithoutSuffix(a).sort();
  const tb = nameTokensWithoutSuffix(b).sort();
  return ta.length > 0 && ta.length === tb.length && ta.every((t, i) => t === tb[i]);
}

/**
 * So'z tartibiga bog'liq bo'lmagan F.I.SH. qidiruvi: har bir so'z (>= 2 belgi, ko'pi bilan 5 ta)
 * `uz_search_norm(col) ILIKE %token%` bo'lishi shart (AND). So'z topilmasa `null` qaytaradi.
 */
export function sqlDualScriptTokensLike(
  columnExpr: string,
  paramPrefix: string,
  text: string | null | undefined,
): { sql: string; params: Record<string, string> } | null {
  const tokens = splitNormalizedNameTokens(text);
  if (tokens.length === 0) return null;
  const params: Record<string, string> = {};
  const parts = tokens.map((token, i) => {
    const name = `${paramPrefix}${i}`;
    params[name] = `%${escapeLikePattern(token)}%`;
    return sqlDualScriptLike(columnExpr, name);
  });
  return { sql: `(${parts.join(' AND ')})`, params };
}

interface NameBirthCandidate {
  full_name?: string | null;
  birth_date?: string | Date | null;
  passport?: string | null;
  pinfl?: string | null;
  phone_number?: string | null;
}

/**
 * Ism + tug'ilgan sana bo'yicha nomzodlardan eng eskisini (so'rov `created_at ASC` tartibida)
 * tanlaydi: ism so'z tartibidan mustaqil teng, tug'ilgan sana mavjud, identifikatorlar zid emas.
 */
export function pickNameBirthMatch<T extends NameBirthCandidate>(
  candidates: T[],
  fullName: string,
  ids: { passport?: string | null; pinfl?: string | null; phone?: string | null } = {},
): T | null {
  for (const c of candidates) {
    if (!c.birth_date || !isSameNameIgnoringOrder(c.full_name, fullName)) continue;
    if (ids.passport && c.passport && c.passport !== ids.passport) continue;
    if (ids.pinfl && c.pinfl && c.pinfl !== ids.pinfl) continue;
    if (ids.phone && c.phone_number && c.phone_number !== ids.phone) continue;
    return c;
  }
  return null;
}

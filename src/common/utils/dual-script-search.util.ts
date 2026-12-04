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

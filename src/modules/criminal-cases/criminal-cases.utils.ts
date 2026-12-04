import { normalizeApostrophes } from '../../common/utils/normalization.util';
import { cyrillicToLatinNormalized } from '../../common/utils/uzbek-latin.util';
import type { PreviousCaseNumberEntry } from './entities/criminal-case.entity';

/**
 * Fabuladan 16 xonali plastik karta raqamlarini ajratib oladi.
 * Masalan: "8600 0417 2046 8516", "9860-1201-3344-5566", "5614681234567890"
 * Master `cards` jadvaliga yozilmaydi — faqat qidiruv va aqlli tavsiyalar uchun ishlatiladi.
 */
export function extractCardNumbersFromText(text: string | null | undefined): string[] {
  if (!text) return [];
  const matches = text.match(/(?<!\d)(?:\d[ -]?){15}\d(?!\d)/g);
  if (!matches) return [];

  const unique = new Set<string>();
  for (const raw of matches) {
    const digits = raw.replace(/\D/g, '');
    if (digits.length !== 16) continue;
    // Bank kartalari odatda 4, 5, 6, 8, 9 bilan boshlanadi (masalan 8600, 9860, 5614, 4..., 5..., 6262)
    // 14 xonali JSHSHIR yoki 12 xonali telefon allaqachon 16 xona emasligi bilan filtrlangan.
    if (/^[345689]/.test(digits)) {
      unique.add(digits);
    }
  }
  return Array.from(unique);
}

/**
 * Ikki alifboli (Kirill <-> Lotin) qidiruv va aqlli tavsiya uchun yagona lotincha matn yig'adi.
 * Asl `fabula` maydoniga tegmaydi!
 */
export function buildCriminalCaseSearchLatin(parts: {
  case_number?: string | null;
  external_stat_id?: string | null;
  previous_case_numbers?: PreviousCaseNumberEntry[] | null;
  fabula?: string | null;
  investigator_raw?: string | null;
  investigator_name?: string | null;
  organ_name?: string | null;
  district_name?: string | null;
  neighborhood_name?: string | null;
  crime_article?: string | null;
  officer_notes?: string | null;
}): string {
  const tokens: string[] = [];
  const push = (v?: string | null) => {
    const trimmed = v?.trim();
    if (trimmed) tokens.push(trimmed);
  };

  push(parts.external_stat_id);
  push(parts.case_number);
  if (Array.isArray(parts.previous_case_numbers)) {
    for (const prev of parts.previous_case_numbers) {
      push(prev?.number);
    }
  }
  push(parts.crime_article);
  push(parts.district_name);
  push(parts.neighborhood_name);
  push(parts.organ_name);
  push(parts.investigator_name);
  push(parts.investigator_raw);
  push(parts.fabula);
  push(parts.officer_notes);

  return normalizeApostrophes(cyrillicToLatinNormalized(tokens.join(' ')))
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 1-Shakl Excel sanalarini xavfsiz Date ga aylantiradi:
 * - Date ob'ekti
 * - Excel serial raqami
 * - "16.05.2026" yoki "12.06.2026 22:00:30"
 * - "2026-05-16" / ISO string
 */
export function parseExcelDateFlexible(raw: unknown): Date | null {
  if (raw === null || raw === undefined || raw === '') return null;

  if (raw instanceof Date) {
    return Number.isNaN(raw.getTime()) ? null : raw;
  }

  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 20000 && raw < 80000) {
    // Excel serial date (epoch 1899-12-30)
    const utcMs = Math.round((raw - 25569) * 86400 * 1000);
    const d = new Date(utcMs);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s) return null;

  // DD.MM.YYYY [HH:mm[:ss]]
  const dmY = /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(s);
  if (dmY) {
    const day = Number(dmY[1]);
    const month = Number(dmY[2]);
    const year = Number(dmY[3]);
    const hour = dmY[4] ? Number(dmY[4]) : 0;
    const min = dmY[5] ? Number(dmY[5]) : 0;
    const sec = dmY[6] ? Number(dmY[6]) : 0;
    if (year >= 1900 && year <= 2100 && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      // O'zbekiston vaqti (UTC+5)
      const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}+05:00`;
      const d = new Date(iso);
      return Number.isNaN(d.getTime()) ? null : d;
    }
  }

  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime())) {
    const y = parsed.getUTCFullYear();
    if (y >= 1900 && y <= 2100) return parsed;
  }
  return null;
}

/**
 * "Ҳа" / "Ha" / "Да" / "true" / "1" -> true; "Йўқ" / "Yo'q" / "Нет" -> false
 */
export function parseSolvedBoolean(raw: string | null | undefined): boolean {
  if (!raw) return false;
  const latin = normalizeApostrophes(cyrillicToLatinNormalized(raw)).trim().toLowerCase();
  if (!latin) return false;
  if (
    latin === 'ha' ||
    latin === 'xa' ||
    latin === 'da' ||
    latin === 'yes' ||
    latin === 'true' ||
    latin === '1'
  ) {
    return true;
  }
  if (latin.startsWith('ha ') || latin.startsWith('fosh etil')) {
    return true;
  }
  return false;
}

/**
 * Tuman nomlarini qiyoslash uchun normalizatsiya:
 * "Косон тумани" -> "koson", "Қарши шаҳри" -> "qarshi shahri" / "qarshi"
 */
export function normalizeDistrictKey(raw: string): { full: string; stem: string; isCity: boolean } {
  const latin = normalizeApostrophes(cyrillicToLatinNormalized(raw || ''))
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  const isCity = /\b(shahar|shahri|sh\.?)\b/i.test(latin);
  const stem = latin
    .replace(/\b(tumani|tuman|shahri|shahar|sh\.?|tum\.?)\b/gi, '')
    .replace(/['`.,-]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return { full: latin, stem, isCity };
}

/**
 * JK moddasi satrini yagona formatga keltiradi: "168-модда" -> "168-modda"
 */
export function normalizeCrimeArticleLabel(raw: string): string {
  const latin = normalizeApostrophes(cyrillicToLatinNormalized(raw || ''))
    .replace(/\s+/g, ' ')
    .trim();
  const numMatch = /^(\d{1,3})\s*(?:[-–—]?\s*modda(?:si)?)?$/i.exec(latin);
  if (numMatch) {
    return `${numMatch[1]}-modda`;
  }
  return latin;
}

/**
 * Sarlavhani header mapping uchun normalizatsiya qiladi (bo'shliqlar, kirill/lotin, apostroflar)
 */
export function normalizeHeaderKey(raw: string): string {
  return normalizeApostrophes(cyrillicToLatinNormalized(raw || ''))
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

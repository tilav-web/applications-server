import { CrimeGravity } from '../../common/enums/crime-gravity.enum';
import { normalizeApostrophes } from '../../common/utils/normalization.util';
import { cyrillicToLatinNormalized } from '../../common/utils/uzbek-latin.util';

export function cleanCrimePart(raw: string | null): string | null {
  if (!raw) return null;
  const lat = normalizeApostrophes(cyrillicToLatinNormalized(raw)).replace(/\s+/g, ' ').trim();
  return lat || null;
}

export function cleanCrimeBand(raw: string | null): string | null {
  if (!raw) return null;
  const lat = normalizeApostrophes(cyrillicToLatinNormalized(raw))
    .replace(/-?\s*bandi?$/i, '')
    .replace(/["«»“”()]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return lat || null;
}

export function parseGravity(raw: string | null): CrimeGravity | null {
  if (!raw) return null;
  const norm = normalizeApostrophes(cyrillicToLatinNormalized(raw)).toLowerCase().trim();
  if (!norm) return null;
  if (
    norm.includes('uncha') ||
    norm.includes('katta bolmagan') ||
    norm.includes("katta bo'lmagan")
  ) {
    return CrimeGravity.UNCHA_OGIR_BOLMAGAN;
  }
  if (norm.includes("o'rta") || norm.includes('ortacha') || norm.includes("o'rtacha")) {
    return CrimeGravity.ORTA_OGIR;
  }
  if (norm.includes("o'ta") || norm.includes('juda')) return CrimeGravity.JUDA_OGIR;
  if (norm.includes("og'ir") || norm.includes('ogir')) return CrimeGravity.OGIR;
  return null;
}

export function parseJk25Flag(raw: string | null): boolean {
  if (!raw) return false;
  const norm = normalizeApostrophes(cyrillicToLatinNormalized(raw)).toLowerCase().trim();
  if (
    !norm ||
    norm === "yo'q" ||
    norm === 'yoq' ||
    norm === '0' ||
    norm === 'false' ||
    norm === '-'
  ) {
    return false;
  }
  return true;
}

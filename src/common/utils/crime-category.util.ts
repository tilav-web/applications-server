export type CrimeCategoryKey = 'fraud' | 'theft' | 'other';

export interface CrimeCategoryBreakdown {
  fraud: number;
  theft: number;
  other: number;
}

export function createEmptyCrimeBreakdown(): CrimeCategoryBreakdown {
  return { fraud: 0, theft: 0, other: 0 };
}

export function classifyCrimeCategory(
  article?: string | null,
  title?: string | null,
): CrimeCategoryKey {
  const combined = `${article || ''} ${title || ''}`.toLowerCase().replace(/['`‘’ʻʼ]/g, "'");

  if (
    combined.includes('firibgar') ||
    combined.includes('фирибгар') ||
    /(?:^|[^\d])168(?:[^\d]|$)/.test(combined)
  ) {
    return 'fraud';
  }

  if (
    combined.includes("o'g'r") ||
    combined.includes("o'g'ir") ||
    combined.includes('ogri') ||
    combined.includes('ogir') ||
    combined.includes('ўғр') ||
    combined.includes('ўғир') ||
    /(?:^|[^\d])169(?:[^\d]|$)/.test(combined)
  ) {
    return 'theft';
  }

  return 'other';
}

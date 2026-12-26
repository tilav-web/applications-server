/** Faol vaqt shu bo'limlar bo'yicha sanaladi (client yo'lining birinchi qismi). */
export const ACTIVITY_SECTIONS = [
  'dashboard',
  'applications',
  'criminal-cases',
  'detected-crimes',
  'citizens',
  'cards',
  'dossier',
  'transfers',
  'financial-flow',
  'reports',
  'comparison',
  'references',
  'regional-summaries',
  'templates',
  'users',
  'responsibilities',
  'staff-activity',
  'audit',
  'admin',
  'map-settings',
  'watch-notes',
  'profile',
  'other',
] as const;

export type ActivitySection = (typeof ACTIVITY_SECTIONS)[number];

const KNOWN: ReadonlySet<string> = new Set(ACTIVITY_SECTIONS);

/** Noma'lum qiymat bazaga yozilmaydi — "other" bo'lib sanaladi */
export function normalizeSection(raw: unknown): ActivitySection {
  return typeof raw === 'string' && KNOWN.has(raw) ? (raw as ActivitySection) : 'other';
}

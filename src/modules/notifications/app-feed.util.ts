/**
 * Hodimning "Ariza xabarlari" qoidasi (notification_prefs.app_feed):
 * qaysi yangi arizalar haqida xabar kelishi va xabarda qaysi ma'lumotlar bo'lishi.
 *
 * Qamrov (scope):
 * - auto     — huquqiga ko'ra (standart): biriktirilgan jinoyat usullari, usuli yo'q tuman mas'uliga o'z tumani;
 * - all      — ruxsat etilgan hududlardagi barcha yangi arizalar;
 * - selected — faqat tanlangan jinoyat turlari / usullari bo'yicha.
 * Hududiy cheklov har doim saqlanadi: tuman rollari faqat o'z tumanlari arizalarini oladi.
 */

export const APP_FEED_SCOPES = ['auto', 'all', 'selected'] as const;
export type AppFeedScope = (typeof APP_FEED_SCOPES)[number];

export const APP_FEED_FIELDS = [
  'number',
  'date',
  'applicant',
  'phone',
  'district',
  'mahalla',
  'crime',
  'method',
  'amount',
  'cards',
  'status',
  'fabula',
] as const;
export type AppFeedField = (typeof APP_FEED_FIELDS)[number];

export const DEFAULT_APP_FEED_FIELDS: AppFeedField[] = [
  'number',
  'crime',
  'method',
  'district',
  'amount',
];

export interface AppFeedPrefs {
  scope: AppFeedScope;
  crime_ids: string[];
  crime_method_ids: string[];
  fields: AppFeedField[];
}

export const DEFAULT_APP_FEED: AppFeedPrefs = {
  scope: 'auto',
  crime_ids: [],
  crime_method_ids: [],
  fields: DEFAULT_APP_FEED_FIELDS,
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_IDS = 300;

function uuidList(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return [...new Set(v.filter((x): x is string => typeof x === 'string' && UUID_RE.test(x)))].slice(
    0,
    MAX_IDS,
  );
}

/** Bazadagi / so'rovdagi xom qiymatni xavfsiz qoidaga aylantirish */
export function normalizeAppFeed(raw: unknown): AppFeedPrefs {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_APP_FEED };
  const r = raw as Record<string, unknown>;
  const scope = APP_FEED_SCOPES.includes(r.scope as AppFeedScope)
    ? (r.scope as AppFeedScope)
    : 'auto';
  const fields = Array.isArray(r.fields)
    ? APP_FEED_FIELDS.filter((f) => (r.fields as unknown[]).includes(f))
    : DEFAULT_APP_FEED_FIELDS;
  return {
    scope,
    crime_ids: uuidList(r.crime_ids),
    crime_method_ids: uuidList(r.crime_method_ids),
    // Ariza raqami har doim bo'ladi — xabar nimaga tegishli ekani ko'rinsin
    fields: fields.includes('number') ? fields : ['number', ...fields],
  };
}

/** Qoida shu arizaga mosmi (hududiy cheklov bilan) */
export function matchesAppFeed(
  feed: AppFeedPrefs,
  app: { district_id: string | null; crime_id: string | null; crime_method_id: string | null },
  allowedDistrictIds: string[] | null,
  opts: { reassigned?: boolean } = {},
): boolean {
  if (feed.scope === 'auto') return false;
  if (allowedDistrictIds !== null) {
    if (!app.district_id || !allowedDistrictIds.includes(app.district_id)) return false;
  }
  if (opts.reassigned) {
    // Usuli o'zgargan ariza: faqat shu usulni tanlaganlarga (boshqalar yaratilganda olgan)
    return (
      feed.scope === 'selected' &&
      Boolean(app.crime_method_id && feed.crime_method_ids.includes(app.crime_method_id))
    );
  }
  if (feed.scope === 'all') return true;
  return (
    Boolean(app.crime_id && feed.crime_ids.includes(app.crime_id)) ||
    Boolean(app.crime_method_id && feed.crime_method_ids.includes(app.crime_method_id))
  );
}

/** Xabar uchun arizaning tayyor qiymatlari (bo'sh — ko'rsatilmaydi) */
export type AppSnapshot = Partial<Record<AppFeedField, string>>;

const FIELD_META: Record<AppFeedField, { emoji: string; label: string }> = {
  number: { emoji: '📄', label: 'Ariza №' },
  date: { emoji: '🗓', label: 'Sana' },
  applicant: { emoji: '👤', label: 'Arizachi' },
  phone: { emoji: '📞', label: 'Telefon' },
  district: { emoji: '📍', label: 'Hudud' },
  mahalla: { emoji: '🏘', label: 'Mahalla' },
  crime: { emoji: '⚖️', label: 'Jinoyat' },
  method: { emoji: '🏷', label: 'Usul' },
  amount: { emoji: '💰', label: 'Zarar' },
  cards: { emoji: '💳', label: 'Qabul qiluvchi karta' },
  status: { emoji: '📌', label: 'Holat' },
  fabula: { emoji: '📝', label: 'Fabula' },
};

export const FABULA_MAX = 700;

function lines(snap: AppSnapshot, fields: readonly AppFeedField[]) {
  return APP_FEED_FIELDS.filter((f) => fields.includes(f))
    .map((f) => ({ f, value: snap[f]?.trim() ?? '' }))
    .filter((x) => x.value);
}

/** Tizimdagi (qo'ng'iroqcha) xabar matni */
export function renderAppText(snap: AppSnapshot, fields: readonly AppFeedField[]): string {
  return lines(snap, fields)
    .map(({ f, value }) => `${FIELD_META[f].label}: ${value}`)
    .join('\n');
}

/** Telegram HTML xabari */
export function renderAppHtml(
  icon: string,
  title: string,
  snap: AppSnapshot,
  fields: readonly AppFeedField[],
  esc: (s: string) => string,
): string {
  const out = [`${icon} <b>${esc(title)}</b>`, ''];
  for (const { f, value } of lines(snap, fields)) {
    const m = FIELD_META[f];
    if (f === 'fabula') {
      out.push('', `${m.emoji} <b>${m.label}:</b>`, `<i>${esc(value)}</i>`);
    } else if (f === 'number' || f === 'phone' || f === 'cards') {
      out.push(`${m.emoji} <b>${m.label}:</b> <code>${esc(value)}</code>`);
    } else {
      out.push(`${m.emoji} <b>${m.label}:</b> ${esc(value)}`);
    }
  }
  return out.join('\n');
}

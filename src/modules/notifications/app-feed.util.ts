/**
 * Yangi murojaat xabarida qaysi ma'lumotlar bo'lishi (notification_prefs.app_feed.fields).
 * Qaysi murojaatlar haqida xabar kelishini hodimning mas'uliyatlari belgilaydi (responsibilities moduli).
 */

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
  fields: AppFeedField[];
}

export const DEFAULT_APP_FEED: AppFeedPrefs = {
  fields: DEFAULT_APP_FEED_FIELDS,
};

/** Bazadagi / so'rovdagi xom qiymatni xavfsiz qoidaga aylantirish */
export function normalizeAppFeed(raw: unknown): AppFeedPrefs {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_APP_FEED };
  const r = raw as Record<string, unknown>;
  const fields = Array.isArray(r.fields)
    ? APP_FEED_FIELDS.filter((f) => (r.fields as unknown[]).includes(f))
    : DEFAULT_APP_FEED_FIELDS;
  return {
    // Murojaat raqami har doim bo'ladi — xabar nimaga tegishli ekani ko'rinsin
    fields: fields.includes('number') ? fields : ['number', ...fields],
  };
}

/** Xabar uchun arizaning tayyor qiymatlari (bo'sh — ko'rsatilmaydi) */
export type AppSnapshot = Partial<Record<AppFeedField, string>>;

const FIELD_META: Record<AppFeedField, { emoji: string; label: string }> = {
  number: { emoji: '📄', label: 'Murojaat №' },
  date: { emoji: '🗓', label: 'Sana' },
  applicant: { emoji: '👤', label: 'Murojaatchi' },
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

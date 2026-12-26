import { type AppFeedPrefs, DEFAULT_APP_FEED, normalizeAppFeed } from './app-feed.util';
import type { NotificationType } from './notification.entity';
import { type CatalogSection, isOnByDefault, RECORD_SECTIONS } from './record-sections';

/** Bitta xabar turi qayerga boradi */
export interface ChannelPrefs {
  bell: boolean;
  telegram: boolean;
}

/** Eski (bitta kalitli) sozlamalar. Eski mijozlar hozir ham shularni yuboradi va o'qiydi. */
export const BOOL_PREF_KEYS = [
  'telegram_enabled',
  'high_value',
  'cross_case',
  'watch_match',
  'sla',
  'new_application',
  'new_criminal_case',
  'new_detected_crime',
  'status_changed',
  'daily_digest',
  'security',
] as const;
export type BoolPrefKey = (typeof BOOL_PREF_KEYS)[number];

export type NotificationPrefs = Record<BoolPrefKey, boolean> & {
  /** Yangi murojaat xabarida qaysi ma'lumotlar bo'lishi */
  app_feed: AppFeedPrefs;
  /** Tur -> qo'ng'iroqcha / Telegram (barcha turlar to'ldirilgan) */
  channels: Record<string, ChannelPrefs>;
  /** Bo'lim -> maydon -> yoqiq/o'chiq. Faqat standartdan farqi saqlanadi. */
  changes: Record<string, Record<string, boolean>>;
};

/** O'zgarish xabarlarining kanali — har bo'lim uchun alohida */
export const changeChannel = (kind: string): string => `changed:${kind}`;
const CHANGE_CHANNELS = RECORD_SECTIONS.map((s) => changeChannel(s.kind));

export const CHANNEL_KEYS: readonly string[] = [
  ...BOOL_PREF_KEYS.filter((k) => k !== 'telegram_enabled' && k !== 'status_changed'),
  ...CHANGE_CHANNELS,
];

/** Xabar turi -> kanal. Ro'yxatda yo'q turlar (mas'uliyat, tizim) o'chirilmaydi. */
const CHANNEL_OF_TYPE: Partial<Record<NotificationType, string>> = {
  HIGH_VALUE_ALERT: 'high_value',
  CROSS_CASE_MATCH: 'cross_case',
  WATCH_MATCH: 'watch_match',
  SLA_WARNING: 'sla',
  SLA_OVERDUE: 'sla',
  NEW_APPLICATION: 'new_application',
  CRIME_METHOD_ASSIGNED: 'new_application',
  NEW_CRIMINAL_CASE: 'new_criminal_case',
  NEW_DETECTED_CRIME: 'new_detected_crime',
  STATUS_CHANGED: changeChannel('APPLICATION'),
  DAILY_DIGEST: 'daily_digest',
  SECURITY_ALERT: 'security',
};

export function typesOfChannel(channel: string): NotificationType[] {
  return (Object.keys(CHANNEL_OF_TYPE) as NotificationType[]).filter(
    (t) => CHANNEL_OF_TYPE[t] === channel,
  );
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** Kanal eski kalitlardan qaysi biriga bo'ysunadi */
const legacyKeyOf = (channel: string): BoolPrefKey =>
  channel.startsWith('changed:') ? 'status_changed' : (channel as BoolPrefKey);

/** Bazadagi xom qiymatni to'liq sozlamaga aylantirish */
export function mergePrefs(raw?: Record<string, unknown> | null): NotificationPrefs {
  const bools = Object.fromEntries(
    BOOL_PREF_KEYS.map((k) => [k, typeof raw?.[k] === 'boolean' ? raw[k] : true]),
  ) as Record<BoolPrefKey, boolean>;
  const stored = isObject(raw?.channels) ? raw.channels : {};
  const channels: Record<string, ChannelPrefs> = {};
  for (const key of CHANNEL_KEYS) {
    const base = bools[legacyKeyOf(key)];
    const own = isObject(stored[key]) ? stored[key] : {};
    channels[key] = {
      bell: typeof own.bell === 'boolean' ? own.bell : base,
      telegram: typeof own.telegram === 'boolean' ? own.telegram : base,
    };
  }
  // Eski mijoz bitta kalitni ko'radi: kamida bitta kanal yoqiq bo'lsa — yoqiq
  for (const key of BOOL_PREF_KEYS) {
    const mine = CHANNEL_KEYS.filter((c) => legacyKeyOf(c) === key);
    if (mine.length > 0) bools[key] = mine.some((c) => channels[c].bell || channels[c].telegram);
  }
  const changes: NotificationPrefs['changes'] = {};
  if (isObject(raw?.changes)) {
    for (const { kind } of RECORD_SECTIONS) {
      const rules = raw.changes[kind];
      if (!isObject(rules)) continue;
      changes[kind] = Object.fromEntries(
        Object.entries(rules).filter((e): e is [string, boolean] => typeof e[1] === 'boolean'),
      );
    }
  }
  return {
    ...bools,
    app_feed: raw?.app_feed ? normalizeAppFeed(raw.app_feed) : { ...DEFAULT_APP_FEED },
    channels,
    changes,
  };
}

export type PrefsPatch = Partial<Record<BoolPrefKey, boolean>> & {
  app_feed?: unknown;
  channels?: unknown;
  changes?: unknown;
};

/** So'rovdagi o'zgarishni qo'llaydi; noma'lum tur va maydonlar tashlanadi */
export function applyPrefsPatch(
  current: NotificationPrefs,
  patch: PrefsPatch,
  catalog: readonly CatalogSection[],
): NotificationPrefs {
  const next: NotificationPrefs = {
    ...current,
    channels: { ...current.channels },
    changes: { ...current.changes },
  };
  for (const key of BOOL_PREF_KEYS) {
    const on = patch[key];
    if (typeof on !== 'boolean') continue;
    next[key] = on;
    // Eski mijozning bitta kaliti ikkala kanalni birga boshqaradi
    for (const c of CHANNEL_KEYS) {
      if (legacyKeyOf(c) === key) next.channels[c] = { bell: on, telegram: on };
    }
  }
  if (patch.app_feed !== undefined) next.app_feed = normalizeAppFeed(patch.app_feed);
  if (isObject(patch.channels)) {
    for (const key of CHANNEL_KEYS) {
      const own = patch.channels[key];
      if (!isObject(own)) continue;
      const prev = next.channels[key];
      next.channels[key] = {
        bell: typeof own.bell === 'boolean' ? own.bell : prev.bell,
        telegram: typeof own.telegram === 'boolean' ? own.telegram : prev.telegram,
      };
    }
  }
  if (isObject(patch.changes)) {
    for (const section of catalog) {
      const rules = patch.changes[section.kind];
      if (!isObject(rules)) continue;
      const known = section.groups.flatMap((g) => g.fields.map((f) => f.key));
      next.changes[section.kind] = Object.fromEntries(
        known.flatMap((k) => {
          const v = rules[k];
          return typeof v === 'boolean' && v !== isOnByDefault(k) ? [[k, v]] : [];
        }),
      );
    }
  }
  return next;
}

/** Hodim shu bo'limda shu ma'lumot o'zgarishini kuzatadimi */
export function wantsChange(prefs: NotificationPrefs, kind: string, key: string): boolean {
  return prefs.changes[kind]?.[key] ?? isOnByDefault(key);
}

/** Xabar qaysi kanallarga ketadi */
export function channelsFor(
  prefs: NotificationPrefs,
  type: NotificationType,
  channel?: string,
): ChannelPrefs {
  const key = channel ?? CHANNEL_OF_TYPE[type];
  const own = (key && prefs.channels[key]) || { bell: true, telegram: true };
  return { bell: own.bell, telegram: own.telegram && prefs.telegram_enabled };
}

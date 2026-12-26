import { Role } from '../../common/enums/role.enum';

/** Eslatmalarni ko'radigan va yozadigan viloyat hodimlari */
export const WATCH_NOTE_ROLES: Role[] = [
  Role.SUPER_ADMIN,
  Role.ADMIN,
  Role.BOSS,
  Role.STAFF,
  Role.INSPECTOR,
];

/** Izning (yoki shaxsning) voqeadagi o'rni */
export const WATCH_ROLES = ['SUSPICIOUS', 'SUSPECT', 'FRAUDSTER', 'VICTIM'] as const;
export type WatchRole = (typeof WATCH_ROLES)[number];

/** Ota izga nisbatan: oddiy bog'lanish yoki pul harakati yo'nalishi */
export const WATCH_RELATIONS = ['LINK', 'TRANSFER_OUT', 'TRANSFER_IN'] as const;
export type WatchRelation = (typeof WATCH_RELATIONS)[number];

export const MAX_WATCH_ITEMS = 60;

/** Solishtirilmaydigan, faqat eslatma ichida turadigan turlar */
export const TEXT_ONLY_TYPES: ReadonlySet<string> = new Set([
  'person',
  'telegram_bio',
  'other_info',
]);

/** Tizim taniydigan turlar; admin qo'shganlari qo'shimcha ravishda `suspect_field_configs` dan tekshiriladi */
export const BUILTIN_WATCH_TYPES: ReadonlySet<string> = new Set([
  'person',
  'pinfl',
  'passport',
  'card_number',
  'bank_account',
  'phone_number',
  'whatsapp_number',
  'telegram_username',
  'telegram_id',
  'telegram_bot',
  'telegram_channel',
  'telegram_bio',
  'instagram_username',
  'tiktok_username',
  'olx_account',
  'website_domain',
  'apk_file',
  'ip_address',
  'imei',
  'email',
  'crypto_wallet',
  'exchange_uid',
  'car_plate',
  'other_info',
]);

/** Moslik bo'yicha hodim qarori */
export const WATCH_MATCH_STATUSES = ['NEW', 'CONFIRMED', 'REJECTED'] as const;
export type WatchMatchStatus = (typeof WATCH_MATCH_STATUSES)[number];

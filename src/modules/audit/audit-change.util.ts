import { toTashkentYmd } from '../../common/utils/tashkent-date.util';
import type { EntityChangeMap } from './entity-change-log.entity';

export const CHANGE_TEXT_LIMIT = 2000;
export const CHANGE_CREATE_TEXT_LIMIT = 500;
export const MAX_CHANGED_FIELDS = 80;

/**
 * Audit qilinadigan jadvallar: jadval nomi -> entity_type va summary uchun ishlatiladigan ustunlar.
 * Yangi master jadval qo'shilganda shu ro'yxatga qo'shiladi.
 */
export interface AuditedTableMeta {
  entity_type: string;
  summary_keys: string[];
}

export const AUDITED_TABLES: Record<string, AuditedTableMeta> = {
  applications: { entity_type: 'application', summary_keys: ['application_number'] },
  citizens: { entity_type: 'citizen', summary_keys: ['full_name'] },
  criminal_cases: { entity_type: 'criminal_case', summary_keys: ['case_number'] },
  detected_crimes: { entity_type: 'detected_crime', summary_keys: ['case_number', 'title'] },
  cards: { entity_type: 'card', summary_keys: ['masked_number', 'card_number'] },
  transfers: { entity_type: 'transfer', summary_keys: ['transaction_id'] },
  application_damages: { entity_type: 'application_damage', summary_keys: [] },
  users: { entity_type: 'user', summary_keys: ['last_name', 'first_name'] },
  user_responsibilities: { entity_type: 'user_responsibility', summary_keys: [] },
  auth: { entity_type: 'auth', summary_keys: ['username'] },
  // Master / ma'lumotnoma jadvallari
  application_statuses: { entity_type: 'application_status', summary_keys: ['name'] },
  awareness_statuses: { entity_type: 'awareness_status', summary_keys: ['name'] },
  rejection_reasons: { entity_type: 'rejection_reason', summary_keys: ['name'] },
  application_sources: { entity_type: 'application_source', summary_keys: ['name'] },
  application_row_colors: { entity_type: 'application_row_color', summary_keys: ['name'] },
  crimes: { entity_type: 'crime', summary_keys: ['name'] },
  crime_methods: { entity_type: 'crime_method', summary_keys: ['name'] },
  crime_method_fields: { entity_type: 'crime_method_field', summary_keys: ['label', 'name'] },
  districts: { entity_type: 'district', summary_keys: ['name'] },
  regions: { entity_type: 'region', summary_keys: ['name'] },
  neighborhoods: { entity_type: 'neighborhood', summary_keys: ['name'] },
  occupation_categories: { entity_type: 'occupation_category', summary_keys: ['name'] },
  occupations: { entity_type: 'occupation', summary_keys: ['name'] },
  workplaces: { entity_type: 'workplace', summary_keys: ['name'] },
  banks: { entity_type: 'bank', summary_keys: ['name'] },
  payment_providers: { entity_type: 'payment_provider', summary_keys: ['name'] },
  merchants: { entity_type: 'merchant', summary_keys: ['name'] },
  payment_terminals: { entity_type: 'payment_terminal', summary_keys: ['terminal_id', 'name'] },
  transfer_channels: { entity_type: 'transfer_channel', summary_keys: ['name'] },
  external_systems: { entity_type: 'external_system', summary_keys: ['name'] },
  suspect_field_configs: { entity_type: 'suspect_field_config', summary_keys: ['label', 'key'] },
  detected_crime_statuses: { entity_type: 'detected_crime_status', summary_keys: ['name'] },
  detection_sources: { entity_type: 'detection_source', summary_keys: ['name'] },
  investigating_organs: { entity_type: 'investigating_organ', summary_keys: ['name'] },
  investigators: { entity_type: 'investigator', summary_keys: ['full_name'] },
  extensions: { entity_type: 'extension', summary_keys: ['name'] },
  document_templates: { entity_type: 'document_template', summary_keys: ['name'] },
  regional_summaries: { entity_type: 'regional_summary', summary_keys: ['title'] },
  watch_notes: { entity_type: 'watch_note', summary_keys: ['reason'] },
};

/** Shovqin: o'zgarishlar tarixiga kirmaydigan ustunlar. */
const IGNORED_EXACT = new Set([
  'updated_at',
  'hashed_refresh_token',
  'fabula_search_latin',
  'search_vector',
  'search_text',
]);

export function isIgnoredColumn(name: string): boolean {
  const n = name.toLowerCase();
  return IGNORED_EXACT.has(n) || n.includes('_search') || n.includes('normalized');
}

/** Faqat INSERT paytida yozilmaydigan texnik ustunlar. */
const CREATE_SKIP = new Set(['id', 'created_at', 'is_deleted']);

const FULL_REDACT_RE = /(password|passwd|token|secret|hash)/i;

function maskKeepLast(value: string, keep: number): string {
  const chars = Array.from(value);
  if (chars.length <= keep) return '*'.repeat(chars.length);
  return `${'*'.repeat(chars.length - keep)}${chars.slice(-keep).join('')}`;
}

/** `860012******1234` ko'rinishida karta niqobi. */
export function maskCardNumber(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length >= 13) {
    return `${digits.slice(0, 6)}${'*'.repeat(digits.length - 10)}${digits.slice(-4)}`;
  }
  return maskKeepLast(raw, 3);
}

/** Telefon: oxirgi 4 ta belgi saqlanadi. */
export function maskPhone(raw: string): string {
  return maskKeepLast(raw, 4);
}

/** Yolg'iz surrogate va NUL belgilarni olib tashlaydi (jsonb/UTF-8 uchun yaroqsiz). */
export function stripInvalidChars(text: string): string {
  return (
    text
      .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/g, '')
      .replace(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
      // eslint-disable-next-line no-control-regex -- NUL is stripped on purpose (PostgreSQL rejects it in text)
      .replace(/\u0000/g, '')
  );
}

/** jsonb ga yoziladigan har qanday qiymatni (rekursiv) tozalaydi. */
export function sanitizeJsonValue(value: unknown): unknown {
  if (typeof value === 'string') return stripInvalidChars(value);
  if (Array.isArray(value)) return value.map(sanitizeJsonValue);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[stripInvalidChars(k)] = sanitizeJsonValue(v);
    }
    return out;
  }
  return value;
}

/** Ellipsissiz, kod nuqtalar bo'yicha qirqish (varchar uzunligi uchun). */
export function sliceChars(text: string, limit: number): string {
  return Array.from(stripInvalidChars(text)).slice(0, limit).join('');
}

/** Kod nuqtalar (emoji buzilmasligi uchun) bo'yicha qirqadi. */
export function truncate(text: string, limit: number): string {
  const chars = Array.from(stripInvalidChars(text));
  return chars.length > limit ? `${chars.slice(0, limit).join('')}…` : chars.join('');
}

export function redactAndTruncate(
  column: string,
  value: unknown,
  limit = CHANGE_TEXT_LIMIT,
): unknown {
  if (value === null || value === undefined) return null;
  const name = column.toLowerCase();

  if (FULL_REDACT_RE.test(name)) return '[REDACTED]';

  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();

  if (typeof value === 'object') {
    let json: string;
    try {
      json = JSON.stringify(value);
    } catch {
      return '[object]';
    }
    if (/(passport|pinfl|pnfl|jshshir|card_number|phone)/.test(name)) return '[REDACTED]';
    return json.length > limit ? truncate(json, limit) : value;
  }

  if (typeof value === 'string') {
    if (name === 'card_number' || name.endsWith('_card_number')) return maskCardNumber(value);
    if (/(passport|pinfl|pnfl|jshshir)/.test(name)) return maskKeepLast(value, 3);
    if (name.includes('phone')) return maskPhone(value);
    return truncate(value, limit);
  }

  return value;
}

export type ColumnKind = 'date' | 'decimal' | 'timestamp' | 'generic';

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const NUMERIC_RE = /^-?\d+(\.\d+)?$/;

/** Ustun turini TypeORM metadata `type` dan aniqlaydi. */
export function columnKind(type: unknown): ColumnKind {
  if (type === Number) return 'decimal';
  if (typeof type !== 'string') return 'generic';
  const t = type.toLowerCase();
  if (t === 'date') return 'date';
  if (t === 'numeric' || t === 'decimal') return 'decimal';
  if (t.startsWith('timestamp')) return 'timestamp';
  return 'generic';
}

/** "100.00" va "100" teng; "007" va "7" — boshqa (satr sifatida), faqat decimal ustunlarda. */
function normalizeDecimal(v: string): string {
  if (!v.includes('.')) return v;
  return v.replace(/0+$/, '').replace(/\.$/, '');
}

function toDate(v: unknown): Date | null {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  if (typeof v === 'string' && v.length >= 10 && /^\d{4}-\d{2}-\d{2}/.test(v)) {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

function ymdOf(v: unknown): string | null {
  if (typeof v === 'string' && DATE_ONLY_RE.test(v)) return v;
  const d = toDate(v);
  return d ? toTashkentYmd(d) : null;
}

/** Ikki qiymat haqiqatan farq qiladimi (shovqin: tur/format farqlari hisobga olinmaydi). */
export function valuesEqual(a: unknown, b: unknown, kind: ColumnKind = 'generic'): boolean {
  const aNull = a === null || a === undefined;
  const bNull = b === null || b === undefined;
  if (aNull || bNull) return aNull && bNull;

  if (kind === 'date') {
    const ya = ymdOf(a);
    const yb = ymdOf(b);
    if (ya && yb) return ya === yb;
  }

  const aDate = a instanceof Date;
  const bDate = b instanceof Date;
  if (aDate || bDate) {
    // sana-only satr va Date: bir xil YYYY-MM-DD (Toshkent) bo'lsa teng
    const aOnly = typeof a === 'string' && DATE_ONLY_RE.test(a);
    const bOnly = typeof b === 'string' && DATE_ONLY_RE.test(b);
    if (aOnly || bOnly) return ymdOf(a) !== null && ymdOf(a) === ymdOf(b);
    const da = toDate(a);
    const db = toDate(b);
    return da !== null && db !== null && da.getTime() === db.getTime();
  }
  if (kind === 'timestamp' && typeof a === 'string' && typeof b === 'string') {
    const da = toDate(a);
    const db = toDate(b);
    if (da && db) return da.getTime() === db.getTime();
  }
  if (
    typeof a === 'string' &&
    typeof b === 'string' &&
    /^\d{4}-\d{2}-\d{2}T/.test(a) &&
    /^\d{4}-\d{2}-\d{2}T/.test(b)
  ) {
    const da = toDate(a);
    const db = toDate(b);
    if (da && db) return da.getTime() === db.getTime();
  }

  if (typeof a === 'object' || typeof b === 'object') {
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch {
      return false;
    }
  }

  // Objects were handled above; anything left is compared by its plain string form.
  // eslint-disable-next-line @typescript-eslint/no-base-to-string
  const aStr = String(a);
  // eslint-disable-next-line @typescript-eslint/no-base-to-string
  const bStr = String(b);
  const oneIsNumber = typeof a === 'number' || typeof b === 'number';
  if (kind === 'decimal' || oneIsNumber) {
    if (NUMERIC_RE.test(aStr) && NUMERIC_RE.test(bStr)) {
      return normalizeDecimal(aStr) === normalizeDecimal(bStr);
    }
  }
  return aStr === bStr;
}

export interface ColumnAccessor {
  propertyName: string;
  databaseName: string;
  type?: unknown;
  getEntityValue: (entity: unknown) => unknown;
}

function colKey(c: ColumnAccessor): string {
  return c.databaseName || c.propertyName;
}

/** UPDATE: faqat o'zgargan ustunlar. `candidates` berilsa (TypeORM updatedColumns) faqat shular tekshiriladi. */
export function diffForUpdate(
  columns: ColumnAccessor[],
  before: unknown,
  after: unknown,
  candidates?: ReadonlyArray<{ propertyName: string }>,
): EntityChangeMap {
  const allowed =
    candidates && candidates.length > 0 ? new Set(candidates.map((c) => c.propertyName)) : null;
  const out: EntityChangeMap = {};
  let n = 0;
  for (const col of columns) {
    const key = colKey(col);
    if (isIgnoredColumn(key)) continue;
    if (allowed && !allowed.has(col.propertyName)) continue;
    const next = col.getEntityValue(after);
    if (next === undefined) continue; // saqlashda qatnashmagan
    const prev = col.getEntityValue(before);
    if (valuesEqual(prev, next, columnKind(col.type))) continue;
    out[key] = {
      old: redactAndTruncate(key, prev),
      new: redactAndTruncate(key, next),
    };
    if (++n >= MAX_CHANGED_FIELDS) break;
  }
  return out;
}

/** CREATE: bo'sh bo'lmagan maydonlar (old = null). */
export function snapshotForCreate(columns: ColumnAccessor[], entity: unknown): EntityChangeMap {
  const out: EntityChangeMap = {};
  let n = 0;
  for (const col of columns) {
    const key = colKey(col);
    if (isIgnoredColumn(key) || CREATE_SKIP.has(key)) continue;
    const v = col.getEntityValue(entity);
    if (v === null || v === undefined) continue;
    if (Array.isArray(v) && v.length === 0) continue;
    out[key] = { old: null, new: redactAndTruncate(key, v, CHANGE_CREATE_TEXT_LIMIT) };
    if (++n >= MAX_CHANGED_FIELDS) break;
  }
  return out;
}

/** DELETE: o'chirilgan yozuvdagi oxirgi qiymatlar (new = null). */
export function snapshotForDelete(columns: ColumnAccessor[], entity: unknown): EntityChangeMap {
  const out: EntityChangeMap = {};
  let n = 0;
  for (const col of columns) {
    const key = colKey(col);
    if (isIgnoredColumn(key) || CREATE_SKIP.has(key)) continue;
    const v = col.getEntityValue(entity);
    if (v === null || v === undefined) continue;
    out[key] = { old: redactAndTruncate(key, v, CHANGE_CREATE_TEXT_LIMIT), new: null };
    if (++n >= MAX_CHANGED_FIELDS) break;
  }
  return out;
}

export function resolveSummary(
  meta: AuditedTableMeta,
  entity: Record<string, unknown> | null | undefined,
): string | null {
  if (!entity) return null;
  if (meta.entity_type === 'user') {
    const parts = ['last_name', 'first_name']
      .map((k) => (typeof entity[k] === 'string' ? entity[k].trim() : ''))
      .filter(Boolean);
    return parts.length ? parts.join(' ').slice(0, 512) : null;
  }
  for (const key of meta.summary_keys) {
    const v = entity[key];
    if (typeof v === 'string' && v.trim()) {
      const redacted = redactAndTruncate(key, v.trim(), 200);
      return typeof redacted === 'string' ? redacted.slice(0, 512) : null;
    }
  }
  return null;
}

/** is_deleted o'zgarishidan SOFT_DELETE / RESTORE ni aniqlaydi. */
export function classifyUpdateAction(
  changes: EntityChangeMap,
): 'UPDATE' | 'SOFT_DELETE' | 'RESTORE' {
  const flag = changes['is_deleted'];
  if (flag) {
    if (flag.new === true) return 'SOFT_DELETE';
    if (flag.new === false) return 'RESTORE';
  }
  return 'UPDATE';
}

/** Oddiy obyektlar (QueryBuilder/raw yo'llar uchun) orasidagi farq. */
export function diffPlain(
  before: Record<string, unknown> | null | undefined,
  after: Record<string, unknown>,
): EntityChangeMap {
  const out: EntityChangeMap = {};
  let n = 0;
  for (const [key, next] of Object.entries(after)) {
    if (next === undefined || isIgnoredColumn(key)) continue;
    const prev = before ? before[key] : null;
    if (valuesEqual(prev, next)) continue;
    out[key] = { old: redactAndTruncate(key, prev), new: redactAndTruncate(key, next) };
    if (++n >= MAX_CHANGED_FIELDS) break;
  }
  return out;
}

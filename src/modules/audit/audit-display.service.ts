import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { loadStaffDirectory, StaffDirectory } from '../../common/utils/staff-identity.util';
import { AUDITED_TABLES, columnKind, maskCardNumber, maskPhone } from './audit-change.util';
import {
  ACTION_LABELS_UZ,
  CODE_LABELS,
  ENTITY_TYPE_LABELS_UZ,
  fieldLabel,
  NESTED_SKIP,
  nestedLabel,
  roleLabel,
  SOURCE_LABELS_UZ,
} from './audit-labels';
import type { EntityChangeLog } from './entity-change-log.entity';

export interface DisplayField {
  field: string;
  label: string;
  old: string | null;
  new: string | null;
}

export interface ChangeDisplay {
  actor: string;
  role: string;
  entity: string;
  /** Yozuv nomi yoki raqami */
  record: string | null;
  action: string;
  source: string;
  fields: DisplayField[];
}

export type ChangeLike = Pick<
  EntityChangeLog,
  'entity_type' | 'action' | 'changes' | 'user_id' | 'username' | 'role' | 'source' | 'summary'
>;

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const UUID_RE = new RegExp(`^${UUID}$`, 'i');
const UUID_ANY_RE = new RegExp(UUID, 'gi');
const ISO_TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export const DELETED_RECORD = 'o‘chirilgan yozuv';
export const NO_ACCESS = 'boshqa tuman yozuvi';
const REDACTED = 'yashirilgan';

/** Bazada FK bo'lmagan yoki ichki ro'yxat (JSON) ichida keladigan havolalar */
const EXTRA_REFS: Record<string, string> = {
  bank_id: 'banks',
  card_id: 'cards',
  citizen_id: 'citizens',
  crime_id: 'crimes',
  deleted_by_id: 'users',
  district_id: 'districts',
  external_system_id: 'external_systems',
  import_batch_id: 'flow_import_batches',
  owner_id: 'citizens',
  payment_provider_id: 'payment_providers',
  phone_id: 'phones',
  receiver_identifier_id: 'digital_identifiers',
  transfer_id: 'transfers',
  root_application_id: 'applications',
};

/** Jadval -> yozuvning ko'rinadigan nomi (SQL). Ro'yxatda yo'q jadval uchun `name`. */
const NAME_SQL: Record<string, string> = {
  applications: 't.application_number',
  auth: 't.username',
  users: `CONCAT_WS(' ', t.last_name, t.first_name)`,
  cards: `COALESCE(NULLIF(t.card_number, ''), t.masked_number)`,
  citizens: 't.full_name',
  crimes: `COALESCE(NULLIF(t.article, ''), t.title)`,
  criminal_cases: 't.case_number',
  detected_crimes: 't.case_number',
  digital_identifiers: 't.raw_value',
  flow_import_batches: 't.file_name',
  investigators: 't.full_name',
  merchants: 't.code',
  payment_terminals: 't.code',
  phones: 't.phone_number',
  transfers: `CONCAT_WS(' ', t.amount::text, t.currency)`,
};

/** Tuman hodimi faqat o'z tumaniga tegishli yozuvning nomini ko'radi */
const SCOPE_SQL: Record<string, string> = {
  applications: 't.district_id = ANY($2::uuid[])',
  citizens: `(t.district_id = ANY($2::uuid[]) OR EXISTS (
    SELECT 1 FROM applications a
    WHERE a.citizen_id = t.id AND a.is_deleted = false AND a.district_id = ANY($2::uuid[])))`,
  criminal_cases: '(t.district_id = ANY($2::uuid[]) OR t.cyber_district_id = ANY($2::uuid[]))',
  detected_crimes: `EXISTS (SELECT 1 FROM criminal_cases cc WHERE cc.id = t.criminal_case_id
    AND (cc.district_id = ANY($2::uuid[]) OR cc.cyber_district_id = ANY($2::uuid[])))`,
};

/** Tur -> jadval; dosyeda telefon va identifikator ham ochiladi */
const TABLE_OF: Record<string, string> = {
  ...Object.fromEntries(Object.entries(AUDITED_TABLES).map(([t, m]) => [m.entity_type, t])),
  phone: 'phones',
  identifier: 'digital_identifiers',
};

const NESTED_FIRST = ['phone_id', 'citizen_id', 'evidence_type', 'measure_type', 'title'];

interface ColumnInfo {
  kind: ReturnType<typeof columnKind>;
  ref: string | null;
}

/** "9997928.00" -> "9 997 928" */
export function formatAmount(raw: string | number): string {
  const text = String(raw);
  if (!/^-?\d+(\.\d+)?$/.test(text)) return text;
  const [whole, fraction = ''] = text.split('.');
  const cents = fraction.replace(/0+$/, '');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return cents ? `${grouped}.${cents}` : grouped;
}

/** Toshkent vaqti; soat 00:00 (Toshkent yoki UTC) — faqat sana kiritilgan degani */
export function formatMoment(raw: string): string {
  const day = YMD_RE.exec(raw);
  if (day) return `${day[3]}.${day[2]}.${day[1]}`;
  const at = new Date(raw);
  if (Number.isNaN(at.getTime())) return raw;
  const local = new Date(at.getTime() + 5 * 3600_000).toISOString();
  const [, y, m, d] = /^(\d{4})-(\d{2})-(\d{2})/.exec(local) ?? [];
  const time = local.slice(11, 16);
  const dateOnly = time === '00:00' || raw.slice(11, 19) === '00:00:00';
  return dateOnly ? `${d}.${m}.${y}` : `${d}.${m}.${y} ${time}`;
}

/** `860012******1234` -> `8600 12** **** 1234` */
const groupCard = (masked: string) => masked.replace(/\s/g, '').replace(/(.{4})(?=.)/g, '$1 ');

const maskCards = (text: string) =>
  text.replace(/\d(?:[ -]?\d){12,18}/g, (run) => maskCardNumber(run));

/** ID -> nom lug'ati: bitta javob uchun har jadvalga bitta so'rov bilan to'ldiriladi */
export class DisplayNames {
  constructor(
    readonly staff: StaffDirectory,
    private readonly names: ReadonlyMap<string, ReadonlyMap<string, string>>,
    private readonly columns: ReadonlyMap<string, ReadonlyMap<string, ColumnInfo>>,
  ) {}

  describe(log: ChangeLike): ChangeDisplay {
    const fields: DisplayField[] = [];
    for (const [field, change] of Object.entries(log.changes ?? {})) {
      // Murojaatning eski `status` kodi `status_id` bilan birga o'zgaradi — bir marta ko'rsatiladi
      if (field === 'status' && log.changes?.status_id) continue;
      fields.push({
        field,
        label: fieldLabel(log.entity_type, field),
        old: this.value(log.entity_type, field, change.old),
        new: this.value(log.entity_type, field, change.new),
      });
    }
    return {
      actor: this.staff.displayName(log.user_id, log.username),
      role: roleLabel(log.role),
      entity: ENTITY_TYPE_LABELS_UZ[log.entity_type] ?? 'Yozuv',
      record: log.summary ? this.scrub(log.summary) : null,
      action: ACTION_LABELS_UZ[log.action] ?? log.action,
      source: SOURCE_LABELS_UZ[log.source] ?? 'Tizim',
      fields,
    };
  }

  private value(entityType: string, field: string, raw: unknown): string | null {
    if (raw === null || raw === undefined || raw === '') return null;
    if (raw === '[REDACTED]') return REDACTED;
    const info = this.columns.get(entityType)?.get(field);
    if (typeof raw === 'object') return this.nested(raw) || null;
    if (typeof raw === 'boolean') return raw ? 'Ha' : 'Yo‘q';
    if (typeof raw !== 'string' && typeof raw !== 'number') return null;
    const text = String(raw);
    if (info?.ref && UUID_RE.test(text)) return this.nameOf(info.ref, text);
    if (field === 'card_number') return groupCard(text);
    const code = CODE_LABELS[field]?.[text];
    if (code) return code;
    if (info?.kind === 'decimal') return formatAmount(raw);
    if (info?.kind === 'date' || info?.kind === 'timestamp') return formatMoment(text);
    // Uzun JSON jurnalda matn bo'lib qirqiladi — ichidagi karta raqamlari ham niqoblanadi
    if (/^[[{]/.test(text)) return this.scrub(maskCards(text));
    return this.scrub(YMD_RE.test(text) ? formatMoment(text) : text);
  }

  private nested(raw: unknown, key = ''): string {
    if (raw === null || raw === undefined || raw === '') return '';
    if (typeof raw === 'boolean') return raw ? 'Ha' : 'Yo‘q';
    if (typeof raw === 'string' || typeof raw === 'number') {
      const text = String(raw);
      if (UUID_RE.test(text)) {
        const table = EXTRA_REFS[key];
        return table ? this.nameOf(table, text) : this.scrub(text);
      }
      if (ISO_TS_RE.test(text)) return formatMoment(text);
      return CODE_LABELS[key]?.[text] ?? this.scrub(maskCards(text));
    }
    if (Array.isArray(raw)) {
      return raw
        .map((item) => this.nested(item))
        .filter(Boolean)
        .join('\n');
    }
    const item = raw as Record<string, unknown>;
    // {field_label|label, value, note}: maydonning o'z nomi bor
    const own = item.field_label ?? item.label;
    const skip = new Set<string>();
    const parts: string[] = [];
    if (typeof own === 'string' && own) {
      ['field_label', 'label', 'value', 'type'].forEach((k) => skip.add(k));
      const refs = Object.keys(item).filter((k) => k.endsWith('_id') && item[k]);
      refs.forEach((k) => skip.add(k));
      const value =
        this.nested(item.value) || refs.map((k) => this.nested(item[k], k)).join(', ') || '—';
      parts.push(`${own}: ${value}`);
    }
    const rest = Object.keys(item).filter((k) => !skip.has(k) && !NESTED_SKIP.has(k));
    // jsonb kalitlar tartibini saqlamaydi: elementni tanitadigan qismi birinchi turadi
    const rank = (k: string) => (NESTED_FIRST.includes(k) ? NESTED_FIRST.indexOf(k) : 99);
    rest.sort((a, b) => rank(a) - rank(b));
    const shown = rest.map((k) => [k, this.nested(item[k], k)] as const).filter(([, v]) => v);
    if (parts.length === 0 && shown.length === 1) return shown[0][1];
    return [...parts, ...shown.map(([k, v]) => `${nestedLabel(k)}: ${v}`)].join(', ');
  }

  private nameOf(table: string, id: string): string {
    if (table === 'users') return this.staff.fromUserId(id)?.name ?? 'o‘chirilgan hodim';
    if (table === 'auth') return this.staff.fromLog(id)?.name ?? 'o‘chirilgan hodim';
    return this.names.get(table)?.get(id) ?? DELETED_RECORD;
  }

  /** Matn ichida qolib ketgan ichki kod ekranga chiqmaydi */
  private scrub(text: string): string {
    return text.replace(
      UUID_ANY_RE,
      (id) => (this.staff.fromUserId(id) ?? this.staff.fromLog(id))?.name ?? '…',
    );
  }
}

@Injectable()
export class AuditDisplayService {
  private columns: Map<string, Map<string, ColumnInfo>> | null = null;

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /** entity_type -> ustun -> turi va qaysi jadvalga ishora qilishi (TypeORM metama'lumotidan) */
  columnInfo(): ReadonlyMap<string, ReadonlyMap<string, ColumnInfo>> {
    if (this.columns) return this.columns;
    const out = new Map<string, Map<string, ColumnInfo>>();
    for (const meta of this.dataSource.entityMetadatas) {
      const audited = AUDITED_TABLES[meta.tableName];
      if (!audited) continue;
      const refs = new Map<string, string>();
      for (const fk of meta.foreignKeys) {
        for (const c of fk.columns) refs.set(c.databaseName, fk.referencedEntityMetadata.tableName);
      }
      out.set(
        audited.entity_type,
        new Map(
          meta.columns.map((c) => [
            c.databaseName,
            {
              kind: columnKind(c.type),
              ref: refs.get(c.databaseName) ?? EXTRA_REFS[c.databaseName] ?? null,
            },
          ]),
        ),
      );
    }
    this.columns = out;
    return out;
  }

  /** `allowedDistrictIds`: null — cheklanmagan rol */
  async load(
    logs: ReadonlyArray<ChangeLike>,
    allowedDistrictIds: string[] | null = null,
  ): Promise<DisplayNames> {
    const columns = this.columnInfo();
    const wanted = new Map<string, Set<string>>();
    const want = (table: string | null | undefined, id: unknown) => {
      if (!table || table === 'users' || table === 'auth') return;
      if (typeof id !== 'string' || !UUID_RE.test(id)) return;
      const set = wanted.get(table) ?? new Set<string>();
      wanted.set(table, set.add(id));
    };
    const walk = (value: unknown) => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === 'object') {
        for (const [k, v] of Object.entries(value)) {
          if (typeof v === 'object') walk(v);
          else want(EXTRA_REFS[k], v);
        }
      }
    };
    for (const log of logs) {
      const info = columns.get(log.entity_type);
      for (const [field, change] of Object.entries(log.changes ?? {})) {
        for (const v of [change.old, change.new]) {
          if (typeof v === 'object') walk(v);
          else want(info?.get(field)?.ref, v);
        }
      }
    }

    const [staff, ...loaded] = await Promise.all([
      loadStaffDirectory(this.dataSource),
      ...[...wanted].map(async ([table, ids]) => {
        const scope = allowedDistrictIds ? SCOPE_SQL[table] : undefined;
        const rows = await this.dataSource.query<
          Array<{ id: string; name: string | null; visible: boolean }>
        >(
          `SELECT t.id::text AS id, ${NAME_SQL[table] ?? 't.name'} AS name, ${scope ?? 'true'} AS visible
           FROM "${table}" t WHERE t.id = ANY($1::uuid[])`,
          scope ? [[...ids], allowedDistrictIds] : [[...ids]],
        );
        const names = new Map(
          rows.map((r) => [r.id, r.visible ? this.present(table, r.name) : NO_ACCESS]),
        );
        return [table, names] as const;
      }),
    ]);
    return new DisplayNames(staff, new Map(loaded), columns);
  }

  /** `tur:id` -> yozuv nomi va o'chirilganmi (cheklanmagan rollar uchun). Topilmagani qaytmaydi. */
  async recordNames(
    refs: ReadonlyArray<{ entity_type: string | null; entity_id: string | null }>,
  ): Promise<Map<string, { name: string; deleted: boolean }>> {
    const wanted = new Map<string, Set<string>>();
    for (const { entity_type, entity_id } of refs) {
      if (!entity_type || !entity_id || !UUID_RE.test(entity_id) || !TABLE_OF[entity_type])
        continue;
      wanted.set(entity_type, (wanted.get(entity_type) ?? new Set()).add(entity_id));
    }
    const out = new Map<string, { name: string; deleted: boolean }>();
    await Promise.all(
      [...wanted].map(async ([type, ids]) => {
        const table = TABLE_OF[type];
        const rows = await this.dataSource.query<
          Array<{ id: string; name: string | null; deleted: boolean }>
        >(
          `SELECT t.id::text AS id, ${NAME_SQL[table] ?? `COALESCE(to_jsonb(t)->>'name', to_jsonb(t)->>'title')`} AS name,
                  (COALESCE((to_jsonb(t)->>'is_deleted')::boolean, false)
                    OR to_jsonb(t)->>'deleted_at' IS NOT NULL) AS deleted
           FROM "${table}" t WHERE t.id = ANY($1::uuid[])`,
          [[...ids]],
        );
        for (const r of rows) {
          out.set(`${type}:${r.id}`, { name: this.present(table, r.name), deleted: r.deleted });
        }
      }),
    );
    return out;
  }

  private present(table: string, name: string | null): string {
    const text = name?.trim();
    if (!text) return 'nomsiz yozuv';
    if (table === 'cards') {
      return groupCard(text.replace(/\D/g, '').length >= 13 ? maskCardNumber(text) : text);
    }
    if (table === 'phones') return maskPhone(text);
    if (table === 'digital_identifiers') return maskCards(text);
    if (table === 'transfers') {
      const [amount, ...currency] = text.split(' ');
      return [formatAmount(amount), ...currency].join(' ');
    }
    return text;
  }
}

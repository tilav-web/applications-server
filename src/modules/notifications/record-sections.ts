import { Injectable } from '@nestjs/common';

import { isIgnoredColumn } from '../audit/audit-change.util';
import { AuditDisplayService } from '../audit/audit-display.service';
import { fieldLabel, HISTORY_HIDDEN_FIELDS } from '../audit/audit-labels';
import type { ResponsibilityEntityType } from '../responsibilities/responsibility.types';

/**
 * O'zgarish xabari yuboriladigan bo'limlar — YAGONA ro'yxat.
 * Yangi bo'lim qo'shish: shu yerga bitta tavsif + `RECORD_TABLES`, `HISTORY_SCOPE` va `LINK_COLUMN`
 * ga qator. Maydonlar jadval ustunlaridan o'zi yig'iladi, sozlama ekrani ham shundan chiziladi.
 */
export interface RecordSection {
  kind: ResponsibilityEntityType;
  /** entity_change_logs.entity_type */
  entity_type: string;
  label: string;
  /** "murojaat" — gap ichida */
  noun: string;
  path: string;
  /** Jadval ustuni bo'lmagan, lekin jurnalga yoziladigan ichki ro'yxatlar */
  extra_fields: readonly string[];
}

export const RECORD_SECTIONS: readonly RecordSection[] = [
  {
    kind: 'APPLICATION',
    entity_type: 'application',
    label: 'Murojaatlar',
    noun: 'murojaat',
    path: '/applications',
    extra_fields: ['custom_fields', 'external_systems', 'documents', 'document_text'],
  },
  {
    kind: 'CRIMINAL_CASE',
    entity_type: 'criminal_case',
    label: 'Qo‘zg‘atilgan jinoyatlar',
    noun: 'jinoyat ishi',
    path: '/criminal-cases',
    extra_fields: [],
  },
  {
    kind: 'DETECTED_CRIME',
    entity_type: 'detected_crime',
    label: 'Aniqlangan jinoyatlar',
    noun: 'aniqlangan jinoyat',
    path: '/detected-crimes',
    extra_fields: ['suspects', 'evidences', 'documents', 'document_text'],
  },
];

export type ChangeGroupKey =
  | 'status'
  | 'deadline'
  | 'decision'
  | 'crime'
  | 'money'
  | 'people'
  | 'region'
  | 'evidence'
  | 'text'
  | 'other';

const GROUPS: ReadonlyArray<{
  key: ChangeGroupKey;
  label: string;
  /** Hodim hech narsa tanlamagan bo'lsa xabar keladimi */
  on: boolean;
  fields: readonly string[];
}> = [
  {
    key: 'status',
    label: 'Holat',
    on: true,
    fields: [
      'status_id',
      'crime_status_id',
      'procedural_stage',
      'is_solved',
      'closed_at',
      'is_review_terminated',
      'record:delete',
      'record:restore',
    ],
  },
  {
    key: 'deadline',
    label: 'Muddat',
    on: true,
    fields: [
      'deadline_at',
      'sla_days',
      'extended_until',
      'extension_reason',
      'prosecutor_approval_number',
      'prosecutor_approval_date',
    ],
  },
  {
    key: 'decision',
    label: 'Qaror',
    on: true,
    fields: [
      'decision_number',
      'decision_date',
      'decision_label',
      'rejection_reason_id',
      'refusal_organ',
      'investigation_result',
      'card_approval_status',
      'previous_decision_numbers',
    ],
  },
  {
    key: 'crime',
    label: 'Jinoyat tasnifi',
    on: true,
    fields: [
      'crime_id',
      'crime_part',
      'crime_band',
      'crime_method_id',
      'crime_gravity',
      'crime_category_label',
      'qualification_type',
      'is_attempt_jk25',
      'mjtk_article',
      'classification',
      'criminal_case_id',
    ],
  },
  {
    key: 'money',
    label: 'Zarar va o‘tkazmalar',
    on: true,
    fields: [
      'damage_amount',
      'damage_currency',
      'estimated_damage',
      'transfer_id',
      'card_id',
      'transfer:add',
      'transfer:edit',
      'transfer:remove',
      'application_damage:add',
      'application_damage:edit',
      'application_damage:remove',
      'card:edit',
    ],
  },
  {
    key: 'people',
    label: 'Shaxslar',
    on: true,
    fields: [
      'citizen_id',
      'citizen:edit',
      'workplace_id',
      'work_position',
      'suspects',
      'suspect_tree',
      'victim_citizen_id',
      'victim_full_name',
      'victim_birth_date',
      'investigator_id',
      'investigating_organ_id',
      'detected_by_id',
    ],
  },
  {
    key: 'region',
    label: 'Hudud',
    on: true,
    fields: ['district_id', 'neighborhood_id', 'cyber_district_id', 'region_name', 'sector'],
  },
  {
    key: 'evidence',
    label: 'Dalil va hujjatlar',
    on: false,
    fields: [
      'documents',
      'document_text',
      'evidences',
      'measures',
      'platform',
      'channel_or_source_url',
      'external_systems',
    ],
  },
  {
    key: 'text',
    label: 'Matn va izohlar',
    on: false,
    fields: [
      'title',
      'description',
      'fabula',
      'officer_notes',
      'decision_note',
      'awareness_note',
      'repeat_reason',
      'termination_note',
      'custom_fields',
    ],
  },
  { key: 'other', label: 'Boshqa', on: false, fields: [] },
];

const GROUP_OF = new Map(GROUPS.flatMap((g) => g.fields.map((f) => [f, g.key] as const)));

/** Yozuvga bog'liq o'zgarishlar: ustun emas, harakat */
const EVENT_LABELS: Record<string, string> = {
  'record:delete': 'Yozuv o‘chirildi',
  'record:restore': 'Yozuv tiklandi',
  'transfer:add': 'O‘tkazma qo‘shildi',
  'transfer:edit': 'O‘tkazma o‘zgardi',
  'transfer:remove': 'O‘tkazma olib tashlandi',
  'application_damage:add': 'Zarar qo‘shildi',
  'application_damage:edit': 'Zarar o‘zgardi',
  'application_damage:remove': 'Zarar olib tashlandi',
  'card:edit': 'Karta ma’lumoti o‘zgardi',
  'citizen:edit': 'Fuqaro ma’lumoti o‘zgardi',
};

/** Hodimga ma'no bermaydigan ustunlar (tarixda ham yo'q) */
const SKIPPED = new Set([...HISTORY_HIDDEN_FIELDS, 'id', 'created_at']);

export interface CatalogField {
  key: string;
  label: string;
}
export interface CatalogGroup {
  key: ChangeGroupKey;
  label: string;
  default_on: boolean;
  fields: CatalogField[];
}
export interface CatalogSection {
  kind: ResponsibilityEntityType;
  label: string;
  noun: string;
  groups: CatalogGroup[];
}

/** Eski matnli `status` ustuni `status_id` bilan birga yuradi — hodim uchun bitta maydon */
export function changeKey(field: string): string {
  return field === 'status' ? 'status_id' : field;
}

export function groupOf(key: string): ChangeGroupKey {
  return GROUP_OF.get(key) ?? 'other';
}

const RANK = new Map([...GROUPS.flatMap((g) => g.fields)].map((key, i) => [key, i]));
/** Xabardagi tartib: holat, muddat, qaror ... (sozlama ekranidagi bilan bir xil) */
export function rankOf(key: string): number {
  return RANK.get(key) ?? RANK.size;
}

const DEFAULT_ON = new Map(GROUPS.map((g) => [g.key, g.on]));
export function isOnByDefault(key: string): boolean {
  return DEFAULT_ON.get(groupOf(key)) ?? false;
}

/** Bo'limning tanlanadigan maydonlari: ustunlar + ichki ro'yxatlar + bog'liq harakatlar */
export function buildCatalogSection(
  section: RecordSection,
  columns: Iterable<string>,
): CatalogSection {
  const keys = new Set<string>();
  for (const c of [...columns, ...section.extra_fields]) {
    if (!SKIPPED.has(c) && !isIgnoredColumn(c)) keys.add(changeKey(c));
  }
  for (const e of Object.keys(EVENT_LABELS)) keys.add(e);
  // `fields` tartibi saqlanadi, ro'yxatda yo'q yangi ustun "Boshqa" oxiriga tushadi
  const ordered = [
    ...GROUPS.flatMap((g) => g.fields).filter((f) => keys.has(f)),
    ...[...keys].filter((k) => !GROUP_OF.has(k)),
  ];
  return {
    kind: section.kind,
    label: section.label,
    noun: section.noun,
    groups: GROUPS.map((g) => ({
      key: g.key,
      label: g.label,
      default_on: g.on,
      fields: ordered
        .filter((k) => groupOf(k) === g.key)
        .map((key) => ({
          key,
          label: EVENT_LABELS[key] ?? fieldLabel(section.entity_type, key),
        })),
    })).filter((g) => g.fields.length > 0),
  };
}

@Injectable()
export class RecordSectionsService {
  private catalog: CatalogSection[] | null = null;

  constructor(private readonly display: AuditDisplayService) {}

  getCatalog(): CatalogSection[] {
    this.catalog ??= RECORD_SECTIONS.map((s) =>
      buildCatalogSection(s, this.display.columnInfo().get(s.entity_type)?.keys() ?? []),
    );
    return this.catalog;
  }
}

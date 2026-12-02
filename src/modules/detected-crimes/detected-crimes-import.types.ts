import { CrimeGravity } from '../../common/enums/crime-gravity.enum';
import {
  type DetectedCrimeMeasureType,
  DetectedCrimeQualification,
} from './entities/detected-crime.entity';
import type { EvidenceType } from './entities/detected-crime-evidence.entity';
import type { DetentionStatus, SuspectCrimeRole } from './entities/detected-crime-suspect.entity';

export const DC_IMPORT_TEMPLATE_SIGNATURE = 'UVD_DETECTED_CRIMES_IMPORT_V1';
export const DC_IMPORT_SAMPLE_ROW_MARKER = '[NAMUNA]';
export const DC_IMPORT_MAX_ROWS = 500;
export const DC_IMPORT_MAX_FILE_SIZE_BYTES = 20 * 1024 * 1024;

export const DC_SHEET_NAMES = {
  CRIMES: '1. Aniqlangan jinoyatlar',
  SUSPECTS: '2. Gumonlanuvchilar',
  CLUES: '3. Raqamli izlar va Kartalar',
  MEASURES_EVIDENCES: '4. Choralar va Dalillar',
  GUIDE: "5. Yo'riqnoma va Enumlar",
  LISTS: '_Royxatlar',
} as const;

export type DcImportDropdownKey =
  | 'yes_no'
  | 'sectors'
  | 'districts'
  | 'neighborhoods'
  | 'crimes'
  | 'crime_methods'
  | 'detection_sources'
  | 'department_services'
  | 'crime_statuses'
  | 'decision_types'
  | 'investigating_organs'
  | 'investigators'
  | 'officers'
  | 'qualification_types'
  | 'crime_gravities'
  | 'card_statuses'
  | 'genders'
  | 'suspect_roles'
  | 'detention_statuses'
  | 'suspect_fields'
  | 'entry_kinds'
  | 'measure_and_evidence_types';

export type DcImportColumnGroup =
  'stat_core' | 'qualification' | 'location_organ' | 'operational' | 'suspect' | 'notes';

export interface DcImportColumnDef {
  key: string;
  header: string;
  width: number;
  group: DcImportColumnGroup;
  required?: boolean;
  dropdownKey?: DcImportDropdownKey;
  isTextFormat?: boolean;
  sampleValue?: string | number | null;
}

export const DC_YES_NO_LABELS = {
  yes: 'Ha',
  no: "Yo'q",
} as const;

export const DC_GENDER_LABELS: Record<'male' | 'female', string> = {
  male: 'Erkak',
  female: 'Ayol',
};

export const DC_QUALIFICATION_LABELS: Record<DetectedCrimeQualification, string> = {
  [DetectedCrimeQualification.CRIMINAL]: 'Jinoyat (JK)',
  [DetectedCrimeQualification.PRE_INVESTIGATION]: 'Tekshiruvda',
  [DetectedCrimeQualification.ADMINISTRATIVE]: "Ma'muriy (MJTK)",
};

export const DC_GRAVITY_LABELS: Record<CrimeGravity, string> = {
  [CrimeGravity.UNCHA_OGIR_BOLMAGAN]: "Uncha og'ir bo'lmagan",
  [CrimeGravity.ORTA_OGIR]: "O'rta og'ir",
  [CrimeGravity.OGIR]: "Og'ir",
  [CrimeGravity.JUDA_OGIR]: "O'ta og'ir",
};

export const DC_CARD_STATUS_OPTIONS = ['Tasdiqlangan', 'Tasdiqlanmagan', 'Yangi'] as const;

export const DC_SUSPECT_ROLE_LABELS: Record<SuspectCrimeRole, string> = {
  TASHKILOTCHI: 'Tashkilotchi',
  ADMIN: 'Admin / Operator',
  IJROCHI: 'Ijrochi',
  VOSITACHI: 'Vositachi (Drop)',
  KARTA_EGASI: 'Karta egasi (Dropper)',
  BOSHQA: 'Boshqa',
};

export const DC_DETENTION_STATUS_LABELS: Record<DetentionStatus, string> = {
  USHLANGAN: 'Ushlangan (Qamoqda)',
  QIDIRUVDA: 'Qidiruvda',
  TILXATDA: 'Munosib xulq-atvor tilxatida',
  OZODLIKDA: 'Ozodlikda',
  ANIQLANMOQDA: 'Aniqlanmoqda',
};

export const DC_ENTRY_KIND_LABELS = {
  MEASURE: "Ko'rilgan chora",
  EVIDENCE: 'Ashyoviy dalil',
} as const;

export const DC_MEASURE_TYPE_LABELS: Record<DetectedCrimeMeasureType, string> = {
  CARD_BLOCKED: 'Chora: Karta / bank hisobi bloklandi',
  CHANNEL_BLOCKED: 'Chora: Telegram kanal / bot / sayt bloklashga yuborildi',
  DEVICE_SEIZED: "Chora: Telefon / kompyuter olib qo'yildi",
  EXPERTISE_ORDERED: 'Chora: Ekspertiza tayinlandi',
  SUSPECT_DETAINED: 'Chora: Gumonlanuvchi ushlandi',
  SENT_TO_INVESTIGATION: "Chora: Tergovga yuborildi (JI qo'zg'atildi)",
  SENT_TO_COURT: 'Chora: Sudga yuborildi (MJTK / JK)',
  DAMAGE_RECOVERED: 'Chora: Zarar qoplandi',
  TRANSFERRED_AGENCY: "Chora: Boshqa organga o'tkazildi",
  OTHER: 'Chora: Boshqa operativ chora',
};

export const DC_EVIDENCE_TYPE_LABELS: Record<EvidenceType, string> = {
  PHONE: 'Dalil: Mobil telefon (IMEI)',
  LAPTOP_PC: 'Dalil: Noutbuk / Kompyuter',
  SIM_CARD: 'Dalil: SIM-karta',
  STORAGE_MEDIA: 'Dalil: Fleshka / Qattiq disk',
  CRYPTO_WALLET: 'Dalil: Kripto-hamyon / Birja akkaunti',
  BANK_CARD: 'Dalil: Plastik karta',
  SCREENSHOT_VIDEO: 'Dalil: Skrinshot / Video / Kanal yozuvi',
  DOCUMENT: 'Dalil: Hujjat / Bayonnoma',
  CASH: "Dalil: Naqd pul mablag'i",
  OTHER: 'Dalil: Boshqa ashyoviy dalil',
};

/**
 * 1-sahifa: Aniqlangan jinoyatlar (1-Shakl ustunlari + Davomidan qo'shiladigan tezkor ustunlar)
 */
export const DC_MAIN_IMPORT_COLUMNS: DcImportColumnDef[] = [
  // =========================================================================
  // 1-BLOK: Bog'lash va 1-Shakl identifikatorlari
  // =========================================================================
  {
    key: 'link_code',
    header: "Bog'lash kodi (№)",
    width: 16,
    group: 'stat_core',
    isTextFormat: true,
    sampleValue: DC_IMPORT_SAMPLE_ROW_MARKER,
  },
  {
    key: 'external_stat_id',
    header: 'id (Stat ID)',
    width: 16,
    group: 'stat_core',
    isTextFormat: true,
    sampleValue: '5877663',
  },
  {
    key: 'account_type',
    header: 'Hisob',
    width: 14,
    group: 'stat_core',
    sampleValue: 'Asosiy',
  },
  {
    key: 'ji_number',
    header: 'JI raqami',
    width: 24,
    group: 'stat_core',
    isTextFormat: true,
    sampleValue: '26102202/2026-00001',
  },

  // =========================================================================
  // 2-BLOK: Malakalash va Sanalar (1-Shakl mos ustunlari)
  // =========================================================================
  {
    key: 'jk25',
    header: 'JK 25 m.',
    width: 13,
    group: 'qualification',
    dropdownKey: 'yes_no',
    sampleValue: DC_YES_NO_LABELS.no,
  },
  {
    key: 'crime_article',
    header: 'JK moddasi *',
    width: 26,
    group: 'qualification',
    required: true,
    dropdownKey: 'crimes',
  },
  {
    key: 'crime_part',
    header: 'Qismi',
    width: 12,
    group: 'qualification',
    isTextFormat: true,
    sampleValue: '3',
  },
  {
    key: 'crime_band',
    header: 'Bandi',
    width: 12,
    group: 'qualification',
    isTextFormat: true,
    sampleValue: 'g',
  },
  {
    key: 'committed_at',
    header: 'Sodir etilgan vaqti',
    width: 19,
    group: 'stat_core',
    isTextFormat: true,
    sampleValue: '2026-11-20',
  },
  {
    key: 'committed_time_note',
    header: 'Sodir etilgan soati',
    width: 18,
    group: 'stat_core',
    isTextFormat: true,
    sampleValue: '14:30',
  },
  {
    key: 'decision_type',
    header: "Qo'zg'atish yoki rad etish (b/v)",
    width: 28,
    group: 'qualification',
    dropdownKey: 'decision_types',
  },
  {
    key: 'decision_date',
    header: "Qo'zg'atilgan vaqti",
    width: 18,
    group: 'stat_core',
    isTextFormat: true,
    sampleValue: '2026-11-25',
  },
  {
    key: 'registered_at',
    header: "Ro'yxatga olingan sana",
    width: 21,
    group: 'stat_core',
    isTextFormat: true,
    sampleValue: '2026-11-25 18:10:00',
  },

  // =========================================================================
  // 3-BLOK: Hudud, Organ va Tergovchi (1-Shakl mos ustunlari)
  // =========================================================================
  {
    key: 'district',
    header: 'Tuman *',
    width: 22,
    group: 'location_organ',
    required: true,
    dropdownKey: 'districts',
  },
  {
    key: 'neighborhood',
    header: 'Maxalla',
    width: 30,
    group: 'location_organ',
    dropdownKey: 'neighborhoods',
  },
  {
    key: 'sector',
    header: 'Sektor',
    width: 11,
    group: 'location_organ',
    dropdownKey: 'sectors',
    sampleValue: '1',
  },
  {
    key: 'card_approval_status',
    header: 'Kartochka statusi',
    width: 19,
    group: 'stat_core',
    dropdownKey: 'card_statuses',
    sampleValue: 'Tasdiqlangan',
  },
  {
    key: 'investigation_result',
    header: 'Tergov natijasi',
    width: 24,
    group: 'stat_core',
    sampleValue: '',
  },
  {
    key: 'crime_gravity',
    header: 'Tavsifi',
    width: 24,
    group: 'qualification',
    dropdownKey: 'crime_gravities',
    sampleValue: DC_GRAVITY_LABELS[CrimeGravity.OGIR],
  },
  {
    key: 'crime_category_label',
    header: 'Tasnifi',
    width: 22,
    group: 'qualification',
    sampleValue: 'Axborot texnologiyalari',
  },
  {
    key: 'investigating_organ',
    header: 'Organ',
    width: 30,
    group: 'location_organ',
    dropdownKey: 'investigating_organs',
  },
  {
    key: 'investigator',
    header: 'Kimning ish yurituvida FISH',
    width: 32,
    group: 'location_organ',
    dropdownKey: 'investigators',
  },
  {
    key: 'is_solved',
    header: 'Jinoyat fosh etilganmi',
    width: 18,
    group: 'stat_core',
    dropdownKey: 'yes_no',
    sampleValue: DC_YES_NO_LABELS.yes,
  },
  {
    key: 'description',
    header: 'Jinoyat matni *',
    width: 48,
    group: 'notes',
    required: true,
    sampleValue:
      "Noma'lum shaxs Telegram orqali zararli APK fayl yuborib, fuqaro plastik kartasidan pul mablag'larini yechib olgan.",
  },
  {
    key: 'cyber_district',
    header: 'Kiber jinoyat tumani',
    width: 22,
    group: 'location_organ',
    dropdownKey: 'districts',
  },

  // =========================================================================
  // 4-BLOK (DAVOMIDAN QO'SHILADIGAN USTUNLAR): Tezkor, Kiber va Ichki rekvizitlar
  // Xodim ushbu ustunlarni 1-sahifa davomida yoki tahliliy_hisobot.xlsx oxiriga qo'shib to'ldirishi mumkin
  // =========================================================================
  {
    key: 'title',
    header: 'Qisqacha mazmuni (Sarlavha)',
    width: 30,
    group: 'operational',
    sampleValue: '',
  },
  {
    key: 'case_number',
    header: 'Ichki ish raqami (AJ-...)',
    width: 20,
    group: 'operational',
    isTextFormat: true,
    sampleValue: '',
  },
  {
    key: 'detected_at',
    header: 'Aniqlangan sana',
    width: 16,
    group: 'operational',
    isTextFormat: true,
    sampleValue: '2026-11-25',
  },
  {
    key: 'qualification_type',
    header: 'Malakalash turi (Enum)',
    width: 22,
    group: 'operational',
    dropdownKey: 'qualification_types',
    sampleValue: DC_QUALIFICATION_LABELS[DetectedCrimeQualification.CRIMINAL],
  },
  {
    key: 'mjtk_article',
    header: 'MJTK moddasi',
    width: 18,
    group: 'operational',
    sampleValue: '',
  },
  {
    key: 'crime_method',
    header: 'Jinoyat sodir etish usuli',
    width: 34,
    group: 'operational',
    dropdownKey: 'crime_methods',
  },
  {
    key: 'detection_source',
    header: 'Aniqlash manbasi',
    width: 26,
    group: 'operational',
    dropdownKey: 'detection_sources',
  },
  {
    key: 'department_service',
    header: 'Sohaviy xizmat',
    width: 24,
    group: 'operational',
    dropdownKey: 'department_services',
  },
  {
    key: 'crime_status',
    header: 'Holat statusi',
    width: 24,
    group: 'operational',
    dropdownKey: 'crime_statuses',
  },
  {
    key: 'report_number',
    header: 'Bildirgi (Raport) №',
    width: 20,
    group: 'operational',
    isTextFormat: true,
    sampleValue: '',
  },
  {
    key: 'report_date',
    header: 'Bildirgi sanasi',
    width: 16,
    group: 'operational',
    isTextFormat: true,
    sampleValue: '',
  },
  {
    key: 'kusp_number',
    header: 'Shakl-1 / KUSP №',
    width: 20,
    group: 'operational',
    isTextFormat: true,
    sampleValue: '',
  },
  {
    key: 'platform',
    header: 'Platforma / Tarmoq',
    width: 20,
    group: 'operational',
    sampleValue: 'Telegram',
  },
  {
    key: 'channel_or_source_url',
    header: 'Kanal / Bot / Havola (URL)',
    width: 30,
    group: 'operational',
    isTextFormat: true,
    sampleValue: 'https://t.me/example_bot',
  },
  {
    key: 'estimated_damage',
    header: 'Taxminiy zarar summasi (UZS)',
    width: 22,
    group: 'operational',
    sampleValue: 8500000,
  },
  {
    key: 'sla_days',
    header: 'Nazorat muddati (SLA kun)',
    width: 20,
    group: 'operational',
    sampleValue: 10,
  },
  {
    key: 'detected_by',
    header: 'Aniqlagan xodim (F.I.SH)',
    width: 28,
    group: 'operational',
    dropdownKey: 'officers',
  },
  {
    key: 'officer_notes',
    header: 'Xodim izohi (Tezkor qaydlar)',
    width: 34,
    group: 'notes',
    sampleValue: '',
  },
  {
    key: 'decision_note',
    header: "Qaror bo'yicha izoh",
    width: 28,
    group: 'notes',
    sampleValue: '',
  },

  // =========================================================================
  // 5-BLOK (DAVOMIDAN QO'SHILADIGAN): Asosiy gumonlanuvchi va firibgar izi (1-sahifa ichida)
  // Bir nechta bo'lsa 2- va 3-sahifalarga yoziladi
  // =========================================================================
  {
    key: 'suspect_full_name',
    header: 'Gumonlanuvchi (F.I.SH)',
    width: 30,
    group: 'suspect',
    sampleValue: "Karimov Jasur Anvar o'g'li",
  },
  {
    key: 'suspect_phone',
    header: 'Gumonlanuvchi telefoni',
    width: 20,
    group: 'suspect',
    isTextFormat: true,
    sampleValue: '+998901234567',
  },
  {
    key: 'suspect_passport',
    header: 'Gumonlanuvchi pasporti',
    width: 19,
    group: 'suspect',
    isTextFormat: true,
    sampleValue: 'AD1234567',
  },
  {
    key: 'suspect_pinfl',
    header: 'Gumonlanuvchi JSHSHIR',
    width: 19,
    group: 'suspect',
    isTextFormat: true,
    sampleValue: '31506981234567',
  },
  {
    key: 'suspect_birth_date',
    header: "Gumonlanuvchi tug'ilgan sanasi",
    width: 18,
    group: 'suspect',
    isTextFormat: true,
    sampleValue: '1998-06-15',
  },
  {
    key: 'suspect_gender',
    header: 'Gumonlanuvchi jinsi',
    width: 16,
    group: 'suspect',
    dropdownKey: 'genders',
    sampleValue: DC_GENDER_LABELS.male,
  },
  {
    key: 'suspect_role',
    header: 'Jinoyatdagi roli',
    width: 22,
    group: 'suspect',
    dropdownKey: 'suspect_roles',
    sampleValue: DC_SUSPECT_ROLE_LABELS.IJROCHI,
  },
  {
    key: 'suspect_detention',
    header: 'Ehtiyot chorasi / Holati',
    width: 24,
    group: 'suspect',
    dropdownKey: 'detention_statuses',
    sampleValue: DC_DETENTION_STATUS_LABELS.USHLANGAN,
  },
  {
    key: 'suspect_clue_value',
    header: 'Asosiy firibgar kartasi / Raqamli iz',
    width: 28,
    group: 'suspect',
    isTextFormat: true,
    sampleValue: '9860123456789012',
  },
];

/**
 * 2-sahifa: Gumonlanuvchilar (Bir jinoyatga bir nechta gumonlanuvchi biriktirish uchun)
 */
export const DC_SUSPECT_IMPORT_COLUMNS: DcImportColumnDef[] = [
  {
    key: 'crime_ref',
    header: "Jinoyat bog'lash kodi / JI № / Stat ID *",
    width: 30,
    group: 'stat_core',
    required: true,
    isTextFormat: true,
    sampleValue: DC_IMPORT_SAMPLE_ROW_MARKER,
  },
  {
    key: 'full_name',
    header: 'Gumonlanuvchi (F.I.SH) *',
    width: 32,
    group: 'suspect',
    required: true,
    sampleValue: "Toshmatov Sardor Olim o'g'li",
  },
  {
    key: 'phone',
    header: 'Telefon raqami **',
    width: 20,
    group: 'suspect',
    isTextFormat: true,
    sampleValue: '+998911234567',
  },
  {
    key: 'passport',
    header: 'Pasport seriya/raqami **',
    width: 20,
    group: 'suspect',
    isTextFormat: true,
    sampleValue: 'AC7654321',
  },
  {
    key: 'pinfl',
    header: 'JSHSHIR (PINFL) **',
    width: 20,
    group: 'suspect',
    isTextFormat: true,
    sampleValue: '32004991234567',
  },
  {
    key: 'birth_date',
    header: "Tug'ilgan sanasi",
    width: 16,
    group: 'suspect',
    isTextFormat: true,
    sampleValue: '1999-04-20',
  },
  {
    key: 'gender',
    header: 'Jinsi (Enum)',
    width: 14,
    group: 'suspect',
    dropdownKey: 'genders',
    sampleValue: DC_GENDER_LABELS.male,
  },
  {
    key: 'district',
    header: 'Yashash tumani',
    width: 22,
    group: 'location_organ',
    dropdownKey: 'districts',
  },
  {
    key: 'neighborhood',
    header: 'Yashash mahallasi (MFY)',
    width: 28,
    group: 'location_organ',
    dropdownKey: 'neighborhoods',
  },
  {
    key: 'address',
    header: 'Yashash manzili',
    width: 28,
    group: 'location_organ',
    sampleValue: "Mustaqillik ko'chasi, 15-uy",
  },
  {
    key: 'role_in_crime',
    header: 'Jinoyatdagi roli (Enum)',
    width: 24,
    group: 'suspect',
    dropdownKey: 'suspect_roles',
    sampleValue: DC_SUSPECT_ROLE_LABELS.KARTA_EGASI,
  },
  {
    key: 'detention_status',
    header: 'Ehtiyot chorasi / Holati (Enum)',
    width: 26,
    group: 'suspect',
    dropdownKey: 'detention_statuses',
    sampleValue: DC_DETENTION_STATUS_LABELS.TILXATDA,
  },
  {
    key: 'is_repeat_offender',
    header: 'Muqaddam sudlanganmi',
    width: 18,
    group: 'suspect',
    dropdownKey: 'yes_no',
    sampleValue: DC_YES_NO_LABELS.no,
  },
  {
    key: 'notes',
    header: 'Izoh',
    width: 34,
    group: 'notes',
    sampleValue: 'Plastik kartani Telegram orqali ijaraga bergan',
  },
];

/**
 * 3-sahifa: Raqamli izlar va Kartalar (suspect_tree + Global Intelligence sinxronizatsiyasi)
 */
export const DC_CLUE_IMPORT_COLUMNS: DcImportColumnDef[] = [
  {
    key: 'crime_ref',
    header: "Jinoyat bog'lash kodi / JI № / Stat ID *",
    width: 30,
    group: 'stat_core',
    required: true,
    isTextFormat: true,
    sampleValue: DC_IMPORT_SAMPLE_ROW_MARKER,
  },
  {
    key: 'field_type',
    header: 'Iz turi (Katalog) *',
    width: 28,
    group: 'operational',
    required: true,
    dropdownKey: 'suspect_fields',
  },
  {
    key: 'value',
    header: 'Qiymati *',
    width: 32,
    group: 'suspect',
    required: true,
    isTextFormat: true,
    sampleValue: '@scammer_account',
  },
  {
    key: 'note',
    header: 'Izoh',
    width: 36,
    group: 'notes',
    sampleValue: 'APK fayl tarqatilgan Telegram akkaunt',
  },
];

/**
 * 4-sahifa: Ko'rilgan choralar va Ashyoviy dalillar
 */
export const DC_MEASURE_EVIDENCE_IMPORT_COLUMNS: DcImportColumnDef[] = [
  {
    key: 'crime_ref',
    header: "Jinoyat bog'lash kodi / JI № / Stat ID *",
    width: 30,
    group: 'stat_core',
    required: true,
    isTextFormat: true,
    sampleValue: DC_IMPORT_SAMPLE_ROW_MARKER,
  },
  {
    key: 'entry_kind',
    header: 'Yozuv turi (Chora / Dalil) *',
    width: 24,
    group: 'operational',
    required: true,
    dropdownKey: 'entry_kinds',
    sampleValue: DC_ENTRY_KIND_LABELS.MEASURE,
  },
  {
    key: 'type_label',
    header: 'Chora yoki Dalil turi (Enum) *',
    width: 36,
    group: 'operational',
    required: true,
    dropdownKey: 'measure_and_evidence_types',
    sampleValue: DC_MEASURE_TYPE_LABELS.CARD_BLOCKED,
  },
  {
    key: 'title',
    header: 'Nomi / Mazmuni *',
    width: 34,
    group: 'operational',
    required: true,
    sampleValue: 'Firibgar plastik kartasi vaqtincha muzlatildi',
  },
  {
    key: 'identifier_or_ref',
    header: 'Hujjat № / IMEI / Seriya / Karta №',
    width: 28,
    group: 'suspect',
    isTextFormat: true,
    sampleValue: 'XAT-2026/145',
  },
  {
    key: 'event_date',
    header: 'Sana (YYYY-MM-DD)',
    width: 18,
    group: 'stat_core',
    isTextFormat: true,
    sampleValue: '2026-11-25',
  },
  {
    key: 'notes',
    header: 'Izoh',
    width: 36,
    group: 'notes',
    sampleValue: '',
  },
];

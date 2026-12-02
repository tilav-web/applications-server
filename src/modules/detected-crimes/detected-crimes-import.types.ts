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
 * 1-sahifa: Aniqlangan jinoyatlar
 * MUHIM: A dan AJ gacha (1..36-ustunlar) rasmiy 1-Shakl (tahliliy_hisobot.xlsx) bilan
 * 100% ustun-ma-ustun bir xil tartibda joylashtirilgan! Xodim tahliliy_hisobot.xlsx dagi
 * A6:AJ... qatorlarni shunchaki Ctrl+C qilib shablonning A3 katagiga Ctrl+V qilishi mumkin!
 * AK (37-ustun) dan boshlab esa davomidan qo'shiladigan tezkor va kiber ustunlar boshlanadi.
 */
export const DC_MAIN_IMPORT_COLUMNS: DcImportColumnDef[] = [
  // =========================================================================
  // A..AJ (1..36-USTUNLAR): 1-Shakl (tahliliy_hisobot.xlsx) bilan 1:1 mos ketma-ketlik
  // =========================================================================
  {
    key: 'external_stat_id', // 1 [A]
    header: 'id',
    width: 14,
    group: 'stat_core',
    isTextFormat: true,
    sampleValue: DC_IMPORT_SAMPLE_ROW_MARKER,
  },
  {
    key: 'account_type', // 2 [B]
    header: 'Hisob',
    width: 12,
    group: 'stat_core',
    sampleValue: 'Asosiy',
  },
  {
    key: 'ji_number', // 3 [C]
    header: 'JI raqami',
    width: 22,
    group: 'stat_core',
    isTextFormat: true,
    sampleValue: '26102202/2026-00001',
  },
  {
    key: 'jk25', // 4 [D]
    header: 'JK 25 m.',
    width: 11,
    group: 'qualification',
    dropdownKey: 'yes_no',
    sampleValue: '',
  },
  {
    key: 'crime_article', // 5 [E]
    header: 'JK moddasi *',
    width: 24,
    group: 'qualification',
    required: true,
    dropdownKey: 'crimes',
  },
  {
    key: 'crime_part', // 6 [F]
    header: 'Qismi',
    width: 11,
    group: 'qualification',
    isTextFormat: true,
    sampleValue: '3-qismi',
  },
  {
    key: 'crime_band', // 7 [G]
    header: 'Bandi',
    width: 11,
    group: 'qualification',
    isTextFormat: true,
    sampleValue: 'g',
  },
  {
    key: 'committed_at', // 8 [H]
    header: 'Sodir etilgan vaqti',
    width: 18,
    group: 'stat_core',
    isTextFormat: true,
    sampleValue: '20.11.2026',
  },
  {
    key: 'decision_type', // 9 [I]
    header: "Qo'zg'atish yoki rad etish (b/v)",
    width: 28,
    group: 'qualification',
    dropdownKey: 'decision_types',
  },
  {
    key: 'decision_date', // 10 [J]
    header: "Qo'zg'atilgan vaqti",
    width: 17,
    group: 'stat_core',
    isTextFormat: true,
    sampleValue: '25.11.2026',
  },
  {
    key: 'registered_at', // 11 [K]
    header: "Ro'yxatga olingan sana",
    width: 20,
    group: 'stat_core',
    isTextFormat: true,
    sampleValue: '25.11.2026 18:10:00',
  },
  {
    key: 'region', // 12 [L]
    header: 'Viloyat',
    width: 20,
    group: 'location_organ',
    sampleValue: 'Qashqadaryo viloyati',
  },
  {
    key: 'district', // 13 [M]
    header: 'Tuman *',
    width: 22,
    group: 'location_organ',
    required: true,
    dropdownKey: 'districts',
  },
  {
    key: 'neighborhood', // 14 [N]
    header: 'Maxalla',
    width: 28,
    group: 'location_organ',
    dropdownKey: 'neighborhoods',
  },
  {
    key: 'card_approval_status', // 15 [O]
    header: 'Kartochka statusi',
    width: 18,
    group: 'stat_core',
    dropdownKey: 'card_statuses',
    sampleValue: 'Tasdiqlangan',
  },
  {
    key: 'investigation_result', // 16 [P]
    header: 'Tergov natijasi',
    width: 22,
    group: 'stat_core',
    sampleValue: '',
  },
  {
    key: 'crime_gravity', // 17 [Q]
    header: 'Tavsifi',
    width: 22,
    group: 'qualification',
    dropdownKey: 'crime_gravities',
    sampleValue: DC_GRAVITY_LABELS[CrimeGravity.OGIR],
  },
  {
    key: 'crime_category_label', // 18 [R]
    header: 'Tasnifi',
    width: 22,
    group: 'qualification',
    sampleValue: 'Axborot texnologiyalari',
  },
  {
    key: 'investigating_organ', // 19 [S]
    header: 'Organ',
    width: 30,
    group: 'location_organ',
    dropdownKey: 'investigating_organs',
  },
  {
    key: 'investigator', // 20 [T]
    header: 'Kimning ish yurituvida FISH',
    width: 32,
    group: 'location_organ',
    dropdownKey: 'investigators',
  },
  {
    key: 'description', // 21 [U]
    header: 'Jinoyat matni *',
    width: 48,
    group: 'notes',
    required: true,
    sampleValue:
      "Noma'lum shaxs Telegram orqali zararli APK fayl yuborib, fuqaro plastik kartasidan pul mablag'larini yechib olgan.",
  },
  {
    key: 'sector', // 22 [V]
    header: 'Sektor',
    width: 10,
    group: 'location_organ',
    dropdownKey: 'sectors',
    sampleValue: '1',
  },
  {
    key: 'in_mahalla', // 23 [W]
    header: 'Mahalla hududida',
    width: 14,
    group: 'stat_core',
    sampleValue: '',
  },
  {
    key: 'public_place', // 24 [X]
    header: 'Jamoat joyi',
    width: 13,
    group: 'stat_core',
    sampleValue: '',
  },
  {
    key: 'special', // 25 [Y]
    header: 'Maxsus',
    width: 11,
    group: 'stat_core',
    sampleValue: '',
  },
  {
    key: 'nat_guard_type', // 26 [Z]
    header: 'Milliy gvardiya hudud turi',
    width: 18,
    group: 'stat_core',
    sampleValue: '',
  },
  {
    key: 'nat_guard_name', // 27 [AA]
    header: 'Milliy gvardiya hudud nomi',
    width: 18,
    group: 'stat_core',
    sampleValue: '',
  },
  {
    key: 'special_object_jiem', // 28 [AB]
    header: 'Maxsus obyekt yoki JIEM hududida',
    width: 20,
    group: 'stat_core',
    sampleValue: '',
  },
  {
    key: 'iib_flag', // 29 [AC]
    header: 'IIB',
    width: 10,
    group: 'stat_core',
    sampleValue: '1',
  },
  {
    key: 'is_cyber', // 30 [AD]
    header: 'Kiber',
    width: 10,
    group: 'stat_core',
    sampleValue: '1',
  },
  {
    key: 'market_area', // 31 [AE]
    header: 'Bozor hududi',
    width: 14,
    group: 'stat_core',
    sampleValue: '',
  },
  {
    key: 'cyber_district', // 32 [AF]
    header: 'Kiber jinoyat tumani',
    width: 20,
    group: 'location_organ',
    dropdownKey: 'districts',
  },
  {
    key: 'iio_flag', // 33 [AG]
    header: 'IIO',
    width: 10,
    group: 'stat_core',
    sampleValue: '1',
  },
  {
    key: 'rejected_organ', // 34 [AH]
    header: "Qo'zg'atishni rad qilgan organ",
    width: 20,
    group: 'stat_core',
    sampleValue: '',
  },
  {
    key: 'committed_time_note', // 35 [AI]
    header: 'Sodir etilgan soati',
    width: 16,
    group: 'stat_core',
    isTextFormat: true,
    sampleValue: '14:30',
  },
  {
    key: 'is_solved', // 36 [AJ]
    header: 'Jinoyat fosh etilganmi',
    width: 18,
    group: 'stat_core',
    dropdownKey: 'yes_no',
    sampleValue: DC_YES_NO_LABELS.yes,
  },

  // =========================================================================
  // AK..BM (37-USTUNDAN BOSHLAB): DAVOMIDAN QO'SHILADIGAN TEZKOR VA KIBER USTUNLAR
  // =========================================================================
  {
    key: 'link_code', // 37 [AK]
    header: "Bog'lash kodi (№)",
    width: 16,
    group: 'operational',
    isTextFormat: true,
    sampleValue: DC_IMPORT_SAMPLE_ROW_MARKER,
  },
  {
    key: 'crime_method', // 38 [AL]
    header: 'Jinoyat sodir etish usuli',
    width: 34,
    group: 'operational',
    dropdownKey: 'crime_methods',
  },
  {
    key: 'detection_source', // 39 [AM]
    header: 'Aniqlash manbasi',
    width: 26,
    group: 'operational',
    dropdownKey: 'detection_sources',
  },
  {
    key: 'estimated_damage', // 40 [AN]
    header: 'Taxminiy zarar summasi (UZS)',
    width: 22,
    group: 'operational',
    sampleValue: 8500000,
  },
  {
    key: 'platform', // 41 [AO]
    header: 'Platforma / Tarmoq',
    width: 20,
    group: 'operational',
    sampleValue: 'Telegram',
  },
  {
    key: 'channel_or_source_url', // 42 [AP]
    header: 'Kanal / Bot / Havola (URL)',
    width: 30,
    group: 'operational',
    isTextFormat: true,
    sampleValue: 'https://t.me/example_bot',
  },
  {
    key: 'officer_notes', // 43 [AQ]
    header: 'Xodim izohi (Tezkor qaydlar)',
    width: 34,
    group: 'notes',
    sampleValue: '',
  },
  {
    key: 'suspect_full_name', // 44 [AR]
    header: 'Gumonlanuvchi (F.I.SH)',
    width: 30,
    group: 'suspect',
    sampleValue: "Karimov Jasur Anvar o'g'li",
  },
  {
    key: 'suspect_phone', // 45 [AS]
    header: 'Gumonlanuvchi telefoni',
    width: 20,
    group: 'suspect',
    isTextFormat: true,
    sampleValue: '+998901234567',
  },
  {
    key: 'suspect_passport', // 46 [AT]
    header: 'Gumonlanuvchi pasporti',
    width: 19,
    group: 'suspect',
    isTextFormat: true,
    sampleValue: 'AD1234567',
  },
  {
    key: 'suspect_pinfl', // 47 [AU]
    header: 'Gumonlanuvchi JSHSHIR',
    width: 19,
    group: 'suspect',
    isTextFormat: true,
    sampleValue: '31506981234567',
  },
  {
    key: 'suspect_birth_date', // 48 [AV]
    header: "Gumonlanuvchi tug'ilgan sanasi",
    width: 18,
    group: 'suspect',
    isTextFormat: true,
    sampleValue: '1998-06-15',
  },
  {
    key: 'suspect_gender', // 49 [AW]
    header: 'Gumonlanuvchi jinsi',
    width: 16,
    group: 'suspect',
    dropdownKey: 'genders',
    sampleValue: DC_GENDER_LABELS.male,
  },
  {
    key: 'suspect_role', // 50 [AX]
    header: 'Jinoyatdagi roli',
    width: 22,
    group: 'suspect',
    dropdownKey: 'suspect_roles',
    sampleValue: DC_SUSPECT_ROLE_LABELS.IJROCHI,
  },
  {
    key: 'suspect_detention', // 51 [AY]
    header: 'Ehtiyot chorasi / Holati',
    width: 24,
    group: 'suspect',
    dropdownKey: 'detention_statuses',
    sampleValue: DC_DETENTION_STATUS_LABELS.USHLANGAN,
  },
  {
    key: 'suspect_clue_value', // 52 [AZ]
    header: 'Asosiy firibgar kartasi / Raqamli iz',
    width: 28,
    group: 'suspect',
    isTextFormat: true,
    sampleValue: '9860123456789012',
  },
  {
    key: 'crime_status', // 53 [BA]
    header: 'Holat statusi',
    width: 24,
    group: 'operational',
    dropdownKey: 'crime_statuses',
  },
  {
    key: 'department_service', // 54 [BB]
    header: 'Sohaviy xizmat',
    width: 24,
    group: 'operational',
    dropdownKey: 'department_services',
  },
  {
    key: 'detected_by', // 55 [BC]
    header: 'Aniqlagan xodim (F.I.SH)',
    width: 28,
    group: 'operational',
    dropdownKey: 'officers',
  },
  {
    key: 'sla_days', // 56 [BD]
    header: 'Nazorat muddati (SLA kun)',
    width: 20,
    group: 'operational',
    sampleValue: 10,
  },
  {
    key: 'report_number', // 57 [BE]
    header: 'Bildirgi (Raport) №',
    width: 20,
    group: 'operational',
    isTextFormat: true,
    sampleValue: '',
  },
  {
    key: 'report_date', // 58 [BF]
    header: 'Bildirgi sanasi',
    width: 16,
    group: 'operational',
    isTextFormat: true,
    sampleValue: '',
  },
  {
    key: 'kusp_number', // 59 [BG]
    header: 'Shakl-1 / KUSP №',
    width: 20,
    group: 'operational',
    isTextFormat: true,
    sampleValue: '',
  },
  {
    key: 'title', // 60 [BH]
    header: 'Qisqacha mazmuni (Sarlavha)',
    width: 30,
    group: 'operational',
    sampleValue: '',
  },
  {
    key: 'case_number', // 61 [BI]
    header: 'Ichki ish raqami (AJ-...)',
    width: 20,
    group: 'operational',
    isTextFormat: true,
    sampleValue: '',
  },
  {
    key: 'detected_at', // 62 [BJ]
    header: 'Aniqlangan sana',
    width: 16,
    group: 'operational',
    isTextFormat: true,
    sampleValue: '2026-11-25',
  },
  {
    key: 'qualification_type', // 63 [BK]
    header: 'Malakalash turi (Enum)',
    width: 22,
    group: 'operational',
    dropdownKey: 'qualification_types',
    sampleValue: DC_QUALIFICATION_LABELS[DetectedCrimeQualification.CRIMINAL],
  },
  {
    key: 'mjtk_article', // 64 [BL]
    header: 'MJTK moddasi',
    width: 18,
    group: 'operational',
    sampleValue: '',
  },
  {
    key: 'decision_note', // 65 [BM]
    header: "Qaror bo'yicha izoh",
    width: 28,
    group: 'notes',
    sampleValue: '',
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

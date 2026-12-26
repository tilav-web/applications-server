import * as crypto from 'node:crypto';

import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as ExcelJS from 'exceljs';
import { Repository } from 'typeorm';

import { CrimeGravity } from '../../common/enums/crime-gravity.enum';
import { Role } from '../../common/enums/role.enum';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { parseLocaleAmount } from '../../common/utils/amount-parse.util';
import { getAllowedDistrictIds } from '../../common/utils/district-scope.util';
import {
  normalizeForDualScriptSearch,
  pickNameBirthMatch,
  sqlDualScriptEquals,
} from '../../common/utils/dual-script-search.util';
import { formatUzbekName } from '../../common/utils/name-formatter.util';
import {
  classifyCardInput,
  isPgUniqueViolation,
  normalizeApostrophes,
  normalizePassport,
  normalizePinfl,
  normalizeUzPhone,
} from '../../common/utils/normalization.util';
import {
  excelSerialToTashkent,
  excelWallClockToTashkent,
  tashkentDayStart,
  toTashkentYmd,
} from '../../common/utils/tashkent-date.util';
import { cyrillicToLatinNormalized } from '../../common/utils/uzbek-latin.util';
import type { SuspectTreeNode } from '../applications/application.entity';
import { Citizen } from '../applications/citizens/citizen.entity';
import { Crime } from '../applications/crimes/crime.entity';
import { CrimeMethod } from '../applications/crimes/methods/crime-method.entity';
import { District } from '../applications/districts/district.entity';
import { Neighborhood } from '../applications/neighborhoods/neighborhood.entity';
import { SuspectFieldConfig } from '../applications/suspect-fields/suspect-field-config.entity';
import { Card } from '../applications/transfers/cards/card.entity';
import type { ImportProgressCallback } from '../import-jobs/import-job.types';
import { IntelligenceSyncService } from '../intelligence/intelligence-sync.service';
import { detectMobileOperator } from '../intelligence/utils/identifier-normalizer.util';
import { NotificationsService } from '../notifications/notifications.service';
import { SlaQueueService } from '../notifications/sla-queue.service';
import { User } from '../users/user.entity';
import { computeFabulaHash, generateDetectedCrimeCaseNumber } from './detected-crimes.service';
import {
  DC_DETENTION_STATUS_LABELS,
  DC_EVIDENCE_TYPE_LABELS,
  DC_IMPORT_SAMPLE_ROW_MARKER,
  DC_MEASURE_TYPE_LABELS,
  DC_QUALIFICATION_LABELS,
  DC_SUSPECT_ROLE_LABELS,
} from './detected-crimes-import.types';
import {
  DetectedCrime,
  type DetectedCrimeMeasure,
  type DetectedCrimeMeasureType,
  DetectedCrimeQualification,
  type DetectedCrimeStatFlags,
  type PreviousDecisionNumberEntry,
} from './entities/detected-crime.entity';
import {
  DetectedCrimeEvidence,
  type EvidenceType,
} from './entities/detected-crime-evidence.entity';
import { DetectedCrimeStatus } from './entities/detected-crime-status.entity';
import {
  DetectedCrimeSuspect,
  type DetentionStatus,
  type SuspectCrimeRole,
} from './entities/detected-crime-suspect.entity';
import { DetectionSource } from './entities/detection-source.entity';
import { InvestigatingOrgan } from './entities/investigating-organ.entity';
import { Investigator } from './entities/investigator.entity';
import { InvestigatingOrgansService } from './investigating-organs.service';
import { InvestigatorsService, parseInvestigatorRawLabel } from './investigators.service';

export type DetectedCrimeImportAction = 'NEW' | 'UPDATE_JI' | 'UPDATE_META' | 'UNCHANGED' | 'ERROR';

export interface DetectedCrimeImportOrphanError {
  sheet: string;
  rowNumber: number;
  crimeRef: string | null;
  message: string;
}

export interface DetectedCrimeImportPreviewRow {
  rowNumber: number;
  linkCode?: string | null;
  externalStatId: string | null;
  jiNumber: string | null;
  oldJiNumber: string | null;
  matchedCaseNumber: string | null;
  matchedId: string | null;
  matchReason: string | null;
  articleLabel: string | null;
  districtName: string | null;
  neighborhoodName: string | null;
  sector: number | null;
  committedAt: string | null;
  initiatedAt: string | null;
  organName: string | null;
  investigatorName: string | null;
  cardStatus: string | null;
  isSolved: boolean | null;
  suspectsCount?: number;
  cluesCount?: number;
  measuresCount?: number;
  evidencesCount?: number;
  action: DetectedCrimeImportAction;
  changes: string[];
  errors: string[];
  warnings?: string[];
}

export interface DetectedCrimeImportPreviewResponse {
  totalRows: number;
  newCount: number;
  updateJiCount: number;
  updateMetaCount: number;
  unchangedCount: number;
  errorCount: number;
  warningCount?: number;
  orphanErrorsCount?: number;
  detectedHeaderRow: number;
  rows: DetectedCrimeImportPreviewRow[];
  orphanErrors?: DetectedCrimeImportOrphanError[];
}

export interface DetectedCrimeImportCommitResponse {
  totalRows: number;
  createdCount: number;
  updatedJiCount: number;
  updatedMetaCount: number;
  unchangedCount: number;
  failedCount: number;
  linkedSuspectsCount?: number;
  linkedCluesCount?: number;
  linkedMeasuresCount?: number;
  linkedEvidencesCount?: number;
  jiUpdates: Array<{
    id: string;
    case_number: string | null;
    old_ji_number: string | null;
    new_ji_number: string;
    match_reason: string | null;
  }>;
  errors: Array<{
    rowNumber: number;
    jiNumber: string | null;
    messages: string[];
  }>;
  /** Qatorni to'xtatmagan ogohlantirishlar */
  warnings: Array<{
    rowNumber: number;
    jiNumber: string | null;
    messages: string[];
  }>;
}

type ColumnKey =
  | 'link_code'
  | 'external_stat_id'
  | 'account_type'
  | 'ji_number'
  | 'jk25'
  | 'crime_article'
  | 'crime_part'
  | 'crime_band'
  | 'committed_at'
  | 'decision_date'
  | 'registered_at'
  | 'region'
  | 'district'
  | 'neighborhood'
  | 'card_approval_status'
  | 'investigation_result'
  | 'crime_gravity'
  | 'crime_category_label'
  | 'investigating_organ'
  | 'investigator'
  | 'description'
  | 'sector'
  | 'in_mahalla'
  | 'public_place'
  | 'special'
  | 'nat_guard_type'
  | 'nat_guard_name'
  | 'special_object_jiem'
  | 'iib_flag'
  | 'is_cyber'
  | 'market_area'
  | 'cyber_district'
  | 'iio_flag'
  | 'rejected_organ'
  | 'committed_time_note'
  | 'is_solved'
  // Davomidan qo'shiladigan tezkor/ichki ustunlar
  | 'title'
  | 'case_number'
  | 'detected_at'
  | 'qualification_type'
  | 'mjtk_article'
  | 'crime_method'
  | 'detection_source'
  | 'crime_status'
  | 'report_number'
  | 'report_date'
  | 'kusp_number'
  | 'platform'
  | 'channel_or_source_url'
  | 'estimated_damage'
  | 'sla_days'
  | 'detected_by'
  | 'officer_notes'
  | 'decision_note'
  // 1-sahifa davomidagi asosiy gumonlanuvchi va iz ustunlari
  | 'suspect_full_name'
  | 'suspect_phone'
  | 'suspect_passport'
  | 'suspect_pinfl'
  | 'suspect_birth_date'
  | 'suspect_gender'
  | 'suspect_role'
  | 'suspect_detention'
  | 'suspect_clue_value';

const HEADER_ALIASES: Array<[ColumnKey, string[]]> = [
  ['link_code', ["bog'lash kodi (№)", "bog'lash kodi", 'boglash kodi']],
  ['external_stat_id', ['id', 'id (stat id)', 'stat id', 'tashqi id']],
  ['account_type', ['hisob']],
  [
    'ji_number',
    [
      'ji raqami',
      'ji raqami (qaror №)',
      'jinoyat ishi raqami',
      'ji / qaror raqami',
      'qaror raqami',
    ],
  ],
  ['jk25', ['jk 25 m.', 'jk 25 m', 'jk 25-m.', 'jk 25', 'jk 25-modda (suikasd)']],
  ['crime_article', ['jk moddasi', 'jinoyat moddasi', 'jinoyat turi / moddasi', 'modda']],
  ['crime_part', ['qismi', 'modda qismi']],
  ['crime_band', ['bandi', 'modda bandi']],
  ['committed_at', ['sodir etilgan vaqti', 'sodir etilgan sana']],
  ['decision_date', ["qo'zg'atilgan vaqti", "qo'zg'atilgan sana", 'qaror sanasi']],
  ['registered_at', ["ro'yxatga olingan sana", "ro'yxatga olingan vaqti"]],
  ['region', ['viloyat']],
  ['district', ['tuman', 'hudud (tuman)', 'tuman (hudud)']],
  ['neighborhood', ['maxalla', 'mahalla', 'mahalla (mfy)', 'mfy']],
  ['card_approval_status', ['kartochka statusi', 'karta statusi']],
  ['investigation_result', ['tergov natijasi']],
  [
    'crime_gravity',
    ['tavsifi', "og'irlik darajasi", "og'irlik darajasi (tavsifi)", "jinoyat og'irligi"],
  ],
  ['crime_category_label', ['tasnifi']],
  ['investigating_organ', ['organ', 'tergov organi']],
  [
    'investigator',
    [
      'kimning ish yurituvida fish',
      'kimning ish yurituvida',
      'tergovchi / surishtiruvchi',
      'tergovchi',
    ],
  ],
  ['description', ['jinoyat matni', 'jinoyat matni (fabula)', 'fabula', 'fabula (voqea bayoni)']],
  ['sector', ['sektor', 'sektor (1-4)']],
  ['in_mahalla', ['mahalla hududida', 'maxalla hududida']],
  ['public_place', ['jamoat joyi']],
  ['special', ['maxsus']],
  ['nat_guard_type', ['milliy gvardiya hudud turi']],
  ['nat_guard_name', ['milliy gvardiya hudud nomi']],
  ['special_object_jiem', ['maxsus obyekt yoki jiem hududida', "maxsus ob'ekt yoki jiem hududida"]],
  ['iib_flag', ['iib']],
  ['is_cyber', ['kiber']],
  ['market_area', ['bozor hududi']],
  ['cyber_district', ['kiber jinoyat tumani']],
  ['iio_flag', ['iio']],
  ['rejected_organ', ["qo'zg'atishni rad qilgan organ"]],
  [
    'committed_time_note',
    [
      'sodir etilgan soati',
      'codir etilgan soati', // Excel eksportda uchraydigan lotin 'C' + krill 'одир...' aralashmasi
    ],
  ],
  ['is_solved', ['jinoyat fosh etilganmi', 'fosh etilganmi']],
  // Davomidan qo'shiladigan tezkor/ichki ustunlar
  ['title', ['qisqacha mazmuni (sarlavha)', 'qisqacha mazmuni', 'sarlavha']],
  ['case_number', ['ichki ish raqami (aj-...)', 'ichki ish raqami', 'ish raqami', 'aj raqami']],
  ['detected_at', ['aniqlangan sana', 'aniqlangan vaqti']],
  ['qualification_type', ['malakalash turi (enum)', 'malakalash turi', 'huquqiy malaka']],
  ['mjtk_article', ['mjtk moddasi', "ma'muriy modda"]],
  ['crime_method', ['jinoyat sodir etish usuli', 'jinoyat usuli', 'usuli']],
  ['detection_source', ['aniqlash manbasi', 'aniqlash usuli']],
  ['crime_status', ['holat statusi', 'status', 'holati']],
  ['report_number', ['bildirgi (raport) №', 'bildirgi №', 'bildirgi raqami', 'raport raqami']],
  ['report_date', ['bildirgi sanasi', 'raport sanasi']],
  ['kusp_number', ['shakl-1 / kusp №', 'kusp №', 'kusp raqami', 'e-material №']],
  ['platform', ['platforma / tarmoq', 'platforma', 'ijtimoiy tarmoq']],
  [
    'channel_or_source_url',
    ['kanal / bot / havola (url)', 'kanal / bot / havola', 'havola', 'url', 'kanal url'],
  ],
  [
    'estimated_damage',
    ['taxminiy zarar summasi (uzs)', 'taxminiy zarar summasi', 'zarar summasi', 'zarar'],
  ],
  ['sla_days', ['nazorat muddati (sla kun)', 'protsessual muddat (sla kun)', 'sla kun']],
  ['detected_by', ['aniqlagan xodim (f.i.sh)', 'aniqlagan xodim', 'ijrochi xodim']],
  [
    'officer_notes',
    ['xodim izohi (tezkor qaydlar)', 'xodim izohi', "qo'shimcha izoh", 'tezkor qaydlar'],
  ],
  ['decision_note', ["qaror bo'yicha izoh", 'qaror izohi']],
  // 1-sahifa davomidagi asosiy gumonlanuvchi va iz ustunlari
  ['suspect_full_name', ['gumonlanuvchi (f.i.sh)', 'gumonlanuvchi fish', 'gumonlanuvchi']],
  ['suspect_phone', ['gumonlanuvchi telefoni', 'gumonlanuvchi telefon raqami']],
  ['suspect_passport', ['gumonlanuvchi pasporti', 'gumonlanuvchi pasport seriya/raqami']],
  ['suspect_pinfl', ['gumonlanuvchi jshshir', 'gumonlanuvchi pinfl']],
  ['suspect_birth_date', ["gumonlanuvchi tug'ilgan sanasi"]],
  ['suspect_gender', ['gumonlanuvchi jinsi']],
  ['suspect_role', ['jinoyatdagi roli', 'gumonlanuvchi roli']],
  ['suspect_detention', ['ehtiyot chorasi / holati', 'ehtiyot chorasi', 'ushlanish holati']],
  [
    'suspect_clue_value',
    ['asosiy firibgar kartasi / raqamli iz', 'firibgar kartasi', 'raqamli iz', 'asosiy raqamli iz'],
  ],
];

function normalizeHeaderLookup(raw: string): string {
  return normalizeApostrophes(cyrillicToLatinNormalized(raw))
    .toLowerCase()
    .replace(/\*+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function canonicalDistrictKeys(rawName: string): { typed: string; stem: string } {
  const lat = normalizeApostrophes(cyrillicToLatinNormalized(rawName))
    .toLowerCase()
    .replace(/\bviloyati?\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const isCity = /\b(shahar|shahri|sh\.?)(?=\s|$)/.test(lat);
  const isDistrict = /\b(tumani|tuman|t\.?)(?=\s|$)/.test(lat);
  const kind = isCity ? 'city' : isDistrict ? 'district' : 'any';

  const stem = lat
    .replace(/\b(tumani|tuman|t\.?|shahri|shahar|sh\.?)(?=\s|$)/g, ' ')
    .replace(/[^a-z0-9]+/g, '')
    .trim();

  return {
    typed: `${stem}::${kind}`,
    stem,
  };
}

function stripDistrictPrefixFromMahalla(rawName: string): string {
  const parts = rawName.split(/\s+[—–]\s+/);
  return parts.length > 1 ? parts[parts.length - 1].trim() : rawName.trim();
}

function canonicalMahallaStem(rawName: string): string {
  const withoutDistrict = stripDistrictPrefixFromMahalla(rawName);
  const lat = normalizeApostrophes(cyrillicToLatinNormalized(withoutDistrict))
    .toLowerCase()
    .replace(/["«»“”]/g, ' ')
    .replace(/\b(mahalla\s+fuqarolar\s+yig'?ini|mfy|mahallasi|mahalla|qfy|ofy)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, '')
    .trim();
  return lat;
}

function cleanMahallaDisplayName(rawName: string): string {
  const withoutDistrict = stripDistrictPrefixFromMahalla(rawName);
  const lat = normalizeApostrophes(cyrillicToLatinNormalized(withoutDistrict))
    .replace(/["«»“”]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!lat) return '';
  if (/\bmfy$/i.test(lat)) {
    return lat.replace(/\bmfy$/i, 'MFY');
  }
  return `${lat} MFY`;
}

function cleanCrimeArticle(raw: string): string {
  // Shablondagi "168-modda — Firibgarlik" formatidan faqat modda qismini ajratib olish
  const mainPart = raw.split(/\s+[—–]\s+/)[0] || raw;
  const lat = normalizeApostrophes(cyrillicToLatinNormalized(mainPart)).replace(/\s+/g, ' ').trim();
  if (/^\d+(?:-\d+)?$/.test(lat)) {
    return `${lat}-modda`;
  }
  return lat.replace(/-?\s*modda$/i, '-modda');
}

export function cleanCrimePart(raw: string | null): string | null {
  if (!raw) return null;
  const lat = normalizeApostrophes(cyrillicToLatinNormalized(raw)).replace(/\s+/g, ' ').trim();
  return lat || null;
}

export function cleanCrimeBand(raw: string | null): string | null {
  if (!raw) return null;
  const lat = normalizeApostrophes(cyrillicToLatinNormalized(raw))
    .replace(/-?\s*bandi?$/i, '')
    .replace(/["«»“”()]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return lat || null;
}

export function parseGravity(raw: string | null): CrimeGravity | null {
  if (!raw) return null;
  const norm = normalizeApostrophes(cyrillicToLatinNormalized(raw)).toLowerCase().trim();
  if (!norm) return null;
  if (
    norm.includes('uncha') ||
    norm.includes('katta bolmagan') ||
    norm.includes("katta bo'lmagan")
  ) {
    return CrimeGravity.UNCHA_OGIR_BOLMAGAN;
  }
  if (norm.includes("o'rta") || norm.includes('ortacha') || norm.includes("o'rtacha")) {
    return CrimeGravity.ORTA_OGIR;
  }
  if (norm.includes("o'ta") || norm.includes('juda')) return CrimeGravity.JUDA_OGIR;
  if (norm.includes("og'ir") || norm.includes('ogir')) return CrimeGravity.OGIR;
  return null;
}

function parseQualificationType(raw: string | null): DetectedCrimeQualification | null {
  if (!raw) return null;
  const norm = normalizeApostrophes(cyrillicToLatinNormalized(raw)).toLowerCase().trim();
  if (!norm) return null;
  for (const [code, label] of Object.entries(DC_QUALIFICATION_LABELS)) {
    if (norm === code.toLowerCase() || norm === normalizeApostrophes(label).toLowerCase()) {
      return code as DetectedCrimeQualification;
    }
  }
  if (norm.includes('tekshiruv')) return DetectedCrimeQualification.PRE_INVESTIGATION;
  if (norm.includes('mjtk') || norm.includes("ma'muriy") || norm.includes('mamuriy')) {
    return DetectedCrimeQualification.ADMINISTRATIVE;
  }
  if (norm.includes('jinoyat') || norm.includes('jk')) return DetectedCrimeQualification.CRIMINAL;
  return null;
}

function parseSuspectRole(raw: string | null): SuspectCrimeRole {
  if (!raw) return 'IJROCHI';
  const norm = normalizeApostrophes(cyrillicToLatinNormalized(raw)).toLowerCase().trim();
  for (const [code, label] of Object.entries(DC_SUSPECT_ROLE_LABELS)) {
    if (norm === code.toLowerCase() || norm === normalizeApostrophes(label).toLowerCase()) {
      return code as SuspectCrimeRole;
    }
  }
  if (norm.includes('tashkilot')) return 'TASHKILOTCHI';
  if (norm.includes('admin') || norm.includes('operator')) return 'ADMIN';
  if (norm.includes('karta') || norm.includes('dropper')) return 'KARTA_EGASI';
  if (norm.includes('vositachi') || norm.includes('drop')) return 'VOSITACHI';
  if (norm.includes('boshqa')) return 'BOSHQA';
  return 'IJROCHI';
}

function parseDetentionStatus(raw: string | null): DetentionStatus {
  if (!raw) return 'ANIQLANMOQDA';
  const norm = normalizeApostrophes(cyrillicToLatinNormalized(raw)).toLowerCase().trim();
  for (const [code, label] of Object.entries(DC_DETENTION_STATUS_LABELS)) {
    if (norm === code.toLowerCase() || norm === normalizeApostrophes(label).toLowerCase()) {
      return code as DetentionStatus;
    }
  }
  if (norm.includes('ushlan') || norm.includes('qamoq')) return 'USHLANGAN';
  if (norm.includes('qidiruv')) return 'QIDIRUVDA';
  if (norm.includes('tilxat')) return 'TILXATDA';
  if (norm.includes('ozod')) return 'OZODLIKDA';
  return 'ANIQLANMOQDA';
}

function parseGender(raw: string | null): 'male' | 'female' | null {
  if (!raw) return null;
  const norm = normalizeApostrophes(cyrillicToLatinNormalized(raw)).toLowerCase().trim();
  if (norm === 'erkak' || norm === 'male' || norm === 'm' || norm === 'e') return 'male';
  if (norm === 'ayol' || norm === 'female' || norm === 'f' || norm === 'a') return 'female';
  return null;
}

function parseMeasureType(raw: string | null): DetectedCrimeMeasureType {
  if (!raw) return 'OTHER';
  const norm = normalizeApostrophes(cyrillicToLatinNormalized(raw)).toLowerCase().trim();
  for (const [code, label] of Object.entries(DC_MEASURE_TYPE_LABELS)) {
    const cleanLabel = normalizeApostrophes(label)
      .toLowerCase()
      .replace(/^chora:\s*/, '');
    if (
      norm === code.toLowerCase() ||
      norm === normalizeApostrophes(label).toLowerCase() ||
      norm === cleanLabel
    ) {
      return code as DetectedCrimeMeasureType;
    }
  }
  if (norm.includes('karta') || norm.includes('bloklan')) return 'CARD_BLOCKED';
  if (norm.includes('kanal') || norm.includes('bot') || norm.includes('sayt')) {
    return 'CHANNEL_BLOCKED';
  }
  if (norm.includes('telefon') || norm.includes('olib')) return 'DEVICE_SEIZED';
  if (norm.includes('ekspertiza')) return 'EXPERTISE_ORDERED';
  if (norm.includes('ushlan')) return 'SUSPECT_DETAINED';
  if (norm.includes('tergov')) return 'SENT_TO_INVESTIGATION';
  if (norm.includes('sud')) return 'SENT_TO_COURT';
  if (norm.includes('zarar') || norm.includes('qoplan')) return 'DAMAGE_RECOVERED';
  if (norm.includes('boshqa organ')) return 'TRANSFERRED_AGENCY';
  return 'OTHER';
}

function parseEvidenceType(raw: string | null): EvidenceType {
  if (!raw) return 'OTHER';
  const norm = normalizeApostrophes(cyrillicToLatinNormalized(raw)).toLowerCase().trim();
  for (const [code, label] of Object.entries(DC_EVIDENCE_TYPE_LABELS)) {
    const cleanLabel = normalizeApostrophes(label)
      .toLowerCase()
      .replace(/^dalil:\s*/, '');
    if (
      norm === code.toLowerCase() ||
      norm === normalizeApostrophes(label).toLowerCase() ||
      norm === cleanLabel
    ) {
      return code as EvidenceType;
    }
  }
  if (norm.includes('telefon') || norm.includes('imei')) return 'PHONE';
  if (norm.includes('noutbuk') || norm.includes('kompyuter')) return 'LAPTOP_PC';
  if (norm.includes('sim')) return 'SIM_CARD';
  if (norm.includes('flesh') || norm.includes('disk')) return 'STORAGE_MEDIA';
  if (norm.includes('kripto') || norm.includes('birja')) return 'CRYPTO_WALLET';
  if (norm.includes('karta')) return 'BANK_CARD';
  if (norm.includes('skrinshot') || norm.includes('video')) return 'SCREENSHOT_VIDEO';
  if (norm.includes('hujjat') || norm.includes('bayonnoma')) return 'DOCUMENT';
  if (norm.includes('naqd') || norm.includes('pul')) return 'CASH';
  return 'OTHER';
}

function parseSolvedFlag(raw: string | null): boolean | null {
  if (!raw) return null;
  const norm = normalizeApostrophes(cyrillicToLatinNormalized(raw)).toLowerCase().trim();
  if (!norm) return null;
  if (norm === 'ha' || norm === '1' || norm === 'true' || norm.startsWith('fosh etil')) {
    return true;
  }
  if (norm === "yo'q" || norm === 'yoq' || norm === '0' || norm === 'false') {
    return false;
  }
  return null;
}

export function parseJk25Flag(raw: string | null): boolean {
  if (!raw) return false;
  const norm = normalizeApostrophes(cyrillicToLatinNormalized(raw)).toLowerCase().trim();
  if (
    !norm ||
    norm === "yo'q" ||
    norm === 'yoq' ||
    norm === '0' ||
    norm === 'false' ||
    norm === '-'
  ) {
    return false;
  }
  return true;
}

export function parseBoolFlag(raw: string | null): boolean {
  if (!raw) return false;
  const norm = normalizeApostrophes(cyrillicToLatinNormalized(raw)).toLowerCase().trim();
  return norm === '1' || norm === '1.0' || norm === 'ha' || norm === 'true' || norm === '+';
}

function isKnownUzMobile(phone998: string): boolean {
  return detectMobileOperator(phone998) !== detectMobileOperator('998000000000');
}

/** Katalogdagi iz turiga qarab qiymatni normallashtiradi (telefon +998..., karta 16 raqam / niqob). */
export function normalizeCatalogClueValue(key: string, raw: string): string {
  const trimmed = raw.trim();
  if (key === 'card') {
    const c = classifyCardInput(trimmed);
    return c.cardNumber ?? c.masked ?? trimmed;
  }
  if (key === 'phone') {
    const phone = normalizeUzPhone(trimmed);
    return phone && /^998\d{9}$/.test(phone) ? `+${phone}` : trimmed;
  }
  return trimmed;
}

export function inferClueFieldMeta(rawValue: string): {
  key: string;
  label: string;
  normalized: string;
} {
  const trimmed = rawValue.trim();
  // 1. Telefon avval tekshiriladi: +998XXXXXXXXX / 998XXXXXXXXX / 0XXXXXXXXX / XXXXXXXXX (9-12 raqam)
  if (/^[+\d\s()\-.]+$/.test(trimmed)) {
    const digitCount = trimmed.replace(/\D/g, '').length;
    if (digitCount >= 9 && digitCount <= 12) {
      const phone = normalizeUzPhone(trimmed);
      // 9 xonali mahalliy raqam faqat ma'lum operator kodi bilan boshlansa telefon hisoblanadi
      const localOnly = trimmed.replace(/\D/g, '').length === 9;
      if (phone && /^998\d{9}$/.test(phone) && (!localOnly || isKnownUzMobile(phone))) {
        return { key: 'phone', label: 'Telefon raqami', normalized: `+${phone}` };
      }
    }
  }
  // 2. Karta: faqat to'liq 16 raqam (yashirin/qisman qiymatlar karta qatori yaratmaydi, faqat izda qoladi)
  const cardInput = classifyCardInput(trimmed);
  if (cardInput.kind === 'full') {
    return { key: 'card', label: 'Plastik karta', normalized: cardInput.cardNumber! };
  }
  if (cardInput.kind === 'masked') {
    return { key: 'card', label: 'Plastik karta', normalized: cardInput.masked ?? trimmed };
  }
  if (trimmed.startsWith('@')) {
    return { key: 'telegram_username', label: 'Telegram username', normalized: trimmed };
  }
  if (/^https?:\/\//i.test(trimmed) || /^t\.me\//i.test(trimmed)) {
    return { key: 'url', label: 'Veb-manzil / Havola', normalized: trimmed };
  }
  return { key: 'digital_clue', label: 'Raqamli iz', normalized: trimmed };
}

/**
 * Qayta importda tuman o'zgarsa va qatorda mahalla bo'lmasa, eski tumanning mahallasi tozalanadi
 * (mahalla har doim o'z tumanining mahallasi bo'lishi shart).
 */
export function applyDistrictAndNeighborhood(
  target: { district_id: string | null; neighborhood_id: string | null },
  districtId: string | null,
  neighborhoodId: string | null,
): void {
  if (districtId) {
    if (target.district_id && target.district_id !== districtId && !neighborhoodId) {
      target.neighborhood_id = null;
    }
    target.district_id = districtId;
  }
  if (neighborhoodId) target.neighborhood_id = neighborhoodId;
}

function sameBirthDate(a: unknown, b: unknown): boolean {
  const toYmd = (v: unknown): string | null => {
    if (!v) return null;
    if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString().slice(0, 10);
    return typeof v === 'string' ? v.slice(0, 10) : null;
  };
  const x = toYmd(a);
  const y = toYmd(b);
  return Boolean(x && y && x === y);
}

/**
 * Saqlangan fuqaro bilan kiruvchi gumonlanuvchi o'rtasida ikkala tomonda ham to'ldirilgan
 * identifikatorlardan birortasi (PINFL, pasport, tug'ilgan sana) zid bo'lsa `true`.
 */
export function suspectIdentifiersConflict(
  stored: { pinfl?: string | null; passport?: string | null; birth_date?: unknown },
  incoming: { pinfl?: string | null; passport?: string | null; birthDate?: string | null },
): boolean {
  if (incoming.pinfl && stored.pinfl && incoming.pinfl !== stored.pinfl) return true;
  if (incoming.passport && stored.passport && incoming.passport !== stored.passport) return true;
  if (
    incoming.birthDate &&
    stored.birth_date &&
    !sameBirthDate(stored.birth_date, incoming.birthDate)
  ) {
    return true;
  }
  return false;
}

function extractFabulaTokens(raw: string | null): Set<string> {
  if (!raw) return new Set();
  const norm = normalizeApostrophes(cyrillicToLatinNormalized(raw))
    .toLowerCase()
    .replace(/[^a-z0-9']+/g, ' ');
  const tokens = norm
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !['yil', 'kuni', 'bilan', 'uchun', 'shu', 'unda'].includes(t));
  return new Set(tokens);
}

function computeJaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const token of a) {
    if (b.has(token)) inter++;
  }
  const union = a.size + b.size - inter;
  return union > 0 ? inter / union : 0;
}

interface ParsedExtraSuspectRow {
  sheet: string;
  rowNumber: number;
  crimeRef: string | null;
  fullName: string;
  phone: string | null;
  passport: string | null;
  pinfl: string | null;
  birthDate: string | null;
  gender: 'male' | 'female' | null;
  districtRaw: string | null;
  neighborhoodRaw: string | null;
  address: string | null;
  roleInCrime: SuspectCrimeRole;
  detentionStatus: DetentionStatus;
  isRepeatOffender: boolean | undefined;
  notes: string | null;
}

interface ParsedExtraClueRow {
  sheet: string;
  rowNumber: number;
  crimeRef: string | null;
  fieldKey: string;
  fieldLabel: string;
  value: string;
  note: string | null;
}

interface ParsedExtraMeasureRow {
  sheet: string;
  rowNumber: number;
  crimeRef: string | null;
  measureType: DetectedCrimeMeasureType;
  title: string;
  referenceNumber: string | null;
  date: string | null;
  notes: string | null;
}

interface ParsedExtraEvidenceRow {
  sheet: string;
  rowNumber: number;
  crimeRef: string | null;
  evidenceType: EvidenceType;
  title: string;
  identifierValue: string | null;
  seizedAt: Date | null;
  notes: string | null;
}

interface ParsedStatCrimeRow {
  rowNumber: number;
  isSyntheticFromChildTabs?: boolean;
  linkCode: string | null;
  externalStatId: string | null;
  accountType: string | null;
  jiNumber: string | null;
  isAttemptJk25: boolean;
  hasExplicitJk25: boolean;
  crimeArticle: string | null;
  crimePart: string | null;
  crimeBand: string | null;
  committedAt: Date | null;
  committedAtIso: string | null;
  decisionDate: Date | null;
  decisionDateIso: string | null;
  registeredAt: Date | null;
  districtRaw: string | null;
  district: District | null;
  cyberDistrictRaw: string | null;
  cyberDistrict: District | null;
  neighborhoodRaw: string | null;
  cardApprovalStatus: string | null;
  investigationResult: string | null;
  crimeGravity: CrimeGravity | null;
  crimeCategoryLabel: string | null;
  organRaw: string | null;
  investigatorRaw: string | null;
  description: string | null;
  fabulaHash: string | null;
  fabulaTokens: Set<string>;
  sector: number | null;
  committedTimeNote: string | null;
  isSolved: boolean | null;
  statFlags: DetectedCrimeStatFlags;
  // Davomidan qo'shilgan tezkor ustunlar
  titleOverride: string | null;
  caseNumberOverride: string | null;
  detectedAtOverride: Date | null;
  qualificationTypeOverride: DetectedCrimeQualification | null;
  mjtkArticle: string | null;
  crimeMethodRaw: string | null;
  detectionSourceRaw: string | null;
  crimeStatusRaw: string | null;
  reportNumber: string | null;
  reportDate: Date | null;
  kuspNumber: string | null;
  platform: string | null;
  channelUrl: string | null;
  estimatedDamage: number | null;
  slaDays: number | null;
  detectedByRaw: string | null;
  officerNotes: string | null;
  decisionNote: string | null;
  // Biriktirilgan qo'shimcha ob'ektlar (1-sahifa davomi + 2, 3, 4-sahifalar)
  extraSuspects: ParsedExtraSuspectRow[];
  extraClues: ParsedExtraClueRow[];
  extraMeasures: ParsedExtraMeasureRow[];
  extraEvidences: ParsedExtraEvidenceRow[];
  errors: string[];
  /** Qatorni to'xtatmaydigan ogohlantirishlar (masalan, o'qilmagan summa) */
  warnings: string[];
}

@Injectable()
export class DetectedCrimesImportService {
  private readonly logger = new Logger(DetectedCrimesImportService.name);

  constructor(
    @InjectRepository(DetectedCrime)
    private readonly crimeCaseRepo: Repository<DetectedCrime>,
    @InjectRepository(District)
    private readonly districtRepo: Repository<District>,
    @InjectRepository(Neighborhood)
    private readonly neighborhoodRepo: Repository<Neighborhood>,
    @InjectRepository(Crime)
    private readonly crimeRepo: Repository<Crime>,
    @InjectRepository(DetectedCrimeStatus)
    private readonly crimeStatusRepo: Repository<DetectedCrimeStatus>,
    @InjectRepository(DetectionSource)
    private readonly detectionSourceRepo: Repository<DetectionSource>,
    @InjectRepository(InvestigatingOrgan)
    private readonly organRepo: Repository<InvestigatingOrgan>,
    @InjectRepository(Investigator)
    private readonly investigatorRepo: Repository<Investigator>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly organsService: InvestigatingOrgansService,
    private readonly investigatorsService: InvestigatorsService,
    @Optional()
    @InjectRepository(CrimeMethod)
    private readonly crimeMethodRepo?: Repository<CrimeMethod>,
    @Optional()
    @InjectRepository(SuspectFieldConfig)
    private readonly suspectFieldRepo?: Repository<SuspectFieldConfig>,
    @Optional()
    @InjectRepository(Citizen)
    private readonly citizenRepo?: Repository<Citizen>,
    @Optional()
    @InjectRepository(DetectedCrimeSuspect)
    private readonly suspectRepo?: Repository<DetectedCrimeSuspect>,
    @Optional()
    @InjectRepository(DetectedCrimeEvidence)
    private readonly evidenceRepo?: Repository<DetectedCrimeEvidence>,
    @Optional()
    @InjectRepository(Card)
    private readonly cardRepo?: Repository<Card>,
    @Optional()
    private readonly intelligenceSync?: IntelligenceSyncService,
    @Optional()
    private readonly slaQueueService?: SlaQueueService,
    @Optional()
    private readonly notificationsService?: NotificationsService,
  ) {}

  private extractCellString(val: ExcelJS.CellValue): string | null {
    if (val === null || val === undefined) return null;
    if (typeof val === 'string') {
      const s = val.trim();
      return s.length > 0 ? s : null;
    }
    if (typeof val === 'number') {
      if (!Number.isFinite(val)) return null;
      if (Number.isInteger(val)) return String(val);
      return String(val);
    }
    if (typeof val === 'boolean') {
      return val ? 'Ha' : "Yo'q";
    }
    if (val instanceof Date) {
      if (Number.isNaN(val.getTime())) return null;
      return val.toISOString();
    }
    if (typeof val === 'object') {
      if ('richText' in val && Array.isArray(val.richText)) {
        const s = val.richText
          .map((p) => p.text || '')
          .join('')
          .trim();
        return s.length > 0 ? s : null;
      }
      if ('text' in val && typeof val.text === 'string') {
        const s = val.text.trim();
        return s.length > 0 ? s : null;
      }
      if ('result' in val && val.result !== undefined) {
        return this.extractCellString(val.result);
      }
    }
    return null;
  }

  private parseUzDate(val: ExcelJS.CellValue): { date: Date | null; iso: string | null } {
    if (val === null || val === undefined || val === '') return { date: null, iso: null };
    if (val instanceof Date && !Number.isNaN(val.getTime())) {
      // ExcelJS: wall-clock UTC komponentlarida -> Toshkent vaqti
      const date = excelWallClockToTashkent(val);
      return { date, iso: toTashkentYmd(date) };
    }
    if (typeof val === 'number' && val > 1000 && val < 80000) {
      const date = excelSerialToTashkent(val);
      return { date, iso: toTashkentYmd(date) };
    }
    const str = this.extractCellString(val);
    if (!str) return { date: null, iso: null };

    // DD.MM.YYYY [HH:mm[:ss]]
    const dmy = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(
      str,
    );
    if (dmy) {
      const dd = String(Number(dmy[1])).padStart(2, '0');
      const mm = String(Number(dmy[2])).padStart(2, '0');
      const yyyy = dmy[3];
      const hh = dmy[4] ? String(Number(dmy[4])).padStart(2, '0') : '00';
      const mi = dmy[5] ? String(Number(dmy[5])).padStart(2, '0') : '00';
      const ss = dmy[6] ? String(Number(dmy[6])).padStart(2, '0') : '00';
      const isoDate = `${yyyy}-${mm}-${dd}`;
      const parsed = new Date(`${isoDate}T${hh}:${mi}:${ss}+05:00`);
      if (!Number.isNaN(parsed.getTime())) {
        return { date: parsed, iso: isoDate };
      }
    }

    // YYYY-MM-DD [HH:mm[:ss]]
    const ymd = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(str);
    if (ymd) {
      const yyyy = ymd[1];
      const mm = String(Number(ymd[2])).padStart(2, '0');
      const dd = String(Number(ymd[3])).padStart(2, '0');
      const hh = ymd[4] ? String(Number(ymd[4])).padStart(2, '0') : '00';
      const mi = ymd[5] ? String(Number(ymd[5])).padStart(2, '0') : '00';
      const ss = ymd[6] ? String(Number(ymd[6])).padStart(2, '0') : '00';
      const isoDate = `${yyyy}-${mm}-${dd}`;
      const parsed = new Date(`${isoDate}T${hh}:${mi}:${ss}+05:00`);
      if (!Number.isNaN(parsed.getTime())) {
        return { date: parsed, iso: isoDate };
      }
    }

    return { date: null, iso: null };
  }

  private detectHeaderRowAndColumns(ws: ExcelJS.Worksheet): {
    headerRowNumber: number;
    colMap: Map<ColumnKey, number>;
  } {
    const aliasLookup = new Map<string, ColumnKey>();
    for (const [key, aliases] of HEADER_ALIASES) {
      for (const alias of aliases) {
        aliasLookup.set(normalizeHeaderLookup(alias), key);
      }
    }

    let bestRow = 1;
    let bestMap = new Map<ColumnKey, number>();

    const maxScanRow = Math.min(ws.rowCount || 15, 15);
    const maxCol = Math.min(ws.actualColumnCount || ws.columnCount || 80, 120);

    for (let r = 1; r <= maxScanRow; r++) {
      const row = ws.getRow(r);
      const currentMap = new Map<ColumnKey, number>();
      for (let c = 1; c <= maxCol; c++) {
        const raw = this.extractCellString(row.getCell(c).value);
        if (!raw) continue;
        const norm = normalizeHeaderLookup(raw);
        const matched = aliasLookup.get(norm);
        if (matched && !currentMap.has(matched)) {
          currentMap.set(matched, c);
        }
      }
      if (currentMap.size > bestMap.size) {
        bestMap = currentMap;
        bestRow = r;
      }
    }

    const hasCoreColumns =
      bestMap.has('ji_number') ||
      bestMap.has('crime_article') ||
      bestMap.has('description') ||
      bestMap.has('case_number');
    if (bestMap.size < 3 || !hasCoreColumns) {
      throw new BadRequestException(
        'Excel fayl sarlavhalari tanilmadi. Tizimdan yuklab olingan «Shablon (.xlsx)» yoki rasmiy «tahliliy_hisobot (.xlsx)» faylini yuklang.',
      );
    }

    return { headerRowNumber: bestRow, colMap: bestMap };
  }

  private buildDistrictLookup(districts: District[]): (rawName: string | null) => District | null {
    const byExact = new Map<string, District>();
    const byTyped = new Map<string, District>();
    const byStem = new Map<string, District[]>();

    for (const d of districts) {
      if (!d.name) continue;
      const exactKey = normalizeApostrophes(cyrillicToLatinNormalized(d.name))
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim();
      byExact.set(exactKey, d);
      const { typed, stem } = canonicalDistrictKeys(d.name);
      if (stem) {
        byTyped.set(typed, d);
        const list = byStem.get(stem) || [];
        list.push(d);
        byStem.set(stem, list);
      }
    }

    return (rawName: string | null): District | null => {
      if (!rawName || !rawName.trim()) return null;
      const exactKey = normalizeApostrophes(cyrillicToLatinNormalized(rawName))
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim();
      if (byExact.has(exactKey)) return byExact.get(exactKey)!;

      const { typed, stem } = canonicalDistrictKeys(rawName);
      if (byTyped.has(typed)) return byTyped.get(typed)!;

      const candidates = byStem.get(stem) || [];
      if (candidates.length === 1) return candidates[0];
      return null;
    };
  }

  private mapGenericSheetHeaders(ws: ExcelJS.Worksheet): Map<string, number> {
    const headerMap = new Map<string, number>();
    const row = ws.getRow(1);
    const maxCol = Math.min(ws.actualColumnCount || ws.columnCount || 30, 40);
    for (let c = 1; c <= maxCol; c++) {
      const raw = this.extractCellString(row.getCell(c).value);
      if (!raw) continue;
      headerMap.set(normalizeHeaderLookup(raw), c);
    }
    return headerMap;
  }

  private findColByAliases(headerMap: Map<string, number>, aliases: string[]): number | undefined {
    for (const alias of aliases) {
      const col = headerMap.get(normalizeHeaderLookup(alias));
      if (col) return col;
    }
    return undefined;
  }

  private parseChildSheets(
    workbook: ExcelJS.Workbook,
    suspectFieldCatalog: Map<string, { key: string; label: string }>,
  ): {
    suspects: ParsedExtraSuspectRow[];
    clues: ParsedExtraClueRow[];
    measures: ParsedExtraMeasureRow[];
    evidences: ParsedExtraEvidenceRow[];
    orphanErrors: DetectedCrimeImportOrphanError[];
  } {
    const suspects: ParsedExtraSuspectRow[] = [];
    const clues: ParsedExtraClueRow[] = [];
    const measures: ParsedExtraMeasureRow[] = [];
    const evidences: ParsedExtraEvidenceRow[] = [];
    const orphanErrors: DetectedCrimeImportOrphanError[] = [];

    for (const ws of workbook.worksheets.slice(1)) {
      if (ws.state === 'hidden') continue;
      const sNameNorm = normalizeHeaderLookup(ws.name || '');
      if (
        !sNameNorm ||
        sNameNorm.includes('yoriqnoma') ||
        sNameNorm.includes("yo'riqnoma") ||
        sNameNorm.startsWith('_')
      ) {
        continue;
      }

      const headerMap = this.mapGenericSheetHeaders(ws);
      const maxRow = Math.min(ws.rowCount || 0, 2500);

      // 2-sahifa: Gumonlanuvchilar
      if (sNameNorm.includes('gumonlanuvchi')) {
        const refCol = this.findColByAliases(headerMap, [
          "jinoyat bog'lash kodi / ji № / stat id",
          "bog'lash kodi",
          'ji raqami',
          'crime_ref',
        ]);
        const nameCol = this.findColByAliases(headerMap, [
          'gumonlanuvchi (f.i.sh)',
          'f.i.sh',
          'fish',
          'full_name',
        ]);
        const phoneCol = this.findColByAliases(headerMap, ['telefon raqami', 'telefon', 'phone']);
        const passCol = this.findColByAliases(headerMap, [
          'pasport seriya/raqami',
          'pasport',
          'passport',
        ]);
        const pinflCol = this.findColByAliases(headerMap, ['jshshir (pinfl)', 'jshshir', 'pinfl']);
        const birthCol = this.findColByAliases(headerMap, ["tug'ilgan sanasi", 'birth_date']);
        const genderCol = this.findColByAliases(headerMap, ['jinsi (enum)', 'jinsi', 'gender']);
        const distCol = this.findColByAliases(headerMap, ['yashash tumani', 'tuman']);
        const mahCol = this.findColByAliases(headerMap, [
          'yashash mahallasi (mfy)',
          'yashash mahallasi',
          'mahalla',
        ]);
        const addrCol = this.findColByAliases(headerMap, ['yashash manzili', 'manzil']);
        const roleCol = this.findColByAliases(headerMap, [
          'jinoyatdagi roli (enum)',
          'jinoyatdagi roli',
          'roli',
        ]);
        const detCol = this.findColByAliases(headerMap, [
          'ehtiyot chorasi / holati (enum)',
          'ehtiyot chorasi / holati',
          'holati',
        ]);
        const repCol = this.findColByAliases(headerMap, ['muqaddam sudlanganmi']);
        const noteCol = this.findColByAliases(headerMap, ['izoh', 'notes']);

        if (!refCol || !nameCol) continue;

        for (let r = 2; r <= maxRow; r++) {
          const row = ws.getRow(r);
          const refRaw = this.extractCellString(row.getCell(refCol).value);
          const nameRaw = this.extractCellString(row.getCell(nameCol).value);
          const phoneRaw = phoneCol ? this.extractCellString(row.getCell(phoneCol).value) : null;
          const passRaw = passCol ? this.extractCellString(row.getCell(passCol).value) : null;
          const pinflRaw = pinflCol ? this.extractCellString(row.getCell(pinflCol).value) : null;

          if (!refRaw && !nameRaw && !phoneRaw && !passRaw && !pinflRaw) continue;
          if (refRaw?.toUpperCase() === DC_IMPORT_SAMPLE_ROW_MARKER) continue;

          if (!refRaw) {
            orphanErrors.push({
              sheet: ws.name,
              rowNumber: r,
              crimeRef: null,
              message: "«Jinoyat bog'lash kodi / JI № / Stat ID» ko'rsatilmagan",
            });
            continue;
          }
          if (!nameRaw) {
            orphanErrors.push({
              sheet: ws.name,
              rowNumber: r,
              crimeRef: refRaw,
              message: "Gumonlanuvchi F.I.SH to'ldirilishi shart",
            });
            continue;
          }

          const birthParsed = birthCol
            ? this.parseUzDate(row.getCell(birthCol).value)
            : { iso: null };
          const repRaw = repCol ? this.extractCellString(row.getCell(repCol).value) : null;
          const repParsed = parseSolvedFlag(repRaw);

          suspects.push({
            sheet: ws.name,
            rowNumber: r,
            crimeRef: normalizeApostrophes(cyrillicToLatinNormalized(refRaw)).trim(),
            fullName: formatUzbekName(nameRaw),
            phone: normalizeUzPhone(phoneRaw),
            passport: normalizePassport(passRaw),
            pinfl: normalizePinfl(pinflRaw),
            birthDate: birthParsed.iso,
            gender: parseGender(
              genderCol ? this.extractCellString(row.getCell(genderCol).value) : null,
            ),
            districtRaw: distCol ? this.extractCellString(row.getCell(distCol).value) : null,
            neighborhoodRaw: mahCol ? this.extractCellString(row.getCell(mahCol).value) : null,
            address: addrCol ? this.extractCellString(row.getCell(addrCol).value) : null,
            roleInCrime: parseSuspectRole(
              roleCol ? this.extractCellString(row.getCell(roleCol).value) : null,
            ),
            detentionStatus: parseDetentionStatus(
              detCol ? this.extractCellString(row.getCell(detCol).value) : null,
            ),
            isRepeatOffender: repParsed === null ? undefined : repParsed,
            notes: noteCol ? this.extractCellString(row.getCell(noteCol).value) : null,
          });
        }
        continue;
      }

      // 3-sahifa: Raqamli izlar va Kartalar
      if (sNameNorm.includes('raqamli iz') || sNameNorm.includes('izlar')) {
        const refCol = this.findColByAliases(headerMap, [
          "jinoyat bog'lash kodi / ji № / stat id",
          "bog'lash kodi",
          'ji raqami',
          'crime_ref',
        ]);
        const typeCol = this.findColByAliases(headerMap, [
          'iz turi (katalog)',
          'iz turi',
          'field_type',
        ]);
        const valCol = this.findColByAliases(headerMap, ['qiymati', 'value']);
        const noteCol = this.findColByAliases(headerMap, ['izoh', 'note']);

        if (!refCol || !valCol) continue;

        for (let r = 2; r <= maxRow; r++) {
          const row = ws.getRow(r);
          const refRaw = this.extractCellString(row.getCell(refCol).value);
          const typeRaw = typeCol ? this.extractCellString(row.getCell(typeCol).value) : null;
          const valRaw = this.extractCellString(row.getCell(valCol).value);
          const noteRaw = noteCol ? this.extractCellString(row.getCell(noteCol).value) : null;

          if (!refRaw && !typeRaw && !valRaw) continue;
          if (refRaw?.toUpperCase() === DC_IMPORT_SAMPLE_ROW_MARKER) continue;

          if (!refRaw || !valRaw) {
            orphanErrors.push({
              sheet: ws.name,
              rowNumber: r,
              crimeRef: refRaw,
              message: "Bog'lash kodi va Iz qiymati to'ldirilishi shart",
            });
            continue;
          }

          let fieldMeta = inferClueFieldMeta(valRaw);
          if (typeRaw) {
            const normType = normalizeHeaderLookup(typeRaw);
            const catalogEntry = suspectFieldCatalog.get(normType);
            if (catalogEntry) {
              fieldMeta = {
                key: catalogEntry.key,
                label: catalogEntry.label,
                normalized: normalizeCatalogClueValue(catalogEntry.key, valRaw),
              };
            } else {
              fieldMeta = {
                ...fieldMeta,
                label: typeRaw.trim(),
              };
            }
          }

          clues.push({
            sheet: ws.name,
            rowNumber: r,
            crimeRef: normalizeApostrophes(cyrillicToLatinNormalized(refRaw)).trim(),
            fieldKey: fieldMeta.key,
            fieldLabel: fieldMeta.label,
            value: fieldMeta.normalized,
            note: noteRaw,
          });
        }
        continue;
      }

      // 4-sahifa: Choralar va Dalillar
      if (sNameNorm.includes('chora') || sNameNorm.includes('dalil')) {
        const refCol = this.findColByAliases(headerMap, [
          "jinoyat bog'lash kodi / ji № / stat id",
          "bog'lash kodi",
          'ji raqami',
          'crime_ref',
        ]);
        const kindCol = this.findColByAliases(headerMap, [
          'yozuv turi (chora / dalil)',
          'yozuv turi',
          'entry_kind',
        ]);
        const typeCol = this.findColByAliases(headerMap, [
          'chora yoki dalil turi (enum)',
          'chora yoki dalil turi',
          'turi',
        ]);
        const titleCol = this.findColByAliases(headerMap, ['nomi / mazmuni', 'mazmuni', 'nomi']);
        const idCol = this.findColByAliases(headerMap, [
          'hujjat № / imei / seriya / karta №',
          'raqami',
          'identifier',
        ]);
        const dateCol = this.findColByAliases(headerMap, ['sana (yyyy-mm-dd)', 'sana']);
        const noteCol = this.findColByAliases(headerMap, ['izoh', 'notes']);

        if (!refCol || !titleCol) continue;

        for (let r = 2; r <= maxRow; r++) {
          const row = ws.getRow(r);
          const refRaw = this.extractCellString(row.getCell(refCol).value);
          const kindRaw = kindCol ? this.extractCellString(row.getCell(kindCol).value) : null;
          const typeRaw = typeCol ? this.extractCellString(row.getCell(typeCol).value) : null;
          const titleRaw = this.extractCellString(row.getCell(titleCol).value);
          const idRaw = idCol ? this.extractCellString(row.getCell(idCol).value) : null;
          const dateParsed = dateCol
            ? this.parseUzDate(row.getCell(dateCol).value)
            : { date: null, iso: null };
          const noteRaw = noteCol ? this.extractCellString(row.getCell(noteCol).value) : null;

          if (!refRaw && !titleRaw && !typeRaw) continue;
          if (refRaw?.toUpperCase() === DC_IMPORT_SAMPLE_ROW_MARKER) continue;

          if (!refRaw || !titleRaw) {
            orphanErrors.push({
              sheet: ws.name,
              rowNumber: r,
              crimeRef: refRaw,
              message: "Bog'lash kodi va Nomi / Mazmuni to'ldirilishi shart",
            });
            continue;
          }

          const kindNorm = normalizeHeaderLookup(kindRaw || typeRaw || '');
          const isEvidence =
            kindNorm.includes('dalil') ||
            (typeRaw ? normalizeHeaderLookup(typeRaw).startsWith('dalil:') : false);

          if (isEvidence) {
            evidences.push({
              sheet: ws.name,
              rowNumber: r,
              crimeRef: normalizeApostrophes(cyrillicToLatinNormalized(refRaw)).trim(),
              evidenceType: parseEvidenceType(typeRaw),
              title: titleRaw.trim(),
              identifierValue: idRaw,
              seizedAt: dateParsed.date,
              notes: noteRaw,
            });
          } else {
            measures.push({
              sheet: ws.name,
              rowNumber: r,
              crimeRef: normalizeApostrophes(cyrillicToLatinNormalized(refRaw)).trim(),
              measureType: parseMeasureType(typeRaw),
              title: titleRaw.trim(),
              referenceNumber: idRaw,
              date: dateParsed.iso,
              notes: noteRaw,
            });
          }
        }
      }
    }

    return { suspects, clues, measures, evidences, orphanErrors };
  }

  private async parseAndMatchWorkbook(
    buffer: Buffer,
    currentUser?: JwtAccessPayload,
  ): Promise<{
    detectedHeaderRow: number;
    parsedRows: ParsedStatCrimeRow[];
    orphanErrors: DetectedCrimeImportOrphanError[];
    matchedPairs: Array<{
      parsed: ParsedStatCrimeRow;
      existing: DetectedCrime | null;
      matchReason: string | null;
      action: DetectedCrimeImportAction;
      changes: string[];
    }>;
  }> {
    if (currentUser?.role === Role.BOSS) {
      throw new ForbiddenException("Rahbar (Boss) hisobi faqat ko'rish rejimida ishlaydi");
    }

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);
    const ws = workbook.worksheets[0];
    if (!ws) {
      throw new BadRequestException('Excel faylda birorta ham varaq (sheet) topilmadi');
    }

    const { headerRowNumber, colMap } = this.detectHeaderRowAndColumns(ws);
    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);

    const [allDistricts, suspectFieldList] = await Promise.all([
      this.districtRepo.find({ relations: { region: true } }),
      this.suspectFieldRepo
        ? this.suspectFieldRepo.find({ where: { is_active: true } })
        : Promise.resolve([]),
    ]);

    const suspectFieldCatalog = new Map<string, { key: string; label: string }>();
    for (const sf of suspectFieldList) {
      suspectFieldCatalog.set(normalizeHeaderLookup(sf.label), { key: sf.key, label: sf.label });
      suspectFieldCatalog.set(normalizeHeaderLookup(sf.key), { key: sf.key, label: sf.label });
    }

    const qashqadaryoDistricts = allDistricts.filter(
      (d) => !d.region || d.region.code === 'QASHQADARYO',
    );
    const resolveDistrict = this.buildDistrictLookup(
      qashqadaryoDistricts.length > 0 ? qashqadaryoDistricts : allDistricts,
    );

    const getCell = (row: ExcelJS.Row, key: ColumnKey): ExcelJS.CellValue => {
      const col = colMap.get(key);
      return col ? row.getCell(col).value : null;
    };

    const getStr = (row: ExcelJS.Row, key: ColumnKey): string | null =>
      this.extractCellString(getCell(row, key));

    const toCleanLatin = (raw: string | null): string | null => {
      if (!raw) return null;
      const clean = normalizeApostrophes(cyrillicToLatinNormalized(raw))
        .replace(/\s+/g, ' ')
        .trim();
      return clean || null;
    };

    const toCleanOriginal = (raw: string | null): string | null => {
      if (!raw) return null;
      const clean = raw.replace(/\s+/g, ' ').trim();
      return clean || null;
    };

    const parsedRows: ParsedStatCrimeRow[] = [];
    const seenStatIdsInFile = new Set<string>();
    const maxRow = Math.min(ws.rowCount, headerRowNumber + 2500);

    for (let r = headerRowNumber + 1; r <= maxRow; r++) {
      const row = ws.getRow(r);
      const linkCodeRaw = getStr(row, 'link_code');
      const rawStatId = getStr(row, 'external_stat_id');
      const jiRaw = getStr(row, 'ji_number');
      if (
        linkCodeRaw?.toUpperCase() === DC_IMPORT_SAMPLE_ROW_MARKER ||
        rawStatId?.toUpperCase() === DC_IMPORT_SAMPLE_ROW_MARKER ||
        jiRaw?.toUpperCase() === DC_IMPORT_SAMPLE_ROW_MARKER
      ) {
        continue;
      }

      const descRaw = getStr(row, 'description');
      const crimeRaw = getStr(row, 'crime_article');
      const districtRaw = getStr(row, 'district');
      const titleRaw = getStr(row, 'title');
      const caseNumRaw = getStr(row, 'case_number');

      if (
        !linkCodeRaw &&
        !rawStatId &&
        !jiRaw &&
        !descRaw &&
        !crimeRaw &&
        !districtRaw &&
        !titleRaw &&
        !caseNumRaw
      ) {
        continue;
      }

      // Jami / Itogo qatorlarini tashlab ketish
      if (!jiRaw && !descRaw && rawStatId && /^(jami|itogo|всего|жами)/i.test(rawStatId.trim())) {
        continue;
      }

      const errors: string[] = [];
      const warnings: string[] = [];

      let externalStatId: string | null = null;
      if (rawStatId) {
        externalStatId = rawStatId.replace(/\.0+$/, '').trim() || null;
        if (externalStatId) {
          if (seenStatIdsInFile.has(externalStatId)) {
            errors.push(`Excel ichida takroriy id (${externalStatId}) uchradi`);
          }
          seenStatIdsInFile.add(externalStatId);
        }
      }

      const jiNumber = toCleanOriginal(jiRaw);
      const caseNumberOverride = toCleanOriginal(caseNumRaw);
      if (!jiNumber && !descRaw && !titleRaw && !caseNumberOverride && !externalStatId) {
        errors.push(
          "Kamida «ЖИ рақами», «Жиноят матни» yoki «Sarlavha» to'ldirilgan bo'lishi shart",
        );
      }

      const district = resolveDistrict(districtRaw);
      if (districtRaw && !district) {
        errors.push(`«${districtRaw}» tumani bazadan topilmadi`);
      }
      if (district && allowedDistrictIds !== null && !allowedDistrictIds.includes(district.id)) {
        errors.push(`Sizda «${district.name}» tumani bo'yicha ma'lumot yuklash huquqi yo'q`);
      }

      const cyberDistrictRaw = getStr(row, 'cyber_district');
      const cyberDistrict = resolveDistrict(cyberDistrictRaw);

      const sectorStr = getStr(row, 'sector');
      let sector: number | null = null;
      if (sectorStr) {
        const num = Math.round(Number(sectorStr));
        if (Number.isFinite(num) && num >= 1 && num <= 4) {
          sector = num;
        }
      }

      const committedParsed = this.parseUzDate(getCell(row, 'committed_at'));
      const decisionParsed = this.parseUzDate(getCell(row, 'decision_date'));
      const registeredParsed = this.parseUzDate(getCell(row, 'registered_at'));
      const detectedParsed = this.parseUzDate(getCell(row, 'detected_at'));
      const reportDateParsed = this.parseUzDate(getCell(row, 'report_date'));

      const description = toCleanOriginal(descRaw);

      // Summa: son katagi to'g'ridan-to'g'ri, matn esa lokalga mos parserdan o'tadi
      const damageCell = getCell(row, 'estimated_damage');
      const damageVal =
        damageCell && typeof damageCell === 'object' && 'result' in damageCell
          ? damageCell.result
          : damageCell;
      const damageRaw =
        typeof damageVal === 'number' ? damageVal : this.extractCellString(damageVal);
      const estimatedDamage = parseLocaleAmount(damageRaw);
      if (damageRaw !== null && damageRaw !== undefined && estimatedDamage === null) {
        warnings.push(
          `«${String(damageRaw)}» taxminiy zarar summasi o'qilmadi - summa bo'sh qoldirildi`,
        );
      }
      const fabulaHash = computeFabulaHash(description);

      const jk25Raw = getStr(row, 'jk25');
      const slaRaw = getStr(row, 'sla_days');
      const slaNum = slaRaw ? Math.round(Number(slaRaw)) : NaN;
      const slaDays = Number.isFinite(slaNum) && slaNum > 0 && slaNum <= 365 ? slaNum : null;

      // 1-sahifa davomida yozilgan asosiy gumonlanuvchi va izni yig'ib olish
      const inlineSuspects: ParsedExtraSuspectRow[] = [];
      const inlineSuspectName = getStr(row, 'suspect_full_name');
      if (inlineSuspectName) {
        const suspBirth = this.parseUzDate(getCell(row, 'suspect_birth_date'));
        inlineSuspects.push({
          sheet: ws.name,
          rowNumber: r,
          crimeRef: linkCodeRaw || jiNumber || externalStatId,
          fullName: formatUzbekName(inlineSuspectName),
          phone: normalizeUzPhone(getStr(row, 'suspect_phone')),
          passport: normalizePassport(getStr(row, 'suspect_passport')),
          pinfl: normalizePinfl(getStr(row, 'suspect_pinfl')),
          birthDate: suspBirth.iso,
          gender: parseGender(getStr(row, 'suspect_gender')),
          districtRaw: null,
          neighborhoodRaw: null,
          address: null,
          roleInCrime: parseSuspectRole(getStr(row, 'suspect_role')),
          detentionStatus: parseDetentionStatus(getStr(row, 'suspect_detention')),
          isRepeatOffender: undefined,
          notes: null,
        });
      }

      const inlineClues: ParsedExtraClueRow[] = [];
      const inlineClueVal = getStr(row, 'suspect_clue_value');
      if (inlineClueVal) {
        const meta = inferClueFieldMeta(inlineClueVal);
        inlineClues.push({
          sheet: ws.name,
          rowNumber: r,
          crimeRef: linkCodeRaw || jiNumber || externalStatId,
          fieldKey: meta.key,
          fieldLabel: meta.label,
          value: meta.normalized,
          note: null,
        });
      }

      const statFlags: DetectedCrimeStatFlags = {
        in_mahalla: parseBoolFlag(getStr(row, 'in_mahalla')),
        public_place: parseBoolFlag(getStr(row, 'public_place')),
        special: parseBoolFlag(getStr(row, 'special')),
        nat_guard_type: toCleanLatin(getStr(row, 'nat_guard_type')),
        nat_guard_name: toCleanLatin(getStr(row, 'nat_guard_name')),
        special_object_jiem: toCleanLatin(getStr(row, 'special_object_jiem')),
        iib_flag: parseBoolFlag(getStr(row, 'iib_flag')),
        is_cyber: parseBoolFlag(getStr(row, 'is_cyber')),
        market_area: toCleanLatin(getStr(row, 'market_area')),
        iio_flag: parseBoolFlag(getStr(row, 'iio_flag')),
        rejected_organ: toCleanLatin(getStr(row, 'rejected_organ')),
      };

      parsedRows.push({
        rowNumber: r,
        linkCode: linkCodeRaw ? toCleanLatin(linkCodeRaw) : null,
        externalStatId,
        accountType: toCleanLatin(getStr(row, 'account_type')),
        jiNumber,
        isAttemptJk25: parseJk25Flag(jk25Raw),
        hasExplicitJk25: jk25Raw !== null,
        crimeArticle: crimeRaw ? cleanCrimeArticle(crimeRaw) : null,
        crimePart: cleanCrimePart(getStr(row, 'crime_part')),
        crimeBand: cleanCrimeBand(getStr(row, 'crime_band')),
        committedAt: committedParsed.date,
        committedAtIso: committedParsed.iso,
        decisionDate: decisionParsed.date,
        decisionDateIso: decisionParsed.iso,
        registeredAt: registeredParsed.date,
        districtRaw: toCleanLatin(districtRaw),
        district,
        cyberDistrictRaw: toCleanLatin(cyberDistrictRaw),
        cyberDistrict,
        neighborhoodRaw: getStr(row, 'neighborhood'),
        cardApprovalStatus: toCleanLatin(getStr(row, 'card_approval_status')),
        investigationResult: toCleanLatin(getStr(row, 'investigation_result')),
        crimeGravity: parseGravity(getStr(row, 'crime_gravity')),
        crimeCategoryLabel: toCleanLatin(getStr(row, 'crime_category_label')),
        organRaw: toCleanLatin(getStr(row, 'investigating_organ')),
        investigatorRaw: getStr(row, 'investigator'),
        description,
        fabulaHash,
        fabulaTokens: extractFabulaTokens(description),
        sector,
        committedTimeNote: toCleanLatin(getStr(row, 'committed_time_note')),
        isSolved: parseSolvedFlag(getStr(row, 'is_solved')),
        statFlags,
        titleOverride: toCleanOriginal(titleRaw),
        caseNumberOverride,
        detectedAtOverride: detectedParsed.date,
        qualificationTypeOverride: parseQualificationType(getStr(row, 'qualification_type')),
        mjtkArticle: toCleanLatin(getStr(row, 'mjtk_article')),
        crimeMethodRaw: toCleanLatin(getStr(row, 'crime_method')),
        detectionSourceRaw: toCleanLatin(getStr(row, 'detection_source')),
        crimeStatusRaw: toCleanLatin(getStr(row, 'crime_status')),
        reportNumber: toCleanLatin(getStr(row, 'report_number')),
        reportDate: reportDateParsed.date,
        kuspNumber: toCleanLatin(getStr(row, 'kusp_number')),
        platform: toCleanLatin(getStr(row, 'platform')),
        channelUrl: getStr(row, 'channel_or_source_url')?.trim() || null,
        estimatedDamage,
        slaDays,
        detectedByRaw: toCleanOriginal(getStr(row, 'detected_by')),
        officerNotes: toCleanOriginal(getStr(row, 'officer_notes')),
        decisionNote: toCleanOriginal(getStr(row, 'decision_note')),
        extraSuspects: inlineSuspects,
        extraClues: inlineClues,
        extraMeasures: [],
        extraEvidences: [],
        errors,
        warnings,
      });
    }

    // Qo'shimcha tablarni (2, 3, 4-sahifalar) o'qish
    const childParsed = this.parseChildSheets(workbook, suspectFieldCatalog);
    const orphanErrors = [...childParsed.orphanErrors];

    // Mavjud active detected_crimes larni yuklash
    const existingCrimes = await this.crimeCaseRepo.find({
      where: { is_deleted: false },
      relations: {
        crime: true,
        district: true,
        neighborhood: true,
        investigating_organ: true,
        investigator: true,
      },
    });

    const byExternalId = new Map<string, DetectedCrime>();
    const byDecisionNumber = new Map<string, DetectedCrime>();
    const byCaseNumber = new Map<string, DetectedCrime>();
    const byDistrict = new Map<string, DetectedCrime[]>();

    for (const ex of existingCrimes) {
      if (ex.external_stat_id) {
        byExternalId.set(ex.external_stat_id.trim().toLowerCase(), ex);
      }
      if (ex.case_number) {
        byCaseNumber.set(ex.case_number.trim().toLowerCase(), ex);
        byCaseNumber.set(normalizeForDualScriptSearch(ex.case_number), ex);
      }
      if (ex.decision_number) {
        byDecisionNumber.set(ex.decision_number.trim().toLowerCase(), ex);
        byDecisionNumber.set(normalizeForDualScriptSearch(ex.decision_number), ex);
      }
      if (Array.isArray(ex.previous_decision_numbers)) {
        for (const prev of ex.previous_decision_numbers) {
          if (prev?.number) {
            byDecisionNumber.set(prev.number.trim().toLowerCase(), ex);
            byDecisionNumber.set(normalizeForDualScriptSearch(prev.number), ex);
          }
        }
      }
      const dKey = ex.district_id || '__NONE__';
      const arr = byDistrict.get(dKey) || [];
      arr.push(ex);
      byDistrict.set(dKey, arr);
    }

    // 1-sahifa qatorlarini crime_ref bo'yicha tezkor indekslash
    const sheetRowByRef = new Map<string, ParsedStatCrimeRow>();
    for (const pr of parsedRows) {
      if (pr.linkCode) sheetRowByRef.set(pr.linkCode.toLowerCase(), pr);
      if (pr.jiNumber) sheetRowByRef.set(pr.jiNumber.toLowerCase(), pr);
      if (pr.externalStatId) sheetRowByRef.set(pr.externalStatId.toLowerCase(), pr);
      if (pr.caseNumberOverride) sheetRowByRef.set(pr.caseNumberOverride.toLowerCase(), pr);
    }

    // Agar 2/3/4-sahifada faqat bazada bor jinoyatga (1-sahifada takrorlamasdan) qo'shimcha ma'lumot berilgan bo'lsa,
    // mavjud jinoyat uchun sintetik yangilash qatorini yaratamiz
    const syntheticByExistingId = new Map<string, ParsedStatCrimeRow>();
    const resolveTargetCrimeRow = (
      ref: string | null,
      sheet: string,
      rowNumber: number,
    ): ParsedStatCrimeRow | null => {
      if (!ref) return null;
      const key = ref.trim().toLowerCase();
      if (sheetRowByRef.has(key)) return sheetRowByRef.get(key)!;

      const dbMatch =
        byDecisionNumber.get(key) || byExternalId.get(key) || byCaseNumber.get(key) || null;
      if (dbMatch) {
        if (
          dbMatch.district_id &&
          allowedDistrictIds !== null &&
          !allowedDistrictIds.includes(dbMatch.district_id)
        ) {
          orphanErrors.push({
            sheet,
            rowNumber,
            crimeRef: ref,
            message: `Sizda «${ref}» jinoyat ishi hududiga o'zgartirish kiritish huquqi yo'q`,
          });
          return null;
        }
        if (!syntheticByExistingId.has(dbMatch.id)) {
          const synth: ParsedStatCrimeRow = {
            rowNumber,
            isSyntheticFromChildTabs: true,
            linkCode: null,
            externalStatId: dbMatch.external_stat_id,
            accountType: null,
            jiNumber: dbMatch.decision_number,
            isAttemptJk25: Boolean(dbMatch.is_attempt_jk25),
            hasExplicitJk25: false,
            crimeArticle: dbMatch.crime?.article || null,
            crimePart: dbMatch.crime_part,
            crimeBand: dbMatch.crime_band,
            committedAt: null,
            committedAtIso: null,
            decisionDate: null,
            decisionDateIso: null,
            registeredAt: null,
            districtRaw: dbMatch.district?.name || null,
            district: dbMatch.district || null,
            cyberDistrictRaw: null,
            cyberDistrict: null,
            neighborhoodRaw: dbMatch.neighborhood?.name || null,
            cardApprovalStatus: null,
            investigationResult: null,
            crimeGravity: null,
            crimeCategoryLabel: null,
            organRaw: null,
            investigatorRaw: null,
            description: null,
            fabulaHash: null,
            fabulaTokens: new Set(),
            sector: null,
            committedTimeNote: null,
            isSolved: null,
            statFlags: {},
            titleOverride: null,
            caseNumberOverride: dbMatch.case_number,
            detectedAtOverride: null,
            qualificationTypeOverride: null,
            mjtkArticle: null,
            crimeMethodRaw: null,
            detectionSourceRaw: null,
            crimeStatusRaw: null,
            reportNumber: null,
            reportDate: null,
            kuspNumber: null,
            platform: null,
            channelUrl: null,
            estimatedDamage: null,
            slaDays: null,
            detectedByRaw: null,
            officerNotes: null,
            decisionNote: null,
            extraSuspects: [],
            extraClues: [],
            extraMeasures: [],
            extraEvidences: [],
            errors: [],
            warnings: [],
          };
          syntheticByExistingId.set(dbMatch.id, synth);
          parsedRows.push(synth);
        }
        return syntheticByExistingId.get(dbMatch.id)!;
      }

      orphanErrors.push({
        sheet,
        rowNumber,
        crimeRef: ref,
        message: `«${ref}» bog'lash kodi / JI № / Stat ID 1-sahifadan ham, bazadan ham topilmadi`,
      });
      return null;
    };

    for (const s of childParsed.suspects) {
      const target = resolveTargetCrimeRow(s.crimeRef, s.sheet, s.rowNumber);
      if (target) target.extraSuspects.push(s);
    }
    for (const c of childParsed.clues) {
      const target = resolveTargetCrimeRow(c.crimeRef, c.sheet, c.rowNumber);
      if (target) target.extraClues.push(c);
    }
    for (const m of childParsed.measures) {
      const target = resolveTargetCrimeRow(m.crimeRef, m.sheet, m.rowNumber);
      if (target) target.extraMeasures.push(m);
    }
    for (const e of childParsed.evidences) {
      const target = resolveTargetCrimeRow(e.crimeRef, e.sheet, e.rowNumber);
      if (target) target.extraEvidences.push(e);
    }

    const claimedExistingIds = new Set<string>();
    const existingTokensCache = new Map<string, Set<string>>();
    const getExTokens = (ex: DetectedCrime): Set<string> => {
      if (!existingTokensCache.has(ex.id)) {
        existingTokensCache.set(ex.id, extractFabulaTokens(ex.description || null));
      }
      return existingTokensCache.get(ex.id)!;
    };

    const matchedPairs = parsedRows.map((parsed) => {
      if (parsed.errors.length > 0) {
        return {
          parsed,
          existing: null,
          matchReason: null,
          action: 'ERROR' as DetectedCrimeImportAction,
          changes: [],
        };
      }

      let matched: DetectedCrime | null = null;
      let matchReason: string | null = null;

      // 0-BOSQICH: Ichki ish raqami (AJ-2026-...)
      if (parsed.caseNumberOverride) {
        const cand = byCaseNumber.get(parsed.caseNumberOverride.toLowerCase());
        if (cand && !claimedExistingIds.has(cand.id)) {
          matched = cand;
          matchReason = `Ichki ish № (${parsed.caseNumberOverride})`;
        }
      }

      // 1-BOSQICH: Tashqi Stat ID (A ustundagi id: masalan, 5877663)
      if (!matched && parsed.externalStatId) {
        const cand = byExternalId.get(parsed.externalStatId.toLowerCase());
        if (cand && !claimedExistingIds.has(cand.id)) {
          matched = cand;
          matchReason = `Stat ID (${parsed.externalStatId})`;
        }
      }

      // 2-BOSQICH: JI raqami (hozirgi yoki avvalgi tarixdagi JI raqami)
      if (!matched && parsed.jiNumber) {
        const cand = byDecisionNumber.get(parsed.jiNumber.toLowerCase());
        if (cand && !claimedExistingIds.has(cand.id)) {
          matched = cand;
          matchReason = `JI raqami (${parsed.jiNumber})`;
        }
      }

      // 3-BOSQICH (Zaxira): Ro'yxatga olingan aniq vaqt + Tuman YOKI Fabula xeshi/o'xshashligi + Tuman
      if (!matched) {
        // Tuman yo'q bo'lsa barcha tumanlarga kengaytirmaymiz: faqat Toshkent bo'yicha ro'yxatga olingan
        // kuni bir xil bo'lgan nomzodlar ko'rib chiqiladi (kun ham yo'q bo'lsa - nomzod yo'q).
        const noDistrictDay = parsed.registeredAt ? toTashkentYmd(parsed.registeredAt) : null;
        const candidates = (
          parsed.district
            ? byDistrict.get(parsed.district.id) || []
            : noDistrictDay
              ? existingCrimes.filter(
                  (c) =>
                    c.registered_at && toTashkentYmd(new Date(c.registered_at)) === noDistrictDay,
                )
              : []
        ).filter((c) => !claimedExistingIds.has(c.id));

        const fabulaAgrees = (c: DetectedCrime): boolean =>
          Boolean(
            (parsed.fabulaHash &&
              (c.fabula_hash === parsed.fabulaHash ||
                computeFabulaHash(c.description) === parsed.fabulaHash)) ||
            (parsed.fabulaTokens.size >= 10 &&
              computeJaccard(parsed.fabulaTokens, getExTokens(c)) >= 0.85),
          );

        if (parsed.registeredAt) {
          // Vaqt qismi import vaqtida saqlanishi mumkin: Toshkent kuni + Tuman bo'yicha moslashtiramiz
          const targetDay = toTashkentYmd(parsed.registeredAt);
          const sameDay = candidates.filter(
            (c) => c.registered_at && toTashkentYmd(new Date(c.registered_at)) === targetDay,
          );
          // Bo'sh (faqat kun) moslashuv: Stat ID/JI ziddiyati yo'q va saqlangan vaqt Toshkent yarim tuni
          // yoki kiruvchi vaqtga teng bo'lishi shart (turli vaqtli jinoyatlar birlashmasin).
          const looseOk = (c: DetectedCrime): boolean => {
            if (
              c.external_stat_id &&
              parsed.externalStatId &&
              c.external_stat_id.trim().toLowerCase() !== parsed.externalStatId.toLowerCase()
            ) {
              return false;
            }
            if (
              c.decision_number &&
              parsed.jiNumber &&
              c.decision_number.trim().toLowerCase() !== parsed.jiNumber.toLowerCase()
            ) {
              return false;
            }
            const stored = new Date(c.registered_at as Date).getTime();
            return (
              stored === tashkentDayStart(targetDay).getTime() ||
              stored === (parsed.registeredAt as Date).getTime()
            );
          };
          // Fabula mos kelsa - har doim; aks holda faqat yagona nomzod va loose shartlar bajarilsa
          let regMatch: DetectedCrime | undefined = sameDay.find(fabulaAgrees);
          if (!regMatch && parsed.district && sameDay.length === 1 && looseOk(sameDay[0])) {
            regMatch = sameDay[0];
          }
          if (regMatch) {
            matched = regMatch;
            matchReason = "Ro'yxatga olingan vaqt + Tuman";
          }
        }

        if (!matched && parsed.fabulaHash) {
          const hashMatch = candidates.find(
            (c) =>
              (c.fabula_hash && c.fabula_hash === parsed.fabulaHash) ||
              computeFabulaHash(c.description) === parsed.fabulaHash,
          );
          if (hashMatch) {
            matched = hashMatch;
            matchReason = 'Fabula matni + Tuman';
          }
        }

        if (!matched && parsed.fabulaTokens.size >= 10) {
          let bestCand: DetectedCrime | null = null;
          let bestScore = 0;
          for (const cand of candidates) {
            if (parsed.committedAt && cand.committed_at) {
              const d1 = toTashkentYmd(new Date(cand.committed_at));
              if (d1 !== parsed.committedAtIso) continue;
            }
            const score = computeJaccard(parsed.fabulaTokens, getExTokens(cand));
            if (score >= 0.85 && score > bestScore) {
              bestScore = score;
              bestCand = cand;
            }
          }
          if (bestCand) {
            matched = bestCand;
            matchReason = `O'xshash fabula (${Math.round(bestScore * 100)}%) + Tuman`;
          }
        }
      }

      if (!matched) {
        return {
          parsed,
          existing: null,
          matchReason: null,
          action: 'NEW' as DetectedCrimeImportAction,
          changes: [],
        };
      }

      claimedExistingIds.add(matched.id);

      const changes: string[] = [];
      const oldJi = matched.decision_number?.trim() || null;
      const newJi = parsed.jiNumber?.trim() || null;
      const jiChanged = Boolean(newJi) && (!oldJi || oldJi.toLowerCase() !== newJi!.toLowerCase());

      if (jiChanged) {
        changes.push(`JI raqami: ${oldJi || '—'} → ${newJi}`);
      }
      if (parsed.externalStatId && (matched.external_stat_id || '') !== parsed.externalStatId) {
        changes.push(`Stat ID: ${matched.external_stat_id || '—'} → ${parsed.externalStatId}`);
      }
      if (
        parsed.cardApprovalStatus &&
        (matched.card_approval_status || '').toLowerCase() !==
          parsed.cardApprovalStatus.toLowerCase()
      ) {
        changes.push(
          `Kartochka statusi: ${matched.card_approval_status || '—'} → ${parsed.cardApprovalStatus}`,
        );
      }
      if (
        parsed.investigationResult &&
        (matched.investigation_result || '').toLowerCase() !==
          parsed.investigationResult.toLowerCase()
      ) {
        changes.push(
          `Tergov natijasi: ${matched.investigation_result || '—'} → ${parsed.investigationResult}`,
        );
      }
      if (parsed.isSolved !== null && matched.is_solved !== parsed.isSolved) {
        const oldS = matched.is_solved === true ? 'Ha' : matched.is_solved === false ? "Yo'q" : '—';
        const newS = parsed.isSolved ? 'Ha' : "Yo'q";
        changes.push(`Fosh etilganmi: ${oldS} → ${newS}`);
      }
      if (parsed.investigatorRaw) {
        const parsedInv = parseInvestigatorRawLabel(parsed.investigatorRaw);
        const curInvName = matched.investigator?.full_name || '';
        if (parsedInv.fullName && curInvName.toLowerCase() !== parsedInv.fullName.toLowerCase()) {
          changes.push(`Tergovchi: ${curInvName || '—'} → ${parsedInv.fullName}`);
        }
      }
      if (
        parsed.organRaw &&
        (matched.investigating_organ?.name || '').toLowerCase() !== parsed.organRaw.toLowerCase()
      ) {
        changes.push(
          `Tergov organi: ${matched.investigating_organ?.name || '—'} → ${parsed.organRaw}`,
        );
      }
      if (parsed.crimePart && (matched.crime_part || '') !== parsed.crimePart) {
        changes.push(`Modda qismi: ${matched.crime_part || '—'} → ${parsed.crimePart}`);
      }
      if (parsed.crimeBand && (matched.crime_band || '') !== parsed.crimeBand) {
        changes.push(`Modda bandi: ${matched.crime_band || '—'} → ${parsed.crimeBand}`);
      }

      // Davomidan qo'shilgan ustunlar va qo'shimcha tab o'zgarishlari
      if (parsed.crimeMethodRaw) changes.push(`Jinoyat usuli: ${parsed.crimeMethodRaw}`);
      if (parsed.detectionSourceRaw) changes.push(`Aniqlash manbasi: ${parsed.detectionSourceRaw}`);
      if (parsed.crimeStatusRaw) changes.push(`Status: ${parsed.crimeStatusRaw}`);
      if (parsed.platform && (matched.platform || '') !== parsed.platform) {
        changes.push(`Platforma: ${parsed.platform}`);
      }
      if (parsed.channelUrl && (matched.channel_or_source_url || '') !== parsed.channelUrl) {
        changes.push(`Havola yangilandi`);
      }
      if (
        parsed.estimatedDamage !== null &&
        Number(matched.estimated_damage || 0) !== parsed.estimatedDamage
      ) {
        changes.push(`Zarar: ${parsed.estimatedDamage.toLocaleString('uz-UZ')} UZS`);
      }
      if (parsed.officerNotes && (matched.officer_notes || '') !== parsed.officerNotes) {
        changes.push('Xodim izohi qo‘shildi');
      }
      if (parsed.extraSuspects.length > 0) {
        changes.push(`+${parsed.extraSuspects.length} ta gumonlanuvchi`);
      }
      if (parsed.extraClues.length > 0) {
        changes.push(`+${parsed.extraClues.length} ta raqamli iz/karta`);
      }
      if (parsed.extraMeasures.length > 0) {
        changes.push(`+${parsed.extraMeasures.length} ta ko'rilgan chora`);
      }
      if (parsed.extraEvidences.length > 0) {
        changes.push(`+${parsed.extraEvidences.length} ta ashyoviy dalil`);
      }

      const action: DetectedCrimeImportAction = jiChanged
        ? 'UPDATE_JI'
        : changes.length > 0
          ? 'UPDATE_META'
          : 'UNCHANGED';

      return {
        parsed,
        existing: matched,
        matchReason,
        action,
        changes,
      };
    });

    return {
      detectedHeaderRow: headerRowNumber,
      parsedRows,
      orphanErrors,
      matchedPairs,
    };
  }

  async preview(
    buffer: Buffer,
    currentUser?: JwtAccessPayload,
  ): Promise<DetectedCrimeImportPreviewResponse> {
    const { detectedHeaderRow, matchedPairs, orphanErrors } = await this.parseAndMatchWorkbook(
      buffer,
      currentUser,
    );

    let newCount = 0;
    let updateJiCount = 0;
    let updateMetaCount = 0;
    let unchangedCount = 0;
    let errorCount = 0;

    const rows: DetectedCrimeImportPreviewRow[] = matchedPairs.map(
      ({ parsed, existing, matchReason, action, changes }) => {
        if (action === 'NEW') newCount++;
        else if (action === 'UPDATE_JI') updateJiCount++;
        else if (action === 'UPDATE_META') updateMetaCount++;
        else if (action === 'UNCHANGED') unchangedCount++;
        else errorCount++;

        const articleParts = [
          parsed.isAttemptJk25 ? 'JK 25-m.,' : null,
          parsed.crimeArticle || parsed.mjtkArticle,
          parsed.crimePart,
          parsed.crimeBand ? `${parsed.crimeBand}-band` : null,
        ].filter(Boolean);

        const invParsed = parsed.investigatorRaw
          ? parseInvestigatorRawLabel(parsed.investigatorRaw)
          : null;

        return {
          rowNumber: parsed.rowNumber,
          linkCode: parsed.linkCode,
          externalStatId: parsed.externalStatId,
          jiNumber: parsed.jiNumber,
          oldJiNumber: existing?.decision_number || null,
          matchedCaseNumber: existing?.case_number || null,
          matchedId: existing?.id || null,
          matchReason,
          articleLabel: articleParts.join(' ') || null,
          districtName: parsed.district?.name || parsed.districtRaw,
          neighborhoodName: parsed.neighborhoodRaw
            ? cleanMahallaDisplayName(parsed.neighborhoodRaw)
            : null,
          sector: parsed.sector,
          committedAt: parsed.committedAtIso,
          initiatedAt: parsed.decisionDateIso,
          organName: parsed.organRaw,
          investigatorName: invParsed?.fullName
            ? [invParsed.position, invParsed.fullName].filter(Boolean).join(' ')
            : null,
          cardStatus: parsed.cardApprovalStatus,
          isSolved: parsed.isSolved,
          suspectsCount: parsed.extraSuspects.length,
          cluesCount: parsed.extraClues.length,
          measuresCount: parsed.extraMeasures.length,
          evidencesCount: parsed.extraEvidences.length,
          action,
          changes,
          errors: parsed.errors,
          warnings: parsed.warnings,
        };
      },
    );

    return {
      totalRows: rows.length,
      newCount,
      updateJiCount,
      updateMetaCount,
      unchangedCount,
      errorCount,
      warningCount: rows.filter((r) => (r.warnings?.length ?? 0) > 0).length,
      orphanErrorsCount: orphanErrors.length,
      detectedHeaderRow,
      rows,
      orphanErrors,
    };
  }

  private async resolveOrCreateNeighborhood(
    districtId: string,
    rawName: string | null,
    sector: number | null,
    cacheByDistrict: Map<string, Neighborhood[]>,
  ): Promise<Neighborhood | null> {
    if (!rawName || !rawName.trim()) return null;
    if (!cacheByDistrict.has(districtId)) {
      const list = await this.neighborhoodRepo.find({ where: { district_id: districtId } });
      cacheByDistrict.set(districtId, list);
    }
    const list = cacheByDistrict.get(districtId)!;
    const targetStem = canonicalMahallaStem(rawName);
    if (!targetStem) return null;

    let found = list.find((n) => canonicalMahallaStem(n.name) === targetStem) || null;
    if (!found) {
      const displayName = cleanMahallaDisplayName(rawName);
      try {
        found = await this.neighborhoodRepo.save(
          this.neighborhoodRepo.create({
            name: displayName,
            district_id: districtId,
            sector: sector ?? null,
          }),
        );
        list.push(found);
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          const fresh = await this.neighborhoodRepo.find({ where: { district_id: districtId } });
          cacheByDistrict.set(districtId, fresh);
          found =
            fresh.find(
              (n) =>
                canonicalMahallaStem(n.name) === targetStem ||
                n.name.toLowerCase() === displayName.toLowerCase(),
            ) || null;
        } else {
          throw err;
        }
      }
    } else if (found.sector == null && sector != null) {
      found.sector = sector;
      await this.neighborhoodRepo.save(found);
    }

    return found;
  }

  private async resolveOrCreateCrime(
    articleRaw: string | null,
    gravity: CrimeGravity | null,
    categoryLabel: string | null,
    crimesCache: Map<string, Crime>,
  ): Promise<Crime | null> {
    if (!articleRaw) return null;
    const key = articleRaw.toLowerCase().trim();
    if (crimesCache.has(key)) return crimesCache.get(key)!;

    let created: Crime;
    try {
      created = await this.crimeRepo.save(
        this.crimeRepo.create({
          article: articleRaw,
          title: articleRaw,
          gravity: gravity || CrimeGravity.OGIR,
          category: categoryLabel || null,
          scope: 'CRIMINAL_CODE',
        }),
      );
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        const all = await this.crimeRepo.find({ where: { scope: 'CRIMINAL_CODE' } });
        for (const c of all) {
          if (c.article) crimesCache.set(c.article.toLowerCase().trim(), c);
        }
        return crimesCache.get(key) || null;
      }
      throw err;
    }
    crimesCache.set(key, created);
    return created;
  }

  private async upsertSuspectCitizen(
    s: ParsedExtraSuspectRow,
    resolveDistrict: (raw: string | null) => District | null,
    neighborhoodsByDistrict: Map<string, Neighborhood[]>,
  ): Promise<Citizen | null> {
    if (!this.citizenRepo) return null;

    let existing: Citizen | null = null;
    // PINFL va pasport bazada unikal: zid nomzod rad etilsa, yangi fuqaroga o'sha pasport yozilmaydi
    let dropPassport = false;
    if (s.pinfl) {
      // PINFL aniq identifikator (unikal): moslik doim qabul qilinadi
      existing = await this.citizenRepo.findOne({ where: { pinfl: s.pinfl } });
    }
    if (!existing && s.passport) {
      const cand = await this.citizenRepo.findOne({ where: { passport: s.passport } });
      if (cand) {
        if (suspectIdentifiersConflict(cand, s)) dropPassport = true;
        else existing = cand;
      }
    }
    if (!existing && s.phone) {
      const cand = await this.citizenRepo.findOne({ where: { phone_number: s.phone } });
      if (cand && !suspectIdentifiersConflict(cand, s)) existing = cand;
    }
    // Ism + tug'ilgan sana (faqat ikkalasi ham bo'lsa); bir nechta namesake bo'lsa eng eskisi,
    // identifikatori zid bo'lsa - yangi fuqaro yaratiladi.
    if (!existing && s.birthDate) {
      const normName = normalizeForDualScriptSearch(s.fullName);
      if (normName) {
        const candidates = await this.citizenRepo
          .createQueryBuilder('c')
          .where(
            `${sqlDualScriptEquals('c.full_name', 'normName')} AND c.birth_date = :birthDate`,
            {
              normName,
              birthDate: s.birthDate,
            },
          )
          .orderBy('c.created_at', 'ASC')
          .take(20)
          .getMany();
        existing = pickNameBirthMatch(
          candidates.filter((c) => sameBirthDate(c.birth_date, s.birthDate)),
          s.fullName,
          { passport: s.passport, pinfl: s.pinfl, phone: s.phone },
        );
      }
    }

    const citizenDistrict = resolveDistrict(s.districtRaw);
    const citizenNeighborhood =
      citizenDistrict && s.neighborhoodRaw
        ? await this.resolveOrCreateNeighborhood(
            citizenDistrict.id,
            s.neighborhoodRaw,
            null,
            neighborhoodsByDistrict,
          )
        : null;

    if (existing) {
      let changed = false;
      // PINFL/pasport unikal: boshqa fuqaroda bo'lsa, mavjud fuqaroga yozilmaydi (aks holda saqlash buziladi)
      if (s.pinfl && !existing.pinfl) {
        const holder = await this.citizenRepo.findOne({ where: { pinfl: s.pinfl } });
        if (!holder || holder.id === existing.id) {
          existing.pinfl = s.pinfl;
          changed = true;
        }
      }
      if (s.passport && !existing.passport && !dropPassport) {
        const holder = await this.citizenRepo.findOne({ where: { passport: s.passport } });
        if (!holder || holder.id === existing.id) {
          existing.passport = s.passport;
          changed = true;
        }
      }
      if (s.phone && !existing.phone_number) {
        existing.phone_number = s.phone;
        changed = true;
      }
      if (s.birthDate && !existing.birth_date) {
        existing.birth_date = s.birthDate;
        changed = true;
      }
      if (s.gender && !existing.gender) {
        existing.gender = s.gender;
        changed = true;
      }
      if (citizenDistrict && !existing.district_id) {
        existing.district_id = citizenDistrict.id;
        changed = true;
      }
      if (citizenNeighborhood && !existing.neighborhood_id) {
        existing.neighborhood_id = citizenNeighborhood.id;
        changed = true;
      }
      if (s.address && !existing.address) {
        existing.address = s.address;
        changed = true;
      }
      return changed ? this.citizenRepo.save(existing) : existing;
    }

    const created = this.citizenRepo.create({
      full_name: s.fullName,
      phone_number: s.phone,
      passport: dropPassport ? null : s.passport,
      pinfl: s.pinfl,
      birth_date: s.birthDate,
      gender: s.gender,
      district_id: citizenDistrict?.id || null,
      neighborhood_id: citizenNeighborhood?.id || null,
      address: s.address,
    });
    return this.citizenRepo.save(created);
  }

  private mergeSuspectTreeNodes(
    existingTree: SuspectTreeNode[] | null | undefined,
    clues: ParsedExtraClueRow[],
  ): { merged: SuspectTreeNode[]; addedCount: number; cardNumbers: string[] } {
    const list: SuspectTreeNode[] = Array.isArray(existingTree) ? [...existingTree] : [];
    const seen = new Set<string>();

    for (const node of list) {
      const rec = node as unknown as Record<string, unknown>;
      const rawKey = typeof rec.field_key === 'string' ? rec.field_key : node.label || '';
      const k = rawKey.toLowerCase().trim();
      const v = (node.value || '').toLowerCase().trim();
      if (v) seen.add(`${k}::${v}`);
    }

    let addedCount = 0;
    const cardNumbers: string[] = [];

    for (const c of clues) {
      const sig = `${c.fieldKey.toLowerCase()}::${c.value.toLowerCase()}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      addedCount++;

      // Faqat fieldKey === 'card' va aynan 16 raqam bo'lsa karta yoziladi (telefon/@username/yashirin - yo'q)
      if (c.fieldKey === 'card') {
        const cardInput = classifyCardInput(c.value);
        if (cardInput.kind === 'full' && cardInput.cardNumber)
          cardNumbers.push(cardInput.cardNumber);
      }

      list.push({
        id: crypto.randomUUID(),
        field_key: c.fieldKey,
        field_label: c.fieldLabel,
        label: c.fieldLabel,
        value: c.value,
        ...(c.note ? { note: c.note } : {}),
      } as unknown as SuspectTreeNode);
    }

    return { merged: list, addedCount, cardNumbers };
  }

  private mergeMeasuresList(
    existingMeasures: DetectedCrimeMeasure[] | null | undefined,
    extra: ParsedExtraMeasureRow[],
  ): { merged: DetectedCrimeMeasure[]; addedCount: number } {
    const list: DetectedCrimeMeasure[] = Array.isArray(existingMeasures)
      ? [...existingMeasures]
      : [];
    const seen = new Set(
      list.map((m) => `${m.measure_type}::${(m.title || '').toLowerCase().trim()}`),
    );
    let addedCount = 0;

    for (const m of extra) {
      const sig = `${m.measureType}::${m.title.toLowerCase().trim()}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      addedCount++;
      list.push({
        id: crypto.randomUUID(),
        measure_type: m.measureType,
        title: m.title,
        reference_number: m.referenceNumber,
        date: m.date,
        notes: m.notes,
      });
    }

    return { merged: list, addedCount };
  }

  private async attachExtraRelations(
    crimeId: string,
    parsed: ParsedStatCrimeRow,
    resolveDistrict: (raw: string | null) => District | null,
    neighborhoodsByDistrict: Map<string, Neighborhood[]>,
    cardNumbersToEnsure: string[],
  ): Promise<{ suspectsAdded: number; evidencesAdded: number }> {
    let suspectsAdded = 0;
    let evidencesAdded = 0;

    // 1. Kartalar yagona master jadvalda mavjudligini ta'minlash (AGENTS.md 3-qoida)
    if (this.cardRepo && cardNumbersToEnsure.length > 0) {
      for (const cardNum of cardNumbersToEnsure) {
        if (!/^\d{16}$/.test(cardNum)) continue;
        const exists = await this.cardRepo.findOne({ where: { card_number: cardNum } });
        if (!exists) {
          try {
            await this.cardRepo.save(this.cardRepo.create({ card_number: cardNum }));
          } catch (err) {
            if (!isPgUniqueViolation(err)) throw err;
          }
        }
      }
    }

    // 2. Gumonlanuvchilarni fuqarolar reestridan deduplikatsiya qilib bog'lash (AGENTS.md 4-qoida)
    if (this.suspectRepo && this.citizenRepo && parsed.extraSuspects.length > 0) {
      const existingLinks = await this.suspectRepo.find({
        where: { detected_crime_id: crimeId },
      });
      const byCitizenId = new Map(existingLinks.map((l) => [l.citizen_id, l]));

      for (const s of parsed.extraSuspects) {
        const citizen = await this.upsertSuspectCitizen(
          s,
          resolveDistrict,
          neighborhoodsByDistrict,
        );
        if (!citizen) continue;

        const existingLink = byCitizenId.get(citizen.id);
        if (existingLink) {
          existingLink.role_in_crime = s.roleInCrime || existingLink.role_in_crime;
          existingLink.detention_status = s.detentionStatus || existingLink.detention_status;
          if (s.isRepeatOffender !== undefined) {
            existingLink.is_repeat_offender = s.isRepeatOffender;
          }
          if (s.notes) existingLink.notes = s.notes;
          await this.suspectRepo.save(existingLink);
        } else {
          const savedLink = await this.suspectRepo.save(
            this.suspectRepo.create({
              detected_crime_id: crimeId,
              citizen_id: citizen.id,
              role_in_crime: s.roleInCrime,
              detention_status: s.detentionStatus,
              is_repeat_offender: Boolean(s.isRepeatOffender),
              notes: s.notes,
            }),
          );
          byCitizenId.set(citizen.id, savedLink);
          suspectsAdded++;
        }
      }
    }

    // 3. Ashyoviy dalillarni bog'lash
    if (this.evidenceRepo && parsed.extraEvidences.length > 0) {
      const existingEvs = await this.evidenceRepo.find({
        where: { detected_crime_id: crimeId },
      });
      const seenEv = new Set(
        existingEvs.map(
          (e) =>
            `${e.evidence_type}::${(e.title || '').toLowerCase().trim()}::${(e.identifier_value || '').toLowerCase().trim()}`,
        ),
      );

      for (const ev of parsed.extraEvidences) {
        const sig = `${ev.evidenceType}::${ev.title.toLowerCase().trim()}::${(ev.identifierValue || '').toLowerCase().trim()}`;
        if (seenEv.has(sig)) continue;
        seenEv.add(sig);
        await this.evidenceRepo.save(
          this.evidenceRepo.create({
            detected_crime_id: crimeId,
            evidence_type: ev.evidenceType,
            title: ev.title,
            identifier_value: ev.identifierValue,
            seized_at: ev.seizedAt,
            notes: ev.notes,
          }),
        );
        evidencesAdded++;
      }
    }

    return { suspectsAdded, evidencesAdded };
  }

  /**
   * Ish raqami berish + saqlash bitta tranzaksiyada va UI bilan bir xil advisory lock ostida
   * (aks holda import va UI bir vaqtda bir xil raqam olishi mumkin).
   */
  private async saveWithGeneratedCaseNumber(entity: DetectedCrime): Promise<DetectedCrime> {
    return this.crimeCaseRepo.manager.transaction(async (manager) => {
      entity.case_number = await generateDetectedCrimeCaseNumber(manager);
      return manager.save(entity);
    });
  }

  async commit(
    buffer: Buffer,
    currentUser?: JwtAccessPayload,
    onProgress?: ImportProgressCallback,
  ): Promise<DetectedCrimeImportCommitResponse> {
    onProgress?.({
      phaseLabel: 'Aniqlangan jinoyatlar Excel fayli tahlil qilinmoqda...',
      totalRows: 0,
      processedRows: 0,
      createdCount: 0,
      updatedCount: 0,
      skippedCount: 0,
      errorCount: 0,
      caseNumberChangedCount: 0,
    });
    const { matchedPairs } = await this.parseAndMatchWorkbook(buffer, currentUser);
    onProgress?.({
      phaseLabel: `Bazaga yozilmoqda: 0 / ${matchedPairs.length} qator`,
      totalRows: matchedPairs.length,
      processedRows: 0,
      createdCount: 0,
      updatedCount: 0,
      skippedCount: 0,
      errorCount: 0,
      caseNumberChangedCount: 0,
    });

    const actor = currentUser
      ? await this.userRepo.findOne({ where: { auth_id: currentUser.sub } })
      : null;

    // Master jadvallar keshini yuklash
    const [allDistricts, allCrimes, allStatuses, allSources, allMethods, allUsers] =
      await Promise.all([
        this.districtRepo.find({ relations: { region: true } }),
        this.crimeRepo.find({ where: { scope: 'CRIMINAL_CODE' } }),
        this.crimeStatusRepo.find({ order: { sort_order: 'ASC' } }),
        this.detectionSourceRepo.find({ order: { sort_order: 'ASC' } }),
        this.crimeMethodRepo ? this.crimeMethodRepo.find() : Promise.resolve([]),
        this.userRepo.find ? this.userRepo.find() : Promise.resolve([]),
      ]);

    const qashqadaryoDistricts = allDistricts.filter(
      (d) => !d.region || d.region.code === 'QASHQADARYO',
    );
    const resolveDistrict = this.buildDistrictLookup(
      qashqadaryoDistricts.length > 0 ? qashqadaryoDistricts : allDistricts,
    );

    const crimesCache = new Map<string, Crime>();
    for (const c of allCrimes) {
      if (c.article) {
        crimesCache.set(
          normalizeApostrophes(cyrillicToLatinNormalized(c.article)).toLowerCase().trim(),
          c,
        );
      }
    }

    const statusesByName = new Map<string, DetectedCrimeStatus>();
    for (const st of allStatuses) {
      statusesByName.set(normalizeHeaderLookup(st.name), st);
      if (st.code) statusesByName.set(st.code.toLowerCase(), st);
    }

    const sourcesByName = new Map<string, DetectionSource>();
    for (const src of allSources) {
      sourcesByName.set(normalizeHeaderLookup(src.name), src);
      if (src.code) sourcesByName.set(src.code.toLowerCase(), src);
    }

    const methodsByName = new Map<string, CrimeMethod>();
    for (const m of allMethods) {
      methodsByName.set(normalizeHeaderLookup(m.name), m);
    }

    const usersByName = new Map<string, User>();
    for (const u of allUsers) {
      const fullName = [u.last_name, u.first_name].filter(Boolean).join(' ').trim();
      if (fullName) usersByName.set(normalizeHeaderLookup(fullName), u);
    }

    const neighborhoodsByDistrict = new Map<string, Neighborhood[]>();
    const organsCache = new Map<string, InvestigatingOrgan>();
    const investigatorsCache = new Map<string, Investigator>();

    const invStatus =
      allStatuses.find((s) => s.code === 'TERGOVGA_YUBORILDI') ||
      allStatuses.find((s) => s.is_default) ||
      allStatuses[0] ||
      null;

    const cyberSource =
      allSources.find((s) => s.code === 'CYBER_MONITORING') || allSources[0] || null;

    let createdCount = 0;
    const createdIds: string[] = [];
    let updatedJiCount = 0;
    let updatedMetaCount = 0;
    let unchangedCount = 0;
    let failedCount = 0;
    let linkedSuspectsCount = 0;
    let linkedCluesCount = 0;
    let linkedMeasuresCount = 0;
    let linkedEvidencesCount = 0;

    const jiUpdates: DetectedCrimeImportCommitResponse['jiUpdates'] = [];
    const errors: DetectedCrimeImportCommitResponse['errors'] = [];
    const warnings: DetectedCrimeImportCommitResponse['warnings'] = [];

    for (const { parsed, existing, matchReason, action } of matchedPairs) {
      if (action !== 'ERROR' && parsed.warnings.length > 0) {
        warnings.push({
          rowNumber: parsed.rowNumber,
          jiNumber: parsed.jiNumber,
          messages: parsed.warnings,
        });
      }
      if (action === 'ERROR') {
        failedCount++;
        errors.push({
          rowNumber: parsed.rowNumber,
          jiNumber: parsed.jiNumber,
          messages: parsed.errors,
        });
        continue;
      }

      if (action === 'UNCHANGED') {
        unchangedCount++;
        continue;
      }

      try {
        const districtId = parsed.district?.id || existing?.district_id || null;

        // 1. Mahalla (master)
        const neighborhood =
          districtId && parsed.neighborhoodRaw && !parsed.isSyntheticFromChildTabs
            ? await this.resolveOrCreateNeighborhood(
                districtId,
                parsed.neighborhoodRaw,
                parsed.sector,
                neighborhoodsByDistrict,
              )
            : null;

        // 2. Jinoyat moddasi (master)
        const crime = !parsed.isSyntheticFromChildTabs
          ? await this.resolveOrCreateCrime(
              parsed.crimeArticle,
              parsed.crimeGravity,
              parsed.crimeCategoryLabel,
              crimesCache,
            )
          : null;

        // 3. Tergov organi (master)
        let organ: InvestigatingOrgan | null = null;
        if (parsed.organRaw) {
          const orgKey = parsed.organRaw.toLowerCase().trim();
          if (organsCache.has(orgKey)) {
            organ = organsCache.get(orgKey)!;
          } else {
            organ = await this.organsService.findOrCreate({
              name: parsed.organRaw,
              district_id: districtId,
            });
            organsCache.set(orgKey, organ);
          }
        }

        // 5. Tergovchi / Surishtiruvchi (master)
        let investigator: Investigator | null = null;
        if (parsed.investigatorRaw) {
          const invParsed = parseInvestigatorRawLabel(parsed.investigatorRaw);
          if (invParsed.fullName) {
            const invKey = invParsed.fullName.toLowerCase();
            if (investigatorsCache.has(invKey)) {
              investigator = investigatorsCache.get(invKey)!;
            } else {
              investigator = await this.investigatorsService.findOrCreate({
                full_name: invParsed.fullName,
                position: invParsed.position,
                investigating_organ_id: organ?.id || null,
                district_id: districtId,
              });
              investigatorsCache.set(invKey, investigator);
            }
          }
        }

        // 6. Davomidan qo'shilgan katalog ustunlari
        const resolvedMethod = parsed.crimeMethodRaw
          ? methodsByName.get(normalizeHeaderLookup(parsed.crimeMethodRaw)) || null
          : null;
        const resolvedSource = parsed.detectionSourceRaw
          ? sourcesByName.get(normalizeHeaderLookup(parsed.detectionSourceRaw)) || null
          : null;
        const resolvedStatus = parsed.crimeStatusRaw
          ? statusesByName.get(normalizeHeaderLookup(parsed.crimeStatusRaw)) || null
          : null;
        const resolvedOfficer = parsed.detectedByRaw
          ? usersByName.get(normalizeHeaderLookup(parsed.detectedByRaw)) || null
          : null;

        if (action === 'NEW') {
          const caseNumber = parsed.caseNumberOverride || null;
          const qualStr = [
            parsed.isAttemptJk25 ? 'JK 25-m.,' : null,
            parsed.crimeArticle || parsed.mjtkArticle || 'Jinoyat ishi',
            parsed.crimePart,
            parsed.crimeBand ? `${parsed.crimeBand}-band` : null,
          ]
            .filter(Boolean)
            .join(' ');
          const locStr = [parsed.district?.name, neighborhood?.name].filter(Boolean).join(', ');
          const generatedTitle = [qualStr, locStr ? `— ${locStr}` : null]
            .filter(Boolean)
            .join(' ')
            .slice(0, 250);

          const detectedAt =
            parsed.detectedAtOverride ||
            parsed.decisionDate ||
            parsed.registeredAt ||
            parsed.committedAt ||
            new Date();

          const effectiveStatus = resolvedStatus || invStatus;
          const deadlineAt =
            parsed.slaDays && !effectiveStatus?.is_final
              ? new Date(detectedAt.getTime() + parsed.slaDays * 86400000)
              : null;

          const cluesMerged = this.mergeSuspectTreeNodes([], parsed.extraClues);
          const measuresMerged = this.mergeMeasuresList([], parsed.extraMeasures);

          const effectiveSolved =
            parsed.isSolved !== null
              ? parsed.isSolved
              : parsed.extraSuspects.length > 0
                ? true
                : null;

          const entity = this.crimeCaseRepo.create({
            case_number: caseNumber,
            external_stat_id: parsed.externalStatId,
            account_type: parsed.accountType,
            title:
              parsed.titleOverride ||
              generatedTitle ||
              parsed.jiNumber ||
              'Hisobga olingan jinoyat ishi',
            description: parsed.description,
            fabula_hash: parsed.fabulaHash,
            report_number: parsed.reportNumber,
            report_date: parsed.reportDate,
            kusp_number: parsed.kuspNumber,
            detected_at: detectedAt,
            committed_at: parsed.committedAt,
            committed_time_note: parsed.committedTimeNote,
            registered_at: parsed.registeredAt,
            qualification_type:
              parsed.qualificationTypeOverride || DetectedCrimeQualification.CRIMINAL,
            crime_id: crime?.id || null,
            crime_part: parsed.crimePart,
            crime_band: parsed.crimeBand,
            is_attempt_jk25: parsed.isAttemptJk25,
            crime_gravity: parsed.crimeGravity,
            crime_category_label: parsed.crimeCategoryLabel,
            crime_method_id: resolvedMethod?.id || null,
            mjtk_article: parsed.mjtkArticle,
            detection_source_id:
              resolvedSource?.id || (effectiveSolved === false ? null : cyberSource?.id || null),
            district_id: districtId,
            neighborhood_id: neighborhood?.id || null,
            sector: parsed.sector ?? neighborhood?.sector ?? null,
            cyber_district_id: parsed.cyberDistrict?.id || districtId,
            investigating_organ_id: organ?.id || null,
            investigator_id: investigator?.id || null,
            card_approval_status: parsed.cardApprovalStatus,
            investigation_result: parsed.investigationResult,
            is_solved: effectiveSolved,
            stat_flags: parsed.statFlags,
            platform: parsed.platform,
            channel_or_source_url: parsed.channelUrl,
            suspect_tree: cluesMerged.merged,
            measures: measuresMerged.merged,
            estimated_damage: parsed.estimatedDamage,
            officer_notes: parsed.officerNotes,
            crime_status_id: effectiveStatus?.id || null,
            decision_number: parsed.jiNumber,
            previous_decision_numbers: [],
            decision_date: parsed.decisionDate,
            decision_note: parsed.decisionNote,
            sla_days: parsed.slaDays,
            deadline_at: deadlineAt,
            closed_at: effectiveStatus?.is_final ? new Date() : null,
            detected_by_id: resolvedOfficer?.id || actor?.id || null,
            created_by_id: actor?.id || null,
            is_deleted: false,
          });

          const saved = caseNumber
            ? await this.crimeCaseRepo.save(entity)
            : await this.saveWithGeneratedCaseNumber(entity);
          linkedCluesCount += cluesMerged.addedCount;
          linkedMeasuresCount += measuresMerged.addedCount;

          const relRes = await this.attachExtraRelations(
            saved.id,
            parsed,
            resolveDistrict,
            neighborhoodsByDistrict,
            cluesMerged.cardNumbers,
          );
          linkedSuspectsCount += relRes.suspectsAdded;
          linkedEvidencesCount += relRes.evidencesAdded;

          if (parsed.extraSuspects.length > 0 || cluesMerged.addedCount > 0) {
            await this.intelligenceSync?.syncDetectedCrimeById(saved.id);
          }
          if (deadlineAt) {
            void this.slaQueueService?.scheduleForDetectedCrime(saved.id);
          }

          createdCount++;
          createdIds.push(saved.id);
        } else if (existing && (action === 'UPDATE_JI' || action === 'UPDATE_META')) {
          delete (existing as unknown as Record<string, unknown>).crime;
          delete (existing as unknown as Record<string, unknown>).district;
          delete (existing as unknown as Record<string, unknown>).neighborhood;
          delete (existing as unknown as Record<string, unknown>).investigating_organ;
          delete (existing as unknown as Record<string, unknown>).investigator;

          const oldJi = existing.decision_number?.trim() || null;
          const newJi = parsed.jiNumber?.trim() || null;

          if (newJi && (!oldJi || oldJi.toLowerCase() !== newJi.toLowerCase())) {
            const history: PreviousDecisionNumberEntry[] = Array.isArray(
              existing.previous_decision_numbers,
            )
              ? [...existing.previous_decision_numbers]
              : [];
            if (oldJi && !history.some((h) => h.number.toLowerCase() === oldJi.toLowerCase())) {
              history.push({
                number: oldJi,
                replaced_by: newJi,
                replaced_at: new Date().toISOString(),
              });
            }
            existing.previous_decision_numbers = history;
            existing.decision_number = newJi;
          }

          if (!parsed.isSyntheticFromChildTabs) {
            if (parsed.externalStatId) existing.external_stat_id = parsed.externalStatId;
            if (parsed.accountType) existing.account_type = parsed.accountType;
            if (parsed.titleOverride) existing.title = parsed.titleOverride;
            if (parsed.detectedAtOverride) existing.detected_at = parsed.detectedAtOverride;
            if (parsed.committedAt) existing.committed_at = parsed.committedAt;
            if (parsed.committedTimeNote) existing.committed_time_note = parsed.committedTimeNote;
            if (parsed.registeredAt) existing.registered_at = parsed.registeredAt;
            if (parsed.qualificationTypeOverride) {
              existing.qualification_type = parsed.qualificationTypeOverride;
            }
            if (crime) existing.crime_id = crime.id;
            if (parsed.crimePart) existing.crime_part = parsed.crimePart;
            if (parsed.crimeBand) existing.crime_band = parsed.crimeBand;
            if (parsed.hasExplicitJk25) existing.is_attempt_jk25 = parsed.isAttemptJk25;
            if (parsed.crimeGravity) existing.crime_gravity = parsed.crimeGravity;
            if (parsed.crimeCategoryLabel) {
              existing.crime_category_label = parsed.crimeCategoryLabel;
            }
            if (resolvedMethod) existing.crime_method_id = resolvedMethod.id;
            if (parsed.mjtkArticle) existing.mjtk_article = parsed.mjtkArticle;
            if (resolvedSource) existing.detection_source_id = resolvedSource.id;
            applyDistrictAndNeighborhood(existing, districtId, neighborhood?.id ?? null);
            if (parsed.sector != null) existing.sector = parsed.sector;
            if (parsed.cyberDistrict) existing.cyber_district_id = parsed.cyberDistrict.id;
            if (organ) existing.investigating_organ_id = organ.id;
            if (investigator) existing.investigator_id = investigator.id;
            if (parsed.cardApprovalStatus) {
              existing.card_approval_status = parsed.cardApprovalStatus;
            }
            if (parsed.investigationResult) {
              existing.investigation_result = parsed.investigationResult;
            }
            if (parsed.isSolved !== null) existing.is_solved = parsed.isSolved;
            if (resolvedStatus) existing.crime_status_id = resolvedStatus.id;
            if (parsed.decisionDate) existing.decision_date = parsed.decisionDate;
            if (parsed.decisionNote) existing.decision_note = parsed.decisionNote;
            if (parsed.reportNumber) existing.report_number = parsed.reportNumber;
            if (parsed.reportDate) existing.report_date = parsed.reportDate;
            if (parsed.kuspNumber) existing.kusp_number = parsed.kuspNumber;
            if (parsed.platform) existing.platform = parsed.platform;
            if (parsed.channelUrl) existing.channel_or_source_url = parsed.channelUrl;
            if (parsed.estimatedDamage !== null) {
              existing.estimated_damage = parsed.estimatedDamage;
            }
            if (parsed.officerNotes) existing.officer_notes = parsed.officerNotes;
            if (resolvedOfficer) existing.detected_by_id = resolvedOfficer.id;
            if (parsed.slaDays) {
              existing.sla_days = parsed.slaDays;
              const base = existing.detected_at ? new Date(existing.detected_at) : new Date();
              existing.deadline_at = new Date(base.getTime() + parsed.slaDays * 86400000);
            }
            if (parsed.description && !existing.description) {
              existing.description = parsed.description;
              existing.fabula_hash = parsed.fabulaHash;
            }
            existing.stat_flags = { ...(existing.stat_flags || {}), ...parsed.statFlags };
          }

          const cluesMerged = this.mergeSuspectTreeNodes(existing.suspect_tree, parsed.extraClues);
          if (cluesMerged.addedCount > 0) {
            existing.suspect_tree = cluesMerged.merged;
            linkedCluesCount += cluesMerged.addedCount;
          }

          const measuresMerged = this.mergeMeasuresList(existing.measures, parsed.extraMeasures);
          if (measuresMerged.addedCount > 0) {
            existing.measures = measuresMerged.merged;
            linkedMeasuresCount += measuresMerged.addedCount;
          }

          if (parsed.extraSuspects.length > 0 && existing.is_solved === null) {
            existing.is_solved = true;
          }

          await this.crimeCaseRepo.save(existing);

          const relRes = await this.attachExtraRelations(
            existing.id,
            parsed,
            resolveDistrict,
            neighborhoodsByDistrict,
            cluesMerged.cardNumbers,
          );
          linkedSuspectsCount += relRes.suspectsAdded;
          linkedEvidencesCount += relRes.evidencesAdded;

          if (parsed.extraSuspects.length > 0 || cluesMerged.addedCount > 0) {
            await this.intelligenceSync?.syncDetectedCrimeById(existing.id);
          }

          if (action === 'UPDATE_JI' && newJi) {
            updatedJiCount++;
            jiUpdates.push({
              id: existing.id,
              case_number: existing.case_number,
              old_ji_number: oldJi,
              new_ji_number: newJi,
              match_reason: matchReason,
            });
          } else {
            updatedMetaCount++;
          }
        }
      } catch (err) {
        this.logger.error(`Qator ${parsed.rowNumber} importida xatolik:`, err);
        failedCount++;
        errors.push({
          rowNumber: parsed.rowNumber,
          jiNumber: parsed.jiNumber,
          messages: [err instanceof Error ? err.message : "Noma'lum xatolik"],
        });
      }

      const processedDc =
        createdCount + updatedJiCount + updatedMetaCount + unchangedCount + failedCount;
      if (onProgress && (processedDc % 5 === 0 || processedDc >= matchedPairs.length)) {
        onProgress({
          phaseLabel: `Bazaga yozilmoqda: ${processedDc} / ${matchedPairs.length} qator`,
          totalRows: matchedPairs.length,
          processedRows: processedDc,
          createdCount,
          updatedCount: updatedJiCount + updatedMetaCount,
          skippedCount: unchangedCount,
          errorCount: failedCount,
          caseNumberChangedCount: updatedJiCount,
        });
      }
    }

    void this.notificationsService?.onRecordsImported('DETECTED_CRIME', createdIds);

    return {
      totalRows: matchedPairs.length,
      createdCount,
      updatedJiCount,
      updatedMetaCount,
      unchangedCount,
      failedCount,
      linkedSuspectsCount,
      linkedCluesCount,
      linkedMeasuresCount,
      linkedEvidencesCount,
      jiUpdates,
      errors,
      warnings,
    };
  }
}

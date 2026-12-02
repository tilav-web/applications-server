import { BadRequestException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as ExcelJS from 'exceljs';
import { Repository } from 'typeorm';

import { CrimeGravity } from '../../common/enums/crime-gravity.enum';
import { Role } from '../../common/enums/role.enum';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { getAllowedDistrictIds } from '../../common/utils/district-scope.util';
import { isPgUniqueViolation, normalizeApostrophes } from '../../common/utils/normalization.util';
import { cyrillicToLatinNormalized } from '../../common/utils/uzbek-latin.util';
import { Crime } from '../applications/crimes/crime.entity';
import { DecisionType } from '../applications/decision-types/decision-type.entity';
import { District } from '../applications/districts/district.entity';
import { Neighborhood } from '../applications/neighborhoods/neighborhood.entity';
import { User } from '../users/user.entity';
import { computeFabulaHash } from './detected-crimes.service';
import {
  DetectedCrime,
  DetectedCrimeQualification,
  type DetectedCrimeStatFlags,
  type PreviousDecisionNumberEntry,
} from './entities/detected-crime.entity';
import { DetectedCrimeStatus } from './entities/detected-crime-status.entity';
import { DetectionSource } from './entities/detection-source.entity';
import { InvestigatingOrgan } from './entities/investigating-organ.entity';
import { Investigator } from './entities/investigator.entity';
import { InvestigatingOrgansService } from './investigating-organs.service';
import { InvestigatorsService, parseInvestigatorRawLabel } from './investigators.service';

export type DetectedCrimeImportAction = 'NEW' | 'UPDATE_JI' | 'UPDATE_META' | 'UNCHANGED' | 'ERROR';

export interface DetectedCrimeImportPreviewRow {
  rowNumber: number;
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
  action: DetectedCrimeImportAction;
  changes: string[];
  errors: string[];
}

export interface DetectedCrimeImportPreviewResponse {
  totalRows: number;
  newCount: number;
  updateJiCount: number;
  updateMetaCount: number;
  unchangedCount: number;
  errorCount: number;
  detectedHeaderRow: number;
  rows: DetectedCrimeImportPreviewRow[];
}

export interface DetectedCrimeImportCommitResponse {
  totalRows: number;
  createdCount: number;
  updatedJiCount: number;
  updatedMetaCount: number;
  unchangedCount: number;
  failedCount: number;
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
}

type ColumnKey =
  | 'external_stat_id'
  | 'account_type'
  | 'ji_number'
  | 'jk25'
  | 'crime_article'
  | 'crime_part'
  | 'crime_band'
  | 'committed_at'
  | 'decision_type'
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
  | 'is_solved';

const HEADER_ALIASES: Array<[ColumnKey, string[]]> = [
  ['external_stat_id', ['id', 'stat id', 'tashqi id']],
  ['account_type', ['hisob']],
  ['ji_number', ['ji raqami', 'jinoyat ishi raqami', 'ji / qaror raqami', 'qaror raqami']],
  ['jk25', ['jk 25 m.', 'jk 25 m', 'jk 25-m.', 'jk 25']],
  ['crime_article', ['jk moddasi', 'jinoyat moddasi', 'modda']],
  ['crime_part', ['qismi', 'modda qismi']],
  ['crime_band', ['bandi', 'modda bandi']],
  ['committed_at', ['sodir etilgan vaqti', 'sodir etilgan sana']],
  [
    'decision_type',
    ["qo'zg'atish yoki rad etish (b/v)", "qo'zg'atish yoki rad etish", 'qaror turi'],
  ],
  ['decision_date', ["qo'zg'atilgan vaqti", "qo'zg'atilgan sana", 'qaror sanasi']],
  ['registered_at', ["ro'yxatga olingan sana", "ro'yxatga olingan vaqti"]],
  ['region', ['viloyat']],
  ['district', ['tuman', 'hudud (tuman)']],
  ['neighborhood', ['maxalla', 'mahalla', 'mfy']],
  ['card_approval_status', ['kartochka statusi', 'karta statusi']],
  ['investigation_result', ['tergov natijasi']],
  ['crime_gravity', ['tavsifi', "og'irlik darajasi", "jinoyat og'irligi"]],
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
  ['description', ['jinoyat matni', 'fabula']],
  ['sector', ['sektor']],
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
];

function normalizeHeaderLookup(raw: string): string {
  return normalizeApostrophes(cyrillicToLatinNormalized(raw))
    .toLowerCase()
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

function canonicalMahallaStem(rawName: string): string {
  const lat = normalizeApostrophes(cyrillicToLatinNormalized(rawName))
    .toLowerCase()
    .replace(/["«»“”]/g, ' ')
    .replace(/\b(mahalla\s+fuqarolar\s+yig'?ini|mfy|mahallasi|mahalla|qfy|ofy)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, '')
    .trim();
  return lat;
}

function cleanMahallaDisplayName(rawName: string): string {
  const lat = normalizeApostrophes(cyrillicToLatinNormalized(rawName))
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
  const lat = normalizeApostrophes(cyrillicToLatinNormalized(raw)).replace(/\s+/g, ' ').trim();
  return lat.replace(/-?\s*modda$/i, '-modda');
}

function cleanCrimePart(raw: string | null): string | null {
  if (!raw) return null;
  const lat = normalizeApostrophes(cyrillicToLatinNormalized(raw)).replace(/\s+/g, ' ').trim();
  return lat || null;
}

function cleanCrimeBand(raw: string | null): string | null {
  if (!raw) return null;
  const lat = normalizeApostrophes(cyrillicToLatinNormalized(raw))
    .replace(/-?\s*bandi?$/i, '')
    .replace(/["«»“”()]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return lat || null;
}

function parseGravity(raw: string | null): CrimeGravity | null {
  if (!raw) return null;
  const norm = normalizeApostrophes(cyrillicToLatinNormalized(raw)).toLowerCase().trim();
  if (!norm) return null;
  if (norm.includes('uncha')) return CrimeGravity.UNCHA_OGIR_BOLMAGAN;
  if (norm.includes("o'rta") || norm.includes('ortacha') || norm.includes("o'rtacha")) {
    return CrimeGravity.ORTA_OGIR;
  }
  if (norm.includes("o'ta") || norm.includes('juda')) return CrimeGravity.JUDA_OGIR;
  if (norm.includes("og'ir") || norm.includes('ogir')) return CrimeGravity.OGIR;
  return null;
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

function parseBoolFlag(raw: string | null): boolean {
  if (!raw) return false;
  const norm = normalizeApostrophes(cyrillicToLatinNormalized(raw)).toLowerCase().trim();
  return norm === '1' || norm === '1.0' || norm === 'ha' || norm === 'true' || norm === '+';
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

interface ParsedStatCrimeRow {
  rowNumber: number;
  externalStatId: string | null;
  accountType: string | null;
  jiNumber: string | null;
  isAttemptJk25: boolean;
  crimeArticle: string | null;
  crimePart: string | null;
  crimeBand: string | null;
  committedAt: Date | null;
  committedAtIso: string | null;
  decisionTypeLabel: string | null;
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
  errors: string[];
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
    @InjectRepository(DecisionType)
    private readonly decisionTypeRepo: Repository<DecisionType>,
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
      const iso = val.toISOString().slice(0, 10);
      return { date: new Date(`${iso}T00:00:00+05:00`), iso };
    }
    if (typeof val === 'number' && val > 1000 && val < 80000) {
      const epoch = Date.UTC(1899, 11, 30);
      const d = new Date(epoch + Math.round(val) * 86400000);
      const iso = d.toISOString().slice(0, 10);
      return { date: new Date(`${iso}T00:00:00+05:00`), iso };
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
    const maxCol = Math.min(ws.actualColumnCount || ws.columnCount || 60, 80);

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
      bestMap.has('ji_number') || bestMap.has('crime_article') || bestMap.has('description');
    if (bestMap.size < 3 || !hasCoreColumns) {
      throw new BadRequestException(
        'Excel fayl sarlavhalari tanilmadi. «ЖИ рақами», «ЖК моддаси», «туман», «Жиноят матни» ustunlari mavjud tahliliy_hisobot (.xlsx) faylini yuklang.',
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

  private async parseAndMatchWorkbook(
    buffer: Buffer,
    currentUser?: JwtAccessPayload,
  ): Promise<{
    detectedHeaderRow: number;
    parsedRows: ParsedStatCrimeRow[];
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

    const allDistricts = await this.districtRepo.find({ relations: { region: true } });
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

    const parsedRows: ParsedStatCrimeRow[] = [];
    const seenStatIdsInFile = new Set<string>();
    const maxRow = Math.min(ws.rowCount, headerRowNumber + 2500);

    for (let r = headerRowNumber + 1; r <= maxRow; r++) {
      const row = ws.getRow(r);
      const rawStatId = getStr(row, 'external_stat_id');
      const jiRaw = getStr(row, 'ji_number');
      const descRaw = getStr(row, 'description');
      const crimeRaw = getStr(row, 'crime_article');
      const districtRaw = getStr(row, 'district');

      if (!rawStatId && !jiRaw && !descRaw && !crimeRaw && !districtRaw) {
        continue;
      }

      // Jami / Itogo qatorlarini tashlab ketish
      if (!jiRaw && !descRaw && rawStatId && /^(jami|itogo|всего|жами)/i.test(rawStatId.trim())) {
        continue;
      }

      const errors: string[] = [];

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

      const jiNumber = toCleanLatin(jiRaw);
      if (!jiNumber && !descRaw) {
        errors.push("Kamida «ЖИ рақами» yoki «Жиноят матни» to'ldirilgan bo'lishi shart");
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

      const description = toCleanLatin(descRaw);
      const fabulaHash = computeFabulaHash(description);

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
        externalStatId,
        accountType: toCleanLatin(getStr(row, 'account_type')),
        jiNumber,
        isAttemptJk25: Boolean(getStr(row, 'jk25')),
        crimeArticle: crimeRaw ? cleanCrimeArticle(crimeRaw) : null,
        crimePart: cleanCrimePart(getStr(row, 'crime_part')),
        crimeBand: cleanCrimeBand(getStr(row, 'crime_band')),
        committedAt: committedParsed.date,
        committedAtIso: committedParsed.iso,
        decisionTypeLabel: toCleanLatin(getStr(row, 'decision_type')),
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
        errors,
      });
    }

    // Mavjud active detected_crimes larni yuklab, ko'p bosqichli aqlli solishtirish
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
    const byDistrict = new Map<string, DetectedCrime[]>();

    for (const ex of existingCrimes) {
      if (ex.external_stat_id) {
        byExternalId.set(ex.external_stat_id.trim(), ex);
      }
      if (ex.decision_number) {
        byDecisionNumber.set(ex.decision_number.trim().toLowerCase(), ex);
      }
      if (Array.isArray(ex.previous_decision_numbers)) {
        for (const prev of ex.previous_decision_numbers) {
          if (prev?.number) {
            byDecisionNumber.set(prev.number.trim().toLowerCase(), ex);
          }
        }
      }
      const dKey = ex.district_id || '__NONE__';
      const arr = byDistrict.get(dKey) || [];
      arr.push(ex);
      byDistrict.set(dKey, arr);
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

      // 1-BOSQICH: Tashqi Stat ID (A ustundagi id: masalan, 5877663)
      if (parsed.externalStatId && byExternalId.has(parsed.externalStatId)) {
        const cand = byExternalId.get(parsed.externalStatId)!;
        if (!claimedExistingIds.has(cand.id)) {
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
        const candidates = [
          ...(parsed.district ? byDistrict.get(parsed.district.id) || [] : []),
          ...(parsed.district ? [] : existingCrimes),
        ].filter((c) => !claimedExistingIds.has(c.id));

        if (parsed.registeredAt) {
          const targetTime = parsed.registeredAt.getTime();
          const regMatch = candidates.find(
            (c) => c.registered_at && new Date(c.registered_at).getTime() === targetTime,
          );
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
              const d1 = new Date(cand.committed_at).toISOString().slice(0, 10);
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
      matchedPairs,
    };
  }

  async preview(
    buffer: Buffer,
    currentUser?: JwtAccessPayload,
  ): Promise<DetectedCrimeImportPreviewResponse> {
    const { detectedHeaderRow, matchedPairs } = await this.parseAndMatchWorkbook(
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
          parsed.crimeArticle,
          parsed.crimePart,
          parsed.crimeBand ? `${parsed.crimeBand}-band` : null,
        ].filter(Boolean);

        const invParsed = parsed.investigatorRaw
          ? parseInvestigatorRawLabel(parsed.investigatorRaw)
          : null;

        return {
          rowNumber: parsed.rowNumber,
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
          action,
          changes,
          errors: parsed.errors,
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
      detectedHeaderRow,
      rows,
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
        }),
      );
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        const all = await this.crimeRepo.find();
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

  private async resolveOrCreateDecisionType(
    labelRaw: string | null,
    cache: Map<string, DecisionType>,
  ): Promise<DecisionType | null> {
    if (!labelRaw) return null;
    const norm = labelRaw.toLowerCase().trim();
    if (cache.has(norm)) return cache.get(norm)!;

    // «Jinoyat ishi qo'zg'atilgan (X/Y)» kabi yaqin moslikni tekshirish
    for (const [k, dt] of cache.entries()) {
      if (norm.includes("jinoyat ishi qo'zg'atilgan") && k.includes("jinoyat ishi qo'zg'atilgan")) {
        return dt;
      }
    }

    const saved = await this.decisionTypeRepo.save(
      this.decisionTypeRepo.create({ name: labelRaw, is_active: true }),
    );
    cache.set(norm, saved);
    return saved;
  }

  private async generateNextCaseNumber(): Promise<string> {
    const year = new Date().getFullYear();
    const prefix = `AJ-${year}-`;
    const rows: Array<{ max_seq: string | number | null }> = await this.crimeCaseRepo.manager.query(
      `SELECT MAX(CAST(SUBSTRING(case_number FROM $1) AS BIGINT)) AS max_seq
       FROM detected_crimes
       WHERE is_deleted = false AND case_number LIKE $2 AND SUBSTRING(case_number FROM $1) ~ '^[0-9]{1,15}$'`,
      [`^AJ-${year}-([0-9]+)$`, `${prefix}%`],
    );
    const nextSeq = Number(rows[0]?.max_seq || 0) + 1;
    return `${prefix}${String(nextSeq).padStart(4, '0')}`;
  }

  async commit(
    buffer: Buffer,
    currentUser?: JwtAccessPayload,
  ): Promise<DetectedCrimeImportCommitResponse> {
    const { matchedPairs } = await this.parseAndMatchWorkbook(buffer, currentUser);

    const actor = currentUser
      ? await this.userRepo.findOne({ where: { auth_id: currentUser.sub } })
      : null;

    // Master jadvallar keshini yuklash
    const [allCrimes, allDecisions, allStatuses, allSources] = await Promise.all([
      this.crimeRepo.find(),
      this.decisionTypeRepo.find(),
      this.crimeStatusRepo.find({ order: { sort_order: 'ASC' } }),
      this.detectionSourceRepo.find({ order: { sort_order: 'ASC' } }),
    ]);

    const crimesCache = new Map<string, Crime>();
    for (const c of allCrimes) {
      if (c.article) {
        crimesCache.set(
          normalizeApostrophes(cyrillicToLatinNormalized(c.article)).toLowerCase().trim(),
          c,
        );
      }
    }

    const decisionsCache = new Map<string, DecisionType>();
    for (const d of allDecisions) {
      decisionsCache.set(
        normalizeApostrophes(cyrillicToLatinNormalized(d.name)).toLowerCase().trim(),
        d,
      );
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
    let updatedJiCount = 0;
    let updatedMetaCount = 0;
    let unchangedCount = 0;
    let failedCount = 0;

    const jiUpdates: DetectedCrimeImportCommitResponse['jiUpdates'] = [];
    const errors: DetectedCrimeImportCommitResponse['errors'] = [];

    for (const { parsed, existing, matchReason, action } of matchedPairs) {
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
          districtId && parsed.neighborhoodRaw
            ? await this.resolveOrCreateNeighborhood(
                districtId,
                parsed.neighborhoodRaw,
                parsed.sector,
                neighborhoodsByDistrict,
              )
            : null;

        // 2. Jinoyat moddasi (master)
        const crime = await this.resolveOrCreateCrime(
          parsed.crimeArticle,
          parsed.crimeGravity,
          parsed.crimeCategoryLabel,
          crimesCache,
        );

        // 3. Qaror turi (master)
        const decisionType = await this.resolveOrCreateDecisionType(
          parsed.decisionTypeLabel,
          decisionsCache,
        );

        // 4. Tergov organi (master)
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

        if (action === 'NEW') {
          const caseNumber = await this.generateNextCaseNumber();
          const qualStr = [
            parsed.isAttemptJk25 ? 'JK 25-m.,' : null,
            parsed.crimeArticle || 'Jinoyat ishi',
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
            parsed.decisionDate || parsed.registeredAt || parsed.committedAt || new Date();

          const entity = this.crimeCaseRepo.create({
            case_number: caseNumber,
            external_stat_id: parsed.externalStatId,
            account_type: parsed.accountType,
            title: generatedTitle || parsed.jiNumber || 'Hisobga olingan jinoyat ishi',
            description: parsed.description,
            fabula_hash: parsed.fabulaHash,
            detected_at: detectedAt,
            committed_at: parsed.committedAt,
            committed_time_note: parsed.committedTimeNote,
            registered_at: parsed.registeredAt,
            qualification_type: DetectedCrimeQualification.CRIMINAL,
            crime_id: crime?.id || null,
            crime_part: parsed.crimePart,
            crime_band: parsed.crimeBand,
            is_attempt_jk25: parsed.isAttemptJk25,
            crime_gravity: parsed.crimeGravity,
            crime_category_label: parsed.crimeCategoryLabel,
            detection_source_id: parsed.isSolved === false ? null : cyberSource?.id || null,
            district_id: districtId,
            neighborhood_id: neighborhood?.id || null,
            sector: parsed.sector ?? neighborhood?.sector ?? null,
            cyber_district_id: parsed.cyberDistrict?.id || districtId,
            investigating_organ_id: organ?.id || null,
            investigator_id: investigator?.id || null,
            card_approval_status: parsed.cardApprovalStatus,
            investigation_result: parsed.investigationResult,
            is_solved: parsed.isSolved,
            stat_flags: parsed.statFlags,
            crime_status_id: invStatus?.id || null,
            decision_type_id: decisionType?.id || null,
            decision_number: parsed.jiNumber,
            previous_decision_numbers: [],
            decision_date: parsed.decisionDate,
            detected_by_id: actor?.id || null,
            created_by_id: actor?.id || null,
            is_deleted: false,
          });

          await this.crimeCaseRepo.save(entity);
          createdCount++;
        } else if (existing && (action === 'UPDATE_JI' || action === 'UPDATE_META')) {
          // Stale relation obyektlarini tozalash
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

          if (parsed.externalStatId) existing.external_stat_id = parsed.externalStatId;
          if (parsed.accountType) existing.account_type = parsed.accountType;
          if (parsed.committedAt) existing.committed_at = parsed.committedAt;
          if (parsed.committedTimeNote) existing.committed_time_note = parsed.committedTimeNote;
          if (parsed.registeredAt) existing.registered_at = parsed.registeredAt;
          if (crime) existing.crime_id = crime.id;
          if (parsed.crimePart) existing.crime_part = parsed.crimePart;
          if (parsed.crimeBand) existing.crime_band = parsed.crimeBand;
          existing.is_attempt_jk25 = parsed.isAttemptJk25;
          if (parsed.crimeGravity) existing.crime_gravity = parsed.crimeGravity;
          if (parsed.crimeCategoryLabel) existing.crime_category_label = parsed.crimeCategoryLabel;
          if (districtId) existing.district_id = districtId;
          if (neighborhood) existing.neighborhood_id = neighborhood.id;
          if (parsed.sector != null) existing.sector = parsed.sector;
          if (parsed.cyberDistrict) existing.cyber_district_id = parsed.cyberDistrict.id;
          if (organ) existing.investigating_organ_id = organ.id;
          if (investigator) existing.investigator_id = investigator.id;
          if (parsed.cardApprovalStatus) existing.card_approval_status = parsed.cardApprovalStatus;
          if (parsed.investigationResult) {
            existing.investigation_result = parsed.investigationResult;
          }
          if (parsed.isSolved !== null) existing.is_solved = parsed.isSolved;
          if (decisionType) existing.decision_type_id = decisionType.id;
          if (parsed.decisionDate) existing.decision_date = parsed.decisionDate;
          if (parsed.description && !existing.description) {
            existing.description = parsed.description;
            existing.fabula_hash = parsed.fabulaHash;
          }
          existing.stat_flags = { ...(existing.stat_flags || {}), ...parsed.statFlags };

          await this.crimeCaseRepo.save(existing);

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
    }

    return {
      totalRows: matchedPairs.length,
      createdCount,
      updatedJiCount,
      updatedMetaCount,
      unchangedCount,
      failedCount,
      jiUpdates,
      errors,
    };
  }
}

import { BadRequestException, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ILike, In, IsNull, Not, Repository } from 'typeorm';

import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { getAllowedDistrictIds } from '../../common/utils/district-scope.util';
import { type LightSheet, readFirstSheetLight } from '../../common/utils/excel-row-reader.util';
import {
  escapeLikePattern,
  getApostropheVariants,
  isPgUniqueViolation,
  normalizeApostrophes,
} from '../../common/utils/normalization.util';
import { cyrillicToLatinNormalized } from '../../common/utils/uzbek-latin.util';
import { Application } from '../applications/application.entity';
import { Crime } from '../applications/crimes/crime.entity';
import { District } from '../applications/districts/district.entity';
import { Neighborhood } from '../applications/neighborhoods/neighborhood.entity';
import { captureDirectWrite } from '../audit/audit-change.capture';
import {
  computeFabulaHash,
  generateDetectedCrimeCaseNumber,
} from '../detected-crimes/detected-crimes.service';
import { applyDistrictAndNeighborhood } from '../detected-crimes/detected-crimes-import.service';
import { DetectedCrime } from '../detected-crimes/entities/detected-crime.entity';
import { DetectedCrimeStatus } from '../detected-crimes/entities/detected-crime-status.entity';
import { InvestigatingOrgansService } from '../detected-crimes/investigating-organs.service';
import {
  InvestigatorsService,
  parseInvestigatorRawLabel,
} from '../detected-crimes/investigators.service';
import type { ImportProgressCallback } from '../import-jobs/import-job.types';
import { NotificationsService } from '../notifications/notifications.service';
import { User } from '../users/user.entity';
import { buildDetectedCrimeFields } from './criminal-case-to-detected.util';
import {
  analyzeCriminalCaseFabula,
  buildCriminalCaseSearchLatin,
  deriveProceduralStageAndSolved,
  type ExtractedCardMention,
  normalizeCrimeArticleLabel,
  normalizeDistrictKey,
  normalizeHeaderKey,
  parseExcelDateFlexible,
} from './criminal-cases.utils';
import { CriminalCasesEnrichmentService } from './criminal-cases-enrichment.service';
import { findVictimCitizenId } from './criminal-cases-victim.util';
import {
  CriminalCase,
  type CriminalCaseStatFlags,
  type PreviousCaseNumberEntry,
} from './entities/criminal-case.entity';

type ColumnKey =
  | 'external_stat_id'
  | 'account_type'
  | 'case_number'
  | 'is_attempt_jk25'
  | 'crime_article'
  | 'crime_part'
  | 'crime_band'
  | 'committed_at'
  | 'decision_label'
  | 'initiated_at'
  | 'registered_at'
  | 'region_name'
  | 'district_name'
  | 'neighborhood_name'
  | 'card_approval_status'
  | 'investigation_result'
  | 'crime_gravity'
  | 'classification'
  | 'organ_name'
  | 'investigator_raw'
  | 'fabula'
  | 'sector'
  | 'in_mahalla'
  | 'public_place'
  | 'special_flag'
  | 'ng_area_type'
  | 'ng_area_name'
  | 'special_object_jiem'
  | 'iib_flag'
  | 'cyber_flag'
  | 'market_area'
  | 'cyber_district_name'
  | 'iio_flag'
  | 'refusal_organ'
  | 'committed_time_note'
  | 'is_solved';

export interface CriminalCaseImportChangedItem {
  id: string;
  external_stat_id: string | null;
  old_case_number: string;
  new_case_number: string;
  synced_applications_count: number;
}

export interface CriminalCaseImportResult {
  detectedHeaderRow: number;
  totalRows: number;
  createdCount: number;
  updatedCount: number;
  detectedCreatedCount?: number;
  detectedUpdatedCount?: number;
  createdDetectedIds?: string[];
  /** Bir xil stat ID boshqa jadvalda (jinoyat ishi ↔ aniqlangan jinoyat) mavjudligi sababli o'tkazilgan qatorlar */
  crossTableConflictCount?: number;
  caseNumberChangedCount: number;
  skippedCount: number;
  errorCount: number;
  changedCases: CriminalCaseImportChangedItem[];
  errors: Array<{ rowNumber: number; external_stat_id: string | null; message: string }>;
}

export interface CriminalCaseImportPreviewArticle {
  key: string;
  label: string;
  count: number;
  /** Shulardan nechtasi avval «Qo'zg'atilgan jinoyatlar»ga yozilgan: ular ko'chirilmaydi */
  existingCaseCount: number;
}

export interface CriminalCaseImportPreviewResult {
  detectedHeaderRow: number;
  totalRows: number;
  articles: CriminalCaseImportPreviewArticle[];
}

function normalizeArticleFilterKey(raw?: string | null): string {
  const cleaned = normalizeCrimeArticleLabel(raw || '') || (raw || '').trim();
  return cleaned ? cleaned.toLowerCase().replace(/\s+/g, ' ') : '__unspecified__';
}

const normalizeStatId = (raw: string): string => raw.replace(/\.0+$/, '').trim();

/** Oxirgi qatordagi "Жами" / "Итого" yig'indisi */
const isTotalsRow = (statId: string | null, caseNumber: string | null, fabula: string | null) =>
  !caseNumber && !fabula && !!statId && /^(jami|itogo|total|жам|итого)/i.test(statId);

/** Multipart maydonidagi tanlangan moddalar: JSON massiv yoki vergul bilan ajratilgan ro'yxat */
export function parseDetectedArticles(raw?: string): string[] | undefined {
  if (!raw?.trim()) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === 'string')
      : undefined;
  } catch {
    return raw
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean);
  }
}

const HEADER_ALIASES: Record<ColumnKey, string[]> = {
  external_stat_id: ['id'],
  account_type: ['hisob', 'xisob'],
  case_number: ['ji raqami', 'jinoyat ishi raqami'],
  is_attempt_jk25: ['jk 25 m', 'jk 25'],
  crime_article: ['jk moddasi', 'modda'],
  crime_part: ['qismi'],
  crime_band: ['bandi'],
  committed_at: ['sodir etilgan vaqti'],
  decision_label: [
    'qo zg atish yoki rad etish b v',
    "qo'zg'atish yoki rad etish b v",
    'qozgatish yoki rad etish b v',
  ],
  initiated_at: ["qo'zg'atilgan vaqti", 'qo zg atilgan vaqti', 'qozgatilgan vaqti'],
  registered_at: ["ro'yxatga olingan sana", 'ro yxatga olingan sana', 'royxatga olingan sana'],
  region_name: ['viloyat'],
  district_name: ['tuman'],
  neighborhood_name: ['maxalla', 'mahalla'],
  card_approval_status: ['kartochka statusi'],
  investigation_result: ['tergov natijasi'],
  crime_gravity: ['tavsifi'],
  classification: ['tasnifi'],
  organ_name: ['organ'],
  investigator_raw: ['kimning ish yurituvida fish', 'kimning ish yurituvida'],
  fabula: ['jinoyat matni', 'fabula'],
  sector: ['sektor'],
  in_mahalla: ['mahalla hududida', 'maxalla hududida'],
  public_place: ['jamoat joyi'],
  special_flag: ['maxsus'],
  ng_area_type: ['milliy gvardiya hudud turi'],
  ng_area_name: ['milliy gvardiya hudud nomi'],
  special_object_jiem: [
    'maxsus obyekt yoki jiem hududida',
    'maxsus ob ekt yoki jiem hududida',
    "maxsus ob'ekt yoki jiem hududida",
  ],
  iib_flag: ['iib'],
  cyber_flag: ['kiber'],
  market_area: ['bozor hududi'],
  cyber_district_name: ['kiber jinoyat tumani'],
  iio_flag: ['iio'],
  refusal_organ: ["qo'zg'atishni rad qilgan organ", 'qo zg atishni rad qilgan organ'],
  committed_time_note: ['sodir etilgan soati', 'codir etilgan soati'],
  is_solved: ['jinoyat fosh etilganmi', 'fosh etilganmi'],
};

function cellToString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    // Excel butun ID larni ba'zan 5877663.0 sifatida saqlaydi
    return Number.isInteger(value) ? String(value) : String(value);
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (Array.isArray(obj.richText)) {
      const txt = obj.richText
        .map((r: { text?: string }) => r?.text || '')
        .join('')
        .trim();
      return txt.length > 0 ? txt : null;
    }
    if ('result' in obj && obj.result !== undefined && obj.result !== null) {
      return cellToString(obj.result);
    }
    if ('text' in obj && typeof obj.text === 'string') {
      const t = obj.text.trim();
      return t.length > 0 ? t : null;
    }
  }
  return null;
}

@Injectable()
export class CriminalCasesImportService {
  private readonly logger = new Logger(CriminalCasesImportService.name);

  constructor(
    @InjectRepository(CriminalCase)
    private readonly criminalCaseRepo: Repository<CriminalCase>,
    @InjectRepository(Application)
    private readonly applicationRepo: Repository<Application>,
    @InjectRepository(District)
    private readonly districtRepo: Repository<District>,
    @InjectRepository(Neighborhood)
    private readonly neighborhoodRepo: Repository<Neighborhood>,
    @InjectRepository(Crime)
    private readonly crimeRepo: Repository<Crime>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly investigatingOrgansService: InvestigatingOrgansService,
    private readonly investigatorsService: InvestigatorsService,
    @Optional()
    private readonly enrichmentService?: CriminalCasesEnrichmentService,
    @Optional()
    @InjectRepository(DetectedCrime)
    private readonly detectedCrimeRepo?: Repository<DetectedCrime>,
    @Optional()
    private readonly notificationsService?: NotificationsService,
  ) {}

  async previewArticles(buffer: Buffer): Promise<CriminalCaseImportPreviewResult> {
    let sheet: LightSheet | null;
    try {
      sheet = await readFirstSheetLight(buffer);
    } catch {
      throw new BadRequestException(
        'Excel faylini o‘qib bo‘lmadi. Iltimos, haqiqiy .xlsx fayl yuklang.',
      );
    }

    if (!sheet || sheet.rowCount < 2) {
      throw new BadRequestException('Excel fayli bo‘sh yoki ma’lumot qatorlari mavjud emas');
    }

    const { headerRowNumber, colMap } = this.detectHeaderRow(sheet);
    if (!headerRowNumber || (!colMap.external_stat_id && !colMap.case_number)) {
      throw new BadRequestException(
        'Hisobot sarlavha qatori aniqlanmadi. Faylda «id» va «ЖИ рақами» ustunlari bo‘lishi kerak.',
      );
    }

    const counts = new Map<string, { label: string; count: number }>();
    const keyByStatId = new Map<string, string>();
    let totalRows = 0;

    for (let r = headerRowNumber + 1; r <= sheet.rowCount; r++) {
      const row = sheet.getRow(r);
      const extId = colMap.external_stat_id
        ? cellToString(row.getCell(colMap.external_stat_id).value)
        : null;
      const cNum = colMap.case_number ? cellToString(row.getCell(colMap.case_number).value) : null;
      const fab = colMap.fabula ? cellToString(row.getCell(colMap.fabula).value) : null;
      if (!extId && !cNum && !fab) continue;
      // Import o'tkazib yuboradigan qatorlar (yig'indi, raqamsiz) bu yerda ham sanalmaydi
      if ((!extId && !cNum) || isTotalsRow(extId, cNum, fab)) continue;

      totalRows += 1;
      const rawArticle = colMap.crime_article
        ? cellToString(row.getCell(colMap.crime_article).value)
        : null;
      const key = normalizeArticleFilterKey(rawArticle);
      const label =
        (rawArticle ? normalizeCrimeArticleLabel(rawArticle) : '') ||
        (rawArticle && rawArticle.trim()) ||
        'Modda ko‘rsatilmagan';

      const prev = counts.get(key);
      if (prev) {
        prev.count += 1;
      } else {
        counts.set(key, { label, count: 1 });
      }
      if (extId) keyByStatId.set(normalizeStatId(extId), key);
    }

    const existingByKey = new Map<string, number>();
    const statIds = [...keyByStatId.keys()];
    for (let i = 0; i < statIds.length; i += 5000) {
      const rows = await this.criminalCaseRepo.find({
        where: { external_stat_id: In(statIds.slice(i, i + 5000)), is_deleted: false },
        select: { id: true, external_stat_id: true },
      });
      for (const { external_stat_id } of rows) {
        const key = keyByStatId.get(external_stat_id ?? '');
        if (key) existingByKey.set(key, (existingByKey.get(key) ?? 0) + 1);
      }
    }

    const articles = Array.from(counts.entries())
      .map(([key, v]) => ({
        key,
        label: v.label,
        count: v.count,
        existingCaseCount: existingByKey.get(key) ?? 0,
      }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'uz'));

    return {
      detectedHeaderRow: headerRowNumber,
      totalRows,
      articles,
    };
  }

  /**
   * 1-Shakl (`tahliliy_hisobot.xlsx`) faylini to'g'ridan-to'g'ri import / upsert qiladi.
   * - Asosiy deduplikatsiya kaliti: `external_stat_id` (A ustun `id`).
   * - `ЖИ рақами` o'zgarsa (`ID998649` -> `M0011/2026-232`) eski raqam `previous_case_numbers` ga
   *   arxivlanadi va bog'langan arizalarning `decision_number` i sinxronlanadi.
   * - `fabula` asl yozuvida saqlanadi; 16 xonali kartalar `extracted_card_numbers` ga ajratiladi.
   * - Barcha tumanlar saqlanadi (kim yuklagan bo'lsa ham `created_by_id` / `updated_by_id` yoziladi).
   */
  async importExcel(
    buffer: Buffer,
    currentUser?: JwtAccessPayload,
    onProgress?: ImportProgressCallback,
    opts?: { detectedArticles?: string[] },
  ): Promise<CriminalCaseImportResult> {
    onProgress?.({
      phaseLabel: 'Excel fayli ochilmoqda...',
      totalRows: 0,
      processedRows: 0,
      createdCount: 0,
      updatedCount: 0,
      skippedCount: 0,
      errorCount: 0,
      caseNumberChangedCount: 0,
    });

    let sheet: LightSheet | null;
    try {
      sheet = await readFirstSheetLight(buffer);
    } catch {
      throw new BadRequestException(
        'Excel faylini o‘qib bo‘lmadi. Iltimos, haqiqiy .xlsx fayl yuklang.',
      );
    }

    if (!sheet || sheet.rowCount < 2) {
      throw new BadRequestException('Excel fayli bo‘sh yoki ma’lumot qatorlari mavjud emas');
    }

    const { headerRowNumber, colMap } = this.detectHeaderRow(sheet);
    if (!headerRowNumber || (!colMap.external_stat_id && !colMap.case_number)) {
      throw new BadRequestException(
        'Hisobot sarlavha qatori aniqlanmadi. Faylda «id» va «ЖИ рақами» ustunlari bo‘lishi kerak.',
      );
    }

    const actorUser = currentUser
      ? await this.userRepo.findOne({ where: { auth_id: currentUser.sub } })
      : null;
    const actorUserId = actorUser?.id || null;
    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);

    // Master jadvallar keshlari (import davomida N+1 so'rov va dublikat yaratilishining oldini oladi)
    const allDistricts = await this.districtRepo.find();
    const allCrimes = await this.crimeRepo.find({ where: { scope: 'CRIMINAL_CODE' } });
    const crimeMethodCodeMap = this.enrichmentService
      ? await this.enrichmentService.getCrimeMethodCodeMap()
      : new Map<string, string>();
    const pendingEntitySync: Array<{
      criminalCaseId: string;
      cards: ExtractedCardMention[];
      phoneNumbers: string[];
    }> = [];
    const neighborhoodCache = new Map<string, Neighborhood>();
    const organCache = new Map<
      string,
      Awaited<ReturnType<InvestigatingOrgansService['findOrCreate']>>
    >();
    const investigatorCache = new Map<
      string,
      Awaited<ReturnType<InvestigatorsService['findOrCreate']>>
    >();

    // Aniq progress foizi uchun faol ma'lumot qatorlari sonini oldindan hisoblaymiz
    let expectedTotalRows = 0;
    for (let r = headerRowNumber + 1; r <= sheet.rowCount; r++) {
      const row = sheet.getRow(r);
      const extId = colMap.external_stat_id
        ? cellToString(row.getCell(colMap.external_stat_id).value)
        : null;
      const cNum = colMap.case_number ? cellToString(row.getCell(colMap.case_number).value) : null;
      const fab = colMap.fabula ? cellToString(row.getCell(colMap.fabula).value) : null;
      if (extId || cNum || fab) {
        expectedTotalRows++;
      }
    }

    onProgress?.({
      phaseLabel: `Bazaga yozilmoqda: 0 / ${expectedTotalRows} qator`,
      totalRows: expectedTotalRows,
      processedRows: 0,
      createdCount: 0,
      updatedCount: 0,
      skippedCount: 0,
      errorCount: 0,
      caseNumberChangedCount: 0,
    });

    const detectedArticleSet = new Set(
      (opts?.detectedArticles || []).flatMap((a) => [a, normalizeArticleFilterKey(a)]),
    );

    // Moddasi tanlangan qatorlar jinoyat ishi bo'lib qo'zg'atilgan: aniqlangan jinoyatlar importi bilan bir xil holat
    const detectedStatus =
      detectedArticleSet.size > 0
        ? await this.detectedCrimeRepo?.manager
            .getRepository(DetectedCrimeStatus)
            .findOne({ where: { code: 'TERGOVGA_YUBORILDI' } })
        : null;

    const createdCaseIds: string[] = [];
    const result: CriminalCaseImportResult = {
      detectedHeaderRow: headerRowNumber,
      totalRows: 0,
      createdCount: 0,
      updatedCount: 0,
      detectedCreatedCount: 0,
      detectedUpdatedCount: 0,
      createdDetectedIds: [],
      crossTableConflictCount: 0,
      caseNumberChangedCount: 0,
      skippedCount: 0,
      errorCount: 0,
      changedCases: [],
      errors: [],
    };

    const now = new Date();
    const nowIso = now.toISOString();
    let processedCount = 0;

    // Shu fayldagi barcha stat ID lar: ikkala (eski va yangi) ID bir faylda bo'lsa, ular alohida
    // epizodlar — barmoq izi bo'yicha bir-biriga "ko'chirilmaydi" (flip-flop oldini olish).
    const fileStatIds = new Set<string>();
    if (colMap.external_stat_id) {
      for (let r = headerRowNumber + 1; r <= sheet.rowCount; r++) {
        const raw = cellToString(sheet.getRow(r).getCell(colMap.external_stat_id).value);
        if (raw) fileStatIds.add(raw.replace(/\.0+$/, '').trim());
      }
    }

    for (let r = headerRowNumber + 1; r <= sheet.rowCount; r++) {
      const row = sheet.getRow(r);
      const getRaw = (key: ColumnKey): unknown => {
        const idx = colMap[key];
        if (!idx) return null;
        return row.getCell(idx).value;
      };
      const getStr = (key: ColumnKey): string | null => cellToString(getRaw(key));

      const externalStatIdRaw = getStr('external_stat_id');
      const caseNumberRaw = getStr('case_number');
      const fabulaRaw = getStr('fabula');

      // Bo'sh qatorlarni o'tkazib yuborish
      if (!externalStatIdRaw && !caseNumberRaw && !fabulaRaw) {
        continue;
      }

      if (isTotalsRow(externalStatIdRaw, caseNumberRaw, fabulaRaw)) {
        result.skippedCount++;
        continue;
      }

      result.totalRows++;

      const externalStatId = externalStatIdRaw ? normalizeStatId(externalStatIdRaw) : null;
      const caseNumber = caseNumberRaw ? caseNumberRaw.replace(/\s+/g, ' ').trim() : null;

      if (!externalStatId && !caseNumber) {
        result.skippedCount++;
        continue;
      }

      try {
        // 1. Master ob'ektlarni AGENTS.md qoidasiga muvofiq dublikatsiz bog'lash
        const districtNameRaw = getStr('district_name');
        const district = districtNameRaw
          ? this.lookupExistingDistrict(districtNameRaw, allDistricts)
          : null;

        const cyberDistrictNameRaw = getStr('cyber_district_name');
        const cyberDistrict = cyberDistrictNameRaw
          ? this.lookupExistingDistrict(cyberDistrictNameRaw, allDistricts)
          : null;

        if (allowedDistrictIds !== null) {
          const allowedPrimary = !!district?.id && allowedDistrictIds.includes(district.id);
          const allowedCyber = !!cyberDistrict?.id && allowedDistrictIds.includes(cyberDistrict.id);
          if (!allowedPrimary && !allowedCyber) {
            result.errorCount++;
            if (result.errors.length < 100) {
              result.errors.push({
                rowNumber: r,
                external_stat_id: externalStatId || null,
                message:
                  'Ushbu qator sizga biriktirilmagan tumanga tegishli (import ruxsat etilmagan)',
              });
            }
            continue;
          }
        }

        const neighborhoodNameRaw = getStr('neighborhood_name');
        const neighborhood =
          neighborhoodNameRaw && district
            ? await this.findOrCreateNeighborhood(
                neighborhoodNameRaw,
                district.id,
                neighborhoodCache,
              )
            : null;

        const crimeArticleRaw = getStr('crime_article');
        const crime = crimeArticleRaw
          ? await this.findOrCreateCrime(crimeArticleRaw, allCrimes)
          : null;

        const organNameRaw = getStr('organ_name');
        let organ: Awaited<ReturnType<InvestigatingOrgansService['findOrCreate']>> | null = null;
        if (organNameRaw) {
          const orgKey = `${district?.id || ''}::${organNameRaw.toLowerCase().trim()}`;
          const cachedOrg = organCache.get(orgKey);
          if (cachedOrg) {
            organ = cachedOrg;
          } else {
            organ = await this.investigatingOrgansService.findOrCreate({
              name: organNameRaw,
              district_id: district?.id || null,
            });
            organCache.set(orgKey, organ);
          }
        }

        const investigatorRaw = getStr('investigator_raw');
        let investigator: Awaited<ReturnType<InvestigatorsService['findOrCreate']>> | null = null;
        if (investigatorRaw) {
          const parsedInv = parseInvestigatorRawLabel(investigatorRaw);
          if (parsedInv.fullName) {
            const invKey = `${organ?.id || ''}::${parsedInv.fullName.toLowerCase()}`;
            const cachedInv = investigatorCache.get(invKey);
            if (cachedInv) {
              investigator = cachedInv;
            } else {
              investigator = await this.investigatorsService.findOrCreate({
                full_name: investigatorRaw,
                investigating_organ_id: organ?.id || null,
                district_id: district?.id || null,
              });
              investigatorCache.set(invKey, investigator);
            }
          }
        }

        // 2. Mavjud yozuvni qidirish:
        //    - 1-o'rinda aniq `external_stat_id` (1-Shakl A ustuni — har bir epizod uchun yagona kalit).
        //    - Agar `external_stat_id` berilgan bo'lsa, faqat `external_stat_id IS NULL` (qo'lda kiritilgan)
        //      yozuvlargagina `case_number` orqali bog'lanadi; boshqa `external_stat_id` ga ega epizodni
        //      hech qachon ustidan yozib yubormaydi (bitta J.I. raqami ostida ko'p epizodlar bo'lishi mumkin).
        let existing: CriminalCase | null = null;
        if (externalStatId) {
          existing = await this.criminalCaseRepo.findOne({
            where: { external_stat_id: externalStatId, is_deleted: false },
          });
          if (!existing && caseNumber) {
            existing = await this.criminalCaseRepo.findOne({
              where: {
                case_number: ILike(escapeLikePattern(caseNumber)),
                external_stat_id: IsNull(),
                is_deleted: false,
              },
            });
          }
        } else if (caseNumber) {
          existing = await this.criminalCaseRepo.findOne({
            where: { case_number: ILike(escapeLikePattern(caseNumber)), is_deleted: false },
          });
        }

        if (existing && allowedDistrictIds !== null) {
          const existingAllowed =
            (!!existing.district_id && allowedDistrictIds.includes(existing.district_id)) ||
            (!!existing.cyber_district_id &&
              allowedDistrictIds.includes(existing.cyber_district_id));
          if (!existingAllowed) {
            result.errorCount++;
            if (result.errors.length < 100) {
              result.errors.push({
                rowNumber: r,
                external_stat_id: externalStatId || null,
                message: 'Mavjud jinoyat ishi boshqa tumanga tegishli (yangilash taqiqlangan)',
              });
            }
            continue;
          }
        }

        const statFlags: CriminalCaseStatFlags = {
          in_mahalla: getStr('in_mahalla'),
          public_place: getStr('public_place'),
          special_flag: getStr('special_flag'),
          ng_area_type: getStr('ng_area_type'),
          ng_area_name: getStr('ng_area_name'),
          special_object_jiem: getStr('special_object_jiem'),
          iib_flag: getStr('iib_flag'),
          cyber_flag: getStr('cyber_flag'),
          market_area: getStr('market_area'),
          iio_flag: getStr('iio_flag'),
        };

        const solvedRaw = getStr('is_solved');
        const cardApprovalStatus = getStr('card_approval_status');
        const investigationResult = getStr('investigation_result');
        const { proceduralStage, isSolved } = deriveProceduralStageAndSolved({
          solvedRaw,
          investigationResult,
          cardApprovalStatus,
        });
        const insights = analyzeCriminalCaseFabula(fabulaRaw, crime?.article || crimeArticleRaw);
        const autoCrimeMethodId = insights.crimeMethodCode
          ? crimeMethodCodeMap.get(insights.crimeMethodCode.toLowerCase()) || null
          : null;

        const committedAt = parseExcelDateFlexible(getRaw('committed_at'));
        const initiatedAt = parseExcelDateFlexible(getRaw('initiated_at'));
        const registeredAt = parseExcelDateFlexible(getRaw('registered_at'));

        // 2b. e-cyber ba'zan xuddi shu ishni YANGI external_stat_id bilan qayta beradi (eski ID keyingi
        //     eksportdan yo'qoladi). Stat ID bo'yicha topilmasa — "barmoq izi" bo'yicha mavjud faol
        //     ishni qidirib, yangi qator yaratmasdan yangilaymiz (eski ID tarixga yoziladi).
        if (
          !existing &&
          externalStatId &&
          caseNumber &&
          !(
            detectedArticleSet.has(normalizeArticleFilterKey(crimeArticleRaw)) &&
            this.detectedCrimeRepo
          )
        ) {
          const twin = await this.findFingerprintTwin({
            externalStatId,
            caseNumber,
            committedAt,
            victimFullName: insights.victimFullName || null,
            crimeArticleRaw,
            damageAmount: insights.damageAmount,
            fabula: fabulaRaw,
            fileStatIds,
          });
          if (twin) {
            const twinAllowed =
              allowedDistrictIds === null ||
              (!!twin.district_id && allowedDistrictIds.includes(twin.district_id)) ||
              (!!twin.cyber_district_id && allowedDistrictIds.includes(twin.cyber_district_id));
            if (!twinAllowed) {
              result.errorCount++;
              if (result.errors.length < 100) {
                result.errors.push({
                  rowNumber: r,
                  external_stat_id: externalStatId || null,
                  message: 'Mavjud jinoyat ishi boshqa tumanga tegishli (yangilash taqiqlangan)',
                });
              }
              continue;
            }
            existing = twin;
          }
        }

        // Jabrlanuvchini master citizens ga faqat ishonchli moslashda (F.I.SH. + tug'ilgan sana) bog'laymiz;
        // topilmasa NULL (yangi fuqaro yaratilmaydi). Ism/sana o'zgarmagan bo'lsa mavjud bog'lanish saqlanadi.
        const victimName = insights.victimFullName || existing?.victim_full_name || null;
        const victimBirth = insights.victimBirthDate || existing?.victim_birth_date || null;
        const victimUnchanged =
          !!existing?.victim_citizen_id &&
          existing.victim_full_name === victimName &&
          existing.victim_birth_date === victimBirth;
        const victimCitizenId = victimUnchanged
          ? (existing?.victim_citizen_id ?? null)
          : await findVictimCitizenId(this.criminalCaseRepo.manager, victimName, victimBirth);

        const payload: Partial<CriminalCase> = {
          external_stat_id: externalStatId || existing?.external_stat_id || null,
          account_type: getStr('account_type'),
          is_attempt_jk25: getStr('is_attempt_jk25'),
          crime_id: crime?.id || null,
          crime_article_raw: crimeArticleRaw,
          crime_part: getStr('crime_part'),
          crime_band: getStr('crime_band'),
          committed_at: committedAt,
          committed_time_note: getStr('committed_time_note'),
          decision_label: getStr('decision_label'),
          initiated_at: initiatedAt,
          registered_at: registeredAt,
          region_name: getStr('region_name'),
          district_id: district?.id || null,
          neighborhood_id: neighborhood?.id || null,
          cyber_district_id: cyberDistrict?.id || null,
          sector: getStr('sector'),
          card_approval_status: cardApprovalStatus,
          investigation_result: investigationResult,
          crime_gravity: getStr('crime_gravity'),
          classification: getStr('classification'),
          investigating_organ_id: organ?.id || null,
          investigator_id: investigator?.id || null,
          investigator_raw: investigatorRaw,
          fabula: fabulaRaw,
          extracted_card_numbers: insights.cardNumbers,
          extracted_phone_numbers: insights.phoneNumbers,
          stat_flags: statFlags,
          refusal_organ: getStr('refusal_organ'),
          is_solved: isSolved,
          solved_raw: solvedRaw,
          procedural_stage: proceduralStage,
          damage_amount:
            insights.damageAmount !== null
              ? insights.damageAmount.toFixed(2)
              : (existing?.damage_amount ?? null),
          damage_currency:
            insights.damageAmount !== null
              ? insights.damageCurrency
              : existing?.damage_currency || 'UZS',
          crime_method_id: autoCrimeMethodId || existing?.crime_method_id || null,
          platform: insights.platform || existing?.platform || null,
          appeal_channel: insights.appealChannel || existing?.appeal_channel || null,
          appeal_number_raw: insights.appealNumberRaw || existing?.appeal_number_raw || null,
          victim_full_name: insights.victimFullName || existing?.victim_full_name || null,
          victim_birth_date: insights.victimBirthDate || existing?.victim_birth_date || null,
          victim_citizen_id: victimCitizenId,
          last_imported_at: now,
          updated_by_id: actorUserId,
        };

        // Agar foydalanuvchi ushbu moddani "Aniqlangan jinoyatlar"ga o'tkazishni belgilagan bo'lsa
        const rowArticleKey = normalizeArticleFilterKey(crimeArticleRaw);
        const routeToDetected = detectedArticleSet.has(rowArticleKey) && !!this.detectedCrimeRepo;

        // Bitta stat yozuvi ikkala jadvalda (jinoyat ishi va aniqlangan jinoyat) turmasligi shart.
        // Ko'chirish (eski yozuvni o'chirish) bog'langan arizalar/o'tkazmalar sababli xavfli, shuning
        // uchun qator o'tkazib yuboriladi va hodimga aniq sabab ko'rsatiladi.
        if (routeToDetected && existing) {
          this.pushCrossTableConflict(
            result,
            r,
            externalStatId,
            `Bu yozuv avval «Jinoyat ishlari»ga import qilingan (J.I.: ${existing.case_number || '—'}). Ikki jadvalda dublikat bo‘lmasligi uchun o‘tkazib yuborildi.`,
          );
          continue;
        }
        if (!routeToDetected && !existing && externalStatId && this.detectedCrimeRepo) {
          const detectedTwin = await this.detectedCrimeRepo.findOne({
            where: { external_stat_id: externalStatId, is_deleted: false },
            select: { id: true, decision_number: true },
          });
          if (detectedTwin) {
            this.pushCrossTableConflict(
              result,
              r,
              externalStatId,
              `Bu yozuv avval «Aniqlangan jinoyatlar»ga import qilingan (J.I.: ${detectedTwin.decision_number || '—'}). Ikki jadvalda dublikat bo‘lmasligi uchun o‘tkazib yuborildi.`,
            );
            continue;
          }
        }

        if (routeToDetected && this.detectedCrimeRepo) {
          // Mavjud yozuvni jinoyat ishlari bilan bir xil qoida bo'yicha qidirish: stat ID berilgan
          // bo'lsa, J.I. raqami orqali faqat stat ID siz (qo'lda kiritilgan) yozuvga bog'lanadi —
          // bitta J.I. raqami ostidagi boshqa epizodni ustidan yozib yubormaslik uchun.
          let existingDetected: DetectedCrime | null = null;
          if (externalStatId) {
            existingDetected = await this.detectedCrimeRepo.findOne({
              where: { external_stat_id: externalStatId, is_deleted: false },
            });
            if (!existingDetected && caseNumber) {
              existingDetected = await this.detectedCrimeRepo.findOne({
                where: {
                  decision_number: ILike(escapeLikePattern(caseNumber)),
                  external_stat_id: IsNull(),
                  is_deleted: false,
                },
              });
            }
            if (!existingDetected && caseNumber && fabulaRaw) {
              // Xuddi shu yozuv yangi stat ID bilan qayta kelgan: J.I. raqami, matni va sodir
              // bo'lgan vaqti bir xil, eski ID esa bu faylda yo'q. Noaniq bo'lsa tegilmaydi.
              const twins = (
                await this.detectedCrimeRepo.find({
                  where: {
                    decision_number: caseNumber,
                    fabula_hash: computeFabulaHash(fabulaRaw) ?? IsNull(),
                    committed_at: committedAt ?? IsNull(),
                    is_deleted: false,
                  },
                })
              ).filter((t) => !!t.external_stat_id && !fileStatIds.has(t.external_stat_id));
              if (twins.length === 1) existingDetected = twins[0];
            }
          } else if (caseNumber) {
            existingDetected = await this.detectedCrimeRepo.findOne({
              where: {
                decision_number: ILike(escapeLikePattern(caseNumber)),
                is_deleted: false,
              },
            });
          }

          if (
            existingDetected &&
            allowedDistrictIds !== null &&
            ![existingDetected.district_id, existingDetected.cyber_district_id].some(
              (id) => !!id && allowedDistrictIds.includes(id),
            )
          ) {
            result.errorCount++;
            if (result.errors.length < 100) {
              result.errors.push({
                rowNumber: r,
                external_stat_id: externalStatId || null,
                message:
                  'Mavjud aniqlangan jinoyat boshqa tumanga tegishli (yangilash taqiqlangan)',
              });
            }
            continue;
          }

          const fields = buildDetectedCrimeFields(existingDetected, {
            row: getStr,
            externalStatId,
            jiNumber: caseNumber,
            fabula: fabulaRaw,
            articleLabel: normalizeCrimeArticleLabel(crimeArticleRaw || '') || crimeArticleRaw,
            crimeId: crime?.id ?? null,
            crimeMethodId: autoCrimeMethodId,
            district,
            neighborhood,
            cyberDistrictId: cyberDistrict?.id ?? null,
            organId: organ?.id ?? null,
            investigatorId: investigator?.id ?? null,
            committedAt,
            initiatedAt,
            registeredAt,
            damageAmount: insights.damageAmount,
            platform: insights.platform,
            isSolved,
          });

          if (existingDetected) {
            applyDistrictAndNeighborhood(
              existingDetected,
              district?.id ?? null,
              neighborhood?.id ?? null,
            );
            await this.detectedCrimeRepo.save(Object.assign(existingDetected, fields));
            result.detectedUpdatedCount = (result.detectedUpdatedCount ?? 0) + 1;
          } else {
            const entity = this.detectedCrimeRepo.create({
              ...fields,
              crime_status_id: detectedStatus?.id ?? null,
              detected_by_id: actorUserId,
              created_by_id: actorUserId,
            });
            // Ichki ish raqami (AJ-...) va saqlash bitta tranzaksiyada: raqam takrorlanmaydi
            const saved = await this.detectedCrimeRepo.manager.transaction(async (manager) => {
              entity.case_number = await generateDetectedCrimeCaseNumber(manager);
              return manager.save(entity);
            });
            result.detectedCreatedCount = (result.detectedCreatedCount ?? 0) + 1;
            result.createdDetectedIds?.push(saved.id);
          }
          continue;
        }

        if (existing) {
          const previousNumbers: PreviousCaseNumberEntry[] = Array.isArray(
            existing.previous_case_numbers,
          )
            ? [...existing.previous_case_numbers]
            : [];

          let caseNumberChanged = false;
          const oldCaseNumber = existing.case_number?.trim() || null;
          const nextCaseNumber = caseNumber || oldCaseNumber;

          if (
            oldCaseNumber &&
            nextCaseNumber &&
            oldCaseNumber.toLowerCase() !== nextCaseNumber.toLowerCase()
          ) {
            caseNumberChanged = true;
            const alreadyRecorded = previousNumbers.some(
              (entry) => entry.number.toLowerCase() === oldCaseNumber.toLowerCase(),
            );
            if (!alreadyRecorded) {
              previousNumbers.push({
                number: oldCaseNumber,
                replaced_by: nextCaseNumber,
                replaced_at: nowIso,
              });
            }
          }

          // Qayta import qo'lda to'g'rilangan qiymatlarni o'chirmasin: Excel qiymati bo'sh yoki
          // master bazadan topilmagan bo'lsa, mavjud qiymat saqlanadi (kalit payload'ga kirmaydi).
          const keepIfEmpty: Array<keyof CriminalCase> = [
            'district_id',
            'neighborhood_id',
            'crime_id',
            'investigating_organ_id',
            'investigator_id',
            'fabula',
            'crime_part',
            'crime_band',
          ];
          const updatePayload: Partial<CriminalCase> = { ...payload };
          for (const key of keepIfEmpty) {
            if (updatePayload[key] === null || updatePayload[key] === undefined) {
              delete updatePayload[key];
            }
          }

          // e-cyber yangi stat ID bergan bo'lsa, eski ID tarixga yoziladi
          const oldStatId = existing.external_stat_id?.trim() || null;
          const previousStatIds: string[] = Array.isArray(existing.previous_external_stat_ids)
            ? [...existing.previous_external_stat_ids]
            : [];
          if (
            oldStatId &&
            payload.external_stat_id &&
            oldStatId !== payload.external_stat_id &&
            !previousStatIds.includes(oldStatId)
          ) {
            previousStatIds.push(oldStatId);
          }

          Object.assign(existing, updatePayload);
          existing.previous_external_stat_ids = previousStatIds;
          existing.case_number = nextCaseNumber;
          existing.previous_case_numbers = previousNumbers;
          existing.fabula_search_latin = buildCriminalCaseSearchLatin({
            external_stat_id: existing.external_stat_id,
            case_number: existing.case_number,
            previous_case_numbers: existing.previous_case_numbers,
            fabula: existing.fabula,
            investigator_raw: existing.investigator_raw,
            investigator_name: investigator?.full_name,
            organ_name: organ?.name,
            district_name: district?.name,
            neighborhood_name: neighborhood?.name,
            crime_article: crime?.article || existing.crime_article_raw,
            officer_notes: existing.officer_notes,
          });

          const saved = await this.criminalCaseRepo.save(existing);
          result.updatedCount++;
          if (insights.cards.length > 0 || insights.phoneNumbers.length > 0) {
            pendingEntitySync.push({
              criminalCaseId: saved.id,
              cards: insights.cards,
              phoneNumbers: insights.phoneNumbers,
            });
          }

          if (caseNumberChanged && oldCaseNumber && nextCaseNumber) {
            result.caseNumberChangedCount++;
            // Bog'langan arizalarda eski vaqtinchalik raqam turgan bo'lsa yangisiga sinxronlash
            const syncRes = await captureDirectWrite(
              this.applicationRepo.manager,
              Application,
              { criminal_case_id: saved.id, decision_number: oldCaseNumber },
              () =>
                this.applicationRepo
                  .createQueryBuilder()
                  .update(Application)
                  .set({ decision_number: nextCaseNumber })
                  .where('criminal_case_id = :ccId', { ccId: saved.id })
                  .andWhere('decision_number = :oldNum', { oldNum: oldCaseNumber })
                  .execute(),
            );

            result.changedCases.push({
              id: saved.id,
              external_stat_id: saved.external_stat_id,
              old_case_number: oldCaseNumber,
              new_case_number: nextCaseNumber,
              synced_applications_count: syncRes.affected || 0,
            });
          }
        } else {
          const entity = this.criminalCaseRepo.create({
            ...payload,
            case_number: caseNumber,
            previous_case_numbers: [],
            created_by_id: actorUserId,
            fabula_search_latin: buildCriminalCaseSearchLatin({
              external_stat_id: externalStatId,
              case_number: caseNumber,
              previous_case_numbers: [],
              fabula: fabulaRaw,
              investigator_raw: investigatorRaw,
              investigator_name: investigator?.full_name,
              organ_name: organ?.name,
              district_name: district?.name,
              neighborhood_name: neighborhood?.name,
              crime_article: crime?.article || crimeArticleRaw,
            }),
          });
          const savedEntity = await this.criminalCaseRepo.save(entity);
          result.createdCount++;
          createdCaseIds.push(savedEntity.id);
          if (insights.cards.length > 0 || insights.phoneNumbers.length > 0) {
            pendingEntitySync.push({
              criminalCaseId: savedEntity.id,
              cards: insights.cards,
              phoneNumbers: insights.phoneNumbers,
            });
          }
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Qatorni saqlashda noma’lum xatolik';
        this.logger.warn(`CriminalCase import row ${r} failed: ${message}`);
        result.errorCount++;
        result.errors.push({
          rowNumber: r,
          external_stat_id: externalStatId,
          message,
        });
      } finally {
        // `continue` (o'tkazib yuborilgan / aniqlanganga yo'naltirilgan qator) ham progressda hisoblanadi
        processedCount++;
        if (onProgress && (processedCount % 10 === 0 || processedCount === expectedTotalRows)) {
          onProgress({
            phaseLabel: `Bazaga yozilmoqda: ${processedCount} / ${expectedTotalRows} qator`,
            totalRows: expectedTotalRows,
            processedRows: processedCount,
            createdCount: result.createdCount,
            updatedCount: result.updatedCount,
            skippedCount: result.skippedCount,
            errorCount: result.errorCount,
            caseNumberChangedCount: result.caseNumberChangedCount,
          });
        }
      }
    }

    if (this.enrichmentService && pendingEntitySync.length > 0) {
      onProgress?.({
        phaseLabel: 'Karta va telefonlarni master bazaga bog‘lash...',
        totalRows: expectedTotalRows,
        processedRows: processedCount,
        createdCount: result.createdCount,
        updatedCount: result.updatedCount,
        skippedCount: result.skippedCount,
        errorCount: result.errorCount,
        caseNumberChangedCount: result.caseNumberChangedCount,
      });
      await this.enrichmentService.syncCardsAndPhonesForCases(pendingEntitySync);
      await this.enrichmentService.refreshDataQualityWarnings();
    }

    void this.notificationsService?.onRecordsImported('CRIMINAL_CASE', createdCaseIds);
    void this.notificationsService?.onRecordsImported(
      'DETECTED_CRIME',
      result.createdDetectedIds ?? [],
    );

    return result;
  }

  /**
   * Xuddi shu ish YANGI external_stat_id bilan qayta berilganda mavjud faol qatorni topadi.
   * Barmoq izi: case_number + committed_at + victim_full_name + crime_article_raw + damage_amount +
   * fabula (null-safe tenglik). Faqat BITTA mos nomzod topilsa qaytariladi (noaniqlikda — null).
   */
  private async findFingerprintTwin(fp: {
    externalStatId: string;
    caseNumber: string;
    committedAt: Date | null;
    victimFullName: string | null;
    crimeArticleRaw: string | null;
    damageAmount: number | null;
    fabula: string | null;
    fileStatIds?: ReadonlySet<string>;
  }): Promise<CriminalCase | null> {
    const candidates = await this.criminalCaseRepo.find({
      where: {
        case_number: ILike(escapeLikePattern(fp.caseNumber)),
        external_stat_id: Not(fp.externalStatId),
        committed_at: fp.committedAt ? fp.committedAt : IsNull(),
        is_deleted: false,
      },
    });
    const norm = (v: string | null | undefined): string => (v ?? '').replace(/\s+/g, ' ').trim();
    const matches = candidates.filter((c) => {
      if (!c.external_stat_id) return false;
      // Nomzodning joriy stat ID si shu faylda ham bor — u hali amalda, ikkilamchi nusxa emas
      if (fp.fileStatIds?.has(c.external_stat_id)) return false;
      if (norm(c.victim_full_name) !== norm(fp.victimFullName)) return false;
      if (norm(c.crime_article_raw) !== norm(fp.crimeArticleRaw)) return false;
      if (norm(c.fabula) !== norm(fp.fabula)) return false;
      // Zarar parser versiyasiga qarab o'zgarishi mumkin (fabula tengligi uni allaqachon kafolatlaydi),
      // shuning uchun faqat ikkala fabula ham bo'sh bo'lganda solishtiriladi.
      if (!norm(c.fabula) && !norm(fp.fabula)) {
        const a = c.damage_amount == null ? null : Number(c.damage_amount);
        const b = fp.damageAmount == null ? null : Number(fp.damageAmount.toFixed(2));
        return a === b;
      }
      return true;
    });
    return matches.length === 1 ? matches[0] : null;
  }

  private pushCrossTableConflict(
    result: CriminalCaseImportResult,
    rowNumber: number,
    externalStatId: string | null,
    message: string,
  ): void {
    result.skippedCount++;
    result.crossTableConflictCount = (result.crossTableConflictCount ?? 0) + 1;
    if (result.errors.length < 100) {
      result.errors.push({ rowNumber, external_stat_id: externalStatId || null, message });
    }
  }

  private detectHeaderRow(sheet: LightSheet): {
    headerRowNumber: number | null;
    colMap: Partial<Record<ColumnKey, number>>;
  } {
    const maxScan = Math.min(sheet.rowCount, 15);
    let bestRow: number | null = null;
    let bestMap: Partial<Record<ColumnKey, number>> = {};
    let bestScore = 0;

    for (let r = 1; r <= maxScan; r++) {
      const row = sheet.getRow(r);
      const currentMap: Partial<Record<ColumnKey, number>> = {};
      let score = 0;

      row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
        const raw = cellToString(cell.value);
        if (!raw) return;
        const norm = normalizeHeaderKey(raw);
        if (!norm) return;

        for (const [key, aliases] of Object.entries(HEADER_ALIASES) as Array<
          [ColumnKey, string[]]
        >) {
          if (currentMap[key]) continue;
          if (aliases.some((alias) => norm === alias)) {
            currentMap[key] = colNumber;
            score++;
            break;
          }
        }
      });

      if (score > bestScore && (currentMap.external_stat_id || currentMap.case_number)) {
        bestScore = score;
        bestRow = r;
        bestMap = currentMap;
      }
    }

    return { headerRowNumber: bestRow, colMap: bestMap };
  }

  /**
   * AGENTS.md §1.A.1: Tumanlar qat'iy master jadval — Excel matnidan dublikat/yangi tuman avto-yaratilmaydi.
   */
  private lookupExistingDistrict(rawName: string, cache: District[]): District | null {
    const cleanLatin = normalizeApostrophes(cyrillicToLatinNormalized(rawName))
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleanLatin) return null;

    const target = normalizeDistrictKey(cleanLatin);

    // 1. Aniq moslik
    let found = cache.find((d) => {
      if (!d.name) return false;
      const cand = normalizeDistrictKey(d.name);
      return cand.full === target.full;
    });
    if (found) return found;

    // 2. Stem + shahar/tuman turi bo'yicha moslik (masalan "Qarshi tumani" != "Qarshi shahri")
    found = cache.find((d) => {
      if (!d.name) return false;
      const cand = normalizeDistrictKey(d.name);
      return cand.stem && cand.stem === target.stem && cand.isCity === target.isCity;
    });
    return found ?? null;
  }

  private async findOrCreateNeighborhood(
    rawName: string,
    districtId: string,
    cache: Map<string, Neighborhood>,
  ): Promise<Neighborhood | null> {
    const cleanLatin = normalizeApostrophes(cyrillicToLatinNormalized(rawName))
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleanLatin) return null;

    const cacheKey = `${districtId}::${cleanLatin.toLowerCase()}`;
    const cached = cache.get(cacheKey);
    if (cached) return cached;

    const variants = getApostropheVariants(cleanLatin);
    const existing = await this.neighborhoodRepo.findOne({
      where: variants.map((v) => ({
        district_id: districtId,
        name: ILike(escapeLikePattern(v)),
      })),
    });
    if (existing) {
      cache.set(cacheKey, existing);
      return existing;
    }

    const entity = this.neighborhoodRepo.create({
      district_id: districtId,
      name: cleanLatin,
    });
    try {
      const saved = await this.neighborhoodRepo.save(entity);
      cache.set(cacheKey, saved);
      return saved;
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        const race = await this.neighborhoodRepo.findOne({
          where: variants.map((v) => ({
            district_id: districtId,
            name: ILike(escapeLikePattern(v)),
          })),
        });
        if (race) {
          cache.set(cacheKey, race);
          return race;
        }
      }
      throw err;
    }
  }

  private async findOrCreateCrime(rawArticle: string, cache: Crime[]): Promise<Crime | null> {
    const clean = normalizeCrimeArticleLabel(rawArticle);
    if (!clean) return null;

    const cleanLower = clean.toLowerCase();
    const digitsMatch = /^(\d{1,3})/.exec(cleanLower);
    const articleNum = digitsMatch ? digitsMatch[1] : null;

    let found = cache.find((c) => {
      if (!c.article) return false;
      const cand = normalizeCrimeArticleLabel(c.article).toLowerCase();
      return cand === cleanLower;
    });
    if (found) return found;

    if (articleNum) {
      found = cache.find((c) => {
        if (!c.article) return false;
        const cand = normalizeCrimeArticleLabel(c.article).toLowerCase();
        return cand === `${articleNum}-modda` || cand === articleNum;
      });
      if (found) return found;
    }

    const entity = this.crimeRepo.create({
      article: clean,
      title: clean,
      scope: 'CRIMINAL_CODE',
    });
    try {
      const saved = await this.crimeRepo.save(entity);
      cache.push(saved);
      return saved;
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        const existing = await this.crimeRepo.findOne({
          where: { article: ILike(escapeLikePattern(clean)), scope: 'CRIMINAL_CODE' },
        });
        if (existing) {
          cache.push(existing);
          return existing;
        }
      }
      throw err;
    }
  }
}

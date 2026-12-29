import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Response } from 'express';
import { type EntityManager, In, IsNull, Repository, type SelectQueryBuilder } from 'typeorm';

import { Role } from '../../common/enums/role.enum';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import {
  assertDistrictAccess,
  getAllowedDistrictIds,
  maskCardNumberForAlert,
} from '../../common/utils/district-scope.util';
import {
  buildDualScriptLikeParam,
  normalizeForDualScriptSearch,
  sqlDualScriptLike,
} from '../../common/utils/dual-script-search.util';
import { escapeLikePattern, normalizeApostrophes } from '../../common/utils/normalization.util';
import {
  parseOptionalReportNumber,
  parseUuidFilterList,
} from '../../common/utils/report-filter.util';
import {
  resolveTashkentRange,
  tashkentDayEnd,
  tashkentDayStart,
  toTashkentYmd,
} from '../../common/utils/tashkent-date.util';
import { cyrillicToLatinNormalized } from '../../common/utils/uzbek-latin.util';
import { Application, type SuspectTreeNode } from '../applications/application.entity';
import { ApplicationStatusHistory } from '../applications/application-status-history.entity';
import { ApplicationsResolverService } from '../applications/applications-resolver.service';
import { Citizen } from '../applications/citizens/citizen.entity';
import { Crime } from '../applications/crimes/crime.entity';
import { District } from '../applications/districts/district.entity';
import { Neighborhood } from '../applications/neighborhoods/neighborhood.entity';
import {
  ApplicationStatus,
  ApplicationStatusCategory,
} from '../applications/statuses/application-status.entity';
import { captureDirectWrite } from '../audit/audit-change.capture';
import { recordSoftDeleteBatch } from '../audit/audit-change.helper';
import { syncDetectedLinks } from '../detected-crimes/detected-link.util';
import { DetectedCrime } from '../detected-crimes/entities/detected-crime.entity';
import { InvestigatingOrgan } from '../detected-crimes/entities/investigating-organ.entity';
import { Investigator } from '../detected-crimes/entities/investigator.entity';
import { NotificationsService } from '../notifications/notifications.service';
import { ResponsibilityMatchService } from '../responsibilities/responsibility-match.service';
import { isMineFlag } from '../responsibilities/responsibility-match.util';
import { User } from '../users/user.entity';
import {
  buildCriminalCaseSearchLatin,
  effectiveProceduralStage,
  extractCardMentionsWithRole,
  extractCardNumbersFromText,
  extractDamageFromText,
  extractPhoneNumbersFromText,
  reconcileProceduralStageWithSolved,
} from './criminal-cases.utils';
import { CriminalCasesEnrichmentService } from './criminal-cases-enrichment.service';
import {
  buildCriminalCasesWorkbook,
  CRIMINAL_CASES_EXPORT_MAX_ROWS,
} from './criminal-cases-excel.util';
import type {
  BulkCriminalCaseIdsDto,
  CreateCriminalCaseDto,
  CriminalCaseBulkFilters,
  UpdateCriminalCaseDto,
} from './dto/criminal-case.dto';
import { CriminalCase } from './entities/criminal-case.entity';

export interface CriminalCaseListQuery {
  page?: number;
  limit?: number;
  search?: string;
  district_id?: string;
  crime_id?: string;
  crime_method_id?: string;
  procedural_stage?: string;
  platform?: string;
  has_data_quality_warning?: string;
  mine?: string;
  link_state?: 'all' | 'linked' | 'unlinked';
  is_solved?: string;
  date_from?: string;
  date_to?: string;
  committed_from?: string;
  committed_to?: string;
  crime_part?: string;
  crime_band?: string;
  min_amount?: string | number;
  max_amount?: string | number;
  sort_by?: string;
  sort_order?: string;
}

export interface CriminalCaseStatsQuery {
  period?: string;
  startDate?: string;
  endDate?: string;
  district_id?: string;
}

export interface SuggestedApplicationItem {
  application: Application;
  score: number;
  match_reasons: string[];
}

export interface CriminalCaseStatsResponse {
  totalCases: number;
  linkedCases: number;
  unlinkedCases: number;
  solvedCases: number;
  totalDamageUzs: number;
  casesWithDamageCount: number;
  dataQualityWarningsCount: number;
  totalApplicationsInPeriod: number;
  applicationsLinkedToCriminalCase: number;
  applicationsLinkedPercent: number;
  byArticle: Array<{
    crime_id: string | null;
    article: string;
    count: number;
    solved: number;
    linked: number;
    total_damage: number;
    parts: Array<{ part: string; count: number }>;
  }>;
  byProceduralStage: Array<{
    stage: string;
    count: number;
  }>;
  byCrimeMethod: Array<{
    crime_method_id: string | null;
    name: string;
    count: number;
    total_damage: number;
  }>;
  byPlatform: Array<{
    platform: string;
    count: number;
  }>;
  byDistrict: Array<{
    district_id: string | null;
    district_name: string;
    total: number;
    linked: number;
    unlinked: number;
    solved: number;
    total_damage: number;
  }>;
}

function resolveDateWindow(query?: { period?: string; startDate?: string; endDate?: string }): {
  from: Date | null;
  to: Date | null;
} {
  const period = (query?.period || 'all').toLowerCase();

  if (period === 'custom') {
    const ymdRe = /^\d{4}-\d{2}-\d{2}/;
    const from =
      query?.startDate && ymdRe.test(query.startDate)
        ? tashkentDayStart(query.startDate.slice(0, 10))
        : null;
    const to =
      query?.endDate && ymdRe.test(query.endDate)
        ? tashkentDayEnd(query.endDate.slice(0, 10))
        : null;
    return {
      from: from && !Number.isNaN(from.getTime()) ? from : null,
      to: to && !Number.isNaN(to.getTime()) ? to : null,
    };
  }

  const range = resolveTashkentRange(period);
  if (!range) return { from: null, to: null };
  // Oy/yil/hafta/bugun: oxiri bugun kuni (Toshkent) tugaydi.
  return { from: range.start, to: tashkentDayEnd(toTashkentYmd(new Date())) };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BULK_FILTER_DELETE = 2000;
const FABULA_PREVIEW_LENGTH = 200;
/** Statistikadagi effectiveProceduralStage bilan bir xil: NULL bosqich is_solved ga qarab */
const EFFECTIVE_STAGE_SQL = `COALESCE(cc.procedural_stage, CASE WHEN cc.is_solved THEN 'SENT_TO_COURT' ELSE 'SUSPENDED_UNKNOWN' END)`;

function assertOptionalUuid(value: string | undefined, fieldName: string): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (!UUID_RE.test(trimmed)) {
    throw new BadRequestException(`Noto'g'ri UUID formati: ${fieldName}`);
  }
  return trimmed;
}

const LATIN_BAND_TO_CYRILLIC: Record<string, string> = {
  a: 'а',
  b: 'б',
  v: 'в',
  g: 'г',
  d: 'д',
  e: 'е',
};

/** "3" / "3-қисм" / "2,3" -> ["2","3"] (faqat raqamlar, takrorsiz). */
export function parseCrimePartFilter(raw?: string): string[] {
  const parts = (raw || '')
    .split(',')
    .map((v) => /\d{1,2}/.exec(v)?.[0])
    .filter((v): v is string => Boolean(v))
    .map((v) => String(Number(v)));
  return Array.from(new Set(parts)).slice(0, 20);
}

/** "б,в" / "b" -> ["б","в"] (bitta kirill harf, lotin harflari kirillga o'giriladi). */
export function parseCrimeBandFilter(raw?: string): string[] {
  const bands = (raw || '')
    .split(',')
    .map((v) =>
      v
        .trim()
        .toLowerCase()
        .replace(/["'«»“”.\s-]/g, ''),
    )
    .map((v) => LATIN_BAND_TO_CYRILLIC[v] ?? v)
    .filter((v) => /^[а-яё]$/.test(v));
  return Array.from(new Set(bands)).slice(0, 20);
}

@Injectable()
export class CriminalCasesService {
  constructor(
    @InjectRepository(CriminalCase)
    private readonly criminalCaseRepo: Repository<CriminalCase>,
    @InjectRepository(Application)
    private readonly applicationRepo: Repository<Application>,
    @InjectRepository(ApplicationStatus)
    private readonly statusRepo: Repository<ApplicationStatus>,
    @InjectRepository(ApplicationStatusHistory)
    private readonly statusHistoryRepo: Repository<ApplicationStatusHistory>,
    @InjectRepository(District)
    private readonly districtRepo: Repository<District>,
    @InjectRepository(Neighborhood)
    private readonly neighborhoodRepo: Repository<Neighborhood>,
    @InjectRepository(Crime)
    private readonly crimeRepo: Repository<Crime>,
    @InjectRepository(InvestigatingOrgan)
    private readonly organRepo: Repository<InvestigatingOrgan>,
    @InjectRepository(Investigator)
    private readonly investigatorRepo: Repository<Investigator>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    @Optional()
    private readonly resolverService?: ApplicationsResolverService,
    @Optional()
    private readonly enrichmentService?: CriminalCasesEnrichmentService,
    @Optional()
    private readonly responsibilityMatch?: ResponsibilityMatchService,
    @Optional()
    private readonly notificationsService?: NotificationsService,
  ) {}

  private readonly logger = new Logger(CriminalCasesService.name);

  /**
   * Qo'lda kiritilgan/tahrirlangan ish zarari: bog'langan zarar (application_damages) va
   * o'tkazmalar (transfers) yig'indisi (UZS); bo'lmasa fabuladan ajratib olinadi; bo'lmasa
   * mavjud qiymat saqlanadi.
   */
  private async recomputeDamageInTransaction(
    manager: EntityManager,
    criminalCaseId: string,
    fabula: string | null,
  ): Promise<void> {
    const rows = (await manager.query<unknown>(
      `SELECT
         COALESCE((SELECT SUM(amount) FROM application_damages
                    WHERE criminal_case_id = $1 AND COALESCE(currency, 'UZS') = 'UZS'), 0)
         + COALESCE((SELECT SUM(amount) FROM transfers
                    WHERE criminal_case_id = $1 AND COALESCE(is_transit, false) = false
                      AND COALESCE(currency, 'UZS') = 'UZS'), 0) AS total`,
      [criminalCaseId],
    )) as Array<{ total: string | number | null }>;
    const linkedTotal = Number(rows?.[0]?.total ?? 0);

    let amount: number | null = null;
    let currency = 'UZS';
    if (Number.isFinite(linkedTotal) && linkedTotal > 0) {
      amount = linkedTotal;
    } else {
      const extracted = extractDamageFromText(fabula);
      if (extracted.damageAmount !== null) {
        amount = extracted.damageAmount;
        currency = extracted.damageCurrency;
      }
    }
    if (amount === null) return;
    const total = amount.toFixed(2);
    await captureDirectWrite(manager, CriminalCase, { id: criminalCaseId }, () =>
      manager.getRepository(CriminalCase).update(criminalCaseId, {
        damage_amount: total,
        damage_currency: currency,
      }),
    );
  }

  /** Fabuladagi karta/telefonlarni master jadvalga bog'laydi (xatolik saqlashni to'xtatmaydi). */
  private async syncFabulaEntities(criminalCaseId: string, fabula: string | null): Promise<void> {
    if (!this.enrichmentService) return;
    try {
      await this.enrichmentService.syncCardsAndPhonesForCases([
        {
          criminalCaseId,
          cards: extractCardMentionsWithRole(fabula),
          phoneNumbers: extractPhoneNumbersFromText(fabula),
        },
      ]);
    } catch (err) {
      this.logger.warn(
        `Karta/telefon sinxronlash xatosi (${criminalCaseId}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async runInTransaction<T>(
    work: (
      ccRepo: Repository<CriminalCase>,
      appRepo: Repository<Application>,
      historyRepo: Repository<ApplicationStatusHistory>,
    ) => Promise<T>,
  ): Promise<T> {
    if (this.criminalCaseRepo.manager?.transaction) {
      return this.criminalCaseRepo.manager.transaction(async (manager) =>
        work(
          manager.getRepository(CriminalCase),
          manager.getRepository(Application),
          manager.getRepository(ApplicationStatusHistory),
        ),
      );
    }
    return work(this.criminalCaseRepo, this.applicationRepo, this.statusHistoryRepo);
  }

  /**
   * Jinoyat ishi o'chirilganda yoki ariza ishdan uzilganda: FK ni uzadi va linkApplications
   * o'rnatgan holatni qaytaradi:
   * - status faqat hali «Jinoyat ishi qo'zg'atildi» bo'lsa tiklanadi (oldingi status tarixdan,
   *   topilmasa default status);
   * - decision_number/decision_date faqat decision_number shu ishning raqamiga teng bo'lsa tozalanadi;
   * - har bir tiklash uchun status-history yozuvi qoldiriladi.
   */
  private async releaseApplicationsFromCases(
    appRepo: Repository<Application>,
    historyRepo: Repository<ApplicationStatusHistory>,
    cases: Array<{ id: string; case_number: string | null }>,
    actorId: string | null,
    onlyApplicationId?: string,
  ): Promise<void> {
    if (cases.length === 0) return;
    const caseById = new Map(cases.map((c) => [c.id, c]));
    const apps = await appRepo.find({
      where: {
        criminal_case_id: In(cases.map((c) => c.id)),
        ...(onlyApplicationId ? { id: onlyApplicationId } : {}),
      },
    });
    if (apps.length === 0) return;

    const statuses = await this.statusRepo.find();
    const initiated = await this.findInitiatedApplicationStatus(statuses);
    const defaultStatus =
      statuses.find((st) => st.is_default) ||
      statuses.find((st) => (st.code || '').trim().toUpperCase() === 'YANGI') ||
      null;

    for (const app of apps) {
      const cc = app.criminal_case_id ? caseById.get(app.criminal_case_id) : undefined;
      const patch: Partial<Application> = { criminal_case_id: null };

      if (cc?.case_number && app.decision_number === cc.case_number) {
        patch.decision_number = null;
        patch.decision_date = null;
      }

      if (initiated && app.status_id === initiated.id) {
        const linkRow = await historyRepo.findOne({
          where: { application_id: app.id, to_status_id: initiated.id },
          order: { created_at: 'DESC' },
        });
        const previous = linkRow?.from_status_id
          ? statuses.find((st) => st.id === linkRow.from_status_id)
          : undefined;
        const target = previous && previous.id !== initiated.id ? previous : defaultStatus;
        if (target && target.id !== initiated.id) {
          patch.status_id = target.id;
          patch.status = target.code || target.name;
          await historyRepo.save(
            historyRepo.create({
              application_id: app.id,
              action: 'STATUS_CHANGED',
              from_status_id: initiated.id,
              from_status_name: initiated.name,
              to_status_id: target.id,
              to_status_name: target.name,
              decision_number: null,
              decision_date: null,
              note: `Jinoyat ishi bog'lanishi bekor qilindi (ЖИ № ${cc?.case_number || app.criminal_case_id})`,
              changed_by_id: actorId,
            }),
          );
        }
      }

      await captureDirectWrite(appRepo.manager, Application, { id: app.id }, () =>
        appRepo.update(app.id, patch as never),
      );
    }
  }

  private assertCanWrite(currentUser?: JwtAccessPayload): void {
    if (currentUser?.role === Role.BOSS) {
      throw new ForbiddenException(
        "Rahbar (Boss) hisobi faqat ma'lumotlarni ko'rish (read-only) rejimida ishlaydi",
      );
    }
  }

  private assertCaseDistrictAccess(
    allowedDistrictIds: string[] | null,
    cc: Pick<CriminalCase, 'district_id' | 'cyber_district_id'>,
  ): void {
    if (allowedDistrictIds === null) return;
    const matchesPrimary = !!cc.district_id && allowedDistrictIds.includes(cc.district_id);
    const matchesCyber =
      !!cc.cyber_district_id && allowedDistrictIds.includes(cc.cyber_district_id);
    if (!matchesPrimary && !matchesCyber) {
      throw new ForbiddenException(
        "Siz faqat o'zingizga biriktirilgan tuman(lar) jinoyat ishlarini ko'rishingiz va boshqarishingiz mumkin",
      );
    }
  }

  private applyListFilters(
    qb: SelectQueryBuilder<CriminalCase>,
    query: CriminalCaseBulkFilters,
    allowedDistrictIds: string[] | null,
  ): void {
    if (allowedDistrictIds !== null) {
      qb.andWhere(
        '(cc.district_id IN (:...allowedIds) OR cc.cyber_district_id IN (:...allowedIds))',
        { allowedIds: allowedDistrictIds },
      );
    }

    const districtIds = parseUuidFilterList(query.district_id, {
      strict: true,
      fieldName: 'district_id',
    });
    if (districtIds.length === 1) {
      qb.andWhere('(cc.district_id = :districtId OR cc.cyber_district_id = :districtId)', {
        districtId: districtIds[0],
      });
    } else if (districtIds.length > 1) {
      qb.andWhere(
        '(cc.district_id IN (:...districtIds) OR cc.cyber_district_id IN (:...districtIds))',
        { districtIds },
      );
    }

    const crimeIds = parseUuidFilterList(query.crime_id, {
      strict: true,
      fieldName: 'crime_id',
    });
    if (crimeIds.length === 1) {
      qb.andWhere('cc.crime_id = :crimeId', { crimeId: crimeIds[0] });
    } else if (crimeIds.length > 1) {
      qb.andWhere('cc.crime_id IN (:...crimeIds)', { crimeIds });
    }

    // JK moddasi qismi ("3-қисми" -> 3) va bandi ("а, б" -> {а,б}) bo'yicha filtr
    const crimeParts = parseCrimePartFilter(query.crime_part);
    if (crimeParts.length > 0) {
      qb.andWhere("substring(cc.crime_part from '[0-9]+') IN (:...crimeParts)", { crimeParts });
    }
    const crimeBands = parseCrimeBandFilter(query.crime_band);
    if (crimeBands.length > 0) {
      qb.andWhere(
        // Ikki tomon ham bitta alifboga (lotin, uz_search_norm) keltiriladi: bazada band lotin ("v")
        // yoki kirill ("в") yozilgan bo'lishidan qat'i nazar mos keladi.
        "string_to_array(regexp_replace(uz_search_norm(COALESCE(cc.crime_band, '')), '[^a-z,]', '', 'g'), ',') && CAST(:crimeBands AS text[])",
        { crimeBands: crimeBands.map((b) => normalizeForDualScriptSearch(b)) },
      );
    }

    const crimeMethodIds = parseUuidFilterList(query.crime_method_id, {
      strict: true,
      fieldName: 'crime_method_id',
    });
    if (crimeMethodIds.length === 1) {
      qb.andWhere('cc.crime_method_id = :crimeMethodId', {
        crimeMethodId: crimeMethodIds[0],
      });
    } else if (crimeMethodIds.length > 1) {
      qb.andWhere('cc.crime_method_id IN (:...crimeMethodIds)', {
        crimeMethodIds,
      });
    }

    if (query.procedural_stage) {
      const stages = query.procedural_stage
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (stages.length === 1) {
        qb.andWhere(`${EFFECTIVE_STAGE_SQL} = :proceduralStage`, {
          proceduralStage: stages[0],
        });
      } else if (stages.length > 1) {
        qb.andWhere(`${EFFECTIVE_STAGE_SQL} IN (:...proceduralStages)`, {
          proceduralStages: stages,
        });
      }
    }

    if (query.platform) {
      const platforms = query.platform
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (platforms.length === 1) {
        qb.andWhere('cc.platform = :platform', { platform: platforms[0] });
      } else if (platforms.length > 1) {
        qb.andWhere('cc.platform IN (:...platforms)', { platforms });
      }
    }

    if (query.has_data_quality_warning === 'true') {
      qb.andWhere('cc.has_data_quality_warning = true');
    } else if (query.has_data_quality_warning === 'false') {
      qb.andWhere('cc.has_data_quality_warning = false');
    }

    if (query.is_solved === 'true') {
      qb.andWhere('cc.is_solved = true');
    } else if (query.is_solved === 'false') {
      qb.andWhere('cc.is_solved = false');
    }

    if (query.link_state === 'linked') {
      qb.andWhere(
        `EXISTS (SELECT 1 FROM "applications" a WHERE a."criminal_case_id" = cc."id" AND a."is_deleted" = false)`,
      );
    } else if (query.link_state === 'unlinked') {
      qb.andWhere(
        `NOT EXISTS (SELECT 1 FROM "applications" a WHERE a."criminal_case_id" = cc."id" AND a."is_deleted" = false)`,
      );
    }

    if (query.date_from) {
      const from = new Date(`${query.date_from}T00:00:00+05:00`);
      if (!Number.isNaN(from.getTime())) {
        qb.andWhere('COALESCE(cc.initiated_at, cc.registered_at, cc.created_at) >= :dateFrom', {
          dateFrom: from,
        });
      }
    }
    if (query.date_to) {
      const to = new Date(`${query.date_to}T23:59:59.999+05:00`);
      if (!Number.isNaN(to.getTime())) {
        qb.andWhere('COALESCE(cc.initiated_at, cc.registered_at, cc.created_at) <= :dateTo', {
          dateTo: to,
        });
      }
    }

    // Sodir bo'lgan sana (committed_at) bo'yicha filtr
    if (query.committed_from) {
      const from = new Date(`${query.committed_from}T00:00:00+05:00`);
      if (!Number.isNaN(from.getTime())) {
        qb.andWhere('cc.committed_at >= :committedFrom', { committedFrom: from });
      }
    }
    if (query.committed_to) {
      const to = new Date(`${query.committed_to}T23:59:59.999+05:00`);
      if (!Number.isNaN(to.getTime())) {
        qb.andWhere('cc.committed_at <= :committedTo', { committedTo: to });
      }
    }

    const uzsLossExpr = `(CASE WHEN cc.damage_currency IS NULL OR UPPER(cc.damage_currency) = 'UZS' THEN COALESCE(cc.damage_amount, 0) ELSE 0 END)`;
    const minAmount = parseOptionalReportNumber(query.min_amount);
    if (minAmount !== undefined) {
      qb.andWhere(`${uzsLossExpr} >= :minAmount`, { minAmount });
    }
    const maxAmount = parseOptionalReportNumber(query.max_amount);
    if (maxAmount !== undefined) {
      qb.andWhere(`${uzsLossExpr} <= :maxAmount`, { maxAmount });
    }

    if (query.search?.trim()) {
      const rawSearch = query.search.trim();
      const latinSearch = normalizeApostrophes(cyrillicToLatinNormalized(rawSearch)).trim();
      const digitsOnly = rawSearch.replace(/\D/g, '');
      const rawLike = `%${escapeLikePattern(rawSearch)}%`;
      const latinLike = `%${escapeLikePattern(latinSearch)}%`;
      const normLike = buildDualScriptLikeParam(rawSearch);

      const clauses = [
        'cc.case_number ILIKE :rawLike',
        sqlDualScriptLike('cc.case_number', 'normLike'),
        'cc.external_stat_id ILIKE :rawLike',
        'cc.fabula ILIKE :rawLike',
        sqlDualScriptLike('cc.fabula', 'normLike'),
        'cc.fabula_search_latin ILIKE :latinLike',
        sqlDualScriptLike('cc.victim_full_name', 'normLike'),
        'cc.appeal_number_raw ILIKE :rawLike',
        'CAST(cc.previous_case_numbers AS text) ILIKE :rawLike',
        sqlDualScriptLike('investigator.full_name', 'normLike'),
        sqlDualScriptLike('organ.name', 'normLike'),
      ];
      const params: Record<string, string> = { rawLike, latinLike, normLike };
      if (digitsOnly.length >= 4) {
        clauses.push('CAST(cc.extracted_card_numbers AS text) ILIKE :digitsLike');
        clauses.push('CAST(cc.extracted_phone_numbers AS text) ILIKE :digitsLike');
        params.digitsLike = `%${escapeLikePattern(digitsOnly)}%`;
      }
      qb.andWhere(`(${clauses.join(' OR ')})`, params);
    }
  }

  /** "Menga tegishli" — ro'yxat va "hammasini tanlash" amallarida bir xil ishlaydi */
  private async applyMineFilter(
    qb: SelectQueryBuilder<CriminalCase>,
    mine: string | undefined,
    currentUser?: JwtAccessPayload,
  ): Promise<void> {
    if (!isMineFlag(mine)) return;
    await this.responsibilityMatch!.applyMineFilter(qb, 'CRIMINAL_CASE', 'cc', currentUser?.sub);
  }

  private async resolveBulkTargetIds(
    input: string[] | BulkCriminalCaseIdsDto,
    allowedDistrictIds: string[] | null,
    currentUser?: JwtAccessPayload,
  ): Promise<string[]> {
    const payload: BulkCriminalCaseIdsDto = Array.isArray(input)
      ? { mode: 'ids', ids: input }
      : input;
    const mode = payload.mode || 'ids';

    if (allowedDistrictIds !== null && allowedDistrictIds.length === 0) {
      return [];
    }

    if (mode === 'filter') {
      const qb = this.criminalCaseRepo
        .createQueryBuilder('cc')
        .leftJoin('cc.investigating_organ', 'organ')
        .leftJoin('cc.investigator', 'investigator')
        .select('cc.id', 'id')
        .where('cc.is_deleted = false');

      this.applyListFilters(qb, payload.filters || {}, allowedDistrictIds);
      await this.applyMineFilter(qb, payload.filters?.mine, currentUser);

      const excluded = Array.from(new Set((payload.excluded_ids || []).filter(Boolean)));
      if (excluded.length > 0) {
        qb.andWhere('cc.id NOT IN (:...excludedIds)', { excludedIds: excluded });
      }

      const rows = await qb.getRawMany<{ id: string }>();
      return rows.map((r) => r.id);
    }

    const uniqueIds = Array.from(new Set((payload.ids || []).filter(Boolean)));
    if (uniqueIds.length === 0) {
      throw new BadRequestException('Kamida 1 ta jinoyat ishi tanlanishi shart');
    }

    const cases = await this.criminalCaseRepo.find({
      where: { id: In(uniqueIds), is_deleted: false },
    });
    for (const cc of cases) {
      this.assertCaseDistrictAccess(allowedDistrictIds, cc);
    }
    return cases.map((c) => c.id);
  }

  /** Ro'yxat va Excel uchun bitta so'rov: filtr, "Menga tegishli" va tartib bir xil bo'ladi */
  private async buildListQuery(
    query: CriminalCaseListQuery,
    allowedDistrictIds: string[] | null,
    currentUser?: JwtAccessPayload,
  ): Promise<SelectQueryBuilder<CriminalCase>> {
    const qb = this.criminalCaseRepo
      .createQueryBuilder('cc')
      .leftJoinAndSelect('cc.crime', 'crime')
      .leftJoinAndSelect('cc.crime_method', 'crime_method')
      .leftJoinAndSelect('cc.district', 'district')
      .leftJoinAndSelect('cc.neighborhood', 'neighborhood')
      .leftJoinAndSelect('cc.cyber_district', 'cyber_district')
      .leftJoinAndSelect('cc.investigating_organ', 'organ')
      .leftJoinAndSelect('cc.investigator', 'investigator')
      .leftJoinAndSelect('cc.created_by', 'created_by')
      .where('cc.is_deleted = false');

    this.applyListFilters(qb, query, allowedDistrictIds);
    await this.applyMineFilter(qb, query.mine, currentUser);

    const sortOrder: 'ASC' | 'DESC' =
      query.sort_order?.trim().toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
    const sortBy = query.sort_by?.trim().toLowerCase() || '';

    if (sortBy === 'damage') {
      qb.orderBy('cc.damage_amount', sortOrder, 'NULLS LAST')
        .addOrderBy('cc.initiated_at', 'DESC', 'NULLS LAST')
        .addOrderBy('cc.created_at', 'DESC');
    } else if (sortBy === 'initiated_at') {
      qb.orderBy('cc.initiated_at', sortOrder, 'NULLS LAST').addOrderBy('cc.created_at', 'DESC');
    } else {
      qb.orderBy('cc.initiated_at', 'DESC', 'NULLS LAST').addOrderBy('cc.created_at', 'DESC');
    }
    return qb;
  }

  async findAll(
    query: CriminalCaseListQuery,
    currentUser?: JwtAccessPayload,
  ): Promise<{
    items: CriminalCase[];
    meta: {
      total: number;
      page: number;
      limit: number;
      totalPages: number;
      hasNextPage: boolean;
      hasPreviousPage: boolean;
    };
  }> {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(query.limit) || 25));

    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    if (allowedDistrictIds !== null && allowedDistrictIds.length === 0) {
      return {
        items: [],
        meta: {
          total: 0,
          page,
          limit,
          totalPages: 0,
          hasNextPage: false,
          hasPreviousPage: false,
        },
      };
    }

    const qb = await this.buildListQuery(query, allowedDistrictIds, currentUser);
    qb.skip((page - 1) * limit).take(limit);

    const [items, total] = await qb.getManyAndCount();

    if (items.length > 0) {
      const ids = items.map((i) => i.id);
      const countRows = await this.applicationRepo
        .createQueryBuilder('app')
        .select('app.criminal_case_id', 'cc_id')
        .addSelect('COUNT(app.id)', 'cnt')
        .where('app.is_deleted = false')
        .andWhere('app.criminal_case_id IN (:...ids)', { ids })
        .groupBy('app.criminal_case_id')
        .getRawMany<{ cc_id: string; cnt: string }>();

      const countMap = new Map<string, number>();
      for (const row of countRows) {
        countMap.set(row.cc_id, Number(row.cnt) || 0);
      }
      for (const item of items) {
        item.linked_applications_count = countMap.get(item.id) || 0;
        // Ro'yxat javobini yengillashtirish (AGENTS §2.E.1): og'ir/ichki maydonlar faqat detailda
        item.fabula_preview = item.fabula ? item.fabula.slice(0, FABULA_PREVIEW_LENGTH) : null;
        const lean = item as Partial<CriminalCase>;
        delete lean.fabula_search_latin;
        delete lean.fabula;
        delete lean.suspect_tree;
        delete lean.officer_notes;
        delete lean.stat_flags;
        if (item.created_by) {
          item.created_by = {
            id: item.created_by.id,
            first_name: item.created_by.first_name,
            last_name: item.created_by.last_name,
          } as User;
        }
      }
    }

    const totalPages = Math.ceil(total / limit);

    return {
      items,
      meta: {
        total,
        page,
        limit,
        totalPages,
        hasNextPage: page < totalPages,
        hasPreviousPage: page > 1,
      },
    };
  }

  /** Filtrga mos ishlar (hamma sahifalar) Excel faylida */
  async exportExcel(
    query: CriminalCaseListQuery,
    res: Response,
    currentUser?: JwtAccessPayload,
  ): Promise<void> {
    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    let items: CriminalCase[] = [];
    let total = 0;
    const applicationNumbers = new Map<string, string[]>();

    if (allowedDistrictIds === null || allowedDistrictIds.length > 0) {
      const qb = await this.buildListQuery(query, allowedDistrictIds, currentUser);
      [items, total] = await qb.take(CRIMINAL_CASES_EXPORT_MAX_ROWS).getManyAndCount();
    }
    if (items.length > 0) {
      const rows = await this.applicationRepo
        .createQueryBuilder('app')
        .select('app.criminal_case_id', 'cc_id')
        .addSelect('app.application_number', 'number')
        .where('app.is_deleted = false')
        .andWhere('app.criminal_case_id IN (:...ids)', { ids: items.map((i) => i.id) })
        .orderBy('app.date', 'ASC')
        .getRawMany<{ cc_id: string; number: string | null }>();
      for (const row of rows) {
        const numbers = applicationNumbers.get(row.cc_id) ?? [];
        numbers.push(row.number ?? '');
        applicationNumbers.set(row.cc_id, numbers);
      }
    }

    const workbook = buildCriminalCasesWorkbook(items, applicationNumbers, total);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="Qozgatilgan_Jinoyatlar_${toTashkentYmd(new Date())}.xlsx"`,
    );
    await workbook.xlsx.write(res);
    res.end();
  }

  async findOne(id: string, currentUser?: JwtAccessPayload): Promise<CriminalCase> {
    const cc = await this.criminalCaseRepo.findOne({
      where: { id, is_deleted: false },
      relations: {
        crime: true,
        crime_method: true,
        district: true,
        neighborhood: true,
        cyber_district: true,
        investigating_organ: true,
        investigator: true,
        victim_citizen: true,
        created_by: true,
        updated_by: true,
        case_cards: { card: { bank: true } },
        case_phones: { phone: true },
        transfers: {
          sender_card: {
            bank: true,
            citizen: { district: true, neighborhood: true },
            card_phones: { phone: { citizen: { district: true, neighborhood: true } } },
          },
          receiver_card: {
            bank: true,
            citizen: { district: true, neighborhood: true },
            card_phones: { phone: { citizen: { district: true, neighborhood: true } } },
          },
          payment_provider: true,
          receiver_identifier: true,
        },
        damages: {
          bank: true,
          payment_provider: true,
        },
      },
    });
    if (!cc) {
      throw new NotFoundException("Qo'zg'atilgan jinoyat ishi topilmadi");
    }

    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    this.assertCaseDistrictAccess(allowedDistrictIds, cc);

    const applications = await this.applicationRepo.find({
      where: { criminal_case_id: cc.id, is_deleted: false },
      relations: {
        citizen: true,
        district: true,
        crime: true,
        application_status: true,
        card: true,
        transfer: {
          sender_card: true,
          receiver_card: true,
        },
      },
      order: { date: 'DESC', created_at: 'DESC' },
    });

    // Detalda faqat id va F.I.SH. qaytariladi (to'liq fuqaro profili alohida endpointda)
    if (cc.victim_citizen) {
      cc.victim_citizen = {
        id: cc.victim_citizen.id,
        full_name: cc.victim_citizen.full_name,
      } as Citizen;
    }

    cc.detected_crime = await this.criminalCaseRepo.manager.getRepository(DetectedCrime).findOne({
      where: { criminal_case_id: cc.id, is_deleted: false },
      select: { id: true, case_number: true, detected_at: true, link_source: true },
    });
    cc.applications = applications;
    cc.linked_applications_count = applications.length;
    return cc;
  }

  /**
   * Fuqaro jabrlanuvchi sifatida bog'langan jinoyat ishlari (yengil ro'yxat; fabula/JSON yo'q).
   */
  async findByVictimCitizenId(
    citizenId: string,
    currentUser?: JwtAccessPayload,
  ): Promise<
    Array<{
      id: string;
      case_number: string | null;
      crime_article_raw: string | null;
      initiated_at: Date | null;
      district_name: string | null;
      is_solved: boolean;
      damage_amount: string | null;
      damage_currency: string | null;
    }>
  > {
    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    if (allowedDistrictIds !== null && allowedDistrictIds.length === 0) return [];

    const qb = this.criminalCaseRepo
      .createQueryBuilder('cc')
      .leftJoin('cc.district', 'district')
      .select([
        'cc.id',
        'cc.case_number',
        'cc.crime_article_raw',
        'cc.initiated_at',
        'cc.is_solved',
        'cc.damage_amount',
        'cc.damage_currency',
        'district.name',
      ])
      .where('cc.victim_citizen_id = :citizenId', { citizenId })
      .andWhere('cc.is_deleted = false');
    if (allowedDistrictIds !== null) {
      qb.andWhere(
        '(cc.district_id IN (:...allowedDistrictIds) OR cc.cyber_district_id IN (:...allowedDistrictIds))',
        {
          allowedDistrictIds,
        },
      );
    }
    const rows = await qb.orderBy('cc.initiated_at', 'DESC', 'NULLS LAST').take(100).getMany();
    return rows.map((r) => ({
      id: r.id,
      case_number: r.case_number,
      crime_article_raw: r.crime_article_raw,
      initiated_at: r.initiated_at,
      district_name: r.district?.name ?? null,
      is_solved: r.is_solved,
      damage_amount: r.damage_amount,
      damage_currency: r.damage_currency,
    }));
  }

  async create(dto: CreateCriminalCaseDto, currentUser?: JwtAccessPayload): Promise<CriminalCase> {
    this.assertCanWrite(currentUser);
    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    this.assertCaseDistrictAccess(allowedDistrictIds, {
      district_id: dto.district_id || null,
      cyber_district_id: dto.cyber_district_id || null,
    });

    const actor = currentUser
      ? await this.userRepo.findOne({ where: { auth_id: currentUser.sub } })
      : null;

    const cleanExternalId = dto.external_stat_id?.trim() || null;
    if (cleanExternalId) {
      const dup = await this.criminalCaseRepo.findOne({
        where: { external_stat_id: cleanExternalId, is_deleted: false },
      });
      if (dup) {
        throw new ConflictException(
          `Hisob ID (${cleanExternalId}) bilan jinoyat ishi allaqachon mavjud (ЖИ № ${dup.case_number || '-'})`,
        );
      }
    }

    const caseNumber = dto.case_number?.trim() || null;
    const fabula = dto.fabula?.trim() || null;
    const extractedCards = extractCardNumbersFromText(fabula);

    const [district, neighborhood, crime, organ, investigator] = await Promise.all([
      dto.district_id ? this.districtRepo.findOne({ where: { id: dto.district_id } }) : null,
      dto.neighborhood_id
        ? this.neighborhoodRepo.findOne({ where: { id: dto.neighborhood_id } })
        : null,
      dto.crime_id ? this.crimeRepo.findOne({ where: { id: dto.crime_id } }) : null,
      dto.investigating_organ_id
        ? this.organRepo.findOne({ where: { id: dto.investigating_organ_id } })
        : null,
      dto.investigator_id
        ? this.investigatorRepo.findOne({ where: { id: dto.investigator_id } })
        : null,
    ]);

    const entity = this.criminalCaseRepo.create({
      external_stat_id: cleanExternalId,
      account_type: dto.account_type?.trim() || 'Асосий',
      case_number: caseNumber,
      previous_case_numbers: [],
      is_attempt_jk25: dto.is_attempt_jk25?.trim() || null,
      crime_id: dto.crime_id || null,
      crime_article_raw: dto.crime_article_raw?.trim() || crime?.article || null,
      crime_part: dto.crime_part?.trim() || null,
      crime_band: dto.crime_band?.trim() || null,
      committed_at: dto.committed_at ? new Date(dto.committed_at) : null,
      committed_time_note: dto.committed_time_note?.trim() || null,
      decision_label: dto.decision_label?.trim() || 'Жиноят иши қўзғатилган',
      initiated_at: dto.initiated_at ? new Date(dto.initiated_at) : null,
      registered_at: dto.registered_at ? new Date(dto.registered_at) : null,
      region_name: dto.region_name?.trim() || null,
      district_id: dto.district_id || null,
      neighborhood_id: dto.neighborhood_id || null,
      cyber_district_id: dto.cyber_district_id || null,
      sector: dto.sector?.trim() || null,
      card_approval_status: dto.card_approval_status?.trim() || null,
      investigation_result: dto.investigation_result?.trim() || null,
      crime_gravity: dto.crime_gravity?.trim() || null,
      classification: dto.classification?.trim() || null,
      investigating_organ_id: dto.investigating_organ_id || null,
      investigator_id: dto.investigator_id || null,
      investigator_raw: dto.investigator_raw?.trim() || investigator?.full_name || null,
      fabula,
      extracted_card_numbers: extractedCards,
      extracted_phone_numbers: extractPhoneNumbersFromText(fabula),
      stat_flags: dto.stat_flags || {},
      refusal_organ: dto.refusal_organ?.trim() || null,
      is_solved: Boolean(dto.is_solved),
      solved_raw: dto.solved_raw?.trim() || (dto.is_solved ? 'Ҳа' : 'Йўқ'),
      officer_notes: dto.officer_notes?.trim() || null,
      suspect_tree: Array.isArray(dto.suspect_tree) ? dto.suspect_tree : [],
      created_by_id: actor?.id || null,
      updated_by_id: actor?.id || null,
      fabula_search_latin: buildCriminalCaseSearchLatin({
        external_stat_id: cleanExternalId,
        case_number: caseNumber,
        previous_case_numbers: [],
        fabula,
        investigator_raw: dto.investigator_raw,
        investigator_name: investigator?.full_name,
        organ_name: organ?.name,
        district_name: district?.name,
        neighborhood_name: neighborhood?.name,
        crime_article: crime?.article || dto.crime_article_raw,
        officer_notes: dto.officer_notes,
      }),
    });

    // Jinoyat ishi va uning o'tkazma/zararlari bitta tranzaksiyada: sinxronlash xato bersa,
    // ish ham saqlanmaydi (yarim saqlangan holat qolmaydi).
    const saved = await this.criminalCaseRepo.manager.transaction(async (manager) => {
      const savedCase = await manager.getRepository(CriminalCase).save(entity);
      await this.syncEvidenceInTransaction(manager, savedCase.id, dto);
      await this.recomputeDamageInTransaction(manager, savedCase.id, fabula);
      if (savedCase.is_solved) {
        await syncDetectedLinks(manager, [savedCase.id], 'STAFF', actor?.id);
      }
      return savedCase;
    });
    await this.syncFabulaEntities(saved.id, fabula);
    void this.notificationsService?.onRecordCreated('CRIMINAL_CASE', saved.id, currentUser?.sub);
    return this.findOne(saved.id, currentUser);
  }

  async update(
    id: string,
    dto: UpdateCriminalCaseDto,
    currentUser?: JwtAccessPayload,
  ): Promise<CriminalCase> {
    this.assertCanWrite(currentUser);

    const existing = await this.findOne(id, currentUser);
    const actor = currentUser
      ? await this.userRepo.findOne({ where: { auth_id: currentUser.sub } })
      : null;

    if (dto.external_stat_id !== undefined) {
      const nextExt = dto.external_stat_id?.trim() || null;
      if (nextExt && nextExt !== existing.external_stat_id) {
        const dup = await this.criminalCaseRepo.findOne({
          where: { external_stat_id: nextExt, is_deleted: false },
        });
        if (dup && dup.id !== id) {
          throw new ConflictException(`Hisob ID (${nextExt}) boshqa jinoyat ishida band`);
        }
      }
      existing.external_stat_id = nextExt;
    }

    // ЖИ рақами qo'lda o'zgartirilsa ham tarixini saqlab qolamiz va bog'langan arizalarni sinxronlaymiz
    let oldCaseNumber: string | null = null;
    let newCaseNumber: string | null = null;
    if (dto.case_number !== undefined) {
      const nextNum = dto.case_number?.trim() || null;
      const prevNum = existing.case_number?.trim() || null;
      if (prevNum && nextNum && prevNum.toLowerCase() !== nextNum.toLowerCase()) {
        oldCaseNumber = prevNum;
        newCaseNumber = nextNum;
        const history = Array.isArray(existing.previous_case_numbers)
          ? [...existing.previous_case_numbers]
          : [];
        if (!history.some((h) => h.number.toLowerCase() === prevNum.toLowerCase())) {
          history.push({
            number: prevNum,
            replaced_by: nextNum,
            replaced_at: new Date().toISOString(),
          });
        }
        existing.previous_case_numbers = history;
      }
      existing.case_number = nextNum;
    }

    if (dto.account_type !== undefined) existing.account_type = dto.account_type?.trim() || null;
    if (dto.is_attempt_jk25 !== undefined)
      existing.is_attempt_jk25 = dto.is_attempt_jk25?.trim() || null;
    if (dto.crime_id !== undefined) existing.crime_id = dto.crime_id || null;
    if (dto.crime_article_raw !== undefined)
      existing.crime_article_raw = dto.crime_article_raw?.trim() || null;
    if (dto.crime_part !== undefined) existing.crime_part = dto.crime_part?.trim() || null;
    if (dto.crime_band !== undefined) existing.crime_band = dto.crime_band?.trim() || null;
    if (dto.committed_at !== undefined)
      existing.committed_at = dto.committed_at ? new Date(dto.committed_at) : null;
    if (dto.committed_time_note !== undefined)
      existing.committed_time_note = dto.committed_time_note?.trim() || null;
    if (dto.decision_label !== undefined)
      existing.decision_label = dto.decision_label?.trim() || null;
    if (dto.initiated_at !== undefined)
      existing.initiated_at = dto.initiated_at ? new Date(dto.initiated_at) : null;
    if (dto.registered_at !== undefined)
      existing.registered_at = dto.registered_at ? new Date(dto.registered_at) : null;
    if (dto.region_name !== undefined) existing.region_name = dto.region_name?.trim() || null;
    if (dto.district_id !== undefined) existing.district_id = dto.district_id || null;
    if (dto.neighborhood_id !== undefined) existing.neighborhood_id = dto.neighborhood_id || null;
    if (dto.cyber_district_id !== undefined)
      existing.cyber_district_id = dto.cyber_district_id || null;

    if (dto.district_id !== undefined || dto.cyber_district_id !== undefined) {
      const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
      this.assertCaseDistrictAccess(allowedDistrictIds, existing);
    }
    if (dto.sector !== undefined) existing.sector = dto.sector?.trim() || null;
    if (dto.card_approval_status !== undefined)
      existing.card_approval_status = dto.card_approval_status?.trim() || null;
    if (dto.investigation_result !== undefined)
      existing.investigation_result = dto.investigation_result?.trim() || null;
    if (dto.crime_gravity !== undefined) existing.crime_gravity = dto.crime_gravity?.trim() || null;
    if (dto.classification !== undefined)
      existing.classification = dto.classification?.trim() || null;
    if (dto.investigating_organ_id !== undefined)
      existing.investigating_organ_id = dto.investigating_organ_id || null;
    if (dto.investigator_id !== undefined) existing.investigator_id = dto.investigator_id || null;
    if (dto.investigator_raw !== undefined)
      existing.investigator_raw = dto.investigator_raw?.trim() || null;
    if (dto.fabula !== undefined) {
      existing.fabula = dto.fabula?.trim() || null;
      existing.extracted_card_numbers = extractCardNumbersFromText(existing.fabula);
      existing.extracted_phone_numbers = extractPhoneNumbersFromText(existing.fabula);
    }
    if (dto.stat_flags !== undefined) existing.stat_flags = dto.stat_flags || {};
    if (dto.refusal_organ !== undefined) existing.refusal_organ = dto.refusal_organ?.trim() || null;
    const solvedChanged =
      dto.is_solved !== undefined && Boolean(dto.is_solved) !== existing.is_solved;
    if (dto.is_solved !== undefined) {
      existing.is_solved = Boolean(dto.is_solved);
      existing.solved_raw = dto.solved_raw?.trim() || (existing.is_solved ? 'Ҳа' : 'Йўқ');
      existing.procedural_stage = reconcileProceduralStageWithSolved(
        existing.procedural_stage,
        existing.is_solved,
      );
    } else if (dto.solved_raw !== undefined) {
      existing.solved_raw = dto.solved_raw?.trim() || null;
    }
    if (dto.officer_notes !== undefined) existing.officer_notes = dto.officer_notes?.trim() || null;
    if (dto.suspect_tree !== undefined) {
      existing.suspect_tree = Array.isArray(dto.suspect_tree)
        ? (dto.suspect_tree as unknown as SuspectTreeNode[])
        : [];
    }

    existing.updated_by_id = actor?.id || existing.updated_by_id;

    const [district, neighborhood, crime, organ, investigator] = await Promise.all([
      existing.district_id
        ? this.districtRepo.findOne({ where: { id: existing.district_id } })
        : null,
      existing.neighborhood_id
        ? this.neighborhoodRepo.findOne({ where: { id: existing.neighborhood_id } })
        : null,
      existing.crime_id ? this.crimeRepo.findOne({ where: { id: existing.crime_id } }) : null,
      existing.investigating_organ_id
        ? this.organRepo.findOne({ where: { id: existing.investigating_organ_id } })
        : null,
      existing.investigator_id
        ? this.investigatorRepo.findOne({ where: { id: existing.investigator_id } })
        : null,
    ]);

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

    // TypeORM relation ob'ektlarini tozalaymiz, aks holda eski FK qayta yozilishi mumkin
    const rawExisting = existing as unknown as Record<string, unknown>;
    delete rawExisting.crime;
    delete rawExisting.district;
    delete rawExisting.neighborhood;
    delete rawExisting.cyber_district;
    delete rawExisting.investigating_organ;
    delete rawExisting.investigator;
    delete rawExisting.created_by;
    delete rawExisting.updated_by;
    delete rawExisting.applications;
    delete rawExisting.transfers;
    delete rawExisting.damages;
    delete rawExisting.detected_crime;

    let detectedIds: string[] = [];
    await this.criminalCaseRepo.manager.transaction(async (manager) => {
      await manager.getRepository(CriminalCase).save(existing);
      if (solvedChanged) {
        detectedIds = (await syncDetectedLinks(manager, [id], 'STAFF', actor?.id)).linkedIds;
      }
      await this.syncEvidenceInTransaction(manager, id, dto);
      if (dto.transfers !== undefined || dto.damages !== undefined || dto.fabula !== undefined) {
        await this.recomputeDamageInTransaction(manager, id, existing.fabula);
      }

      if (oldCaseNumber && newCaseNumber) {
        const linked = { criminal_case_id: id, decision_number: oldCaseNumber };
        await captureDirectWrite(manager, Application, linked, () =>
          manager
            .createQueryBuilder()
            .update(Application)
            .set({ decision_number: newCaseNumber })
            .where('criminal_case_id = :ccId', { ccId: id })
            .andWhere('decision_number = :oldNum', { oldNum: oldCaseNumber })
            .execute(),
        );
      }
    });

    if (dto.fabula !== undefined) {
      await this.syncFabulaEntities(id, existing.fabula);
    }
    this.notifyDetected(detectedIds, currentUser);

    return this.findOne(id, currentUser);
  }

  /** Ish «Aniqlangan»ga o'tdi. Ommaviy amalda bitta umumiy o'zgarish xabari o'zi boradi. */
  private notifyDetected(detectedIds: readonly string[], currentUser?: JwtAccessPayload): void {
    if (detectedIds.length !== 1) return;
    void this.notificationsService?.onRecordCreated(
      'DETECTED_CRIME',
      detectedIds[0],
      currentUser?.sub,
    );
  }

  private async syncEvidenceInTransaction(
    manager: EntityManager,
    criminalCaseId: string,
    dto: Pick<CreateCriminalCaseDto, 'transfers' | 'damages'>,
  ): Promise<void> {
    if (!this.resolverService) return;
    if (dto.transfers === undefined && dto.damages === undefined) return;
    await this.resolverService.syncEntityTransfersAndDamages(
      manager,
      { criminalCaseId },
      {
        transfers: Array.isArray(dto.transfers) ? dto.transfers : undefined,
        damages: Array.isArray(dto.damages) ? dto.damages : undefined,
      },
    );
  }

  async remove(id: string, currentUser?: JwtAccessPayload): Promise<{ success: boolean }> {
    this.assertCanWrite(currentUser);
    const cc = await this.findOne(id, currentUser);
    const actor = currentUser
      ? await this.userRepo.findOne({ where: { auth_id: currentUser.sub } })
      : null;

    // Bog'langan arizalardan FK ni uzish va jinoyat ishini bitta tranzaksiyada soft-delete qilish
    await this.runInTransaction(async (ccRepo, appRepo, historyRepo) => {
      await this.releaseApplicationsFromCases(
        appRepo,
        historyRepo,
        [{ id: cc.id, case_number: cc.case_number }],
        actor?.id || null,
      );

      await ccRepo.update(cc.id, {
        is_deleted: true,
        deleted_at: new Date(),
        deleted_by_id: actor?.id || null,
      });
      await recordSoftDeleteBatch(ccRepo.manager, 'criminal_case', [
        { id: cc.id, summary: cc.case_number },
      ]);
      await syncDetectedLinks(ccRepo.manager, [cc.id], 'STAFF', actor?.id);
    });

    return { success: true };
  }

  async bulkRemove(
    input: string[] | BulkCriminalCaseIdsDto,
    currentUser?: JwtAccessPayload,
  ): Promise<{ success: boolean; affected: number }> {
    this.assertCanWrite(currentUser);
    const isFilterMode = !Array.isArray(input) && input.mode === 'filter';
    if (
      isFilterMode &&
      currentUser &&
      currentUser.role !== Role.SUPER_ADMIN &&
      currentUser.role !== Role.ADMIN
    ) {
      throw new ForbiddenException(
        "Filtr bo'yicha ommaviy o'chirish faqat Super Admin yoki Admin uchun ruxsat etilgan",
      );
    }

    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    const actor = currentUser
      ? await this.userRepo.findOne({ where: { auth_id: currentUser.sub } })
      : null;

    const targetIds = await this.resolveBulkTargetIds(input, allowedDistrictIds, currentUser);
    if (targetIds.length === 0) {
      return { success: true, affected: 0 };
    }
    if (isFilterMode && targetIds.length > MAX_BULK_FILTER_DELETE) {
      throw new BadRequestException(
        `Bir vaqtda ko'pi bilan ${MAX_BULK_FILTER_DELETE} ta yozuvni filtr bo'yicha o'chirish mumkin (topildi: ${targetIds.length}). Iltimos, filtrni aniqlashtiring.`,
      );
    }

    const now = new Date();
    const CHUNK = 1000;
    await this.runInTransaction(async (ccRepo, appRepo, historyRepo) => {
      for (let i = 0; i < targetIds.length; i += CHUNK) {
        const chunk = targetIds.slice(i, i + CHUNK);
        const chunkCases = await ccRepo.find({
          where: { id: In(chunk) },
          select: { id: true, case_number: true },
        });
        await this.releaseApplicationsFromCases(
          appRepo,
          historyRepo,
          chunkCases.map((c) => ({ id: c.id, case_number: c.case_number })),
          actor?.id || null,
        );

        await ccRepo
          .createQueryBuilder()
          .update(CriminalCase)
          .set({
            is_deleted: true,
            deleted_at: now,
            deleted_by_id: actor?.id || null,
          })
          .where('id IN (:...chunk)', { chunk })
          .execute();
        await recordSoftDeleteBatch(
          ccRepo.manager,
          'criminal_case',
          chunkCases.map((c) => ({ id: c.id, summary: c.case_number })),
        );
        await syncDetectedLinks(ccRepo.manager, chunk, 'STAFF', actor?.id);
      }
    });

    return { success: true, affected: targetIds.length };
  }

  async bulkUpdateSolved(
    input: string[] | BulkCriminalCaseIdsDto,
    isSolved: boolean,
    currentUser?: JwtAccessPayload,
  ): Promise<{ success: boolean; affected: number }> {
    this.assertCanWrite(currentUser);
    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    const actor = currentUser
      ? await this.userRepo.findOne({ where: { auth_id: currentUser.sub } })
      : null;

    const targetIds = await this.resolveBulkTargetIds(input, allowedDistrictIds, currentUser);
    if (targetIds.length === 0) {
      return { success: true, affected: 0 };
    }

    const CHUNK = 1000;
    const detectedIds: string[] = [];
    for (let i = 0; i < targetIds.length; i += CHUNK) {
      const chunk = targetIds.slice(i, i + CHUNK);
      await this.criminalCaseRepo.manager.transaction(async (manager) => {
        const update = manager
          .createQueryBuilder()
          .update(CriminalCase)
          .set({
            is_solved: Boolean(isSolved),
            solved_raw: isSolved ? 'Ҳа' : 'Йўқ',
            procedural_stage: () =>
              isSolved
                ? 'procedural_stage'
                : `CASE WHEN procedural_stage IN ('SENT_TO_COURT', 'TERMINATED', 'WANTED') THEN 'IN_INVESTIGATION' ELSE procedural_stage END`,
            updated_by_id: actor?.id || null,
          })
          .where('id IN (:...chunk)', { chunk });
        await captureDirectWrite(manager, CriminalCase, { id: In(chunk) }, () => update.execute());
        const { linkedIds } = await syncDetectedLinks(manager, chunk, 'STAFF', actor?.id);
        detectedIds.push(...linkedIds);
      });
    }
    this.notifyDetected(detectedIds, currentUser);

    return { success: true, affected: targetIds.length };
  }

  /**
   * 1 ta qo'zg'atilgan jinoyat ishiga 1 yoki bir nechta arizalarni bog'lash (1 -> N).
   * - Qat'iy 1:N: boshqa jinoyat ishiga allaqachon bog'langan arizani ruxsatsiz tortib olmaydi (409 Conflict).
   * - Yopilmagan arizalarning statusini avtomatik «Jinoyat ishi qo'zg'atildi» ga o'tkazadi,
   *   decision_number = case_number va decision_date = initiated_at yozadi.
   */
  async linkApplications(
    id: string,
    applicationIds: string[],
    currentUser?: JwtAccessPayload,
  ): Promise<CriminalCase> {
    this.assertCanWrite(currentUser);

    const uniqueIds = Array.from(new Set(applicationIds.filter(Boolean)));
    if (uniqueIds.length === 0) {
      throw new BadRequestException('Kamida 1 ta ariza tanlanishi shart');
    }

    const cc = await this.findOne(id, currentUser);
    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    const actor = currentUser
      ? await this.userRepo.findOne({ where: { auth_id: currentUser.sub } })
      : null;

    const apps = await this.applicationRepo.find({
      where: { id: In(uniqueIds), is_deleted: false },
      relations: { application_status: true, criminal_case: true },
    });

    if (apps.length !== uniqueIds.length) {
      throw new NotFoundException('Tanlangan arizalardan biri topilmadi yoki o‘chirilgan');
    }

    for (const app of apps) {
      assertDistrictAccess(
        allowedDistrictIds,
        app.district_id,
        `Ariza № ${app.application_number || app.id} sizga biriktirilgan tumanga tegishli emas`,
      );

      if (app.criminal_case_id && app.criminal_case_id !== cc.id) {
        const otherNum = app.criminal_case?.case_number || app.criminal_case_id;
        throw new ConflictException(
          `Ariza № ${app.application_number || app.id} allaqachon boshqa jinoyat ishiga (ЖИ № ${otherNum}) bog'langan. Avval uni o'sha jinoyatdan uzing.`,
        );
      }
    }

    const initiatedStatus = await this.findInitiatedApplicationStatus();

    for (const app of apps) {
      const wasLinked = app.criminal_case_id === cc.id;
      app.criminal_case_id = cc.id;

      const isAlreadyClosed = app.application_status?.category === ApplicationStatusCategory.CLOSED;

      let statusChanged = false;
      const prevStatusId = app.status_id;
      const prevStatusName = app.application_status?.name || app.status || null;

      if (!isAlreadyClosed && initiatedStatus) {
        if (app.status_id !== initiatedStatus.id) {
          app.status_id = initiatedStatus.id;
          app.status = initiatedStatus.code || initiatedStatus.name;
          statusChanged = true;
        }
        if (cc.case_number) {
          app.decision_number = cc.case_number;
        }
        if (!app.decision_date) {
          app.decision_date = cc.initiated_at || new Date();
        }
      } else if (cc.case_number && !app.decision_number) {
        app.decision_number = cc.case_number;
      }

      // Relation ob'ektini olib tashlaymiz, FK toza saqlansin
      const rawApp = app as unknown as Record<string, unknown>;
      delete rawApp.application_status;
      delete rawApp.criminal_case;

      await this.applicationRepo.save(app);

      if (statusChanged && initiatedStatus && !wasLinked) {
        await this.statusHistoryRepo.save(
          this.statusHistoryRepo.create({
            application_id: app.id,
            action: 'STATUS_CHANGED',
            from_status_id: prevStatusId,
            from_status_name: prevStatusName,
            to_status_id: initiatedStatus.id,
            to_status_name: initiatedStatus.name,
            decision_number: app.decision_number || cc.case_number || null,
            decision_date: app.decision_date || cc.initiated_at || null,
            note: `Qo'zg'atilgan jinoyat ishiga (ЖИ № ${cc.case_number || cc.external_stat_id || cc.id}) biriktirildi`,
            changed_by_id: actor?.id || null,
          }),
        );
      }
    }

    return this.findOne(id, currentUser);
  }

  async unlinkApplication(
    id: string,
    applicationId: string,
    currentUser?: JwtAccessPayload,
  ): Promise<CriminalCase> {
    this.assertCanWrite(currentUser);
    const cc = await this.findOne(id, currentUser);
    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);

    const app = await this.applicationRepo.findOne({
      where: { id: applicationId, is_deleted: false },
    });
    if (!app) {
      throw new NotFoundException('Ariza topilmadi');
    }
    assertDistrictAccess(allowedDistrictIds, app.district_id);

    if (app.criminal_case_id === cc.id) {
      const actor = currentUser
        ? await this.userRepo.findOne({ where: { auth_id: currentUser.sub } })
        : null;
      await this.runInTransaction(async (_ccRepo, appRepo, historyRepo) => {
        await this.releaseApplicationsFromCases(
          appRepo,
          historyRepo,
          [{ id: cc.id, case_number: cc.case_number }],
          actor?.id || null,
          app.id,
        );
      });
    }

    return this.findOne(id, currentUser);
  }

  /**
   * Aqlli ariza tavsiyalari:
   * - Karta raqami mosligi (+100)
   * - Jabrlanuvchi F.I.O (Kirill <-> Lotin) mosligi (+60 / +35)
   * - Bir xil tuman (+20)
   * - Sana yaqinligi (+10)
   */
  async getSuggestedApplications(
    id: string,
    currentUser?: JwtAccessPayload,
  ): Promise<SuggestedApplicationItem[]> {
    const cc = await this.findOne(id, currentUser);
    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    if (allowedDistrictIds !== null && allowedDistrictIds.length === 0) {
      return [];
    }

    const extractedCards = Array.isArray(cc.extracted_card_numbers)
      ? cc.extracted_card_numbers.map((c) => c.replace(/\D/g, '')).filter((c) => c.length === 16)
      : [];
    const targetDistrictIds = Array.from(
      new Set([cc.district_id, cc.cyber_district_id].filter((d): d is string => Boolean(d))),
    );

    // 1. Nomzod arizalarni yig'ish: bir xil tuman + karta mos keladiganlar + oxirgi bog'lanmaganlar
    const qb = this.applicationRepo
      .createQueryBuilder('app')
      .leftJoinAndSelect('app.citizen', 'citizen')
      .leftJoinAndSelect('app.district', 'district')
      .leftJoinAndSelect('app.crime', 'crime')
      .leftJoinAndSelect('app.application_status', 'application_status')
      .leftJoinAndSelect('app.card', 'card')
      .leftJoinAndSelect('app.transfer', 'transfer')
      .leftJoinAndSelect('transfer.sender_card', 'sender_card')
      .leftJoinAndSelect('transfer.receiver_card', 'receiver_card')
      .where('app.is_deleted = false')
      .andWhere('app.criminal_case_id IS NULL');

    if (allowedDistrictIds !== null) {
      qb.andWhere('app.district_id IN (:...allowedIds)', { allowedIds: allowedDistrictIds });
    }

    if (extractedCards.length > 0 && targetDistrictIds.length > 0) {
      qb.andWhere(
        `(
          card.card_number IN (:...cards)
          OR sender_card.card_number IN (:...cards)
          OR receiver_card.card_number IN (:...cards)
          OR app.district_id IN (:...targetDistricts)
        )`,
        { cards: extractedCards, targetDistricts: targetDistrictIds },
      );
    } else if (extractedCards.length > 0) {
      qb.andWhere(
        '(card.card_number IN (:...cards) OR sender_card.card_number IN (:...cards) OR receiver_card.card_number IN (:...cards) OR app.date >= :recentCutoff)',
        {
          cards: extractedCards,
          recentCutoff: new Date(Date.now() - 180 * 24 * 60 * 60 * 1000),
        },
      );
    } else if (targetDistrictIds.length > 0) {
      qb.andWhere('app.district_id IN (:...targetDistricts)', {
        targetDistricts: targetDistrictIds,
      });
    }

    qb.orderBy('app.date', 'DESC', 'NULLS LAST').take(300);
    const candidates = await qb.getMany();

    const fabulaSearchNorm = normalizeForDualScriptSearch(cc.fabula || cc.fabula_search_latin);
    const refDate = cc.committed_at || cc.initiated_at || cc.registered_at;

    const scored: SuggestedApplicationItem[] = [];

    for (const app of candidates) {
      let score = 0;
      const reasons: string[] = [];

      // 1. Karta raqami mosligi
      if (extractedCards.length > 0) {
        const appCards = new Set<string>();
        const pushCard = (val?: string | null) => {
          const digits = (val || '').replace(/\D/g, '');
          if (digits.length === 16) appCards.add(digits);
        };
        pushCard(app.card?.card_number);
        pushCard(app.transfer?.sender_card?.card_number);
        pushCard(app.transfer?.receiver_card?.card_number);
        for (const descCard of extractCardNumbersFromText(app.description)) {
          appCards.add(descCard);
        }

        for (const c of extractedCards) {
          if (appCards.has(c)) {
            score += 100;
            reasons.push(`Karta mos: ${maskCardNumberForAlert(c)}`);
          }
        }
      }

      // 2. Jabrlanuvchi F.I.O (Kirill <-> Lotin + X<->H) mosligi
      if (app.citizen?.full_name && fabulaSearchNorm) {
        const fullNorm = normalizeForDualScriptSearch(app.citizen.full_name);
        const tokens = fullNorm.split(/\s+/).filter((t) => t.length >= 3);
        const surname = tokens[0] || '';
        const givenName = tokens[1] || '';

        const hasSurname = surname.length >= 4 && fabulaSearchNorm.includes(surname);
        const hasGiven = givenName.length >= 3 && fabulaSearchNorm.includes(givenName);

        if (hasSurname && hasGiven) {
          score += 65;
          reasons.push(`F.I.O mos: ${app.citizen.full_name}`);
        } else if (hasSurname) {
          score += 35;
          reasons.push(`Familiya mos: ${app.citizen.full_name}`);
        }
      }

      // 3. Bir xil tuman
      if (app.district_id && targetDistrictIds.includes(app.district_id)) {
        score += 20;
        reasons.push('Bir xil tuman');
      }

      // 4. Sana yaqinligi (±45 kun)
      if (refDate && app.date) {
        const diffDays = Math.abs(app.date.getTime() - refDate.getTime()) / (24 * 60 * 60 * 1000);
        if (diffDays <= 45) {
          score += 10;
          reasons.push('Sana yaqin');
        }
      }

      if (score > 0) {
        scored.push({ application: app, score, match_reasons: reasons });
      }
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const at = a.application.date ? a.application.date.getTime() : 0;
      const bt = b.application.date ? b.application.date.getTime() : 0;
      return bt - at;
    });

    return scored.slice(0, 15);
  }

  /**
   * Qo'lda ariza qidirish (raqam, fuqaro F.I.O kirill/lotin, telefon, karta raqami bo'yicha).
   */
  async searchLinkableApplications(
    id: string,
    search: string | undefined,
    currentUser?: JwtAccessPayload,
  ): Promise<Application[]> {
    await this.findOne(id, currentUser);
    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    if (allowedDistrictIds !== null && allowedDistrictIds.length === 0) {
      return [];
    }

    const qb = this.applicationRepo
      .createQueryBuilder('app')
      .leftJoinAndSelect('app.citizen', 'citizen')
      .leftJoinAndSelect('app.district', 'district')
      .leftJoinAndSelect('app.crime', 'crime')
      .leftJoinAndSelect('app.application_status', 'application_status')
      .leftJoinAndSelect('app.criminal_case', 'criminal_case')
      .leftJoinAndSelect('app.card', 'card')
      .leftJoinAndSelect('app.transfer', 'transfer')
      .leftJoinAndSelect('transfer.sender_card', 'sender_card')
      .leftJoinAndSelect('transfer.receiver_card', 'receiver_card')
      .where('app.is_deleted = false');

    if (allowedDistrictIds !== null) {
      qb.andWhere('app.district_id IN (:...allowedIds)', { allowedIds: allowedDistrictIds });
    }

    const trimmed = search?.trim();
    if (trimmed) {
      const latin = normalizeApostrophes(cyrillicToLatinNormalized(trimmed)).trim();
      const digits = trimmed.replace(/\D/g, '');
      const rawLike = `%${escapeLikePattern(trimmed)}%`;
      const latinLike = `%${escapeLikePattern(latin)}%`;
      const normLike = buildDualScriptLikeParam(trimmed);

      const clauses = [
        'app.application_number ILIKE :rawLike',
        sqlDualScriptLike('app.application_number', 'normLike'),
        'app.description ILIKE :rawLike',
        sqlDualScriptLike('app.description', 'normLike'),
        'citizen.full_name ILIKE :rawLike',
        sqlDualScriptLike('citizen.full_name', 'normLike'),
        'citizen.phone_number ILIKE :rawLike',
      ];
      const params: Record<string, string> = { rawLike, latinLike, normLike };
      if (digits.length >= 4) {
        clauses.push(
          'card.card_number ILIKE :digitsLike',
          'sender_card.card_number ILIKE :digitsLike',
          'receiver_card.card_number ILIKE :digitsLike',
        );
        params.digitsLike = `%${escapeLikePattern(digits)}%`;
      }
      qb.andWhere(`(${clauses.join(' OR ')})`, params);
    } else {
      qb.andWhere('app.criminal_case_id IS NULL');
    }

    qb.orderBy('app.date', 'DESC', 'NULLS LAST').addOrderBy('app.created_at', 'DESC').take(25);

    return qb.getMany();
  }

  /**
   * KPI va Boshqaruv Markazi (Dashboard) uchun yig'ma statistika.
   */
  async getStats(
    query: CriminalCaseStatsQuery,
    currentUser?: JwtAccessPayload,
  ): Promise<CriminalCaseStatsResponse> {
    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    if (allowedDistrictIds !== null && allowedDistrictIds.length === 0) {
      return {
        totalCases: 0,
        linkedCases: 0,
        unlinkedCases: 0,
        solvedCases: 0,
        totalDamageUzs: 0,
        casesWithDamageCount: 0,
        dataQualityWarningsCount: 0,
        totalApplicationsInPeriod: 0,
        applicationsLinkedToCriminalCase: 0,
        applicationsLinkedPercent: 0,
        byArticle: [],
        byProceduralStage: [],
        byCrimeMethod: [],
        byPlatform: [],
        byDistrict: [],
      };
    }

    const validatedDistrictId = assertOptionalUuid(query.district_id, 'district_id');
    const { from, to } = resolveDateWindow(query);

    // 1. Qo'zg'atilgan jinoyatlar statistikasi
    const ccQb = this.criminalCaseRepo
      .createQueryBuilder('cc')
      .leftJoin('cc.district', 'district')
      .leftJoin('cc.cyber_district', 'cyber_district')
      .leftJoin('cc.crime', 'crime')
      .leftJoin('cc.crime_method', 'crime_method')
      .select('cc.id', 'id')
      .addSelect('cc.crime_id', 'crime_id')
      .addSelect("COALESCE(crime.article, cc.crime_article_raw, 'Ko‘rsatilmagan')", 'crime_article')
      .addSelect('cc.crime_part', 'crime_part')
      .addSelect('cc.crime_band', 'crime_band')
      .addSelect('cc.is_solved', 'is_solved')
      .addSelect('cc.procedural_stage', 'procedural_stage')
      .addSelect('cc.damage_amount', 'damage_amount')
      .addSelect('cc.damage_currency', 'damage_currency')
      .addSelect('cc.crime_method_id', 'crime_method_id')
      .addSelect("COALESCE(crime_method.name, 'Aniqlanmagan')", 'crime_method_name')
      .addSelect('cc.platform', 'platform')
      .addSelect('cc.has_data_quality_warning', 'has_dq_warning')
      .addSelect('cc.district_id', 'district_id')
      .addSelect('cc.cyber_district_id', 'cyber_district_id')
      .addSelect("COALESCE(district.name, cyber_district.name, 'Aniqlanmagan')", 'district_name')
      .addSelect(
        `EXISTS (SELECT 1 FROM "applications" a WHERE a."criminal_case_id" = cc."id" AND a."is_deleted" = false)`,
        'has_apps',
      )
      .where('cc.is_deleted = false');

    if (allowedDistrictIds !== null) {
      ccQb.andWhere(
        '(cc.district_id IN (:...allowedIds) OR cc.cyber_district_id IN (:...allowedIds))',
        { allowedIds: allowedDistrictIds },
      );
    }
    if (validatedDistrictId) {
      ccQb.andWhere('(cc.district_id = :dId OR cc.cyber_district_id = :dId)', {
        dId: validatedDistrictId,
      });
    }
    if (from) {
      ccQb.andWhere('COALESCE(cc.initiated_at, cc.registered_at, cc.created_at) >= :from', {
        from,
      });
    }
    if (to) {
      ccQb.andWhere('COALESCE(cc.initiated_at, cc.registered_at, cc.created_at) <= :to', { to });
    }

    const ccRows = await ccQb.getRawMany<{
      id: string;
      crime_id: string | null;
      crime_article: string;
      crime_part: string | null;
      crime_band: string | null;
      is_solved: boolean;
      procedural_stage: string | null;
      damage_amount: string | null;
      damage_currency: string | null;
      crime_method_id: string | null;
      crime_method_name: string;
      platform: string | null;
      has_dq_warning: boolean;
      district_id: string | null;
      cyber_district_id: string | null;
      district_name: string;
      has_apps: boolean;
    }>();

    let linkedCases = 0;
    let solvedCases = 0;
    let totalDamageUzs = 0;
    let casesWithDamageCount = 0;
    let dataQualityWarningsCount = 0;

    const stageMap = new Map<string, number>();
    const platformMap = new Map<string, number>();
    const articleMap = new Map<
      string,
      {
        crime_id: string | null;
        article: string;
        count: number;
        solved: number;
        linked: number;
        total_damage: number;
        partsMap: Map<string, number>;
      }
    >();
    const methodMap = new Map<
      string,
      { crime_method_id: string | null; name: string; count: number; total_damage: number }
    >();
    const districtMap = new Map<
      string,
      {
        district_id: string | null;
        district_name: string;
        total: number;
        linked: number;
        unlinked: number;
        solved: number;
        total_damage: number;
      }
    >();

    for (const r of ccRows) {
      const isLinked = Boolean(r.has_apps);
      const isSolved = Boolean(r.is_solved);
      if (isLinked) linkedCases++;
      if (isSolved) solvedCases++;
      if (r.has_dq_warning) dataQualityWarningsCount++;

      const dmgVal = r.damage_amount ? Number(r.damage_amount) : 0;
      const isUzs = !r.damage_currency || r.damage_currency === 'UZS';
      const uzsDmg = Number.isFinite(dmgVal) && dmgVal > 0 && isUzs ? dmgVal : 0;
      if (dmgVal > 0) {
        casesWithDamageCount++;
        totalDamageUzs += uzsDmg;
      }

      const st = effectiveProceduralStage(r.procedural_stage, isSolved);
      stageMap.set(st, (stageMap.get(st) || 0) + 1);

      const artLabel = (r.crime_article || 'Ko‘rsatilmagan').trim();
      const artKey = r.crime_id || artLabel.toLowerCase();
      const artEntry = articleMap.get(artKey) || {
        crime_id: r.crime_id,
        article: artLabel,
        count: 0,
        solved: 0,
        linked: 0,
        total_damage: 0,
        partsMap: new Map<string, number>(),
      };
      artEntry.count++;
      if (isSolved) artEntry.solved++;
      if (isLinked) artEntry.linked++;
      artEntry.total_damage += uzsDmg;
      const partClean = (r.crime_part || '').trim();
      const bandClean = (r.crime_band || '').trim();
      if (partClean) {
        const partLabel = bandClean ? `${partClean}-q. "${bandClean}"-b.` : `${partClean}-qism`;
        artEntry.partsMap.set(partLabel, (artEntry.partsMap.get(partLabel) || 0) + 1);
      }
      articleMap.set(artKey, artEntry);

      if (r.platform) {
        platformMap.set(r.platform, (platformMap.get(r.platform) || 0) + 1);
      }

      const mKey = r.crime_method_id || '__none__';
      const mEntry = methodMap.get(mKey) || {
        crime_method_id: r.crime_method_id,
        name: r.crime_method_name || 'Aniqlanmagan',
        count: 0,
        total_damage: 0,
      };
      mEntry.count++;
      mEntry.total_damage += uzsDmg;
      methodMap.set(mKey, mEntry);

      // Ro'yxat filtri va tuman hisoboti bilan bir xil: district_id, bo'lmasa cyber_district_id
      const effectiveDistrictId = r.district_id || r.cyber_district_id || null;
      const key = effectiveDistrictId || '__none__';
      const entry = districtMap.get(key) || {
        district_id: effectiveDistrictId,
        district_name: r.district_name || 'Aniqlanmagan',
        total: 0,
        linked: 0,
        unlinked: 0,
        solved: 0,
        total_damage: 0,
      };
      entry.total++;
      if (isLinked) entry.linked++;
      else entry.unlinked++;
      if (isSolved) entry.solved++;
      entry.total_damage += uzsDmg;
      districtMap.set(key, entry);
    }

    const totalCases = ccRows.length;
    const unlinkedCases = totalCases - linkedCases;

    // 2. Arizalar vs Jinoyat ishiga bog'langan arizalar nisbati
    const appQb = this.applicationRepo
      .createQueryBuilder('app')
      .select('COUNT(app.id)', 'total_apps')
      .addSelect('COUNT(app.criminal_case_id)', 'linked_apps')
      .where('app.is_deleted = false');

    if (allowedDistrictIds !== null) {
      appQb.andWhere('app.district_id IN (:...allowedIds)', { allowedIds: allowedDistrictIds });
    }
    if (query.district_id) {
      appQb.andWhere('app.district_id = :dId', { dId: query.district_id });
    }
    if (from) {
      appQb.andWhere('COALESCE(app.date, app.created_at) >= :from', { from });
    }
    if (to) {
      appQb.andWhere('COALESCE(app.date, app.created_at) <= :to', { to });
    }

    const appStats = await appQb.getRawOne<{ total_apps: string; linked_apps: string }>();
    const totalApplicationsInPeriod = Number(appStats?.total_apps || 0);
    const applicationsLinkedToCriminalCase = Number(appStats?.linked_apps || 0);
    const applicationsLinkedPercent =
      totalApplicationsInPeriod > 0
        ? Math.round((applicationsLinkedToCriminalCase / totalApplicationsInPeriod) * 1000) / 10
        : 0;

    const byArticle = Array.from(articleMap.values())
      .map(({ partsMap, ...rest }) => ({
        ...rest,
        parts: Array.from(partsMap.entries())
          .map(([part, count]) => ({ part, count }))
          .sort((a, b) => b.count - a.count)
          .slice(0, 6),
      }))
      .sort((a, b) => b.count - a.count);
    const byDistrict = Array.from(districtMap.values()).sort((a, b) => b.total - a.total);
    const byProceduralStage = Array.from(stageMap.entries())
      .map(([stage, count]) => ({ stage, count }))
      .sort((a, b) => b.count - a.count);
    const byCrimeMethod = Array.from(methodMap.values())
      .filter((m) => m.crime_method_id !== null)
      .sort((a, b) => b.count - a.count)
      .slice(0, 12);
    const byPlatform = Array.from(platformMap.entries())
      .map(([platform, count]) => ({ platform, count }))
      .sort((a, b) => b.count - a.count);

    return {
      totalCases,
      linkedCases,
      unlinkedCases,
      solvedCases,
      totalDamageUzs: Math.round(totalDamageUzs),
      casesWithDamageCount,
      dataQualityWarningsCount,
      totalApplicationsInPeriod,
      applicationsLinkedToCriminalCase,
      applicationsLinkedPercent,
      byArticle,
      byProceduralStage,
      byCrimeMethod,
      byPlatform,
      byDistrict,
    };
  }

  private async findInitiatedApplicationStatus(
    preloaded?: ApplicationStatus[],
  ): Promise<ApplicationStatus | null> {
    const all = preloaded ?? (await this.statusRepo.find());
    // 1. Aniq code bo'yicha
    let found = all.find((s) => (s.code || '').trim().toUpperCase() === 'JINOYAT_ISHI_QOZGATILDI');
    if (found) return found;

    // 2. Nomi bo'yicha ("rad etil" ni chiqarib tashlab!)
    found = all.find((s) => {
      const n = normalizeApostrophes(cyrillicToLatinNormalized(s.name || '')).toLowerCase();
      return n.includes('jinoyat ishi qo') && !n.includes('rad et');
    });
    return found || null;
  }

  /**
   * Hali birorta jinoyatga bog'lanmagan arizalar sonini tezkor olish (agar kerak bo'lsa)
   */
  async countUnlinkedApplications(): Promise<number> {
    return this.applicationRepo.count({
      where: { is_deleted: false, criminal_case_id: IsNull() },
    });
  }
}

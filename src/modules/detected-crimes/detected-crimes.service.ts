import * as crypto from 'node:crypto';

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as ExcelJS from 'exceljs';
import type { Response } from 'express';
import { type EntityManager, In, Repository } from 'typeorm';

import { CrimeGravity } from '../../common/enums/crime-gravity.enum';
import { Role } from '../../common/enums/role.enum';
import type { PaginatedResult } from '../../common/interfaces/pagination.interface';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import {
  classifyCrimeCategory,
  createEmptyCrimeBreakdown,
  type CrimeCategoryBreakdown,
} from '../../common/utils/crime-category.util';
import {
  assertDistrictAccess,
  getAllowedDistrictIds,
  isDistrictScopedRole,
} from '../../common/utils/district-scope.util';
import {
  buildDualScriptLikeParam,
  sqlDualScriptLike,
} from '../../common/utils/dual-script-search.util';
import { sanitizeExcelRow } from '../../common/utils/excel-style.util';
import {
  escapeLikePattern,
  isPgUniqueViolation,
  normalizeApostrophes,
} from '../../common/utils/normalization.util';
import { parseUuidFilterList } from '../../common/utils/report-filter.util';
import { resolveTashkentRange, toTashkentYmd } from '../../common/utils/tashkent-date.util';
import { cyrillicToLatinNormalized } from '../../common/utils/uzbek-latin.util';
import type { SuspectTreeNode } from '../applications/application.entity';
import { ApplicationsResolverService } from '../applications/applications-resolver.service';
import { Citizen } from '../applications/citizens/citizen.entity';
import { District } from '../applications/districts/district.entity';
import {
  ApplicationStatus,
  ApplicationStatusCategory,
} from '../applications/statuses/application-status.entity';
import { captureDirectWrite, trackChildItems } from '../audit/audit-change.capture';
import { recordSoftDeleteBatch } from '../audit/audit-change.helper';
import { IntelligenceSyncService } from '../intelligence/intelligence-sync.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SlaQueueService } from '../notifications/sla-queue.service';
import { StatisticsCacheService } from '../redis/statistics-cache.service';
import { ResponsibilityMatchService } from '../responsibilities/responsibility-match.service';
import { isMineFlag } from '../responsibilities/responsibility-match.util';
import { User } from '../users/user.entity';
import {
  DetectedCrime,
  type DetectedCrimeMeasure,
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

export function computeFabulaHash(raw?: string | null): string | null {
  if (!raw || !raw.trim()) return null;
  const normalized = normalizeApostrophes(cyrillicToLatinNormalized(raw))
    .toLowerCase()
    .replace(/[^a-z0-9']+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return null;
  return crypto.createHash('sha256').update(normalized).digest('hex');
}

/** Toshkent yili bo'yicha ish raqami prefiksi (AJ-YYYY-). */
export function caseNumberYear(now: Date = new Date()): number {
  return Number(toTashkentYmd(now).slice(0, 4));
}

/**
 * Keyingi ichki ish raqamini (AJ-YYYY-NNNN) beradi. UI yaratish va import bir xil advisory lock
 * (`detected_crimes_case_number_YYYY`) dan foydalanadi; lock tranzaksiya oxirigacha ushlanadi,
 * shuning uchun chaqiruvchi raqamni shu tranzaksiyada saqlashi shart.
 */
export async function generateDetectedCrimeCaseNumber(
  manager: Pick<EntityManager, 'query'>,
  now: Date = new Date(),
): Promise<string> {
  const year = caseNumberYear(now);
  const lockKey = `detected_crimes_case_number_${year}`;
  await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [lockKey]);

  const prefix = `AJ-${year}-`;
  const rows: Array<{ max_seq: string | number | null }> = await manager.query(
    `SELECT MAX(CAST(SUBSTRING(case_number FROM $1) AS BIGINT)) AS max_seq
       FROM detected_crimes
       WHERE is_deleted = false AND case_number LIKE $2 AND SUBSTRING(case_number FROM $1) ~ '^[0-9]{1,15}$'`,
    [`^AJ-${year}-([0-9]+)$`, `${prefix}%`],
  );
  const nextSeq = Number(rows[0]?.max_seq || 0) + 1;
  return `${prefix}${String(nextSeq).padStart(4, '0')}`;
}

/** Ro'yxat (findAll) filtr parametrlari bilan bir xil (sahifalash va saralashsiz). */
export interface DetectedCrimeStatsFilters {
  search?: string;
  district_id?: string;
  neighborhood_id?: string;
  crime_id?: string;
  detection_source_id?: string;
  crime_status_id?: string;
  status_id?: string;
  qualification_type?: string;
  is_solved?: string;
  investigator_id?: string;
  investigating_organ_id?: string;
  crime_gravity?: string;
  date_from?: string;
  date_to?: string;
  mine?: string;
}

export function formatCrimeQualificationLabel(dc: {
  crime?: { article?: string | null } | null;
  crime_part?: string | null;
  crime_band?: string | null;
  is_attempt_jk25?: boolean | null;
  mjtk_article?: string | null;
}): string | null {
  if (dc.crime?.article) {
    const parts: string[] = [];
    if (dc.is_attempt_jk25) {
      parts.push('JK 25-m.,');
    }
    parts.push(dc.crime.article);
    if (dc.crime_part) parts.push(dc.crime_part);
    if (dc.crime_band) parts.push(`${dc.crime_band}-band`);
    return parts.join(' ');
  }
  return dc.mjtk_article || null;
}

const GRAVITY_LABELS: Record<string, string> = {
  [CrimeGravity.UNCHA_OGIR_BOLMAGAN]: "Uncha og'ir bo'lmagan",
  [CrimeGravity.ORTA_OGIR]: "O'rta og'ir",
  [CrimeGravity.OGIR]: "Og'ir",
  [CrimeGravity.JUDA_OGIR]: "O'ta og'ir",
};

export interface SaveDetectedCrimeInput {
  case_number?: string | null;
  external_stat_id?: string | null;
  account_type?: string | null;
  title: string;
  description?: string | null;
  report_number?: string | null;
  report_date?: string | null;
  kusp_number?: string | null;
  detected_at?: string | null;
  committed_at?: string | null;
  committed_time_note?: string | null;
  registered_at?: string | null;
  qualification_type?: DetectedCrimeQualification;
  crime_id?: string | null;
  crime_part?: string | null;
  crime_band?: string | null;
  is_attempt_jk25?: boolean;
  crime_gravity?: CrimeGravity | null;
  crime_category_label?: string | null;
  crime_method_id?: string | null;
  mjtk_article?: string | null;
  detection_source_id?: string | null;
  district_id?: string | null;
  neighborhood_id?: string | null;
  sector?: number | null;
  cyber_district_id?: string | null;
  investigating_organ_id?: string | null;
  investigator_id?: string | null;
  card_approval_status?: string | null;
  investigation_result?: string | null;
  is_solved?: boolean | null;
  stat_flags?: DetectedCrimeStatFlags | null;
  platform?: string | null;
  channel_or_source_url?: string | null;
  suspect_tree?: SuspectTreeNode[] | null;
  transfers?: Record<string, unknown>[] | null;
  damages?: Record<string, unknown>[] | null;
  estimated_damage?: number | null;
  officer_notes?: string | null;
  crime_status_id?: string | null;
  status_id?: string | null;
  measures?: DetectedCrimeMeasure[] | null;
  decision_number?: string | null;
  decision_date?: string | null;
  decision_note?: string | null;
  detected_by_id?: string | null;
  suspects?: Array<{
    citizen_id: string;
    role_in_crime?: SuspectCrimeRole;
    detention_status?: DetentionStatus;
    is_repeat_offender?: boolean;
    notes?: string | null;
  }>;
  evidences?: Array<{
    evidence_type?: EvidenceType;
    title: string;
    identifier_value?: string | null;
    seized_at?: string | null;
    seized_from_citizen_id?: string | null;
    file_key?: string | null;
    file_name?: string | null;
    notes?: string | null;
  }>;
}

@Injectable()
export class DetectedCrimesService {
  constructor(
    @InjectRepository(DetectedCrime)
    private readonly repo: Repository<DetectedCrime>,
    @InjectRepository(DetectedCrimeSuspect)
    private readonly suspectRepo: Repository<DetectedCrimeSuspect>,
    @InjectRepository(DetectedCrimeEvidence)
    private readonly evidenceRepo: Repository<DetectedCrimeEvidence>,
    @InjectRepository(ApplicationStatus)
    private readonly statusRepo: Repository<ApplicationStatus>,
    @InjectRepository(DetectedCrimeStatus)
    private readonly crimeStatusRepo: Repository<DetectedCrimeStatus>,
    @InjectRepository(District)
    private readonly districtRepo: Repository<District>,
    @InjectRepository(Citizen)
    private readonly citizenRepo: Repository<Citizen>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly slaQueueService: SlaQueueService,
    private readonly notificationsService: NotificationsService,
    @Optional()
    private readonly intelligenceSync?: IntelligenceSyncService,
    @Optional()
    private readonly statsCache?: StatisticsCacheService,
    @Optional()
    private readonly resolverService?: ApplicationsResolverService,
    @Optional()
    private readonly responsibilityMatch?: ResponsibilityMatchService,
  ) {}

  private async getUserWithDistricts(currentUser?: JwtAccessPayload): Promise<User | null> {
    if (!currentUser) return null;
    return this.userRepo.findOne({
      where: { auth_id: currentUser.sub },
      relations: { assigned_districts: true },
    });
  }

  async getOfficersList(): Promise<Array<{ id: string; full_name: string }>> {
    const users = await this.userRepo.find({
      order: { last_name: 'ASC', first_name: 'ASC' },
    });
    return users
      .map((u) => ({
        id: u.id,
        full_name: [u.last_name, u.first_name].filter(Boolean).join(' ').trim(),
      }))
      .filter((u) => u.full_name.length > 0);
  }

  private parseOptionalDate(value: string | null | undefined, label: string): Date | null {
    if (!value) return null;
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException(`${label} noto'g'ri formatda`);
    }
    return parsed;
  }

  private parseOptionalDamage(value: number | null | undefined): number | null {
    if (value === undefined || value === null) return null;
    const num = Number(value);
    if (!Number.isFinite(num) || num < 0) {
      throw new BadRequestException("Zarar summasi manfiy yoki noto'g'ri bo'lishi mumkin emas");
    }
    return num;
  }

  /** "Menga tegishli" — ro'yxat, statistika, eksport va ommaviy amallarda bir xil ishlaydi */
  private async applyMineFilter(
    qb: ReturnType<Repository<DetectedCrime>['createQueryBuilder']>,
    mine: string | undefined,
    currentUser?: JwtAccessPayload,
  ): Promise<void> {
    if (!isMineFlag(mine)) return;
    await this.responsibilityMatch!.applyMineFilter(qb, 'DETECTED_CRIME', 'dc', currentUser?.sub);
  }

  private applyDetectedCrimeFilters(
    qb: ReturnType<Repository<DetectedCrime>['createQueryBuilder']>,
    params: {
      search?: string;
      district_id?: string;
      neighborhood_id?: string;
      crime_id?: string;
      detection_source_id?: string;
      crime_status_id?: string;
      status_id?: string;
      qualification_type?: string;
      is_solved?: string;
      investigator_id?: string;
      investigating_organ_id?: string;
      crime_gravity?: string;
      date_from?: string;
      date_to?: string;
    },
    allowedDistrictIds: string[] | null,
  ): void {
    if (allowedDistrictIds !== null) {
      if (allowedDistrictIds.length > 0) {
        qb.andWhere('dc.district_id IN (:...assigned)', { assigned: allowedDistrictIds });
      } else {
        qb.andWhere('1 = 0');
      }
    }

    if (params.search?.trim()) {
      const cleanQ = normalizeApostrophes(cyrillicToLatinNormalized(params.search.trim()));
      const q = `%${escapeLikePattern(cleanQ)}%`;
      const rawQ = `%${escapeLikePattern(params.search.trim())}%`;
      const normQ = buildDualScriptLikeParam(params.search.trim());
      qb.andWhere(
        `(
          dc.case_number ILIKE :q OR
          ${sqlDualScriptLike('dc.case_number', 'normQ')} OR
          dc.external_stat_id ILIKE :q OR
          dc.decision_number ILIKE :q OR
          ${sqlDualScriptLike('dc.decision_number', 'normQ')} OR
          CAST(dc.previous_decision_numbers AS TEXT) ILIKE :q OR
          dc.title ILIKE :q OR
          dc.title ILIKE :rawQ OR
          ${sqlDualScriptLike('dc.title', 'normQ')} OR
          dc.description ILIKE :q OR
          dc.description ILIKE :rawQ OR
          ${sqlDualScriptLike('dc.description', 'normQ')} OR
          dc.report_number ILIKE :q OR
          dc.kusp_number ILIKE :q OR
          dc.platform ILIKE :q OR
          dc.channel_or_source_url ILIKE :q OR
          dc.mjtk_article ILIKE :q OR
          ${sqlDualScriptLike('investigator.full_name', 'normQ')} OR
          ${sqlDualScriptLike('organ.name', 'normQ')} OR
          ${sqlDualScriptLike('neighborhood.name', 'normQ')}
        )`,
        { q, rawQ, normQ },
      );
    }

    if (params.district_id) {
      const dIds = parseUuidFilterList(params.district_id);
      if (dIds.length > 1) qb.andWhere('dc.district_id IN (:...dIds)', { dIds });
      else qb.andWhere('dc.district_id = :dId', { dId: dIds[0] || params.district_id });
    }
    if (params.neighborhood_id) {
      qb.andWhere('dc.neighborhood_id = :nId', { nId: params.neighborhood_id });
    }
    if (params.crime_id) {
      const cIds = parseUuidFilterList(params.crime_id);
      if (cIds.length > 1) qb.andWhere('dc.crime_id IN (:...cIds)', { cIds });
      else qb.andWhere('dc.crime_id = :cId', { cId: cIds[0] || params.crime_id });
    }
    if (params.detection_source_id) {
      const srcIds = parseUuidFilterList(params.detection_source_id);
      if (srcIds.length > 1) qb.andWhere('dc.detection_source_id IN (:...srcIds)', { srcIds });
      else
        qb.andWhere('dc.detection_source_id = :srcId', {
          srcId: srcIds[0] || params.detection_source_id,
        });
    }
    const filterStatusId = params.crime_status_id || params.status_id;
    if (filterStatusId) {
      const cstIds = parseUuidFilterList(filterStatusId);
      if (cstIds.length > 1) qb.andWhere('dc.crime_status_id IN (:...cstIds)', { cstIds });
      else qb.andWhere('dc.crime_status_id = :cstId', { cstId: cstIds[0] || filterStatusId });
    }
    if (params.qualification_type) {
      const qts = params.qualification_type
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (qts.length > 1) qb.andWhere('dc.qualification_type IN (:...qts)', { qts });
      else if (qts.length === 1) qb.andWhere('dc.qualification_type = :qt', { qt: qts[0] });
    }
    if (params.is_solved === 'true') {
      qb.andWhere('dc.is_solved = true');
    } else if (params.is_solved === 'false') {
      qb.andWhere('dc.is_solved = false');
    }
    if (params.investigator_id) {
      qb.andWhere('dc.investigator_id = :invId', { invId: params.investigator_id });
    }
    if (params.investigating_organ_id) {
      qb.andWhere('dc.investigating_organ_id = :orgId', { orgId: params.investigating_organ_id });
    }
    if (params.crime_gravity) {
      qb.andWhere('dc.crime_gravity = :cg', { cg: params.crime_gravity });
    }
    if (params.date_from) {
      const from = new Date(`${params.date_from}T00:00:00+05:00`);
      if (!Number.isNaN(from.getTime())) {
        qb.andWhere('dc.detected_at >= :dateFrom', { dateFrom: from });
      }
    }
    if (params.date_to) {
      const to = new Date(`${params.date_to}T23:59:59.999+05:00`);
      if (!Number.isNaN(to.getTime())) {
        qb.andWhere('dc.detected_at <= :dateTo', { dateTo: to });
      }
    }
  }

  /** Mahalla tanlangan tumanga tegishli ekanini tekshiradi (AGENTS.md: mahalla = district_id + name). */
  private async assertNeighborhoodMatchesDistrict(
    districtId: string | null,
    neighborhoodId: string | null,
  ): Promise<void> {
    if (!neighborhoodId) return;
    if (!districtId) {
      throw new BadRequestException('Mahalla tanlash uchun avval tumanni tanlang');
    }
    const rows: Array<{ district_id: string | null }> = await this.repo.manager.query(
      `SELECT district_id FROM neighborhoods WHERE id = $1`,
      [neighborhoodId],
    );
    if (!rows?.length) {
      throw new BadRequestException('Tanlangan mahalla topilmadi');
    }
    if (rows[0].district_id !== districtId) {
      throw new BadRequestException("Tanlangan mahalla ko'rsatilgan tumanga tegishli emas");
    }
  }

  private async generateCaseNumber(manager: EntityManager): Promise<string> {
    return generateDetectedCrimeCaseNumber(manager);
  }

  /**
   * Fuqaro oldin boshqa aniqlangan jinoyat/MJTK da qayd etilganini tekshiradi
   */
  async checkCitizenRepeatHistory(
    citizenId: string,
    excludeCrimeId?: string,
    currentUser?: JwtAccessPayload,
  ) {
    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    if (allowedDistrictIds !== null && allowedDistrictIds.length === 0) {
      return { isRepeat: false, count: 0, items: [] };
    }

    const qb = this.suspectRepo
      .createQueryBuilder('s')
      .innerJoinAndSelect('s.detected_crime', 'dc')
      .leftJoinAndSelect('dc.crime', 'crime')
      .where('s.citizen_id = :citizenId', { citizenId })
      .andWhere('dc.is_deleted = false');

    if (excludeCrimeId) {
      qb.andWhere('dc.id != :excludeCrimeId', { excludeCrimeId });
    }

    if (allowedDistrictIds !== null) {
      qb.andWhere('dc.district_id IN (:...allowedDistrictIds)', { allowedDistrictIds });
    }

    const priors = await qb.orderBy('dc.detected_at', 'DESC').getMany();
    return {
      isRepeat: priors.length > 0,
      count: priors.length,
      items: priors.map((p) => ({
        id: p.detected_crime.id,
        case_number: p.detected_crime.case_number,
        title: p.detected_crime.title,
        qualification_type: p.detected_crime.qualification_type,
        article: formatCrimeQualificationLabel(p.detected_crime),
        detected_at: p.detected_crime.detected_at,
        role_in_crime: p.role_in_crime,
      })),
    };
  }

  async findByCitizenId(citizenId: string, currentUser?: JwtAccessPayload) {
    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    if (allowedDistrictIds !== null && allowedDistrictIds.length === 0) {
      return [];
    }

    const qb = this.suspectRepo
      .createQueryBuilder('s')
      .innerJoinAndSelect('s.detected_crime', 'dc')
      .leftJoinAndSelect('dc.crime', 'crime')
      .leftJoinAndSelect('dc.district', 'district')
      .leftJoinAndSelect('dc.crime_status', 'cst')
      .leftJoinAndSelect('dc.application_status', 'st')
      .leftJoinAndSelect('dc.detection_source', 'src')
      .where('s.citizen_id = :citizenId', { citizenId })
      .andWhere('dc.is_deleted = false');

    if (allowedDistrictIds !== null) {
      qb.andWhere('dc.district_id IN (:...allowedDistrictIds)', { allowedDistrictIds });
    }

    const rows = await qb.orderBy('dc.detected_at', 'DESC').getMany();

    return rows.map((r) => ({
      id: r.detected_crime.id,
      case_number: r.detected_crime.case_number,
      title: r.detected_crime.title,
      qualification_type: r.detected_crime.qualification_type,
      crime_article: formatCrimeQualificationLabel(r.detected_crime),
      mjtk_article: r.detected_crime.mjtk_article || null,
      district_name: r.detected_crime.district?.name || null,
      source_name: r.detected_crime.detection_source?.name || null,
      status_name:
        r.detected_crime.crime_status?.name || r.detected_crime.application_status?.name || null,
      status_color:
        r.detected_crime.crime_status?.color ||
        r.detected_crime.application_status?.color ||
        'rose',
      role_in_crime: r.role_in_crime,
      detention_status: r.detention_status,
      detected_at: r.detected_crime.detected_at,
    }));
  }

  async create(
    dto: SaveDetectedCrimeInput,
    currentUser?: JwtAccessPayload,
  ): Promise<DetectedCrime> {
    if (currentUser?.role === Role.BOSS) {
      throw new ForbiddenException("Rahbar (Boss) hisobi faqat ko'rish rejimida ishlaydi");
    }

    const title = (dto.title || '').trim();
    if (!title) throw new BadRequestException('Aniqlangan jinoyat sarlavhasi kiritilishi shart');

    const user = await this.getUserWithDistricts(currentUser);
    if (isDistrictScopedRole(currentUser?.role)) {
      const assigned = user?.assigned_districts?.map((d) => d.id) || [];
      assertDistrictAccess(
        assigned,
        dto.district_id,
        "Siz faqat o'zingizga biriktirilgan tuman(lar) bo'yicha ma'lumot kirita olasiz",
      );
    }

    let crimeStatusId = dto.crime_status_id || null;
    let crimeStatusObj: DetectedCrimeStatus | null = null;
    if (crimeStatusId) {
      crimeStatusObj = await this.crimeStatusRepo.findOne({ where: { id: crimeStatusId } });
    } else {
      crimeStatusObj = await this.crimeStatusRepo.findOne({
        where: [{ is_default: true }, { code: 'FOSH_ETILDI' }],
        order: { sort_order: 'ASC' },
      });
      crimeStatusId = crimeStatusObj?.id || null;
    }

    const detectedAt = dto.detected_at
      ? (this.parseOptionalDate(dto.detected_at, 'Aniqlangan sana') as Date)
      : new Date();
    const committedAt = this.parseOptionalDate(dto.committed_at, 'Sodir etilgan sana');
    const registeredAt = this.parseOptionalDate(dto.registered_at, "Ro'yxatga olingan sana");
    const reportDate = this.parseOptionalDate(dto.report_date, 'Bildirgi sanasi');
    const decisionDate = this.parseOptionalDate(dto.decision_date, 'Qaror sanasi');
    const estimatedDamage = this.parseOptionalDamage(dto.estimated_damage);
    const isFinal = Boolean(crimeStatusObj?.is_final);
    const cleanDesc = dto.description?.trim() || null;

    await this.assertNeighborhoodMatchesDistrict(
      dto.district_id || null,
      dto.neighborhood_id || null,
    );

    let savedId: string;
    try {
      savedId = await this.repo.manager.transaction(async (manager) => {
        const txRepo = manager.getRepository(DetectedCrime);
        const caseNumber = dto.case_number?.trim() || (await this.generateCaseNumber(manager));

        const entity = txRepo.create({
          case_number: caseNumber,
          external_stat_id: dto.external_stat_id?.trim() || null,
          account_type: dto.account_type?.trim() || null,
          title,
          description: cleanDesc,
          fabula_hash: computeFabulaHash(cleanDesc),
          report_number: dto.report_number?.trim() || null,
          report_date: reportDate,
          kusp_number: dto.kusp_number?.trim() || null,
          detected_at: detectedAt,
          committed_at: committedAt,
          committed_time_note: dto.committed_time_note?.trim() || null,
          registered_at: registeredAt,
          qualification_type: dto.qualification_type || DetectedCrimeQualification.CRIMINAL,
          crime_id: dto.crime_id || null,
          crime_part: dto.crime_part?.trim() || null,
          crime_band: dto.crime_band?.trim() || null,
          is_attempt_jk25: Boolean(dto.is_attempt_jk25),
          crime_gravity: dto.crime_gravity || null,
          crime_category_label: dto.crime_category_label?.trim() || null,
          crime_method_id: dto.crime_method_id || null,
          mjtk_article: dto.mjtk_article?.trim() || null,
          detection_source_id: dto.detection_source_id || null,
          district_id: dto.district_id || null,
          neighborhood_id: dto.neighborhood_id || null,
          sector: dto.sector ?? null,
          cyber_district_id: dto.cyber_district_id || null,
          investigating_organ_id: dto.investigating_organ_id || null,
          investigator_id: dto.investigator_id || null,
          card_approval_status: dto.card_approval_status?.trim() || null,
          investigation_result: dto.investigation_result?.trim() || null,
          is_solved:
            dto.is_solved !== undefined && dto.is_solved !== null
              ? Boolean(dto.is_solved)
              : Array.isArray(dto.suspects) && dto.suspects.length > 0
                ? true
                : null,
          stat_flags: dto.stat_flags || {},
          platform: dto.platform?.trim() || null,
          channel_or_source_url: dto.channel_or_source_url?.trim() || null,
          suspect_tree: dto.suspect_tree || [],
          measures: Array.isArray(dto.measures) ? dto.measures : [],
          estimated_damage: estimatedDamage,
          officer_notes: dto.officer_notes?.trim() || null,
          crime_status_id: crimeStatusId,
          decision_number: dto.decision_number?.trim() || null,
          previous_decision_numbers: [],
          decision_date: decisionDate,
          decision_note: dto.decision_note?.trim() || null,
          deadline_at: null,
          sla_days: null,
          closed_at: isFinal ? new Date() : null,
          detected_by_id: dto.detected_by_id || user?.id || null,
          created_by_id: user?.id || null,
          is_deleted: false,
        });

        const saved = await txRepo.save(entity);

        if (Array.isArray(dto.suspects) && dto.suspects.length > 0) {
          await this.syncSuspects(saved.id, dto.suspects, manager);
        }

        if (Array.isArray(dto.evidences) && dto.evidences.length > 0) {
          await this.syncEvidences(saved.id, dto.evidences, manager);
        }

        if (this.resolverService && (dto.transfers !== undefined || dto.damages !== undefined)) {
          await this.resolverService.syncEntityTransfersAndDamages(
            manager,
            { detectedCrimeId: saved.id },
            {
              transfers: Array.isArray(dto.transfers) ? dto.transfers : undefined,
              damages: Array.isArray(dto.damages) ? dto.damages : undefined,
            },
          );
        }

        return saved.id;
      });
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new ConflictException(
          'Ushbu ichki kod (case_number) yoki tashqi ID bilan aniqlangan jinoyat allaqachon mavjud',
        );
      }
      throw err;
    }

    await this.intelligenceSync?.syncDetectedCrimeById(savedId);
    void this.slaQueueService.scheduleForDetectedCrime(savedId);
    void this.notificationsService.onRecordCreated('DETECTED_CRIME', savedId, currentUser?.sub);
    return this.findOne(savedId, currentUser);
  }

  private async syncSuspects(
    crimeId: string,
    suspects: NonNullable<SaveDetectedCrimeInput['suspects']>,
    manager: EntityManager = this.suspectRepo.manager,
  ): Promise<void> {
    const txSuspectRepo = manager.getRepository(DetectedCrimeSuspect);
    await txSuspectRepo.delete({ detected_crime_id: crimeId });
    const seen = new Set<string>();
    const rows: DetectedCrimeSuspect[] = [];
    for (const s of suspects) {
      if (!s.citizen_id || seen.has(s.citizen_id)) continue;
      seen.add(s.citizen_id);
      const isRepeat =
        s.is_repeat_offender !== undefined
          ? s.is_repeat_offender
          : (await this.checkCitizenRepeatHistory(s.citizen_id, crimeId)).isRepeat;
      rows.push(
        txSuspectRepo.create({
          detected_crime_id: crimeId,
          citizen_id: s.citizen_id,
          role_in_crime: s.role_in_crime || 'IJROCHI',
          detention_status: s.detention_status || 'ANIQLANMOQDA',
          is_repeat_offender: isRepeat,
          notes: s.notes?.trim() || null,
        }),
      );
    }
    if (rows.length > 0) {
      await txSuspectRepo.save(rows);
    }
  }

  private async syncEvidences(
    crimeId: string,
    evidences: NonNullable<SaveDetectedCrimeInput['evidences']>,
    manager: EntityManager = this.evidenceRepo.manager,
  ): Promise<void> {
    const txEvidenceRepo = manager.getRepository(DetectedCrimeEvidence);
    await txEvidenceRepo.delete({ detected_crime_id: crimeId });
    const rows: DetectedCrimeEvidence[] = [];
    for (const e of evidences) {
      if (!e.title?.trim()) continue;
      rows.push(
        txEvidenceRepo.create({
          detected_crime_id: crimeId,
          evidence_type: e.evidence_type || 'OTHER',
          title: e.title.trim(),
          identifier_value: e.identifier_value?.trim() || null,
          seized_at: this.parseOptionalDate(e.seized_at, 'Ashyoviy dalil olingan sana'),
          seized_from_citizen_id: e.seized_from_citizen_id || null,
          file_key: e.file_key || null,
          file_name: e.file_name || null,
          notes: e.notes?.trim() || null,
        }),
      );
    }
    if (rows.length > 0) {
      await txEvidenceRepo.save(rows);
    }
  }

  async findAll(
    params: {
      page?: number;
      limit?: number;
      search?: string;
      district_id?: string;
      neighborhood_id?: string;
      crime_id?: string;
      detection_source_id?: string;
      crime_status_id?: string;
      status_id?: string;
      qualification_type?: string;
      is_solved?: string;
      investigator_id?: string;
      investigating_organ_id?: string;
      crime_gravity?: string;
      date_from?: string;
      date_to?: string;
      mine?: string;
      sort_by?: string;
      sort_order?: string;
    },
    currentUser?: JwtAccessPayload,
  ): Promise<PaginatedResult<DetectedCrime>> {
    const page = Math.max(1, Number(params.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(params.limit) || 15));
    const skip = (page - 1) * limit;

    const qb = this.repo
      .createQueryBuilder('dc')
      .leftJoinAndSelect('dc.district', 'district')
      .leftJoinAndSelect('dc.neighborhood', 'neighborhood')
      .leftJoinAndSelect('dc.crime', 'crime')
      .leftJoinAndSelect('dc.detection_source', 'source')
      .leftJoinAndSelect('dc.crime_status', 'cst')
      .leftJoinAndSelect('dc.application_status', 'st')
      .leftJoinAndSelect('dc.investigating_organ', 'organ')
      .leftJoinAndSelect('dc.investigator', 'investigator')
      .leftJoinAndSelect('dc.suspects', 'suspects')
      .leftJoinAndSelect('suspects.citizen', 'suspect_citizen')
      .where('dc.is_deleted = false');

    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    this.applyDetectedCrimeFilters(qb, params, allowedDistrictIds);
    await this.applyMineFilter(qb, params.mine, currentUser);

    const sortDir: 'ASC' | 'DESC' =
      params.sort_order?.trim().toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
    const sortBy = params.sort_by?.trim().toLowerCase() || '';
    if (sortBy === 'detected_at') {
      qb.orderBy('dc.detected_at', sortDir, 'NULLS LAST')
        .addOrderBy('dc.created_at', 'DESC')
        .skip(skip)
        .take(limit);
    } else {
      qb.orderBy('dc.detected_at', 'DESC')
        .addOrderBy('dc.created_at', 'DESC')
        .skip(skip)
        .take(limit);
    }

    const [items, total] = await qb.getManyAndCount();
    // AGENTS.md §2E.1: ro'yxat javobidan chuqur JSON va katta izoh maydonlarini chiqarib tashlash
    for (const item of items) {
      delete (item as Partial<DetectedCrime>).suspect_tree;
      delete (item as Partial<DetectedCrime>).officer_notes;
      delete (item as Partial<DetectedCrime>).measures;
      delete (item as Partial<DetectedCrime>).stat_flags;
    }
    const totalPages = Math.ceil(total / limit) || 1;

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

  async findOne(id: string, currentUser?: JwtAccessPayload): Promise<DetectedCrime> {
    const item = await this.repo.findOne({
      where: { id, is_deleted: false },
      relations: {
        district: { region: true },
        neighborhood: true,
        cyber_district: true,
        crime: true,
        crime_method: true,
        detection_source: true,
        investigating_organ: true,
        investigator: { investigating_organ: true },
        crime_status: true,
        application_status: true,
        detected_by: true,
        created_by: true,
        suspects: { citizen: { district: true, neighborhood: true, workplace: true } },
        evidences: { seized_from_citizen: true },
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
    if (!item) throw new NotFoundException(`Aniqlangan jinoyat (ID: ${id}) topilmadi`);

    if (isDistrictScopedRole(currentUser?.role)) {
      const user = await this.getUserWithDistricts(currentUser);
      const assigned = user?.assigned_districts?.map((d) => d.id) || [];
      assertDistrictAccess(
        assigned,
        item.district_id,
        "Siz faqat o'zingizga biriktirilgan tuman(lar) ma'lumotlarini ko'ra olasiz",
      );
    }
    return item;
  }

  async update(
    id: string,
    dto: Partial<SaveDetectedCrimeInput>,
    currentUser?: JwtAccessPayload,
  ): Promise<DetectedCrime> {
    const item = await this.findOne(id, currentUser);
    if (currentUser?.role === Role.BOSS) {
      throw new ForbiddenException("Rahbar (Boss) hisobi faqat ko'rish rejimida ishlaydi");
    }

    const responsibleBefore = await this.notificationsService.responsibleBefore(
      'DETECTED_CRIME',
      id,
    );

    if (isDistrictScopedRole(currentUser?.role) && dto.district_id !== undefined) {
      const allowed = await getAllowedDistrictIds(this.userRepo, currentUser);
      assertDistrictAccess(
        allowed,
        dto.district_id,
        "Siz jinoyat yozuvini boshqa tumanga o'tkaza olmaysiz",
      );
    }

    const { suspects, evidences, ...fields } = dto;

    // Stale relationlarni tozalash
    delete (item as unknown as Record<string, unknown>).district;
    delete (item as unknown as Record<string, unknown>).neighborhood;
    delete (item as unknown as Record<string, unknown>).cyber_district;
    delete (item as unknown as Record<string, unknown>).crime;
    delete (item as unknown as Record<string, unknown>).crime_method;
    delete (item as unknown as Record<string, unknown>).detection_source;
    delete (item as unknown as Record<string, unknown>).investigating_organ;
    delete (item as unknown as Record<string, unknown>).investigator;
    delete (item as unknown as Record<string, unknown>).crime_status;
    delete (item as unknown as Record<string, unknown>).application_status;
    delete (item as unknown as Record<string, unknown>).detected_by;
    delete (item as unknown as Record<string, unknown>).suspects;
    delete (item as unknown as Record<string, unknown>).evidences;

    if (fields.title !== undefined) {
      const nextTitle = fields.title.trim();
      if (!nextTitle) {
        throw new BadRequestException("Aniqlangan jinoyat sarlavhasi bo'sh bo'lishi mumkin emas");
      }
      item.title = nextTitle;
    }
    if (fields.case_number !== undefined) item.case_number = fields.case_number?.trim() || null;
    if (fields.external_stat_id !== undefined) {
      item.external_stat_id = fields.external_stat_id?.trim() || null;
    }
    if (fields.account_type !== undefined) {
      item.account_type = fields.account_type?.trim() || null;
    }
    if (fields.description !== undefined) {
      item.description = fields.description?.trim() || null;
      item.fabula_hash = computeFabulaHash(item.description);
    }
    if (fields.report_number !== undefined)
      item.report_number = fields.report_number?.trim() || null;
    if (fields.report_date !== undefined) {
      item.report_date = this.parseOptionalDate(fields.report_date, 'Bildirgi sanasi');
    }
    if (fields.kusp_number !== undefined) item.kusp_number = fields.kusp_number?.trim() || null;
    if (fields.detected_at !== undefined && fields.detected_at) {
      item.detected_at = this.parseOptionalDate(fields.detected_at, 'Aniqlangan sana') as Date;
    }
    if (fields.committed_at !== undefined) {
      item.committed_at = this.parseOptionalDate(fields.committed_at, 'Sodir etilgan sana');
    }
    if (fields.committed_time_note !== undefined) {
      item.committed_time_note = fields.committed_time_note?.trim() || null;
    }
    if (fields.registered_at !== undefined) {
      item.registered_at = this.parseOptionalDate(fields.registered_at, "Ro'yxatga olingan sana");
    }
    if (fields.qualification_type !== undefined)
      item.qualification_type = fields.qualification_type;
    if (fields.crime_id !== undefined) item.crime_id = fields.crime_id || null;
    if (fields.crime_part !== undefined) item.crime_part = fields.crime_part?.trim() || null;
    if (fields.crime_band !== undefined) item.crime_band = fields.crime_band?.trim() || null;
    if (fields.is_attempt_jk25 !== undefined)
      item.is_attempt_jk25 = Boolean(fields.is_attempt_jk25);
    if (fields.crime_gravity !== undefined) item.crime_gravity = fields.crime_gravity || null;
    if (fields.crime_category_label !== undefined) {
      item.crime_category_label = fields.crime_category_label?.trim() || null;
    }
    if (fields.crime_method_id !== undefined) item.crime_method_id = fields.crime_method_id || null;
    if (fields.mjtk_article !== undefined) item.mjtk_article = fields.mjtk_article?.trim() || null;
    if (fields.detection_source_id !== undefined) {
      item.detection_source_id = fields.detection_source_id || null;
    }
    if (fields.district_id !== undefined) {
      const nextDistrictId = fields.district_id || null;
      // Tuman o'zgarib, mahalla yuborilmagan bo'lsa - eski tuman mahallasi tozalanadi
      if (nextDistrictId !== (item.district_id || null) && fields.neighborhood_id === undefined) {
        item.neighborhood_id = null;
      }
      item.district_id = nextDistrictId;
    }
    if (fields.neighborhood_id !== undefined) {
      item.neighborhood_id = fields.neighborhood_id || null;
    }
    if (fields.district_id !== undefined || fields.neighborhood_id !== undefined) {
      await this.assertNeighborhoodMatchesDistrict(item.district_id || null, item.neighborhood_id);
    }
    if (fields.sector !== undefined) item.sector = fields.sector ?? null;
    if (fields.cyber_district_id !== undefined) {
      item.cyber_district_id = fields.cyber_district_id || null;
    }
    if (fields.investigating_organ_id !== undefined) {
      item.investigating_organ_id = fields.investigating_organ_id || null;
    }
    if (fields.investigator_id !== undefined) {
      item.investigator_id = fields.investigator_id || null;
    }
    if (fields.card_approval_status !== undefined) {
      item.card_approval_status = fields.card_approval_status?.trim() || null;
    }
    if (fields.investigation_result !== undefined) {
      item.investigation_result = fields.investigation_result?.trim() || null;
    }
    if (fields.is_solved !== undefined) {
      item.is_solved = fields.is_solved === null ? null : Boolean(fields.is_solved);
    }
    if (fields.stat_flags !== undefined) {
      item.stat_flags = fields.stat_flags || {};
    }
    if (fields.platform !== undefined) item.platform = fields.platform?.trim() || null;
    if (fields.channel_or_source_url !== undefined) {
      item.channel_or_source_url = fields.channel_or_source_url?.trim() || null;
    }
    if (fields.suspect_tree !== undefined) item.suspect_tree = fields.suspect_tree || [];
    if (fields.measures !== undefined)
      item.measures = Array.isArray(fields.measures) ? fields.measures : [];
    if (fields.estimated_damage !== undefined) {
      item.estimated_damage = this.parseOptionalDamage(fields.estimated_damage);
    }
    if (fields.officer_notes !== undefined)
      item.officer_notes = fields.officer_notes?.trim() || null;
    if (fields.crime_status_id !== undefined) {
      item.crime_status_id = fields.crime_status_id || null;
      const cst = item.crime_status_id
        ? await this.crimeStatusRepo.findOne({ where: { id: item.crime_status_id } })
        : null;
      item.closed_at = cst?.is_final ? item.closed_at || new Date() : null;
    }
    if (fields.decision_number !== undefined) {
      const nextDecNum = fields.decision_number?.trim() || null;
      const prevDecNum = item.decision_number?.trim() || null;
      if (prevDecNum && nextDecNum && prevDecNum.toLowerCase() !== nextDecNum.toLowerCase()) {
        const history: PreviousDecisionNumberEntry[] = Array.isArray(item.previous_decision_numbers)
          ? [...item.previous_decision_numbers]
          : [];
        if (!history.some((h) => h.number.toLowerCase() === prevDecNum.toLowerCase())) {
          history.push({
            number: prevDecNum,
            replaced_by: nextDecNum,
            replaced_at: new Date().toISOString(),
          });
        }
        item.previous_decision_numbers = history;
      }
      item.decision_number = nextDecNum;
    }
    if (fields.decision_date !== undefined) {
      item.decision_date = this.parseOptionalDate(fields.decision_date, 'Qaror sanasi');
    }
    if (fields.decision_note !== undefined)
      item.decision_note = fields.decision_note?.trim() || null;
    if (fields.detected_by_id !== undefined) {
      item.detected_by_id = fields.detected_by_id || null;
    }

    // findOne() transfers/damages relationlarini ham yuklaydi. Ular save() orqali emas, faqat
    // syncEntityTransfersAndDamages orqali boshqariladi — aks holda TypeORM OneToMany relationni
    // qayta yozishga (FK ni nullify qilishga) urinishi mumkin.
    const rawItem = item as unknown as Record<string, unknown>;
    delete rawItem.transfers;
    delete rawItem.damages;

    try {
      await this.repo.manager.transaction(async (manager) => {
        await manager.getRepository(DetectedCrime).save(item);

        if (suspects !== undefined) {
          const record = await trackChildItems(
            manager,
            DetectedCrimeSuspect,
            { detected_crime_id: id },
            { entity_type: 'detected_crime', entity_id: id, field: 'suspects' },
            (s) => ({
              citizen_id: s.citizen_id,
              role_in_crime: s.role_in_crime,
              detention_status: s.detention_status,
              notes: s.notes,
            }),
          );
          await this.syncSuspects(id, suspects, manager);
          await record();
        }
        if (evidences !== undefined) {
          const record = await trackChildItems(
            manager,
            DetectedCrimeEvidence,
            { detected_crime_id: id },
            { entity_type: 'detected_crime', entity_id: id, field: 'evidences' },
            (e) => ({
              evidence_type: e.evidence_type,
              title: e.title,
              identifier_value: e.identifier_value,
            }),
          );
          await this.syncEvidences(id, evidences, manager);
          await record();
        }

        if (
          this.resolverService &&
          (fields.transfers !== undefined || fields.damages !== undefined)
        ) {
          await this.resolverService.syncEntityTransfersAndDamages(
            manager,
            { detectedCrimeId: id },
            {
              transfers: Array.isArray(fields.transfers) ? fields.transfers : undefined,
              damages: Array.isArray(fields.damages) ? fields.damages : undefined,
            },
          );
        }
      });
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new ConflictException(
          'Ushbu ichki kod (case_number) yoki tashqi ID bilan aniqlangan jinoyat allaqachon mavjud',
        );
      }
      throw err;
    }

    await this.intelligenceSync?.syncDetectedCrimeById(id);
    void this.notificationsService.onRecordUpdated(
      'DETECTED_CRIME',
      id,
      responsibleBefore,
      currentUser?.sub,
    );
    if (item.closed_at) {
      void this.slaQueueService.cancelForDetectedCrime(
        id,
        item.deadline_at ? new Date(item.deadline_at).getTime() : undefined,
      );
    } else if (item.deadline_at) {
      void this.slaQueueService.scheduleForDetectedCrime(id);
    }

    return this.findOne(id, currentUser);
  }

  async extendDeadline(
    id: string,
    dto: {
      new_deadline_at?: string;
      extend_days?: number;
      reason: string;
      prosecutor_approval_number?: string;
    },
    currentUser?: JwtAccessPayload,
  ): Promise<DetectedCrime> {
    const item = await this.findOne(id, currentUser);
    if (currentUser?.role === Role.BOSS) {
      throw new ForbiddenException("Rahbar (Boss) hisobi faqat ko'rish rejimida ishlaydi");
    }
    if (!dto.reason?.trim()) {
      throw new BadRequestException('Uzaytirish sababi kiritilishi shart');
    }

    const base = item.detected_at || item.created_at || new Date();
    const prevDeadlineMs = item.deadline_at ? new Date(item.deadline_at).getTime() : undefined;
    const days = Math.max(1, Math.min(365, Number(dto.extend_days) || 30));

    let newDeadline: Date;
    if (dto.new_deadline_at) {
      newDeadline = new Date(dto.new_deadline_at);
      if (Number.isNaN(newDeadline.getTime())) {
        throw new BadRequestException("Yangi muddat sanasi noto'g'ri");
      }
    } else {
      const candidateFromBase = new Date(new Date(base).getTime() + days * 24 * 60 * 60 * 1000);
      if (
        prevDeadlineMs !== undefined &&
        (candidateFromBase.getTime() <= prevDeadlineMs || candidateFromBase.getTime() <= Date.now())
      ) {
        const anchorMs = Math.max(prevDeadlineMs, Date.now());
        newDeadline = new Date(anchorMs + days * 24 * 60 * 60 * 1000);
      } else {
        newDeadline = candidateFromBase;
      }
    }

    const extStatus = await this.statusRepo.findOne({
      where: [{ code: 'MUDDATI_UZAYTIRILGAN' }, { category: ApplicationStatusCategory.EXTENDED }],
    });

    await captureDirectWrite(this.repo.manager, DetectedCrime, { id }, () =>
      this.repo.update(id, {
        deadline_at: newDeadline,
        extended_until: newDeadline,
        sla_days: days,
        extension_reason: dto.reason.trim(),
        prosecutor_approval_number: dto.prosecutor_approval_number?.trim() || null,
        ...(extStatus ? { status_id: extStatus.id } : {}),
      }),
    );

    const updated = await this.findOne(id, currentUser);
    if (prevDeadlineMs !== undefined) {
      void this.slaQueueService.scheduleForDetectedCrime(id, undefined, undefined, prevDeadlineMs);
    } else {
      void this.slaQueueService.scheduleForDetectedCrime(id);
    }
    void this.notificationsService.onDetectedCrimeDeadlineExtended(
      updated,
      newDeadline,
      dto.reason.trim(),
      currentUser?.sub,
    );
    return updated;
  }

  async remove(id: string, currentUser?: JwtAccessPayload) {
    const item = await this.findOne(id, currentUser);
    if (currentUser?.role === Role.BOSS || currentUser?.role === Role.USER) {
      throw new ForbiddenException("Rahbar (Boss) hisobi faqat ko'rish rejimida ishlaydi");
    }
    const actorUser = await this.getUserWithDistricts(currentUser);
    if (currentUser && currentUser.role !== Role.SUPER_ADMIN && currentUser.role !== Role.ADMIN) {
      const ownsRecord =
        Boolean(actorUser?.id) &&
        (item.created_by_id === actorUser!.id || item.detected_by_id === actorUser!.id);
      if (!ownsRecord) {
        throw new ForbiddenException("Faqat o'zingiz kiritgan aniqlangan jinoyatni o'chira olasiz");
      }
    }
    await this.repo.update(item.id, {
      is_deleted: true,
      deleted_at: new Date(),
      deleted_by_id: actorUser?.id || null,
    });
    await recordSoftDeleteBatch(this.repo.manager, 'detected_crime', [
      { id: item.id, summary: item.case_number ?? item.title },
    ]);
    void this.slaQueueService.cancelForDetectedCrime(
      item.id,
      item.deadline_at ? new Date(item.deadline_at).getTime() : undefined,
    );
    return { success: true, message: "Aniqlangan jinoyat o'chirildi" };
  }

  private async resolveBulkDetectedCrimeIds(
    payload: {
      mode?: 'ids' | 'filter';
      ids?: string[];
      excluded_ids?: string[];
      filters?: Record<string, string | undefined>;
    },
    currentUser?: JwtAccessPayload,
  ): Promise<Array<{ id: string; created_by_id: string | null; detected_by_id: string | null }>> {
    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    if (allowedDistrictIds !== null && allowedDistrictIds.length === 0) {
      return [];
    }

    const mode = payload.mode || 'ids';
    if (mode === 'filter') {
      const qb = this.repo
        .createQueryBuilder('dc')
        .leftJoin('dc.district', 'district')
        .leftJoin('dc.neighborhood', 'neighborhood')
        .leftJoin('dc.crime', 'crime')
        .leftJoin('dc.detection_source', 'source')
        .leftJoin('dc.crime_status', 'cst')
        .leftJoin('dc.application_status', 'st')
        .leftJoin('dc.investigating_organ', 'organ')
        .leftJoin('dc.investigator', 'investigator')
        .leftJoin('dc.suspects', 'suspects')
        .leftJoin('suspects.citizen', 'suspect_citizen')
        .select('dc.id', 'id')
        .addSelect('dc.created_by_id', 'created_by_id')
        .addSelect('dc.detected_by_id', 'detected_by_id')
        .where('dc.is_deleted = false');

      this.applyDetectedCrimeFilters(qb, payload.filters || {}, allowedDistrictIds);
      await this.applyMineFilter(qb, payload.filters?.mine, currentUser);

      const excluded = Array.from(new Set((payload.excluded_ids || []).filter(Boolean)));
      if (excluded.length > 0) {
        qb.andWhere('dc.id NOT IN (:...excludedIds)', { excludedIds: excluded });
      }

      const raw = await qb.getRawMany<{
        id: string;
        created_by_id: string | null;
        detected_by_id: string | null;
      }>();
      const dedup = new Map<
        string,
        { id: string; created_by_id: string | null; detected_by_id: string | null }
      >();
      for (const r of raw) dedup.set(r.id, r);
      return Array.from(dedup.values());
    }

    const uniqueIds = Array.from(new Set((payload.ids || []).filter(Boolean)));
    if (uniqueIds.length === 0) {
      throw new BadRequestException('Kamida 1 ta aniqlangan jinoyat tanlanishi shart');
    }

    const rows = await this.repo.find({
      where: { id: In(uniqueIds), is_deleted: false },
      select: { id: true, district_id: true, created_by_id: true, detected_by_id: true },
    });

    if (allowedDistrictIds !== null) {
      for (const r of rows) {
        assertDistrictAccess(
          allowedDistrictIds,
          r.district_id,
          "Siz faqat o'zingizga biriktirilgan tuman(lar) ma'lumotlarini boshqara olasiz",
        );
      }
    }

    return rows.map((r) => ({
      id: r.id,
      created_by_id: r.created_by_id,
      detected_by_id: r.detected_by_id,
    }));
  }

  async bulkRemove(
    payload: {
      mode?: 'ids' | 'filter';
      ids?: string[];
      excluded_ids?: string[];
      filters?: Record<string, string | undefined>;
    },
    currentUser?: JwtAccessPayload,
  ): Promise<{ success: boolean; affected: number }> {
    if (currentUser?.role === Role.BOSS || currentUser?.role === Role.USER) {
      throw new ForbiddenException("Rahbar (Boss) hisobi faqat ko'rish rejimida ishlaydi");
    }

    const actorUser = await this.getUserWithDistricts(currentUser);
    let targets = await this.resolveBulkDetectedCrimeIds(payload, currentUser);

    if (currentUser && currentUser.role !== Role.SUPER_ADMIN && currentUser.role !== Role.ADMIN) {
      const actorId = actorUser?.id;
      targets = targets.filter(
        (t) => Boolean(actorId) && (t.created_by_id === actorId || t.detected_by_id === actorId),
      );
      if (targets.length === 0) {
        throw new ForbiddenException(
          "Faqat o'zingiz kiritgan aniqlangan jinoyatlarni o'chira olasiz",
        );
      }
    }

    if (targets.length === 0) {
      return { success: true, affected: 0 };
    }

    const now = new Date();
    const targetIds = targets.map((t) => t.id);
    const CHUNK = 1000;
    for (let i = 0; i < targetIds.length; i += CHUNK) {
      const chunk = targetIds.slice(i, i + CHUNK);
      await this.repo
        .createQueryBuilder()
        .update(DetectedCrime)
        .set({
          is_deleted: true,
          deleted_at: now,
          deleted_by_id: actorUser?.id || null,
        })
        .where('id IN (:...chunk)', { chunk })
        .execute();
    }
    // QueryBuilder subscriberni chetlab o'tadi: har bir yozuvga alohida SOFT_DELETE
    await recordSoftDeleteBatch(
      this.repo.manager,
      'detected_crime',
      targetIds.map((id) => ({ id })),
    );

    return { success: true, affected: targetIds.length };
  }

  async bulkUpdateSolved(
    payload: {
      mode?: 'ids' | 'filter';
      ids?: string[];
      excluded_ids?: string[];
      filters?: Record<string, string | undefined>;
    },
    isSolved: boolean,
    currentUser?: JwtAccessPayload,
  ): Promise<{ success: boolean; affected: number }> {
    if (currentUser?.role === Role.BOSS || currentUser?.role === Role.USER) {
      throw new ForbiddenException("Rahbar (Boss) hisobi faqat ko'rish rejimida ishlaydi");
    }

    const targets = await this.resolveBulkDetectedCrimeIds(payload, currentUser);
    if (targets.length === 0) {
      return { success: true, affected: 0 };
    }

    const targetIds = targets.map((t) => t.id);
    const CHUNK = 1000;
    for (let i = 0; i < targetIds.length; i += CHUNK) {
      const chunk = targetIds.slice(i, i + CHUNK);
      await captureDirectWrite(this.repo.manager, DetectedCrime, { id: In(chunk) }, () =>
        this.repo
          .createQueryBuilder()
          .update(DetectedCrime)
          .set({ is_solved: Boolean(isSolved) })
          .where('id IN (:...chunk)', { chunk })
          .execute(),
      );
    }

    return { success: true, affected: targetIds.length };
  }

  async getStats(currentUser?: JwtAccessPayload, filters: DetectedCrimeStatsFilters = {}) {
    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    if (allowedDistrictIds !== null && allowedDistrictIds.length === 0) {
      return {
        total: 0,
        criminalCount: 0,
        adminCount: 0,
        preInvCount: 0,
        finalCount: 0,
        inProgressCount: 0,
        overdueCount: 0,
        solvedCount: 0,
        unsolvedCount: 0,
      };
    }

    // Ro'yxat (findAll) bilan bir xil filtr quruvchi: statistika kartalari filtrlangan ro'yxatga mos keladi
    const qb = this.repo
      .createQueryBuilder('dc')
      .leftJoin('dc.crime_status', 'cst')
      .leftJoin('dc.neighborhood', 'neighborhood')
      .leftJoin('dc.investigating_organ', 'organ')
      .leftJoin('dc.investigator', 'investigator')
      .where('dc.is_deleted = false');

    this.applyDetectedCrimeFilters(
      qb,
      { ...filters, crime_status_id: filters.crime_status_id || filters.status_id },
      allowedDistrictIds,
    );
    await this.applyMineFilter(qb, filters.mine, currentUser);

    const raw = await qb
      .select('COUNT(dc.id)::int', 'total')
      .addSelect(`COUNT(dc.id) FILTER (WHERE dc.qualification_type = :qCrim)::int`, 'criminalCount')
      .addSelect(`COUNT(dc.id) FILTER (WHERE dc.qualification_type = :qAdm)::int`, 'adminCount')
      .addSelect(
        `COUNT(dc.id) FILTER (WHERE dc.qualification_type NOT IN (:qCrim, :qAdm) OR dc.qualification_type IS NULL)::int`,
        'preInvCount',
      )
      .addSelect(`COUNT(dc.id) FILTER (WHERE cst.is_final = true)::int`, 'finalCount')
      .addSelect(
        `COUNT(dc.id) FILTER (WHERE dc.deadline_at IS NOT NULL AND dc.deadline_at < NOW() AND dc.closed_at IS NULL AND COALESCE(cst.is_final, false) = false)::int`,
        'overdueCount',
      )
      .addSelect(`COUNT(dc.id) FILTER (WHERE dc.is_solved = true)::int`, 'solvedCount')
      .addSelect(`COUNT(dc.id) FILTER (WHERE dc.is_solved = false)::int`, 'unsolvedCount')
      .setParameters({
        qCrim: DetectedCrimeQualification.CRIMINAL,
        qAdm: DetectedCrimeQualification.ADMINISTRATIVE,
      })
      .getRawOne<{
        total?: string | number;
        criminalCount?: string | number;
        adminCount?: string | number;
        preInvCount?: string | number;
        finalCount?: string | number;
        overdueCount?: string | number;
        solvedCount?: string | number;
        unsolvedCount?: string | number;
      }>();

    const total = Number(raw?.total || 0);
    const finalCount = Number(raw?.finalCount || 0);

    return {
      total,
      criminalCount: Number(raw?.criminalCount || 0),
      adminCount: Number(raw?.adminCount || 0),
      preInvCount: Number(raw?.preInvCount || 0),
      finalCount,
      inProgressCount: Math.max(0, total - finalCount),
      overdueCount: Number(raw?.overdueCount || 0),
      solvedCount: Number(raw?.solvedCount || 0),
      unsolvedCount: Number(raw?.unsolvedCount || 0),
    };
  }

  async getMapStats(
    params: { period?: string; startDate?: string; endDate?: string; crimeMethodId?: string },
    currentUser?: JwtAccessPayload,
  ) {
    let assignedDistrictIds: string[] | null = null;
    if (isDistrictScopedRole(currentUser?.role)) {
      const user = await this.getUserWithDistricts(currentUser);
      assignedDistrictIds = user?.assigned_districts?.map((d) => d.id) || [];
    }

    const period = params.period || 'month';
    const normalizedMethodId = params.crimeMethodId?.trim() || undefined;
    const nextParams = { ...params, crimeMethodId: normalizedMethodId };
    if (!this.statsCache) {
      return this.computeMapStats(nextParams, assignedDistrictIds);
    }
    return this.statsCache.getOrCompute({
      domains: ['detected_crimes'],
      endpoint: 'dc-map-stats',
      scopeKey: this.statsCache.buildScopeKey(assignedDistrictIds),
      params: {
        period,
        startDate: params.startDate || null,
        endDate: params.endDate || null,
        crimeMethodId: normalizedMethodId || null,
      },
      includeDayBucket: period !== 'custom',
      compute: () => this.computeMapStats(nextParams, assignedDistrictIds),
    });
  }

  private async computeMapStats(
    params: { period?: string; startDate?: string; endDate?: string; crimeMethodId?: string },
    assignedDistrictIds: string[] | null,
  ) {
    const qb = this.repo
      .createQueryBuilder('dc')
      .leftJoin('dc.district', 'district')
      .leftJoin('dc.crime', 'crime')
      .leftJoin('dc.neighborhood', 'crime_neighborhood')
      .leftJoin('dc.suspects', 'suspects')
      .leftJoin('suspects.citizen', 'citizen')
      .leftJoin('citizen.neighborhood', 'neighborhood')
      .leftJoin('citizen.district', 'citizen_district')
      .select([
        'dc.id',
        'dc.district_id',
        'dc.neighborhood_id',
        'dc.estimated_damage',
        'dc.crime_method_id',
        'district.id',
        'district.name',
        'crime.id',
        'crime.article',
        'crime.title',
        'crime_neighborhood.id',
        'crime_neighborhood.name',
        'crime_neighborhood.district_id',
        'crime_neighborhood.latitude',
        'crime_neighborhood.longitude',
        'suspects.id',
        'citizen.id',
        'citizen.district_id',
        'neighborhood.id',
        'neighborhood.name',
        'neighborhood.district_id',
        'neighborhood.latitude',
        'neighborhood.longitude',
        'citizen_district.id',
        'citizen_district.name',
      ])
      .where('dc.is_deleted = false');

    if (assignedDistrictIds !== null) {
      if (assignedDistrictIds.length > 0) {
        qb.andWhere('dc.district_id IN (:...assigned)', { assigned: assignedDistrictIds });
      } else {
        qb.andWhere('1 = 0');
      }
    }

    if (params.crimeMethodId) {
      qb.andWhere('dc.crime_method_id = :crimeMethodId', {
        crimeMethodId: params.crimeMethodId,
      });
    }

    // Toshkent kalendari bo'yicha chegaralar (UTC server TZ ga bog'liq emas)
    const periodRange = resolveTashkentRange(params.period, params.startDate, params.endDate);
    const fromDate: Date | null = periodRange?.start ?? null;
    const toDate: Date | null = periodRange?.end ?? null;
    if (fromDate) qb.andWhere('dc.detected_at >= :fromDate', { fromDate });
    if (toDate) qb.andWhere('dc.detected_at <= :toDate', { toDate });

    const items = await qb.getMany();
    const allDistrictsRaw = await this.districtRepo.find({
      relations: { region: true },
      order: { name: 'ASC' },
    });
    const allDistricts = allDistrictsRaw.filter(
      (d) => !d.region || d.region.code === 'QASHQADARYO',
    );
    const scopedDistricts =
      assignedDistrictIds !== null
        ? allDistricts.filter((d) => assignedDistrictIds.includes(d.id))
        : allDistricts;

    const districtMap = new Map<
      string,
      {
        id: string;
        name: string;
        region_id: string | null;
        latitude: number | null;
        longitude: number | null;
        population: number | null;
        count: number;
        totalLoss: number;
        crimeBreakdown: CrimeCategoryBreakdown;
        crimeLoss: CrimeCategoryBreakdown;
        methodCounts: Record<string, number>;
      }
    >();
    for (const d of scopedDistricts) {
      districtMap.set(d.id, {
        id: d.id,
        name: d.name || '',
        region_id: d.region_id ?? null,
        latitude: d.latitude ?? null,
        longitude: d.longitude ?? null,
        population: d.population ?? null,
        count: 0,
        totalLoss: 0,
        crimeBreakdown: createEmptyCrimeBreakdown(),
        crimeLoss: createEmptyCrimeBreakdown(),
        methodCounts: {},
      });
    }

    const neighborhoodMap = new Map<
      string,
      {
        id: string;
        name: string;
        district_id: string;
        district_name: string | null;
        latitude: number | null;
        longitude: number | null;
        count: number;
        totalLoss: number;
        crimeBreakdown: CrimeCategoryBreakdown;
        crimeLoss: CrimeCategoryBreakdown;
      }
    >();

    // Mahalla tumani nomi: mahallaning o'z tumanidan (jinoyat tumani bilan farq qilishi mumkin)
    const districtNameById = new Map<string, string>();
    for (const d of allDistrictsRaw) {
      if (d.name) districtNameById.set(d.id, d.name);
    }

    let totalDamage = 0;
    let unassignedCount = 0;
    for (const dc of items) {
      const dmg = Number(dc.estimated_damage) || 0;
      totalDamage += dmg;
      if (!dc.district_id || !districtMap.has(dc.district_id)) unassignedCount++;
      const crimeCategory = classifyCrimeCategory(dc.crime?.article, dc.crime?.title);

      if (dc.district_id && districtMap.has(dc.district_id)) {
        const entry = districtMap.get(dc.district_id)!;
        entry.count += 1;
        entry.totalLoss += dmg;
        entry.crimeBreakdown[crimeCategory] += 1;
        entry.crimeLoss[crimeCategory] += dmg;
        if (dc.crime_method_id) {
          const mKey = `${crimeCategory}:${dc.crime_method_id}`;
          entry.methodCounts[mKey] = (entry.methodCounts[mKey] || 0) + 1;
        }
      }

      // 1-ustuvorlik: Jinoyatning o'z mahallasi (neighborhood_id)
      if (dc.neighborhood) {
        const n = dc.neighborhood;
        const existing = neighborhoodMap.get(n.id) || {
          id: n.id,
          name: n.name,
          district_id: n.district_id || dc.district_id || '',
          district_name:
            (n.district_id ? districtNameById.get(n.district_id) : null) ||
            dc.district?.name ||
            null,
          latitude: n.latitude ?? null,
          longitude: n.longitude ?? null,
          count: 0,
          totalLoss: 0,
          crimeBreakdown: createEmptyCrimeBreakdown(),
          crimeLoss: createEmptyCrimeBreakdown(),
        };
        existing.count += 1;
        existing.totalLoss += dmg;
        existing.crimeBreakdown[crimeCategory] += 1;
        existing.crimeLoss[crimeCategory] += dmg;
        neighborhoodMap.set(n.id, existing);
      } else {
        // 2-ustuvorlik (zaxira): Gumonlanuvchilarning yashash mahallasi
        const countedNeighborhoods = new Set<string>();
        for (const s of dc.suspects || []) {
          const n = s.citizen?.neighborhood;
          if (!n || countedNeighborhoods.has(n.id)) continue;
          countedNeighborhoods.add(n.id);
          const existing = neighborhoodMap.get(n.id) || {
            id: n.id,
            name: n.name,
            district_id: n.district_id || s.citizen?.district_id || dc.district_id || '',
            district_name:
              (n.district_id ? districtNameById.get(n.district_id) : null) ||
              s.citizen?.district?.name ||
              dc.district?.name ||
              null,
            latitude: n.latitude ?? null,
            longitude: n.longitude ?? null,
            count: 0,
            totalLoss: 0,
            crimeBreakdown: createEmptyCrimeBreakdown(),
            crimeLoss: createEmptyCrimeBreakdown(),
          };
          existing.count += 1;
          existing.totalLoss += dmg;
          existing.crimeBreakdown[crimeCategory] += 1;
          existing.crimeLoss[crimeCategory] += dmg;
          neighborhoodMap.set(n.id, existing);
        }
      }
    }

    const total = items.length;
    const byDistrict = Array.from(districtMap.values())
      .sort((a, b) => b.count - a.count)
      .map((d) => ({
        ...d,
        percent: total > 0 ? Math.round((d.count / total) * 100) : 0,
      }));

    const byNeighborhood = Array.from(neighborhoodMap.values())
      .sort((a, b) => b.count - a.count)
      .map((n) => ({
        ...n,
        percent: total > 0 ? Math.round((n.count / total) * 100) : 0,
      }));

    return {
      total,
      totalDamage,
      unassignedCount,
      byDistrict,
      byNeighborhood,
    };
  }

  async getNeighborhoodCrimes(
    neighborhoodId: string,
    params: {
      period?: string;
      startDate?: string;
      endDate?: string;
      crimeCategory?: string;
      crimeMethodId?: string;
    } = {},
    currentUser?: JwtAccessPayload,
  ) {
    const qb = this.repo
      .createQueryBuilder('dc')
      .leftJoin('dc.crime', 'crime')
      .leftJoin('dc.crime_status', 'crime_status')
      .leftJoin('dc.application_status', 'application_status')
      .leftJoin('dc.suspects', 'suspects')
      .leftJoin('suspects.citizen', 'citizen')
      .select([
        'dc.id',
        'dc.case_number',
        'dc.title',
        'dc.estimated_damage',
        'dc.detected_at',
        'dc.neighborhood_id',
        'dc.is_solved',
        'crime.id',
        'crime.article',
        'crime.title',
        'crime_status.id',
        'crime_status.name',
        'crime_status.color',
        'application_status.id',
        'application_status.name',
        'application_status.color',
        'suspects.id',
        'citizen.id',
        'citizen.full_name',
        'citizen.neighborhood_id',
      ])
      .where('dc.is_deleted = false')
      .andWhere(
        '(dc.neighborhood_id = :neighborhoodId OR (dc.neighborhood_id IS NULL AND citizen.neighborhood_id = :neighborhoodId))',
        { neighborhoodId },
      )
      .orderBy('dc.detected_at', 'DESC')
      .addOrderBy('dc.id', 'ASC');

    const categoryFilter =
      params.crimeCategory === 'fraud' ||
      params.crimeCategory === 'theft' ||
      params.crimeCategory === 'other'
        ? params.crimeCategory
        : null;
    // Kategoriya filtri JS da qo'llanadi: LIMIT faqat filtrsiz holatda SQL da, aks holda filtrdan keyin kesiladi
    if (!categoryFilter) qb.take(250);

    if (isDistrictScopedRole(currentUser?.role)) {
      const user = await this.getUserWithDistricts(currentUser);
      const assignedDistrictIds = user?.assigned_districts?.map((d) => d.id) || [];
      if (assignedDistrictIds.length > 0) {
        qb.andWhere('dc.district_id IN (:...assigned)', { assigned: assignedDistrictIds });
      } else {
        return [];
      }
    }

    if (params.crimeMethodId) {
      qb.andWhere('dc.crime_method_id = :crimeMethodId', {
        crimeMethodId: params.crimeMethodId,
      });
    }

    // Toshkent kalendari bo'yicha chegaralar (UTC server TZ ga bog'liq emas)
    const periodRange = resolveTashkentRange(params.period, params.startDate, params.endDate);
    const fromDate: Date | null = periodRange?.start ?? null;
    const toDate: Date | null = periodRange?.end ?? null;
    if (fromDate) qb.andWhere('dc.detected_at >= :fromDate', { fromDate });
    if (toDate) qb.andWhere('dc.detected_at <= :toDate', { toDate });

    const items = await qb.getMany();

    const filtered = categoryFilter
      ? items
          .filter(
            (dc) => classifyCrimeCategory(dc.crime?.article, dc.crime?.title) === categoryFilter,
          )
          .slice(0, 250)
      : items;

    return filtered.map((dc) => {
      const suspectNames = (dc.suspects || [])
        .map((s) => s.citizen?.full_name?.trim())
        .filter((n): n is string => Boolean(n));
      return {
        id: dc.id,
        case_number: dc.case_number || null,
        title: dc.title || null,
        suspect_name: suspectNames[0] || null,
        crime_article: dc.crime?.article || null,
        crime_title: dc.crime?.title || null,
        amount: Number(dc.estimated_damage) || 0,
        date: dc.detected_at ? dc.detected_at.toISOString() : null,
        status_name: dc.crime_status?.name || dc.application_status?.name || null,
        status_color: dc.crime_status?.color || dc.application_status?.color || null,
        is_solved: Boolean(dc.is_solved),
      };
    });
  }

  async exportExcel(
    params: Parameters<DetectedCrimesService['findAll']>[0],
    res: Response,
    currentUser?: JwtAccessPayload,
  ): Promise<void> {
    const qb = this.repo
      .createQueryBuilder('dc')
      .leftJoinAndSelect('dc.district', 'district')
      .leftJoinAndSelect('dc.neighborhood', 'neighborhood')
      .leftJoinAndSelect('dc.crime', 'crime')
      .leftJoinAndSelect('dc.crime_method', 'crime_method')
      .leftJoinAndSelect('dc.detection_source', 'source')
      .leftJoinAndSelect('dc.investigating_organ', 'organ')
      .leftJoinAndSelect('dc.investigator', 'investigator')
      .leftJoinAndSelect('dc.crime_status', 'cst')
      .leftJoinAndSelect('dc.application_status', 'st')
      .leftJoinAndSelect('dc.suspects', 'suspects')
      .leftJoinAndSelect('suspects.citizen', 'suspect_citizen')
      .leftJoinAndSelect('suspect_citizen.district', 'suspect_district')
      .leftJoinAndSelect('suspect_citizen.neighborhood', 'suspect_neighborhood')
      .leftJoinAndSelect('suspect_citizen.occupation', 'suspect_occupation')
      .leftJoinAndSelect('suspect_citizen.workplace', 'suspect_workplace')
      .leftJoinAndSelect('dc.evidences', 'evidences')
      .where('dc.is_deleted = false');

    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    this.applyDetectedCrimeFilters(qb, params, allowedDistrictIds);
    await this.applyMineFilter(qb, params.mine, currentUser);

    const sortDir: 'ASC' | 'DESC' =
      params.sort_order?.trim().toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
    const items = await qb
      .orderBy('dc.detected_at', params.sort_by === 'detected_at' ? sortDir : 'DESC')
      .take(5000)
      .getMany();

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'E-cyber';
    workbook.created = new Date();

    const styleHeader = (row: ExcelJS.Row) => {
      row.height = 28;
      row.eachCell((cell) => {
        cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: '000000' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'F1F5F9' } };
        cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
        cell.border = {
          top: { style: 'thin', color: { argb: '94A3B8' } },
          left: { style: 'thin', color: { argb: 'CBD5E1' } },
          bottom: { style: 'medium', color: { argb: '000000' } },
          right: { style: 'thin', color: { argb: 'CBD5E1' } },
        };
      });
    };

    const styleData = (row: ExcelJS.Row) => {
      row.height = 22;
      row.eachCell({ includeEmpty: true }, (cell) => {
        cell.font = { name: 'Calibri', size: 9.5, color: { argb: '000000' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF' } };
        cell.alignment = { vertical: 'middle', horizontal: 'left' };
        cell.border = {
          top: { style: 'thin', color: { argb: 'E2E8F0' } },
          left: { style: 'thin', color: { argb: 'E2E8F0' } },
          bottom: { style: 'thin', color: { argb: 'E2E8F0' } },
          right: { style: 'thin', color: { argb: 'E2E8F0' } },
        };
      });
    };

    const styleTotal = (row: ExcelJS.Row) => {
      row.height = 25;
      row.eachCell({ includeEmpty: true }, (cell) => {
        cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: '000000' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'F8FAFC' } };
        cell.border = {
          top: { style: 'thin', color: { argb: '000000' } },
          bottom: { style: 'double', color: { argb: '000000' } },
          left: { style: 'thin', color: { argb: 'CBD5E1' } },
          right: { style: 'thin', color: { argb: 'CBD5E1' } },
        };
      });
    };

    const qualMap: Record<string, string> = {
      CRIMINAL: 'Jinoyat (JK)',
      ADMINISTRATIVE: "Ma'muriy (MJTK)",
      PRE_INVESTIGATION: 'Tekshiruvda',
    };

    const roleMap: Record<string, string> = {
      TASHKILOTCHI: 'Tashkilotchi',
      ADMIN: 'Admin / Boshqaruvchi',
      IJROCHI: 'Ijrochi',
      VOSITACHI: 'Vositachi',
      KARTA_EGASI: 'Karta egasi (Dropper)',
      BOSHQA: 'Boshqa',
    };

    const detentionMap: Record<string, string> = {
      USHLANGAN: 'Ushlangan (Qamoqda)',
      QIDIRUVDA: 'Qidiruvda',
      TILXATDA: 'Tilxat bilan ozodlikda',
      OZODLIKDA: 'Ozodlikda',
      ANIQLANMOQDA: 'Aniqlanmoqda',
    };

    const evidenceTypeMap: Record<string, string> = {
      PHONE: 'Mobil telefon',
      LAPTOP_PC: 'Kompyuter / Noutbuk',
      SIM_CARD: 'SIM-karta',
      STORAGE_MEDIA: 'Fleshka / Xotira qurilmasi',
      CRYPTO_WALLET: 'Kripto-hamyon',
      BANK_CARD: 'Plastik karta',
      SCREENSHOT_VIDEO: 'Skrinshot / Video yozuv',
      DOCUMENT: 'Hujjat / Kvitansiya',
      CASH: 'Naqd pul mablag‘i',
      OTHER: 'Boshqa dalil',
    };

    // 1-SHEET: Aniqlangan jinoyatlar
    const ws1 = workbook.addWorksheet('Aniqlangan jinoyatlar', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    ws1.columns = [
      { header: '№', key: 'idx', width: 6 },
      { header: 'Ichki kod', key: 'case_number', width: 16 },
      { header: 'Stat ID', key: 'stat_id', width: 14 },
      { header: 'JI / Qaror raqami', key: 'ji_number', width: 18 },
      { header: 'Avvalgi JI raqamlari', key: 'prev_ji', width: 20 },
      { header: 'Sodir etilgan sana/soat', key: 'committed_at', width: 20 },
      { header: 'Aniqlangan / Qo‘zg‘atilgan sana', key: 'detected_at', width: 16 },
      { header: 'Sarlavha', key: 'title', width: 34 },
      { header: 'Malaka (JK/MJTK)', key: 'qualification', width: 18 },
      { header: 'Modda / Qism / Band', key: 'article', width: 24 },
      { header: "Og'irlik darajasi", key: 'gravity', width: 18 },
      { header: 'Tuman', key: 'district', width: 18 },
      { header: 'Mahalla', key: 'neighborhood', width: 22 },
      { header: 'Sektor', key: 'sector', width: 10 },
      { header: 'Tergov organi', key: 'organ', width: 30 },
      { header: 'Tergovchi / Surishtiruvchi', key: 'investigator', width: 28 },
      { header: 'Fosh etilganmi', key: 'is_solved', width: 15 },
      { header: 'Kartochka statusi', key: 'card_status', width: 20 },
      { header: 'Aniqlash usuli', key: 'source', width: 24 },
      { header: 'Platforma / Manzil', key: 'platform', width: 26 },
      { header: 'Gumonlanuvchilar', key: 'suspects_count', width: 16 },
      { header: 'Ashyoviy dalillar', key: 'evidences_count', width: 16 },
      { header: 'Zarar / Aylanma (UZS)', key: 'damage', width: 22 },
      { header: 'Holati', key: 'status', width: 24 },
      { header: "Ko'rilgan choralar", key: 'measures', width: 34 },
      { header: 'Fabula', key: 'description', width: 48 },
    ];
    styleHeader(ws1.getRow(1));
    ws1.autoFilter = { from: 'A1', to: 'Z1' };

    items.forEach((item, idx) => {
      const measuresStr =
        Array.isArray(item.measures) && item.measures.length > 0
          ? item.measures.map((m) => `${m.title}${m.date ? ` (${m.date})` : ''}`).join('; ')
          : '—';
      const prevJiStr =
        Array.isArray(item.previous_decision_numbers) && item.previous_decision_numbers.length > 0
          ? item.previous_decision_numbers.map((p) => p.number).join(', ')
          : '—';
      const committedDateStr = item.committed_at ? toTashkentYmd(new Date(item.committed_at)) : '';
      const committedStr =
        [committedDateStr, item.committed_time_note].filter(Boolean).join(' ') || '—';
      const invStr = item.investigator
        ? [item.investigator.position, item.investigator.full_name].filter(Boolean).join(' ')
        : '—';
      const gravityStr = item.crime_gravity
        ? GRAVITY_LABELS[item.crime_gravity] || item.crime_gravity
        : item.crime?.gravity
          ? GRAVITY_LABELS[item.crime.gravity] || item.crime.gravity
          : '—';
      const solvedStr = item.is_solved === true ? 'Ha' : item.is_solved === false ? "Yo'q" : '—';

      const row = ws1.addRow(
        sanitizeExcelRow({
          idx: idx + 1,
          case_number: item.case_number || '—',
          stat_id: item.external_stat_id || '—',
          ji_number: item.decision_number || '—',
          prev_ji: prevJiStr,
          committed_at: committedStr,
          detected_at: item.detected_at ? toTashkentYmd(new Date(item.detected_at)) : '—',
          title: item.title,
          qualification: qualMap[item.qualification_type] || item.qualification_type,
          article: formatCrimeQualificationLabel(item) || '—',
          gravity: gravityStr,
          district: item.district?.name || '—',
          neighborhood: item.neighborhood?.name || '—',
          sector: item.sector ?? item.neighborhood?.sector ?? '—',
          organ: item.investigating_organ?.name || '—',
          investigator: invStr,
          is_solved: solvedStr,
          card_status: item.card_approval_status || '—',
          source: item.detection_source?.name || '—',
          platform: [item.platform, item.channel_or_source_url].filter(Boolean).join(' — ') || '—',
          suspects_count: item.suspects?.length || 0,
          evidences_count: item.evidences?.length || 0,
          damage: Number(item.estimated_damage) || 0,
          status: item.crime_status?.name || item.application_status?.name || 'Fosh etildi',
          measures: measuresStr,
          description: item.description || '—',
        }),
      );
      styleData(row);
      row.getCell('case_number').numFmt = '@';
      row.getCell('stat_id').numFmt = '@';
      row.getCell('ji_number').numFmt = '@';
      row.getCell('suspects_count').alignment = { horizontal: 'center', vertical: 'middle' };
      row.getCell('evidences_count').alignment = { horizontal: 'center', vertical: 'middle' };
      row.getCell('damage').numFmt = '#,##0.00';
      row.getCell('damage').alignment = { horizontal: 'right', vertical: 'middle' };
    });

    const lastRow1 = ws1.rowCount;
    if (lastRow1 >= 2) {
      const totalRow = ws1.addRow({
        platform: 'JAMI:',
        suspects_count: { formula: `SUM(U2:U${lastRow1})` },
        evidences_count: { formula: `SUM(V2:V${lastRow1})` },
        damage: { formula: `SUM(W2:W${lastRow1})` },
      });
      styleTotal(totalRow);
      totalRow.getCell('platform').alignment = { horizontal: 'right', vertical: 'middle' };
      totalRow.getCell('suspects_count').alignment = { horizontal: 'center', vertical: 'middle' };
      totalRow.getCell('evidences_count').alignment = { horizontal: 'center', vertical: 'middle' };
      totalRow.getCell('damage').numFmt = '#,##0.00';
      totalRow.getCell('damage').alignment = { horizontal: 'right', vertical: 'middle' };
    }

    // 2-SHEET: Gumonlanuvchilar
    const ws2 = workbook.addWorksheet('Gumonlanuvchilar', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    ws2.columns = [
      { header: '№', key: 'idx', width: 6 },
      { header: 'Ish kodi', key: 'case_number', width: 16 },
      { header: 'JI raqami', key: 'ji_number', width: 16 },
      { header: 'F.I.O.', key: 'name', width: 28 },
      { header: 'Pasport', key: 'passport', width: 16 },
      { header: 'Telefon', key: 'phone', width: 18 },
      { header: 'Hudud (Tuman / Mahalla)', key: 'region', width: 26 },
      { header: 'Kasbi', key: 'occupation', width: 22 },
      { header: 'Ish joyi', key: 'workplace', width: 28 },
      { header: 'Jinoyatdagi roli', key: 'role', width: 22 },
      { header: 'Ehtiyot chorasi', key: 'detention', width: 22 },
      { header: 'Takroriy shaxs', key: 'repeat', width: 16 },
      { header: 'Izoh', key: 'notes', width: 32 },
    ];
    styleHeader(ws2.getRow(1));
    ws2.autoFilter = { from: 'A1', to: 'M1' };

    let sIdx = 0;
    for (const item of items) {
      for (const s of item.suspects || []) {
        sIdx++;
        const fullName = s.citizen?.full_name?.trim() || '—';
        const regionStr =
          [s.citizen?.district?.name, s.citizen?.neighborhood?.name].filter(Boolean).join(', ') ||
          '—';
        const row = ws2.addRow(
          sanitizeExcelRow({
            idx: sIdx,
            case_number: item.case_number || '—',
            ji_number: item.decision_number || '—',
            name: fullName,
            passport: s.citizen?.passport || '—',
            phone: s.citizen?.phone_number || '—',
            region: regionStr,
            occupation: s.citizen?.occupation?.name || '—',
            workplace: s.citizen?.workplace?.name || '—',
            role: roleMap[s.role_in_crime] || s.role_in_crime,
            detention: detentionMap[s.detention_status] || s.detention_status,
            repeat: s.is_repeat_offender ? 'Ha (Takroriy)' : "Yo'q",
            notes: s.notes || '—',
          }),
        );
        styleData(row);
        row.getCell('case_number').numFmt = '@';
        row.getCell('ji_number').numFmt = '@';
        row.getCell('passport').numFmt = '@';
        row.getCell('phone').numFmt = '@';
      }
    }

    // 3-SHEET: Ashyoviy dalillar
    const ws3 = workbook.addWorksheet('Ashyoviy dalillar', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    ws3.columns = [
      { header: '№', key: 'idx', width: 6 },
      { header: 'Ish kodi', key: 'case_number', width: 16 },
      { header: 'JI raqami', key: 'ji_number', width: 16 },
      { header: 'Dalil turi', key: 'type', width: 24 },
      { header: 'Nomi', key: 'title', width: 30 },
      { header: 'IMEI / Identifikator', key: 'identifier', width: 26 },
      { header: 'Biriktirilgan fayl', key: 'file_name', width: 26 },
      { header: 'Izoh', key: 'notes', width: 32 },
    ];
    styleHeader(ws3.getRow(1));
    ws3.autoFilter = { from: 'A1', to: 'H1' };

    let eIdx = 0;
    for (const item of items) {
      for (const ev of item.evidences || []) {
        eIdx++;
        const row = ws3.addRow(
          sanitizeExcelRow({
            idx: eIdx,
            case_number: item.case_number || '—',
            ji_number: item.decision_number || '—',
            type: evidenceTypeMap[ev.evidence_type] || ev.evidence_type,
            title: ev.title,
            identifier: ev.identifier_value || '—',
            file_name: ev.file_name || '—',
            notes: ev.notes || '—',
          }),
        );
        styleData(row);
        row.getCell('case_number').numFmt = '@';
        row.getCell('ji_number').numFmt = '@';
        row.getCell('identifier').numFmt = '@';
      }
    }

    const dateStr = toTashkentYmd(new Date());
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="Aniqlangan_Jinoyatlar_${dateStr}.xlsx"`,
    );
    await workbook.xlsx.write(res);
    res.end();
  }
}

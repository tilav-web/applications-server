import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as ExcelJS from 'exceljs';
import type { Response } from 'express';
import { type EntityManager, Repository } from 'typeorm';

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
  getAllowedDistrictIds,
  isDistrictScopedRole,
} from '../../common/utils/district-scope.util';
import {
  buildDualScriptLikeParam,
  sqlDualScriptLike,
} from '../../common/utils/dual-script-search.util';
import { sanitizeExcelRow } from '../../common/utils/excel-style.util';
import { escapeLikePattern, normalizeApostrophes } from '../../common/utils/normalization.util';
import { parseUuidFilterList } from '../../common/utils/report-filter.util';
import { resolveTashkentRange, toTashkentYmd } from '../../common/utils/tashkent-date.util';
import { cyrillicToLatinNormalized } from '../../common/utils/uzbek-latin.util';
import { ApplicationsResolverService } from '../applications/applications-resolver.service';
import { Citizen } from '../applications/citizens/citizen.entity';
import { ApplicationDamage } from '../applications/damages/application-damage.entity';
import { District } from '../applications/districts/district.entity';
import {
  ApplicationStatus,
  ApplicationStatusCategory,
} from '../applications/statuses/application-status.entity';
import { Transfer } from '../applications/transfers/transfer.entity';
import { captureDirectWrite, trackChildItems } from '../audit/audit-change.capture';
import { IntelligenceSyncService } from '../intelligence/intelligence-sync.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SlaQueueService } from '../notifications/sla-queue.service';
import { StatisticsCacheService } from '../redis/statistics-cache.service';
import { ResponsibilityMatchService } from '../responsibilities/responsibility-match.service';
import { isMineFlag } from '../responsibilities/responsibility-match.util';
import { User } from '../users/user.entity';
import {
  type DetectedCrimeListItem,
  type DetectedCrimeView,
  toDetectedCrimeListItem,
  toDetectedCrimeView,
} from './detected-crime.view';
import {
  DetectedCrime,
  type DetectedCrimeMeasure,
  DetectedCrimeQualification,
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

/** Ish ochiq bo'lgan hodimga uning aniqlangan yozuvi ham ochiq (kiber hudud ham hisobda) */
const CASE_SCOPE_SQL =
  '(cc.district_id IN (:...assigned) OR cc.cyber_district_id IN (:...assigned))';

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
  investigator_id?: string;
  investigating_organ_id?: string;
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

/** Faqat aniqlangan jinoyatning o'z maydonlari: modda, hudud, fabula, zarar jinoyat ishida o'zgaradi */
export interface UpdateDetectedCrimeInput {
  report_number?: string | null;
  report_date?: string | null;
  kusp_number?: string | null;
  detected_at?: string | null;
  qualification_type?: DetectedCrimeQualification;
  mjtk_article?: string | null;
  detection_source_id?: string | null;
  channel_or_source_url?: string | null;
  crime_status_id?: string | null;
  measures?: DetectedCrimeMeasure[] | null;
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
      investigator_id?: string;
      investigating_organ_id?: string;
      date_from?: string;
      date_to?: string;
    },
    allowedDistrictIds: string[] | null,
  ): void {
    if (allowedDistrictIds !== null) {
      if (allowedDistrictIds.length > 0) {
        qb.andWhere(CASE_SCOPE_SQL, { assigned: allowedDistrictIds });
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
          dc.report_number ILIKE :q OR
          dc.kusp_number ILIKE :q OR
          dc.channel_or_source_url ILIKE :q OR
          dc.mjtk_article ILIKE :q OR
          cc.external_stat_id ILIKE :q OR
          cc.case_number ILIKE :q OR
          CAST(cc.previous_case_numbers AS TEXT) ILIKE :q OR
          cc.fabula ILIKE :rawQ OR
          cc.fabula_search_latin ILIKE :q OR
          ${sqlDualScriptLike('cc.fabula_search_latin', 'normQ')} OR
          cc.platform ILIKE :q OR
          ${sqlDualScriptLike('investigator.full_name', 'normQ')} OR
          ${sqlDualScriptLike('organ.name', 'normQ')} OR
          ${sqlDualScriptLike('neighborhood.name', 'normQ')}
        )`,
        { q, rawQ, normQ },
      );
    }

    if (params.district_id) {
      const dIds = parseUuidFilterList(params.district_id);
      if (dIds.length > 1) qb.andWhere('cc.district_id IN (:...dIds)', { dIds });
      else qb.andWhere('cc.district_id = :dId', { dId: dIds[0] || params.district_id });
    }
    if (params.neighborhood_id) {
      qb.andWhere('cc.neighborhood_id = :nId', { nId: params.neighborhood_id });
    }
    if (params.crime_id) {
      const cIds = parseUuidFilterList(params.crime_id);
      if (cIds.length > 1) qb.andWhere('cc.crime_id IN (:...cIds)', { cIds });
      else qb.andWhere('cc.crime_id = :cId', { cId: cIds[0] || params.crime_id });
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
    if (params.investigator_id) {
      qb.andWhere('cc.investigator_id = :invId', { invId: params.investigator_id });
    }
    if (params.investigating_organ_id) {
      qb.andWhere('cc.investigating_organ_id = :orgId', { orgId: params.investigating_organ_id });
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
      .innerJoinAndSelect('dc.criminal_case', 'cc')
      .leftJoinAndSelect('cc.crime', 'crime')
      .where('s.citizen_id = :citizenId', { citizenId })
      .andWhere('dc.is_deleted = false');

    if (excludeCrimeId) {
      qb.andWhere('dc.id != :excludeCrimeId', { excludeCrimeId });
    }

    if (allowedDistrictIds !== null) {
      qb.andWhere(CASE_SCOPE_SQL, { assigned: allowedDistrictIds });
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
      .innerJoinAndSelect('dc.criminal_case', 'cc')
      .leftJoinAndSelect('cc.crime', 'crime')
      .leftJoinAndSelect('cc.district', 'district')
      .leftJoinAndSelect('dc.crime_status', 'cst')
      .leftJoinAndSelect('dc.application_status', 'st')
      .leftJoinAndSelect('dc.detection_source', 'src')
      .where('s.citizen_id = :citizenId', { citizenId })
      .andWhere('dc.is_deleted = false');

    if (allowedDistrictIds !== null) {
      qb.andWhere(CASE_SCOPE_SQL, { assigned: allowedDistrictIds });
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

  private async syncSuspects(
    crimeId: string,
    suspects: NonNullable<UpdateDetectedCrimeInput['suspects']>,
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
    evidences: NonNullable<UpdateDetectedCrimeInput['evidences']>,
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
      investigator_id?: string;
      investigating_organ_id?: string;
      date_from?: string;
      date_to?: string;
      mine?: string;
      sort_by?: string;
      sort_order?: string;
    },
    currentUser?: JwtAccessPayload,
  ): Promise<PaginatedResult<DetectedCrimeListItem>> {
    const page = Math.max(1, Number(params.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(params.limit) || 15));
    const skip = (page - 1) * limit;

    const qb = this.repo
      .createQueryBuilder('dc')
      .innerJoinAndSelect('dc.criminal_case', 'cc')
      .leftJoinAndSelect('cc.district', 'district')
      .leftJoinAndSelect('cc.neighborhood', 'neighborhood')
      .leftJoinAndSelect('cc.crime', 'crime')
      .leftJoinAndSelect('dc.detection_source', 'source')
      .leftJoinAndSelect('dc.crime_status', 'cst')
      .leftJoinAndSelect('dc.application_status', 'st')
      .leftJoinAndSelect('cc.investigating_organ', 'organ')
      .leftJoinAndSelect('cc.investigator', 'investigator')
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
    const totalPages = Math.ceil(total / limit) || 1;

    return {
      items: items.map(toDetectedCrimeListItem),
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

  async findOne(id: string, currentUser?: JwtAccessPayload): Promise<DetectedCrimeView> {
    return toDetectedCrimeView(await this.loadOne(id, currentUser));
  }

  private async loadOne(id: string, currentUser?: JwtAccessPayload): Promise<DetectedCrime> {
    const cardRelations = {
      bank: true,
      citizen: { district: true, neighborhood: true },
      card_phones: { phone: { citizen: { district: true, neighborhood: true } } },
    };
    const item = await this.repo.findOne({
      where: { id, is_deleted: false },
      relations: {
        criminal_case: {
          district: { region: true },
          neighborhood: true,
          cyber_district: true,
          crime: true,
          crime_method: true,
          investigating_organ: true,
          investigator: { investigating_organ: true },
        },
        detection_source: true,
        crime_status: true,
        application_status: true,
        detected_by: true,
        created_by: true,
        suspects: { citizen: { district: true, neighborhood: true, workplace: true } },
        evidences: { seized_from_citizen: true },
      },
    });
    if (!item) throw new NotFoundException(`Aniqlangan jinoyat (ID: ${id}) topilmadi`);

    const allowed = await getAllowedDistrictIds(this.userRepo, currentUser);
    if (
      allowed !== null &&
      ![item.district_id, item.cyber_district_id].some((d) => !!d && allowed.includes(d))
    ) {
      throw new ForbiddenException(
        "Siz faqat o'zingizga biriktirilgan tuman(lar) ma'lumotlarini ko'ra olasiz",
      );
    }
    const manager = this.repo.manager;
    const where = { criminal_case_id: item.criminal_case_id };
    [item.criminal_case.transfers, item.criminal_case.damages] = await Promise.all([
      manager.getRepository(Transfer).find({
        where,
        relations: {
          sender_card: cardRelations,
          receiver_card: cardRelations,
          payment_provider: true,
          receiver_identifier: true,
        },
      }),
      manager
        .getRepository(ApplicationDamage)
        .find({ where, relations: { bank: true, payment_provider: true } }),
    ]);
    return item;
  }

  /** Aniqlangan jinoyatning o'z maydonlari. Umumiy ma'lumotlar jinoyat ishi sahifasida tahrirlanadi. */
  async update(
    id: string,
    dto: UpdateDetectedCrimeInput,
    currentUser?: JwtAccessPayload,
  ): Promise<DetectedCrimeView> {
    if (currentUser?.role === Role.BOSS) {
      throw new ForbiddenException("Rahbar (Boss) hisobi faqat ko'rish rejimida ishlaydi");
    }
    const loaded = await this.loadOne(id, currentUser);
    const { suspects, evidences, ...fields } = dto;

    // Faqat ustunlar saqlanadi: yuklangan bog'lanishlar qayta yozilmasin
    const patch: Partial<DetectedCrime> = {};
    if (fields.report_number !== undefined)
      patch.report_number = fields.report_number?.trim() || null;
    if (fields.report_date !== undefined) {
      patch.report_date = this.parseOptionalDate(fields.report_date, 'Bildirgi sanasi');
    }
    if (fields.kusp_number !== undefined) patch.kusp_number = fields.kusp_number?.trim() || null;
    if (fields.detected_at) {
      patch.detected_at = this.parseOptionalDate(fields.detected_at, 'Aniqlangan sana') as Date;
    }
    if (fields.qualification_type !== undefined)
      patch.qualification_type = fields.qualification_type;
    if (fields.mjtk_article !== undefined) patch.mjtk_article = fields.mjtk_article?.trim() || null;
    if (fields.detection_source_id !== undefined) {
      patch.detection_source_id = fields.detection_source_id || null;
    }
    if (fields.channel_or_source_url !== undefined) {
      patch.channel_or_source_url = fields.channel_or_source_url?.trim() || null;
    }
    if (fields.measures !== undefined)
      patch.measures = Array.isArray(fields.measures) ? fields.measures : [];
    if (fields.crime_status_id !== undefined) {
      patch.crime_status_id = fields.crime_status_id || null;
      const status = patch.crime_status_id
        ? await this.crimeStatusRepo.findOne({ where: { id: patch.crime_status_id } })
        : null;
      patch.closed_at = status?.is_final ? loaded.closed_at || new Date() : null;
    }
    if (fields.decision_note !== undefined)
      patch.decision_note = fields.decision_note?.trim() || null;
    if (fields.detected_by_id !== undefined) patch.detected_by_id = fields.detected_by_id || null;

    await this.repo.manager.transaction(async (manager) => {
      if (Object.keys(patch).length > 0) {
        await manager.getRepository(DetectedCrime).save({ id, ...patch });
      }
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
    });

    await this.intelligenceSync?.syncDetectedCrimeById(id);
    const closedAt = patch.closed_at !== undefined ? patch.closed_at : loaded.closed_at;
    if (closedAt) {
      void this.slaQueueService.cancelForDetectedCrime(
        id,
        loaded.deadline_at ? new Date(loaded.deadline_at).getTime() : undefined,
      );
    } else if (loaded.deadline_at) {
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
  ): Promise<DetectedCrimeView> {
    const item = await this.loadOne(id, currentUser);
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

    const updated = await this.loadOne(id, currentUser);
    if (prevDeadlineMs !== undefined) {
      void this.slaQueueService.scheduleForDetectedCrime(id, undefined, undefined, prevDeadlineMs);
    } else {
      void this.slaQueueService.scheduleForDetectedCrime(id);
    }
    void this.notificationsService.onDeadlineExtended(
      'DETECTED_CRIME',
      updated,
      newDeadline,
      dto.reason.trim(),
      currentUser?.sub,
    );
    return toDetectedCrimeView(updated);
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
      };
    }

    // Ro'yxat (findAll) bilan bir xil filtr quruvchi: statistika kartalari filtrlangan ro'yxatga mos keladi
    const qb = this.repo
      .createQueryBuilder('dc')
      .innerJoin('dc.criminal_case', 'cc')
      .leftJoin('dc.crime_status', 'cst')
      .leftJoin('cc.neighborhood', 'neighborhood')
      .leftJoin('cc.investigating_organ', 'organ')
      .leftJoin('cc.investigator', 'investigator')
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
      .innerJoin('dc.criminal_case', 'cc')
      .leftJoin('cc.district', 'district')
      .leftJoin('cc.crime', 'crime')
      .leftJoin('cc.neighborhood', 'crime_neighborhood')
      .leftJoin('dc.suspects', 'suspects')
      .leftJoin('suspects.citizen', 'citizen')
      .leftJoin('citizen.neighborhood', 'neighborhood')
      .leftJoin('citizen.district', 'citizen_district')
      .select([
        'dc.id',
        'cc.id',
        'cc.district_id',
        'cc.neighborhood_id',
        'cc.damage_amount',
        'cc.damage_currency',
        'cc.crime_method_id',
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
        qb.andWhere(CASE_SCOPE_SQL, { assigned: assignedDistrictIds });
      } else {
        qb.andWhere('1 = 0');
      }
    }

    if (params.crimeMethodId) {
      qb.andWhere('cc.crime_method_id = :crimeMethodId', {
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
      .innerJoin('dc.criminal_case', 'cc')
      .leftJoin('cc.crime', 'crime')
      .leftJoin('dc.crime_status', 'crime_status')
      .leftJoin('dc.application_status', 'application_status')
      .leftJoin('dc.suspects', 'suspects')
      .leftJoin('suspects.citizen', 'citizen')
      .select([
        'dc.id',
        'dc.case_number',
        'dc.detected_at',
        'cc.id',
        'cc.case_number',
        'cc.external_stat_id',
        'cc.damage_amount',
        'cc.damage_currency',
        'cc.neighborhood_id',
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
        '(cc.neighborhood_id = :neighborhoodId OR (cc.neighborhood_id IS NULL AND citizen.neighborhood_id = :neighborhoodId))',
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
        qb.andWhere(CASE_SCOPE_SQL, { assigned: assignedDistrictIds });
      } else {
        return [];
      }
    }

    if (params.crimeMethodId) {
      qb.andWhere('cc.crime_method_id = :crimeMethodId', {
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
      .innerJoinAndSelect('dc.criminal_case', 'cc')
      .leftJoinAndSelect('cc.district', 'district')
      .leftJoinAndSelect('cc.neighborhood', 'neighborhood')
      .leftJoinAndSelect('cc.crime', 'crime')
      .leftJoinAndSelect('cc.crime_method', 'crime_method')
      .leftJoinAndSelect('dc.detection_source', 'source')
      .leftJoinAndSelect('cc.investigating_organ', 'organ')
      .leftJoinAndSelect('cc.investigator', 'investigator')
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
    ws1.autoFilter = { from: 'A1', to: 'Y1' };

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
        suspects_count: { formula: `SUM(T2:T${lastRow1})` },
        evidences_count: { formula: `SUM(U2:U${lastRow1})` },
        damage: { formula: `SUM(V2:V${lastRow1})` },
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

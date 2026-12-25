import { Injectable, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as ExcelJS from 'exceljs';
import type { Response } from 'express';
import { In, Repository } from 'typeorm';

import { ApplicationRepeatType } from '../../common/enums/appeal-classification.enum';
import { ApplicationStatus } from '../../common/enums/application-status.enum';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import {
  classifyCrimeCategory,
  createEmptyCrimeBreakdown,
  type CrimeCategoryBreakdown,
} from '../../common/utils/crime-category.util';
import { getAllowedDistrictIds } from '../../common/utils/district-scope.util';
import { sanitizeExcelValue } from '../../common/utils/excel-style.util';
import { formatAmountFilterLabel } from '../../common/utils/report-filter.util';
import {
  previousTashkentRange,
  resolveTashkentRange,
  tashkentDayEnd,
  tashkentDayStart,
  tashkentHour,
  toTashkentYmd,
} from '../../common/utils/tashkent-date.util';
import { StatisticsCacheService } from '../redis/statistics-cache.service';
import { User } from '../users/user.entity';
import { Application } from './application.entity';
import { shouldIncludeInDamageTotal } from './application-chain.util';
import { Crime } from './crimes/crime.entity';
import { CrimeMethod } from './crimes/methods/crime-method.entity';
import { ApplicationDamage } from './damages/application-damage.entity';
import { District } from './districts/district.entity';
import { QASHQADARYO_ORDERED_DISTRICTS } from './reports/applications-reports.service';
import { ApplicationStatusCategory } from './statuses/application-status.entity';
import { Transfer } from './transfers/transfer.entity';
import { type VictimAgeGroup, victimAgeGroup } from './victim-age.util';

export interface DistrictReportMethodMeta {
  id: string;
  name: string;
  group_name: string | null;
  sort_order: number;
  count: number;
  totalLoss: number;
}

export interface DistrictReportCrimeMeta {
  id: string;
  article: string;
  title: string | null;
  label: string;
  sort_order: number;
  count: number;
  totalLoss: number;
  unspecifiedMethodCount: number;
  methods: DistrictReportMethodMeta[];
}

export interface DistrictReportRow {
  districtId: string;
  districtName: string;
  totalCount: number;
  sharePercent: number;
  newCount: number;
  inProgressCount: number;
  resolvedCount: number;
  rejectedCount: number;
  resolutionRate: number;
  criminalCaseCount: number;
  criminalCaseRate: number;
  primaryCount: number;
  repeatCount: number;
  slaOverdueCount: number;
  informedCount: number;
  awarenessRate: number;
  totalLoss: number;
  resolvedLoss: number;
  avgLoss: number;
  unspecifiedCrimeCount: number;
  unspecifiedCrimeCriminalCaseCount: number;
  crimeCounts: Record<string, number>;
  crimeCriminalCaseCounts: Record<string, number>;
  crimeLoss: Record<string, number>;
  methodCounts: Record<string, Record<string, number>>;
  methodCriminalCaseCounts: Record<string, Record<string, number>>;
}

export interface ApplicationsDistrictReportFilters {
  minAmount?: number;
  maxAmount?: number;
  crimeId?: string;
  crimeMethodId?: string;
  status?: string;
  repeatType?: string;
  hasCriminalCase?: 'true' | 'false';
  slaFilter?: string;
  informed?: 'true' | 'false';
}

export interface DistrictReportResponse {
  period: string;
  startDate: string;
  endDate: string;
  summary: Omit<DistrictReportRow, 'districtId' | 'districtName' | 'sharePercent'>;
  crimeCatalog: DistrictReportCrimeMeta[];
  rows: DistrictReportRow[];
}

const UNKNOWN_DISTRICT_ID = '__UNASSIGNED__';

@Injectable()
export class ApplicationsStatisticsService {
  constructor(
    @InjectRepository(Application)
    private readonly applicationRepo: Repository<Application>,
    @InjectRepository(Transfer)
    private readonly transferRepo: Repository<Transfer>,
    @InjectRepository(ApplicationDamage)
    private readonly damageRepo: Repository<ApplicationDamage>,
    @InjectRepository(District)
    private readonly districtRepo: Repository<District>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    @Optional()
    private readonly statsCache?: StatisticsCacheService,
  ) {}

  async getSlaOverview(currentUser?: JwtAccessPayload) {
    const assignedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    if (assignedDistrictIds !== null && assignedDistrictIds.length === 0) {
      return {
        totalActive: 0,
        overdueCount: 0,
        due24hCount: 0,
        due72hCount: 0,
        extendedCount: 0,
        onTrackCount: 0,
        urgentItems: [],
      };
    }

    const now = new Date();
    const nowMs = now.getTime();
    const cutoff24h = new Date(nowMs + 24 * 60 * 60 * 1000);
    const cutoff72h = new Date(nowMs + 72 * 60 * 60 * 1000);

    const aggQb = this.applicationRepo
      .createQueryBuilder('app')
      .leftJoin('app.application_status', 'st')
      .where('app.is_deleted = false')
      .andWhere('app.closed_at IS NULL')
      .andWhere('app.deadline_at IS NOT NULL')
      .andWhere('(st.tracks_sla = true OR st.id IS NULL)')
      .select('COUNT(app.id)::int', 'totalActive')
      .addSelect(`COUNT(app.id) FILTER (WHERE app.deadline_at < :now)::int`, 'overdueCount')
      .addSelect(
        `COUNT(app.id) FILTER (WHERE app.deadline_at >= :now AND app.deadline_at <= :cutoff24h)::int`,
        'due24hCount',
      )
      .addSelect(
        `COUNT(app.id) FILTER (WHERE app.deadline_at > :cutoff24h AND app.deadline_at <= :cutoff72h)::int`,
        'due72hCount',
      )
      .addSelect(`COUNT(app.id) FILTER (WHERE app.deadline_at > :cutoff72h)::int`, 'onTrackCount')
      .addSelect(
        `COUNT(app.id) FILTER (WHERE app.extended_until IS NOT NULL OR st.category = :extCat)::int`,
        'extendedCount',
      )
      .setParameters({
        now,
        cutoff24h,
        cutoff72h,
        extCat: ApplicationStatusCategory.EXTENDED,
      });

    const urgentQb = this.applicationRepo
      .createQueryBuilder('app')
      .leftJoinAndSelect('app.application_status', 'st')
      .leftJoinAndSelect('app.district', 'district')
      .leftJoinAndSelect('app.citizen', 'citizen')
      .where('app.is_deleted = false')
      .andWhere('app.closed_at IS NULL')
      .andWhere('app.deadline_at IS NOT NULL')
      .andWhere('app.deadline_at <= :cutoff72h', { cutoff72h })
      .andWhere('(st.tracks_sla = true OR st.id IS NULL)')
      .orderBy('app.deadline_at', 'ASC')
      .take(10);

    if (assignedDistrictIds !== null) {
      aggQb.andWhere('app.district_id IN (:...userDistricts)', {
        userDistricts: assignedDistrictIds,
      });
      urgentQb.andWhere('app.district_id IN (:...userDistricts)', {
        userDistricts: assignedDistrictIds,
      });
    }

    const [aggRaw, urgentApps] = await Promise.all([
      aggQb.getRawOne<{
        totalActive?: string | number;
        overdueCount?: string | number;
        due24hCount?: string | number;
        due72hCount?: string | number;
        extendedCount?: string | number;
        onTrackCount?: string | number;
      }>(),
      urgentQb.getMany(),
    ]);

    const urgentItems = urgentApps.map((a) => ({
      id: a.id,
      application_number: a.application_number,
      deadline_at: a.deadline_at,
      sla_days: a.sla_days,
      extended_until: a.extended_until,
      district_name: a.district?.name || null,
      citizen_name: a.citizen?.full_name?.trim() || null,
      status_name: a.application_status?.name || a.status,
      status_color: a.application_status?.color || 'blue',
      hours_remaining: Math.round((new Date(a.deadline_at!).getTime() - nowMs) / (60 * 60 * 1000)),
    }));

    return {
      totalActive: Number(aggRaw?.totalActive || 0),
      overdueCount: Number(aggRaw?.overdueCount || 0),
      due24hCount: Number(aggRaw?.due24hCount || 0),
      due72hCount: Number(aggRaw?.due72hCount || 0),
      extendedCount: Number(aggRaw?.extendedCount || 0),
      onTrackCount: Number(aggRaw?.onTrackCount || 0),
      urgentItems,
    };
  }

  private resolveDateRange(
    period = 'month',
    startDate?: string,
    endDate?: string,
  ): { start: Date; end: Date; durationMs: number } {
    const now = new Date();
    let { start, end } = resolveTashkentRange('month', undefined, undefined, now) as {
      start: Date;
      end: Date;
    };

    if (period === 'all') {
      start = tashkentDayStart('2020-01-01');
      end = tashkentDayEnd(toTashkentYmd(now));
    } else if (period === 'custom') {
      const r = resolveTashkentRange('custom', startDate, endDate, now);
      if (r) {
        start = r.start;
        end = r.end;
      }
      const maxSpanMs = 5 * 366 * 24 * 60 * 60 * 1000;
      if (end.getTime() - start.getTime() > maxSpanMs) {
        start = tashkentDayStart(toTashkentYmd(new Date(end.getTime() - maxSpanMs)));
      }
    } else if (['today', 'week', 'month', 'year'].includes(period)) {
      const r = resolveTashkentRange(period, undefined, undefined, now);
      if (r) {
        start = r.start;
        end = r.end;
      }
    }

    const durationMs = Math.max(end.getTime() - start.getTime(), 1000);
    return { start, end, durationMs };
  }

  private classifyAppBucket(app: Application): 'NEW' | 'IN_PROGRESS' | 'RESOLVED' | 'REJECTED' {
    const code = (app.application_status?.code || app.status || '').toUpperCase();
    const cat = String(app.application_status?.category || '').toUpperCase();
    if (code === String(ApplicationStatus.RAD_ETILDI) || code.includes('RAD')) return 'REJECTED';
    if (
      code === String(ApplicationStatus.HAL_QILINDI) ||
      code.includes('HAL') ||
      code.includes('JI_')
    ) {
      return 'RESOLVED';
    }
    if (cat === 'CLOSED') return 'RESOLVED';
    if (
      cat === 'IN_PROGRESS' ||
      cat === 'EXTENDED' ||
      code === String(ApplicationStatus.JARAYONDA)
    ) {
      return 'IN_PROGRESS';
    }
    if (cat === 'OPEN' || cat === 'NEW' || code === String(ApplicationStatus.YANGI)) return 'NEW';
    return 'IN_PROGRESS';
  }

  private isCriminalCaseApplication(app: Application): boolean {
    if (app.criminal_case_id) return true;
    const code = (app.application_status?.code || app.status || '').toUpperCase();
    if (
      code === 'JINOYAT_ISHI_QOZGATILDI' ||
      code === 'JINOYAT_ISHI' ||
      code.includes('JI_') ||
      (code.includes('JINOYAT') && !code.includes('RAD'))
    ) {
      return true;
    }
    return false;
  }

  async getStatistics(
    period = 'month',
    startDate?: string,
    endDate?: string,
    currentUser?: JwtAccessPayload,
    crimeMethodId?: string,
  ) {
    const normalizedMethodId = crimeMethodId?.trim() || undefined;
    const assignedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    if (!this.statsCache) {
      return this.computeStatistics(
        period,
        startDate,
        endDate,
        assignedDistrictIds,
        normalizedMethodId,
      );
    }
    return this.statsCache.getOrCompute({
      domains: ['applications'],
      // Javob tuzilishi o'zgarganda versiyani oshiring — eski kesh ishlatilmaydi (v4: byAwareness)
      endpoint: 'apps-statistics:v4',
      scopeKey: this.statsCache.buildScopeKey(assignedDistrictIds),
      params: {
        period,
        startDate: startDate || null,
        endDate: endDate || null,
        crimeMethodId: normalizedMethodId || null,
      },
      includeDayBucket: period !== 'custom',
      compute: () =>
        this.computeStatistics(period, startDate, endDate, assignedDistrictIds, normalizedMethodId),
    });
  }

  private async computeStatistics(
    period = 'month',
    startDate?: string,
    endDate?: string,
    assignedDistrictIds: string[] | null = null,
    crimeMethodId?: string,
  ) {
    const { start, end, durationMs } = this.resolveDateRange(period, startDate, endDate);
    const prevRange = previousTashkentRange(period, { start, end });
    const hasPrev = prevRange !== null;
    // 'all' da taqqoslash yo'q: bo'sh oyna (epoch) va o'sish foizi 0
    const prevStart = prevRange?.start ?? new Date(0);
    const prevEnd = prevRange?.end ?? new Date(0);

    const appsQb = this.applicationRepo
      .createQueryBuilder('app')
      .leftJoinAndSelect('app.application_status', 'application_status')
      .leftJoinAndSelect('app.awareness_status', 'awareness_status')
      .leftJoinAndSelect('app.transfer', 'transfer')
      .leftJoinAndSelect('app.citizen', 'citizen')
      .leftJoinAndSelect('citizen.neighborhood', 'citizen_neighborhood')
      .leftJoinAndSelect('citizen_neighborhood.district', 'citizen_neighborhood_district')
      .leftJoinAndSelect('citizen.occupation_category', 'citizen_occupation_category')
      .leftJoinAndSelect('app.district', 'district')
      .leftJoinAndSelect('app.crime', 'crime')
      .leftJoinAndSelect('app.crime_method', 'crime_method')
      .leftJoinAndSelect('transfer.payment_provider', 'payment_provider')
      .where('app.is_deleted = false')
      .andWhere('COALESCE(app.date, app.created_at) BETWEEN :start AND :end', { start, end });

    if (assignedDistrictIds !== null) {
      if (assignedDistrictIds.length > 0) {
        appsQb.andWhere('app.district_id IN (:...userDistricts)', {
          userDistricts: assignedDistrictIds,
        });
      } else {
        appsQb.andWhere('1 = 0');
      }
    }

    if (crimeMethodId) {
      appsQb.andWhere('app.crime_method_id = :crimeMethodId', { crimeMethodId });
    }

    const applications = await appsQb
      .orderBy('app.date', 'ASC', 'NULLS LAST')
      .addOrderBy('app.created_at', 'ASC')
      .getMany();

    const appIds = applications.map((a) => a.id);
    const extraTransfersByApp = new Map<string, Transfer[]>();
    const damagesByApp = new Map<string, ApplicationDamage[]>();
    if (appIds.length > 0) {
      const CHUNK = 1000;
      for (let i = 0; i < appIds.length; i += CHUNK) {
        const chunk = appIds.slice(i, i + CHUNK);
        const [extraTransfers, allDamages] = await Promise.all([
          this.transferRepo.find({
            where: { application_id: In(chunk) },
            relations: { payment_provider: true },
          }),
          this.damageRepo.find({
            where: { application_id: In(chunk) },
          }),
        ]);
        for (const tr of extraTransfers) {
          if (!tr.application_id) continue;
          const arr = extraTransfersByApp.get(tr.application_id) || [];
          arr.push(tr);
          extraTransfersByApp.set(tr.application_id, arr);
        }
        for (const dmg of allDamages) {
          if (!dmg.application_id) continue;
          const arr = damagesByApp.get(dmg.application_id) || [];
          arr.push(dmg);
          damagesByApp.set(dmg.application_id, arr);
        }
      }
    }

    const getAppTransfers = (app: Application): Transfer[] => {
      const byId = new Map<string, Transfer>();
      if (app.transfer) byId.set(app.transfer.id, app.transfer);
      for (const tr of extraTransfersByApp.get(app.id) || []) {
        if (!byId.has(tr.id)) byId.set(tr.id, tr);
      }
      return Array.from(byId.values());
    };

    const getAppTransferLoss = (app: Application): number => {
      const list = getAppTransfers(app);
      let sum = 0;
      for (const tr of list) {
        if (tr.is_transit) continue;
        if (!tr.currency || tr.currency.toUpperCase() === 'UZS') {
          sum += Number(tr.amount || 0);
        }
      }
      return sum;
    };

    const getAppNonCardDamageLoss = (app: Application): number => {
      const list = damagesByApp.get(app.id) || [];
      let sum = 0;
      for (const d of list) {
        if (!d.currency || d.currency.toUpperCase() === 'UZS') {
          sum += Number(d.amount || 0);
        }
      }
      return sum;
    };

    const getAppTotalLoss = (app: Application): number =>
      getAppTransferLoss(app) + getAppNonCardDamageLoss(app);

    const classifyAppBucket = (app: Application): 'NEW' | 'IN_PROGRESS' | 'RESOLVED' | 'REJECTED' =>
      this.classifyAppBucket(app);

    const prevQb = this.applicationRepo
      .createQueryBuilder('app')
      .select('COUNT(app.id)', 'count')
      .where('app.is_deleted = false')
      .andWhere('COALESCE(app.date, app.created_at) BETWEEN :prevStart AND :prevEnd', {
        prevStart,
        prevEnd,
      });

    if (assignedDistrictIds !== null) {
      if (assignedDistrictIds.length > 0) {
        prevQb.andWhere('app.district_id IN (:...userDistricts)', {
          userDistricts: assignedDistrictIds,
        });
      } else {
        prevQb.andWhere('1 = 0');
      }
    }

    if (crimeMethodId) {
      prevQb.andWhere('app.crime_method_id = :crimeMethodId', { crimeMethodId });
    }

    const prevRaw = await prevQb.getRawOne<{ count?: string | number }>();
    const prevCount = Number(prevRaw?.count ?? 0);

    const prevLossQb = this.transferRepo
      .createQueryBuilder('tr')
      .innerJoin(
        Application,
        'app',
        "app.is_deleted = false AND COALESCE(app.repeat_type, 'PRIMARY') != 'DUPLICATE' AND (app.transfer_id = tr.id OR tr.application_id = app.id)",
      )
      .select('COALESCE(SUM(tr.amount), 0)', 'loss')
      .where("(tr.currency IS NULL OR UPPER(tr.currency) = 'UZS')")
      .andWhere('COALESCE(tr.is_transit, false) = false')
      .andWhere('COALESCE(app.date, app.created_at) BETWEEN :prevStart AND :prevEnd', {
        prevStart,
        prevEnd,
      });

    const prevDamageQb = this.damageRepo
      .createQueryBuilder('dmg')
      .innerJoin(
        Application,
        'app',
        "app.is_deleted = false AND COALESCE(app.repeat_type, 'PRIMARY') != 'DUPLICATE' AND dmg.application_id = app.id",
      )
      .select('COALESCE(SUM(dmg.amount), 0)', 'loss')
      .where("(dmg.currency IS NULL OR UPPER(dmg.currency) = 'UZS')")
      .andWhere('COALESCE(app.date, app.created_at) BETWEEN :prevStart AND :prevEnd', {
        prevStart,
        prevEnd,
      });

    if (assignedDistrictIds !== null) {
      if (assignedDistrictIds.length > 0) {
        prevLossQb.andWhere('app.district_id IN (:...userDistricts)', {
          userDistricts: assignedDistrictIds,
        });
        prevDamageQb.andWhere('app.district_id IN (:...userDistricts)', {
          userDistricts: assignedDistrictIds,
        });
      } else {
        prevLossQb.andWhere('1 = 0');
        prevDamageQb.andWhere('1 = 0');
      }
    }

    if (crimeMethodId) {
      prevLossQb.andWhere('app.crime_method_id = :crimeMethodId', { crimeMethodId });
      prevDamageQb.andWhere('app.crime_method_id = :crimeMethodId', { crimeMethodId });
    }

    const [prevLossRaw, prevDamageRaw] = await Promise.all([
      prevLossQb.getRawOne<{ loss?: string | number }>(),
      prevDamageQb.getRawOne<{ loss?: string | number }>(),
    ]);
    const prevLoss = Number(prevLossRaw?.loss ?? 0) + Number(prevDamageRaw?.loss ?? 0);

    let totalLoss = 0;
    let cardTransfersLoss = 0;
    let nonCardDamagesLoss = 0;
    let resolvedLoss = 0;
    let maxLoss = 0;
    let newCount = 0;
    let inProgressCount = 0;
    let resolvedCount = 0;
    let rejectedCount = 0;

    const byRepeatType = {
      primary: 0,
      repeat: 0,
      duplicate: 0,
      supplemental: 0,
    };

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
    const crimeMap = new Map<
      string,
      { id: string; article: string; title: string | null; gravity: string | null; count: number }
    >();
    /** Kasb toifasi × tuman (taqdimotda tanlangan tuman bo'yicha yig'iladi) */
    const occupationMap = new Map<
      string,
      {
        name: string;
        icon: string | null;
        district_id: string | null;
        count: number;
        totalLoss: number;
      }
    >();
    /** Jabrlanuvchi jinsi × yosh guruhi × tuman */
    const victimMap = new Map<
      string,
      {
        district_id: string | null;
        gender: 'male' | 'female' | null;
        age: VictimAgeGroup | null;
        count: number;
      }
    >();
    /** Targ'ibot holati × kanal × tuman (`informed: null` — ko'rsatilmagan) */
    const awarenessDistrictMap = new Map<
      string,
      {
        district_id: string | null;
        informed: boolean | null;
        channel: string | null;
        count: number;
      }
    >();
    const providerMap = new Map<string, { name: string; count: number; totalAmount: number }>();
    const awarenessMap = new Map<
      string,
      {
        id: string;
        name: string;
        code: string | null;
        is_informed: boolean;
        source_channel: string | null;
        count: number;
      }
    >();
    let awarenessInformedCount = 0;
    let awarenessNotInformedCount = 0;
    let awarenessUnspecifiedCount = 0;
    // Tumani ko'rsatilmagan arizalar: tuman bo'yicha yig'indi umumiy songa teng bo'lishi uchun
    let unassignedCount = 0;

    for (const app of applications) {
      const bucket = classifyAppBucket(app);
      if (bucket === 'NEW') newCount++;
      else if (bucket === 'IN_PROGRESS') inProgressCount++;
      else if (bucket === 'RESOLVED') resolvedCount++;
      else rejectedCount++;

      // Takroriylik hisoblagichlari
      if (app.repeat_type === ApplicationRepeatType.REPEAT) byRepeatType.repeat++;
      else if (app.repeat_type === ApplicationRepeatType.DUPLICATE) byRepeatType.duplicate++;
      else if (app.repeat_type === ApplicationRepeatType.SUPPLEMENTAL) byRepeatType.supplemental++;
      else byRepeatType.primary++;

      // Targ'ibot holati hisoblagichlari
      if (app.awareness_status) {
        if (app.awareness_status.is_informed) awarenessInformedCount++;
        else awarenessNotInformedCount++;
        const aEntry = awarenessMap.get(app.awareness_status.id) || {
          id: app.awareness_status.id,
          name: app.awareness_status.name,
          code: app.awareness_status.code || null,
          is_informed: Boolean(app.awareness_status.is_informed),
          source_channel: app.awareness_status.source_channel || null,
          count: 0,
        };
        aEntry.count++;
        awarenessMap.set(app.awareness_status.id, aEntry);
      } else {
        awarenessUnspecifiedCount++;
      }

      const appTransfers = getAppTransfers(app);
      const rawTransferLoss = getAppTransferLoss(app);
      const rawNonCardLoss = getAppNonCardDamageLoss(app);
      const rawAmount = rawTransferLoss + rawNonCardLoss;
      // Dublikat arizalar zarar summasini 2 marta qo'shib yubormasligi uchun hisobdan chiqariladi
      const includeInTotal = shouldIncludeInDamageTotal(app.repeat_type);
      const amount = includeInTotal ? rawAmount : 0;
      if (includeInTotal) {
        cardTransfersLoss += rawTransferLoss;
        nonCardDamagesLoss += rawNonCardLoss;
      }
      if (amount > 0) {
        totalLoss += amount;
        if (amount > maxLoss) maxLoss = amount;
        if (bucket === 'RESOLVED') {
          resolvedLoss += amount;
        }
      }

      const crimeCategory = classifyCrimeCategory(app.crime?.article, app.crime?.title);

      if (app.district) {
        const d = districtMap.get(app.district.id) || {
          id: app.district.id,
          name: app.district.name || 'Noma‘lum tuman',
          region_id: app.district.region_id ?? null,
          latitude: app.district.latitude ?? null,
          longitude: app.district.longitude ?? null,
          population: app.district.population ?? null,
          count: 0,
          totalLoss: 0,
          crimeBreakdown: createEmptyCrimeBreakdown(),
          crimeLoss: createEmptyCrimeBreakdown(),
          methodCounts: {},
        };
        d.count++;
        d.totalLoss += amount;
        d.crimeBreakdown[crimeCategory] += 1;
        d.crimeLoss[crimeCategory] += amount;
        const mId = app.crime_method_id || app.crime_method?.id;
        if (mId) {
          const mKey = `${crimeCategory}:${mId}`;
          d.methodCounts[mKey] = (d.methodCounts[mKey] || 0) + 1;
        }
        districtMap.set(app.district.id, d);
      } else {
        unassignedCount++;
      }

      if (app.citizen?.neighborhood) {
        const nKey = app.citizen.neighborhood.id;
        const n = neighborhoodMap.get(nKey) || {
          id: app.citizen.neighborhood.id,
          name: app.citizen.neighborhood.name,
          district_id: app.citizen.neighborhood.district_id,
          district_name: app.citizen.neighborhood.district?.name || app.district?.name || null,
          latitude: app.citizen.neighborhood.latitude ?? null,
          longitude: app.citizen.neighborhood.longitude ?? null,
          count: 0,
          totalLoss: 0,
          crimeBreakdown: createEmptyCrimeBreakdown(),
          crimeLoss: createEmptyCrimeBreakdown(),
        };
        n.count++;
        n.totalLoss += amount;
        n.crimeBreakdown[crimeCategory] += 1;
        n.crimeLoss[crimeCategory] += amount;
        neighborhoodMap.set(nKey, n);
      }

      {
        const occName = app.citizen?.occupation_category?.name?.trim() || 'Ko‘rsatilmagan';
        const occDistrict = app.district?.id ?? null;
        const oKey = `${occDistrict ?? '-'}|${occName}`;
        const o = occupationMap.get(oKey) || {
          name: occName,
          icon: app.citizen?.occupation_category?.icon ?? null,
          district_id: occDistrict,
          count: 0,
          totalLoss: 0,
        };
        o.count++;
        o.totalLoss += amount;
        occupationMap.set(oKey, o);

        const rawGender = app.citizen?.gender;
        const gender = rawGender === 'male' || rawGender === 'female' ? rawGender : null;
        const age = victimAgeGroup(app.citizen?.birth_date, new Date(app.date || app.created_at));
        const vKey = `${occDistrict ?? '-'}|${gender ?? '-'}|${age ?? '-'}`;
        const v = victimMap.get(vKey) || { district_id: occDistrict, gender, age, count: 0 };
        v.count++;
        victimMap.set(vKey, v);

        const informed = app.awareness_status ? Boolean(app.awareness_status.is_informed) : null;
        const channel = app.awareness_status?.source_channel?.trim() || null;
        const awKey = `${occDistrict ?? '-'}|${informed ?? '-'}|${channel ?? '-'}`;
        const aw = awarenessDistrictMap.get(awKey) || {
          district_id: occDistrict,
          informed,
          channel,
          count: 0,
        };
        aw.count++;
        awarenessDistrictMap.set(awKey, aw);
      }

      if (app.crime) {
        const c = crimeMap.get(app.crime.id) || {
          id: app.crime.id,
          article: app.crime.article || 'Noma‘lum modda',
          title: app.crime.title || null,
          gravity: app.crime.gravity || null,
          count: 0,
        };
        c.count++;
        crimeMap.set(app.crime.id, c);
      }

      for (const tr of appTransfers) {
        if (tr.payment_provider) {
          const pName = tr.payment_provider.name || 'Boshqa';
          const p = providerMap.get(pName) || { name: pName, count: 0, totalAmount: 0 };
          p.count++;
          if (
            includeInTotal &&
            !tr.is_transit &&
            (!tr.currency || tr.currency.toUpperCase() === 'UZS')
          ) {
            p.totalAmount += Number(tr.amount || 0);
          }
          providerMap.set(pName, p);
        }
      }
    }

    const totalApplications = applications.length;
    const avgLoss = totalApplications > 0 ? Math.round(totalLoss / totalApplications) : 0;
    const resolutionRate =
      totalApplications > 0 ? Math.round((resolvedCount / totalApplications) * 100) : 0;

    const totalPercentChange = !hasPrev
      ? 0
      : prevCount === 0
        ? totalApplications > 0
          ? 100
          : 0
        : Math.round(((totalApplications - prevCount) / prevCount) * 100);

    const lossPercentChange = !hasPrev
      ? 0
      : prevLoss === 0
        ? totalLoss > 0
          ? 100
          : 0
        : Math.round(((totalLoss - prevLoss) / prevLoss) * 100);

    const timeline: Array<{
      date: string;
      label: string;
      total: number;
      resolved: number;
      in_progress: number;
      new: number;
      loss: number;
    }> = [];

    const durationDays = durationMs / (1000 * 60 * 60 * 24);

    if (period === 'today') {
      for (let h = 0; h < 24; h += 2) {
        const hourStr = `${String(h).padStart(2, '0')}:00`;
        timeline.push({
          date: hourStr,
          label: hourStr,
          total: 0,
          resolved: 0,
          in_progress: 0,
          new: 0,
          loss: 0,
        });
      }
      for (const app of applications) {
        const appDate = new Date(app.date || app.created_at);
        const h = tashkentHour(appDate);
        const bucketIndex = Math.min(Math.floor(h / 2), timeline.length - 1);
        if (timeline[bucketIndex]) {
          const b = classifyAppBucket(app);
          timeline[bucketIndex].total++;
          if (shouldIncludeInDamageTotal(app.repeat_type)) {
            timeline[bucketIndex].loss += getAppTotalLoss(app);
          }
          if (b === 'RESOLVED') timeline[bucketIndex].resolved++;
          else if (b === 'IN_PROGRESS') timeline[bucketIndex].in_progress++;
          else if (b === 'NEW') timeline[bucketIndex].new++;
        }
      }
    } else if (durationDays <= 35) {
      // Kunlar Toshkent kalendari bo'yicha (UTC sana arifmetikasi bilan).
      const cur = new Date(`${toTashkentYmd(start)}T00:00:00.000Z`);
      const lastDayMs = Date.parse(`${toTashkentYmd(end)}T00:00:00.000Z`);
      const months = [
        'Yan',
        'Fev',
        'Mar',
        'Apr',
        'May',
        'Iyn',
        'Iyl',
        'Avg',
        'Sen',
        'Okt',
        'Noy',
        'Dek',
      ];
      while (cur.getTime() <= lastDayMs) {
        const y = cur.getUTCFullYear();
        const m = String(cur.getUTCMonth() + 1).padStart(2, '0');
        const d = String(cur.getUTCDate()).padStart(2, '0');
        const key = `${y}-${m}-${d}`;
        const label = `${d} ${months[cur.getUTCMonth()]}`;
        timeline.push({
          date: key,
          label,
          total: 0,
          resolved: 0,
          in_progress: 0,
          new: 0,
          loss: 0,
        });
        cur.setUTCDate(cur.getUTCDate() + 1);
      }

      const timelineMap = new Map<string, (typeof timeline)[0]>();
      timeline.forEach((t) => timelineMap.set(t.date, t));

      for (const app of applications) {
        const appDate = new Date(app.date || app.created_at);
        const key = toTashkentYmd(appDate);
        const item = timelineMap.get(key);
        if (item) {
          const b = classifyAppBucket(app);
          item.total++;
          if (shouldIncludeInDamageTotal(app.repeat_type)) {
            item.loss += getAppTotalLoss(app);
          }
          if (b === 'RESOLVED') item.resolved++;
          else if (b === 'IN_PROGRESS') item.in_progress++;
          else if (b === 'NEW') item.new++;
        }
      }
    } else {
      const cur = new Date(`${toTashkentYmd(start).slice(0, 7)}-01T00:00:00.000Z`);
      const lastMonthMs = Date.parse(`${toTashkentYmd(end).slice(0, 7)}-01T00:00:00.000Z`);
      const months = [
        'Yanvar',
        'Fevral',
        'Mart',
        'Aprel',
        'May',
        'Iyun',
        'Iyul',
        'Avgust',
        'Sentabr',
        'Oktabr',
        'Noyabr',
        'Dekabr',
      ];
      while (cur.getTime() <= lastMonthMs) {
        const y = cur.getUTCFullYear();
        const m = String(cur.getUTCMonth() + 1).padStart(2, '0');
        const key = `${y}-${m}`;
        const label = `${months[cur.getUTCMonth()]} ${y}`;
        timeline.push({
          date: key,
          label,
          total: 0,
          resolved: 0,
          in_progress: 0,
          new: 0,
          loss: 0,
        });
        cur.setUTCMonth(cur.getUTCMonth() + 1);
      }

      const timelineMap = new Map<string, (typeof timeline)[0]>();
      timeline.forEach((t) => timelineMap.set(t.date, t));

      for (const app of applications) {
        const appDate = new Date(app.date || app.created_at);
        const key = toTashkentYmd(appDate).slice(0, 7);
        const item = timelineMap.get(key);
        if (item) {
          const b = classifyAppBucket(app);
          item.total++;
          if (shouldIncludeInDamageTotal(app.repeat_type)) {
            item.loss += getAppTotalLoss(app);
          }
          if (b === 'RESOLVED') item.resolved++;
          else if (b === 'IN_PROGRESS') item.in_progress++;
          else if (b === 'NEW') item.new++;
        }
      }
    }

    const byStatus = [
      {
        status: ApplicationStatus.YANGI,
        label: 'Yangi',
        count: newCount,
        percent: totalApplications > 0 ? Math.round((newCount / totalApplications) * 100) : 0,
        color: '#3b82f6',
      },
      {
        status: ApplicationStatus.JARAYONDA,
        label: 'Jarayonda',
        count: inProgressCount,
        percent:
          totalApplications > 0 ? Math.round((inProgressCount / totalApplications) * 100) : 0,
        color: '#f59e0b',
      },
      {
        status: ApplicationStatus.HAL_QILINDI,
        label: 'Hal qilindi',
        count: resolvedCount,
        percent: totalApplications > 0 ? Math.round((resolvedCount / totalApplications) * 100) : 0,
        color: '#10b981',
      },
      {
        status: ApplicationStatus.RAD_ETILDI,
        label: 'Rad etildi',
        count: rejectedCount,
        percent: totalApplications > 0 ? Math.round((rejectedCount / totalApplications) * 100) : 0,
        color: '#ef4444',
      },
    ];

    const allDbDistrictsRaw = await this.districtRepo.find({
      relations: { region: true },
      order: { name: 'ASC' },
    });
    // Xarita va Qashqadaryo bo'limlari statistikasi uchun faqat Qashqadaryo viloyati tumanlarini 0 bilan oldindan to'ldiramiz
    const qashqadaryoDistricts = allDbDistrictsRaw.filter(
      (d) => !d.region || d.region.code === 'QASHQADARYO',
    );
    const allDbDistricts =
      assignedDistrictIds !== null
        ? qashqadaryoDistricts.filter((d) => assignedDistrictIds.includes(d.id))
        : qashqadaryoDistricts;
    for (const d of allDbDistricts) {
      if (!districtMap.has(d.id)) {
        districtMap.set(d.id, {
          id: d.id,
          name: d.name || 'Noma‘lum tuman',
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
    }

    const byDistrict = Array.from(districtMap.values())
      .sort((a, b) => b.count - a.count)
      .map((d) => ({
        ...d,
        percent: totalApplications > 0 ? Math.round((d.count / totalApplications) * 100) : 0,
      }));

    const byNeighborhood = Array.from(neighborhoodMap.values())
      .sort((a, b) => b.count - a.count)
      .map((m) => ({
        ...m,
        percent: totalApplications > 0 ? Math.round((m.count / totalApplications) * 100) : 0,
      }));

    const byCrime = Array.from(crimeMap.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, 8)
      .map((c) => ({
        ...c,
        percent: totalApplications > 0 ? Math.round((c.count / totalApplications) * 100) : 0,
      }));

    // Jinoyat turlari (Firibgarlik, O'g'rilik, Boshqa) va ularga tegishli usullar kesimida to'liq statistika
    interface CrimeMethodStatAcc {
      id: string;
      code: string | null;
      name: string;
      group_name: string | null;
      sort_order: number;
      count: number;
      resolvedCount: number;
      totalLoss: number;
    }
    interface CrimeGroupStatAcc {
      id: string;
      article: string;
      title: string | null;
      sort_order: number;
      count: number;
      resolvedCount: number;
      totalLoss: number;
      unspecifiedMethodCount: number;
      methods: Map<string, CrimeMethodStatAcc>;
    }

    const crimeGroupMap = new Map<string, CrimeGroupStatAcc>();
    let unspecifiedCrimeCount = 0;
    let unspecifiedCrimeLoss = 0;

    if (typeof this.applicationRepo.manager?.getRepository === 'function') {
      const [dbCrimes, dbMethods] = await Promise.all([
        this.applicationRepo.manager.getRepository(Crime).find({
          where: { scope: 'APPLICATION' },
          order: { sort_order: 'ASC', article: 'ASC' },
        }),
        this.applicationRepo.manager.getRepository(CrimeMethod).find({
          where: { is_active: true },
          relations: { crimes: true },
          order: { sort_order: 'ASC', name: 'ASC' },
        }),
      ]);

      for (const c of dbCrimes) {
        crimeGroupMap.set(c.id, {
          id: c.id,
          article: c.article || c.title || 'Noma‘lum modda',
          title: c.title || null,
          sort_order: c.sort_order ?? 999,
          count: 0,
          resolvedCount: 0,
          totalLoss: 0,
          unspecifiedMethodCount: 0,
          methods: new Map<string, CrimeMethodStatAcc>(),
        });
      }

      for (const m of dbMethods) {
        const linkedCrimes = m.crimes || [];
        for (const lc of linkedCrimes) {
          const grp = crimeGroupMap.get(lc.id);
          if (!grp) continue;
          if (!grp.methods.has(m.id)) {
            grp.methods.set(m.id, {
              id: m.id,
              code: m.code || null,
              name: m.name,
              group_name: m.group_name || null,
              sort_order: m.sort_order ?? 999,
              count: 0,
              resolvedCount: 0,
              totalLoss: 0,
            });
          }
        }
      }
    }

    for (const app of applications) {
      const bucket = classifyAppBucket(app);
      const includeInTotal = shouldIncludeInDamageTotal(app.repeat_type);
      const appLoss = includeInTotal ? getAppTotalLoss(app) : 0;

      if (!app.crime) {
        unspecifiedCrimeCount++;
        unspecifiedCrimeLoss += appLoss;
        continue;
      }

      let grp = crimeGroupMap.get(app.crime.id);
      if (!grp) {
        grp = {
          id: app.crime.id,
          article: app.crime.article || app.crime.title || 'Noma‘lum modda',
          title: app.crime.title || null,
          sort_order: app.crime.sort_order ?? 999,
          count: 0,
          resolvedCount: 0,
          totalLoss: 0,
          unspecifiedMethodCount: 0,
          methods: new Map<string, CrimeMethodStatAcc>(),
        };
        crimeGroupMap.set(app.crime.id, grp);
      }

      grp.count++;
      grp.totalLoss += appLoss;
      if (bucket === 'RESOLVED') grp.resolvedCount++;

      if (app.crime_method) {
        let mStat = grp.methods.get(app.crime_method.id);
        if (!mStat) {
          mStat = {
            id: app.crime_method.id,
            code: app.crime_method.code || null,
            name: app.crime_method.name,
            group_name: app.crime_method.group_name || null,
            sort_order: app.crime_method.sort_order ?? 999,
            count: 0,
            resolvedCount: 0,
            totalLoss: 0,
          };
          grp.methods.set(app.crime_method.id, mStat);
        }
        mStat.count++;
        mStat.totalLoss += appLoss;
        if (bucket === 'RESOLVED') mStat.resolvedCount++;
      } else {
        grp.unspecifiedMethodCount++;
      }
    }

    const byCrimeAndMethod = Array.from(crimeGroupMap.values())
      .sort((a, b) => a.sort_order - b.sort_order || b.count - a.count)
      .map((grp) => {
        const methods = Array.from(grp.methods.values())
          .sort((a, b) => b.count - a.count || a.sort_order - b.sort_order)
          .map((m) => ({
            id: m.id,
            code: m.code,
            name: m.name,
            group_name: m.group_name,
            count: m.count,
            resolvedCount: m.resolvedCount,
            totalLoss: m.totalLoss,
            percentOfCrime: grp.count > 0 ? Math.round((m.count / grp.count) * 100) : 0,
            percentOfTotal:
              totalApplications > 0 ? Math.round((m.count / totalApplications) * 100) : 0,
          }));
        return {
          id: grp.id,
          article: grp.article,
          title: grp.title,
          sort_order: grp.sort_order,
          count: grp.count,
          resolvedCount: grp.resolvedCount,
          totalLoss: grp.totalLoss,
          percent: totalApplications > 0 ? Math.round((grp.count / totalApplications) * 100) : 0,
          unspecifiedMethodCount: grp.unspecifiedMethodCount,
          methods,
        };
      });

    const byPaymentProvider = Array.from(providerMap.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, 6)
      .map((p) => ({
        ...p,
        percent: totalLoss > 0 ? Math.round((p.totalAmount / totalLoss) * 100) : 0,
      }));

    const recentApplications = [...applications]
      .sort(
        (a, b) =>
          new Date(b.date || b.created_at).getTime() - new Date(a.date || a.created_at).getTime(),
      )
      .slice(0, 6)
      .map((a) => ({
        id: a.id,
        application_number: a.application_number,
        description: a.description,
        officer_notes: a.officer_notes,
        status: a.status,
        date: a.date ? new Date(a.date).toISOString() : null,
        created_at: new Date(a.created_at).toISOString(),
        citizen_name: a.citizen?.full_name?.trim() || null,
        district_name: a.district?.name || null,
        crime_article: a.crime?.article || null,
        repeat_type: a.repeat_type || ApplicationRepeatType.PRIMARY,
        repeat_sequence: a.repeat_sequence || 1,
        amount: getAppTotalLoss(a) || null,
      }));

    const awarenessKnownTotal = awarenessInformedCount + awarenessNotInformedCount;
    const byAwarenessStatus = {
      informedCount: awarenessInformedCount,
      notInformedCount: awarenessNotInformedCount,
      unspecifiedCount: awarenessUnspecifiedCount,
      informedPercent:
        awarenessKnownTotal > 0
          ? Math.round((awarenessInformedCount / awarenessKnownTotal) * 100)
          : 0,
      items: Array.from(awarenessMap.values())
        .sort((a, b) => b.count - a.count)
        .map((item) => ({
          ...item,
          percent:
            awarenessKnownTotal > 0 ? Math.round((item.count / awarenessKnownTotal) * 100) : 0,
        })),
    };

    return {
      period,
      startDate: start.toISOString(),
      endDate: end.toISOString(),
      summary: {
        totalApplications,
        newApplications: newCount,
        inProgressApplications: inProgressCount,
        resolvedApplications: resolvedCount,
        rejectedApplications: rejectedCount,
        totalLoss,
        cardTransfersLoss,
        nonCardDamagesLoss,
        resolvedLoss,
        avgLoss,
        maxLoss,
        resolutionRate,
        comparison: {
          totalPercentChange,
          lossPercentChange,
        },
      },
      byRepeatType,
      byAwarenessStatus,
      timeline,
      byStatus,
      byDistrict,
      unassignedCount,
      byNeighborhood,
      byVictim: Array.from(victimMap.values()),
      byAwareness: Array.from(awarenessDistrictMap.values()),
      byOccupation: Array.from(occupationMap.values()).sort((a, b) => b.count - a.count),
      byCrime,
      byCrimeAndMethod,
      unspecifiedCrimeCount,
      unspecifiedCrimeLoss,
      byPaymentProvider,
      recentApplications,
      scopedDistrictNames:
        assignedDistrictIds !== null
          ? allDbDistricts.map((d) => d.name).filter((n): n is string => Boolean(n))
          : null,
    };
  }

  /**
   * Shahar va tumanlar kesimidagi batafsil statistik hisobot (1-ustun tumanlar, chapdan o'ngga ko'rsatkichlar
   * va har bir jinoyat turi ichidagi usullar kesimi bilan).
   */
  private matchesDistrictReportFilters(
    app: Application,
    ctx: {
      amount: number;
      bucket: 'NEW' | 'IN_PROGRESS' | 'RESOLVED' | 'REJECTED';
      isCriminalCase: boolean;
      isRepeat: boolean;
      isOverdue: boolean;
      isInformed: boolean;
    },
    filters?: ApplicationsDistrictReportFilters,
  ): boolean {
    if (!filters) return true;
    if (filters.minAmount !== undefined && ctx.amount < filters.minAmount) return false;
    if (filters.maxAmount !== undefined && ctx.amount > filters.maxAmount) return false;
    if (filters.crimeId && app.crime?.id !== filters.crimeId) return false;
    if (filters.crimeMethodId && app.crime_method?.id !== filters.crimeMethodId) return false;

    if (filters.status) {
      const st = filters.status.trim();
      const upper = st.toUpperCase();
      if (
        upper === 'NEW' ||
        upper === 'IN_PROGRESS' ||
        upper === 'RESOLVED' ||
        upper === 'REJECTED'
      ) {
        if (ctx.bucket !== upper) return false;
      } else if (
        app.status_id !== st &&
        app.application_status?.id !== st &&
        (app.application_status?.code || app.status || '').toUpperCase() !== upper
      ) {
        return false;
      }
    }

    if (filters.repeatType) {
      const rt = filters.repeatType.trim().toUpperCase();
      if (rt === 'ALL_REPEAT' || rt === 'REPEAT_GROUP') {
        if (!ctx.isRepeat) return false;
      } else if (rt === 'PRIMARY') {
        if (ctx.isRepeat) return false;
      } else if ((app.repeat_type || ApplicationRepeatType.PRIMARY).toUpperCase() !== rt) {
        return false;
      }
    }

    if (filters.hasCriminalCase === 'true' && !ctx.isCriminalCase) return false;
    if (filters.hasCriminalCase === 'false' && ctx.isCriminalCase) return false;
    if (filters.slaFilter?.trim().toLowerCase() === 'overdue' && !ctx.isOverdue) return false;
    if (filters.informed === 'true' && !ctx.isInformed) return false;
    if (filters.informed === 'false' && ctx.isInformed) return false;

    return true;
  }

  async getDistrictReport(
    period = 'month',
    startDate?: string,
    endDate?: string,
    currentUser?: JwtAccessPayload,
    filters?: ApplicationsDistrictReportFilters,
  ): Promise<DistrictReportResponse> {
    const assignedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    if (!this.statsCache) {
      return this.computeDistrictReport(period, startDate, endDate, assignedDistrictIds, filters);
    }
    return this.statsCache.getOrCompute({
      domains: ['applications'],
      endpoint: 'apps-district-report',
      scopeKey: this.statsCache.buildScopeKey(assignedDistrictIds),
      params: {
        period,
        startDate: startDate || null,
        endDate: endDate || null,
        filters: filters || null,
      },
      includeDayBucket: period !== 'custom',
      compute: () =>
        this.computeDistrictReport(period, startDate, endDate, assignedDistrictIds, filters),
    });
  }

  private async computeDistrictReport(
    period = 'month',
    startDate?: string,
    endDate?: string,
    assignedDistrictIds: string[] | null = null,
    filters?: ApplicationsDistrictReportFilters,
  ): Promise<DistrictReportResponse> {
    const { start, end } = this.resolveDateRange(period, startDate, endDate);

    const appsQb = this.applicationRepo
      .createQueryBuilder('app')
      .leftJoinAndSelect('app.application_status', 'application_status')
      .leftJoinAndSelect('app.awareness_status', 'awareness_status')
      .leftJoinAndSelect('app.transfer', 'transfer')
      .leftJoinAndSelect('app.district', 'district')
      .leftJoinAndSelect('app.crime', 'crime')
      .leftJoinAndSelect('app.crime_method', 'crime_method')
      .where('app.is_deleted = false')
      .andWhere('COALESCE(app.date, app.created_at) BETWEEN :start AND :end', { start, end });

    if (assignedDistrictIds !== null) {
      if (assignedDistrictIds.length > 0) {
        appsQb.andWhere('app.district_id IN (:...userDistricts)', {
          userDistricts: assignedDistrictIds,
        });
      } else {
        appsQb.andWhere('1 = 0');
      }
    }

    const applications = await appsQb.getMany();

    const appIds = applications.map((a) => a.id);
    const extraTransfersByApp = new Map<string, Transfer[]>();
    const damagesByApp = new Map<string, ApplicationDamage[]>();
    if (appIds.length > 0) {
      const CHUNK = 1000;
      for (let i = 0; i < appIds.length; i += CHUNK) {
        const chunk = appIds.slice(i, i + CHUNK);
        const [extraTransfers, allDamages] = await Promise.all([
          this.transferRepo.find({ where: { application_id: In(chunk) } }),
          this.damageRepo.find({ where: { application_id: In(chunk) } }),
        ]);
        for (const tr of extraTransfers) {
          if (!tr.application_id) continue;
          const arr = extraTransfersByApp.get(tr.application_id) || [];
          arr.push(tr);
          extraTransfersByApp.set(tr.application_id, arr);
        }
        for (const dmg of allDamages) {
          if (!dmg.application_id) continue;
          const arr = damagesByApp.get(dmg.application_id) || [];
          arr.push(dmg);
          damagesByApp.set(dmg.application_id, arr);
        }
      }
    }

    const getAppLoss = (app: Application): number => {
      if (!shouldIncludeInDamageTotal(app.repeat_type)) return 0;
      const seenTransferIds = new Set<string>();
      let sum = 0;
      const addTransfer = (tr?: Transfer | null) => {
        if (!tr || seenTransferIds.has(tr.id)) return;
        seenTransferIds.add(tr.id);
        if (tr.is_transit) return;
        if (!tr.currency || tr.currency.toUpperCase() === 'UZS') {
          sum += Number(tr.amount || 0);
        }
      };
      addTransfer(app.transfer);
      for (const tr of extraTransfersByApp.get(app.id) || []) addTransfer(tr);
      for (const dmg of damagesByApp.get(app.id) || []) {
        if (!dmg.currency || dmg.currency.toUpperCase() === 'UZS') {
          sum += Number(dmg.amount || 0);
        }
      }
      return sum;
    };

    // 1. Jinoyat turlari (APPLICATION scope) va ularning barcha faol usullari katalogi
    interface CrimeCatalogAcc {
      id: string;
      article: string;
      title: string | null;
      label: string;
      sort_order: number;
      count: number;
      totalLoss: number;
      unspecifiedMethodCount: number;
      methods: Map<string, DistrictReportMethodMeta>;
    }
    const crimeCatalogMap = new Map<string, CrimeCatalogAcc>();

    if (typeof this.applicationRepo.manager?.getRepository === 'function') {
      const [dbCrimes, dbMethods] = await Promise.all([
        this.applicationRepo.manager.getRepository(Crime).find({
          where: { scope: 'APPLICATION' },
          order: { sort_order: 'ASC', article: 'ASC' },
        }),
        this.applicationRepo.manager.getRepository(CrimeMethod).find({
          where: { is_active: true },
          relations: { crimes: true },
          order: { sort_order: 'ASC', name: 'ASC' },
        }),
      ]);

      for (const c of dbCrimes) {
        const label = (c.title || c.article || 'Noma‘lum').trim();
        crimeCatalogMap.set(c.id, {
          id: c.id,
          article: c.article || label,
          title: c.title || null,
          label,
          sort_order: c.sort_order ?? 999,
          count: 0,
          totalLoss: 0,
          unspecifiedMethodCount: 0,
          methods: new Map(),
        });
      }

      for (const m of dbMethods) {
        for (const lc of m.crimes || []) {
          const grp = crimeCatalogMap.get(lc.id);
          if (!grp || grp.methods.has(m.id)) continue;
          grp.methods.set(m.id, {
            id: m.id,
            name: m.name,
            group_name: m.group_name || null,
            sort_order: m.sort_order ?? 999,
            count: 0,
            totalLoss: 0,
          });
        }
      }
    }

    // 2. Barcha Qashqadaryo tumanlarini oldindan 0 bilan tayyorlash
    const allDbDistrictsRaw = await this.districtRepo.find({
      relations: { region: true },
      order: { name: 'ASC' },
    });
    const qashqadaryoDistricts = allDbDistrictsRaw.filter(
      (d) => !d.region || d.region.code === 'QASHQADARYO',
    );
    const scopedDistricts =
      assignedDistrictIds !== null
        ? qashqadaryoDistricts.filter((d) => assignedDistrictIds.includes(d.id))
        : qashqadaryoDistricts;

    const createEmptyRow = (districtId: string, districtName: string): DistrictReportRow => ({
      districtId,
      districtName,
      totalCount: 0,
      sharePercent: 0,
      newCount: 0,
      inProgressCount: 0,
      resolvedCount: 0,
      rejectedCount: 0,
      resolutionRate: 0,
      criminalCaseCount: 0,
      criminalCaseRate: 0,
      primaryCount: 0,
      repeatCount: 0,
      slaOverdueCount: 0,
      informedCount: 0,
      awarenessRate: 0,
      totalLoss: 0,
      resolvedLoss: 0,
      avgLoss: 0,
      unspecifiedCrimeCount: 0,
      unspecifiedCrimeCriminalCaseCount: 0,
      crimeCounts: {},
      crimeCriminalCaseCounts: {},
      crimeLoss: {},
      methodCounts: {},
      methodCriminalCaseCounts: {},
    });

    const rowMap = new Map<string, DistrictReportRow>();
    for (const d of scopedDistricts) {
      rowMap.set(d.id, createEmptyRow(d.id, d.name || 'Noma‘lum tuman'));
    }

    const summary = createEmptyRow('__SUMMARY__', 'Jami');
    const nowMs = Date.now();

    const accumulateRow = (
      target: DistrictReportRow,
      app: Application,
      bucket: 'NEW' | 'IN_PROGRESS' | 'RESOLVED' | 'REJECTED',
      amount: number,
      isCriminalCase: boolean,
      isRepeat: boolean,
      isOverdue: boolean,
      isInformed: boolean,
    ) => {
      target.totalCount += 1;
      if (bucket === 'NEW') target.newCount += 1;
      else if (bucket === 'IN_PROGRESS') target.inProgressCount += 1;
      else if (bucket === 'RESOLVED') target.resolvedCount += 1;
      else target.rejectedCount += 1;

      if (isCriminalCase) target.criminalCaseCount += 1;
      if (isRepeat) target.repeatCount += 1;
      else target.primaryCount += 1;
      if (isOverdue) target.slaOverdueCount += 1;
      if (isInformed) target.informedCount += 1;

      target.totalLoss += amount;
      if (bucket === 'RESOLVED') target.resolvedLoss += amount;

      if (!app.crime) {
        target.unspecifiedCrimeCount += 1;
        if (isCriminalCase) {
          target.unspecifiedCrimeCriminalCaseCount += 1;
        }
      } else {
        const cid = app.crime.id;
        target.crimeCounts[cid] = (target.crimeCounts[cid] || 0) + 1;
        if (isCriminalCase) {
          target.crimeCriminalCaseCounts[cid] = (target.crimeCriminalCaseCounts[cid] || 0) + 1;
        }
        target.crimeLoss[cid] = (target.crimeLoss[cid] || 0) + amount;
        if (!target.methodCounts[cid]) target.methodCounts[cid] = {};
        if (!target.methodCriminalCaseCounts[cid]) target.methodCriminalCaseCounts[cid] = {};
        const methodKey = app.crime_method?.id || '__unspecified';
        target.methodCounts[cid][methodKey] = (target.methodCounts[cid][methodKey] || 0) + 1;
        if (isCriminalCase) {
          target.methodCriminalCaseCounts[cid][methodKey] =
            (target.methodCriminalCaseCounts[cid][methodKey] || 0) + 1;
        }
      }
    };

    for (const app of applications) {
      const bucket = this.classifyAppBucket(app);
      const amount = getAppLoss(app);
      const isCriminalCase = this.isCriminalCaseApplication(app);
      const isRepeat =
        app.repeat_type === ApplicationRepeatType.REPEAT ||
        app.repeat_type === ApplicationRepeatType.DUPLICATE ||
        app.repeat_type === ApplicationRepeatType.SUPPLEMENTAL;
      const isOverdue = Boolean(
        !app.closed_at &&
        app.deadline_at &&
        new Date(app.deadline_at).getTime() < nowMs &&
        app.application_status?.tracks_sla !== false,
      );
      const isInformed = Boolean(app.awareness_status?.is_informed);

      if (
        !this.matchesDistrictReportFilters(
          app,
          { amount, bucket, isCriminalCase, isRepeat, isOverdue, isInformed },
          filters,
        )
      ) {
        continue;
      }

      const dId = app.district?.id || UNKNOWN_DISTRICT_ID;
      const dName = app.district?.name || 'Hudud ko‘rsatilmagan';
      let row = rowMap.get(dId);
      if (!row) {
        row = createEmptyRow(dId, dName);
        rowMap.set(dId, row);
      }

      // Jinoyat va usul katalogini ham yangilab boramiz
      if (app.crime) {
        let grp = crimeCatalogMap.get(app.crime.id);
        if (!grp) {
          const label = (app.crime.title || app.crime.article || 'Noma‘lum').trim();
          grp = {
            id: app.crime.id,
            article: app.crime.article || label,
            title: app.crime.title || null,
            label,
            sort_order: app.crime.sort_order ?? 999,
            count: 0,
            totalLoss: 0,
            unspecifiedMethodCount: 0,
            methods: new Map(),
          };
          crimeCatalogMap.set(app.crime.id, grp);
        }
        grp.count += 1;
        grp.totalLoss += amount;
        if (app.crime_method) {
          let mAcc = grp.methods.get(app.crime_method.id);
          if (!mAcc) {
            mAcc = {
              id: app.crime_method.id,
              name: app.crime_method.name,
              group_name: app.crime_method.group_name || null,
              sort_order: app.crime_method.sort_order ?? 999,
              count: 0,
              totalLoss: 0,
            };
            grp.methods.set(app.crime_method.id, mAcc);
          }
          mAcc.count += 1;
          mAcc.totalLoss += amount;
        } else {
          grp.unspecifiedMethodCount += 1;
        }
      }

      accumulateRow(row, app, bucket, amount, isCriminalCase, isRepeat, isOverdue, isInformed);
      accumulateRow(summary, app, bucket, amount, isCriminalCase, isRepeat, isOverdue, isInformed);
    }

    const districtOrderIndex = new Map<string, number>();
    QASHQADARYO_ORDERED_DISTRICTS.forEach((name, idx) =>
      districtOrderIndex.set(name.toLowerCase(), idx),
    );

    const finalizeRates = (r: DistrictReportRow) => {
      r.sharePercent =
        summary.totalCount > 0 ? Math.round((r.totalCount / summary.totalCount) * 1000) / 10 : 0;
      r.resolutionRate = r.totalCount > 0 ? Math.round((r.resolvedCount / r.totalCount) * 100) : 0;
      r.criminalCaseRate =
        r.totalCount > 0 ? Math.round((r.criminalCaseCount / r.totalCount) * 1000) / 10 : 0;
      r.awarenessRate = r.totalCount > 0 ? Math.round((r.informedCount / r.totalCount) * 100) : 0;
      r.avgLoss = r.totalCount > 0 ? Math.round(r.totalLoss / r.totalCount) : 0;
    };

    finalizeRates(summary);
    const rows = Array.from(rowMap.values())
      .map((r) => {
        finalizeRates(r);
        return r;
      })
      .sort((a, b) => {
        if (a.districtId === UNKNOWN_DISTRICT_ID) return 1;
        if (b.districtId === UNKNOWN_DISTRICT_ID) return -1;
        const ia = districtOrderIndex.get(a.districtName.toLowerCase()) ?? 999;
        const ib = districtOrderIndex.get(b.districtName.toLowerCase()) ?? 999;
        if (ia !== ib) return ia - ib;
        return b.totalCount - a.totalCount || a.districtName.localeCompare(b.districtName);
      });

    const crimeCatalog: DistrictReportCrimeMeta[] = Array.from(crimeCatalogMap.values())
      .filter((grp) => !filters?.crimeId || grp.id === filters.crimeId)
      .sort((a, b) => a.sort_order - b.sort_order || b.count - a.count)
      .map((grp) => ({
        id: grp.id,
        article: grp.article,
        title: grp.title,
        label: grp.label,
        sort_order: grp.sort_order,
        count: grp.count,
        totalLoss: grp.totalLoss,
        unspecifiedMethodCount: grp.unspecifiedMethodCount,
        methods: Array.from(grp.methods.values()).sort(
          (a, b) =>
            b.count - a.count || a.sort_order - b.sort_order || a.name.localeCompare(b.name),
        ),
      }));

    const {
      districtId: _sumId,
      districtName: _sumName,
      sharePercent: _sumShare,
      ...summaryRest
    } = summary;

    return {
      period,
      startDate: start.toISOString(),
      endDate: end.toISOString(),
      summary: summaryRest,
      crimeCatalog,
      rows,
    };
  }

  async exportDistrictReportExcel(params: {
    period?: string;
    startDate?: string;
    endDate?: string;
    expandedCrimeIds?: string[];
    filters?: ApplicationsDistrictReportFilters;
    res: Response;
    currentUser?: JwtAccessPayload;
  }): Promise<void> {
    const report = await this.getDistrictReport(
      params.period || 'month',
      params.startDate,
      params.endDate,
      params.currentUser,
      params.filters,
    );

    const expandedSet = new Set(params.expandedCrimeIds || []);
    const wb = new ExcelJS.Workbook();
    wb.creator = 'E-cyber';
    wb.created = new Date();

    // Sheet 1: Tumanlar Statistikasi
    const ws1 = wb.addWorksheet('Tumanlar Statistikasi', {
      views: [{ state: 'frozen', xSplit: 2, ySplit: 1 }],
    });

    interface ColSpec {
      header: string;
      key: string;
      width: number;
      numFmt?: string;
      getVal: (
        row:
          | DistrictReportRow
          | (DistrictReportResponse['summary'] & { districtName: string; sharePercent: number }),
        idx: number,
      ) => string | number;
    }

    const cols: ColSpec[] = [
      { header: '№', key: 'num', width: 6, getVal: (_r, idx) => (idx === -1 ? '' : idx + 1) },
      { header: 'Shahar / Tuman', key: 'districtName', width: 22, getVal: (r) => r.districtName },
      {
        header: 'Jami murojaat',
        key: 'totalCount',
        width: 14,
        numFmt: '#,##0',
        getVal: (r) => r.totalCount,
      },
      {
        header: 'Ulush (%)',
        key: 'sharePercent',
        width: 11,
        numFmt: '0.0',
        getVal: (r) => r.sharePercent,
      },
    ];

    for (const c of report.crimeCatalog) {
      cols.push({
        header: c.label,
        key: `crime_${c.id}`,
        width: 14,
        numFmt: '#,##0',
        getVal: (r) => r.crimeCounts[c.id] || 0,
      });
      if (expandedSet.has(c.id)) {
        for (const m of c.methods) {
          cols.push({
            header: `${c.label}: ${m.name}`,
            key: `m_${c.id}_${m.id}`,
            width: 18,
            numFmt: '#,##0',
            getVal: (r) => r.methodCounts[c.id]?.[m.id] || 0,
          });
        }
      }
    }

    if (report.summary.unspecifiedCrimeCount > 0) {
      cols.push({
        header: 'Tur belgilanmagan',
        key: 'unspecifiedCrimeCount',
        width: 16,
        numFmt: '#,##0',
        getVal: (r) => r.unspecifiedCrimeCount,
      });
    }

    cols.push(
      { header: 'Yangi', key: 'newCount', width: 11, numFmt: '#,##0', getVal: (r) => r.newCount },
      {
        header: 'Jarayonda',
        key: 'inProgressCount',
        width: 12,
        numFmt: '#,##0',
        getVal: (r) => r.inProgressCount,
      },
      {
        header: 'Hal qilindi',
        key: 'resolvedCount',
        width: 12,
        numFmt: '#,##0',
        getVal: (r) => r.resolvedCount,
      },
      {
        header: 'Hal (%)',
        key: 'resolutionRate',
        width: 10,
        numFmt: '0',
        getVal: (r) => r.resolutionRate,
      },
      {
        header: 'Rad etildi',
        key: 'rejectedCount',
        width: 12,
        numFmt: '#,##0',
        getVal: (r) => r.rejectedCount,
      },
      {
        header: 'Qo‘zg‘atilgan J/I',
        key: 'criminalCaseCount',
        width: 16,
        numFmt: '#,##0',
        getVal: (r) => r.criminalCaseCount,
      },
      {
        header: 'Birlamchi',
        key: 'primaryCount',
        width: 12,
        numFmt: '#,##0',
        getVal: (r) => r.primaryCount,
      },
      {
        header: 'Takroriy',
        key: 'repeatCount',
        width: 12,
        numFmt: '#,##0',
        getVal: (r) => r.repeatCount,
      },
      {
        header: 'SLA o‘tgan',
        key: 'slaOverdueCount',
        width: 13,
        numFmt: '#,##0',
        getVal: (r) => r.slaOverdueCount,
      },
      {
        header: 'Targ‘ibot (%)',
        key: 'awarenessRate',
        width: 13,
        numFmt: '0',
        getVal: (r) => r.awarenessRate,
      },
      {
        header: 'Jami zarar (UZS)',
        key: 'totalLoss',
        width: 20,
        numFmt: '#,##0',
        getVal: (r) => r.totalLoss,
      },
      {
        header: 'Fosh etilgan zarar',
        key: 'resolvedLoss',
        width: 20,
        numFmt: '#,##0',
        getVal: (r) => r.resolvedLoss,
      },
      {
        header: 'O‘rtacha zarar',
        key: 'avgLoss',
        width: 18,
        numFmt: '#,##0',
        getVal: (r) => r.avgLoss,
      },
    );

    ws1.columns = cols.map((c) => ({ header: c.header, key: c.key, width: c.width }));
    const headerRow = ws1.getRow(1);
    headerRow.height = 28;
    headerRow.eachCell((cell) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFD2D6DE' } },
        left: { style: 'thin', color: { argb: 'FFD2D6DE' } },
        bottom: { style: 'thin', color: { argb: 'FFD2D6DE' } },
        right: { style: 'thin', color: { argb: 'FFD2D6DE' } },
      };
    });

    report.rows.forEach((row, idx) => {
      const record: Record<string, string | number> = {};
      for (const col of cols) {
        const val = col.getVal(row, idx);
        record[col.key] = typeof val === 'string' ? sanitizeExcelValue(val) : val;
      }
      const xlRow = ws1.addRow(record);
      xlRow.eachCell((cell, colNumber) => {
        const spec = cols[colNumber - 1];
        if (spec?.numFmt) cell.numFmt = spec.numFmt;
        cell.alignment = {
          vertical: 'middle',
          horizontal: colNumber === 2 ? 'left' : 'center',
        };
        if (colNumber === 2) cell.font = { bold: true };
      });
    });

    const summaryRecord: Record<string, string | number> = {};
    const summaryWithMeta = {
      ...report.summary,
      districtName: 'JAMI (Viloyat)',
      sharePercent: 100,
    };
    for (const col of cols) {
      const val = col.getVal(summaryWithMeta, -1);
      summaryRecord[col.key] = typeof val === 'string' ? sanitizeExcelValue(val) : val;
    }
    const totalXlRow = ws1.addRow(summaryRecord);
    totalXlRow.eachCell((cell, colNumber) => {
      const spec = cols[colNumber - 1];
      if (spec?.numFmt) cell.numFmt = spec.numFmt;
      cell.font = { bold: true, size: 10 };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
      cell.alignment = {
        vertical: 'middle',
        horizontal: colNumber === 2 ? 'left' : 'center',
      };
    });

    const filterParts: string[] = [];
    const amountLabel = formatAmountFilterLabel(
      params.filters?.minAmount,
      params.filters?.maxAmount,
    );
    if (amountLabel) filterParts.push(amountLabel);
    if (params.filters?.crimeId) {
      const c = report.crimeCatalog.find((item) => item.id === params.filters?.crimeId);
      filterParts.push(`Jinoyat: ${c ? c.label : params.filters.crimeId}`);
    }
    if (params.filters?.crimeMethodId) {
      let methodName = params.filters.crimeMethodId;
      for (const c of report.crimeCatalog) {
        const found = c.methods.find((m) => m.id === params.filters?.crimeMethodId);
        if (found) {
          methodName = found.name;
          break;
        }
      }
      filterParts.push(`Usul: ${methodName}`);
    }
    if (params.filters?.status) filterParts.push(`Holat: ${params.filters.status}`);
    if (params.filters?.repeatType) filterParts.push(`Turi: ${params.filters.repeatType}`);
    if (params.filters?.hasCriminalCase === 'true') filterParts.push('J/I: Faqat qo‘zg‘atilgan');
    if (params.filters?.hasCriminalCase === 'false') filterParts.push('J/I: Qo‘zg‘atilmagan');
    if (params.filters?.slaFilter === 'overdue') filterParts.push('SLA: Muddati o‘tgan');
    if (params.filters?.informed === 'true') filterParts.push('Targ‘ibot: Qilingan');
    if (params.filters?.informed === 'false') filterParts.push('Targ‘ibot: Qilinmagan');
    if (filterParts.length > 0) {
      ws1.addRow({});
      const noteRow = ws1.addRow({
        districtName: sanitizeExcelValue(`Qo‘llanilgan filtrlar: ${filterParts.join(' | ')}`),
      });
      noteRow.getCell(2).font = { italic: true, size: 9, color: { argb: 'FF475569' } };
    }

    // Sheet 2: Barcha Usullar Kesimi (Tuman × Jinoyat usuli)
    const ws2 = wb.addWorksheet('Usullar Kesimi', {
      views: [{ state: 'frozen', xSplit: 2, ySplit: 1 }],
    });
    const methodCols: Array<{ header: string; key: string; crimeId: string; methodId: string }> =
      [];
    for (const c of report.crimeCatalog) {
      for (const m of c.methods) {
        methodCols.push({
          header: `${c.label}: ${m.name}`,
          key: `m_${c.id}_${m.id}`,
          crimeId: c.id,
          methodId: m.id,
        });
      }
    }
    ws2.columns = [
      { header: '№', key: 'num', width: 6 },
      { header: 'Shahar / Tuman', key: 'districtName', width: 22 },
      { header: 'Jami', key: 'totalCount', width: 12 },
      ...methodCols.map((mc) => ({ header: mc.header, key: mc.key, width: 18 })),
    ];
    ws2.getRow(1).eachCell((cell) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F4C81' } };
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    });
    report.rows.forEach((row, idx) => {
      const rec: Record<string, string | number> = {
        num: idx + 1,
        districtName: sanitizeExcelValue(row.districtName),
        totalCount: row.totalCount,
      };
      for (const mc of methodCols) {
        rec[mc.key] = row.methodCounts[mc.crimeId]?.[mc.methodId] || 0;
      }
      ws2.addRow(rec);
    });
    const totalMethodRec: Record<string, string | number> = {
      num: '',
      districtName: 'JAMI',
      totalCount: report.summary.totalCount,
    };
    for (const mc of methodCols) {
      totalMethodRec[mc.key] = report.summary.methodCounts[mc.crimeId]?.[mc.methodId] || 0;
    }
    const ws2Total = ws2.addRow(totalMethodRec);
    ws2Total.eachCell((cell) => {
      cell.font = { bold: true };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
    });

    const dateTag = toTashkentYmd(new Date());
    const safePeriod = String(report.period || 'all').replace(/[^a-zA-Z0-9_-]/g, '') || 'all';
    const fileName = `Arizalar_Tumanlar_Statistikasi_${safePeriod}_${dateTag}.xlsx`;
    params.res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    params.res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    await wb.xlsx.write(params.res);
    params.res.end();
  }

  async getNeighborhoodApplications(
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
    const assignedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    if (assignedDistrictIds !== null && assignedDistrictIds.length === 0) {
      return [];
    }

    const { start, end } = this.resolveDateRange(
      params.period || 'month',
      params.startDate,
      params.endDate,
    );

    const qb = this.applicationRepo
      .createQueryBuilder('app')
      .innerJoin('app.citizen', 'citizen')
      .leftJoin('app.crime', 'crime')
      .leftJoin('app.application_status', 'application_status')
      .leftJoin('app.transfer', 'transfer')
      .select([
        'app.id',
        'app.application_number',
        'app.description',
        'app.date',
        'app.created_at',
        'app.status',
        'app.repeat_type',
        'app.transfer_id',
        'citizen.id',
        'citizen.full_name',
        'crime.id',
        'crime.article',
        'crime.title',
        'application_status.id',
        'application_status.name',
        'application_status.color',
        'transfer.id',
        'transfer.amount',
        'transfer.currency',
        'transfer.is_transit',
      ])
      .where('app.is_deleted = false')
      .andWhere('citizen.neighborhood_id = :neighborhoodId', { neighborhoodId })
      .andWhere('COALESCE(app.date, app.created_at) BETWEEN :start AND :end', { start, end })
      .orderBy('app.date', 'DESC', 'NULLS LAST')
      .addOrderBy('app.created_at', 'DESC')
      .addOrderBy('app.id', 'ASC');

    const categoryFilter =
      params.crimeCategory === 'fraud' ||
      params.crimeCategory === 'theft' ||
      params.crimeCategory === 'other'
        ? params.crimeCategory
        : null;
    // Kategoriya filtri JS da qo'llanadi, shuning uchun LIMIT faqat filtrsiz holatda SQL da;
    // aks holda 250 ta faqat filtrdan keyin kesiladi.
    if (!categoryFilter) qb.take(250);

    if (assignedDistrictIds !== null) {
      qb.andWhere('app.district_id IN (:...userDistricts)', {
        userDistricts: assignedDistrictIds,
      });
    }

    if (params.crimeMethodId) {
      qb.andWhere('app.crime_method_id = :crimeMethodId', {
        crimeMethodId: params.crimeMethodId,
      });
    }

    const rawApps = await qb.getMany();

    const filteredApps = categoryFilter
      ? rawApps
          .filter(
            (app) => classifyCrimeCategory(app.crime?.article, app.crime?.title) === categoryFilter,
          )
          .slice(0, 250)
      : rawApps;

    if (filteredApps.length === 0) return [];

    const appIds = filteredApps.map((a) => a.id);
    const [extraTransfers, allDamages] = await Promise.all([
      this.transferRepo.find({
        where: { application_id: In(appIds) },
        select: { id: true, application_id: true, amount: true, currency: true, is_transit: true },
      }),
      this.damageRepo.find({
        where: { application_id: In(appIds) },
        select: { id: true, application_id: true, amount: true, currency: true },
      }),
    ]);

    const extraByApp = new Map<string, Transfer[]>();
    for (const tr of extraTransfers) {
      if (!tr.application_id) continue;
      const list = extraByApp.get(tr.application_id) || [];
      list.push(tr);
      extraByApp.set(tr.application_id, list);
    }

    const damagesByApp = new Map<string, ApplicationDamage[]>();
    for (const dmg of allDamages) {
      if (!dmg.application_id) continue;
      const list = damagesByApp.get(dmg.application_id) || [];
      list.push(dmg);
      damagesByApp.set(dmg.application_id, list);
    }

    return filteredApps.map((app) => {
      const transfersById = new Map<string, Transfer>();
      if (app.transfer) transfersById.set(app.transfer.id, app.transfer);
      for (const tr of extraByApp.get(app.id) || []) {
        if (!transfersById.has(tr.id)) transfersById.set(tr.id, tr);
      }

      let loss = 0;
      for (const tr of transfersById.values()) {
        if (tr.is_transit) continue;
        if (!tr.currency || tr.currency.toUpperCase() === 'UZS') {
          loss += Number(tr.amount || 0);
        }
      }
      for (const d of damagesByApp.get(app.id) || []) {
        if (!d.currency || d.currency.toUpperCase() === 'UZS') {
          loss += Number(d.amount || 0);
        }
      }

      const rawDesc = app.description?.trim() || null;
      return {
        id: app.id,
        application_number: app.application_number || null,
        citizen_name: app.citizen?.full_name?.trim() || null,
        description: rawDesc && rawDesc.length > 500 ? `${rawDesc.slice(0, 500)}…` : rawDesc,
        crime_article: app.crime?.article || null,
        crime_title: app.crime?.title || null,
        amount: shouldIncludeInDamageTotal(app.repeat_type) ? Math.round(loss) : 0,
        date: (app.date || app.created_at)?.toISOString?.() || null,
        status_name: app.application_status?.name || app.status || null,
        status_color: app.application_status?.color || null,
      };
    });
  }
}

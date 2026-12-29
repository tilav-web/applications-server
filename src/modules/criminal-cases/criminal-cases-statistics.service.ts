import { Injectable, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as ExcelJS from 'exceljs';
import type { Response } from 'express';
import { Repository } from 'typeorm';

import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import {
  classifyCrimeCategory,
  createEmptyCrimeBreakdown,
  type CrimeCategoryBreakdown,
} from '../../common/utils/crime-category.util';
import { getAllowedDistrictIds } from '../../common/utils/district-scope.util';
import { sanitizeExcelValue } from '../../common/utils/excel-style.util';
import { normalizeApostrophes } from '../../common/utils/normalization.util';
import { formatAmountFilterLabel } from '../../common/utils/report-filter.util';
import {
  resolveTashkentRange,
  tashkentDayEnd,
  tashkentDayStart,
  toTashkentYmd,
} from '../../common/utils/tashkent-date.util';
import { cyrillicToLatinNormalized } from '../../common/utils/uzbek-latin.util';
import { Crime } from '../applications/crimes/crime.entity';
import { CrimeMethod } from '../applications/crimes/methods/crime-method.entity';
import { District } from '../applications/districts/district.entity';
import { QASHQADARYO_ORDERED_DISTRICTS } from '../applications/reports/applications-reports.service';
import { StatisticsCacheService } from '../redis/statistics-cache.service';
import { User } from '../users/user.entity';
import { effectiveProceduralStage } from './criminal-cases.utils';
import { CriminalCase } from './entities/criminal-case.entity';

const UNKNOWN_DISTRICT_ID = '__UNASSIGNED__';

/** Kirill va lotincha kiritilgan bir xil status/natija bitta guruhga tushadi */
function toOutcomeLabel(raw: string | null | undefined): string | null {
  const text = normalizeApostrophes(cyrillicToLatinNormalized(raw ?? ''))
    .replace(/\s+/g, ' ')
    .trim();
  return text || null;
}

export interface CriminalCaseDistrictReportMethodMeta {
  id: string;
  name: string;
  group_name: string | null;
  sort_order: number;
  count: number;
  totalLoss: number;
}

export interface CriminalCaseDistrictReportCrimeMeta {
  id: string;
  article: string;
  title: string | null;
  label: string;
  sort_order: number;
  count: number;
  totalLoss: number;
  unspecifiedMethodCount: number;
  methods: CriminalCaseDistrictReportMethodMeta[];
}

export interface CriminalCaseDistrictReportRow {
  districtId: string;
  districtName: string;
  totalCount: number;
  sharePercent: number;
  solvedCount: number;
  solvedRate: number;
  sentToCourtCount: number;
  inInvestigationCount: number;
  wantedCount: number;
  suspendedCount: number;
  terminatedCount: number;
  linkedCount: number;
  unlinkedCount: number;
  linkedPercent: number;
  totalLoss: number;
  resolvedLoss: number;
  avgLoss: number;
  unspecifiedCrimeCount: number;
  crimeCounts: Record<string, number>;
  crimeLoss: Record<string, number>;
  methodCounts: Record<string, Record<string, number>>;
}

export interface CriminalCasesDistrictReportFilters {
  minAmount?: number;
  maxAmount?: number;
  crimeId?: string;
  crimeMethodId?: string;
  proceduralStage?: string;
  platform?: string;
  isSolved?: 'true' | 'false';
  linkState?: 'linked' | 'unlinked';
}

export interface CriminalCaseOutcomeStat {
  status: string | null;
  result: string | null;
  district_id: string | null;
  count: number;
}

export interface CriminalCaseMapStatsResponse {
  total: number;
  totalDamage: number;
  /** Tuman ham, kiber-tuman ham ko'rsatilmagan ishlar soni (tuman yig'indisi + shu = total). */
  unassignedCount: number;
  /** Modda × tuman (JK moddasi; tuman — `byDistrict` dagi bilan bir xil aniqlanadi) */
  byArticle: Array<{ article: string; district_id: string | null; count: number }>;
  /** Kartochka statusi × tergov natijasi × tuman (lotincha; kiritilmagan bo'lsa null) */
  byOutcome: CriminalCaseOutcomeStat[];
  byDistrict: Array<{
    id: string;
    name: string;
    region_id: string | null;
    latitude: number | null;
    longitude: number | null;
    population: number | null;
    count: number;
    totalLoss: number;
    percent: number;
    crimeBreakdown: CrimeCategoryBreakdown;
    crimeLoss: CrimeCategoryBreakdown;
  }>;
  byNeighborhood: Array<{
    id: string;
    name: string;
    district_id: string;
    district_name: string | null;
    latitude: number | null;
    longitude: number | null;
    count: number;
    totalLoss: number;
    percent: number;
    crimeBreakdown: CrimeCategoryBreakdown;
    crimeLoss: CrimeCategoryBreakdown;
  }>;
}

export interface CriminalCaseDistrictReportResponse {
  period: string;
  startDate: string;
  endDate: string;
  summary: Omit<CriminalCaseDistrictReportRow, 'districtId' | 'districtName' | 'sharePercent'>;
  crimeCatalog: CriminalCaseDistrictReportCrimeMeta[];
  rows: CriminalCaseDistrictReportRow[];
}

function getUzsLoss(damageAmount?: string | null, damageCurrency?: string | null): number {
  const num = damageAmount ? Number(damageAmount) : 0;
  if (!Number.isFinite(num) || num <= 0) return 0;
  if (damageCurrency && damageCurrency.toUpperCase() !== 'UZS') return 0;
  return Math.round(num);
}

@Injectable()
export class CriminalCasesStatisticsService {
  constructor(
    @InjectRepository(CriminalCase)
    private readonly criminalCaseRepo: Repository<CriminalCase>,
    @InjectRepository(District)
    private readonly districtRepo: Repository<District>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    @Optional()
    private readonly statsCache?: StatisticsCacheService,
  ) {}

  private resolveDateRange(
    period = 'month',
    startDate?: string,
    endDate?: string,
  ): { start: Date; end: Date } {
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
        start = new Date(end.getTime() - maxSpanMs);
      }
    } else if (['today', 'week', 'month', 'year'].includes(period)) {
      const r = resolveTashkentRange(period, undefined, undefined, now);
      if (r) {
        start = r.start;
        end = r.end;
      }
    }

    return { start, end };
  }

  private matchesDistrictReportFilters(
    c: {
      crime_id: string | null;
      crime_method_id: string | null;
      platform?: string | null;
    },
    ctx: {
      amount: number;
      isSolved: boolean;
      isLinked: boolean;
      stage: string;
    },
    filters?: CriminalCasesDistrictReportFilters,
  ): boolean {
    if (!filters) return true;
    if (filters.minAmount !== undefined && ctx.amount < filters.minAmount) return false;
    if (filters.maxAmount !== undefined && ctx.amount > filters.maxAmount) return false;
    if (filters.crimeId && c.crime_id !== filters.crimeId) return false;
    if (filters.crimeMethodId && c.crime_method_id !== filters.crimeMethodId) return false;
    if (filters.proceduralStage && ctx.stage !== filters.proceduralStage) return false;
    if (filters.platform && c.platform !== filters.platform) return false;
    if (filters.isSolved === 'true' && !ctx.isSolved) return false;
    if (filters.isSolved === 'false' && ctx.isSolved) return false;
    if (filters.linkState === 'linked' && !ctx.isLinked) return false;
    if (filters.linkState === 'unlinked' && ctx.isLinked) return false;
    return true;
  }

  async getDistrictReport(
    period = 'month',
    startDate?: string,
    endDate?: string,
    currentUser?: JwtAccessPayload,
    filters?: CriminalCasesDistrictReportFilters,
  ): Promise<CriminalCaseDistrictReportResponse> {
    const assignedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    if (!this.statsCache) {
      return this.computeDistrictReport(period, startDate, endDate, assignedDistrictIds, filters);
    }
    return this.statsCache.getOrCompute({
      // has_apps (arizalar bilan bog'langanlik) arizalar jadvaliga bog'liq
      domains: ['criminal_cases', 'applications'],
      endpoint: 'cc-district-report',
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
    filters?: CriminalCasesDistrictReportFilters,
  ): Promise<CriminalCaseDistrictReportResponse> {
    const { start, end } = this.resolveDateRange(period, startDate, endDate);

    const ccQb = this.criminalCaseRepo
      .createQueryBuilder('cc')
      .leftJoin('cc.district', 'district')
      .leftJoin('cc.cyber_district', 'cyber_district')
      .leftJoin('cc.crime', 'crime')
      .leftJoin('cc.crime_method', 'crime_method')
      .select('cc.id', 'id')
      .addSelect('cc.district_id', 'district_id')
      .addSelect('district.name', 'district_name')
      .addSelect('cc.cyber_district_id', 'cyber_district_id')
      .addSelect('cyber_district.name', 'cyber_district_name')
      .addSelect('cc.crime_id', 'crime_id')
      .addSelect('crime.article', 'crime_article')
      .addSelect('crime.title', 'crime_title')
      .addSelect('crime.sort_order', 'crime_sort_order')
      .addSelect('cc.crime_method_id', 'crime_method_id')
      .addSelect('crime_method.name', 'crime_method_name')
      .addSelect('crime_method.group_name', 'crime_method_group')
      .addSelect('crime_method.sort_order', 'crime_method_sort_order')
      .addSelect('cc.is_solved', 'is_solved')
      .addSelect('cc.procedural_stage', 'procedural_stage')
      .addSelect('cc.platform', 'platform')
      .addSelect('cc.damage_amount', 'damage_amount')
      .addSelect('cc.damage_currency', 'damage_currency')
      .addSelect(
        `EXISTS (SELECT 1 FROM "applications" a WHERE a."criminal_case_id" = cc."id" AND a."is_deleted" = false)`,
        'has_apps',
      )
      .where('cc.is_deleted = false');

    if (period !== 'all') {
      ccQb.andWhere(
        'COALESCE(cc.initiated_at, cc.registered_at, cc.created_at) BETWEEN :start AND :end',
        {
          start,
          end,
        },
      );
    }

    if (assignedDistrictIds !== null) {
      if (assignedDistrictIds.length > 0) {
        ccQb.andWhere(
          '(cc.district_id IN (:...userDistricts) OR cc.cyber_district_id IN (:...userDistricts))',
          { userDistricts: assignedDistrictIds },
        );
      } else {
        ccQb.andWhere('1 = 0');
      }
    }

    const cases = await ccQb.getRawMany<{
      id: string;
      district_id: string | null;
      district_name: string | null;
      cyber_district_id: string | null;
      cyber_district_name: string | null;
      crime_id: string | null;
      crime_article: string | null;
      crime_title: string | null;
      crime_sort_order: number | null;
      crime_method_id: string | null;
      crime_method_name: string | null;
      crime_method_group: string | null;
      crime_method_sort_order: number | null;
      is_solved: boolean;
      procedural_stage: string | null;
      platform?: string | null;
      damage_amount: string | null;
      damage_currency: string | null;
      has_apps: boolean;
    }>();

    // 1. JK moddalari va faol usullar katalogini tayyorlash
    interface CrimeCatalogAcc {
      id: string;
      article: string;
      title: string | null;
      label: string;
      sort_order: number;
      count: number;
      totalLoss: number;
      unspecifiedMethodCount: number;
      methods: Map<string, CriminalCaseDistrictReportMethodMeta>;
    }
    const crimeCatalogMap = new Map<string, CrimeCatalogAcc>();

    if (typeof this.criminalCaseRepo.manager?.getRepository === 'function') {
      const [dbCrimes, dbMethods] = await Promise.all([
        this.criminalCaseRepo.manager.getRepository(Crime).find({
          where: { scope: 'CRIMINAL_CODE' },
          order: { sort_order: 'ASC', article: 'ASC' },
        }),
        this.criminalCaseRepo.manager.getRepository(CrimeMethod).find({
          where: { is_active: true },
          relations: { crimes: true },
          order: { sort_order: 'ASC', name: 'ASC' },
        }),
      ]);

      for (const c of dbCrimes) {
        const label = (c.article || c.title || 'Noma‘lum').trim();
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
        const linkedCrimes = Array.isArray(m.crimes) && m.crimes.length > 0 ? m.crimes : [];
        for (const c of linkedCrimes) {
          const grp = crimeCatalogMap.get(c.id);
          if (!grp) continue;
          if (!grp.methods.has(m.id)) {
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

    const createEmptyRow = (
      districtId: string,
      districtName: string,
    ): CriminalCaseDistrictReportRow => ({
      districtId,
      districtName,
      totalCount: 0,
      sharePercent: 0,
      solvedCount: 0,
      solvedRate: 0,
      sentToCourtCount: 0,
      inInvestigationCount: 0,
      wantedCount: 0,
      suspendedCount: 0,
      terminatedCount: 0,
      linkedCount: 0,
      unlinkedCount: 0,
      linkedPercent: 0,
      totalLoss: 0,
      resolvedLoss: 0,
      avgLoss: 0,
      unspecifiedCrimeCount: 0,
      crimeCounts: {},
      crimeLoss: {},
      methodCounts: {},
    });

    const rowMap = new Map<string, CriminalCaseDistrictReportRow>();
    for (const d of scopedDistricts) {
      rowMap.set(d.id, createEmptyRow(d.id, d.name || 'Noma‘lum tuman'));
    }

    const summary = createEmptyRow('__SUMMARY__', 'Jami');

    const accumulateRow = (
      target: CriminalCaseDistrictReportRow,
      c: (typeof cases)[number],
      amount: number,
      isSolved: boolean,
      isLinked: boolean,
      stage: string,
    ) => {
      target.totalCount += 1;
      if (isSolved) target.solvedCount += 1;
      if (isLinked) target.linkedCount += 1;
      else target.unlinkedCount += 1;

      if (stage === 'SENT_TO_COURT') target.sentToCourtCount += 1;
      else if (stage === 'IN_INVESTIGATION') target.inInvestigationCount += 1;
      else if (stage === 'WANTED') target.wantedCount += 1;
      else if (stage === 'TERMINATED') target.terminatedCount += 1;
      else target.suspendedCount += 1;

      target.totalLoss += amount;
      if (isSolved) target.resolvedLoss += amount;

      if (!c.crime_id) {
        target.unspecifiedCrimeCount += 1;
      } else {
        const cid = c.crime_id;
        target.crimeCounts[cid] = (target.crimeCounts[cid] || 0) + 1;
        target.crimeLoss[cid] = (target.crimeLoss[cid] || 0) + amount;
        if (!target.methodCounts[cid]) target.methodCounts[cid] = {};
        const methodKey = c.crime_method_id || '__unspecified';
        target.methodCounts[cid][methodKey] = (target.methodCounts[cid][methodKey] || 0) + 1;
      }
    };

    for (const c of cases) {
      const amount = getUzsLoss(c.damage_amount, c.damage_currency);
      const isSolved = Boolean(c.is_solved);
      const isLinked = Boolean(c.has_apps);
      const stage = effectiveProceduralStage(c.procedural_stage, isSolved);

      if (!this.matchesDistrictReportFilters(c, { amount, isSolved, isLinked, stage }, filters)) {
        continue;
      }

      const dId = c.district_id || c.cyber_district_id || UNKNOWN_DISTRICT_ID;
      const dName = c.district_name || c.cyber_district_name || 'Hudud ko‘rsatilmagan';

      let row = rowMap.get(dId);
      if (!row) {
        row = createEmptyRow(dId, dName);
        rowMap.set(dId, row);
      }

      if (c.crime_id) {
        let grp = crimeCatalogMap.get(c.crime_id);
        if (!grp) {
          const label = (c.crime_article || c.crime_title || 'Noma‘lum').trim();
          grp = {
            id: c.crime_id,
            article: c.crime_article || label,
            title: c.crime_title || null,
            label,
            sort_order: c.crime_sort_order ?? 999,
            count: 0,
            totalLoss: 0,
            unspecifiedMethodCount: 0,
            methods: new Map(),
          };
          crimeCatalogMap.set(c.crime_id, grp);
        }
        grp.count += 1;
        grp.totalLoss += amount;
        if (c.crime_method_id && c.crime_method_name) {
          let mAcc = grp.methods.get(c.crime_method_id);
          if (!mAcc) {
            mAcc = {
              id: c.crime_method_id,
              name: c.crime_method_name,
              group_name: c.crime_method_group || null,
              sort_order: c.crime_method_sort_order ?? 999,
              count: 0,
              totalLoss: 0,
            };
            grp.methods.set(c.crime_method_id, mAcc);
          }
          mAcc.count += 1;
          mAcc.totalLoss += amount;
        } else {
          grp.unspecifiedMethodCount += 1;
        }
      }

      accumulateRow(row, c, amount, isSolved, isLinked, stage);
      accumulateRow(summary, c, amount, isSolved, isLinked, stage);
    }

    const districtOrderIndex = new Map<string, number>();
    QASHQADARYO_ORDERED_DISTRICTS.forEach((name, idx) =>
      districtOrderIndex.set(name.toLowerCase(), idx),
    );

    const finalizeRates = (r: CriminalCaseDistrictReportRow) => {
      r.sharePercent =
        summary.totalCount > 0 ? Math.round((r.totalCount / summary.totalCount) * 1000) / 10 : 0;
      r.solvedRate = r.totalCount > 0 ? Math.round((r.solvedCount / r.totalCount) * 100) : 0;
      r.linkedPercent = r.totalCount > 0 ? Math.round((r.linkedCount / r.totalCount) * 100) : 0;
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

    // Faqat amalda ishi bor moddalarni jadval ustuni sifatida chiqaramiz (ortiqcha bo'sh ustunlar bo'lmasligi uchun)
    const activeCrimes = Array.from(crimeCatalogMap.values()).filter(
      (c) => c.count > 0 && (!filters?.crimeId || c.id === filters.crimeId),
    );
    const catalogPool =
      activeCrimes.length > 0
        ? activeCrimes
        : Array.from(crimeCatalogMap.values())
            .filter((c) => !filters?.crimeId || c.id === filters.crimeId)
            .slice(0, 4);

    const crimeCatalog: CriminalCaseDistrictReportCrimeMeta[] = catalogPool
      .sort((a, b) => b.count - a.count || a.sort_order - b.sort_order)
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
    filters?: CriminalCasesDistrictReportFilters;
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

    const wb = new ExcelJS.Workbook();
    wb.creator = 'E-cyber';
    wb.created = new Date();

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
          | CriminalCaseDistrictReportRow
          | (CriminalCaseDistrictReportResponse['summary'] & {
              districtName: string;
              sharePercent: number;
            }),
        idx: number,
      ) => string | number;
    }

    const cols: ColSpec[] = [
      { header: '№', key: 'num', width: 6, getVal: (_r, idx) => (idx === -1 ? '' : idx + 1) },
      { header: 'Shahar / Tuman', key: 'districtName', width: 22, getVal: (r) => r.districtName },
      {
        header: 'Jami J/I',
        key: 'totalCount',
        width: 12,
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
    }

    if (report.summary.unspecifiedCrimeCount > 0) {
      cols.push({
        header: 'Belgilanmagan',
        key: 'unspecifiedCrimeCount',
        width: 14,
        numFmt: '#,##0',
        getVal: (r) => r.unspecifiedCrimeCount,
      });
    }

    cols.push(
      {
        header: 'Fosh etilgan',
        key: 'solvedCount',
        width: 13,
        numFmt: '#,##0',
        getVal: (r) => r.solvedCount,
      },
      {
        header: 'Fosh (%)',
        key: 'solvedRate',
        width: 10,
        numFmt: '0',
        getVal: (r) => r.solvedRate,
      },
      {
        header: 'Sudga yuborildi',
        key: 'sentToCourtCount',
        width: 15,
        numFmt: '#,##0',
        getVal: (r) => r.sentToCourtCount,
      },
      {
        header: 'Tergovda',
        key: 'inInvestigationCount',
        width: 12,
        numFmt: '#,##0',
        getVal: (r) => r.inInvestigationCount,
      },
      {
        header: 'To‘xtatilgan',
        key: 'suspendedCount',
        width: 13,
        numFmt: '#,##0',
        getVal: (r) => r.suspendedCount,
      },
      {
        header: 'Ariza bog‘langan',
        key: 'linkedCount',
        width: 16,
        numFmt: '#,##0',
        getVal: (r) => r.linkedCount,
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
      filterParts.push(`JK moddasi: ${c ? c.article : params.filters.crimeId}`);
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
    if (params.filters?.proceduralStage) {
      filterParts.push(`Bosqich: ${params.filters.proceduralStage}`);
    }
    if (params.filters?.platform) filterParts.push(`Platforma: ${params.filters.platform}`);
    if (params.filters?.isSolved === 'true') filterParts.push('Fosh etilgan');
    if (params.filters?.isSolved === 'false') filterParts.push('Fosh etilmagan');
    if (params.filters?.linkState === 'linked') filterParts.push('Ariza bog‘langan');
    if (params.filters?.linkState === 'unlinked') filterParts.push('Ariza bog‘lanmagan');
    if (filterParts.length > 0) {
      ws1.addRow({});
      const noteRow = ws1.addRow({
        districtName: sanitizeExcelValue(`Qo‘llanilgan filtrlar: ${filterParts.join(' | ')}`),
      });
      noteRow.getCell(2).font = { italic: true, size: 9, color: { argb: 'FF475569' } };
    }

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
    const fileName = `Jinoyat_Ishlari_Tumanlar_Statistikasi_${safePeriod}_${dateTag}.xlsx`;
    params.res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    params.res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    await wb.xlsx.write(params.res);
    params.res.end();
  }

  async getMapStats(
    params: { period?: string; startDate?: string; endDate?: string; crimeMethodId?: string },
    currentUser?: JwtAccessPayload,
  ): Promise<CriminalCaseMapStatsResponse> {
    const period = params.period || 'month';
    const normalizedMethodId = params.crimeMethodId?.trim() || undefined;
    const nextParams = { ...params, crimeMethodId: normalizedMethodId };
    const assignedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    if (!this.statsCache) {
      return this.computeMapStats(nextParams, assignedDistrictIds);
    }
    return this.statsCache.getOrCompute({
      domains: ['criminal_cases'],
      // v3: byOutcome qo'shildi (javob tuzilishi o'zgarganda versiyani oshiring)
      endpoint: 'cc-map-stats:v3',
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
  ): Promise<CriminalCaseMapStatsResponse> {
    const period = params.period || 'month';
    const { start, end } = this.resolveDateRange(period, params.startDate, params.endDate);

    const ccQb = this.criminalCaseRepo
      .createQueryBuilder('cc')
      .leftJoin('cc.district', 'district')
      .leftJoin('cc.cyber_district', 'cyber_district')
      .leftJoin('cc.neighborhood', 'neighborhood')
      .leftJoin('cc.crime', 'crime')
      .select('cc.id', 'id')
      .addSelect('cc.district_id', 'district_id')
      .addSelect('district.name', 'district_name')
      .addSelect('cc.cyber_district_id', 'cyber_district_id')
      .addSelect('cyber_district.name', 'cyber_district_name')
      .addSelect('cc.neighborhood_id', 'neighborhood_id')
      .addSelect('neighborhood.name', 'neighborhood_name')
      .addSelect('neighborhood.district_id', 'neighborhood_district_id')
      .addSelect('neighborhood.latitude', 'neighborhood_latitude')
      .addSelect('neighborhood.longitude', 'neighborhood_longitude')
      .addSelect('cc.damage_amount', 'damage_amount')
      .addSelect('cc.damage_currency', 'damage_currency')
      .addSelect('cc.crime_article_raw', 'case_article')
      .addSelect('cc.card_approval_status', 'card_status')
      .addSelect('cc.investigation_result', 'case_result')
      .addSelect('cc.crime_method_id', 'crime_method_id')
      .addSelect('crime.article', 'crime_article')
      .addSelect('crime.title', 'crime_title')
      .where('cc.is_deleted = false');

    if (period !== 'all') {
      ccQb.andWhere(
        'COALESCE(cc.initiated_at, cc.registered_at, cc.created_at) BETWEEN :start AND :end',
        { start, end },
      );
    }

    if (params.crimeMethodId) {
      ccQb.andWhere('cc.crime_method_id = :crimeMethodId', {
        crimeMethodId: params.crimeMethodId,
      });
    }

    if (assignedDistrictIds !== null) {
      if (assignedDistrictIds.length > 0) {
        ccQb.andWhere(
          '(cc.district_id IN (:...userDistricts) OR cc.cyber_district_id IN (:...userDistricts))',
          { userDistricts: assignedDistrictIds },
        );
      } else {
        ccQb.andWhere('1 = 0');
      }
    }

    const [cases, allDistrictsRaw] = await Promise.all([
      ccQb.getRawMany<{
        id: string;
        district_id: string | null;
        district_name: string | null;
        cyber_district_id: string | null;
        cyber_district_name: string | null;
        neighborhood_id: string | null;
        neighborhood_name: string | null;
        neighborhood_district_id: string | null;
        neighborhood_latitude: number | string | null;
        neighborhood_longitude: number | string | null;
        damage_amount: string | null;
        damage_currency: string | null;
        case_article: string | null;
        card_status: string | null;
        case_result: string | null;
        crime_method_id: string | null;
        crime_article: string | null;
        crime_title: string | null;
      }>(),
      this.districtRepo.find({
        relations: { region: true },
        order: { name: 'ASC' },
      }),
    ]);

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

    let totalDamage = 0;
    let unassignedCount = 0;
    const articleMap = new Map<
      string,
      { article: string; district_id: string | null; count: number }
    >();
    const outcomeMap = new Map<string, CriminalCaseOutcomeStat>();
    for (const c of cases) {
      const loss = getUzsLoss(c.damage_amount, c.damage_currency);
      totalDamage += loss;
      const crimeCategory = classifyCrimeCategory(c.crime_article || c.case_article, c.crime_title);

      const resolvedDistrictId =
        (c.district_id && districtMap.has(c.district_id) ? c.district_id : null) ||
        (c.cyber_district_id && districtMap.has(c.cyber_district_id) ? c.cyber_district_id : null);
      // Hudud ko'rsatilmagan yoki qamrovdan tashqari tuman: tumanlar yig'indisi + shu = jami
      if (!resolvedDistrictId) unassignedCount++;

      const article = c.crime_article?.trim() || c.case_article?.trim() || 'Ko‘rsatilmagan';
      const aKey = `${resolvedDistrictId ?? '-'}|${article}`;
      const a = articleMap.get(aKey) || { article, district_id: resolvedDistrictId, count: 0 };
      a.count++;
      articleMap.set(aKey, a);

      const status = toOutcomeLabel(c.card_status);
      const result = toOutcomeLabel(c.case_result);
      const oKey = `${resolvedDistrictId ?? '-'}|${status ?? ''}|${result ?? ''}`.toLowerCase();
      const o = outcomeMap.get(oKey) || {
        status,
        result,
        district_id: resolvedDistrictId,
        count: 0,
      };
      o.count++;
      outcomeMap.set(oKey, o);

      if (resolvedDistrictId) {
        const entry = districtMap.get(resolvedDistrictId)!;
        entry.count += 1;
        entry.totalLoss += loss;
        entry.crimeBreakdown[crimeCategory] += 1;
        entry.crimeLoss[crimeCategory] += loss;
        if (c.crime_method_id) {
          const mKey = `${crimeCategory}:${c.crime_method_id}`;
          entry.methodCounts[mKey] = (entry.methodCounts[mKey] || 0) + 1;
        }
      }

      if (c.neighborhood_id && c.neighborhood_name) {
        const existing = neighborhoodMap.get(c.neighborhood_id) || {
          id: c.neighborhood_id,
          name: c.neighborhood_name,
          district_id:
            c.neighborhood_district_id ||
            resolvedDistrictId ||
            c.district_id ||
            c.cyber_district_id ||
            '',
          district_name:
            (c.neighborhood_district_id
              ? districtMap.get(c.neighborhood_district_id)?.name
              : null) ||
            (resolvedDistrictId ? districtMap.get(resolvedDistrictId)?.name : null) ||
            c.district_name ||
            c.cyber_district_name ||
            null,
          latitude:
            c.neighborhood_latitude !== null && c.neighborhood_latitude !== undefined
              ? Number(c.neighborhood_latitude)
              : null,
          longitude:
            c.neighborhood_longitude !== null && c.neighborhood_longitude !== undefined
              ? Number(c.neighborhood_longitude)
              : null,
          count: 0,
          totalLoss: 0,
          crimeBreakdown: createEmptyCrimeBreakdown(),
          crimeLoss: createEmptyCrimeBreakdown(),
        };
        existing.count += 1;
        existing.totalLoss += loss;
        existing.crimeBreakdown[crimeCategory] += 1;
        existing.crimeLoss[crimeCategory] += loss;
        neighborhoodMap.set(c.neighborhood_id, existing);
      }
    }

    const total = cases.length;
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
      byArticle: Array.from(articleMap.values()),
      byOutcome: Array.from(outcomeMap.values()),
      byDistrict,
      byNeighborhood,
    };
  }

  async getNeighborhoodCases(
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

    const period = params.period || 'month';
    const { start, end } = this.resolveDateRange(period, params.startDate, params.endDate);

    const qb = this.criminalCaseRepo
      .createQueryBuilder('cc')
      .leftJoin('cc.crime', 'crime')
      .select('cc.id', 'id')
      .addSelect('cc.case_number', 'case_number')
      .addSelect('cc.victim_full_name', 'victim_full_name')
      .addSelect('cc.fabula', 'fabula')
      .addSelect('cc.damage_amount', 'damage_amount')
      .addSelect('cc.damage_currency', 'damage_currency')
      .addSelect('cc.crime_article_raw', 'case_article')
      .addSelect('cc.crime_method_id', 'crime_method_id')
      .addSelect('crime.article', 'crime_article')
      .addSelect('crime.title', 'crime_title')
      .addSelect('cc.initiated_at', 'initiated_at')
      .addSelect('cc.registered_at', 'registered_at')
      .addSelect('cc.created_at', 'created_at')
      .addSelect('cc.is_solved', 'is_solved')
      .addSelect('cc.procedural_stage', 'procedural_stage')
      .where('cc.is_deleted = false')
      .andWhere('cc.neighborhood_id = :neighborhoodId', { neighborhoodId })
      .orderBy('COALESCE(cc.initiated_at, cc.registered_at, cc.created_at)', 'DESC')
      .limit(250);

    if (period !== 'all') {
      qb.andWhere(
        'COALESCE(cc.initiated_at, cc.registered_at, cc.created_at) BETWEEN :start AND :end',
        { start, end },
      );
    }

    if (assignedDistrictIds !== null) {
      qb.andWhere(
        '(cc.district_id IN (:...userDistricts) OR cc.cyber_district_id IN (:...userDistricts))',
        { userDistricts: assignedDistrictIds },
      );
    }

    if (params.crimeMethodId) {
      qb.andWhere('cc.crime_method_id = :crimeMethodId', {
        crimeMethodId: params.crimeMethodId,
      });
    }

    const rows = await qb.getRawMany<{
      id: string;
      case_number: string | null;
      victim_full_name: string | null;
      fabula: string | null;
      damage_amount: string | null;
      damage_currency: string | null;
      case_article: string | null;
      crime_article: string | null;
      crime_title: string | null;
      initiated_at: Date | string | null;
      registered_at: Date | string | null;
      created_at: Date | string | null;
      is_solved: boolean;
      procedural_stage: string | null;
    }>();

    const categoryFilter =
      params.crimeCategory === 'fraud' ||
      params.crimeCategory === 'theft' ||
      params.crimeCategory === 'other'
        ? params.crimeCategory
        : null;

    const filtered = categoryFilter
      ? rows.filter(
          (r) =>
            classifyCrimeCategory(r.crime_article || r.case_article, r.crime_title) ===
            categoryFilter,
        )
      : rows;

    return filtered.map((r) => {
      const rawFabula = r.fabula?.trim() || null;
      const dt = r.initiated_at || r.registered_at || r.created_at;
      return {
        id: r.id,
        case_number: r.case_number || null,
        victim_full_name: r.victim_full_name?.trim() || null,
        fabula: rawFabula && rawFabula.length > 500 ? `${rawFabula.slice(0, 500)}…` : rawFabula,
        crime_article: r.crime_article || r.case_article || null,
        crime_title: r.crime_title || null,
        amount: getUzsLoss(r.damage_amount, r.damage_currency),
        date: dt instanceof Date ? dt.toISOString() : dt ? String(dt) : null,
        is_solved: Boolean(r.is_solved),
        procedural_stage: r.procedural_stage || null,
      };
    });
  }
}

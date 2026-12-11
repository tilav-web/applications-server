import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository, SelectQueryBuilder } from 'typeorm';

import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { classifyCrimeCategory } from '../../common/utils/crime-category.util';
import { getAllowedDistrictIds } from '../../common/utils/district-scope.util';
import { Application } from '../applications/application.entity';
import { ApplicationsStatisticsService } from '../applications/applications-statistics.service';
import { CriminalCase } from '../criminal-cases/entities/criminal-case.entity';
import { User } from '../users/user.entity';
import type {
  AnalyticalReportAgeGroups,
  AnalyticalReportCountItem,
  AnalyticalReportData,
} from './analytical-report.types';
import { latinToCyrillic, shiftIsoYear, splitTopItems } from './analytical-report.util';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const TOP_DISTRICTS = 7;
const TOP_METHODS = 8;
const TOP_OTHER_ARTICLES = 3;

/** Bazada bo'lmagan bo'limlar uchun namunaviy matnlar — xodim dialogda yangilaydi. */
export const DEFAULT_INVESTIGATION_TEXT = [
  'Жорий йил ___ ойининг ўтган даврида ___ та кам аҳамиятли жиноят ишлари тугатилди.',
  'Маълумот учун ой охирига қадар жами ___ та жиноят ишлари тугатилиши кутилмоқда.',
].join('\n');

export const DEFAULT_APK_TEXT =
  'Тадбир бошидан вилоят миқёсида __.__.____ йил ҳолатига кўра ___ дан ортиқ аҳолининг мобил телефонларига АПК Қўриқчи иловаси ўрнатиб берилди.';

export const DEFAULT_CLOSING_TEXT =
  'Келгусида “АПК қўриқчи” иловасини барча аҳолимизга улаб, қурилмалар хавфсизлигини таъминласак, тарғибот ишларини юқори даражада ташкиллаштирсак, йил якунига қадар кибержиноятларни янада камайтира оламиз.';

const lowerFirst = (s: string) => (s ? s.charAt(0).toLowerCase() + s.slice(1) : s);

function localDayStart(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d, 0, 0, 0, 0);
}

function localDayEnd(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d, 23, 59, 59, 999);
}

@Injectable()
export class AnalyticalReportService {
  constructor(
    @InjectRepository(Application)
    private readonly applicationRepo: Repository<Application>,
    @InjectRepository(CriminalCase)
    private readonly criminalCaseRepo: Repository<CriminalCase>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly applicationsStatistics: ApplicationsStatisticsService,
  ) {}

  async getSummary(
    startDate: string | undefined,
    endDate: string | undefined,
    currentUser?: JwtAccessPayload,
  ): Promise<AnalyticalReportData> {
    if (!startDate || !endDate || !ISO_DATE.test(startDate) || !ISO_DATE.test(endDate)) {
      throw new BadRequestException('startDate va endDate YYYY-MM-DD formatida bo‘lishi kerak');
    }
    if (startDate > endDate) {
      throw new BadRequestException(
        'Boshlanish sanasi tugash sanasidan keyin bo‘lishi mumkin emas',
      );
    }

    const scope = await getAllowedDistrictIds(this.userRepo, currentUser);
    const prevStart = shiftIsoYear(startDate, -1);
    const prevEnd = shiftIsoYear(endDate, -1);

    const [stats, prevApplications, crimesNow, crimesPrev, victimsAge] = await Promise.all([
      this.applicationsStatistics.getStatistics('custom', startDate, endDate, currentUser),
      this.countApplications(prevStart, prevEnd, scope),
      this.loadCriminalCases(startDate, endDate, scope),
      this.loadCriminalCases(prevStart, prevEnd, scope),
      this.countVictimsByAge(startDate, endDate, scope),
    ]);

    const totalApplications = stats.summary.totalApplications;
    const repeat = totalApplications - (stats.byRepeatType?.primary ?? totalApplications);

    const districts = splitTopItems(
      (stats.byDistrict ?? []).map((d: { name: string; count: number }) => ({
        label: latinToCyrillic(d.name),
        count: d.count,
      })),
      TOP_DISTRICTS,
    ).top;

    // Usullar: bir xil usul bir nechta modda ostida bo'lishi mumkin — nomi bo'yicha jamlanadi.
    const methodTotals = new Map<string, number>();
    for (const grp of stats.byCrimeAndMethod ?? []) {
      for (const m of grp.methods ?? []) {
        methodTotals.set(m.name, (methodTotals.get(m.name) ?? 0) + m.count);
      }
    }
    const methodItems: AnalyticalReportCountItem[] = Array.from(methodTotals.entries()).map(
      ([name, count]) => ({ label: lowerFirst(latinToCyrillic(name)), count }),
    );
    const methodSplit = splitTopItems(methodItems, TOP_METHODS);
    const methodsCounted = methodItems.reduce((s, m) => s + m.count, 0);
    const methodsOther = methodSplit.rest + Math.max(0, totalApplications - methodsCounted);

    const otherSplit = splitTopItems(crimesNow.otherArticles, TOP_OTHER_ARTICLES);

    return {
      startDate,
      endDate,
      applications: {
        total: totalApplications,
        prevTotal: prevApplications,
        repeat,
        topDistricts: districts,
      },
      crimes: {
        total: crimesNow.total,
        prevTotal: crimesPrev.total,
        theft: crimesNow.theft,
        fraud: crimesNow.fraud,
        otherArticles: otherSplit.top,
        otherRest: otherSplit.rest,
      },
      methods: methodSplit.top,
      methodsOther,
      solved: { operative: crimesNow.solved, ic: null },
      damage: { total: Math.round(stats.summary.totalLoss || 0), recovered: null },
      victimsAge,
      investigationText: DEFAULT_INVESTIGATION_TEXT,
      apkText: DEFAULT_APK_TEXT,
      closingText: DEFAULT_CLOSING_TEXT,
    };
  }

  private applyAppScope(qb: SelectQueryBuilder<Application>, scope: string[] | null) {
    if (scope === null) return;
    if (scope.length > 0) qb.andWhere('app.district_id IN (:...scope)', { scope });
    else qb.andWhere('1 = 0');
  }

  private async countApplications(start: string, end: string, scope: string[] | null) {
    const qb = this.applicationRepo
      .createQueryBuilder('app')
      .where('app.is_deleted = false')
      .andWhere('COALESCE(app.date, app.created_at) BETWEEN :start AND :end', {
        start: localDayStart(start),
        end: localDayEnd(end),
      });
    this.applyAppScope(qb, scope);
    return qb.getCount();
  }

  private async loadCriminalCases(start: string, end: string, scope: string[] | null) {
    const qb = this.criminalCaseRepo
      .createQueryBuilder('cc')
      .leftJoin('cc.crime', 'crime')
      .select('crime.article', 'article')
      .addSelect('crime.title', 'title')
      .addSelect('cc.crime_article_raw', 'raw_article')
      .addSelect('COUNT(*)', 'count')
      .addSelect('SUM(CASE WHEN cc.is_solved THEN 1 ELSE 0 END)', 'solved')
      .where('cc.is_deleted = false')
      .andWhere(
        'COALESCE(cc.initiated_at, cc.registered_at, cc.created_at) BETWEEN :start AND :end',
        {
          start: localDayStart(start),
          end: localDayEnd(end),
        },
      )
      .groupBy('crime.article')
      .addGroupBy('crime.title')
      .addGroupBy('cc.crime_article_raw');
    if (scope !== null) {
      if (scope.length > 0) {
        qb.andWhere('(cc.district_id IN (:...scope) OR cc.cyber_district_id IN (:...scope))', {
          scope,
        });
      } else {
        qb.andWhere('1 = 0');
      }
    }

    const rows = await qb.getRawMany<{
      article: string | null;
      title: string | null;
      raw_article: string | null;
      count: string;
      solved: string;
    }>();

    let total = 0;
    let theft = 0;
    let fraud = 0;
    let solved = 0;
    const other = new Map<string, number>();
    for (const r of rows) {
      const count = Number(r.count) || 0;
      const article = r.article || r.raw_article || '';
      total += count;
      solved += Number(r.solved) || 0;
      const category = classifyCrimeCategory(article, r.title);
      if (category === 'theft') theft += count;
      else if (category === 'fraud') fraud += count;
      else {
        const label = r.title
          ? `${lowerFirst(latinToCyrillic(r.title))}${article ? ` (${latinToCyrillic(article)})` : ''}`
          : latinToCyrillic(article) || 'бошқа';
        other.set(label, (other.get(label) ?? 0) + count);
      }
    }

    return {
      total,
      theft,
      fraud,
      solved,
      otherArticles: Array.from(other.entries()).map(([label, count]) => ({ label, count })),
    };
  }

  private async countVictimsByAge(
    start: string,
    end: string,
    scope: string[] | null,
  ): Promise<AnalyticalReportAgeGroups> {
    const ageExpr =
      "DATE_PART('year', AGE(COALESCE(app.date, app.created_at)::date, citizen.birth_date))";
    const qb = this.applicationRepo
      .createQueryBuilder('app')
      .innerJoin('app.citizen', 'citizen')
      .select(
        `CASE
          WHEN ${ageExpr} < 18 THEN 'under18'
          WHEN ${ageExpr} <= 30 THEN 'from18to30'
          WHEN ${ageExpr} <= 40 THEN 'from31to40'
          WHEN ${ageExpr} <= 50 THEN 'from41to50'
          WHEN ${ageExpr} <= 60 THEN 'from51to60'
          ELSE 'over60' END`,
        'bucket',
      )
      .addSelect('COUNT(DISTINCT app.citizen_id)', 'count')
      .where('app.is_deleted = false')
      .andWhere('citizen.birth_date IS NOT NULL')
      .andWhere('COALESCE(app.date, app.created_at) BETWEEN :start AND :end', {
        start: localDayStart(start),
        end: localDayEnd(end),
      })
      .groupBy('bucket');
    this.applyAppScope(qb, scope);

    const rows = await qb.getRawMany<{ bucket: keyof AnalyticalReportAgeGroups; count: string }>();
    const groups: AnalyticalReportAgeGroups = {
      under18: 0,
      from18to30: 0,
      from31to40: 0,
      from41to50: 0,
      from51to60: 0,
      over60: 0,
    };
    for (const r of rows) {
      if (r.bucket in groups) groups[r.bucket] = Number(r.count) || 0;
    }
    return groups;
  }
}

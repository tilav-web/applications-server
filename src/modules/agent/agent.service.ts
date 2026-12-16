import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';

import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { getAllowedDistrictIds } from '../../common/utils/district-scope.util';
import { ApplicationsService } from '../applications/applications.service';
import {
  ApplicationsReportsService,
  type OperationalMatrixRow,
} from '../applications/reports/applications-reports.service';
import { AuditService } from '../audit/audit.service';
import { CriminalCasesService } from '../criminal-cases/criminal-cases.service';
import { IntelligenceService } from '../intelligence/intelligence.service';
import { StatisticsCacheService, type StatsDomain } from '../redis/statistics-cache.service';
import { User } from '../users/user.entity';
import { type AgentDateRangeInput, resolveAgentRange } from './agent-period.util';
import type { AgentPeriod } from './dto/agent-query.dto';

export interface AgentKpiItem {
  label: string;
  value: string;
  tone?: 'default' | 'primary' | 'danger' | 'warning' | 'success';
}

export interface AgentActionLink {
  label: string;
  route: string;
}

export interface AgentFactsResponse {
  topic: string;
  kpis: AgentKpiItem[];
  summary: string;
  highlights: string[];
  links: AgentActionLink[];
  facts: Record<string, unknown>;
}

function fmtNum(val: number | null | undefined): string {
  const n = Number(val ?? 0);
  if (!Number.isFinite(n)) return '0';
  return Math.round(n)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

function fmtMoneyUzs(val: number | null | undefined): string {
  const n = Number(val ?? 0);
  if (!Number.isFinite(n) || n === 0) return '0 so‘m';
  if (n >= 1_000_000_000) {
    return `${(n / 1_000_000_000).toFixed(2)} mlrd so‘m`;
  }
  if (n >= 1_000_000) {
    return `${(n / 1_000_000).toFixed(1)} mln so‘m`;
  }
  return `${fmtNum(n)} so‘m`;
}

type DailyBreakdownRow = Pick<
  OperationalMatrixRow,
  | 'district_name'
  | 'daily_total'
  | 'daily_fraud'
  | 'daily_theft'
  | 'daily_insult'
  | 'daily_photo_distribution'
  | 'daily_mistake_transfer'
  | 'daily_other'
>;

/**
 * Bugungi arizalarni jinoyat turi bo'yicha bir gapda tasvirlaydi — agent bu gapni ovoz bilan
 * o'qiydi ("Qarshi shahri bo'yicha bugun 11 ta ariza kelib tushgan: ulardan 3 tasi firibgarlik...").
 */
export function describeDailyBreakdown(r: DailyBreakdownRow): string {
  if (!r.daily_total) {
    return `${r.district_name} bo‘yicha bugun ariza kelib tushmagan.`;
  }
  const parts: Array<[number, string]> = [
    [r.daily_fraud, 'firibgarlik'],
    [r.daily_theft, 'o‘g‘rilik'],
    [r.daily_insult, 'haqorat'],
    [r.daily_photo_distribution, 'rasm tarqatish'],
    [r.daily_mistake_transfer, 'adashib o‘tkazilgan pul'],
  ];
  const named = parts.filter(([n]) => n > 0).map(([n, label]) => `${n} tasi ${label}`);
  if (named.length === 0) {
    return `${r.district_name} bo‘yicha bugun ${r.daily_total} ta ariza kelib tushgan.`;
  }
  if (r.daily_other > 0) named.push(`${r.daily_other} tasi boshqa turdagi`);
  const list =
    named.length === 1
      ? named[0]
      : `${named.slice(0, -1).join(', ')} va ${named[named.length - 1]}`;
  return `${r.district_name} bo‘yicha bugun ${r.daily_total} ta ariza kelib tushgan: ulardan ${list}.`;
}

function normDistrictName(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[‘’ʻʼ'`´]/g, '')
    .replace(/\b(tumani|tuman|shahri|shahar|tum\.?|sh\.?|t\.?)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

@Injectable()
export class AgentService {
  constructor(
    private readonly applicationsService: ApplicationsService,
    private readonly reportsService: ApplicationsReportsService,
    private readonly intelligenceService: IntelligenceService,
    private readonly criminalCasesService: CriminalCasesService,
    private readonly auditService: AuditService,
    @Optional() private readonly statsCache?: StatisticsCacheService,
    @Optional()
    @InjectRepository(User)
    private readonly userRepo?: Repository<User>,
  ) {}

  private async withCachedFacts(
    endpoint: string,
    domains: StatsDomain[],
    params: Record<string, unknown>,
    ttlSeconds: number,
    currentUser: JwtAccessPayload | undefined,
    compute: () => Promise<AgentFactsResponse>,
  ): Promise<AgentFactsResponse> {
    if (!this.statsCache || !this.userRepo) {
      return compute();
    }
    const allowedIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    const scopeKey = this.statsCache.buildScopeKey(allowedIds);
    return this.statsCache.getOrCompute<AgentFactsResponse>({
      domains,
      endpoint: `agent_${endpoint}`,
      scopeKey,
      params,
      includeDayBucket: true,
      ttlSeconds,
      compute,
    });
  }

  async getOverview(
    period: AgentPeriod = 'month',
    currentUser?: JwtAccessPayload,
    dates?: AgentDateRangeInput,
  ): Promise<AgentFactsResponse> {
    const range = resolveAgentRange(period, dates?.dateFrom, dates?.dateTo);
    return this.withCachedFacts(
      'overview',
      ['applications'],
      { period, dateFrom: range.dateFrom ?? null, dateTo: range.dateTo ?? null },
      45,
      currentUser,
      () => this.computeOverview(period, currentUser, dates),
    );
  }

  private async computeOverview(
    period: AgentPeriod,
    currentUser?: JwtAccessPayload,
    dates?: AgentDateRangeInput,
  ): Promise<AgentFactsResponse> {
    const range = resolveAgentRange(period, dates?.dateFrom, dates?.dateTo);
    const periodLabel = range.label;
    const stats = await this.applicationsService.getStatistics(
      range.custom ? 'custom' : period,
      range.custom ? range.dateFrom : undefined,
      range.custom ? range.dateTo : undefined,
      currentUser,
    );
    const s = stats.summary;

    const topDistricts = [...(stats.byDistrict ?? [])]
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);
    const topCrimes = [...(stats.byCrime ?? [])].sort((a, b) => b.count - a.count).slice(0, 4);

    const changePct = s.comparison?.totalPercentChange ?? 0;
    const changeSign = changePct > 0 ? `+${changePct.toFixed(1)}%` : `${changePct.toFixed(1)}%`;

    const kpis: AgentKpiItem[] = [
      { label: `Arizalar (${periodLabel})`, value: fmtNum(s.totalApplications), tone: 'primary' },
      { label: 'Jami zarar', value: fmtMoneyUzs(s.totalLoss), tone: 'danger' },
      { label: 'Jarayonda', value: fmtNum(s.inProgressApplications), tone: 'warning' },
      {
        label: 'Hal qilingan',
        value: `${fmtNum(s.resolvedApplications)} (${Math.round(s.resolutionRate ?? 0)}%)`,
        tone: 'success',
      },
    ];

    const topDistLine = topDistricts[0]
      ? `Eng ko‘p murojaat ${topDistricts[0].name} hissasiga to‘g‘ri keladi (${fmtNum(topDistricts[0].count)} ta, ${fmtMoneyUzs(topDistricts[0].totalLoss)}).`
      : 'Tumanlar kesimida murojaatlar qayd etilmagan.';

    const highlights: string[] = [];
    if (topDistricts.length > 0) {
      highlights.push(
        `Top hududlar: ${topDistricts
          .slice(0, 3)
          .map((d) => `${d.name} (${d.count} ta)`)
          .join(', ')}.`,
      );
    }
    if (topCrimes.length > 0) {
      highlights.push(
        `Asosiy moddalar: ${topCrimes
          .slice(0, 3)
          .map((c) => `${c.article} (${c.count} ta)`)
          .join(', ')}.`,
      );
    }
    if (s.comparison) {
      highlights.push(`Oldingi davrga nisbatan arizalar dinamikasi: ${changeSign}.`);
    }

    const links: AgentActionLink[] = [
      { label: 'Statistika sahifasi', route: '/reports?tab=applications' },
      { label: 'Arizalar ro‘yxati', route: '/applications' },
    ];
    if (topDistricts[0]?.id) {
      links.push({
        label: `${topDistricts[0].name} arizalari`,
        route: `/applications?district_id=${encodeURIComponent(topDistricts[0].id)}`,
      });
    }

    return {
      topic: `Umumiy statistika (${periodLabel})`,
      kpis,
      summary: `${periodLabel} davomida jami ${fmtNum(s.totalApplications)} ta ariza kelib tushgan, umumiy zarar ${fmtMoneyUzs(s.totalLoss)}. ${topDistLine}`,
      highlights,
      links,
      facts: {
        period: periodLabel,
        ...(range.custom ? { date_from: range.dateFrom, date_to: range.dateTo } : {}),
        totalApplications: s.totalApplications,
        newApplications: s.newApplications,
        inProgress: s.inProgressApplications,
        resolved: s.resolvedApplications,
        rejected: s.rejectedApplications,
        resolutionRatePercent: s.resolutionRate,
        totalLossUzs: s.totalLoss,
        percentChangeVsPrevPeriod: changePct,
        topDistricts: topDistricts.map((d) => ({
          name: d.name,
          count: d.count,
          lossUzs: d.totalLoss,
        })),
        topCrimes: topCrimes.map((c) => ({ article: c.article, count: c.count })),
      },
    };
  }

  async getDistrictBrief(
    districtId?: string,
    districtName?: string,
    currentUser?: JwtAccessPayload,
  ): Promise<AgentFactsResponse> {
    const cleanId = districtId?.trim() || '';
    const cleanName = districtName?.trim() || '';
    return this.withCachedFacts(
      'district_brief',
      ['applications', 'criminal_cases'],
      { districtId: cleanId, districtName: normDistrictName(cleanName) },
      60,
      currentUser,
      () => this.computeDistrictBrief(districtId, districtName, currentUser),
    );
  }

  private async computeDistrictBrief(
    districtId?: string,
    districtName?: string,
    currentUser?: JwtAccessPayload,
  ): Promise<AgentFactsResponse> {
    const matrix = await this.reportsService.getOperationalMatrix({}, currentUser);
    const cleanId = districtId?.trim();
    const cleanName = districtName?.trim() || '';
    const normQuery = normDistrictName(cleanName);

    const matched =
      (cleanId ? matrix.rows.find((r) => r.district_id === cleanId) : undefined) ??
      (normQuery
        ? matrix.rows.find((r) => {
            const rn = normDistrictName(r.district_name);
            return rn === normQuery || rn.includes(normQuery) || normQuery.includes(rn);
          })
        : undefined);

    if (!matched) {
      return {
        topic: 'Tuman hisoboti',
        kpis: [
          {
            label: 'Viloyat jami (oy)',
            value: fmtNum(matrix.total.month_total),
            tone: 'primary',
          },
          {
            label: 'Yil boshidan',
            value: fmtNum(matrix.total.year_total),
            tone: 'default',
          },
        ],
        summary: cleanName
          ? `"${cleanName}" bo‘yicha tuman qatori topilmadi. Viloyat bo‘yicha joriy oyda ${fmtNum(matrix.total.month_total)} ta, yil boshidan ${fmtNum(matrix.total.year_total)} ta ariza mavjud.`
          : `Viloyat bo‘yicha joriy oyda ${fmtNum(matrix.total.month_total)} ta, yil boshidan ${fmtNum(matrix.total.year_total)} ta ariza mavjud.`,
        highlights: [],
        links: [{ label: 'Tezkor svodka', route: '/reports?tab=matrix' }],
        facts: {
          requestedDistrict: cleanName || null,
          provinceMonthTotal: matrix.total.month_total,
          provinceYearTotal: matrix.total.year_total,
        },
      };
    }

    const r = matched;
    const links: AgentActionLink[] = [{ label: 'Tezkor svodka', route: '/reports?tab=matrix' }];
    if (r.district_id) {
      links.unshift({
        label: `${r.district_name} arizalari`,
        route: `/applications?district_id=${encodeURIComponent(r.district_id)}`,
      });
    }

    const todayLine = describeDailyBreakdown(r);

    return {
      topic: `${r.district_name} operativ tahlili`,
      kpis: [
        {
          label: 'Bugun / Oy',
          value: `${fmtNum(r.daily_total)} / ${fmtNum(r.month_total)}`,
          tone: 'primary',
        },
        { label: 'Yil boshidan', value: fmtNum(r.year_total), tone: 'default' },
        { label: 'J/I qo‘zg‘atilgan', value: fmtNum(r.initiated_total), tone: 'success' },
        {
          label: 'Jarayonda / Rad',
          value: `${fmtNum(r.in_progress_total)} / ${fmtNum(r.rejected_total)}`,
          tone: 'warning',
        },
      ],
      summary: `${todayLine} Bu oyda ${r.month_total} ta, yil boshidan ${r.year_total} ta ariza qayd etilgan; ulardan ${r.initiated_total} tasi bo‘yicha jinoyat ishi qo‘zg‘atilgan, ${r.in_progress_total} tasi jarayonda.`,
      highlights: [
        `168-modda: oyda ${r.m168_month} ta, yilda ${r.m168_year} ta; 169-modda: oyda ${r.m169_month} ta, yilda ${r.m169_year} ta.`,
        `Takroriy murojaatlar: ${r.repeated_count} ta; Karta bloklangan: ${r.card_blocked} ta.`,
      ],
      links,
      facts: {
        district: r.district_name,
        dailyTotal: r.daily_total,
        dailyFraud: r.daily_fraud,
        dailyTheft: r.daily_theft,
        dailyInsult: r.daily_insult,
        dailyPhotoDistribution: r.daily_photo_distribution,
        dailyMistakeTransfer: r.daily_mistake_transfer,
        dailyOther: r.daily_other,
        monthTotal: r.month_total,
        yearTotal: r.year_total,
        m168Month: r.m168_month,
        m168Year: r.m168_year,
        m169Month: r.m169_month,
        m169Year: r.m169_year,
        repeatedCount: r.repeated_count,
        inProgress: r.in_progress_total,
        rejected: r.rejected_total,
        initiatedCriminalCases: r.initiated_total,
        cardBlocked: r.card_blocked,
      },
    };
  }

  async getSlaRisks(currentUser?: JwtAccessPayload): Promise<AgentFactsResponse> {
    return this.withCachedFacts('sla_risks', ['applications'], {}, 45, currentUser, () =>
      this.computeSlaRisks(currentUser),
    );
  }

  private async computeSlaRisks(currentUser?: JwtAccessPayload): Promise<AgentFactsResponse> {
    const sla = await this.applicationsService.getSlaOverview(currentUser);
    const urgent = (sla.urgentItems ?? []).slice(0, 4);

    const links: AgentActionLink[] = [
      { label: 'Muddati o‘tgan arizalar', route: '/applications?sla_filter=overdue' },
    ];
    for (const u of urgent.slice(0, 2)) {
      links.push({
        label: u.application_number ? `Ariza № ${u.application_number}` : 'Shoshilinch ariza',
        route: `/applications/${u.id}`,
      });
    }

    return {
      topic: 'SLA va Muddatlar nazorati',
      kpis: [
        {
          label: 'Muddati o‘tgan',
          value: fmtNum(sla.overdueCount),
          tone: sla.overdueCount > 0 ? 'danger' : 'success',
        },
        { label: '24 soat ichida', value: fmtNum(sla.due24hCount), tone: 'warning' },
        { label: '72 soat ichida', value: fmtNum(sla.due72hCount), tone: 'default' },
        { label: 'Faol nazoratda', value: fmtNum(sla.totalActive), tone: 'primary' },
      ],
      summary: `Hozir ${fmtNum(sla.totalActive)} ta faol arizadan ${fmtNum(sla.overdueCount)} tasining muddati o‘tgan, ${fmtNum(sla.due24hCount)} tasi 24 soat ichida tugaydi, ${fmtNum(sla.extendedCount)} tasi uzaytirilgan.`,
      highlights: urgent.map((u) => {
        const num = u.application_number ? `№ ${u.application_number}` : 'Raqamsiz';
        const dist = u.district_name || 'Hudud ko‘rsatilmagan';
        const cit = u.citizen_name || 'Fuqaro';
        return `${num} — ${cit} (${dist})`;
      }),
      links,
      facts: {
        totalActive: sla.totalActive,
        overdueCount: sla.overdueCount,
        due24hCount: sla.due24hCount,
        due72hCount: sla.due72hCount,
        extendedCount: sla.extendedCount,
        onTrackCount: sla.onTrackCount,
        urgentSamples: urgent.map((u) => ({
          number: u.application_number,
          citizen: u.citizen_name,
          district: u.district_name,
        })),
      },
    };
  }

  async searchEntities(q: string, limit = 8, currentUser?: JwtAccessPayload) {
    const query = q.trim();
    if (!query) {
      throw new BadRequestException('Qidiruv matni bo‘sh bo‘lishi mumkin emas');
    }
    const res = await this.intelligenceService.globalSearch(query, undefined, limit, currentUser);
    return {
      query,
      totalCount: res.totalCount,
      items: res.items.slice(0, limit).map((i) => ({
        id: i.id,
        category: i.category,
        title: i.title,
        subtitle: i.subtitle ?? null,
        targetRoute: i.targetRoute ?? null,
      })),
    };
  }

  private formatDossierBrief(
    dossier: Awaited<ReturnType<IntelligenceService['getCardDossier']>>,
    fallbackTitle: string,
    dossierRoute: string,
    includeFull = false,
  ): AgentFactsResponse {
    const st = dossier.stats;
    const cardNum =
      typeof dossier.card?.card_number === 'string' ? dossier.card.card_number : undefined;
    const cardOwner =
      typeof dossier.card?.full_name === 'string' ? dossier.card.full_name : undefined;
    const citizenName =
      typeof dossier.citizen?.full_name === 'string' ? dossier.citizen.full_name : undefined;
    const ownerName = citizenName || cardOwner || fallbackTitle;
    const title = cardNum || citizenName || fallbackTitle;

    const highlights: string[] = [];
    if (dossier.multiHopChains.length > 0) {
      highlights.push(`Aniqlangan tranzit zanjirlar soni: ${dossier.multiHopChains.length} ta.`);
    }
    if (st.byDistrict.length > 0) {
      highlights.push(
        `Uchragan hududlar: ${st.byDistrict
          .slice(0, 3)
          .map((d) => `${d.name} (${d.count})`)
          .join(', ')}.`,
      );
    }
    if (dossier.criminalCases && dossier.criminalCases.length > 0) {
      highlights.push(`Bog‘langan jinoyat ishlari: ${dossier.criminalCases.length} ta.`);
    }

    return {
      topic: `360° Tahlil: ${title}`,
      kpis: [
        { label: 'Jami arizalar', value: fmtNum(st.totalApplications), tone: 'primary' },
        {
          label: 'Gumonlanuvchi / Jabr.',
          value: `${st.suspectOrDropperAppsCount} / ${st.victimAppsCount}`,
          tone: st.suspectOrDropperAppsCount > 0 ? 'danger' : 'default',
        },
        {
          label: 'Zarar / Aylanma',
          value: fmtMoneyUzs(st.totalLossInLinkedApps || st.totalIncomingAmount),
          tone: 'danger',
        },
        {
          label: 'Xavf darajasi',
          value: `${st.riskLabel || st.riskLevel} (${st.riskScore})`,
          tone: st.riskLevel === 'CRITICAL' || st.riskLevel === 'HIGH' ? 'danger' : 'warning',
        },
      ],
      summary: `${title} (${ownerName}) jami ${st.totalApplications} ta arizada qayd etilgan (${st.suspectOrDropperAppsCount} ta gumonlanuvchi/dropper, ${st.victimAppsCount} ta jabrlanuvchi). Umumiy zarar ${fmtMoneyUzs(st.totalLossInLinkedApps)}, xavf darajasi — ${st.riskLabel || st.riskLevel}.`,
      highlights,
      links: [{ label: '360° Dosyeni ochish', route: dossierRoute }],
      facts: {
        entityType: dossier.entityType,
        title,
        owner: ownerName,
        totalApplications: st.totalApplications,
        suspectApps: st.suspectOrDropperAppsCount,
        victimApps: st.victimAppsCount,
        totalLossUzs: st.totalLossInLinkedApps,
        totalIncomingUzs: st.totalIncomingAmount,
        totalOutgoingUzs: st.totalOutgoingAmount,
        transactionsCount: st.transactionsCount,
        riskLevel: st.riskLevel,
        riskScore: st.riskScore,
        multiHopChainsCount: dossier.multiHopChains.length,
        districts: st.byDistrict.slice(0, 5),
        criminalCasesCount: dossier.criminalCases?.length ?? 0,
        ...(includeFull
          ? {
              transfers: (dossier.transfers ?? []).slice(0, 15),
              coOccurringClues: (dossier.coOccurringClues ?? []).slice(0, 15),
              multiHopChains: (dossier.multiHopChains ?? []).slice(0, 15),
              probableMatches: (dossier.probableMatches ?? []).slice(0, 10),
              networkGraphSummary: {
                nodes: dossier.networkGraph?.nodes?.length ?? 0,
                edges: dossier.networkGraph?.edges?.length ?? 0,
              },
              financialGraphSummary: {
                nodes: dossier.financialGraph?.nodes?.length ?? 0,
                edges: dossier.financialGraph?.edges?.length ?? 0,
              },
            }
          : {}),
      },
    };
  }

  /**
   * Fast single-round-trip entity lookup for high-confidence Agent Fast-Path queries.
   * Detects exact identifier format (16-digit card, +998 phone, 14-digit PINFL, 15-digit IMEI)
   * and targets ONLY the relevant table before falling back to broad global search.
   */
  async instantLookup(q: string, currentUser?: JwtAccessPayload): Promise<AgentFactsResponse> {
    const query = q.trim();
    if (!query) {
      throw new BadRequestException('Qidiruv matni bo‘sh bo‘lishi mumkin emas');
    }

    const digits = query.replace(/\D/g, '');
    let detectedCategory: 'cards' | 'phones' | 'citizens' | 'identifiers' | undefined;
    let cleanQuery = query;

    if (digits.length === 16 && /^[\d\s-]+$/.test(query)) {
      detectedCategory = 'cards';
      cleanQuery = digits;
    } else if (
      (digits.length === 12 && digits.startsWith('998')) ||
      (digits.length === 9 && /^[0-9\s\-()+]+$/.test(query))
    ) {
      detectedCategory = 'phones';
      cleanQuery = digits.length === 9 ? `998${digits}` : digits;
    } else if (digits.length === 14 && /^\d+$/.test(query.replace(/\s+/g, ''))) {
      detectedCategory = 'citizens';
      cleanQuery = digits;
    } else if (digits.length === 15 && /^\d+$/.test(query.replace(/\s+/g, ''))) {
      detectedCategory = 'identifiers';
      cleanQuery = digits;
    }

    let searchRes = await this.intelligenceService.globalSearch(
      cleanQuery,
      detectedCategory,
      5,
      currentUser,
    );
    if (searchRes.items.length === 0 && detectedCategory) {
      searchRes = await this.intelligenceService.globalSearch(query, undefined, 8, currentUser);
    }

    const first = searchRes.items[0];
    if (!first) {
      return {
        topic: `Tezkor qidiruv: ${query}`,
        kpis: [{ label: 'Natija', value: 'Topilmadi', tone: 'warning' }],
        summary: `"${query}" bo‘yicha bazada birorta karta, telefon, fuqaro yoki ariza topilmadi.`,
        highlights: [],
        links: [{ label: 'Arizalar ro‘yxati', route: '/applications' }],
        facts: {
          query,
          found: false,
          instant: true,
          lookup_kind: detectedCategory ?? 'general',
        },
      };
    }

    let brief: AgentFactsResponse;
    if (first.category === 'cards') {
      const dossier = await this.intelligenceService.getCardDossier(first.id, currentUser);
      brief = this.formatDossierBrief(dossier, first.title, `/cards/${first.id}`);
    } else if (first.category === 'citizens') {
      const dossier = await this.intelligenceService.getCitizenDossier(first.id, currentUser);
      brief = this.formatDossierBrief(dossier, first.title, `/citizens/${first.id}`);
    } else if (first.category === 'phones') {
      const dossier = await this.intelligenceService.getPhoneDossier(first.id, currentUser);
      brief = this.formatDossierBrief(dossier, first.title, `/dossier/phone/${first.id}`);
    } else if (first.category === 'identifiers') {
      const dossier = await this.intelligenceService.getIdentifierDossier(first.id, currentUser);
      brief = this.formatDossierBrief(dossier, first.title, `/dossier/identifier/${first.id}`);
    } else {
      const route = first.targetRoute || '/applications';
      brief = {
        topic: `Tezkor qidiruv: ${first.title}`,
        kpis: [
          { label: 'Topilgan yozuvlar', value: fmtNum(searchRes.totalCount), tone: 'primary' },
        ],
        summary: `"${query}" bo‘yicha ${searchRes.totalCount} ta mos yozuv topildi. Eng mos natija: ${first.title}${first.subtitle ? ` (${first.subtitle})` : ''}.`,
        highlights: searchRes.items
          .slice(0, 3)
          .map((i) => `${i.title}${i.subtitle ? ` — ${i.subtitle}` : ''}`),
        links: [{ label: 'Batafsil ochish', route }],
        facts: {
          query,
          totalCount: searchRes.totalCount,
          topMatches: searchRes.items.slice(0, 4).map((i) => ({
            category: i.category,
            title: i.title,
            subtitle: i.subtitle,
          })),
        },
      };
    }

    return {
      ...brief,
      facts: {
        ...brief.facts,
        instant: true,
        lookup_kind: detectedCategory ?? first.category,
      },
    };
  }

  async getEntityBriefByQuery(
    q: string,
    currentUser?: JwtAccessPayload,
  ): Promise<AgentFactsResponse> {
    const query = q.trim();
    if (!query) {
      throw new BadRequestException('Qidiruv matni bo‘sh bo‘lishi mumkin emas');
    }

    const searchRes = await this.intelligenceService.globalSearch(query, undefined, 8, currentUser);
    const first = searchRes.items[0];
    if (!first) {
      return {
        topic: `Qidiruv: ${query}`,
        kpis: [{ label: 'Natija', value: 'Topilmadi', tone: 'warning' }],
        summary: `"${query}" bo‘yicha bazada birorta karta, fuqaro yoki ariza topilmadi.`,
        highlights: [],
        links: [{ label: 'Arizalar ro‘yxati', route: '/applications' }],
        facts: { query, found: false },
      };
    }

    if (first.category === 'cards') {
      const dossier = await this.intelligenceService.getCardDossier(first.id, currentUser);
      return this.formatDossierBrief(dossier, first.title, `/cards/${first.id}`);
    }
    if (first.category === 'citizens') {
      const dossier = await this.intelligenceService.getCitizenDossier(first.id, currentUser);
      return this.formatDossierBrief(dossier, first.title, `/citizens/${first.id}`);
    }
    if (first.category === 'phones') {
      const dossier = await this.intelligenceService.getPhoneDossier(first.id, currentUser);
      return this.formatDossierBrief(dossier, first.title, `/dossier/phone/${first.id}`);
    }
    if (first.category === 'identifiers') {
      const dossier = await this.intelligenceService.getIdentifierDossier(first.id, currentUser);
      return this.formatDossierBrief(dossier, first.title, `/dossier/identifier/${first.id}`);
    }

    const route = first.targetRoute || '/applications';
    return {
      topic: `Topilgan yozuv: ${first.title}`,
      kpis: [{ label: 'Topilgan yozuvlar', value: fmtNum(searchRes.totalCount), tone: 'primary' }],
      summary: `"${query}" bo‘yicha ${searchRes.totalCount} ta mos yozuv topildi. Eng mos natija: ${first.title}${first.subtitle ? ` (${first.subtitle})` : ''}.`,
      highlights: searchRes.items
        .slice(0, 3)
        .map((i) => `${i.title}${i.subtitle ? ` — ${i.subtitle}` : ''}`),
      links: [{ label: 'Batafsil ochish', route }],
      facts: {
        query,
        totalCount: searchRes.totalCount,
        topMatches: searchRes.items.slice(0, 4).map((i) => ({
          category: i.category,
          title: i.title,
          subtitle: i.subtitle,
        })),
      },
    };
  }

  async getEntityBriefById(
    entityType: string,
    id: string,
    currentUser?: JwtAccessPayload,
    detail: 'brief' | 'full' = 'brief',
  ): Promise<AgentFactsResponse> {
    const cleanType = entityType.trim().toLowerCase();
    const includeFull = detail === 'full';
    if (cleanType === 'card' || cleanType === 'cards') {
      const dossier = await this.intelligenceService.getCardDossier(id, currentUser);
      const cardNum =
        typeof dossier.card?.card_number === 'string' && dossier.card.card_number.trim()
          ? dossier.card.card_number
          : 'Karta';
      return this.formatDossierBrief(dossier, cardNum, `/cards/${id}`, includeFull);
    }
    if (cleanType === 'citizen' || cleanType === 'citizens') {
      const dossier = await this.intelligenceService.getCitizenDossier(id, currentUser);
      const citizenName =
        typeof dossier.citizen?.full_name === 'string' && dossier.citizen.full_name.trim()
          ? dossier.citizen.full_name
          : 'Fuqaro';
      return this.formatDossierBrief(dossier, citizenName, `/citizens/${id}`, includeFull);
    }
    if (cleanType === 'phone' || cleanType === 'phones') {
      const dossier = await this.intelligenceService.getPhoneDossier(id, currentUser);
      return this.formatDossierBrief(dossier, 'Telefon', `/dossier/phone/${id}`, includeFull);
    }
    if (cleanType === 'identifier' || cleanType === 'identifiers') {
      const dossier = await this.intelligenceService.getIdentifierDossier(id, currentUser);
      return this.formatDossierBrief(
        dossier,
        'Raqamli iz',
        `/dossier/identifier/${id}`,
        includeFull,
      );
    }
    throw new BadRequestException(`Qo‘llab-quvvatlanmaydigan obyekt turi: ${entityType}`);
  }

  async getApplicationBrief(
    id: string,
    currentUser?: JwtAccessPayload,
  ): Promise<AgentFactsResponse> {
    const [app, rel] = await Promise.all([
      this.applicationsService.findOne(id, currentUser),
      this.applicationsService.getRelations(id, currentUser).catch(() => null),
    ]);

    const linkedCount = rel?.stats?.total_linked_applications ?? 0;
    const currentLoss = rel?.stats?.current_app_loss ?? Number(app.transfer?.amount ?? 0);
    const totalLinkedLoss = rel?.stats?.total_linked_loss ?? currentLoss;

    const cardRels = rel?.card_relations ?? [];
    const fraudsterCards: Array<{
      id: string;
      cardNumber: string;
      holder: string | null;
      bank: string | null;
      otherApplications: number;
    }> = [];
    const seenCards = new Set<string>();
    const receiverCandidates = [
      app.transfer?.receiver_card,
      ...(app.custom_fields ?? []).map((cf) => cf.transfer?.receiver_card),
    ];
    for (const c of receiverCandidates) {
      if (!c?.id || seenCards.has(c.id)) continue;
      seenCards.add(c.id);
      const cardNumber = (c.card_number ?? '').trim();
      if (!cardNumber) continue;
      const relEntry = cardRels.find((r) => r.card?.id === c.id);
      fraudsterCards.push({
        id: c.id,
        cardNumber,
        holder: c.full_name?.trim() || c.citizen?.full_name?.trim() || null,
        bank: c.bank?.name ?? null,
        otherApplications: (relEntry?.linked_applications ?? []).filter((a) => a.id !== id).length,
      });
      if (fraudsterCards.length >= 3) break;
    }

    const highlights: string[] = [];
    if (app.citizen?.full_name) {
      highlights.push(
        `Arizachi: ${app.citizen.full_name}${app.district?.name ? ` (${app.district.name})` : ''}.`,
      );
    }
    if (app.crime?.article) {
      highlights.push(
        `Jinoyat turi: ${app.crime.article}${app.crime_method?.name ? ` — ${app.crime_method.name}` : ''}.`,
      );
    }
    if (linkedCount > 0) {
      highlights.push(
        `Diqqat: ushbu ish bo‘yicha yana ${linkedCount} ta bog‘liq ariza aniqlandi (jami zarar ${fmtMoneyUzs(totalLinkedLoss)}).`,
      );
    } else {
      highlights.push('Ushbu ariza bo‘yicha boshqa arizalar bilan kesishuv aniqlanmagan.');
    }

    if (fraudsterCards.length === 0) {
      highlights.push('Firibgar kartasi kiritilmagan.');
    }
    for (const fc of fraudsterCards) {
      const meta = [fc.holder, fc.bank].filter(Boolean).join(', ');
      highlights.push(
        `Firibgar kartasi: ${fc.cardNumber}${meta ? ` (${meta})` : ''}.${
          fc.otherApplications > 0
            ? ` Shu karta yana ${fc.otherApplications} ta boshqa arizada uchraydi.`
            : ''
        }`,
      );
    }
    const fraudSummary =
      fraudsterCards.length > 0
        ? ` Firibgar kartasi: ${fraudsterCards[0].cardNumber}${fraudsterCards[0].holder ? ` (${fraudsterCards[0].holder})` : ''}.`
        : ' Firibgar kartasi kiritilmagan.';

    return {
      topic: `Ariza № ${app.application_number || id.slice(0, 8)} tahlili`,
      kpis: [
        { label: 'Ariza zarari', value: fmtMoneyUzs(currentLoss), tone: 'danger' },
        {
          label: 'Bog‘liq arizalar',
          value: fmtNum(linkedCount),
          tone: linkedCount > 0 ? 'danger' : 'success',
        },
        { label: 'Bog‘liq jami zarar', value: fmtMoneyUzs(totalLinkedLoss), tone: 'warning' },
        {
          label: 'Holat',
          value: app.application_status?.name || app.status || '—',
          tone: 'primary',
        },
      ],
      summary: `Ariza ${app.application_number ? `№ ${app.application_number}` : ''} (${app.citizen?.full_name || 'Fuqaro'}, ${app.district?.name || 'Hudud'}) bo‘yicha zarar ${fmtMoneyUzs(currentLoss)}. Boshqa ishlar bilan ${linkedCount} ta bog‘liqlik mavjud.${fraudSummary}`,
      highlights,
      links: [
        { label: 'Bog‘liqliklar grafigi', route: `/applications/${id}/relations` },
        ...fraudsterCards.map((fc) => ({
          label: `Karta ${fc.cardNumber}`,
          route: `/cards/${fc.id}`,
        })),
      ],
      facts: {
        applicationNumber: app.application_number,
        status: app.application_status?.name || app.status,
        citizen: app.citizen?.full_name,
        district: app.district?.name,
        crime: app.crime?.article,
        crimeMethod: app.crime_method?.name,
        currentLossUzs: currentLoss,
        linkedApplicationsCount: linkedCount,
        totalLinkedLossUzs: totalLinkedLoss,
        fabulaExcerpt: (app.description || '').slice(0, 400),
        fraudsterCards,
      },
    };
  }

  async getCriminalCasesSummary(
    period: AgentPeriod = 'month',
    currentUser?: JwtAccessPayload,
    dates?: AgentDateRangeInput,
  ): Promise<AgentFactsResponse> {
    const range = resolveAgentRange(period, dates?.dateFrom, dates?.dateTo);
    const periodLabel = range.label;
    const stats = await this.criminalCasesService.getStats(
      range.custom
        ? { period: 'custom', startDate: range.dateFrom, endDate: range.dateTo }
        : { period },
      currentUser,
    );
    const topArticles = (stats.byArticle ?? []).slice(0, 4);

    const highlights: string[] = [];
    if (topArticles.length > 0) {
      highlights.push(
        `Asosiy moddalar: ${topArticles
          .slice(0, 3)
          .map((a) => `${a.article} (${a.count} ta)`)
          .join(', ')}.`,
      );
    }
    highlights.push(
      `Arizalarga bog‘langanlik: ${stats.linkedCases} ta bog‘langan, ${stats.unlinkedCases} ta bog‘lanmagan (${Math.round(stats.applicationsLinkedPercent ?? 0)}%).`,
    );

    return {
      topic: `Jinoyat ishlari tahlili (${periodLabel})`,
      kpis: [
        { label: `Jami J/I (${periodLabel})`, value: fmtNum(stats.totalCases), tone: 'primary' },
        { label: 'Fosh etilgan', value: fmtNum(stats.solvedCases), tone: 'success' },
        { label: 'Jami zarar', value: fmtMoneyUzs(stats.totalDamageUzs), tone: 'danger' },
        {
          label: 'Arizaga bog‘langan',
          value: `${fmtNum(stats.linkedCases)} / ${fmtNum(stats.totalCases)}`,
          tone: 'warning',
        },
      ],
      summary: `${periodLabel} davomida jami ${fmtNum(stats.totalCases)} ta jinoyat ishi qayd etilgan, ulardan ${fmtNum(stats.solvedCases)} tasi fosh etilgan. Umumiy zarar ${fmtMoneyUzs(stats.totalDamageUzs)}.`,
      highlights,
      links: [
        { label: 'Jinoyat ishlari ro‘yxati', route: '/criminal-cases' },
        { label: 'J/I statistikasi', route: '/criminal-cases/statistics' },
      ],
      facts: {
        period: periodLabel,
        ...(range.custom ? { date_from: range.dateFrom, date_to: range.dateTo } : {}),
        totalCases: stats.totalCases,
        solvedCases: stats.solvedCases,
        linkedCases: stats.linkedCases,
        unlinkedCases: stats.unlinkedCases,
        totalDamageUzs: stats.totalDamageUzs,
        topArticles: topArticles.map((a) => ({
          article: a.article,
          count: a.count,
          solved: a.solved,
          damageUzs: a.total_damage,
        })),
      },
    };
  }

  async getAuditSummary(): Promise<AgentFactsResponse> {
    const [stats, traffic] = await Promise.all([
      this.auditService.getStats(),
      this.auditService.getTrafficOverview().catch(() => null),
    ]);

    const blockedCount = traffic?.blocked_ips?.length ?? 0;

    return {
      topic: 'Audit va Xavfsizlik tahlili',
      kpis: [
        { label: 'Bugungi loglar', value: fmtNum(stats.today_count), tone: 'primary' },
        {
          label: 'Xato login (24s)',
          value: fmtNum(stats.failed_auth_24h),
          tone: stats.failed_auth_24h > 5 ? 'danger' : 'default',
        },
        {
          label: 'Kritik (24s)',
          value: fmtNum(stats.critical_24h),
          tone: stats.critical_24h > 0 ? 'danger' : 'success',
        },
        {
          label: 'Bloklangan IP',
          value: fmtNum(blockedCount),
          tone: blockedCount > 0 ? 'warning' : 'success',
        },
      ],
      summary: `Bugun ${fmtNum(stats.today_count)} ta audit hodisasi qayd etildi. Oxirgi 24 soatda ${stats.failed_auth_24h} ta muvaffaqiyatsiz kirish, ${stats.critical_24h} ta kritik hodisa va ${blockedCount} ta bloklangan IP mavjud.`,
      highlights: [
        `Oxirgi 24 soatda eksportlar: ${stats.exports_24h} ta, o‘chirishlar: ${stats.deletes_24h} ta.`,
        `CrowdSec holati: ${traffic?.crowdsec?.connected ? 'Ulangan' : 'Ulanmagan'} (${traffic?.crowdsec?.decisions?.length ?? 0} ta qaror).`,
      ],
      links: [{ label: 'Audit & Xavfsizlik sahifasi', route: '/audit' }],
      facts: {
        todayLogs: stats.today_count,
        failedAuth24h: stats.failed_auth_24h,
        critical24h: stats.critical_24h,
        exports24h: stats.exports_24h,
        deletes24h: stats.deletes_24h,
        blockedIpsCount: blockedCount,
        crowdsecConnected: traffic?.crowdsec?.connected ?? false,
      },
    };
  }
}

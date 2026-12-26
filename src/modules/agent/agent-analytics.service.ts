import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';

import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { getAllowedDistrictIds } from '../../common/utils/district-scope.util';
import { ApplicationsService } from '../applications/applications.service';
import { ApplicationsChainService } from '../applications/applications-chain.service';
import { FinancialFlowService } from '../financial-flow/financial-flow.service';
import { IntelligenceService } from '../intelligence/intelligence.service';
import { StatisticsCacheService } from '../redis/statistics-cache.service';
import { User } from '../users/user.entity';
import type { AgentActionLink, AgentFactsResponse, AgentKpiItem } from './agent.service';
import { type AgentDateRangeInput, agentPeriodStart, resolveAgentRange } from './agent-period.util';
import type {
  AgentAnomaliesQueryDto,
  AgentBreakdownQueryDto,
  AgentClustersQueryDto,
  AgentFraudstersQueryDto,
  AgentHiddenLinksQueryDto,
  AgentRadarQueryDto,
  AgentSingleEntityType,
  AgentUserLookupQueryDto,
} from './dto/agent-analytics.dto';
import type { AgentPeriod } from './dto/agent-query.dto';

const OTHER_DISTRICT_LABEL = 'Boshqa tuman';
const MAX_GRAPH_EDGES = 6000;

interface FraudsterAccumulator {
  key: string;
  entity_type: AgentSingleEntityType;
  entity_id: string;
  label: string;
  sublabel: string | null;
  route: string;
  victim_ids: Set<string>;
  app_ids: Set<string>;
  criminal_case_ids: Set<string>;
  detected_crime_ids: Set<string>;
  district_names: Set<string>;
  has_allowed_district: boolean;
  crime_methods: Set<string>;
  total_damage_uzs: number;
  seen_app_damage_ids: Set<string>;
  seen_cc_damage_ids: Set<string>;
  seen_dc_damage_ids: Set<string>;
  first_seen: Date | null;
  last_seen: Date | null;
}

interface GraphEdge {
  from: string;
  to: string;
  relation: string;
  weight_uzs: number;
  district_id: string | null;
  district_name: string | null;
  record_ref: string | null;
  record_kind: 'application' | 'criminal_case' | 'detected_crime' | 'transfer' | 'ownership';
  /** Aniqlangan jinoyat zarari — ishining zarari: bir marta qo'shiladi */
  damage_key?: string;
}

interface NodeMeta {
  key: string;
  entity_type: AgentSingleEntityType;
  entity_id: string;
  label: string;
  route: string;
}

interface NodeAppearance {
  record_kind: 'application' | 'criminal_case' | 'detected_crime';
  damage_key?: string;
  record_ref: string;
  district_id: string | null;
  district_name: string | null;
  weight_uzs: number;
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
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)} mlrd so‘m`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)} mln so‘m`;
  return `${fmtNum(n)} so‘m`;
}

function resolvePeriodStart(period: AgentPeriod = 'all'): Date | null {
  return agentPeriodStart(period);
}

function entityRoute(type: AgentSingleEntityType, id: string): string {
  switch (type) {
    case 'card':
      return `/cards/${id}`;
    case 'citizen':
      return `/citizens/${id}`;
    case 'phone':
      return `/dossier/phone/${id}`;
    case 'identifier':
      return `/dossier/identifier/${id}`;
  }
}

function maskDistrictName(
  districtId: string | null | undefined,
  districtName: string | null | undefined,
  allowedSet: Set<string> | null,
): string | null {
  if (!districtName) return null;
  if (!allowedSet) return districtName;
  if (districtId && allowedSet.has(districtId)) return districtName;
  return OTHER_DISTRICT_LABEL;
}

function updateSeenRange(
  acc: FraudsterAccumulator,
  rawDate: string | Date | null | undefined,
): void {
  if (!rawDate) return;
  const d = rawDate instanceof Date ? rawDate : new Date(rawDate);
  if (Number.isNaN(d.getTime())) return;
  if (!acc.first_seen || d < acc.first_seen) acc.first_seen = d;
  if (!acc.last_seen || d > acc.last_seen) acc.last_seen = d;
}

function computeFraudsterRiskScore(item: {
  victimCount: number;
  appCount: number;
  ccCount: number;
  dcCount: number;
  districtCount: number;
  totalDamageUzs: number;
}): number {
  let score = 20;
  score += Math.min(35, item.victimCount * 10);
  score += Math.min(15, item.ccCount * 8 + item.dcCount * 10);
  score += Math.min(15, Math.max(0, item.districtCount - 1) * 7);
  if (item.totalDamageUzs >= 500_000_000) score += 14;
  else if (item.totalDamageUzs >= 100_000_000) score += 10;
  else if (item.totalDamageUzs >= 20_000_000) score += 6;
  else if (item.totalDamageUzs > 0) score += 3;
  if (item.appCount >= 3) score += 5;
  return Math.min(99, Math.max(10, Math.round(score)));
}

class UnionFind {
  private readonly parent = new Map<string, string>();

  find(x: string): string {
    const existing = this.parent.get(x);
    if (!existing) {
      this.parent.set(x, x);
      return x;
    }
    let cur: string = existing;
    while (cur !== this.parent.get(cur)) {
      const next: string = this.parent.get(cur) ?? cur;
      const grand: string = this.parent.get(next) ?? next;
      this.parent.set(cur, grand);
      cur = next;
    }
    return cur;
  }

  union(a: string, b: string): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) {
      this.parent.set(ra, rb);
    }
  }
}

@Injectable()
export class AgentAnalyticsService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly financialFlowService: FinancialFlowService,
    private readonly applicationsService: ApplicationsService,
    private readonly applicationsChainService: ApplicationsChainService,
    private readonly intelligenceService: IntelligenceService,
    @Optional() private readonly statsCache?: StatisticsCacheService,
  ) {}

  private async withAgentCache<T>(
    endpoint: string,
    allowedIds: string[] | null,
    params: Record<string, unknown>,
    ttlSeconds: number,
    compute: () => Promise<T>,
  ): Promise<T> {
    if (!this.statsCache) {
      return compute();
    }
    const scopeKey = this.statsCache.buildScopeKey(allowedIds);
    return this.statsCache.getOrCompute<T>({
      domains: ['applications', 'criminal_cases', 'detected_crimes'],
      endpoint: `agent_${endpoint}`,
      scopeKey,
      params,
      includeDayBucket: true,
      ttlSeconds,
      compute,
    });
  }

  private async resolveAllowedSet(
    currentUser?: JwtAccessPayload,
  ): Promise<{ allowedIds: string[] | null; allowedSet: Set<string> | null; denyAll: boolean }> {
    const allowedIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    if (allowedIds === null) {
      return { allowedIds: null, allowedSet: null, denyAll: false };
    }
    return {
      allowedIds,
      allowedSet: new Set(allowedIds),
      denyAll: allowedIds.length === 0,
    };
  }

  // ===========================================================================
  // 1. GET /agent/analytics/fraudsters — Cross-silo fraudster/dropper leaderboard
  // ===========================================================================
  async getFraudstersLeaderboard(
    query: AgentFraudstersQueryDto,
    currentUser?: JwtAccessPayload,
  ): Promise<AgentFactsResponse> {
    const scope = await this.resolveAllowedSet(currentUser);
    const page = query.page ?? 1;
    const limit = query.limit ?? 15;
    const entityTypeFilter = query.entity_type ?? 'all';
    const sortBy = query.sort_by ?? 'risk';

    if (
      scope.denyAll ||
      (query.district_id && scope.allowedSet && !scope.allowedSet.has(query.district_id))
    ) {
      return {
        topic: 'Firibgarlar va dropperlar reytingi',
        kpis: [{ label: 'Topilgan obyektlar', value: '0', tone: 'warning' }],
        summary: 'Sizning hududiy vakolatingiz doirasida mos firibgar obyektlari topilmadi.',
        highlights: [],
        links: [{ label: 'Kartalar bazasi', route: '/cards' }],
        facts: {
          page,
          limit,
          total: 0,
          total_pages: 0,
          items: [],
        },
      };
    }

    return this.withAgentCache(
      'fraudsters',
      scope.allowedIds,
      {
        entity_type: entityTypeFilter,
        period: query.period ?? 'all',
        district_id: query.district_id ?? null,
        crime_id: query.crime_id ?? null,
        min_victims: query.min_victims ?? 0,
        sort_by: sortBy,
        page,
        limit,
      },
      60,
      () => this.computeFraudstersLeaderboard(query, scope.allowedSet),
    );
  }

  private async computeFraudstersLeaderboard(
    query: AgentFraudstersQueryDto,
    allowedSet: Set<string> | null,
  ): Promise<AgentFactsResponse> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 15;
    const entityTypeFilter = query.entity_type ?? 'all';
    const sortBy = query.sort_by ?? 'risk';
    const denyAll = false;

    if (denyAll || (query.district_id && allowedSet && !allowedSet.has(query.district_id))) {
      return {
        topic: 'Firibgarlar va dropperlar reytingi',
        kpis: [{ label: 'Topilgan obyektlar', value: '0', tone: 'warning' }],
        summary: 'Sizning hududiy vakolatingiz doirasida mos firibgar obyektlari topilmadi.',
        highlights: [],
        links: [{ label: 'Plastik kartalar', route: '/cards' }],
        facts: { total: 0, page, limit, items: [] },
      };
    }

    const since = resolvePeriodStart(query.period ?? 'all');
    const appParams: unknown[] = [];
    const appConds: string[] = [
      `a.is_deleted = false`,
      `eal.role IN ('DROPPER', 'SUSPECT', 'TRANSIT')`,
    ];
    if (since) {
      appParams.push(since.toISOString());
      appConds.push(`COALESCE(a.date, a.created_at) >= $${appParams.length}`);
    }
    if (query.district_id) {
      appParams.push(query.district_id);
      appConds.push(`a.district_id = $${appParams.length}`);
    }
    if (query.crime_id) {
      appParams.push(query.crime_id);
      appConds.push(`a.crime_id = $${appParams.length}`);
    }

    const ccParams: unknown[] = [];
    const ccConds: string[] = [`cc.is_deleted = false`];
    if (since) {
      ccParams.push(since.toISOString());
      ccConds.push(`COALESCE(cc.initiated_at, cc.created_at) >= $${ccParams.length}`);
    }
    if (query.district_id) {
      ccParams.push(query.district_id);
      ccConds.push(`cc.district_id = $${ccParams.length}`);
    }
    if (query.crime_id) {
      ccParams.push(query.crime_id);
      ccConds.push(`cc.crime_id = $${ccParams.length}`);
    }

    const dcParams: unknown[] = [];
    const dcConds: string[] = [`dc.is_deleted = false`];
    if (since) {
      dcParams.push(since.toISOString());
      dcConds.push(`COALESCE(dc.detected_at, dc.created_at) >= $${dcParams.length}`);
    }
    if (query.district_id) {
      dcParams.push(query.district_id);
      dcConds.push(`dc.district_id = $${dcParams.length}`);
    }
    if (query.crime_id) {
      dcParams.push(query.crime_id);
      dcConds.push(`dc.crime_id = $${dcParams.length}`);
    }

    const [appRows, ccCardRows, ccPhoneRows, dcSuspectRows] = await Promise.all([
      this.dataSource.query<
        Array<{
          application_id: string;
          citizen_victim_id: string | null;
          district_id: string | null;
          district_name: string | null;
          crime_method_name: string | null;
          app_date: string | null;
          app_damage: string | null;
          card_id: string | null;
          card_number: string | null;
          card_full_name: string | null;
          phone_id: string | null;
          phone_number: string | null;
          identifier_id: string | null;
          identifier_type: string | null;
          identifier_value: string | null;
          suspect_citizen_id: string | null;
          suspect_citizen_name: string | null;
        }>
      >(
        `SELECT
           eal.application_id,
           a.citizen_id AS citizen_victim_id,
           a.district_id,
           d.name AS district_name,
           cm.name AS crime_method_name,
           COALESCE(a.date, a.created_at) AS app_date,
           COALESCE(tr.amount, 0) AS app_damage,
           eal.card_id,
           c.card_number,
           c.full_name AS card_full_name,
           eal.phone_id,
           COALESCE(p.formatted_number, p.phone_number) AS phone_number,
           eal.identifier_id,
           di.type AS identifier_type,
           di.raw_value AS identifier_value,
           CASE WHEN eal.card_id IS NULL AND eal.phone_id IS NULL AND eal.identifier_id IS NULL
                THEN eal.citizen_id ELSE NULL END AS suspect_citizen_id,
           sc.full_name AS suspect_citizen_name
         FROM entity_application_links eal
         INNER JOIN applications a ON a.id = eal.application_id
         LEFT JOIN districts d ON d.id = a.district_id
         LEFT JOIN crime_methods cm ON cm.id = a.crime_method_id
         LEFT JOIN transfers tr ON tr.id = a.transfer_id AND tr.is_transit = false
         LEFT JOIN cards c ON c.id = eal.card_id
         LEFT JOIN phones p ON p.id = eal.phone_id
         LEFT JOIN digital_identifiers di ON di.id = eal.identifier_id
         LEFT JOIN citizens sc ON sc.id = eal.citizen_id
         WHERE ${appConds.join(' AND ')}
         LIMIT ${MAX_GRAPH_EDGES}`,
        appParams,
      ),
      this.dataSource.query<
        Array<{
          criminal_case_id: string;
          district_id: string | null;
          district_name: string | null;
          crime_method_name: string | null;
          cc_date: string | null;
          damage_amount: string | null;
          card_id: string;
          card_number: string | null;
          card_full_name: string | null;
        }>
      >(
        `SELECT
           ccc.criminal_case_id,
           cc.district_id,
           d.name AS district_name,
           cm.name AS crime_method_name,
           COALESCE(cc.initiated_at, cc.created_at) AS cc_date,
           COALESCE(cc.damage_amount, 0) AS damage_amount,
           ccc.card_id,
           c.card_number,
           c.full_name AS card_full_name
         FROM criminal_case_cards ccc
         INNER JOIN criminal_cases cc ON cc.id = ccc.criminal_case_id
         INNER JOIN cards c ON c.id = ccc.card_id
         LEFT JOIN districts d ON d.id = cc.district_id
         LEFT JOIN crime_methods cm ON cm.id = cc.crime_method_id
         WHERE ${ccConds.join(' AND ')} AND ccc.role IN ('SUSPECT', 'TRANSIT')
         LIMIT 3000`,
        ccParams,
      ),
      this.dataSource.query<
        Array<{
          criminal_case_id: string;
          district_id: string | null;
          district_name: string | null;
          crime_method_name: string | null;
          cc_date: string | null;
          damage_amount: string | null;
          phone_id: string;
          phone_number: string | null;
        }>
      >(
        `SELECT
           ccp.criminal_case_id,
           cc.district_id,
           d.name AS district_name,
           cm.name AS crime_method_name,
           COALESCE(cc.initiated_at, cc.created_at) AS cc_date,
           COALESCE(cc.damage_amount, 0) AS damage_amount,
           ccp.phone_id,
           COALESCE(p.formatted_number, p.phone_number) AS phone_number
         FROM criminal_case_phones ccp
         INNER JOIN criminal_cases cc ON cc.id = ccp.criminal_case_id
         INNER JOIN phones p ON p.id = ccp.phone_id
         LEFT JOIN districts d ON d.id = cc.district_id
         LEFT JOIN crime_methods cm ON cm.id = cc.crime_method_id
         WHERE ${ccConds.join(' AND ')} AND ccp.role IN ('SUSPECT', 'TRANSIT')
         LIMIT 3000`,
        ccParams,
      ),
      this.dataSource.query<
        Array<{
          detected_crime_id: string;
          district_id: string | null;
          district_name: string | null;
          crime_method_name: string | null;
          dc_date: string | null;
          estimated_damage: string | null;
          citizen_id: string;
          citizen_name: string | null;
          role_in_crime: string | null;
        }>
      >(
        `SELECT
           dcs.detected_crime_id,
           dc.district_id,
           d.name AS district_name,
           cm.name AS crime_method_name,
           COALESCE(dc.detected_at, dc.created_at) AS dc_date,
           COALESCE(dc.estimated_damage, 0) AS estimated_damage,
           dcs.citizen_id,
           cz.full_name AS citizen_name,
           dcs.role_in_crime
         FROM detected_crime_suspects dcs
         INNER JOIN detected_crime_details dc ON dc.id = dcs.detected_crime_id
         INNER JOIN citizens cz ON cz.id = dcs.citizen_id
         LEFT JOIN districts d ON d.id = dc.district_id
         LEFT JOIN crime_methods cm ON cm.id = dc.crime_method_id
         WHERE ${dcConds.join(' AND ')}
         LIMIT 3000`,
        dcParams,
      ),
    ]);

    const accMap = new Map<string, FraudsterAccumulator>();
    const getOrCreate = (
      type: AgentSingleEntityType,
      id: string,
      label: string,
      sublabel: string | null,
    ): FraudsterAccumulator => {
      const key = `${type}:${id}`;
      let acc = accMap.get(key);
      if (!acc) {
        acc = {
          key,
          entity_type: type,
          entity_id: id,
          label,
          sublabel,
          route: entityRoute(type, id),
          victim_ids: new Set(),
          app_ids: new Set(),
          criminal_case_ids: new Set(),
          detected_crime_ids: new Set(),
          district_names: new Set(),
          has_allowed_district: allowedSet === null,
          crime_methods: new Set(),
          total_damage_uzs: 0,
          seen_app_damage_ids: new Set(),
          seen_cc_damage_ids: new Set(),
          seen_dc_damage_ids: new Set(),
          first_seen: null,
          last_seen: null,
        };
        accMap.set(key, acc);
      }
      return acc;
    };

    for (const r of appRows) {
      let entity: {
        type: AgentSingleEntityType;
        id: string;
        label: string;
        sub: string | null;
      } | null = null;
      if (r.card_id) {
        entity = {
          type: 'card',
          id: r.card_id,
          label: r.card_number || 'Karta',
          sub: r.card_full_name || null,
        };
      } else if (r.phone_id) {
        entity = {
          type: 'phone',
          id: r.phone_id,
          label: r.phone_number || 'Telefon',
          sub: null,
        };
      } else if (r.identifier_id) {
        entity = {
          type: 'identifier',
          id: r.identifier_id,
          label: r.identifier_value || 'Raqamli iz',
          sub: r.identifier_type || null,
        };
      } else if (r.suspect_citizen_id) {
        entity = {
          type: 'citizen',
          id: r.suspect_citizen_id,
          label: r.suspect_citizen_name || 'Fuqaro',
          sub: null,
        };
      }
      if (!entity) continue;
      if (entityTypeFilter !== 'all' && entity.type !== entityTypeFilter) continue;

      const acc = getOrCreate(entity.type, entity.id, entity.label, entity.sub);
      acc.app_ids.add(r.application_id);
      acc.victim_ids.add(r.citizen_victim_id || `app:${r.application_id}`);
      if (allowedSet && r.district_id && allowedSet.has(r.district_id)) {
        acc.has_allowed_district = true;
      }
      const maskedDist = maskDistrictName(r.district_id, r.district_name, allowedSet);
      if (maskedDist) acc.district_names.add(maskedDist);
      if (r.crime_method_name) acc.crime_methods.add(r.crime_method_name);
      if (!acc.seen_app_damage_ids.has(r.application_id)) {
        acc.seen_app_damage_ids.add(r.application_id);
        acc.total_damage_uzs += Number(r.app_damage ?? 0) || 0;
      }
      updateSeenRange(acc, r.app_date);
    }

    if (entityTypeFilter === 'all' || entityTypeFilter === 'card') {
      for (const r of ccCardRows) {
        const acc = getOrCreate('card', r.card_id, r.card_number || 'Karta', r.card_full_name);
        acc.criminal_case_ids.add(r.criminal_case_id);
        if (allowedSet && r.district_id && allowedSet.has(r.district_id)) {
          acc.has_allowed_district = true;
        }
        const maskedDist = maskDistrictName(r.district_id, r.district_name, allowedSet);
        if (maskedDist) acc.district_names.add(maskedDist);
        if (r.crime_method_name) acc.crime_methods.add(r.crime_method_name);
        if (!acc.seen_cc_damage_ids.has(r.criminal_case_id)) {
          acc.seen_cc_damage_ids.add(r.criminal_case_id);
          acc.total_damage_uzs += Number(r.damage_amount ?? 0) || 0;
        }
        updateSeenRange(acc, r.cc_date);
      }
    }

    if (entityTypeFilter === 'all' || entityTypeFilter === 'phone') {
      for (const r of ccPhoneRows) {
        const acc = getOrCreate('phone', r.phone_id, r.phone_number || 'Telefon', null);
        acc.criminal_case_ids.add(r.criminal_case_id);
        if (allowedSet && r.district_id && allowedSet.has(r.district_id)) {
          acc.has_allowed_district = true;
        }
        const maskedDist = maskDistrictName(r.district_id, r.district_name, allowedSet);
        if (maskedDist) acc.district_names.add(maskedDist);
        if (r.crime_method_name) acc.crime_methods.add(r.crime_method_name);
        if (!acc.seen_cc_damage_ids.has(r.criminal_case_id)) {
          acc.seen_cc_damage_ids.add(r.criminal_case_id);
          acc.total_damage_uzs += Number(r.damage_amount ?? 0) || 0;
        }
        updateSeenRange(acc, r.cc_date);
      }
    }

    if (entityTypeFilter === 'all' || entityTypeFilter === 'citizen') {
      for (const r of dcSuspectRows) {
        const acc = getOrCreate(
          'citizen',
          r.citizen_id,
          r.citizen_name || 'Gumonlanuvchi',
          r.role_in_crime,
        );
        acc.detected_crime_ids.add(r.detected_crime_id);
        if (allowedSet && r.district_id && allowedSet.has(r.district_id)) {
          acc.has_allowed_district = true;
        }
        const maskedDist = maskDistrictName(r.district_id, r.district_name, allowedSet);
        if (maskedDist) acc.district_names.add(maskedDist);
        if (r.crime_method_name) acc.crime_methods.add(r.crime_method_name);
        if (!acc.seen_dc_damage_ids.has(r.detected_crime_id)) {
          acc.seen_dc_damage_ids.add(r.detected_crime_id);
          acc.total_damage_uzs += Number(r.estimated_damage ?? 0) || 0;
        }
        updateSeenRange(acc, r.dc_date);
      }
    }

    const minVictims = query.min_victims ?? 1;
    const minAmount = query.min_amount ?? 0;

    const ranked = Array.from(accMap.values())
      .filter((a) => a.has_allowed_district)
      .map((a) => {
        const victimCount = Math.max(
          a.victim_ids.size,
          a.app_ids.size + a.criminal_case_ids.size + a.detected_crime_ids.size,
        );
        const districtCount = a.district_names.size;
        const riskScore = computeFraudsterRiskScore({
          victimCount,
          appCount: a.app_ids.size,
          ccCount: a.criminal_case_ids.size,
          dcCount: a.detected_crime_ids.size,
          districtCount,
          totalDamageUzs: a.total_damage_uzs,
        });
        return {
          entity_type: a.entity_type,
          entity_id: a.entity_id,
          label: a.label,
          sublabel: a.sublabel,
          route: a.route,
          victim_count: victimCount,
          application_count: a.app_ids.size,
          criminal_case_count: a.criminal_case_ids.size,
          detected_crime_count: a.detected_crime_ids.size,
          total_damage_uzs: Math.round(a.total_damage_uzs),
          districts: Array.from(a.district_names).slice(0, 6),
          district_count: districtCount,
          crime_methods: Array.from(a.crime_methods).slice(0, 4),
          first_seen: a.first_seen ? a.first_seen.toISOString() : null,
          last_seen: a.last_seen ? a.last_seen.toISOString() : null,
          risk_score: riskScore,
        };
      })
      .filter((item) => item.victim_count >= minVictims && item.total_damage_uzs >= minAmount)
      .sort((a, b) => {
        if (sortBy === 'victims') {
          return b.victim_count - a.victim_count || b.total_damage_uzs - a.total_damage_uzs;
        }
        if (sortBy === 'amount') {
          return b.total_damage_uzs - a.total_damage_uzs || b.victim_count - a.victim_count;
        }
        if (sortBy === 'districts') {
          return b.district_count - a.district_count || b.risk_score - a.risk_score;
        }
        return (
          b.risk_score - a.risk_score ||
          b.victim_count - a.victim_count ||
          b.total_damage_uzs - a.total_damage_uzs
        );
      });

    const total = ranked.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const safePage = Math.min(page, totalPages);
    const slice = ranked.slice((safePage - 1) * limit, safePage * limit).map((item, idx) => ({
      rank: (safePage - 1) * limit + idx + 1,
      ...item,
    }));

    const totalDamageAll = ranked.reduce((sum, x) => sum + x.total_damage_uzs, 0);
    const crossDistrictCount = ranked.filter((x) => x.district_count >= 2).length;
    const top = slice[0];

    const kpis: AgentKpiItem[] = [
      { label: 'Shubhali obyektlar', value: fmtNum(total), tone: 'danger' },
      { label: 'Tumanlararo faol', value: fmtNum(crossDistrictCount), tone: 'warning' },
      { label: 'Jami zarar', value: fmtMoneyUzs(totalDamageAll), tone: 'danger' },
      {
        label: 'Eng yuqori xavf',
        value: top ? `${top.risk_score}/99` : '0',
        tone: top && top.risk_score >= 70 ? 'danger' : 'primary',
      },
    ];

    const highlights = slice
      .slice(0, 4)
      .map(
        (x) =>
          `#${x.rank} [${x.entity_type}] ${x.label}: ${x.victim_count} ta epizod, ${fmtMoneyUzs(x.total_damage_uzs)}, xavf ${x.risk_score}/99${x.districts.length > 0 ? ` (${x.districts.slice(0, 2).join(', ')})` : ''}`,
      );

    const links: AgentActionLink[] = slice.slice(0, 4).map((x) => ({
      label: `${x.label} (${x.risk_score}/99)`,
      route: x.route,
    }));

    return {
      topic: 'Firibgarlar va dropperlar reytingi (3 modul kross-tahlili)',
      kpis,
      summary:
        total === 0
          ? 'Berilgan filtrlar bo‘yicha shubhali firibgar/dropper obyekti topilmadi.'
          : `Jami ${fmtNum(total)} ta shubhali obyekt aniqlandi (${fmtNum(crossDistrictCount)} tasi 2+ tumanda faol). Yetakchi: ${top?.label ?? ''} (${top?.victim_count ?? 0} ta epizod, ${fmtMoneyUzs(top?.total_damage_uzs ?? 0)}).`,
      highlights,
      links,
      facts: {
        total,
        page: safePage,
        limit,
        total_pages: totalPages,
        cross_district_count: crossDistrictCount,
        total_damage_uzs: totalDamageAll,
        items: slice,
      },
    };
  }

  // ===========================================================================
  // Helper: Unified cross-silo entity graph loader (used by clusters + hidden-links)
  // ===========================================================================
  private async loadUnifiedEntityGraph(
    since: Date | null,
    allowedSet: Set<string> | null,
  ): Promise<{
    nodes: Map<string, NodeMeta>;
    edges: GraphEdge[];
    nodeAppearances: Map<string, NodeAppearance[]>;
  }> {
    const nodes = new Map<string, NodeMeta>();
    const edges: GraphEdge[] = [];
    const nodeAppearances = new Map<string, NodeAppearance[]>();

    const recordAppearance = (key: string, app: NodeAppearance): void => {
      const list = nodeAppearances.get(key);
      if (list) list.push(app);
      else nodeAppearances.set(key, [app]);
    };

    const registerNode = (
      type: AgentSingleEntityType,
      id: string,
      label: string | null | undefined,
    ): string => {
      const key = `${type}:${id}`;
      if (!nodes.has(key)) {
        nodes.set(key, {
          key,
          entity_type: type,
          entity_id: id,
          label: (label && label.trim()) || type,
          route: entityRoute(type, id),
        });
      }
      return key;
    };

    const appParams: unknown[] = [];
    const appDateFilter = since ? `AND COALESCE(a.date, a.created_at) >= $1` : '';
    if (since) appParams.push(since.toISOString());

    const ccParams: unknown[] = [];
    const ccDateFilter = since ? `AND COALESCE(cc.initiated_at, cc.created_at) >= $1` : '';
    if (since) ccParams.push(since.toISOString());

    const dcParams: unknown[] = [];
    const dcDateFilter = since ? `AND COALESCE(dc.detected_at, dc.created_at) >= $1` : '';
    if (since) dcParams.push(since.toISOString());

    const [appLinks, transferRows, cardPhoneRows, ownerRows, ccLinks, dcLinks] = await Promise.all([
      this.dataSource.query<
        Array<{
          application_id: string;
          district_id: string | null;
          district_name: string | null;
          app_damage: string | null;
          card_id: string | null;
          card_number: string | null;
          phone_id: string | null;
          phone_number: string | null;
          identifier_id: string | null;
          identifier_value: string | null;
          citizen_id: string | null;
          citizen_name: string | null;
        }>
      >(
        `SELECT
           eal.application_id,
           a.district_id,
           d.name AS district_name,
           COALESCE(tr.amount, 0) AS app_damage,
           eal.card_id,
           c.card_number,
           eal.phone_id,
           COALESCE(p.formatted_number, p.phone_number) AS phone_number,
           eal.identifier_id,
           di.raw_value AS identifier_value,
           CASE WHEN eal.card_id IS NULL AND eal.phone_id IS NULL AND eal.identifier_id IS NULL
                THEN eal.citizen_id ELSE NULL END AS citizen_id,
           cz.full_name AS citizen_name
         FROM entity_application_links eal
         INNER JOIN applications a ON a.id = eal.application_id
         LEFT JOIN districts d ON d.id = a.district_id
         LEFT JOIN transfers tr ON tr.id = a.transfer_id AND tr.is_transit = false
         LEFT JOIN cards c ON c.id = eal.card_id
         LEFT JOIN phones p ON p.id = eal.phone_id
         LEFT JOIN digital_identifiers di ON di.id = eal.identifier_id
         LEFT JOIN citizens cz ON cz.id = eal.citizen_id
         WHERE a.is_deleted = false
           AND eal.role IN ('DROPPER', 'SUSPECT', 'TRANSIT')
           ${appDateFilter}
         LIMIT ${MAX_GRAPH_EDGES}`,
        appParams,
      ),
      this.dataSource.query<
        Array<{
          transfer_id: string;
          application_id: string | null;
          district_id: string | null;
          district_name: string | null;
          amount: string | null;
          is_transit: boolean;
          sender_card_id: string | null;
          sender_card_number: string | null;
          receiver_card_id: string | null;
          receiver_card_number: string | null;
          receiver_identifier_id: string | null;
          receiver_identifier_value: string | null;
        }>
      >(
        `SELECT
           t.id AS transfer_id,
           t.application_id,
           a.district_id,
           d.name AS district_name,
           COALESCE(t.amount, 0) AS amount,
           t.is_transit,
           t.sender_card_id,
           sc.card_number AS sender_card_number,
           t.receiver_card_id,
           rc.card_number AS receiver_card_number,
           t.receiver_identifier_id,
           di.raw_value AS receiver_identifier_value
         FROM transfers t
         LEFT JOIN applications a ON a.id = t.application_id AND a.is_deleted = false
         LEFT JOIN districts d ON d.id = a.district_id
         LEFT JOIN cards sc ON sc.id = t.sender_card_id
         LEFT JOIN cards rc ON rc.id = t.receiver_card_id
         LEFT JOIN digital_identifiers di ON di.id = t.receiver_identifier_id
         WHERE t.sender_card_id IS NOT NULL
           AND (t.receiver_card_id IS NOT NULL OR t.receiver_identifier_id IS NOT NULL)
           AND (t.is_transit = true OR t.receiver_identifier_id IS NOT NULL)
           ${since ? `AND COALESCE(t.transfer_at, t.created_at) >= $1` : ''}
         LIMIT 4000`,
        appParams,
      ),
      this.dataSource.query<
        Array<{
          card_id: string;
          card_number: string | null;
          phone_id: string;
          phone_number: string | null;
        }>
      >(
        `SELECT
           cp.card_id,
           c.card_number,
           cp.phone_id,
           COALESCE(p.formatted_number, p.phone_number) AS phone_number
         FROM card_phones cp
         INNER JOIN cards c ON c.id = cp.card_id
         INNER JOIN phones p ON p.id = cp.phone_id
         LIMIT 4000`,
      ),
      this.dataSource.query<
        Array<{
          entity_type: AgentSingleEntityType;
          entity_id: string;
          entity_label: string | null;
          citizen_id: string;
          citizen_name: string | null;
        }>
      >(
        `SELECT 'card'::text AS entity_type, c.id AS entity_id, c.card_number AS entity_label, c.citizen_id, cz.full_name AS citizen_name
         FROM cards c INNER JOIN citizens cz ON cz.id = c.citizen_id
         WHERE c.citizen_id IS NOT NULL
         UNION ALL
         SELECT 'phone'::text AS entity_type, p.id AS entity_id, COALESCE(p.formatted_number, p.phone_number) AS entity_label, p.citizen_id, cz.full_name AS citizen_name
         FROM phones p INNER JOIN citizens cz ON cz.id = p.citizen_id
         WHERE p.citizen_id IS NOT NULL
         UNION ALL
         SELECT 'identifier'::text AS entity_type, di.id AS entity_id, di.raw_value AS entity_label, di.citizen_id, cz.full_name AS citizen_name
         FROM digital_identifiers di INNER JOIN citizens cz ON cz.id = di.citizen_id
         WHERE di.citizen_id IS NOT NULL
         LIMIT 5000`,
      ),
      this.dataSource.query<
        Array<{
          criminal_case_id: string;
          district_id: string | null;
          district_name: string | null;
          damage_amount: string | null;
          entity_type: 'card' | 'phone';
          entity_id: string;
          entity_label: string | null;
        }>
      >(
        `SELECT ccc.criminal_case_id, cc.district_id, d.name AS district_name,
                COALESCE(cc.damage_amount, 0) AS damage_amount,
                'card'::text AS entity_type, ccc.card_id AS entity_id, c.card_number AS entity_label
         FROM criminal_case_cards ccc
         INNER JOIN criminal_cases cc ON cc.id = ccc.criminal_case_id
         INNER JOIN cards c ON c.id = ccc.card_id
         LEFT JOIN districts d ON d.id = cc.district_id
         WHERE cc.is_deleted = false AND ccc.role IN ('SUSPECT', 'TRANSIT') ${ccDateFilter}
         UNION ALL
         SELECT ccp.criminal_case_id, cc.district_id, d.name AS district_name,
                COALESCE(cc.damage_amount, 0) AS damage_amount,
                'phone'::text AS entity_type, ccp.phone_id AS entity_id, COALESCE(p.formatted_number, p.phone_number) AS entity_label
         FROM criminal_case_phones ccp
         INNER JOIN criminal_cases cc ON cc.id = ccp.criminal_case_id
         INNER JOIN phones p ON p.id = ccp.phone_id
         LEFT JOIN districts d ON d.id = cc.district_id
         WHERE cc.is_deleted = false AND ccp.role IN ('SUSPECT', 'TRANSIT') ${ccDateFilter}
         LIMIT 4000`,
        ccParams,
      ),
      this.dataSource.query<
        Array<{
          detected_crime_id: string;
          criminal_case_id: string;
          district_id: string | null;
          district_name: string | null;
          estimated_damage: string | null;
          citizen_id: string;
          citizen_name: string | null;
        }>
      >(
        `SELECT dcs.detected_crime_id, dc.criminal_case_id, dc.district_id,
                d.name AS district_name, COALESCE(dc.estimated_damage, 0) AS estimated_damage,
                dcs.citizen_id, cz.full_name AS citizen_name
         FROM detected_crime_suspects dcs
         INNER JOIN detected_crime_details dc ON dc.id = dcs.detected_crime_id
         INNER JOIN citizens cz ON cz.id = dcs.citizen_id
         LEFT JOIN districts d ON d.id = dc.district_id
         WHERE dc.is_deleted = false ${dcDateFilter}
         LIMIT 3000`,
        dcParams,
      ),
    ]);

    // 1) Co-occurring suspect/dropper entities within the same application
    const byApp = new Map<
      string,
      {
        keys: string[];
        district_id: string | null;
        district_name: string | null;
        damage: number;
      }
    >();
    for (const r of appLinks) {
      let key: string | null = null;
      if (r.card_id) key = registerNode('card', r.card_id, r.card_number);
      else if (r.phone_id) key = registerNode('phone', r.phone_id, r.phone_number);
      else if (r.identifier_id)
        key = registerNode('identifier', r.identifier_id, r.identifier_value);
      else if (r.citizen_id) key = registerNode('citizen', r.citizen_id, r.citizen_name);
      if (!key) continue;

      let bucket = byApp.get(r.application_id);
      if (!bucket) {
        bucket = {
          keys: [],
          district_id: r.district_id,
          district_name: maskDistrictName(r.district_id, r.district_name, allowedSet),
          damage: Number(r.app_damage ?? 0) || 0,
        };
        byApp.set(r.application_id, bucket);
      }
      if (!bucket.keys.includes(key)) bucket.keys.push(key);
    }

    for (const [appId, bucket] of byApp.entries()) {
      for (const k of bucket.keys) {
        recordAppearance(k, {
          record_kind: 'application',
          record_ref: appId,
          district_id: bucket.district_id,
          district_name: bucket.district_name,
          weight_uzs: bucket.damage,
        });
      }
      for (let i = 0; i < bucket.keys.length; i += 1) {
        for (let j = i + 1; j < bucket.keys.length; j += 1) {
          edges.push({
            from: bucket.keys[i],
            to: bucket.keys[j],
            relation: 'shared_application',
            weight_uzs: bucket.damage,
            district_id: bucket.district_id,
            district_name: bucket.district_name,
            record_ref: appId,
            record_kind: 'application',
          });
        }
      }
    }

    // 2) Transit transfers (card -> card or card -> digital identifier)
    for (const t of transferRows) {
      if (!t.sender_card_id) continue;
      const fromKey = registerNode('card', t.sender_card_id, t.sender_card_number);
      const maskedDist = maskDistrictName(t.district_id, t.district_name, allowedSet);
      if (t.receiver_card_id && t.receiver_card_id !== t.sender_card_id) {
        const toKey = registerNode('card', t.receiver_card_id, t.receiver_card_number);
        edges.push({
          from: fromKey,
          to: toKey,
          relation: t.is_transit ? 'transit_transfer' : 'card_transfer',
          weight_uzs: Number(t.amount ?? 0) || 0,
          district_id: t.district_id,
          district_name: maskedDist,
          record_ref: t.application_id || t.transfer_id,
          record_kind: 'transfer',
        });
      }
      if (t.receiver_identifier_id) {
        const toKey = registerNode(
          'identifier',
          t.receiver_identifier_id,
          t.receiver_identifier_value,
        );
        edges.push({
          from: fromKey,
          to: toKey,
          relation: 'cashout_to_identifier',
          weight_uzs: Number(t.amount ?? 0) || 0,
          district_id: t.district_id,
          district_name: maskedDist,
          record_ref: t.application_id || t.transfer_id,
          record_kind: 'transfer',
        });
      }
    }

    // 3) Card <-> Phone (card_phones)
    for (const cp of cardPhoneRows) {
      const cKey = registerNode('card', cp.card_id, cp.card_number);
      const pKey = registerNode('phone', cp.phone_id, cp.phone_number);
      edges.push({
        from: cKey,
        to: pKey,
        relation: 'card_phone_link',
        weight_uzs: 0,
        district_id: null,
        district_name: null,
        record_ref: null,
        record_kind: 'ownership',
      });
    }

    // 4) Owned entity <-> Citizen (only connect citizens who also touch suspect graph to avoid noise)
    const activeSuspectNodes = new Set(nodes.keys());
    for (const o of ownerRows) {
      const eKey = `${o.entity_type}:${o.entity_id}`;
      const cKey = `citizen:${o.citizen_id}`;
      if (!activeSuspectNodes.has(eKey) && !activeSuspectNodes.has(cKey)) continue;
      registerNode(o.entity_type, o.entity_id, o.entity_label);
      registerNode('citizen', o.citizen_id, o.citizen_name);
      edges.push({
        from: eKey,
        to: cKey,
        relation: 'owned_by_citizen',
        weight_uzs: 0,
        district_id: null,
        district_name: null,
        record_ref: null,
        record_kind: 'ownership',
      });
    }

    // 5) Criminal case co-occurring suspect cards/phones
    const byCc = new Map<
      string,
      { keys: string[]; district_id: string | null; district_name: string | null; damage: number }
    >();
    for (const r of ccLinks) {
      const key = registerNode(r.entity_type, r.entity_id, r.entity_label);
      let bucket = byCc.get(r.criminal_case_id);
      if (!bucket) {
        bucket = {
          keys: [],
          district_id: r.district_id,
          district_name: maskDistrictName(r.district_id, r.district_name, allowedSet),
          damage: Number(r.damage_amount ?? 0) || 0,
        };
        byCc.set(r.criminal_case_id, bucket);
      }
      if (!bucket.keys.includes(key)) bucket.keys.push(key);
    }
    for (const [ccId, bucket] of byCc.entries()) {
      for (const k of bucket.keys) {
        recordAppearance(k, {
          record_kind: 'criminal_case',
          record_ref: ccId,
          district_id: bucket.district_id,
          district_name: bucket.district_name,
          weight_uzs: bucket.damage,
        });
      }
      for (let i = 0; i < bucket.keys.length; i += 1) {
        for (let j = i + 1; j < bucket.keys.length; j += 1) {
          edges.push({
            from: bucket.keys[i],
            to: bucket.keys[j],
            relation: 'shared_criminal_case',
            weight_uzs: bucket.damage,
            district_id: bucket.district_id,
            district_name: bucket.district_name,
            record_ref: ccId,
            record_kind: 'criminal_case',
          });
        }
      }
    }

    // 6) Detected crime co-occurring suspects
    const byDc = new Map<
      string,
      {
        keys: string[];
        case_id: string;
        district_id: string | null;
        district_name: string | null;
        damage: number;
      }
    >();
    for (const r of dcLinks) {
      const key = registerNode('citizen', r.citizen_id, r.citizen_name);
      let bucket = byDc.get(r.detected_crime_id);
      if (!bucket) {
        bucket = {
          keys: [],
          case_id: r.criminal_case_id,
          district_id: r.district_id,
          district_name: maskDistrictName(r.district_id, r.district_name, allowedSet),
          damage: Number(r.estimated_damage ?? 0) || 0,
        };
        byDc.set(r.detected_crime_id, bucket);
      }
      if (!bucket.keys.includes(key)) bucket.keys.push(key);
    }
    for (const [dcId, bucket] of byDc.entries()) {
      for (const k of bucket.keys) {
        recordAppearance(k, {
          record_kind: 'detected_crime',
          record_ref: dcId,
          damage_key: `criminal_case:${bucket.case_id}`,
          district_id: bucket.district_id,
          district_name: bucket.district_name,
          weight_uzs: bucket.damage,
        });
      }
      for (let i = 0; i < bucket.keys.length; i += 1) {
        for (let j = i + 1; j < bucket.keys.length; j += 1) {
          edges.push({
            from: bucket.keys[i],
            to: bucket.keys[j],
            relation: 'shared_detected_crime',
            weight_uzs: bucket.damage,
            district_id: bucket.district_id,
            district_name: bucket.district_name,
            record_ref: dcId,
            record_kind: 'detected_crime',
            damage_key: `criminal_case:${bucket.case_id}`,
          });
        }
      }
    }

    return { nodes, edges, nodeAppearances };
  }

  // ===========================================================================
  // 2. GET /agent/analytics/clusters — Connected-component OCG cluster detection
  // ===========================================================================
  async getFraudClusters(
    query: AgentClustersQueryDto,
    currentUser?: JwtAccessPayload,
  ): Promise<AgentFactsResponse> {
    const { allowedIds, allowedSet, denyAll } = await this.resolveAllowedSet(currentUser);
    if (denyAll) {
      return {
        topic: 'Uyushgan firibgar guruhlari (klasterlar)',
        kpis: [{ label: 'Klasterlar', value: '0', tone: 'warning' }],
        summary: 'Hududiy vakolatingiz doirasida firibgar klasterlari aniqlanmadi.',
        highlights: [],
        links: [{ label: 'Moliyaviy oqim', route: '/financial-flow' }],
        facts: { total: 0, clusters: [] },
      };
    }

    return this.withAgentCache(
      'clusters',
      allowedIds,
      {
        period: query.period ?? 'all',
        min_size: query.min_size ?? 2,
        min_damage: query.min_damage ?? 0,
        limit: query.limit ?? 10,
      },
      90,
      () => this.computeFraudClusters(query, allowedSet),
    );
  }

  private async computeFraudClusters(
    query: AgentClustersQueryDto,
    allowedSet: Set<string> | null,
  ): Promise<AgentFactsResponse> {
    const minSize = query.min_size ?? 2;
    const minDamage = query.min_damage ?? 0;
    const limit = query.limit ?? 10;
    const denyAll = false;

    if (denyAll) {
      return {
        topic: 'Uyushgan firibgar guruhlari (klasterlar)',
        kpis: [{ label: 'Klasterlar', value: '0', tone: 'warning' }],
        summary: 'Hududiy vakolatingiz doirasida firibgar klasterlari aniqlanmadi.',
        highlights: [],
        links: [{ label: 'Moliyaviy oqim', route: '/financial-flow' }],
        facts: { total: 0, clusters: [] },
      };
    }

    const since = resolvePeriodStart(query.period ?? 'all');
    const { nodes, edges, nodeAppearances } = await this.loadUnifiedEntityGraph(since, allowedSet);

    const uf = new UnionFind();
    const degree = new Map<string, number>();
    for (const e of edges) {
      uf.union(e.from, e.to);
      degree.set(e.from, (degree.get(e.from) ?? 0) + 1);
      degree.set(e.to, (degree.get(e.to) ?? 0) + 1);
    }

    const compNodes = new Map<string, Set<string>>();
    const compEdges = new Map<string, GraphEdge[]>();
    for (const e of edges) {
      const root = uf.find(e.from);
      let nSet = compNodes.get(root);
      if (!nSet) {
        nSet = new Set();
        compNodes.set(root, nSet);
      }
      nSet.add(e.from);
      nSet.add(e.to);

      let eList = compEdges.get(root);
      if (!eList) {
        eList = [];
        compEdges.set(root, eList);
      }
      eList.push(e);
    }

    const clusters = Array.from(compNodes.entries())
      .map(([root, nodeKeys], idx) => {
        const cEdges = compEdges.get(root) ?? [];
        const appIds = new Set<string>();
        const ccIds = new Set<string>();
        const dcIds = new Set<string>();
        const districtNames = new Set<string>();
        const seenDamageRefs = new Set<string>();
        let hasAllowedDistrict = allowedSet === null;
        let totalDamageUzs = 0;

        for (const e of cEdges) {
          if (e.district_id && allowedSet && allowedSet.has(e.district_id)) {
            hasAllowedDistrict = true;
          }
          if (e.district_name) districtNames.add(e.district_name);
          if (e.record_ref) {
            if (e.record_kind === 'application') appIds.add(e.record_ref);
            else if (e.record_kind === 'criminal_case') ccIds.add(e.record_ref);
            else if (e.record_kind === 'detected_crime') dcIds.add(e.record_ref);
            const dmgKey = e.damage_key ?? `${e.record_kind}:${e.record_ref}`;
            if (!seenDamageRefs.has(dmgKey)) {
              seenDamageRefs.add(dmgKey);
              totalDamageUzs += e.weight_uzs;
            }
          }
        }
        // Also aggregate single-entity appearances of every cluster member across all 3 silos
        for (const nk of nodeKeys) {
          for (const app of nodeAppearances.get(nk) ?? []) {
            if (app.district_id && allowedSet && allowedSet.has(app.district_id)) {
              hasAllowedDistrict = true;
            }
            if (app.district_name) districtNames.add(app.district_name);
            if (app.record_kind === 'application') appIds.add(app.record_ref);
            else if (app.record_kind === 'criminal_case') ccIds.add(app.record_ref);
            else if (app.record_kind === 'detected_crime') dcIds.add(app.record_ref);
            const dmgKey = app.damage_key ?? `${app.record_kind}:${app.record_ref}`;
            if (!seenDamageRefs.has(dmgKey)) {
              seenDamageRefs.add(dmgKey);
              totalDamageUzs += app.weight_uzs;
            }
          }
        }

        const members = Array.from(nodeKeys)
          .map((k) => nodes.get(k))
          .filter((m): m is NodeMeta => Boolean(m));

        const bridgeEntities = [...members]
          .sort((a, b) => (degree.get(b.key) ?? 0) - (degree.get(a.key) ?? 0))
          .slice(0, 3)
          .map((m) => ({
            entity_type: m.entity_type,
            entity_id: m.entity_id,
            label: m.label,
            degree: degree.get(m.key) ?? 0,
            route: m.route,
          }));

        return {
          cluster_id: `CL-${idx + 1}`,
          size: members.length,
          has_allowed_district: hasAllowedDistrict,
          member_cards: members
            .filter((m) => m.entity_type === 'card')
            .slice(0, 8)
            .map((m) => ({ id: m.entity_id, label: m.label, route: m.route })),
          member_phones: members
            .filter((m) => m.entity_type === 'phone')
            .slice(0, 8)
            .map((m) => ({ id: m.entity_id, label: m.label, route: m.route })),
          member_identifiers: members
            .filter((m) => m.entity_type === 'identifier')
            .slice(0, 8)
            .map((m) => ({ id: m.entity_id, label: m.label, route: m.route })),
          member_citizens: members
            .filter((m) => m.entity_type === 'citizen')
            .slice(0, 8)
            .map((m) => ({ id: m.entity_id, label: m.label, route: m.route })),
          linked_applications_count: appIds.size,
          linked_criminal_cases_count: ccIds.size,
          linked_detected_crimes_count: dcIds.size,
          districts_spread: Array.from(districtNames),
          total_damage_uzs: Math.round(totalDamageUzs),
          bridge_entities: bridgeEntities,
        };
      })
      .filter((c) => {
        if (!c.has_allowed_district) return false;
        if (c.size < minSize) return false;
        if (c.total_damage_uzs < minDamage) return false;
        if (query.cross_district_only && c.districts_spread.length < 2) return false;
        return true;
      })
      .sort(
        (a, b) =>
          b.total_damage_uzs - a.total_damage_uzs ||
          b.size - a.size ||
          b.linked_applications_count - a.linked_applications_count,
      );

    const total = clusters.length;
    const topClusters = clusters.slice(0, limit).map((c, idx) => ({
      cluster_id: `CL-${idx + 1}`,
      size: c.size,
      member_cards: c.member_cards,
      member_phones: c.member_phones,
      member_identifiers: c.member_identifiers,
      member_citizens: c.member_citizens,
      linked_applications_count: c.linked_applications_count,
      linked_criminal_cases_count: c.linked_criminal_cases_count,
      linked_detected_crimes_count: c.linked_detected_crimes_count,
      districts_spread: c.districts_spread,
      total_damage_uzs: c.total_damage_uzs,
      bridge_entities: c.bridge_entities,
    }));

    const crossDistrictClusters = clusters.filter((c) => c.districts_spread.length >= 2).length;
    const combinedDamage = clusters.reduce((s, c) => s + c.total_damage_uzs, 0);
    const largest = topClusters[0];

    const kpis: AgentKpiItem[] = [
      { label: 'Aniqlangan klasterlar', value: fmtNum(total), tone: 'danger' },
      { label: 'Tumanlararo guruhlar', value: fmtNum(crossDistrictClusters), tone: 'warning' },
      { label: 'Klasterlar zarari', value: fmtMoneyUzs(combinedDamage), tone: 'danger' },
      {
        label: 'Eng yirik guruh',
        value: largest ? `${largest.size} ta obyekt` : '0',
        tone: 'primary',
      },
    ];

    const highlights = topClusters
      .slice(0, 4)
      .map(
        (c) =>
          `${c.cluster_id}: ${c.size} ta bog‘liq obyekt, ${c.linked_applications_count} ariza / ${c.linked_criminal_cases_count} J/I, zarar ${fmtMoneyUzs(c.total_damage_uzs)}${c.bridge_entities[0] ? `, asosiy tugun: ${c.bridge_entities[0].label}` : ''}`,
      );

    const links: AgentActionLink[] = topClusters.slice(0, 3).flatMap((c) =>
      c.bridge_entities[0]
        ? [
            {
              label: `${c.cluster_id}: ${c.bridge_entities[0].label}`,
              route: c.bridge_entities[0].route,
            },
          ]
        : [],
    );
    if (links.length === 0) {
      links.push({ label: 'Moliyaviy oqim sxemasi', route: '/financial-flow' });
    }

    return {
      topic: 'Uyushgan firibgar guruhlari (Klaster tahlili)',
      kpis,
      summary:
        total === 0
          ? 'Berilgan mezonlarga mos uyushgan firibgar klasterlari topilmadi.'
          : `Jami ${fmtNum(total)} ta bog‘liq firibgar klasteri aniqlandi (${fmtNum(crossDistrictClusters)} tasi bir nechta tumanga tarqalgan, umumiy zarar ${fmtMoneyUzs(combinedDamage)}).`,
      highlights,
      links,
      facts: {
        total,
        cross_district_clusters: crossDistrictClusters,
        combined_damage_uzs: combinedDamage,
        clusters: topClusters,
      },
    };
  }

  // ===========================================================================
  // 3. GET /agent/analytics/hidden-links — BFS bridges, cross-role, probable matches
  // ===========================================================================
  async getHiddenLinks(
    query: AgentHiddenLinksQueryDto,
    currentUser?: JwtAccessPayload,
  ): Promise<AgentFactsResponse> {
    const { allowedIds, allowedSet, denyAll } = await this.resolveAllowedSet(currentUser);
    const limit = query.limit ?? 15;
    const mode =
      query.mode ??
      (query.target_type && query.target_id
        ? 'shortest_path'
        : query.entity_type && query.entity_id
          ? 'neighbors'
          : 'cross_role_collisions');

    if (denyAll) {
      return {
        topic: 'Yashirin bog‘liqliklar tahlili',
        kpis: [{ label: 'Topilganlar', value: '0', tone: 'warning' }],
        summary: 'Hududiy vakolatingiz doirasida yashirin bog‘liqlik topilmadi.',
        highlights: [],
        links: [],
        facts: { mode, total: 0, items: [] },
      };
    }

    return this.withAgentCache(
      'hidden_links',
      allowedIds,
      {
        mode,
        entity_type: query.entity_type ?? null,
        entity_id: query.entity_id ?? null,
        target_type: query.target_type ?? null,
        target_id: query.target_id ?? null,
        max_hops: query.max_hops ?? 3,
        limit,
      },
      90,
      () => this.computeHiddenLinks(query, mode, limit, allowedSet),
    );
  }

  private async computeHiddenLinks(
    query: AgentHiddenLinksQueryDto,
    mode: string,
    limit: number,
    allowedSet: Set<string> | null,
  ): Promise<AgentFactsResponse> {
    const denyAll = false;

    if (denyAll) {
      return {
        topic: 'Yashirin bog‘liqliklar tahlili',
        kpis: [{ label: 'Topilganlar', value: '0', tone: 'warning' }],
        summary: 'Hududiy vakolatingiz doirasida yashirin bog‘liqlik topilmadi.',
        highlights: [],
        links: [],
        facts: { mode, total: 0, items: [] },
      };
    }

    if (mode === 'cross_role_collisions') {
      return this.getCrossRoleCollisions(allowedSet, limit);
    }
    if (mode === 'probable_matches') {
      return this.getProbableMatches(allowedSet, limit);
    }

    if (!query.entity_type || !query.entity_id) {
      throw new BadRequestException(`mode='${mode}' uchun entity_type va entity_id majburiy`);
    }
    const maxHops = query.max_hops ?? 3;
    const startKey = `${query.entity_type}:${query.entity_id}`;
    const targetKey =
      mode === 'shortest_path'
        ? (() => {
            if (!query.target_type || !query.target_id) {
              throw new BadRequestException(
                "mode='shortest_path' uchun target_type va target_id majburiy",
              );
            }
            return `${query.target_type}:${query.target_id}`;
          })()
        : null;

    const { nodes, edges } = await this.loadUnifiedEntityGraph(null, allowedSet);
    const adj = new Map<string, Array<{ next: string; edge: GraphEdge }>>();
    for (const e of edges) {
      // For district-scoped officers, only traverse edges inside allowed districts or ownership links
      if (allowedSet && e.district_id && !allowedSet.has(e.district_id)) {
        continue;
      }
      const listA = adj.get(e.from) ?? [];
      listA.push({ next: e.to, edge: e });
      adj.set(e.from, listA);

      const listB = adj.get(e.to) ?? [];
      listB.push({ next: e.from, edge: e });
      adj.set(e.to, listB);
    }

    const visited = new Map<string, { hop: number; prev: string | null; via: string | null }>();
    visited.set(startKey, { hop: 0, prev: null, via: null });
    const queue: string[] = [startKey];

    while (queue.length > 0) {
      const cur = queue.shift()!;
      const info = visited.get(cur)!;
      if (targetKey && cur === targetKey) break;
      if (info.hop >= maxHops) continue;
      for (const { next, edge } of adj.get(cur) ?? []) {
        if (!visited.has(next)) {
          visited.set(next, { hop: info.hop + 1, prev: cur, via: edge.relation });
          queue.push(next);
        }
      }
    }

    const reconstructPath = (endKey: string) => {
      const steps: Array<{ key: string; label: string; route: string; via: string | null }> = [];
      let cur: string | null = endKey;
      while (cur) {
        const meta = nodes.get(cur);
        const v = visited.get(cur);
        steps.unshift({
          key: cur,
          label: meta?.label ?? cur,
          route: meta?.route ?? '/financial-flow',
          via: v?.via ?? null,
        });
        cur = v?.prev ?? null;
      }
      return steps;
    };

    if (mode === 'shortest_path' && targetKey) {
      const found = visited.has(targetKey);
      const path = found ? reconstructPath(targetKey) : [];
      return {
        topic: 'Ikki obyekt o‘rtasidagi yashirin ko‘prik',
        kpis: [
          {
            label: 'Aloqa holati',
            value: found ? 'Topildi' : 'Topilmadi',
            tone: found ? 'danger' : 'success',
          },
          {
            label: 'Qadamlar soni',
            value: found ? `${path.length - 1} hop` : '—',
            tone: 'primary',
          },
        ],
        summary: found
          ? `Ikki obyekt o‘rtasida ${path.length - 1} qadamli yashirin bog‘liqlik aniqlandi: ${path.map((s) => s.label).join(' → ')}.`
          : `${maxHops} qadam ichida ushbu ikki obyekt o‘rtasida bog‘liqlik topilmadi.`,
        highlights: found
          ? path.slice(1).map((s, i) => `${i + 1}-qadam (${s.via ?? 'link'}): ${s.label}`)
          : [],
        links: path.slice(0, 4).map((s) => ({ label: s.label, route: s.route })),
        facts: { mode, found, hops: found ? path.length - 1 : null, path },
      };
    }

    const discovered = Array.from(visited.entries())
      .filter(([k]) => k !== startKey)
      .sort((a, b) => a[1].hop - b[1].hop)
      .slice(0, limit)
      .map(([k, info]) => {
        const meta = nodes.get(k);
        return {
          entity_type: meta?.entity_type ?? k.split(':')[0],
          entity_id: meta?.entity_id ?? k.split(':')[1],
          label: meta?.label ?? k,
          route: meta?.route ?? '/financial-flow',
          hop: info.hop,
          via: info.via,
          path: reconstructPath(k).map((p) => p.label),
        };
      });

    return {
      topic: `Ko‘p qadamli yashirin bog‘liqliklar (${maxHops} hopgacha)`,
      kpis: [
        {
          label: 'Topilgan obyektlar',
          value: fmtNum(discovered.length),
          tone: discovered.length > 0 ? 'danger' : 'success',
        },
        { label: 'Maksimal chuqurlik', value: `${maxHops} hop`, tone: 'primary' },
      ],
      summary:
        discovered.length === 0
          ? `${maxHops} qadam ichida ushbu obyekt bilan bog‘langan qo‘shimcha yashirin izlar topilmadi.`
          : `Ushbu obyekt orqali ${maxHops} qadam ichida ${discovered.length} ta yashirin bog‘liq obyekt aniqlandi.`,
      highlights: discovered
        .slice(0, 4)
        .map((d) => `${d.hop}-hop [${d.entity_type}] ${d.label} (${d.via ?? 'bog‘liq'})`),
      links: discovered.slice(0, 4).map((d) => ({ label: d.label, route: d.route })),
      facts: {
        mode,
        start: startKey,
        max_hops: maxHops,
        total: discovered.length,
        items: discovered,
      },
    };
  }

  private async getCrossRoleCollisions(
    allowedSet: Set<string> | null,
    limit: number,
  ): Promise<AgentFactsResponse> {
    const rows = await this.dataSource.query<
      Array<{
        entity_type: AgentSingleEntityType;
        entity_id: string;
        label: string | null;
        victim_apps: string;
        suspect_apps: string;
        district_ids: string[] | null;
        district_names: string[] | null;
      }>
    >(
      `WITH base AS (
         SELECT
           CASE
             WHEN eal.card_id IS NOT NULL THEN 'card'
             WHEN eal.phone_id IS NOT NULL THEN 'phone'
             WHEN eal.identifier_id IS NOT NULL THEN 'identifier'
             ELSE 'citizen'
           END AS entity_type,
           COALESCE(eal.card_id, eal.phone_id, eal.identifier_id, eal.citizen_id) AS entity_id,
           COALESCE(c.card_number, p.formatted_number, p.phone_number, di.raw_value, cz.full_name) AS label,
           eal.role,
           eal.application_id,
           a.district_id,
           d.name AS district_name
         FROM entity_application_links eal
         INNER JOIN applications a ON a.id = eal.application_id AND a.is_deleted = false
         LEFT JOIN districts d ON d.id = a.district_id
         LEFT JOIN cards c ON c.id = eal.card_id
         LEFT JOIN phones p ON p.id = eal.phone_id
         LEFT JOIN digital_identifiers di ON di.id = eal.identifier_id
         LEFT JOIN citizens cz ON cz.id = eal.citizen_id
         WHERE COALESCE(eal.card_id, eal.phone_id, eal.identifier_id, eal.citizen_id) IS NOT NULL
       )
       SELECT
         entity_type,
         entity_id,
         MAX(label) AS label,
         COUNT(DISTINCT application_id) FILTER (WHERE role = 'VICTIM') AS victim_apps,
         COUNT(DISTINCT application_id) FILTER (WHERE role IN ('DROPPER', 'SUSPECT', 'TRANSIT')) AS suspect_apps,
         ARRAY_AGG(DISTINCT district_id) FILTER (WHERE district_id IS NOT NULL) AS district_ids,
         ARRAY_AGG(DISTINCT district_name) FILTER (WHERE district_name IS NOT NULL) AS district_names
       FROM base
       GROUP BY entity_type, entity_id
       HAVING COUNT(DISTINCT application_id) FILTER (WHERE role = 'VICTIM') > 0
          AND COUNT(DISTINCT application_id) FILTER (WHERE role IN ('DROPPER', 'SUSPECT', 'TRANSIT')) > 0
       ORDER BY (COUNT(DISTINCT application_id) FILTER (WHERE role IN ('DROPPER', 'SUSPECT', 'TRANSIT'))) DESC
       LIMIT $1`,
      [limit * 3],
    );

    const filtered = rows
      .filter((r) => {
        if (!allowedSet) return true;
        return (r.district_ids ?? []).some((id) => allowedSet.has(id));
      })
      .slice(0, limit)
      .map((r) => ({
        entity_type: r.entity_type,
        entity_id: r.entity_id,
        label: r.label || r.entity_type,
        route: entityRoute(r.entity_type, r.entity_id),
        victim_apps: Number(r.victim_apps),
        suspect_apps: Number(r.suspect_apps),
        districts: (r.district_ids ?? [])
          .map((id, i) => maskDistrictName(id, r.district_names?.[i] ?? null, allowedSet))
          .filter((x): x is string => Boolean(x)),
      }));

    return {
      topic: 'Ikki rolli koliziyalar (Ham jabrlanuvchi, ham dropper/gumonlanuvchi)',
      kpis: [
        {
          label: 'Koliziya obyektlari',
          value: fmtNum(filtered.length),
          tone: filtered.length > 0 ? 'danger' : 'success',
        },
      ],
      summary:
        filtered.length === 0
          ? 'Bir vaqtning o‘zida ham jabrlanuvchi, ham dropper/gumonlanuvchi sifatida qayd etilgan obyekt topilmadi.'
          : `Bazadan ${filtered.length} ta ikki rolli shubhali obyekt (bir ishda jabrlanuvchi, boshqasida dropper/tranzit) aniqlandi.`,
      highlights: filtered
        .slice(0, 4)
        .map(
          (x) =>
            `[${x.entity_type}] ${x.label}: ${x.victim_apps} ta jabrlanuvchi + ${x.suspect_apps} ta dropper/gumonlanuvchi arizasi`,
        ),
      links: filtered.slice(0, 4).map((x) => ({ label: x.label, route: x.route })),
      facts: { mode: 'cross_role_collisions', total: filtered.length, items: filtered },
    };
  }

  private async getProbableMatches(
    allowedSet: Set<string> | null,
    limit: number,
  ): Promise<AgentFactsResponse> {
    const [cardPhoneMatches, nameMatches, maskedCardMatches] = await Promise.all([
      // Signal 1: Card has no citizen_id, linked via card_phones to a phone owned by a citizen
      this.dataSource.query<
        Array<{
          card_id: string;
          card_number: string | null;
          citizen_id: string;
          citizen_name: string | null;
          phone_number: string | null;
          citizen_district_id: string | null;
        }>
      >(
        `SELECT
           c.id AS card_id,
           c.card_number,
           p.citizen_id,
           cz.full_name AS citizen_name,
           COALESCE(p.formatted_number, p.phone_number) AS phone_number,
           cz.district_id AS citizen_district_id
         FROM card_phones cp
         INNER JOIN cards c ON c.id = cp.card_id AND c.citizen_id IS NULL
         INNER JOIN phones p ON p.id = cp.phone_id AND p.citizen_id IS NOT NULL
         INNER JOIN citizens cz ON cz.id = p.citizen_id
         LIMIT $1`,
        [limit],
      ),
      // Signal 2: Unlinked card.full_name matches citizen.full_name via uz_search_norm
      this.dataSource.query<
        Array<{
          card_id: string;
          card_number: string | null;
          card_full_name: string | null;
          citizen_id: string;
          citizen_name: string | null;
          citizen_district_id: string | null;
        }>
      >(
        `SELECT
           c.id AS card_id,
           c.card_number,
           c.full_name AS card_full_name,
           cz.id AS citizen_id,
           cz.full_name AS citizen_name,
           cz.district_id AS citizen_district_id
         FROM cards c
         INNER JOIN citizens cz
           ON uz_search_norm(c.full_name) = uz_search_norm(cz.full_name)
         WHERE c.citizen_id IS NULL
           AND c.full_name IS NOT NULL
           AND LENGTH(TRIM(c.full_name)) >= 6
           AND POSITION(' ' IN TRIM(c.full_name)) > 0
         LIMIT $1`,
        [limit],
      ),
      // Signal 3: Masked card (first 6 + last 4) matching full 16-digit card
      this.dataSource.query<
        Array<{
          masked_card_id: string;
          masked_number: string;
          full_card_id: string;
          card_number: string;
          full_name: string | null;
        }>
      >(
        `SELECT
           c1.id AS masked_card_id,
           c1.masked_number,
           c2.id AS full_card_id,
           c2.card_number,
           COALESCE(c2.full_name, c1.full_name) AS full_name
         FROM cards c1
         INNER JOIN cards c2
           ON c1.id <> c2.id
          AND c2.card_number IS NOT NULL
          AND LENGTH(c2.card_number) = 16
          AND LEFT(REGEXP_REPLACE(c1.masked_number, '[^0-9]', '', 'g'), 6) = LEFT(c2.card_number, 6)
          AND RIGHT(REGEXP_REPLACE(c1.masked_number, '[^0-9]', '', 'g'), 4) = RIGHT(c2.card_number, 4)
         WHERE c1.card_number IS NULL
           AND c1.masked_number IS NOT NULL
           AND LENGTH(REGEXP_REPLACE(c1.masked_number, '[^0-9]', '', 'g')) >= 10
         LIMIT $1`,
        [limit],
      ),
    ]);

    const items: Array<{
      signal: 'CARD_PHONE_TO_CITIZEN' | 'SIMILAR_CITIZEN_NAME' | 'MASKED_CARD_DIGITS';
      confidence: number;
      source_label: string;
      source_route: string;
      target_label: string;
      target_route: string;
      reason: string;
    }> = [];

    for (const r of cardPhoneMatches) {
      if (allowedSet && r.citizen_district_id && !allowedSet.has(r.citizen_district_id)) continue;
      items.push({
        signal: 'CARD_PHONE_TO_CITIZEN',
        confidence: 92,
        source_label: r.card_number || 'Karta',
        source_route: `/cards/${r.card_id}`,
        target_label: r.citizen_name || 'Fuqaro',
        target_route: `/citizens/${r.citizen_id}`,
        reason: `SMS/banking telefoni (${r.phone_number ?? ''}) orqali egasi aniqlangan, lekin karta fuqaroga bog‘lanmagan`,
      });
    }
    for (const r of nameMatches) {
      if (allowedSet && r.citizen_district_id && !allowedSet.has(r.citizen_district_id)) continue;
      items.push({
        signal: 'SIMILAR_CITIZEN_NAME',
        confidence: 85,
        source_label: `${r.card_number || 'Karta'} (${r.card_full_name || ''})`,
        source_route: `/cards/${r.card_id}`,
        target_label: r.citizen_name || 'Fuqaro',
        target_route: `/citizens/${r.citizen_id}`,
        reason: 'Karta egasi F.I.O. si bazadagi fuqaro bilan 100% normallashtirilgan moslikka ega',
      });
    }
    if (!allowedSet) {
      for (const r of maskedCardMatches) {
        items.push({
          signal: 'MASKED_CARD_DIGITS',
          confidence: 80,
          source_label: r.masked_number,
          source_route: `/cards/${r.masked_card_id}`,
          target_label: r.card_number,
          target_route: `/cards/${r.full_card_id}`,
          reason: 'Niqoblangan kartaning bosh 6 va oxirgi 4 raqami to‘liq karta bilan mos',
        });
      }
    }

    const finalItems = items.sort((a, b) => b.confidence - a.confidence).slice(0, limit);
    return {
      topic: 'Bog‘lanmagan ehtimoliy mosliklar (Entity Resolution)',
      kpis: [
        {
          label: 'Ehtimoliy mosliklar',
          value: fmtNum(finalItems.length),
          tone: finalItems.length > 0 ? 'warning' : 'success',
        },
      ],
      summary:
        finalItems.length === 0
          ? 'Hozircha bog‘lanmagan yuqori ehtimollikdagi mosliklar aniqlanmadi.'
          : `Bazadan hali qo‘lda bog‘lanmagan ${finalItems.length} ta yuqori ishonchli karta↔fuqaro/karta mosligi topildi.`,
      highlights: finalItems
        .slice(0, 4)
        .map((i) => `[${i.confidence}%] ${i.source_label} ↔ ${i.target_label}: ${i.reason}`),
      links: finalItems.slice(0, 4).map((i) => ({ label: i.source_label, route: i.source_route })),
      facts: { mode: 'probable_matches', total: finalItems.length, items: finalItems },
    };
  }

  // ===========================================================================
  // 4. GET /agent/analytics/anomalies — Spikes, rapid cashout, fan-in, DQ
  // ===========================================================================
  async getAnomalies(
    query: AgentAnomaliesQueryDto,
    currentUser?: JwtAccessPayload,
  ): Promise<AgentFactsResponse> {
    const { allowedIds, denyAll } = await this.resolveAllowedSet(currentUser);
    const days = query.days ?? 14;
    const limit = query.limit ?? 10;

    if (denyAll) {
      return {
        topic: 'Anomaliyalar va xavf signallari',
        kpis: [{ label: 'Signallar', value: '0', tone: 'success' }],
        summary: 'Hududiy vakolatingiz doirasida anomaliya topilmadi.',
        highlights: [],
        links: [],
        facts: {
          days,
          district_spikes: [],
          crime_method_spikes: [],
          rapid_cashouts: [],
          fan_in_smurfing: [],
          data_quality: { high_damage_unlinked_cards: [], duplicate_fabulas: [] },
        },
      };
    }

    return this.withAgentCache('anomalies', allowedIds, { days, limit }, 60, () =>
      this.computeAnomalies(days, limit, allowedIds),
    );
  }

  private async computeAnomalies(
    days: number,
    limit: number,
    allowedIds: string[] | null,
  ): Promise<AgentFactsResponse> {
    const denyAll = false;

    if (denyAll) {
      return {
        topic: 'Anomaliyalar va xavf signallari',
        kpis: [{ label: 'Signallar', value: '0', tone: 'success' }],
        summary: 'Hududiy vakolatingiz doirasida anomaliya topilmadi.',
        highlights: [],
        links: [],
        facts: {
          days,
          district_spikes: [],
          crime_method_spikes: [],
          rapid_cashouts: [],
          fan_in_smurfing: [],
          data_quality: { high_damage_unlinked_cards: [], duplicate_fabulas: [] },
        },
      };
    }

    const districtClause = allowedIds ? `AND a.district_id = ANY($2::uuid[])` : '';
    const spikeParams: unknown[] = allowedIds ? [days, allowedIds] : [days];
    const limitDistrictParams: unknown[] = allowedIds ? [limit, allowedIds] : [limit];

    const [
      districtSpikes,
      methodSpikes,
      rapidCashouts,
      fanInSmurfing,
      highDamageNoDropper,
      duplicateFabulas,
    ] = await Promise.all([
      // 1) District temporal spike: recent `days` vs preceding `days * 3`
      this.dataSource.query<
        Array<{
          district_id: string;
          district_name: string;
          recent_count: string;
          baseline_per_window: string;
          spike_ratio: string;
        }>
      >(
        `SELECT
           a.district_id,
           d.name AS district_name,
           COUNT(*) FILTER (WHERE COALESCE(a.date, a.created_at) >= NOW() - ($1::int * INTERVAL '1 day')) AS recent_count,
           ROUND((COUNT(*) FILTER (
             WHERE COALESCE(a.date, a.created_at) >= NOW() - ($1::int * 4 * INTERVAL '1 day')
               AND COALESCE(a.date, a.created_at) < NOW() - ($1::int * INTERVAL '1 day')
           ))::numeric / 3.0, 2) AS baseline_per_window,
           ROUND(
             (COUNT(*) FILTER (WHERE COALESCE(a.date, a.created_at) >= NOW() - ($1::int * INTERVAL '1 day')))::numeric
             / GREATEST(
                 (COUNT(*) FILTER (
                   WHERE COALESCE(a.date, a.created_at) >= NOW() - ($1::int * 4 * INTERVAL '1 day')
                     AND COALESCE(a.date, a.created_at) < NOW() - ($1::int * INTERVAL '1 day')
                 ))::numeric / 3.0,
                 1.0
               ),
             2
           ) AS spike_ratio
         FROM applications a
         INNER JOIN districts d ON d.id = a.district_id
         WHERE a.is_deleted = false
           AND COALESCE(a.date, a.created_at) >= NOW() - ($1::int * 4 * INTERVAL '1 day')
           ${districtClause}
         GROUP BY a.district_id, d.name
         HAVING COUNT(*) FILTER (WHERE COALESCE(a.date, a.created_at) >= NOW() - ($1::int * INTERVAL '1 day')) >= 3
         ORDER BY spike_ratio DESC, recent_count DESC
         LIMIT 8`,
        spikeParams,
      ),
      // 2) Crime method temporal spike
      this.dataSource.query<
        Array<{
          crime_method_id: string;
          method_name: string;
          recent_count: string;
          baseline_per_window: string;
          spike_ratio: string;
        }>
      >(
        `SELECT
           a.crime_method_id,
           cm.name AS method_name,
           COUNT(*) FILTER (WHERE COALESCE(a.date, a.created_at) >= NOW() - ($1::int * INTERVAL '1 day')) AS recent_count,
           ROUND((COUNT(*) FILTER (
             WHERE COALESCE(a.date, a.created_at) >= NOW() - ($1::int * 4 * INTERVAL '1 day')
               AND COALESCE(a.date, a.created_at) < NOW() - ($1::int * INTERVAL '1 day')
           ))::numeric / 3.0, 2) AS baseline_per_window,
           ROUND(
             (COUNT(*) FILTER (WHERE COALESCE(a.date, a.created_at) >= NOW() - ($1::int * INTERVAL '1 day')))::numeric
             / GREATEST(
                 (COUNT(*) FILTER (
                   WHERE COALESCE(a.date, a.created_at) >= NOW() - ($1::int * 4 * INTERVAL '1 day')
                     AND COALESCE(a.date, a.created_at) < NOW() - ($1::int * INTERVAL '1 day')
                 ))::numeric / 3.0,
                 1.0
               ),
             2
           ) AS spike_ratio
         FROM applications a
         INNER JOIN crime_methods cm ON cm.id = a.crime_method_id
         WHERE a.is_deleted = false
           AND COALESCE(a.date, a.created_at) >= NOW() - ($1::int * 4 * INTERVAL '1 day')
           ${districtClause}
         GROUP BY a.crime_method_id, cm.name
         HAVING COUNT(*) FILTER (WHERE COALESCE(a.date, a.created_at) >= NOW() - ($1::int * INTERVAL '1 day')) >= 3
         ORDER BY spike_ratio DESC, recent_count DESC
         LIMIT 8`,
        spikeParams,
      ),
      // 3) Rapid cashout velocity (parent transfer -> transit/cashout <= 30 min)
      this.dataSource.query<
        Array<{
          transit_transfer_id: string;
          application_id: string | null;
          sender_card_id: string | null;
          sender_card_number: string | null;
          destination_type: string;
          destination_label: string | null;
          amount: string | null;
          delay_seconds: string;
        }>
      >(
        `SELECT
           child.id AS transit_transfer_id,
           child.application_id,
           child.sender_card_id,
           sc.card_number AS sender_card_number,
           child.destination_type,
           COALESCE(rc.card_number, child.destination_label, di.raw_value) AS destination_label,
           COALESCE(child.amount, 0) AS amount,
           EXTRACT(EPOCH FROM (child.transfer_at - parent.transfer_at))::int AS delay_seconds
         FROM transfers child
         INNER JOIN transfers parent ON parent.id = child.parent_transfer_id
         LEFT JOIN applications a ON a.id = COALESCE(child.application_id, parent.application_id)
         LEFT JOIN cards sc ON sc.id = child.sender_card_id
         LEFT JOIN cards rc ON rc.id = child.receiver_card_id
         LEFT JOIN digital_identifiers di ON di.id = child.receiver_identifier_id
         WHERE child.is_transit = true
           AND child.transfer_at IS NOT NULL
           AND parent.transfer_at IS NOT NULL
           AND child.transfer_at >= parent.transfer_at
           AND EXTRACT(EPOCH FROM (child.transfer_at - parent.transfer_at)) <= 1800
           ${allowedIds ? 'AND a.district_id = ANY($2::uuid[])' : ''}
         ORDER BY delay_seconds ASC, amount DESC
         LIMIT $1`,
        limitDistrictParams,
      ),
      // 4) Fan-in / Smurfing: receiver card getting >=3 distinct primary transfers
      this.dataSource.query<
        Array<{
          card_id: string;
          card_number: string;
          full_name: string | null;
          transfer_count: string;
          distinct_apps: string;
          total_amount: string;
          avg_amount: string;
        }>
      >(
        `SELECT
           c.id AS card_id,
           c.card_number,
           c.full_name,
           COUNT(t.id) AS transfer_count,
           COUNT(DISTINCT t.application_id) AS distinct_apps,
           COALESCE(SUM(t.amount), 0) AS total_amount,
           ROUND(COALESCE(AVG(t.amount), 0), 0) AS avg_amount
         FROM transfers t
         INNER JOIN cards c ON c.id = t.receiver_card_id
         LEFT JOIN applications a ON a.id = t.application_id AND a.is_deleted = false
         WHERE t.is_transit = false
           AND t.receiver_card_id IS NOT NULL
           ${allowedIds ? 'AND a.district_id = ANY($2::uuid[])' : ''}
         GROUP BY c.id, c.card_number, c.full_name
         HAVING COUNT(t.id) >= 3 AND COUNT(DISTINCT t.application_id) >= 2
         ORDER BY COUNT(t.id) DESC, total_amount DESC
         LIMIT $1`,
        limitDistrictParams,
      ),
      // 5) Data quality: high-damage applications (>= 10M UZS) missing receiver/dropper card
      this.dataSource.query<
        Array<{
          application_id: string;
          application_number: string | null;
          district_name: string | null;
          amount: string;
        }>
      >(
        `SELECT
           a.id AS application_id,
           a.application_number,
           d.name AS district_name,
           COALESCE(tr.amount, 0) AS amount
         FROM applications a
         INNER JOIN transfers tr ON tr.id = a.transfer_id AND tr.is_transit = false
         LEFT JOIN districts d ON d.id = a.district_id
         WHERE a.is_deleted = false
           AND tr.amount >= 10000000
           AND tr.receiver_card_id IS NULL
           AND tr.receiver_identifier_id IS NULL
           ${allowedIds ? 'AND a.district_id = ANY($2::uuid[])' : ''}
         ORDER BY tr.amount DESC
         LIMIT $1`,
        limitDistrictParams,
      ),
      // 6) Data quality: duplicate normalized fabulas across distinct citizens
      this.dataSource.query<
        Array<{
          fabula_preview: string;
          app_count: string;
          distinct_citizens: string;
          sample_app_id: string;
        }>
      >(
        `SELECT
           LEFT(MIN(a.description), 120) AS fabula_preview,
           COUNT(*) AS app_count,
           COUNT(DISTINCT a.citizen_id) AS distinct_citizens,
           MIN(a.id::text) AS sample_app_id
         FROM applications a
         WHERE a.is_deleted = false
           AND a.description IS NOT NULL
           AND LENGTH(TRIM(a.description)) >= 40
           ${allowedIds ? 'AND a.district_id = ANY($2::uuid[])' : ''}
         GROUP BY uz_search_norm(a.description)
         HAVING COUNT(*) >= 2 AND COUNT(DISTINCT a.citizen_id) >= 2
         ORDER BY COUNT(*) DESC
         LIMIT $1`,
        limitDistrictParams,
      ),
    ]);

    const realDistrictSpikes = districtSpikes
      .map((r) => ({
        district_id: r.district_id,
        district_name: r.district_name,
        recent_count: Number(r.recent_count),
        baseline_per_window: Number(r.baseline_per_window),
        spike_ratio: Number(r.spike_ratio),
      }))
      .filter((r) => r.spike_ratio >= 2.0);

    const realMethodSpikes = methodSpikes
      .map((r) => ({
        crime_method_id: r.crime_method_id,
        method_name: r.method_name,
        recent_count: Number(r.recent_count),
        baseline_per_window: Number(r.baseline_per_window),
        spike_ratio: Number(r.spike_ratio),
      }))
      .filter((r) => r.spike_ratio >= 2.0);

    const cashoutItems = rapidCashouts.map((r) => ({
      transit_transfer_id: r.transit_transfer_id,
      application_id: r.application_id,
      sender_card_id: r.sender_card_id,
      sender_card_number: r.sender_card_number,
      destination_type: r.destination_type,
      destination_label: r.destination_label,
      amount_uzs: Number(r.amount ?? 0),
      delay_minutes: Math.round((Number(r.delay_seconds) / 60) * 10) / 10,
      route: r.sender_card_id ? `/cards/${r.sender_card_id}` : '/financial-flow',
    }));

    const fanInItems = fanInSmurfing.map((r) => ({
      card_id: r.card_id,
      card_number: r.card_number,
      full_name: r.full_name,
      transfer_count: Number(r.transfer_count),
      distinct_apps: Number(r.distinct_apps),
      total_amount_uzs: Number(r.total_amount),
      avg_amount_uzs: Number(r.avg_amount),
      route: `/cards/${r.card_id}`,
    }));

    const unlinkedHighDamage = highDamageNoDropper.map((r) => ({
      application_id: r.application_id,
      application_number: r.application_number,
      district_name: r.district_name,
      amount_uzs: Number(r.amount),
      route: `/applications/${r.application_id}`,
    }));

    const dupFabulaItems = duplicateFabulas.map((r) => ({
      fabula_preview: r.fabula_preview,
      app_count: Number(r.app_count),
      distinct_citizens: Number(r.distinct_citizens),
      route: `/applications/${r.sample_app_id}`,
    }));

    const totalSignals =
      realDistrictSpikes.length +
      realMethodSpikes.length +
      cashoutItems.length +
      fanInItems.length +
      unlinkedHighDamage.length +
      dupFabulaItems.length;

    const kpis: AgentKpiItem[] = [
      {
        label: 'Hudud/usul portlashlari',
        value: fmtNum(realDistrictSpikes.length + realMethodSpikes.length),
        tone: realDistrictSpikes.length + realMethodSpikes.length > 0 ? 'danger' : 'success',
      },
      {
        label: 'Tezkor naqdlashtirish',
        value: fmtNum(cashoutItems.length),
        tone: cashoutItems.length > 0 ? 'danger' : 'success',
      },
      {
        label: 'Fan-in dropper kartalar',
        value: fmtNum(fanInItems.length),
        tone: fanInItems.length > 0 ? 'warning' : 'success',
      },
      {
        label: 'Sifat/dublikat signallari',
        value: fmtNum(unlinkedHighDamage.length + dupFabulaItems.length),
        tone: 'warning',
      },
    ];

    const highlights: string[] = [];
    if (realDistrictSpikes[0]) {
      highlights.push(
        `Hududiy portlash: ${realDistrictSpikes[0].district_name} oxirgi ${days} kunda ${realDistrictSpikes[0].recent_count} ta (${realDistrictSpikes[0].spike_ratio}× o‘sish).`,
      );
    }
    if (realMethodSpikes[0]) {
      highlights.push(
        `Usul portlashi: "${realMethodSpikes[0].method_name}" ${realMethodSpikes[0].recent_count} ta (${realMethodSpikes[0].spike_ratio}× o‘sish).`,
      );
    }
    if (cashoutItems[0]) {
      highlights.push(
        `Tezkor chiqish: ${cashoutItems[0].sender_card_number ?? 'Karta'} → ${cashoutItems[0].destination_label ?? cashoutItems[0].destination_type} (${cashoutItems[0].delay_minutes} daqiqada, ${fmtMoneyUzs(cashoutItems[0].amount_uzs)}).`,
      );
    }
    if (fanInItems[0]) {
      highlights.push(
        `Fan-in yig‘uvchi karta: ${fanInItems[0].card_number} (${fanInItems[0].transfer_count} ta o‘tkazma, ${fanInItems[0].distinct_apps} ta ariza, ${fmtMoneyUzs(fanInItems[0].total_amount_uzs)}).`,
      );
    }

    const links: AgentActionLink[] = [];
    if (fanInItems[0])
      links.push({ label: `Fan-in: ${fanInItems[0].card_number}`, route: fanInItems[0].route });
    if (cashoutItems[0]) links.push({ label: `Tezkor chiqish`, route: cashoutItems[0].route });
    if (unlinkedHighDamage[0]) {
      links.push({
        label: `Dropper kiritilmagan ariza (${fmtMoneyUzs(unlinkedHighDamage[0].amount_uzs)})`,
        route: unlinkedHighDamage[0].route,
      });
    }

    return {
      topic: `Anomaliyalar va xavf signallari (oxirgi ${days} kun)`,
      kpis,
      summary:
        totalSignals === 0
          ? `Oxirgi ${days} kunda keskin anomaliya yoki xavf signali qayd etilmadi.`
          : `Jami ${totalSignals} ta anomaliya signali topildi: ${realDistrictSpikes.length + realMethodSpikes.length} ta keskin o‘sish, ${cashoutItems.length} ta tezkor chiqish, ${fanInItems.length} ta fan-in karta, ${unlinkedHighDamage.length + dupFabulaItems.length} ta ma’lumot sifati ogohlantirishi.`,
      highlights,
      links,
      facts: {
        days,
        total_signals: totalSignals,
        district_spikes: realDistrictSpikes,
        crime_method_spikes: realMethodSpikes,
        rapid_cashouts: cashoutItems,
        fan_in_smurfing: fanInItems,
        data_quality: {
          high_damage_unlinked_cards: unlinkedHighDamage,
          duplicate_fabulas: dupFabulaItems,
        },
      },
    };
  }

  // ===========================================================================
  // 5-8. Expose Existing Intelligence / Financial Flow / Relations / District Comparison
  // ===========================================================================
  async getFinancialFlowCardBrief(
    cardNumber: string,
    currentUser?: JwtAccessPayload,
  ): Promise<AgentFactsResponse> {
    const details = await this.financialFlowService.getCardDetails(cardNumber, currentUser);
    if (!details.card) {
      return {
        topic: `Moliyaviy oqim: ${cardNumber}`,
        kpis: [{ label: 'Holat', value: 'Topilmadi', tone: 'warning' }],
        summary: `${cardNumber} raqamli karta bo‘yicha moliyaviy oqim ma’lumoti topilmadi.`,
        highlights: [],
        links: [{ label: 'Moliyaviy oqim', route: '/financial-flow' }],
        facts: { found: false, card_number: cardNumber },
      };
    }

    const node = details.node;
    const apps = details.linkedApplications ?? [];
    const totalIn = Number(node?.totalIn ?? 0);
    const totalOut = Number(node?.totalOut ?? 0);
    const riskScore = Number(node?.riskScore ?? 0);
    const riskLevel =
      riskScore >= 80 ? 'CRITICAL' : riskScore >= 60 ? 'HIGH' : riskScore >= 35 ? 'MEDIUM' : 'LOW';

    return {
      topic: `Moliyaviy oqim: ${details.card.card_number ?? cardNumber}`,
      kpis: [
        { label: 'Kiruvchi oqim', value: fmtMoneyUzs(totalIn), tone: 'danger' },
        { label: 'Chiquvchi oqim', value: fmtMoneyUzs(totalOut), tone: 'warning' },
        { label: 'Bog‘liq arizalar', value: fmtNum(apps.length), tone: 'primary' },
        {
          label: 'Xavf darajasi',
          value: `${riskLevel} (${riskScore})`,
          tone: riskLevel === 'CRITICAL' || riskLevel === 'HIGH' ? 'danger' : 'primary',
        },
      ],
      summary: `${details.card.card_number ?? cardNumber} (${details.card.full_name ?? 'egasi noma’lum'}) kartasiga ${fmtMoneyUzs(totalIn)} kirgan, ${fmtMoneyUzs(totalOut)} chiqqan; ${apps.length} ta ariza bilan bog‘liq.`,
      highlights: [
        node?.role ? `Rol tasnifi: ${node.role}` : null,
        node?.bankName ? `Bank: ${node.bankName}` : null,
        apps[0]?.application_number ? `Oxirgi bog‘liq ariza: #${apps[0].application_number}` : null,
      ].filter((x): x is string => Boolean(x)),
      links: [
        { label: 'Karta dosyesi', route: `/cards/${details.card.id}` },
        {
          label: 'Moliyaviy oqim sxemasi',
          route: `/financial-flow?card=${encodeURIComponent(details.card.card_number ?? cardNumber)}`,
        },
      ],
      facts: {
        found: true,
        card_id: details.card.id,
        card_number: details.card.card_number,
        full_name: details.card.full_name,
        role: node?.role ?? null,
        risk_level: riskLevel,
        risk_score: riskScore,
        total_received_uzs: totalIn,
        total_sent_uzs: totalOut,
        linked_applications_count: apps.length,
        linked_applications: apps.slice(0, 10),
      },
    };
  }

  async getApplicationRelationsBrief(
    id: string,
    currentUser?: JwtAccessPayload,
  ): Promise<AgentFactsResponse> {
    const [app, relations] = await Promise.all([
      this.applicationsService.findOne(id, currentUser),
      this.applicationsService.getRelations(id, currentUser),
    ]);
    const chain = await this.applicationsChainService.getApplicationChainForCurrent(
      app,
      currentUser,
    );

    const linkedCount = relations.stats?.total_linked_applications ?? 0;
    const totalLoss = relations.stats?.total_linked_loss ?? 0;

    return {
      topic: `Ariza #${app.application_number ?? app.id.slice(0, 8)} bog‘liqliklari va zanjiri`,
      kpis: [
        {
          label: 'Bog‘liq arizalar',
          value: fmtNum(linkedCount),
          tone: linkedCount > 0 ? 'danger' : 'success',
        },
        { label: 'Umumiy zarar', value: fmtMoneyUzs(totalLoss), tone: 'danger' },
        {
          label: 'Takroriy zanjir',
          value: `${chain.total} ta`,
          tone: chain.total > 1 ? 'warning' : 'primary',
        },
      ],
      summary: `Ariza #${app.application_number ?? app.id.slice(0, 8)} bo‘yicha ${linkedCount} ta bog‘liq ariza (jami zarar ${fmtMoneyUzs(totalLoss)}) va ${chain.total} ta takroriy murojaat zanjiri aniqlandi.`,
      highlights: [
        app.citizen?.full_name ? `Arizachi: ${app.citizen.full_name}` : null,
        app.district?.name ? `Tuman: ${app.district.name}` : null,
        relations.stats?.has_cross_role_collision
          ? 'Ikki rolli (jabrlanuvchi + dropper/gumonlanuvchi) koliziya aniqlandi'
          : null,
      ].filter((x): x is string => Boolean(x)),
      links: [
        { label: 'Ariza tafsiloti', route: `/applications/${app.id}` },
        { label: 'Bog‘liqliklar grafigi', route: `/applications/${app.id}/relations` },
      ],
      facts: {
        application_id: app.id,
        application_number: app.application_number,
        stats: relations.stats,
        chain_total: chain.total,
        chain_items: chain.items.slice(0, 10),
        linked_applications: (relations.linked_applications ?? []).slice(0, 10),
        detected_crime_relations: (relations.detected_crime_relations ?? []).slice(0, 10),
      },
    };
  }

  async getRadarBrief(
    query: AgentRadarQueryDto,
    currentUser?: JwtAccessPayload,
  ): Promise<AgentFactsResponse> {
    const probes: Array<{ type: string; value: string }> = [];
    if (query.card_number?.trim()) probes.push({ type: 'card', value: query.card_number.trim() });
    if (query.phone?.trim()) probes.push({ type: 'phone', value: query.phone.trim() });
    if (query.pinfl?.trim()) probes.push({ type: 'pinfl', value: query.pinfl.trim() });
    if (query.passport?.trim()) probes.push({ type: 'passport', value: query.passport.trim() });
    if (query.identifier?.trim())
      probes.push({ type: 'identifier', value: query.identifier.trim() });

    if (probes.length === 0) {
      throw new BadRequestException(
        'Radar tekshiruvi uchun kamida bitta maydon (card_number, phone, pinfl, passport yoki identifier) kerak',
      );
    }

    const results = await Promise.all(
      probes.map(async (p) => ({
        type: p.type,
        value: p.value,
        radar: await this.intelligenceService.checkRadar(p.type, p.value, undefined, currentUser),
      })),
    );

    const totalMatches = results.reduce(
      (sum, r) => sum + (r.radar.appsCount ?? 0) + (r.radar.detectedCrimesCount ?? 0),
      0,
    );
    const hasCollision = results.some((r) => r.radar.found);

    return {
      topic: 'Tezkor Radar koliziya tekshiruvi',
      kpis: [
        { label: 'Tekshirilgan izlar', value: fmtNum(probes.length), tone: 'primary' },
        {
          label: 'Topilgan kesishishlar',
          value: fmtNum(totalMatches),
          tone: hasCollision ? 'danger' : 'success',
        },
      ],
      summary: hasCollision
        ? `Radar tekshiruvida ${totalMatches} ta mavjud ariza/jinoyat bilan kesishish aniqlandi.`
        : 'Tekshirilgan rekvizitlar bo‘yicha bazada avvalgi kesishish topilmadi.',
      highlights: results.map(
        (r) =>
          `[${r.type}] ${r.value}: ${r.radar.found ? `${r.radar.appsCount} ta ariza, ${r.radar.detectedCrimesCount ?? 0} ta aniqlangan jinoyat (${r.radar.riskLevel})` : 'toza'}`,
      ),
      links: results
        .flatMap((r) =>
          r.radar.targetRoute
            ? [{ label: `${r.value} dosyesi`, route: r.radar.targetRoute }]
            : r.radar.entityId &&
                (r.type === 'card' || r.type === 'phone' || r.type === 'identifier')
              ? [{ label: `${r.value} dosyesi`, route: entityRoute(r.type, r.radar.entityId) }]
              : [],
        )
        .slice(0, 4),
      facts: { has_collision: hasCollision, total_matches: totalMatches, probes: results },
    };
  }

  async getDistrictComparison(
    period: AgentPeriod = 'month',
    currentUser?: JwtAccessPayload,
    dates?: AgentDateRangeInput,
  ): Promise<AgentFactsResponse> {
    const { allowedIds, denyAll } = await this.resolveAllowedSet(currentUser);
    if (denyAll) {
      return {
        topic: 'Tumanlar kesimida qiyosiy tahlil',
        kpis: [{ label: 'Tumanlar', value: '0', tone: 'warning' }],
        summary: 'Hududiy vakolatingizga biriktirilgan tuman topilmadi.',
        highlights: [],
        links: [{ label: 'Hisobotlar', route: '/reports' }],
        facts: { period, districts: [] },
      };
    }

    const range = resolveAgentRange(period, dates?.dateFrom, dates?.dateTo);
    return this.withAgentCache(
      'district_comparison',
      allowedIds,
      { period, dateFrom: range.dateFrom ?? null, dateTo: range.dateTo ?? null },
      90,
      () => this.computeDistrictComparison(period, allowedIds, dates),
    );
  }

  private async computeDistrictComparison(
    period: AgentPeriod,
    allowedIds: string[] | null,
    dates?: AgentDateRangeInput,
  ): Promise<AgentFactsResponse> {
    const denyAll = false;
    if (denyAll) {
      return {
        topic: 'Tumanlar kesimida qiyosiy tahlil',
        kpis: [{ label: 'Tumanlar', value: '0', tone: 'warning' }],
        summary: 'Hududiy vakolatingizga biriktirilgan tuman topilmadi.',
        highlights: [],
        links: [{ label: 'Hisobotlar', route: '/reports' }],
        facts: { period, districts: [] },
      };
    }

    const range = resolveAgentRange(period, dates?.dateFrom, dates?.dateTo);
    const since = range.start;
    const until = range.custom ? range.end : null;
    const params: unknown[] = [];
    const sinceIdx = since ? `$${params.push(since.toISOString())}` : null;
    const untilIdx = until ? `$${params.push(until.toISOString())}` : null;
    const distIdx = allowedIds ? `$${params.push(allowedIds)}` : null;
    const dateWhere = (col: string): string =>
      [sinceIdx ? `AND ${col} >= ${sinceIdx}` : '', untilIdx ? `AND ${col} <= ${untilIdx}` : '']
        .filter(Boolean)
        .join(' ');

    const [distRows, appRows, ccRows, dcRows] = await Promise.all([
      this.dataSource.query<Array<{ id: string; name: string }>>(
        `SELECT id, name FROM districts ${allowedIds ? `WHERE id = ANY($1::uuid[])` : ''} ORDER BY name ASC`,
        allowedIds ? [allowedIds] : [],
      ),
      this.dataSource.query<Array<{ district_id: string; total: string; damage: string }>>(
        `SELECT a.district_id, COUNT(*) AS total, COALESCE(SUM(tr.amount), 0) AS damage
         FROM applications a
         LEFT JOIN transfers tr ON tr.id = a.transfer_id AND tr.is_transit = false
         WHERE a.is_deleted = false AND a.district_id IS NOT NULL
           ${dateWhere('COALESCE(a.date, a.created_at)')}
           ${distIdx ? `AND a.district_id = ANY(${distIdx}::uuid[])` : ''}
         GROUP BY a.district_id`,
        params,
      ),
      this.dataSource.query<
        Array<{ district_id: string; total: string; solved: string; damage: string }>
      >(
        `SELECT cc.district_id,
                COUNT(*) AS total,
                COUNT(*) FILTER (WHERE cc.is_solved = true) AS solved,
                COALESCE(SUM(cc.damage_amount), 0) AS damage
         FROM criminal_cases cc
         WHERE cc.is_deleted = false AND cc.district_id IS NOT NULL
           ${dateWhere('COALESCE(cc.initiated_at, cc.created_at)')}
           ${distIdx ? `AND cc.district_id = ANY(${distIdx}::uuid[])` : ''}
         GROUP BY cc.district_id`,
        params,
      ),
      this.dataSource.query<
        Array<{ district_id: string; total: string; solved: string; damage: string }>
      >(
        `SELECT dc.district_id,
                COUNT(*) AS total,
                COUNT(*) FILTER (WHERE dc.is_solved = true) AS solved,
                COALESCE(SUM(dc.estimated_damage), 0) AS damage
         FROM detected_crime_details dc
         WHERE dc.is_deleted = false AND dc.district_id IS NOT NULL
           ${dateWhere('COALESCE(dc.detected_at, dc.created_at)')}
           ${distIdx ? `AND dc.district_id = ANY(${distIdx}::uuid[])` : ''}
         GROUP BY dc.district_id`,
        params,
      ),
    ]);

    const appMap = new Map(appRows.map((r) => [r.district_id, r]));
    const ccMap = new Map(ccRows.map((r) => [r.district_id, r]));
    const dcMap = new Map(dcRows.map((r) => [r.district_id, r]));

    const rows = distRows
      .map((d) => {
        const a = appMap.get(d.id);
        const cc = ccMap.get(d.id);
        const dc = dcMap.get(d.id);
        const ccTotal = Number(cc?.total ?? 0);
        const ccSolved = Number(cc?.solved ?? 0);
        return {
          district_id: d.id,
          district_name: d.name,
          applications_total: Number(a?.total ?? 0),
          applications_damage_uzs: Math.round(Number(a?.damage ?? 0)),
          criminal_cases_total: ccTotal,
          criminal_cases_solved: ccSolved,
          criminal_cases_solve_rate_pct: ccTotal > 0 ? Math.round((ccSolved / ccTotal) * 100) : 0,
          criminal_cases_damage_uzs: Math.round(Number(cc?.damage ?? 0)),
          detected_crimes_total: Number(dc?.total ?? 0),
          detected_crimes_solved: Number(dc?.solved ?? 0),
        };
      })
      .sort(
        (a, b) =>
          b.applications_total - a.applications_total ||
          b.criminal_cases_total - a.criminal_cases_total,
      );

    const totalApps = rows.reduce((s, r) => s + r.applications_total, 0);
    const totalCc = rows.reduce((s, r) => s + r.criminal_cases_total, 0);
    const totalDc = rows.reduce((s, r) => s + r.detected_crimes_total, 0);
    const leader = rows[0];

    return {
      topic: `Tumanlar kesimida 3-modul qiyosiy tahlili (${range.custom ? range.label : period})`,
      kpis: [
        { label: 'Jami arizalar', value: fmtNum(totalApps), tone: 'primary' },
        { label: 'Qo‘zg‘atilgan J/I', value: fmtNum(totalCc), tone: 'warning' },
        { label: 'Aniqlangan jinoyatlar', value: fmtNum(totalDc), tone: 'success' },
        {
          label: 'Eng yuqori yuklama',
          value: leader ? `${leader.district_name} (${leader.applications_total})` : '—',
          tone: 'danger',
        },
      ],
      summary: leader
        ? `Tumanlar kesimida jami ${fmtNum(totalApps)} ariza, ${fmtNum(totalCc)} ta qo‘zg‘atilgan J/I va ${fmtNum(totalDc)} ta aniqlangan jinoyat qayd etilgan. Yetakchi hudud: ${leader.district_name}.`
        : 'Tumanlar kesimida ma’lumot topilmadi.',
      highlights: rows
        .slice(0, 4)
        .map(
          (r) =>
            `${r.district_name}: ${r.applications_total} ariza (${fmtMoneyUzs(r.applications_damage_uzs)}), ${r.criminal_cases_total} J/I (fosh etish ${r.criminal_cases_solve_rate_pct}%), ${r.detected_crimes_total} aniqlangan`,
        ),
      links: [{ label: 'Hisobotlar markazi', route: '/reports' }],
      facts: {
        period,
        period_label: range.label,
        ...(range.custom ? { date_from: range.dateFrom, date_to: range.dateTo } : {}),
        total_districts: rows.length,
        districts: rows,
      },
    };
  }

  /**
   * Unified Super Admin analytical breakdowns:
   * crime_methods | neighborhoods | banks | providers | repeat_victims | officers | investigators
   */
  async getAnalyticsBreakdown(
    query: AgentBreakdownQueryDto,
    user: JwtAccessPayload,
  ): Promise<AgentFactsResponse> {
    const kind = query.kind ?? 'crime_methods';
    const period: AgentPeriod = query.period ?? 'all';
    const dates: AgentDateRangeInput = { dateFrom: query.date_from, dateTo: query.date_to };
    const range = resolveAgentRange(period, dates.dateFrom, dates.dateTo);
    const limit = Math.min(Math.max(Number(query.limit ?? 10), 1), 25);
    const allowedIds = await getAllowedDistrictIds(this.userRepo, user);
    if (allowedIds !== null && allowedIds.length === 0) {
      return {
        topic: 'Analitik taqsimot',
        kpis: [{ label: 'Natija', value: '0', tone: 'warning' }],
        summary: 'Hududiy vakolatingiz doirasida mos ma’lumot topilmadi.',
        highlights: [],
        links: [{ label: 'Hisobotlar', route: '/reports' }],
        facts: { kind, period, period_label: range.label, total_groups: 0, items: [] },
      };
    }

    return this.withAgentCache(
      'breakdown',
      allowedIds,
      { kind, period, limit, dateFrom: range.dateFrom ?? null, dateTo: range.dateTo ?? null },
      60,
      () => this.computeAnalyticsBreakdown(kind, period, limit, allowedIds, dates),
    );
  }

  private async computeAnalyticsBreakdown(
    kind: NonNullable<AgentBreakdownQueryDto['kind']>,
    period: AgentPeriod,
    limit: number,
    allowedIds: string[] | null,
    dates?: AgentDateRangeInput,
  ): Promise<AgentFactsResponse> {
    const range = resolveAgentRange(period, dates?.dateFrom, dates?.dateTo);
    const since = range.start;
    const until = range.custom ? range.end : null;

    const params: unknown[] = [];
    const sinceIdx = since ? `$${params.push(since.toISOString())}` : null;
    const untilIdx = until ? `$${params.push(until.toISOString())}` : null;
    const dateWhere = (col: string): string =>
      [sinceIdx ? `AND ${col} >= ${sinceIdx}` : '', untilIdx ? `AND ${col} <= ${untilIdx}` : '']
        .filter(Boolean)
        .join(' ');
    const distIdx = allowedIds ? `$${params.push(allowedIds)}` : null;
    const limIdx = `$${params.push(limit)}`;

    type BreakdownRow = {
      id: string | null;
      label: string;
      sublabel?: string | null;
      total: string;
      damage?: string;
    };

    let topic = 'Analitik taqsimot';
    let route = '/reports';
    let rows: BreakdownRow[] = [];

    if (kind === 'crime_methods') {
      topic = 'Eng ko‘p uchraydigan jinoyat usullari';
      route = '/applications/statistics';
      rows = await this.dataSource.query<BreakdownRow[]>(
        `SELECT cm.id, cm.name AS label, COUNT(a.id) AS total, COALESCE(SUM(tr.amount), 0) AS damage
         FROM applications a
         INNER JOIN crime_methods cm ON cm.id = a.crime_method_id
         LEFT JOIN transfers tr ON tr.id = a.transfer_id AND tr.is_transit = false
         WHERE a.is_deleted = false
           ${dateWhere('COALESCE(a.date, a.created_at)')}
           ${distIdx ? `AND a.district_id = ANY(${distIdx}::uuid[])` : ''}
         GROUP BY cm.id, cm.name
         ORDER BY COUNT(a.id) DESC
         LIMIT ${limIdx}`,
        params,
      );
    } else if (kind === 'neighborhoods') {
      topic = 'Muammoli mahallalar reytingi';
      route = '/applications/statistics';
      rows = await this.dataSource.query<BreakdownRow[]>(
        `SELECT n.id, n.name AS label, d.name AS sublabel, COUNT(a.id) AS total, COALESCE(SUM(tr.amount), 0) AS damage
         FROM applications a
         INNER JOIN citizens c ON c.id = a.citizen_id
         INNER JOIN neighborhoods n ON n.id = c.neighborhood_id
         LEFT JOIN districts d ON d.id = n.district_id
         LEFT JOIN transfers tr ON tr.id = a.transfer_id AND tr.is_transit = false
         WHERE a.is_deleted = false
           ${dateWhere('COALESCE(a.date, a.created_at)')}
           ${distIdx ? `AND a.district_id = ANY(${distIdx}::uuid[])` : ''}
         GROUP BY n.id, n.name, d.name
         ORDER BY COUNT(a.id) DESC
         LIMIT ${limIdx}`,
        params,
      );
    } else if (kind === 'banks') {
      topic = 'Banklar kesimida zarar statistikasi';
      route = '/cards';
      rows = await this.dataSource.query<BreakdownRow[]>(
        `SELECT b.id, b.name AS label, COUNT(tr.id) AS total, COALESCE(SUM(tr.amount), 0) AS damage
         FROM transfers tr
         INNER JOIN cards cd ON cd.id = COALESCE(tr.receiver_card_id, tr.sender_card_id, tr.card_id)
         INNER JOIN banks b ON b.id = cd.bank_id
         LEFT JOIN applications a ON a.id = tr.application_id
         WHERE tr.is_transit = false AND (a.id IS NULL OR a.is_deleted = false)
           ${dateWhere('tr.created_at')}
           ${distIdx ? `AND a.district_id = ANY(${distIdx}::uuid[])` : ''}
         GROUP BY b.id, b.name
         ORDER BY COALESCE(SUM(tr.amount), 0) DESC
         LIMIT ${limIdx}`,
        params,
      );
    } else if (kind === 'providers') {
      topic = 'To‘lov provayderlari ulushi';
      route = '/transfers';
      rows = await this.dataSource.query<BreakdownRow[]>(
        `SELECT pp.id, pp.name AS label, COUNT(tr.id) AS total, COALESCE(SUM(tr.amount), 0) AS damage
         FROM transfers tr
         INNER JOIN payment_providers pp ON pp.id = tr.payment_provider_id
         LEFT JOIN applications a ON a.id = tr.application_id
         WHERE tr.is_transit = false AND (a.id IS NULL OR a.is_deleted = false)
           ${dateWhere('tr.created_at')}
           ${distIdx ? `AND a.district_id = ANY(${distIdx}::uuid[])` : ''}
         GROUP BY pp.id, pp.name
         ORDER BY COUNT(tr.id) DESC
         LIMIT ${limIdx}`,
        params,
      );
    } else if (kind === 'repeat_victims') {
      topic = 'Takroriy murojaatchi fuqarolar';
      route = '/citizens';
      rows = await this.dataSource.query<BreakdownRow[]>(
        `SELECT c.id, c.full_name AS label, COUNT(a.id) AS total, COALESCE(SUM(tr.amount), 0) AS damage
         FROM applications a
         INNER JOIN citizens c ON c.id = a.citizen_id
         LEFT JOIN transfers tr ON tr.id = a.transfer_id AND tr.is_transit = false
         WHERE a.is_deleted = false
           ${dateWhere('COALESCE(a.date, a.created_at)')}
           ${distIdx ? `AND a.district_id = ANY(${distIdx}::uuid[])` : ''}
         GROUP BY c.id, c.full_name
         HAVING COUNT(a.id) >= 2
         ORDER BY COUNT(a.id) DESC, COALESCE(SUM(tr.amount), 0) DESC
         LIMIT ${limIdx}`,
        params,
      );
    } else if (kind === 'officers') {
      topic = 'Xodimlar bo‘yicha jinoyat fosh etish ko‘rsatkichi';
      route = '/detected-crimes';
      rows = await this.dataSource.query<BreakdownRow[]>(
        `SELECT u.id,
                TRIM(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')) AS label,
                COUNT(dc.id) AS total,
                COALESCE(SUM(dc.estimated_damage), 0) AS damage
         FROM detected_crime_details dc
         INNER JOIN users u ON u.id = dc.detected_by_id
         WHERE dc.is_deleted = false
           ${dateWhere('COALESCE(dc.detected_at, dc.created_at)')}
           ${distIdx ? `AND dc.district_id = ANY(${distIdx}::uuid[])` : ''}
         GROUP BY u.id, u.first_name, u.last_name
         ORDER BY COUNT(dc.id) DESC
         LIMIT ${limIdx}`,
        params,
      );
    } else {
      topic = 'Tergovchilar kesimida ish yuklamasi';
      route = '/detected-crimes';
      rows = await this.dataSource.query<BreakdownRow[]>(
        `SELECT inv.id, inv.full_name AS label, inv.rank AS sublabel, COUNT(dc.id) AS total, COALESCE(SUM(dc.estimated_damage), 0) AS damage
         FROM detected_crime_details dc
         INNER JOIN investigators inv ON inv.id = dc.investigator_id
         WHERE dc.is_deleted = false
           ${dateWhere('COALESCE(dc.detected_at, dc.created_at)')}
           ${distIdx ? `AND dc.district_id = ANY(${distIdx}::uuid[])` : ''}
         GROUP BY inv.id, inv.full_name, inv.rank
         ORDER BY COUNT(dc.id) DESC
         LIMIT ${limIdx}`,
        params,
      );
    }

    const totalCount = rows.reduce((s, r) => s + Number(r.total ?? 0), 0);
    const totalDamage = rows.reduce((s, r) => s + Number(r.damage ?? 0), 0);
    const top = rows[0];
    const items = rows.map((r) => ({
      id: r.id,
      label: r.label || 'Noma’lum',
      sublabel: r.sublabel ?? null,
      count: Number(r.total ?? 0),
      damage_uzs: Math.round(Number(r.damage ?? 0)),
    }));

    const links: AgentActionLink[] = [{ label: topic, route }];
    if (kind === 'repeat_victims') {
      for (const it of items.slice(0, 3)) {
        if (it.id) links.push({ label: it.label, route: `/citizens/${it.id}` });
      }
    }

    const periodLabel = range.label;
    // Totals cover only the listed rows; say so when the list is cut at the limit.
    const scope = items.length >= limit ? `top-${items.length}` : 'ro‘yxat';
    const mostDamage = items.reduce<(typeof items)[number] | null>(
      (best, it) => (it.damage_uzs > (best?.damage_uzs ?? 0) ? it : best),
      null,
    );
    const summary = top
      ? [
          `${periodLabel}: ${topic.charAt(0).toLowerCase()}${topic.slice(1)} — eng ko‘pi ${top.label} (${fmtNum(Number(top.total ?? 0))} ta).`,
          mostDamage && mostDamage.damage_uzs > 0
            ? `Eng ko‘p zarar ${mostDamage.label} bo‘yicha: ${fmtNum(mostDamage.count)} ta holatda jami ${fmtMoneyUzs(mostDamage.damage_uzs)}.`
            : '',
        ]
          .filter(Boolean)
          .join(' ')
      : `${periodLabel}: ${topic} bo‘yicha ma’lumot topilmadi.`;

    return {
      topic: `${topic} (${periodLabel})`,
      kpis: [
        { label: 'Topilgan guruhlar', value: fmtNum(items.length), tone: 'primary' },
        { label: `Holatlar (${scope})`, value: fmtNum(totalCount), tone: 'warning' },
        { label: `Zarar (${scope})`, value: fmtMoneyUzs(totalDamage), tone: 'danger' },
        {
          label: 'Yetakchi',
          value: top ? `${top.label || '—'} (${top.total})` : '—',
          tone: 'default',
        },
      ],
      summary,
      highlights: items
        .slice(0, 5)
        .map(
          (it, idx) =>
            `#${idx + 1} ${it.label}${it.sublabel ? ` (${it.sublabel})` : ''}: ${it.count} ta (${fmtMoneyUzs(it.damage_uzs)})`,
        ),
      links,
      facts: {
        kind,
        period,
        period_label: periodLabel,
        ...(range.custom ? { date_from: range.dateFrom, date_to: range.dateTo } : {}),
        total_groups: items.length,
        items,
      },
    };
  }

  /**
   * Super Admin system health & background operations overview (`GET /api/agent/system-health`).
   */
  async getSystemHealthSummary(): Promise<AgentFactsResponse> {
    const start = Date.now();
    await this.dataSource.query('SELECT 1');
    const dbLatencyMs = Date.now() - start;

    const [appCnt, userCnt, auditToday] = await Promise.all([
      this.dataSource
        .query<Array<{ c: string }>>(
          'SELECT COUNT(*) AS c FROM applications WHERE is_deleted = false',
        )
        .then((r) => Number(r[0]?.c ?? 0))
        .catch(() => 0),
      this.dataSource
        .query<Array<{ c: string }>>('SELECT COUNT(*) AS c FROM users')
        .then((r) => Number(r[0]?.c ?? 0))
        .catch(() => 0),
      this.dataSource
        .query<Array<{ c: string }>>(
          `SELECT COUNT(*) AS c FROM audit_logs WHERE created_at >= NOW() - INTERVAL '24 hours'`,
        )
        .then((r) => Number(r[0]?.c ?? 0))
        .catch(() => 0),
    ]);

    const uptimeMin = Math.round(process.uptime() / 60);
    const rssMb = Math.round(process.memoryUsage().rss / (1024 * 1024));

    return {
      topic: 'Tizim sog‘ligi va operatsiyalar holati',
      kpis: [
        { label: 'PostgreSQL', value: `OK (${dbLatencyMs} ms)`, tone: 'success' },
        { label: 'Backend RAM', value: `${rssMb} MB`, tone: 'primary' },
        { label: 'Uptime', value: `${uptimeMin} daq`, tone: 'default' },
        { label: '24s Audit log', value: fmtNum(auditToday), tone: 'warning' },
      ],
      summary: `Tizim barqaror ishlamoqda: PostgreSQL javob vaqti ${dbLatencyMs} ms, jami ${fmtNum(appCnt)} ta faol ariza, ${fmtNum(userCnt)} ta xodim va oxirgi 24 soatda ${fmtNum(auditToday)} ta audit yozuvi qayd etilgan.`,
      highlights: [
        `Ma'lumotlar bazasi (PostgreSQL): faol (${dbLatencyMs} ms)`,
        `Server xotirasi (RSS): ${rssMb} MB · Ishlash vaqti: ${uptimeMin} daqiqa`,
        `Bazadagi yozuvlar: ${fmtNum(appCnt)} ta ariza, ${fmtNum(userCnt)} ta xodim`,
      ],
      links: [
        { label: 'Audit va trafik', route: '/audit' },
        { label: 'Xodimlar boshqaruvi', route: '/users' },
      ],
      facts: {
        db_ok: true,
        db_latency_ms: dbLatencyMs,
        rss_mb: rssMb,
        uptime_minutes: uptimeMin,
        active_applications: appCnt,
        users_total: userCnt,
        audit_logs_24h: auditToday,
      },
    };
  }

  /**
   * Read-only user lookup for Root Super Admin mutation proposal resolution (`GET /api/agent/users/lookup`).
   */
  async lookupUsersForAdmin(query: AgentUserLookupQueryDto) {
    const search = (query.search ?? '').trim();
    const limit = Math.min(Math.max(Number(query.limit ?? 5), 1), 10);
    const params: unknown[] = [];
    let where = '1=1';
    if (search) {
      const idx = `$${params.push(`%${search}%`)}`;
      where = `(a.username ILIKE ${idx} OR COALESCE(u.first_name, '') ILIKE ${idx} OR COALESCE(u.last_name, '') ILIKE ${idx} OR (COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')) ILIKE ${idx})`;
    }
    const limIdx = `$${params.push(limit)}`;
    const rows = await this.dataSource.query<
      Array<{
        id: string;
        username: string;
        first_name: string | null;
        last_name: string | null;
        role: string;
        is_root: boolean;
      }>
    >(
      `SELECT u.id, a.username, u.first_name, u.last_name, a.role, a.is_root
       FROM users u
       INNER JOIN auth a ON a.id = u.auth_id
       WHERE ${where}
       ORDER BY a.username ASC
       LIMIT ${limIdx}`,
      params,
    );
    return {
      total: rows.length,
      items: rows.map((r) => ({
        id: r.id,
        username: r.username,
        full_name: `${r.first_name ?? ''} ${r.last_name ?? ''}`.trim() || r.username,
        role: r.role,
        is_root: Boolean(r.is_root),
      })),
    };
  }
}

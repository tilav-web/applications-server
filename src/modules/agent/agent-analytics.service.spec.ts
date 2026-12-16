import { BadRequestException } from '@nestjs/common';
import type { DataSource, Repository } from 'typeorm';

import { Role } from '../../common/enums/role.enum';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import type { ApplicationsService } from '../applications/applications.service';
import type { ApplicationsChainService } from '../applications/applications-chain.service';
import type { FinancialFlowService } from '../financial-flow/financial-flow.service';
import type { IntelligenceService } from '../intelligence/intelligence.service';
import type { User } from '../users/user.entity';
import { AgentAnalyticsService } from './agent-analytics.service';

describe('AgentAnalyticsService (unit)', () => {
  const officerNoDistricts: JwtAccessPayload = {
    sub: 'auth-officer-empty',
    username: 'empty_officer',
    role: Role.DISTRICT_OFFICER,
    is_root: false,
    scope: 'agent:read',
  };
  const superAdmin: JwtAccessPayload = {
    sub: 'auth-sa',
    username: 'admin',
    role: Role.SUPER_ADMIN,
    is_root: true,
    scope: 'agent:read',
  };

  let dataSource: { query: jest.Mock };
  let userRepo: { findOne: jest.Mock };
  let financialFlowService: { getCardDetails: jest.Mock };
  let applicationsService: { findOne: jest.Mock; getRelations: jest.Mock };
  let applicationsChainService: { getApplicationChainForCurrent: jest.Mock };
  let intelligenceService: { checkRadar: jest.Mock };
  let service: AgentAnalyticsService;

  beforeEach(() => {
    dataSource = { query: jest.fn().mockResolvedValue([]) };
    userRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: 'u-empty',
        assigned_districts: [],
      }),
    };
    financialFlowService = { getCardDetails: jest.fn() };
    applicationsService = { findOne: jest.fn(), getRelations: jest.fn() };
    applicationsChainService = { getApplicationChainForCurrent: jest.fn() };
    intelligenceService = { checkRadar: jest.fn() };

    service = new AgentAnalyticsService(
      dataSource as unknown as DataSource,
      userRepo as unknown as Repository<User>,
      financialFlowService as unknown as FinancialFlowService,
      applicationsService as unknown as ApplicationsService,
      applicationsChainService as unknown as ApplicationsChainService,
      intelligenceService as unknown as IntelligenceService,
    );
  });

  it('fails closed with empty results for DISTRICT_OFFICER with no assigned districts', async () => {
    const fraudsters = await service.getFraudstersLeaderboard({}, officerNoDistricts);
    const clusters = await service.getFraudClusters({}, officerNoDistricts);
    const hidden = await service.getHiddenLinks({}, officerNoDistricts);
    const anomalies = await service.getAnomalies({}, officerNoDistricts);
    const comparison = await service.getDistrictComparison('month', officerNoDistricts);

    expect(fraudsters.facts.total).toBe(0);
    expect(clusters.facts.total).toBe(0);
    expect(hidden.facts.total).toBe(0);
    expect(anomalies.facts.district_spikes).toEqual([]);
    expect(comparison.facts.districts).toEqual([]);
    expect(dataSource.query).not.toHaveBeenCalled();
  });

  it('rejects missing entity_id for neighbors/shortest_path and empty radar probes', async () => {
    await expect(service.getHiddenLinks({ mode: 'neighbors' }, superAdmin)).rejects.toThrow(
      BadRequestException,
    );

    await expect(
      service.getHiddenLinks(
        {
          mode: 'shortest_path',
          entity_type: 'card',
          entity_id: '550e8400-e29b-41d4-a716-446655440000',
        },
        superAdmin,
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(service.getRadarBrief({}, superAdmin)).rejects.toThrow(BadRequestException);
  });

  it('wraps FinancialFlowService.getCardDetails for missing and found cards', async () => {
    financialFlowService.getCardDetails.mockResolvedValueOnce({
      card: null,
      node: undefined,
      linkedApplications: [],
    });
    const missing = await service.getFinancialFlowCardBrief('8600111122223333', superAdmin);
    expect(missing.facts.found).toBe(false);

    financialFlowService.getCardDetails.mockResolvedValueOnce({
      card: { id: 'c-1', card_number: '8600111122223333', full_name: 'Test Dropper' },
      node: {
        role: 'MULE_DROPPER',
        riskScore: 88,
        bankName: 'Agrobank',
        totalIn: 25_000_000,
        totalOut: 24_000_000,
      },
      linkedApplications: [{ id: 'a-1', application_number: '2026-0001' }],
    });
    const found = await service.getFinancialFlowCardBrief('8600111122223333', superAdmin);
    expect(found.facts.found).toBe(true);
    expect(found.facts.total_received_uzs).toBe(25_000_000);
    expect(found.links[0].route).toBe('/cards/c-1');
  });

  it('combines application relations and repeat chain cleanly', async () => {
    const app = {
      id: 'app-1',
      application_number: '2026-0099',
      citizen: { full_name: 'Karimov A.' },
      district: { name: 'Qarshi sh.' },
    };
    applicationsService.findOne.mockResolvedValueOnce(app);
    applicationsService.getRelations.mockResolvedValueOnce({
      stats: {
        total_linked_applications: 3,
        total_linked_loss: 42_000_000,
        has_cross_role_collision: true,
      },
      linked_applications: [{ id: 'app-2' }],
      detected_crime_relations: [],
    });
    applicationsChainService.getApplicationChainForCurrent.mockResolvedValueOnce({
      total: 2,
      items: [{ id: 'app-1' }, { id: 'app-0' }],
    });

    const brief = await service.getApplicationRelationsBrief('app-1', superAdmin);
    expect(brief.facts.chain_total).toBe(2);
    expect(brief.links).toContainEqual({
      label: 'Bog‘liqliklar grafigi',
      route: '/applications/app-1/relations',
    });
  });

  it('caches heavy analytics in StatisticsCacheService with RBAC scopeKey isolation', async () => {
    const cacheStore = new Map<string, unknown>();
    const statsCache = {
      buildScopeKey: jest.fn((ids: string[] | null) =>
        ids === null ? 'all' : ids.length === 0 ? 'none' : ids.slice().sort().join(','),
      ),
      getOrCompute: jest.fn(
        async (opts: {
          endpoint: string;
          scopeKey: string;
          params: Record<string, unknown>;
          compute: () => Promise<unknown>;
        }) => {
          const key = `${opts.endpoint}:${opts.scopeKey}:${JSON.stringify(opts.params)}`;
          if (cacheStore.has(key)) return cacheStore.get(key);
          const val = await opts.compute();
          cacheStore.set(key, val);
          return val;
        },
      ),
    };

    const cachedService = new AgentAnalyticsService(
      dataSource as unknown as DataSource,
      userRepo as unknown as Repository<User>,
      financialFlowService as unknown as FinancialFlowService,
      applicationsService as unknown as ApplicationsService,
      applicationsChainService as unknown as ApplicationsChainService,
      intelligenceService as unknown as IntelligenceService,
      statsCache as unknown as import('../redis/statistics-cache.service').StatisticsCacheService,
    );

    // 1st call for superAdmin hits DB
    await cachedService.getDistrictComparison('month', superAdmin);
    const queriesAfterFirst = dataSource.query.mock.calls.length;
    expect(queriesAfterFirst).toBeGreaterThan(0);

    // 2nd call for superAdmin hits Redis cache -> 0 new SQL queries
    await cachedService.getDistrictComparison('month', superAdmin);
    expect(dataSource.query.mock.calls.length).toBe(queriesAfterFirst);

    // District officer with district d-1 gets a different scopeKey -> isolated cache miss
    const officerD1: JwtAccessPayload = {
      sub: 'auth-d1',
      username: 'officer_d1',
      role: Role.DISTRICT_OFFICER,
      is_root: false,
      scope: 'agent:read',
    };
    userRepo.findOne.mockResolvedValueOnce({
      id: 'u-d1',
      assigned_districts: [{ id: 'd-1' }],
    });
    await cachedService.getDistrictComparison('month', officerD1);
    expect(dataSource.query.mock.calls.length).toBeGreaterThan(queriesAfterFirst);
    expect(statsCache.buildScopeKey).toHaveBeenCalledWith(null);
    expect(statsCache.buildScopeKey).toHaveBeenCalledWith(['d-1']);
  });

  it('bounds breakdown SQL on both sides for a custom range', async () => {
    userRepo.findOne.mockResolvedValue({ id: 'u-sa', assigned_districts: [] });
    await service.getAnalyticsBreakdown(
      { kind: 'crime_methods', date_from: '2026-01-01', date_to: '2026-01-31', limit: 5 },
      superAdmin,
    );
    const [sql, params] = dataSource.query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('>= $1');
    expect(sql).toContain('<= $2');
    expect(params[0]).toBe('2025-12-31T19:00:00.000Z');
    expect(params[1]).toBe('2026-01-31T18:59:59.999Z');
  });

  it('bounds district comparison SQL for a custom range', async () => {
    userRepo.findOne.mockResolvedValue({ id: 'u-sa', assigned_districts: [] });
    await service.getDistrictComparison('month', superAdmin, {
      dateFrom: '2026-01-01',
      dateTo: '2026-01-31',
    });
    const sqls = dataSource.query.mock.calls.map((c) => c[0] as string);
    expect(sqls.some((q) => q.includes('<= $2'))).toBe(true);
  });
});

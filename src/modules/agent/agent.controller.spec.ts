import 'reflect-metadata';

import { GUARDS_METADATA } from '@nestjs/common/constants';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { ROLES_KEY } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/enums/role.enum';
import { AgentReadGuard } from '../../common/guards/agent-read.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { AgentController } from './agent.controller';
import type { AgentService } from './agent.service';
import type { AgentAnalyticsService } from './agent-analytics.service';
import type { AgentResourcesService } from './agent-resources.service';
import { AGENT_REFERENCE_TYPES, AGENT_TOOLS_CATALOG } from './agent-tools.catalog';
import { AgentBreakdownQueryDto } from './dto/agent-analytics.dto';
import {
  AgentApplicationsQueryDto,
  AgentCitizensQueryDto,
  AgentCriminalCasesQueryDto,
  AgentTransfersQueryDto,
} from './dto/agent-resources.dto';

describe('AgentController & Agent Resource DTO validation', () => {
  const user: JwtAccessPayload = {
    sub: 'auth-1',
    username: 'boss',
    role: Role.BOSS,
    is_root: false,
    scope: 'agent:read',
  };

  const agentService = {
    getOverview: jest.fn().mockResolvedValue({ ok: true }),
    getDistrictBrief: jest.fn().mockResolvedValue({ ok: true }),
    getSlaRisks: jest.fn().mockResolvedValue({ ok: true }),
    searchEntities: jest.fn().mockResolvedValue({ ok: true }),
    getEntityBriefByQuery: jest.fn().mockResolvedValue({ ok: true }),
    getEntityBriefById: jest.fn().mockResolvedValue({ ok: true }),
    getApplicationBrief: jest.fn().mockResolvedValue({ ok: true }),
    getCriminalCasesSummary: jest.fn().mockResolvedValue({ ok: true }),
    getAuditSummary: jest.fn().mockResolvedValue({ ok: true }),
  };

  const resourcesService = {
    lookupReference: jest.fn().mockResolvedValue({ ok: true }),
    getDailyBrief: jest.fn().mockResolvedValue({ ok: true }),
    getTopicBrief: jest.fn().mockResolvedValue({ ok: true }),
    findAllApplications: jest.fn().mockResolvedValue({ ok: true }),
    findOneApplication: jest.fn().mockResolvedValue({ ok: true }),
    findAllCitizens: jest.fn().mockResolvedValue({ ok: true }),
    findOneCitizen: jest.fn().mockResolvedValue({ ok: true }),
    findAllCards: jest.fn().mockResolvedValue({ ok: true }),
    findOneCard: jest.fn().mockResolvedValue({ ok: true }),
    findAllTransfers: jest.fn().mockResolvedValue({ ok: true }),
    findOneTransfer: jest.fn().mockResolvedValue({ ok: true }),
    findAllCriminalCases: jest.fn().mockResolvedValue({ ok: true }),
    findOneCriminalCase: jest.fn().mockResolvedValue({ ok: true }),
    findAllDetectedCrimes: jest.fn().mockResolvedValue({ ok: true }),
    findOneDetectedCrime: jest.fn().mockResolvedValue({ ok: true }),
    findAllPhones: jest.fn().mockResolvedValue({ ok: true }),
    findOnePhone: jest.fn().mockResolvedValue({ ok: true }),
    findAllIdentifiers: jest.fn().mockResolvedValue({ ok: true }),
    findOneIdentifier: jest.fn().mockResolvedValue({ ok: true }),
  };

  const analyticsService = {
    getFraudstersLeaderboard: jest.fn().mockResolvedValue({ ok: true }),
    getFraudClusters: jest.fn().mockResolvedValue({ ok: true }),
    getHiddenLinks: jest.fn().mockResolvedValue({ ok: true }),
    getAnomalies: jest.fn().mockResolvedValue({ ok: true }),
    getFinancialFlowCardBrief: jest.fn().mockResolvedValue({ ok: true }),
    getApplicationRelationsBrief: jest.fn().mockResolvedValue({ ok: true }),
    getRadarBrief: jest.fn().mockResolvedValue({ ok: true }),
    getDistrictComparison: jest.fn().mockResolvedValue({ ok: true }),
    getAnalyticsBreakdown: jest.fn().mockResolvedValue({ ok: true }),
    getSystemHealthSummary: jest.fn().mockResolvedValue({ ok: true }),
    lookupUsersForAdmin: jest.fn().mockResolvedValue({ total: 1, items: [] }),
  };

  let controller: AgentController;

  beforeEach(() => {
    jest.clearAllMocks();
    controller = new AgentController(
      agentService as unknown as AgentService,
      resourcesService as unknown as AgentResourcesService,
      analyticsService as unknown as AgentAnalyticsService,
    );
  });

  it('enforces AgentReadGuard + RolesGuard at controller level and SUPER_ADMIN only on audit-summary', () => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, AgentController);
    expect(guards).toEqual([AgentReadGuard, RolesGuard]);

    const getAuditSummaryHandler = Object.getOwnPropertyDescriptor(
      AgentController.prototype,
      'getAuditSummary',
    )?.value as object;
    const auditRoles = Reflect.getMetadata(ROLES_KEY, getAuditSummaryHandler);
    expect(auditRoles).toEqual([Role.SUPER_ADMIN]);

    const findAllAppsHandler = Object.getOwnPropertyDescriptor(
      AgentController.prototype,
      'findAllApplications',
    )?.value as object;
    const appsRoles = Reflect.getMetadata(ROLES_KEY, findAllAppsHandler);
    expect(appsRoles).toBeUndefined();

    const healthHandler = Object.getOwnPropertyDescriptor(
      AgentController.prototype,
      'getSystemHealth',
    )?.value as object;
    expect(Reflect.getMetadata(ROLES_KEY, healthHandler)).toEqual([Role.SUPER_ADMIN]);

    const lookupUsersHandler = Object.getOwnPropertyDescriptor(
      AgentController.prototype,
      'lookupUsers',
    )?.value as object;
    expect(Reflect.getMetadata(ROLES_KEY, lookupUsersHandler)).toEqual([Role.SUPER_ADMIN]);
  });

  it('returns the v3 tools catalog and delegates all aggregated, analytics, and per-model read-only routes', async () => {
    const catalog = controller.getToolsCatalog();
    expect(catalog.version).toBe('3');
    expect(catalog.reference_types).toBe(AGENT_REFERENCE_TYPES);
    expect(catalog.tools).toBe(AGENT_TOOLS_CATALOG);

    const uuid = '550e8400-e29b-41d4-a716-446655440000';
    await controller.lookupReference('districts', { search: 'Qarshi' }, user);
    await controller.getOverview({}, user);
    await controller.getDailyBrief(user);
    await controller.getTopicBrief({ topic: 'APK', period: 'today' }, user);
    await controller.getDistrictBrief({ name: 'Qarshi' }, user);
    await controller.getSlaRisks(user);
    await controller.searchEntities({ q: '8600' }, user);
    await controller.getEntityByQuery({ q: '8600123456789012' }, user);
    await controller.getEntityById('card', uuid, { detail: 'full' }, user);
    expect(agentService.getEntityBriefById).toHaveBeenCalledWith('card', uuid, user, 'full');
    await controller.getApplicationBrief(uuid, user);
    await controller.getCriminalCasesSummary({ period: 'week' }, user);
    await controller.getAuditSummary();

    await controller.getFraudstersLeaderboard({ sort_by: 'risk' }, user);
    await controller.getFraudClusters({ min_size: 2 }, user);
    await controller.getHiddenLinks({ mode: 'cross_role_collisions' }, user);
    await controller.getAnomalies({ days: 14 }, user);
    await controller.getFinancialFlowCard('8600123456789012', user);
    await controller.getApplicationRelations(uuid, user);
    await controller.checkRadar({ card_number: '8600123456789012' }, user);
    await controller.getDistrictComparison({ period: 'month' }, user);
    await controller.getAnalyticsBreakdown({ kind: 'banks', period: 'month' }, user);
    await controller.getSystemHealth();
    await controller.lookupUsers({ search: 'Karimov', limit: 3 });
    expect(analyticsService.getFraudstersLeaderboard).toHaveBeenCalledTimes(1);
    expect(analyticsService.getAnalyticsBreakdown).toHaveBeenCalledWith(
      { kind: 'banks', period: 'month' },
      user,
    );
    expect(analyticsService.getSystemHealthSummary).toHaveBeenCalledTimes(1);
    expect(analyticsService.lookupUsersForAdmin).toHaveBeenCalledWith({
      search: 'Karimov',
      limit: 3,
    });
    expect(analyticsService.getFraudClusters).toHaveBeenCalledTimes(1);
    expect(analyticsService.getHiddenLinks).toHaveBeenCalledTimes(1);
    expect(analyticsService.getAnomalies).toHaveBeenCalledTimes(1);
    expect(analyticsService.getFinancialFlowCardBrief).toHaveBeenCalledWith(
      '8600123456789012',
      user,
    );
    expect(analyticsService.getApplicationRelationsBrief).toHaveBeenCalledWith(uuid, user);
    expect(analyticsService.getRadarBrief).toHaveBeenCalledTimes(1);
    expect(analyticsService.getDistrictComparison).toHaveBeenCalledWith('month', user, undefined);

    await controller.findAllApplications({ min_loss: 50_000_000 }, user);
    await controller.findOneApplication(uuid, user);
    await controller.findAllCitizens({ gender: 'male' }, user);
    await controller.findOneCitizen(uuid, user);
    await controller.findAllCards({ card_type: 'UZCARD' }, user);
    await controller.findOneCard(uuid, user);
    await controller.findAllTransfers({ min_amount: 5_000_000 }, user);
    await controller.findOneTransfer(uuid, user);
    await controller.findAllCriminalCases({ is_solved: false }, user);
    await controller.findOneCriminalCase(uuid, user);
    await controller.findAllDetectedCrimes({ search: 'KUSP' }, user);
    await controller.findOneDetectedCrime(uuid, user);
    await controller.findAllPhones({ operator: 'Beeline' }, user);
    await controller.findOnePhone(uuid, user);
    await controller.findAllIdentifiers({ type: 'telegram' }, user);
    await controller.findOneIdentifier(uuid, user);

    expect(agentService.getOverview).toHaveBeenCalledWith('month', user, undefined);
    expect(resourcesService.getDailyBrief).toHaveBeenCalledWith(user, null);
    expect(resourcesService.getTopicBrief).toHaveBeenCalledWith('APK', 'today', user, undefined);
    expect(agentService.searchEntities).toHaveBeenCalledWith('8600', 8, user);
    expect(agentService.getCriminalCasesSummary).toHaveBeenCalledWith('week', user, undefined);
    expect(resourcesService.lookupReference).toHaveBeenCalledWith(
      'districts',
      { search: 'Qarshi' },
      user,
    );
    expect(resourcesService.findAllApplications).toHaveBeenCalledTimes(1);
    expect(resourcesService.findOneApplication).toHaveBeenCalledWith(uuid, user);
    expect(resourcesService.findAllCitizens).toHaveBeenCalledTimes(1);
    expect(resourcesService.findOneCitizen).toHaveBeenCalledWith(uuid, user);
    expect(resourcesService.findAllCards).toHaveBeenCalledTimes(1);
    expect(resourcesService.findOneCard).toHaveBeenCalledWith(uuid, user);
    expect(resourcesService.findAllTransfers).toHaveBeenCalledTimes(1);
    expect(resourcesService.findOneTransfer).toHaveBeenCalledWith(uuid, user);
    expect(resourcesService.findAllCriminalCases).toHaveBeenCalledTimes(1);
    expect(resourcesService.findOneCriminalCase).toHaveBeenCalledWith(uuid, user);
    expect(resourcesService.findAllDetectedCrimes).toHaveBeenCalledTimes(1);
    expect(resourcesService.findOneDetectedCrime).toHaveBeenCalledWith(uuid, user);
    expect(resourcesService.findAllPhones).toHaveBeenCalledTimes(1);
    expect(resourcesService.findOnePhone).toHaveBeenCalledWith(uuid, user);
    expect(resourcesService.findAllIdentifiers).toHaveBeenCalledTimes(1);
    expect(resourcesService.findOneIdentifier).toHaveBeenCalledWith(uuid, user);
  });

  it('coerces and validates realistic multi-filter query strings across resource DTOs', async () => {
    const uuid = '550e8400-e29b-41d4-a716-446655440000';

    const validApps = plainToInstance(AgentApplicationsQueryDto, {
      district_id: uuid,
      crime_id: uuid,
      provider_id: uuid,
      min_loss: '50000000',
      max_loss: '100000000',
      sla_filter: 'overdue',
      has_criminal_case: 'true',
      unresolved_only: 'true',
      page: '2',
      limit: '20',
    });
    expect(await validate(validApps)).toHaveLength(0);
    expect(validApps.min_loss).toBe(50_000_000);
    expect(validApps.has_criminal_case).toBe(true);
    expect(validApps.unresolved_only).toBe(true);

    const validTransfers = plainToInstance(AgentTransfersQueryDto, {
      bank_id: uuid,
      min_amount: '5000000',
      max_amount: '30000000',
      destination_type: 'CRYPTO',
    });
    expect(await validate(validTransfers)).toHaveLength(0);

    const validCases = plainToInstance(AgentCriminalCasesQueryDto, {
      district_id: uuid,
      is_solved: 'false',
      linked_only: 'true',
      min_damage: '10000000',
    });
    expect(await validate(validCases)).toHaveLength(0);
    expect(validCases.is_solved).toBe(false);
    expect(validCases.linked_only).toBe(true);
  });

  it('rejects malformed UUIDs, out-of-range limits, negative amounts, and invalid SLA/year values', async () => {
    const badApps = plainToInstance(AgentApplicationsQueryDto, {
      district_id: 'not-a-uuid',
      min_loss: '-500',
      sla_filter: 'invalid_mode',
      limit: '500',
    });
    const appErrors = await validate(badApps);
    const badFields = appErrors.map((e) => e.property);
    expect(badFields).toEqual(
      expect.arrayContaining(['district_id', 'min_loss', 'sla_filter', 'limit']),
    );

    const badCitizen = plainToInstance(AgentCitizensQueryDto, {
      district_id: 'bad-id',
      birth_year_from: '1700',
      birth_year_to: '2500',
    });
    const citizenFields = (await validate(badCitizen)).map((e) => e.property);
    expect(citizenFields).toEqual(
      expect.arrayContaining(['district_id', 'birth_year_from', 'birth_year_to']),
    );

    const badBreakdown = plainToInstance(AgentBreakdownQueryDto, {
      kind: 'invalid_kind',
      limit: '100',
    });
    const breakdownFields = (await validate(badBreakdown)).map((e) => e.property);
    expect(breakdownFields).toEqual(expect.arrayContaining(['kind', 'limit']));
  });
});

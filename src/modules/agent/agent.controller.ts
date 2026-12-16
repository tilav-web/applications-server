import {
  Controller,
  Get,
  Headers,
  Optional,
  Param,
  ParseUUIDPipe,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/enums/role.enum';
import { AgentReadGuard } from '../../common/guards/agent-read.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { AgentService } from './agent.service';
import { AgentAnalyticsService } from './agent-analytics.service';
import { AgentFeedbackService } from './agent-feedback.service';
import type { AgentDateRangeInput } from './agent-period.util';
import { AgentResourcesService } from './agent-resources.service';
import { AGENT_REFERENCE_TYPES, AGENT_TOOLS_CATALOG } from './agent-tools.catalog';
import {
  AgentAnomaliesQueryDto,
  AgentBreakdownQueryDto,
  AgentClustersQueryDto,
  AgentEntityDetailQueryDto,
  AgentFraudstersQueryDto,
  AgentHiddenLinksQueryDto,
  AgentRadarQueryDto,
  AgentUserLookupQueryDto,
} from './dto/agent-analytics.dto';
import {
  AgentDistrictQueryDto,
  AgentEntityQueryDto,
  AgentOverviewQueryDto,
  AgentSearchQueryDto,
  AgentTopicBriefQueryDto,
} from './dto/agent-query.dto';
import {
  AgentApplicationsQueryDto,
  AgentCardsQueryDto,
  AgentCitizensQueryDto,
  AgentCriminalCasesQueryDto,
  AgentDetectedCrimesQueryDto,
  AgentIdentifiersQueryDto,
  AgentPhonesQueryDto,
  AgentReferenceLookupDto,
  AgentTransfersQueryDto,
} from './dto/agent-resources.dto';

function rangeInput(q: { date_from?: string; date_to?: string }): AgentDateRangeInput | undefined {
  return q.date_from || q.date_to ? { dateFrom: q.date_from, dateTo: q.date_to } : undefined;
}

/**
 * Dedicated Read-Only AI Agent API (`GET /agent/*`).
 * Protected by `AgentReadGuard` (accepts short-lived `scope: 'agent:read'` Bearer tokens
 * and browser cookie sessions for offline HUD fallback) + `RolesGuard` + `district-scope`.
 */
@Controller('agent')
@UseGuards(AgentReadGuard, RolesGuard)
@Throttle({ default: { limit: 90, ttl: 60000 } })
export class AgentController {
  constructor(
    private readonly agentService: AgentService,
    private readonly resourcesService: AgentResourcesService,
    private readonly analyticsService: AgentAnalyticsService,
    @Optional() private readonly feedbackService?: AgentFeedbackService,
  ) {}

  // ---------------------------------------------------------------------------
  // 1. Self-describing Tool Catalog, Knowledge Pack & Unified Reference Lookup
  // ---------------------------------------------------------------------------
  @Get('tools')
  getToolsCatalog() {
    return {
      version: '3',
      reference_types: AGENT_REFERENCE_TYPES,
      tools: AGENT_TOOLS_CATALOG,
    };
  }

  @Get('knowledge-pack')
  async getKnowledgePack(
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (!this.feedbackService) {
      return {
        version: 'kp-empty',
        sha256: '',
        generated_at: new Date().toISOString().slice(0, 16) + 'Z',
        prototypes_count: 0,
        kb_count: 0,
        prototypes: [],
        knowledge_base: [],
      };
    }
    const pack = await this.feedbackService.getKnowledgePack();
    const etag = `"${pack.version}"`;
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'private, max-age=300');
    if (ifNoneMatch && ifNoneMatch.trim() === etag) {
      res.status(304);
      return;
    }
    return pack;
  }

  @Get('references/:type')
  lookupReference(
    @Param('type') type: string,
    @Query() query: AgentReferenceLookupDto,
    @CurrentUser() user: JwtAccessPayload,
  ) {
    return this.resourcesService.lookupReference(type, query, user);
  }

  // ---------------------------------------------------------------------------
  // 2. Aggregated Analytical Briefs (fast 1-call HUD cards)
  // ---------------------------------------------------------------------------
  @Get('overview')
  getOverview(@Query() query: AgentOverviewQueryDto, @CurrentUser() user: JwtAccessPayload) {
    return this.agentService.getOverview(query.period ?? 'month', user, rangeInput(query));
  }

  @Get('daily-brief')
  async getDailyBrief(@CurrentUser() user: JwtAccessPayload) {
    const auditBrief =
      user.role === Role.SUPER_ADMIN
        ? await this.agentService.getAuditSummary().catch(() => null)
        : null;
    return this.resourcesService.getDailyBrief(user, auditBrief);
  }

  @Get('topic-brief')
  getTopicBrief(@Query() query: AgentTopicBriefQueryDto, @CurrentUser() user: JwtAccessPayload) {
    return this.resourcesService.getTopicBrief(
      query.topic,
      query.period ?? 'all',
      user,
      rangeInput(query),
    );
  }

  @Get('district')
  getDistrictBrief(@Query() query: AgentDistrictQueryDto, @CurrentUser() user: JwtAccessPayload) {
    return this.agentService.getDistrictBrief(query.district_id, query.name, user);
  }

  @Get('sla-risks')
  getSlaRisks(@CurrentUser() user: JwtAccessPayload) {
    return this.agentService.getSlaRisks(user);
  }

  @Get('search')
  searchEntities(@Query() query: AgentSearchQueryDto, @CurrentUser() user: JwtAccessPayload) {
    return this.agentService.searchEntities(query.q, query.limit ?? 8, user);
  }

  @Get('instant-lookup')
  instantLookup(@Query() query: AgentEntityQueryDto, @CurrentUser() user: JwtAccessPayload) {
    return this.agentService.instantLookup(query.q, user);
  }

  @Get('entity')
  getEntityByQuery(@Query() query: AgentEntityQueryDto, @CurrentUser() user: JwtAccessPayload) {
    return this.agentService.getEntityBriefByQuery(query.q, user);
  }

  @Get('entity/:type/:id')
  getEntityById(
    @Param('type') type: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: AgentEntityDetailQueryDto,
    @CurrentUser() user: JwtAccessPayload,
  ) {
    return this.agentService.getEntityBriefById(type, id, user, query.detail ?? 'brief');
  }

  // ---------------------------------------------------------------------------
  // 2.1. Deep Investigative Analytics (Fraudsters, Clusters, Hidden Links, Anomalies)
  // ---------------------------------------------------------------------------
  @Get('analytics/fraudsters')
  getFraudstersLeaderboard(
    @Query() query: AgentFraudstersQueryDto,
    @CurrentUser() user: JwtAccessPayload,
  ) {
    return this.analyticsService.getFraudstersLeaderboard(query, user);
  }

  @Get('analytics/clusters')
  getFraudClusters(@Query() query: AgentClustersQueryDto, @CurrentUser() user: JwtAccessPayload) {
    return this.analyticsService.getFraudClusters(query, user);
  }

  @Get('analytics/hidden-links')
  getHiddenLinks(@Query() query: AgentHiddenLinksQueryDto, @CurrentUser() user: JwtAccessPayload) {
    return this.analyticsService.getHiddenLinks(query, user);
  }

  @Get('analytics/anomalies')
  getAnomalies(@Query() query: AgentAnomaliesQueryDto, @CurrentUser() user: JwtAccessPayload) {
    return this.analyticsService.getAnomalies(query, user);
  }

  @Get('financial-flow/card/:cardNumber')
  getFinancialFlowCard(
    @Param('cardNumber') cardNumber: string,
    @CurrentUser() user: JwtAccessPayload,
  ) {
    return this.analyticsService.getFinancialFlowCardBrief(cardNumber, user);
  }

  @Get('intelligence/radar')
  checkRadar(@Query() query: AgentRadarQueryDto, @CurrentUser() user: JwtAccessPayload) {
    return this.analyticsService.getRadarBrief(query, user);
  }

  @Get('reports/district-comparison')
  getDistrictComparison(
    @Query() query: AgentOverviewQueryDto,
    @CurrentUser() user: JwtAccessPayload,
  ) {
    return this.analyticsService.getDistrictComparison(
      query.period ?? 'month',
      user,
      rangeInput(query),
    );
  }

  @Get('analytics/breakdowns')
  getAnalyticsBreakdown(
    @Query() query: AgentBreakdownQueryDto,
    @CurrentUser() user: JwtAccessPayload,
  ) {
    return this.analyticsService.getAnalyticsBreakdown(query, user);
  }

  @Get('system-health')
  @Roles(Role.SUPER_ADMIN)
  getSystemHealth() {
    return this.analyticsService.getSystemHealthSummary();
  }

  @Get('users/lookup')
  @Roles(Role.SUPER_ADMIN)
  lookupUsers(@Query() query: AgentUserLookupQueryDto) {
    return this.analyticsService.lookupUsersForAdmin(query);
  }

  @Get('application/:id')
  getApplicationBrief(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtAccessPayload,
  ) {
    return this.agentService.getApplicationBrief(id, user);
  }

  @Get('criminal-cases/summary')
  getCriminalCasesSummary(
    @Query() query: AgentOverviewQueryDto,
    @CurrentUser() user: JwtAccessPayload,
  ) {
    return this.agentService.getCriminalCasesSummary(
      query.period ?? 'month',
      user,
      rangeInput(query),
    );
  }

  @Get('audit-summary')
  @Roles(Role.SUPER_ADMIN)
  getAuditSummary() {
    return this.agentService.getAuditSummary();
  }

  // ---------------------------------------------------------------------------
  // 3. Per-Model Rich Read-Only Queries (`findAll` + `findOne /:id`) for Tool Chaining
  // ---------------------------------------------------------------------------
  @Get('applications')
  findAllApplications(
    @Query() query: AgentApplicationsQueryDto,
    @CurrentUser() user: JwtAccessPayload,
  ) {
    return this.resourcesService.findAllApplications(query, user);
  }

  @Get('applications/:id')
  findOneApplication(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtAccessPayload,
  ) {
    return this.resourcesService.findOneApplication(id, user);
  }

  @Get('applications/:id/relations')
  getApplicationRelations(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtAccessPayload,
  ) {
    return this.analyticsService.getApplicationRelationsBrief(id, user);
  }

  @Get('citizens')
  findAllCitizens(@Query() query: AgentCitizensQueryDto, @CurrentUser() user: JwtAccessPayload) {
    return this.resourcesService.findAllCitizens(query, user);
  }

  @Get('citizens/:id')
  findOneCitizen(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: JwtAccessPayload) {
    return this.resourcesService.findOneCitizen(id, user);
  }

  @Get('cards')
  findAllCards(@Query() query: AgentCardsQueryDto, @CurrentUser() user: JwtAccessPayload) {
    return this.resourcesService.findAllCards(query, user);
  }

  @Get('cards/:id')
  findOneCard(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: JwtAccessPayload) {
    return this.resourcesService.findOneCard(id, user);
  }

  @Get('transfers')
  findAllTransfers(@Query() query: AgentTransfersQueryDto, @CurrentUser() user: JwtAccessPayload) {
    return this.resourcesService.findAllTransfers(query, user);
  }

  @Get('transfers/:id')
  findOneTransfer(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: JwtAccessPayload) {
    return this.resourcesService.findOneTransfer(id, user);
  }

  @Get('criminal-cases')
  findAllCriminalCases(
    @Query() query: AgentCriminalCasesQueryDto,
    @CurrentUser() user: JwtAccessPayload,
  ) {
    return this.resourcesService.findAllCriminalCases(query, user);
  }

  @Get('criminal-cases/:id')
  findOneCriminalCase(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtAccessPayload,
  ) {
    return this.resourcesService.findOneCriminalCase(id, user);
  }

  @Get('detected-crimes')
  findAllDetectedCrimes(
    @Query() query: AgentDetectedCrimesQueryDto,
    @CurrentUser() user: JwtAccessPayload,
  ) {
    return this.resourcesService.findAllDetectedCrimes(query, user);
  }

  @Get('detected-crimes/:id')
  findOneDetectedCrime(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtAccessPayload,
  ) {
    return this.resourcesService.findOneDetectedCrime(id, user);
  }

  @Get('phones')
  findAllPhones(@Query() query: AgentPhonesQueryDto, @CurrentUser() user: JwtAccessPayload) {
    return this.resourcesService.findAllPhones(query, user);
  }

  @Get('phones/:id')
  findOnePhone(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: JwtAccessPayload) {
    return this.resourcesService.findOnePhone(id, user);
  }

  @Get('identifiers')
  findAllIdentifiers(
    @Query() query: AgentIdentifiersQueryDto,
    @CurrentUser() user: JwtAccessPayload,
  ) {
    return this.resourcesService.findAllIdentifiers(query, user);
  }

  @Get('identifiers/:id')
  findOneIdentifier(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: JwtAccessPayload) {
    return this.resourcesService.findOneIdentifier(id, user);
  }
}

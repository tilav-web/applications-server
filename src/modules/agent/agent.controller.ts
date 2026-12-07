import { Controller, Get, Param, ParseUUIDPipe, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/enums/role.enum';
import { AgentReadGuard } from '../../common/guards/agent-read.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { AgentService } from './agent.service';
import { AgentResourcesService } from './agent-resources.service';
import { AGENT_REFERENCE_TYPES, AGENT_TOOLS_CATALOG } from './agent-tools.catalog';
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
  ) {}

  // ---------------------------------------------------------------------------
  // 1. Self-describing Tool Catalog & Unified Reference Lookup (ID resolution)
  // ---------------------------------------------------------------------------
  @Get('tools')
  getToolsCatalog() {
    return {
      version: '2',
      reference_types: AGENT_REFERENCE_TYPES,
      tools: AGENT_TOOLS_CATALOG,
    };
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
    return this.agentService.getOverview(query.period ?? 'month', user);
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
    return this.resourcesService.getTopicBrief(query.topic, query.period ?? 'all', user);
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

  @Get('entity')
  getEntityByQuery(@Query() query: AgentEntityQueryDto, @CurrentUser() user: JwtAccessPayload) {
    return this.agentService.getEntityBriefByQuery(query.q, user);
  }

  @Get('entity/:type/:id')
  getEntityById(
    @Param('type') type: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtAccessPayload,
  ) {
    return this.agentService.getEntityBriefById(type, id, user);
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
    return this.agentService.getCriminalCasesSummary(query.period ?? 'month', user);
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
  findOneIdentifier(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtAccessPayload,
  ) {
    return this.resourcesService.findOneIdentifier(id, user);
  }
}

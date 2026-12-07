import { Controller, Get, Param, ParseUUIDPipe, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/enums/role.enum';
import { AgentReadGuard } from '../../common/guards/agent-read.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { AgentService } from './agent.service';
import {
  AgentDistrictQueryDto,
  AgentEntityQueryDto,
  AgentOverviewQueryDto,
  AgentSearchQueryDto,
} from './dto/agent-query.dto';

/**
 * Dedicated Read-Only AI Agent API (`GET /agent/*`).
 * Protected by `AgentReadGuard` (accepts short-lived `scope: 'agent:read'` Bearer tokens
 * and browser cookie sessions for offline HUD fallback) + `RolesGuard` + `district-scope`.
 */
@Controller('agent')
@UseGuards(AgentReadGuard, RolesGuard)
@Throttle({ default: { limit: 60, ttl: 60000 } })
export class AgentController {
  constructor(private readonly agentService: AgentService) {}

  @Get('overview')
  getOverview(@Query() query: AgentOverviewQueryDto, @CurrentUser() user: JwtAccessPayload) {
    return this.agentService.getOverview(query.period ?? 'month', user);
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
}

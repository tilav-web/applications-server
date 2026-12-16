import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/enums/role.enum';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { AgentTurnLogService } from './agent-turn-log.service';
import { AgentTurnLogsQueryDto, CreateAgentTurnLogDto } from './dto/agent-turn-log.dto';

/**
 * Audit log of AI agent tasks/answers (`/agent/turn-logs`).
 * POST: any authenticated user (identity from JWT only). GET: SUPER_ADMIN only.
 * Uses `JwtAuthGuard` (not `agent:read` tokens) like `AgentFeedbackController`.
 */
@Controller('agent/turn-logs')
@UseGuards(JwtAuthGuard, RolesGuard)
@Throttle({ default: { limit: 120, ttl: 60000 } })
export class AgentTurnLogController {
  constructor(private readonly turnLogService: AgentTurnLogService) {}

  @Post()
  @UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }))
  record(@Body() dto: CreateAgentTurnLogDto, @CurrentUser() user: JwtAccessPayload) {
    return this.turnLogService.record(dto, user);
  }

  @Get()
  @Roles(Role.SUPER_ADMIN)
  list(@Query() query: AgentTurnLogsQueryDto) {
    return this.turnLogService.list(query);
  }

  @Get(':id')
  @Roles(Role.SUPER_ADMIN)
  getOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.turnLogService.getOne(id);
  }
}

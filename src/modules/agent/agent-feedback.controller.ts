import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/enums/role.enum';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { AgentFeedbackService } from './agent-feedback.service';
import {
  AgentFeedbackQueueQueryDto,
  CreateAgentFeedbackDto,
  ExportAgentFeedbackQueryDto,
  ReviewAgentFeedbackDto,
} from './dto/agent-feedback.dto';

/**
 * Dedicated authenticated browser controller for AI Agent human-in-the-loop feedback
 * and Super Admin training queue management (`/agent/feedback/*`).
 * Uses `JwtAuthGuard` (never `agent:read` tokens) so `AgentReadGuard` stays strictly GET-only.
 */
@Controller('agent/feedback')
@UseGuards(JwtAuthGuard, RolesGuard)
@Throttle({ default: { limit: 60, ttl: 60000 } })
export class AgentFeedbackController {
  constructor(private readonly feedbackService: AgentFeedbackService) {}

  @Post()
  recordFeedback(@Body() dto: CreateAgentFeedbackDto, @CurrentUser() user: JwtAccessPayload) {
    return this.feedbackService.recordFeedback(dto, user);
  }

  @Get('queue')
  @Roles(Role.SUPER_ADMIN)
  getQueue(@Query() query: AgentFeedbackQueueQueryDto) {
    return this.feedbackService.getFeedbackQueue(query);
  }

  @Get('stats')
  @Roles(Role.SUPER_ADMIN)
  getStats() {
    return this.feedbackService.getFeedbackStats();
  }

  @Get('tools')
  @Roles(Role.SUPER_ADMIN)
  getHumanToolLabels() {
    return this.feedbackService.getHumanToolLabels();
  }

  @Patch(':id/review')
  @Roles(Role.SUPER_ADMIN)
  reviewFeedback(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReviewAgentFeedbackDto,
    @CurrentUser() admin: JwtAccessPayload,
  ) {
    return this.feedbackService.reviewFeedback(id, dto, admin);
  }

  @Get('export')
  @Roles(Role.SUPER_ADMIN)
  @Header('Content-Type', 'application/x-ndjson; charset=utf-8')
  async exportTrainingJsonl(@Query() query: ExportAgentFeedbackQueryDto, @Res() res: Response) {
    const exported = await this.feedbackService.exportTrainingJsonl(query.split ?? 'train');
    res.setHeader('Content-Disposition', `attachment; filename="${exported.filename}"`);
    res.setHeader('X-Training-Row-Count', String(exported.count));
    res.setHeader('X-Training-Skipped-Count', String(exported.skipped));
    res.setHeader('X-Training-Split', exported.split);
    res.send(exported.content);
  }
}

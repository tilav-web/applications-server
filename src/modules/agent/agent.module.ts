import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AgentReadGuard } from '../../common/guards/agent-read.guard';
import { ApplicationsModule } from '../applications/applications.module';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { CriminalCasesModule } from '../criminal-cases/criminal-cases.module';
import { FinancialFlowModule } from '../financial-flow/financial-flow.module';
import { User } from '../users/user.entity';
import { AgentController } from './agent.controller';
import { AgentService } from './agent.service';
import { AgentAnalyticsService } from './agent-analytics.service';
import { AgentFeedbackController } from './agent-feedback.controller';
import { AgentFeedbackService } from './agent-feedback.service';
import { AgentResourcesService } from './agent-resources.service';
import { AgentTurnLogController } from './agent-turn-log.controller';
import { AgentTurnLogService } from './agent-turn-log.service';
import { AgentFeedbackLog } from './entities/agent-feedback-log.entity';
import { AgentTurnLog } from './entities/agent-turn-log.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([User, AgentFeedbackLog, AgentTurnLog]),
    AuthModule,
    ApplicationsModule,
    CriminalCasesModule,
    FinancialFlowModule,
    AuditModule,
  ],
  controllers: [AgentController, AgentFeedbackController, AgentTurnLogController],
  providers: [
    AgentService,
    AgentResourcesService,
    AgentAnalyticsService,
    AgentFeedbackService,
    AgentTurnLogService,
    AgentReadGuard,
  ],
  exports: [AgentService, AgentResourcesService, AgentAnalyticsService, AgentFeedbackService],
})
export class AgentModule {}

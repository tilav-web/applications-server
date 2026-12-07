import { Module } from '@nestjs/common';

import { AgentReadGuard } from '../../common/guards/agent-read.guard';
import { ApplicationsModule } from '../applications/applications.module';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { CriminalCasesModule } from '../criminal-cases/criminal-cases.module';
import { AgentController } from './agent.controller';
import { AgentService } from './agent.service';

@Module({
  imports: [AuthModule, ApplicationsModule, CriminalCasesModule, AuditModule],
  controllers: [AgentController],
  providers: [AgentService, AgentReadGuard],
  exports: [AgentService],
})
export class AgentModule {}

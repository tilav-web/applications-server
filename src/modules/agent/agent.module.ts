import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AgentReadGuard } from '../../common/guards/agent-read.guard';
import { ApplicationsModule } from '../applications/applications.module';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { CriminalCasesModule } from '../criminal-cases/criminal-cases.module';
import { User } from '../users/user.entity';
import { AgentController } from './agent.controller';
import { AgentService } from './agent.service';
import { AgentResourcesService } from './agent-resources.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([User]),
    AuthModule,
    ApplicationsModule,
    CriminalCasesModule,
    AuditModule,
  ],
  controllers: [AgentController],
  providers: [AgentService, AgentResourcesService, AgentReadGuard],
  exports: [AgentService, AgentResourcesService],
})
export class AgentModule {}

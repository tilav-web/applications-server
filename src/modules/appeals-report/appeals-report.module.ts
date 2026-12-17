import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { Application } from '../applications/application.entity';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { User } from '../users/user.entity';
import { AppealsReportController } from './appeals-report.controller';
import { AppealsReportService } from './appeals-report.service';

@Module({
  imports: [TypeOrmModule.forFeature([Application, User]), AuthModule, AuditModule],
  controllers: [AppealsReportController],
  providers: [AppealsReportService],
})
export class AppealsReportModule {}

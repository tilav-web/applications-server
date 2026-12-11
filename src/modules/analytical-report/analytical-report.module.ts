import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { Application } from '../applications/application.entity';
import { ApplicationsModule } from '../applications/applications.module';
import { AuthModule } from '../auth/auth.module';
import { CriminalCase } from '../criminal-cases/entities/criminal-case.entity';
import { User } from '../users/user.entity';
import { AnalyticalReportController } from './analytical-report.controller';
import { AnalyticalReportService } from './analytical-report.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Application, CriminalCase, User]),
    ApplicationsModule,
    AuthModule,
  ],
  controllers: [AnalyticalReportController],
  providers: [AnalyticalReportService],
})
export class AnalyticalReportModule {}

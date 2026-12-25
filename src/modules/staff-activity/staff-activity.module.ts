import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { ResponsibilitiesModule } from '../responsibilities/responsibilities.module';
import { RecordViewsService } from './record-views.service';
import { StaffActivityController } from './staff-activity.controller';
import { StaffActivityService } from './staff-activity.service';
import { StaffExportService } from './staff-export.service';
import { StaffOverviewService } from './staff-overview.service';
import { StaffResponsibilityService } from './staff-responsibility.service';
import { StaffTimelineService } from './staff-timeline.service';
import { UserActivityDay } from './user-activity-day.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([UserActivityDay]),
    AuthModule,
    AuditModule,
    ResponsibilitiesModule,
  ],
  controllers: [StaffActivityController],
  providers: [
    StaffActivityService,
    RecordViewsService,
    StaffOverviewService,
    StaffTimelineService,
    StaffResponsibilityService,
    StaffExportService,
  ],
})
export class StaffActivityModule {}

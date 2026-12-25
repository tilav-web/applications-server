import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AuthModule } from '../auth/auth.module';
import { RecordViewsService } from './record-views.service';
import { StaffActivityController } from './staff-activity.controller';
import { StaffActivityService } from './staff-activity.service';
import { UserActivityDay } from './user-activity-day.entity';

@Module({
  imports: [TypeOrmModule.forFeature([UserActivityDay]), AuthModule],
  controllers: [StaffActivityController],
  providers: [StaffActivityService, RecordViewsService],
})
export class StaffActivityModule {}

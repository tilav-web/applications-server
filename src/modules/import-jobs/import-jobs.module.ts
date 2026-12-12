import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { ApplicationsModule } from '../applications/applications.module';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { CriminalCasesModule } from '../criminal-cases/criminal-cases.module';
import { DetectedCrimesModule } from '../detected-crimes/detected-crimes.module';
import { MinioModule } from '../minio/minio.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { RedisModule } from '../redis/redis.module';
import { User } from '../users/user.entity';
import { ImportJobsController } from './import-jobs.controller';
import { ImportJobsService } from './import-jobs.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([User]),
    AuthModule,
    AuditModule,
    MinioModule,
    RedisModule,
    NotificationsModule,
    ApplicationsModule,
    CriminalCasesModule,
    DetectedCrimesModule,
  ],
  controllers: [ImportJobsController],
  providers: [ImportJobsService],
  exports: [ImportJobsService],
})
export class ImportJobsModule {}

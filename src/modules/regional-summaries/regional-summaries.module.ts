import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { MinioModule } from '../minio/minio.module';
import { User } from '../users/user.entity';
import { RegionalSummariesController } from './regional-summaries.controller';
import { RegionalSummariesService } from './regional-summaries.service';
import { RegionalSummary } from './regional-summary.entity';
import { RegionalSummaryVersion } from './regional-summary-version.entity';
import { SvodkaEnrichService } from './svodka-enrich.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([RegionalSummary, RegionalSummaryVersion, User]),
    MinioModule,
    ConfigModule,
    AuthModule,
    AuditModule,
  ],
  controllers: [RegionalSummariesController],
  providers: [RegionalSummariesService, SvodkaEnrichService],
})
export class RegionalSummariesModule {}

import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AuthModule } from '../../auth/auth.module';
import { IntelligenceModule } from '../../intelligence/intelligence.module';
import { MinioModule } from '../../minio/minio.module';
import { User } from '../../users/user.entity';
import { FlowImportBatch } from './entities/flow-import-batch.entity';
import { FlowImportController } from './flow-import.controller';
import { FlowImportService } from './flow-import.service';
import { FlowImportMatcherService } from './flow-import-matcher.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([FlowImportBatch, User]),
    AuthModule,
    IntelligenceModule,
    MinioModule,
  ],
  controllers: [FlowImportController],
  providers: [FlowImportService, FlowImportMatcherService],
})
export class FlowImportModule {}

import { forwardRef, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AuthModule } from '../auth/auth.module';
import { MinioModule } from '../minio/minio.module';
import { RedisModule } from '../redis/redis.module';
import { User } from '../users/user.entity';
import { AuditController } from './audit.controller';
import { AuditInterceptor } from './audit.interceptor';
import { AuditService } from './audit.service';
import { AuditChangeService } from './audit-change.service';
import { AuditChangeSubscriber } from './audit-change.subscriber';
import { AuditDisplayService } from './audit-display.service';
import { AuditLog } from './audit-log.entity';
import { EntityChangeLog } from './entity-change-log.entity';
import { IpBlockMiddleware } from './ip-block.middleware';
import { RecordHistoryService } from './record-history.service';
import { RequestContextMiddleware } from './request-context.middleware';
import { SecurityExceptionFilter } from './security-exception.filter';
import { SystemSetting } from './system-setting.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([AuditLog, SystemSetting, EntityChangeLog, User]),
    ConfigModule,
    RedisModule,
    MinioModule,
    forwardRef(() => AuthModule),
  ],
  controllers: [AuditController],
  providers: [
    AuditService,
    AuditChangeService,
    AuditDisplayService,
    RecordHistoryService,
    AuditChangeSubscriber,
    AuditInterceptor,
    IpBlockMiddleware,
    RequestContextMiddleware,
    SecurityExceptionFilter,
  ],
  exports: [
    AuditService,
    AuditChangeService,
    AuditDisplayService,
    RecordHistoryService,
    AuditInterceptor,
    IpBlockMiddleware,
    RequestContextMiddleware,
    SecurityExceptionFilter,
  ],
})
export class AuditModule {}

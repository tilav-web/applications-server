import { forwardRef, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AuthModule } from '../auth/auth.module';
import { User } from '../users/user.entity';
import { MinioModule } from '../minio/minio.module';
import { RedisModule } from '../redis/redis.module';
import { AuditChangeService } from './audit-change.service';
import { AuditChangeSubscriber } from './audit-change.subscriber';
import { AuditController } from './audit.controller';
import { AuditInterceptor } from './audit.interceptor';
import { AuditService } from './audit.service';
import { AuditLog } from './audit-log.entity';
import { EntityChangeLog } from './entity-change-log.entity';
import { RequestContextMiddleware } from './request-context.middleware';
import { IpBlockMiddleware } from './ip-block.middleware';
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
    AuditChangeSubscriber,
    AuditInterceptor,
    IpBlockMiddleware,
    RequestContextMiddleware,
    SecurityExceptionFilter,
  ],
  exports: [
    AuditService,
    AuditChangeService,
    AuditInterceptor,
    IpBlockMiddleware,
    RequestContextMiddleware,
    SecurityExceptionFilter,
  ],
})
export class AuditModule {}

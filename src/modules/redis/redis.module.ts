import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { RedisService } from './redis.service';
import { StatisticsCacheService } from './statistics-cache.service';

@Global()
@Module({
  imports: [ConfigModule],
  providers: [RedisService, StatisticsCacheService],
  exports: [RedisService, StatisticsCacheService],
})
export class RedisModule {}

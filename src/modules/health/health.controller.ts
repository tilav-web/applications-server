import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { DataSource } from 'typeorm';

import { RedisService } from '../redis/redis.service';

export interface HealthCheckResponse {
  status: 'ok' | 'degraded';
  checks: {
    postgres: 'up' | 'down';
    redis: 'up' | 'down';
  };
  uptimeSeconds: number;
  timestamp: string;
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('health check timeout')), ms);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

@SkipThrottle()
@Controller('health')
export class HealthController {
  constructor(
    private readonly dataSource: DataSource,
    private readonly redisService: RedisService,
  ) {}

  @Get()
  async check(): Promise<HealthCheckResponse> {
    const [postgresUp, redisUp] = await Promise.all([this.checkPostgres(), this.checkRedis()]);

    const payload: HealthCheckResponse = {
      status: postgresUp && redisUp ? 'ok' : 'degraded',
      checks: {
        postgres: postgresUp ? 'up' : 'down',
        redis: redisUp ? 'up' : 'down',
      },
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    };

    if (!postgresUp || !redisUp) {
      throw new ServiceUnavailableException(payload);
    }

    return payload;
  }

  private async checkPostgres(): Promise<boolean> {
    try {
      await withTimeout(this.dataSource.query('SELECT 1'), 3_000);
      return true;
    } catch {
      return false;
    }
  }

  private async checkRedis(): Promise<boolean> {
    const client = this.redisService.getClient();
    if (!client) {
      return false;
    }
    try {
      const pong = await withTimeout(client.ping(), 2_000);
      return pong === 'PONG';
    } catch {
      return false;
    }
  }
}

import { ServiceUnavailableException } from '@nestjs/common';
import type { DataSource } from 'typeorm';

import type { RedisService } from '../redis/redis.service';
import { HealthController } from './health.controller';

describe('HealthController (GET /health)', () => {
  const createController = (
    queryImpl: () => Promise<unknown>,
    redisClient: { ping: () => Promise<string> } | null,
  ) => {
    const dataSource = {
      query: jest.fn(queryImpl),
    } as unknown as DataSource;

    const redisService = {
      getClient: jest.fn(() => redisClient),
    } as unknown as RedisService;

    return {
      controller: new HealthController(dataSource, redisService),
      dataSource,
      redisService,
    };
  };

  it('returns status ok when both PostgreSQL and Redis are healthy', async () => {
    const { controller } = createController(() => Promise.resolve([{ '?column?': 1 }]), {
      ping: jest.fn().mockResolvedValue('PONG'),
    });

    const res = await controller.check();
    expect(res.status).toBe('ok');
    expect(res.checks).toEqual({ postgres: 'up', redis: 'up' });
    expect(typeof res.uptimeSeconds).toBe('number');
  });

  it('throws 503 ServiceUnavailableException when PostgreSQL fails', async () => {
    const { controller } = createController(() => Promise.reject(new Error('connection refused')), {
      ping: jest.fn().mockResolvedValue('PONG'),
    });

    await expect(controller.check()).rejects.toThrow(ServiceUnavailableException);
    try {
      await controller.check();
    } catch (err) {
      const response = (err as ServiceUnavailableException).getResponse() as {
        status: string;
        checks: { postgres: string; redis: string };
      };
      expect(response.status).toBe('degraded');
      expect(response.checks).toEqual({ postgres: 'down', redis: 'up' });
    }
  });

  it('throws 503 ServiceUnavailableException when Redis client is disconnected', async () => {
    const { controller } = createController(() => Promise.resolve([{ '?column?': 1 }]), null);

    await expect(controller.check()).rejects.toThrow(ServiceUnavailableException);
    try {
      await controller.check();
    } catch (err) {
      const response = (err as ServiceUnavailableException).getResponse() as {
        status: string;
        checks: { postgres: string; redis: string };
      };
      expect(response.status).toBe('degraded');
      expect(response.checks).toEqual({ postgres: 'up', redis: 'down' });
    }
  });

  it('throws 503 ServiceUnavailableException when Redis PING throws', async () => {
    const { controller } = createController(() => Promise.resolve([{ '?column?': 1 }]), {
      ping: jest.fn().mockRejectedValue(new Error('ETIMEDOUT')),
    });

    await expect(controller.check()).rejects.toThrow(ServiceUnavailableException);
  });
});

import type { ConfigService } from '@nestjs/config';
import type { JwtService } from '@nestjs/jwt';
import type { Response } from 'express';
import type { Repository } from 'typeorm';

import type { Auth } from '../../auth/auth.entity';
import { AuthService } from '../../auth/auth.service';
import type { RedisService } from '../../redis/redis.service';
import type { User } from '../../users/user.entity';
import { ApplicationsRealtimeService } from '../applications-realtime.service';
import type { Citizen } from './citizen.entity';
import { CitizensService } from './citizens.service';
import type { CitizensExcelService } from './export/citizens-excel.service';

describe('Bo‘lim 3 — Citizens list payload, SSE per-user cap & Redis-offline token revocation', () => {
  it('CitizensService.findAll omits nested cards[]/applications[] arrays and attaches batched counts', async () => {
    const qb = {
      leftJoin: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      getManyAndCount: jest.fn().mockResolvedValue([[{ id: 'cit-1' }], 1]),
    };

    const managerQuery = jest
      .fn()
      .mockResolvedValueOnce([{ citizen_id: 'cit-1', cnt: '3' }]) // cards
      .mockResolvedValueOnce([{ citizen_id: 'cit-1', cnt: '2' }]) // phones
      .mockResolvedValueOnce([{ citizen_id: 'cit-1', cnt: '4' }]); // applications

    const citizenRepo = {
      createQueryBuilder: jest.fn().mockReturnValue(qb),
      find: jest.fn().mockResolvedValue([{ id: 'cit-1', full_name: 'Aliyev Vali' }]),
      manager: { query: managerQuery },
    };

    const service = new CitizensService(
      citizenRepo as unknown as Repository<Citizen>,
      { findOne: jest.fn() } as unknown as Repository<User>,
      {} as unknown as CitizensExcelService,
      {} as never,
    );

    const res = await service.findAll(1, 10);
    const findArgs = (
      citizenRepo.find.mock.calls[0] as [{ relations: Record<string, unknown> }]
    )[0];
    expect(findArgs.relations.cards).toBeUndefined();
    expect(findArgs.relations.applications).toBeUndefined();
    expect(findArgs.relations.phones).toBeUndefined();
    expect(findArgs.relations.digital_identifiers).toBeUndefined();

    const item = res.items[0] as Citizen & {
      cards_count?: number;
      phones_count?: number;
      applications_count?: number;
    };
    expect(item.cards_count).toBe(3);
    expect(item.phones_count).toBe(2);
    expect(item.applications_count).toBe(4);
  });

  it('ApplicationsRealtimeService caps SSE connections to 5 per user by evicting the oldest socket', () => {
    const service = new ApplicationsRealtimeService();
    const responses: Array<{ end: jest.Mock; write: jest.Mock }> = [];

    const makeRes = () => {
      const r = {
        status: jest.fn().mockReturnThis(),
        setHeader: jest.fn(),
        flushHeaders: jest.fn(),
        write: jest.fn(),
        end: jest.fn(),
        writableEnded: false,
      };
      responses.push(r);
      return r as unknown as Response;
    };

    for (let i = 0; i < 6; i += 1) {
      service.registerClient(makeRes(), 'auth-user-1', null);
    }

    // 1st connection must have been evicted when the 6th registered
    expect(responses[0].end).toHaveBeenCalledTimes(1);
    expect(responses[5].end).not.toHaveBeenCalled();
    expect(service.getOnlineUserCount()).toBe(1);

    service.onModuleDestroy();
  });

  it('AuthService.isTokenRevoked stays fail-closed via localRevokedBefore even when Redis returns null', async () => {
    const redisService = {
      get: jest.fn().mockResolvedValue(null), // simulates Redis outage
      set: jest.fn().mockResolvedValue(null),
      del: jest.fn().mockResolvedValue(0),
    } as unknown as RedisService;

    const configService = {
      get: jest.fn((key: string, def?: unknown) => {
        if (key === 'JWT_ACCESS_SECRET') return 'test-access-secret-1234567890';
        if (key === 'JWT_REFRESH_SECRET') return 'test-refresh-secret-1234567890';
        return def;
      }),
    } as unknown as ConfigService;

    const authService = new AuthService(
      {} as unknown as Repository<Auth>,
      {} as unknown as Repository<User>,
      {} as unknown as JwtService,
      configService,
      redisService,
    );

    const issuedBefore = Date.now() - 5000;
    await authService.revokeUserTokens('auth-1');

    const revoked = await authService.isTokenRevoked('auth-1', issuedBefore);
    expect(revoked).toBe(true);

    const issuedAfter = Date.now() + 5000;
    const stillValid = await authService.isTokenRevoked('auth-1', issuedAfter);
    expect(stillValid).toBe(false);
  });
});

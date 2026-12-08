import type { ConfigService } from '@nestjs/config';
import type { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import type { Repository } from 'typeorm';

import { Role } from '../../common/enums/role.enum';
import type { RedisService } from '../redis/redis.service';
import type { User } from '../users/user.entity';
import type { Auth } from './auth.entity';
import { AuthService } from './auth.service';

describe('AuthService — agent:read scope isolation', () => {
  const createService = (verifyImpl: jest.Mock) => {
    const authRepo = { findOne: jest.fn() } as unknown as Repository<Auth>;
    const userRepo = { findOne: jest.fn() } as unknown as Repository<User>;
    const jwtService = { verifyAsync: verifyImpl } as unknown as JwtService;
    const configService = {
      get: jest.fn((key: string, def?: unknown) => {
        if (key === 'JWT_ACCESS_SECRET') return 'test-access-secret-1234567890';
        if (key === 'JWT_REFRESH_SECRET') return 'test-refresh-secret-1234567890';
        return def;
      }),
    } as unknown as ConfigService;
    const redisService = {
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue(undefined),
    } as unknown as RedisService;

    return new AuthService(authRepo, userRepo, jwtService, configService, redisService);
  };

  it('rejects agent:read scoped tokens in verifyActiveAccessRequest (req.user and Bearer header)', async () => {
    const verifyAsync = jest.fn().mockResolvedValue({
      sub: 'auth-1',
      username: 'officer1',
      role: Role.DISTRICT_OFFICER,
      scope: 'agent:read',
    });
    const service = createService(verifyAsync);

    const fromReqUser = await service.verifyActiveAccessRequest({
      headers: {},
      cookies: {},
      user: {
        sub: 'auth-1',
        username: 'officer1',
        role: Role.DISTRICT_OFFICER,
        scope: 'agent:read',
      },
    } as unknown as Request);
    expect(fromReqUser).toBeNull();

    const fromBearer = await service.verifyActiveAccessRequest({
      headers: { authorization: 'Bearer agent-jwt-token' },
      cookies: {},
    } as unknown as Request);
    expect(fromBearer).toBeNull();
  });

  it('allows standard non-agent access tokens in verifyActiveAccessRequest', async () => {
    const verifyAsync = jest.fn().mockResolvedValue({
      sub: 'auth-1',
      username: 'officer1',
      role: Role.DISTRICT_OFFICER,
    });
    const service = createService(verifyAsync);

    const result = await service.verifyActiveAccessRequest({
      headers: { authorization: 'Bearer normal-jwt-token' },
      cookies: {},
    } as unknown as Request);
    expect(result).toEqual(expect.objectContaining({ sub: 'auth-1', role: Role.DISTRICT_OFFICER }));
  });

  it('rejects agent:read scoped tokens in resolveAuthIdFromRequest (prevents forced logout)', async () => {
    const verifyAsync = jest.fn().mockResolvedValue({
      sub: 'auth-1',
      username: 'officer1',
      role: Role.OPERATOR,
      scope: 'agent:read',
    });
    const service = createService(verifyAsync);

    const fromReqUser = await service.resolveAuthIdFromRequest({
      headers: {},
      cookies: {},
      user: { sub: 'auth-1', scope: 'agent:read' },
    } as unknown as Request);
    expect(fromReqUser).toBeNull();

    const fromBearer = await service.resolveAuthIdFromRequest({
      headers: { authorization: 'Bearer agent-jwt-token' },
      cookies: {},
    } as unknown as Request);
    expect(fromBearer).toBeNull();
  });

  it('still resolves authId for standard expired access token on logout', async () => {
    const verifyAsync = jest.fn().mockResolvedValue({
      sub: 'auth-1',
      username: 'officer1',
      role: Role.OPERATOR,
    });
    const service = createService(verifyAsync);

    const authId = await service.resolveAuthIdFromRequest({
      headers: { authorization: 'Bearer expired-normal-token' },
      cookies: {},
    } as unknown as Request);
    expect(authId).toBe('auth-1');
  });
});

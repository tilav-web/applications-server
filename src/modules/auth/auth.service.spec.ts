import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import type { Request, Response } from 'express';
import type { Repository } from 'typeorm';

import { Role } from '../../common/enums/role.enum';
import type { RedisService } from '../redis/redis.service';
import type { User } from '../users/user.entity';
import type { Auth } from './auth.entity';
import { AuthService } from './auth.service';

describe('AuthService', () => {
  let service: AuthService;
  let redisMap: Map<string, string>;
  let authRepo: {
    findOne: jest.Mock;
    update: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
  };
  let userRepo: {
    findOne: jest.Mock;
    update: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
  };
  let jwtService: { verifyAsync: jest.Mock; signAsync: jest.Mock };
  let configValues: Record<string, string>;

  const makeRes = () => {
    const cookies: Array<{ name: string; value: string; options: Record<string, unknown> }> = [];
    const cleared: Array<{ name: string; options: Record<string, unknown> }> = [];
    const headers: Record<string, string> = {};
    return {
      cookie: jest.fn((name: string, value: string, options: Record<string, unknown>) => {
        cookies.push({ name, value, options });
      }),
      clearCookie: jest.fn((name: string, options: Record<string, unknown>) => {
        cleared.push({ name, options });
      }),
      setHeader: jest.fn((name: string, value: string) => {
        headers[name.toLowerCase()] = value;
      }),
      cookies,
      cleared,
      headers,
    };
  };

  beforeEach(() => {
    redisMap = new Map<string, string>();
    configValues = {
      NODE_ENV: 'development',
      JWT_ACCESS_SECRET: 'dev_access_secret_key_for_unit_tests_123456',
      JWT_REFRESH_SECRET: 'dev_refresh_secret_key_for_unit_tests_123456',
      JWT_ACCESS_EXPIRES_IN: '15m',
      JWT_REFRESH_EXPIRES_IN: '7d',
      JWT_AGENT_EXPIRES_IN: '10m',
    };

    authRepo = {
      findOne: jest.fn(),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      create: jest.fn((v: Partial<Auth>) => v),
      save: jest.fn((v: Partial<Auth>) => Promise.resolve(v)),
    };

    userRepo = {
      findOne: jest.fn(),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      create: jest.fn((v: Partial<User>) => v),
      save: jest.fn((v: Partial<User>) => Promise.resolve(v)),
    };

    jwtService = {
      verifyAsync: jest.fn(),
      signAsync: jest.fn(),
    };

    const configService = {
      get: jest.fn((key: string, fallback?: string) => configValues[key] ?? fallback),
    } as unknown as ConfigService;

    const redisService = {
      get: jest.fn((k: string) => Promise.resolve(redisMap.get(k) ?? null)),
      set: jest.fn((k: string, v: string) => {
        redisMap.set(k, v);
        return Promise.resolve('OK' as const);
      }),
      del: jest.fn((k: string) => {
        redisMap.delete(k);
        return Promise.resolve(1);
      }),
      getJson: jest.fn((k: string) => {
        const raw = redisMap.get(k);
        return Promise.resolve(raw ? (JSON.parse(raw) as unknown) : null);
      }),
      setJson: jest.fn((k: string, v: unknown) => {
        redisMap.set(k, JSON.stringify(v));
        return Promise.resolve('OK' as const);
      }),
    } as unknown as RedisService;

    service = new AuthService(
      authRepo as unknown as Repository<Auth>,
      userRepo as unknown as Repository<User>,
      jwtService as unknown as JwtService,
      configService,
      redisService,
    );
  });

  it('revokes tokens issued before revokeUserTokens timestamp and fails closed even if Redis clears', async () => {
    const authId = 'auth-user-1';
    redisMap.set(`user:profile:${authId}`, '{"cached":true}');

    const issuedBefore = Date.now() - 5000;
    await service.revokeUserTokens(authId);

    expect(redisMap.has(`user:profile:${authId}`)).toBe(false);
    expect(await service.isTokenRevoked(authId, issuedBefore)).toBe(true);
    expect(await service.isTokenRevoked(authId, Date.now() + 5000)).toBe(false);

    // Simulate Redis outage / flush -> in-memory fallback must STILL reject revoked token
    redisMap.clear();
    expect(await service.isTokenRevoked(authId, issuedBefore)).toBe(true);
  });

  it('validates login credentials, sets httpOnly cookies, hashes refresh token, and caches profile', async () => {
    const passwordHash = await bcrypt.hash('StrongPass#2026', 4);
    const authRecord = {
      id: 'auth-login-1',
      username: 'inspector01',
      password: passwordHash,
      role: Role.INSPECTOR,
      is_root: false,
      created_at: new Date(),
      updated_at: new Date(),
      user: {
        id: 'user-1',
        first_name: 'Sardor',
        last_name: 'Karimov',
        phone_number: '+998901234567',
        created_at: new Date(),
        updated_at: new Date(),
      },
    } as Auth;

    authRepo.findOne.mockResolvedValueOnce(authRecord);
    jwtService.signAsync
      .mockResolvedValueOnce('signed-access-jwt')
      .mockResolvedValueOnce('signed-refresh-jwt');

    const res = makeRes();
    const result = await service.login(
      { username: 'inspector01', password: 'StrongPass#2026' },
      res as unknown as Response,
    );

    expect(result.access_token).toBe('signed-access-jwt');
    expect(result.user.username).toBe('inspector01');
    expect(authRepo.update).toHaveBeenCalledWith(
      'auth-login-1',
      expect.objectContaining({ hashed_refresh_token: expect.any(String) }),
    );
    expect(res.cookies.map((c) => c.name)).toEqual(['access_token', 'refresh_token']);
    expect(res.cookies[0].options).toMatchObject({ httpOnly: true, sameSite: 'lax' });
    expect(redisMap.has('user:profile:auth-login-1')).toBe(true);

    // Wrong password -> 401
    authRepo.findOne.mockResolvedValueOnce(authRecord);
    await expect(
      service.login(
        { username: 'inspector01', password: 'WrongPassword' },
        res as unknown as Response,
      ),
    ).rejects.toThrow(UnauthorizedException);

    // Unknown user -> 401
    authRepo.findOne.mockResolvedValueOnce(null);
    await expect(
      service.login({ username: 'ghost', password: 'AnyPassword' }, res as unknown as Response),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('rotates refresh tokens cleanly, serves 5s grace cache on parallel refresh, and rejects reused/mismatched tokens', async () => {
    const oldRefresh = 'old-refresh-token-value';
    const hashedOld = await bcrypt.hash(
      // Match AuthService.digestTokenForBcrypt (SHA-256 hex)
      (await import('node:crypto')).createHash('sha256').update(oldRefresh).digest('hex'),
      4,
    );
    const authRecord = {
      id: 'auth-ref-1',
      username: 'officer',
      role: Role.DISTRICT_OFFICER,
      is_root: false,
      hashed_refresh_token: hashedOld,
    } as Auth;

    jwtService.verifyAsync.mockResolvedValue({ sub: 'auth-ref-1' });
    authRepo.findOne.mockResolvedValue(authRecord);
    jwtService.signAsync
      .mockResolvedValueOnce('new-access-1')
      .mockResolvedValueOnce('new-refresh-1');

    const res1 = makeRes();
    const res2 = makeRes();
    const [r1, r2] = await Promise.all([
      service.refreshTokens(oldRefresh, res1 as unknown as Response),
      service.refreshTokens(oldRefresh, res2 as unknown as Response),
    ]);

    expect(r1.accessToken).toBe('new-access-1');
    expect(r2.accessToken).toBe('new-access-1');
    expect(res1.headers['x-new-access-token']).toBe('new-access-1');
    // Only 1 rotation occurred for the concurrent pair
    expect(jwtService.signAsync).toHaveBeenCalledTimes(2);

    // Mismatched / stolen refresh token -> 401
    await expect(service.refreshTokens('different-stolen-token')).rejects.toThrow(
      UnauthorizedException,
    );

    // Empty refresh token -> 401
    await expect(service.refreshTokens('')).rejects.toThrow(UnauthorizedException);
  });

  it('clears refresh token, revokes active tokens, and clears cookies on logout', async () => {
    const res = makeRes();
    const out = await service.logout('auth-logout-1', res as unknown as Response);

    expect(out.message).toContain('chiqildi');
    expect(authRepo.update).toHaveBeenCalledWith('auth-logout-1', { hashed_refresh_token: null });
    expect(await service.isTokenRevoked('auth-logout-1', Date.now() - 1000)).toBe(true);
    expect(res.cleared.map((c) => c.name)).toEqual(['refresh_token', 'access_token']);
  });

  it('issues scoped agent:read JWT and rejects deleted users', async () => {
    authRepo.findOne.mockResolvedValueOnce({
      id: 'auth-agent-1',
      username: 'analyst',
      role: Role.OPERATOR,
      is_root: false,
    });
    jwtService.signAsync.mockResolvedValueOnce('agent-scoped-jwt');

    const issued = await service.issueAgentReadToken({
      sub: 'auth-agent-1',
      username: 'analyst',
      role: Role.OPERATOR,
      is_root: false,
    });

    expect(issued.agent_token).toBe('agent-scoped-jwt');
    expect(issued.scope).toBe('agent:read');
    expect(issued.expires_in_sec).toBe(600);
    expect(jwtService.signAsync).toHaveBeenCalledWith(
      expect.objectContaining({ scope: 'agent:read', role: Role.OPERATOR }),
      expect.objectContaining({ expiresIn: 600 }),
    );

    authRepo.findOne.mockResolvedValueOnce(null);
    await expect(
      service.issueAgentReadToken({
        sub: 'missing-id',
        username: 'ghost',
        role: Role.USER,
      }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('returns cached profile on Redis HIT and loads from DB on MISS', async () => {
    const cached = {
      id: 'auth-p1',
      username: 'cached_user',
      role: Role.STAFF,
      is_root: false,
      profile: null,
    };
    redisMap.set('user:profile:auth-p1', JSON.stringify(cached));

    const hit = await service.getProfile('auth-p1');
    expect(hit.username).toBe('cached_user');
    expect(authRepo.findOne).not.toHaveBeenCalled();

    // Cache MISS -> loads from DB and writes to Redis
    authRepo.findOne.mockResolvedValueOnce({
      id: 'auth-p2',
      username: 'db_user',
      role: Role.ADMIN,
      is_root: false,
      user: null,
    });
    const miss = await service.getProfile('auth-p2');
    expect(miss.username).toBe('db_user');
    expect(redisMap.has('user:profile:auth-p2')).toBe(true);

    // Missing user -> 404
    authRepo.findOne.mockResolvedValueOnce(null);
    await expect(service.getProfile('auth-missing')).rejects.toThrow(NotFoundException);
  });

  it('enforces username uniqueness and current password check in updateProfile, revoking tokens on password change', async () => {
    const currentHash = await bcrypt.hash('OldPass#123', 4);
    const authRecord = {
      id: 'auth-upd-1',
      username: 'old_name',
      password: currentHash,
      role: Role.ADMIN,
      is_root: false,
      user: { id: 'u-upd-1', first_name: 'Old', last_name: 'Name', phone_number: null },
    } as unknown as Auth;

    // Duplicate username -> 409
    authRepo.findOne
      .mockResolvedValueOnce(authRecord)
      .mockResolvedValueOnce({ id: 'other-user', username: 'taken' });
    await expect(service.updateProfile('auth-upd-1', { username: 'taken' })).rejects.toThrow(
      ConflictException,
    );

    // Missing current_password -> 400
    authRepo.findOne.mockResolvedValueOnce(authRecord);
    await expect(
      service.updateProfile('auth-upd-1', { new_password: 'NewStrongPassword!1' }),
    ).rejects.toThrow(BadRequestException);

    // Wrong current_password -> 400
    authRepo.findOne.mockResolvedValueOnce(authRecord);
    await expect(
      service.updateProfile('auth-upd-1', {
        current_password: 'WrongPassword',
        new_password: 'NewStrongPassword!1',
      }),
    ).rejects.toThrow(BadRequestException);

    // Valid password + name update -> revokes existing tokens & refreshes Redis cache
    authRepo.findOne.mockResolvedValueOnce(authRecord).mockResolvedValueOnce({
      ...authRecord,
      user: { id: 'u-upd-1', first_name: 'NewFirst', last_name: 'Name', phone_number: null },
    });
    const updated = await service.updateProfile('auth-upd-1', {
      current_password: 'OldPass#123',
      new_password: 'NewStrongPassword!1',
      first_name: 'NewFirst',
    });

    expect(updated.profile?.first_name).toBe('NewFirst');
    expect(authRepo.update).toHaveBeenCalledWith(
      'auth-upd-1',
      expect.objectContaining({ hashed_refresh_token: null }),
    );
    expect(await service.isTokenRevoked('auth-upd-1', Date.now() - 1000)).toBe(true);
  });

  it('rejects expired, revoked, or agent:read tokens in verifyActiveAccessRequest', async () => {
    jwtService.verifyAsync.mockRejectedValueOnce(new Error('jwt expired'));
    const expiredReq = {
      headers: { authorization: 'Bearer expired.jwt.token' },
      cookies: {},
    } as unknown as Request;
    expect(await service.verifyActiveAccessRequest(expiredReq)).toBeNull();

    // agent:read scope must NEVER pass verifyActiveAccessRequest
    const agentScopeReq = {
      user: { sub: 'auth-a', username: 'a', role: Role.ADMIN, scope: 'agent:read' },
      headers: {},
      cookies: {},
    } as unknown as Request;
    expect(await service.verifyActiveAccessRequest(agentScopeReq)).toBeNull();

    const authId = 'auth-user-2';
    await service.revokeUserTokens(authId);
    jwtService.verifyAsync.mockResolvedValueOnce({
      sub: authId,
      username: 'officer',
      role: Role.DISTRICT_OFFICER,
      is_root: false,
      issued_at_ms: Date.now() - 10_000,
    });
    const revokedReq = {
      headers: { authorization: 'Bearer valid.but.revoked' },
      cookies: {},
    } as unknown as Request;
    expect(await service.verifyActiveAccessRequest(revokedReq)).toBeNull();

    jwtService.verifyAsync.mockResolvedValueOnce({
      sub: authId,
      username: 'officer',
      role: Role.DISTRICT_OFFICER,
      is_root: false,
      issued_at_ms: Date.now() + 10_000,
    });
    const activeReq = {
      headers: { authorization: 'Bearer valid.active.token' },
      cookies: {},
    } as unknown as Request;
    const verified = await service.verifyActiveAccessRequest(activeReq);
    expect(verified?.sub).toBe(authId);
    expect(verified?.role).toBe(Role.DISTRICT_OFFICER);
  });

  it('rejects weak JWT secrets on production bootstrap', async () => {
    configValues.NODE_ENV = 'production';
    configValues.JWT_ACCESS_SECRET = 'short';

    await expect(service.onApplicationBootstrap()).rejects.toThrow(/JWT_ACCESS_SECRET/);
  });

  it('does not leak an unhandledRejection when refreshTokens fails with an expired token', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    try {
      jwtService.verifyAsync.mockRejectedValueOnce(new Error('jwt expired'));
      await expect(service.refreshTokens('expired-refresh-token')).rejects.toThrow(
        /Sessiya muddati tugagan/,
      );
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).toHaveLength(0);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});

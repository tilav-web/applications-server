import { ExecutionContext, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import type { JwtService } from '@nestjs/jwt';

import type { AuthService } from '../../modules/auth/auth.service';
import { Role } from '../enums/role.enum';
import { AgentReadGuard } from './agent-read.guard';

function createMockContext(request: Record<string, unknown>, response: Record<string, unknown>) {
  return {
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => response,
    }),
  } as unknown as ExecutionContext;
}

describe('AgentReadGuard', () => {
  const verifyAsync = jest.fn();
  const getAccessSecret = jest.fn().mockReturnValue('secret');
  const isTokenRevoked = jest.fn();
  const refreshTokens = jest.fn();

  const jwtService = { verifyAsync } as unknown as JwtService;
  const authService = {
    getAccessSecret,
    isTokenRevoked,
    refreshTokens,
  } as unknown as AuthService;

  let guard: AgentReadGuard;

  beforeEach(() => {
    jest.clearAllMocks();
    guard = new AgentReadGuard(jwtService, authService);
  });

  it('allows GET requests with a valid scoped agent:read Bearer token', async () => {
    verifyAsync.mockResolvedValue({
      sub: 'user-1',
      username: 'officer1',
      role: Role.DISTRICT_OFFICER,
      is_root: false,
      scope: 'agent:read',
      issued_at_ms: 5000,
    });
    isTokenRevoked.mockResolvedValue(false);

    const req: Record<string, unknown> = {
      method: 'GET',
      headers: { authorization: 'Bearer valid-agent-token' },
      cookies: {},
    };
    const res = { setHeader: jest.fn() };

    await expect(guard.canActivate(createMockContext(req, res))).resolves.toBe(true);
    expect(req.user).toMatchObject({
      sub: 'user-1',
      role: Role.DISTRICT_OFFICER,
      scope: 'agent:read',
    });
  });

  it('forbids non-GET methods even with a valid token', async () => {
    const req = {
      method: 'POST',
      headers: { authorization: 'Bearer valid-agent-token' },
      cookies: {},
    };
    const res = { setHeader: jest.fn() };

    await expect(guard.canActivate(createMockContext(req, res))).rejects.toThrow(
      ForbiddenException,
    );
    expect(verifyAsync).not.toHaveBeenCalled();
  });

  it('rejects expired explicit Bearer agent tokens with UnauthorizedException without cookie refresh', async () => {
    verifyAsync.mockRejectedValue(new Error('jwt expired'));

    const req = {
      method: 'GET',
      headers: { authorization: 'Bearer expired-agent-token' },
      cookies: { refresh_token: 'cookie-refresh' },
    };
    const res = { setHeader: jest.fn() };

    await expect(guard.canActivate(createMockContext(req, res))).rejects.toThrow(
      UnauthorizedException,
    );
    expect(refreshTokens).not.toHaveBeenCalled();
  });

  it('allows browser cookie fallback when desktop agent is offline', async () => {
    verifyAsync.mockResolvedValue({
      sub: 'admin-1',
      username: 'boss',
      role: Role.BOSS,
      is_root: false,
      scope: 'user',
    });
    isTokenRevoked.mockResolvedValue(false);

    const req: Record<string, unknown> = {
      method: 'GET',
      headers: {},
      cookies: { access_token: 'cookie-jwt' },
    };
    const res = { setHeader: jest.fn() };

    await expect(guard.canActivate(createMockContext(req, res))).resolves.toBe(true);
    expect(req.user).toMatchObject({ sub: 'admin-1', role: Role.BOSS });
  });
});

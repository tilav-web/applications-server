import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Request, Response } from 'express';

import { AuthService } from '../../modules/auth/auth.service';
import type { JwtAccessPayload } from '../types/jwt-payload.interface';

/**
 * Guard dedicated to read-only AI Agent endpoints (`GET /agent/*`).
 * - Strictly allows HTTP GET only (fail-closed against accidental mutations).
 * - Accepts scoped `agent:read` Bearer tokens (from applications-agent.exe)
 *   as well as normal browser sessions (HttpOnly cookie / user Bearer) for offline HUD fallback.
 * - Enforces token revocation (`isTokenRevoked`) identically to `JwtAuthGuard`.
 */
@Injectable()
export class AgentReadGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    private readonly authService: AuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request & { user?: JwtAccessPayload }>();
    const response = context.switchToHttp().getResponse<Response>();

    if (request.method !== 'GET') {
      throw new ForbiddenException('Agent endpointlari faqat GET (o‘qish) rejimida ishlaydi');
    }

    const authHeader = request.headers.authorization;
    const cookies = request.cookies as Record<string, string> | undefined;
    const hasBearer = Boolean(authHeader && authHeader.startsWith('Bearer '));
    let accessToken: string | null = null;

    if (hasBearer && authHeader) {
      accessToken = authHeader.substring(7).trim();
    } else if (cookies?.['access_token']) {
      accessToken = cookies['access_token'];
    }

    if (accessToken) {
      try {
        const payload = await this.jwtService.verifyAsync<JwtAccessPayload>(accessToken, {
          secret: this.authService.getAccessSecret(),
        });
        if (payload.scope && payload.scope !== 'user' && payload.scope !== 'agent:read') {
          throw new ForbiddenException('Noto‘g‘ri token ruxsat doirasi');
        }
        const revoked = await this.authService.isTokenRevoked(
          payload.sub,
          payload.issued_at_ms,
          payload.iat,
        );
        if (revoked) {
          throw new UnauthorizedException('Sessiya bekor qilingan, iltimos qaytadan kiring');
        }
        request.user = payload;
        return true;
      } catch (err) {
        if (err instanceof UnauthorizedException || err instanceof ForbiddenException) {
          throw err;
        }
        // Explicit Bearer token failed/expired: return crisp 401 so agent triggers token refresh
        if (hasBearer) {
          throw new UnauthorizedException('Agent tokeni muddati tugagan yoki yaroqsiz');
        }
      }
    }

    // Browser cookie fallback: silently refresh expired access cookie if refresh_token is valid
    const refreshToken = cookies?.['refresh_token'];
    if (!refreshToken) {
      throw new UnauthorizedException(
        "Autentifikatsiyadan o'tilmagan yoki sessiya muddati tugagan",
      );
    }

    try {
      const { accessToken: newAccessToken, auth } = await this.authService.refreshTokens(
        refreshToken,
        response,
      );

      request.user = {
        sub: auth.id,
        username: auth.username,
        role: auth.role,
        is_root: Boolean(auth.is_root),
        scope: 'user',
      };

      response.setHeader('x-new-access-token', newAccessToken);
      return true;
    } catch {
      throw new UnauthorizedException('Sessiya muddati tugagan, iltimos qaytadan kiring');
    }
  }
}

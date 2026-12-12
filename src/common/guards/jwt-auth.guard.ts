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
import { TOKEN_EXPIRED_CODE } from './token-expired.constant';
import type { JwtAccessPayload } from '../types/jwt-payload.interface';

export { TOKEN_EXPIRED_CODE };

function unauthorized(message: string, expired: boolean): UnauthorizedException {
  return expired
    ? new UnauthorizedException({
        statusCode: 401,
        message,
        error: 'Unauthorized',
        code: TOKEN_EXPIRED_CODE,
      })
    : new UnauthorizedException(message);
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    private readonly authService: AuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request & { user?: JwtAccessPayload }>();
    const response = context.switchToHttp().getResponse<Response>();

    const authHeader = request.headers.authorization;
    const cookies = request.cookies as Record<string, string> | undefined;
    let accessToken: string | null = null;
    let accessExpired = false;

    if (authHeader && authHeader.startsWith('Bearer ')) {
      accessToken = authHeader.substring(7);
    } else if (cookies?.['access_token']) {
      accessToken = cookies['access_token'];
    }

    if (accessToken) {
      try {
        const payload = await this.jwtService.verifyAsync<JwtAccessPayload>(accessToken, {
          secret: this.authService.getAccessSecret(),
        });
        if (payload.scope === 'agent:read') {
          throw new ForbiddenException(
            'Agent read-only tokeni faqat GET /agent/* endpointlari uchun ruxsat etilgan',
          );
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
        // Access token yaroqsiz yoki muddati o'tgan bo'lsa, cookie dagi refresh_token ni tekshiramiz
        accessExpired = (err as { name?: string } | null)?.name === 'TokenExpiredError';
      }
    }

    const refreshToken = cookies?.['refresh_token'];
    if (!refreshToken) {
      throw unauthorized(
        "Autentifikatsiyadan o'tilmagan yoki sessiya muddati tugagan",
        accessExpired,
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
      };

      response.setHeader('x-new-access-token', newAccessToken);

      return true;
    } catch {
      throw unauthorized('Sessiya muddati tugagan, iltimos qaytadan kiring', accessExpired);
    }
  }
}

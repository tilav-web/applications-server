import { ArgumentsHost, Catch, HttpException, Injectable, Logger, Optional } from '@nestjs/common';
import { BaseExceptionFilter, HttpAdapterHost } from '@nestjs/core';
import type { Request } from 'express';

import {
  extractPgDriverError,
  mapPgExceptionToHttp,
} from '../../common/database/pg-exception.util';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { ServerErrorAlertService } from '../notifications/server-error-alert.service';
import { isNoiseAuditEvent } from './audit-noise.util';
import { AuditService } from './audit.service';

interface AuditedRequest extends Request {
  user?: JwtAccessPayload;
  __auditLogged?: boolean;
}

/**
 * Guard darajasida (JwtAuthGuard, RolesGuard, AppThrottlerGuard) tashlangan
 * 401 / 403 / 429 xavfsizlik xatolarini auditga yozuvchi global ExceptionFilter.
 * NestJS da Guard xatolari Interceptor ga yetib bormagani uchun bu qatlam shart.
 */
@Catch()
@Injectable()
export class SecurityExceptionFilter extends BaseExceptionFilter {
  private readonly logger = new Logger(SecurityExceptionFilter.name);

  constructor(
    httpAdapterHost: HttpAdapterHost,
    private readonly auditService: AuditService,
    @Optional()
    private readonly serverErrorAlert?: ServerErrorAlertService,
  ) {
    super(httpAdapterHost.httpAdapter);
  }

  override catch(exception: unknown, host: ArgumentsHost): void {
    let resolvedException: unknown = exception;

    if (host.getType() === 'http') {
      const req = host.switchToHttp().getRequest<AuditedRequest>();
      const mappedPg = mapPgExceptionToHttp(exception, req?.method);
      if (mappedPg) {
        const pg = extractPgDriverError(exception);
        this.logger.warn(
          `Mapped PG ${pg?.code ?? 'unknown'} (${pg?.table ?? '-'}${pg?.constraint ? `/${pg.constraint}` : ''}) on ${req?.method ?? '?'} ${req?.originalUrl ?? req?.path ?? '/'} -> HTTP ${mappedPg.getStatus()}`,
        );
        resolvedException = mappedPg;
      }

      const statusCode =
        resolvedException instanceof HttpException ? resolvedException.getStatus() : 500;

      if (statusCode >= 500 && this.serverErrorAlert) {
        this.serverErrorAlert.notifyHttpError({
          exception: resolvedException,
          statusCode,
          req,
        });
      }

      if (!req.__auditLogged && (statusCode === 401 || statusCode === 403 || statusCode === 429)) {
        req.__auditLogged = true;
        const method = req.method?.toUpperCase() || 'GET';
        const rawPath = req.path || req.originalUrl?.split('?')[0] || '/';
        const ip = (req.ip || req.socket?.remoteAddress || 'unknown').replace(/^::ffff:/, '');
        const userAgent =
          typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null;

        void this.auditService.recordTraffic(ip, method, rawPath, statusCode);

        // Muddati o'tgan token (GET 401) va /auth/refresh 401: trafik hisoblanadi, lekin xavfsizlik hodisasi emas
        if (isNoiseAuditEvent(method, rawPath, statusCode, resolvedException)) {
          super.catch(resolvedException, host);
          return;
        }

        const bodyUsername =
          req.body && typeof (req.body as Record<string, unknown>).username === 'string'
            ? ((req.body as Record<string, unknown>).username as string)
            : null;
        const username = req.user?.username ?? bodyUsername;

        const message =
          resolvedException instanceof HttpException
            ? resolvedException.message
            : 'Ruxsatsiz so‘rov';

        void this.auditService.log({
          user_id: req.user?.sub ?? null,
          username,
          role: req.user?.role ?? null,
          action: statusCode === 429 ? 'RATE_LIMIT_BLOCKED' : 'ACCESS_DENIED',
          entity_type: rawPath.startsWith('/auth') ? 'auth' : 'security',
          entity_id: null,
          summary:
            statusCode === 429
              ? `So‘rovlar limiti oshib ketdi (${rawPath})`
              : `Ruxsatsiz kirish urinishi (${statusCode}: ${method} ${rawPath})`,
          details: { error: message },
          method,
          path: rawPath,
          ip,
          user_agent: userAgent,
          status_code: statusCode,
          is_success: false,
          severity: statusCode === 403 ? 'CRITICAL' : 'WARNING',
          duration_ms: 0,
        });
      }
    }

    super.catch(resolvedException, host);
  }
}

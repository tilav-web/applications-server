import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

import { generateRequestId, runWithAuditContext, sanitizeRequestId } from './audit-context';

/**
 * Har bir HTTP so'rov uchun request_id yaratadi (yoki ishonchli `X-Request-Id` ni qabul qiladi),
 * javobga `X-Request-Id` qo'yadi va AsyncLocalStorage kontekstini ochadi.
 * Foydalanuvchi ma'lumoti guard'dan keyin AuditInterceptor tomonidan to'ldiriladi.
 */
@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void {
    const requestId = sanitizeRequestId(req.headers['x-request-id']) ?? generateRequestId();
    (req as Request & { request_id?: string }).request_id = requestId;
    res.setHeader('X-Request-Id', requestId);
    const ip = (req.ip || req.socket?.remoteAddress || '').replace(/^::ffff:/, '') || null;
    runWithAuditContext({ source: 'HTTP', request_id: requestId, ip }, () => next());
  }
}

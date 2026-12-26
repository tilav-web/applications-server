import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import type { Request } from 'express';
import { Observable, tap } from 'rxjs';

import { WatchMatchService } from './watch-match.service';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
/** Yozuvga iz qo'shmaydigan bo'limlar (eslatma saqlanganda tekshiruvni servisning o'zi chaqiradi) */
const SKIPPED = ['/auth', '/notifications', '/audit', '/staff-activity', '/watch-notes'];

/** Har qanday muvaffaqiyatli saqlashdan keyin eslatmalar bilan solishtirishni rejalashtiradi */
@Injectable()
export class WatchMatchInterceptor implements NestInterceptor {
  constructor(private readonly matches: WatchMatchService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest<Request>();
    const path = (req.originalUrl || req.url || '').split('?')[0].replace(/^\/api(?=\/)/, '');
    if (
      !MUTATING_METHODS.has(req.method.toUpperCase()) ||
      SKIPPED.some((p) => path === p || path.startsWith(`${p}/`))
    ) {
      return next.handle();
    }
    return next.handle().pipe(tap({ complete: () => this.matches.schedule() }));
  }
}

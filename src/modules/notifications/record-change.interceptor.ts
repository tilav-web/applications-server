import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import type { Request, Response } from 'express';
import { from, mergeMap, Observable, tap } from 'rxjs';

import { getAuditContext } from '../audit/audit-context';
import { RecordChangeNotifier, type RecordTarget } from './record-change-notifier.service';
import { RECORD_SECTIONS } from './record-sections';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const ID_RE = new RegExp(`^/(${UUID})(?:/|$)`, 'i');
/** Yozuv ma'lumotini o'zgartirmaydigan so'rovlar */
const SKIPPED = ['/auth', '/notifications', '/audit', '/staff-activity', '/import-jobs'];

/** `/api/criminal-cases/<id>/...` -> qaysi yozuv */
export function targetOf(rawPath: string): RecordTarget | null {
  const path = rawPath.split('?')[0].replace(/^\/api(?=\/)/, '');
  for (const section of RECORD_SECTIONS) {
    if (!path.startsWith(`${section.path}/`)) continue;
    const id = ID_RE.exec(path.slice(section.path.length))?.[1];
    if (id) return { kind: section.kind, id: id.toLowerCase() };
  }
  return null;
}

/**
 * Muvaffaqiyatli saqlashdan keyin o'zgarish xabarlarini yuboradi. Bitta joyda turgani uchun
 * har bir yo'l (tahrir, o'chirish, bog'lash, ommaviy amal, yangi endpoint) o'zi qamrab olinadi.
 * Javob xabarlarni kutmaydi.
 */
@Injectable()
export class RecordChangeInterceptor implements NestInterceptor {
  constructor(private readonly notifier: RecordChangeNotifier) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest<Request & { user?: { sub: string } }>();
    const res = context.switchToHttp().getResponse<Response>();
    const path = (req.originalUrl || req.url || '').split('?')[0].replace(/^\/api(?=\/)/, '');
    const audit = getAuditContext();
    if (
      !audit ||
      !req.user ||
      !MUTATING_METHODS.has(req.method.toUpperCase()) ||
      SKIPPED.some((p) => path === p || path.startsWith(`${p}/`))
    ) {
      return next.handle();
    }

    const since = new Date();
    const userId = req.user.sub;
    const target = path.includes('/row-color') ? null : targetOf(path);
    const run = (before: string[] | null) =>
      next.handle().pipe(
        tap({
          complete: () => {
            const status = res.statusCode ?? 200;
            if (status < 200 || status >= 300) return;
            void this.notifier.notifyRequest({
              request_id: audit.request_id,
              source: 'HTTP',
              user_id: userId,
              since,
              target,
              before,
            });
          },
        }),
      );
    return target ? from(this.notifier.responsibleBefore(target)).pipe(mergeMap(run)) : run(null);
  }
}

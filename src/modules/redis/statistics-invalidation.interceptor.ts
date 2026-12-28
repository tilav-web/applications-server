import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Observable, tap } from 'rxjs';

import { StatisticsCacheService, type StatsDomain } from './statistics-cache.service';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const EXCLUDED_PREFIXES = [
  '/import-jobs',
  '/auth',
  '/audit',
  '/notifications',
  '/documents',
  '/templates',
  '/files',
  '/extensions',
  '/health',
  '/agent',
  '/users',
  '/responsibilities',
  '/staff-activity',
  // Faqat matndan summa ajratadi, ma'lumot o'zgarmaydi
  '/applications/extract-damage',
];

const EXCLUDED_SEGMENTS = [
  '/export',
  '/preview',
  '/template',
  '/row-color',
  '/bulk-row-color',
  '/events/stream',
  '/dry-run',
  '/validate',
];

const REFERENCE_PREFIXES = [
  '/districts',
  '/neighborhoods',
  '/regions',
  '/crimes',
  '/crime-methods',
  '/payment-providers',
  '/application-statuses',
  '/awareness-statuses',
  '/detected-crime-statuses',
  '/detection-sources',
  '/investigating-organs',
  '/investigators',
];

export function resolveStatsDomainsForMutation(method: string, rawPath: string): StatsDomain[] {
  if (!MUTATING_METHODS.has(method.toUpperCase())) {
    return [];
  }

  let path = (rawPath || '').split('?')[0].toLowerCase();
  if (path.startsWith('/api/')) {
    path = path.slice(4);
  }

  if (EXCLUDED_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) {
    return [];
  }

  if (EXCLUDED_SEGMENTS.some((seg) => path.includes(seg))) {
    return [];
  }

  if (path === '/applications' || path.startsWith('/applications/')) {
    return ['applications'];
  }
  if (
    path === '/transfers' ||
    path.startsWith('/transfers/') ||
    path === '/cards' ||
    path.startsWith('/cards/') ||
    path === '/damages' ||
    path.startsWith('/damages/')
  ) {
    return ['applications'];
  }
  if (path === '/citizens' || path.startsWith('/citizens/')) {
    return ['applications', 'detected_crimes'];
  }
  if (path === '/criminal-cases' || path.startsWith('/criminal-cases/')) {
    return ['criminal_cases', 'applications', 'detected_crimes'];
  }
  if (path === '/detected-crimes' || path.startsWith('/detected-crimes/')) {
    return ['detected_crimes'];
  }
  if (REFERENCE_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) {
    return ['applications', 'criminal_cases', 'detected_crimes'];
  }

  return [];
}

/**
 * Muvaffaqiyatli (2xx) HTTP mutatsiyalardan keyin tegishli statistika keshini
 * avtomatik yangilaydi va coalesced SSE xabarnomasini rejalashtiradi.
 * Katta Excel importlar (/import-jobs) bu yerda o'tkazib yuboriladi va
 * ImportJobsService yakunida 1 marta atomik invalidate qilinadi.
 */
@Injectable()
export class StatisticsInvalidationInterceptor implements NestInterceptor {
  constructor(private readonly statsCache: StatisticsCacheService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }

    const req = context.switchToHttp().getRequest<Request>();
    const res = context.switchToHttp().getResponse<Response>();
    const domains = resolveStatsDomainsForMutation(req.method, req.originalUrl || req.url || '');

    if (domains.length === 0) {
      return next.handle();
    }

    return next.handle().pipe(
      tap(() => {
        const statusCode = res?.statusCode ?? 200;
        if (statusCode >= 200 && statusCode < 300) {
          void this.statsCache.invalidate(domains, { reason: 'mutation' });
        }
      }),
    );
  }
}

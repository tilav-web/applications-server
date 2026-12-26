import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { lastValueFrom, of } from 'rxjs';

import type { StatisticsCacheService } from './statistics-cache.service';
import {
  resolveStatsDomainsForMutation,
  StatisticsInvalidationInterceptor,
} from './statistics-invalidation.interceptor';

describe('resolveStatsDomainsForMutation', () => {
  it('maps core mutating endpoints to the right statistics domains', () => {
    expect(resolveStatsDomainsForMutation('POST', '/applications')).toEqual(['applications']);
    expect(resolveStatsDomainsForMutation('PATCH', '/api/applications/123?foo=bar')).toEqual([
      'applications',
    ]);
    expect(resolveStatsDomainsForMutation('POST', '/criminal-cases')).toEqual([
      'criminal_cases',
      'applications',
      'detected_crimes',
    ]);
    expect(resolveStatsDomainsForMutation('PATCH', '/detected-crimes/abc')).toEqual([
      'detected_crimes',
    ]);
    expect(resolveStatsDomainsForMutation('PATCH', '/districts/1')).toEqual([
      'applications',
      'criminal_cases',
      'detected_crimes',
    ]);
  });

  it('skips GET requests, row-color updates, exports, and async /import-jobs uploads', () => {
    expect(resolveStatsDomainsForMutation('GET', '/applications/statistics')).toEqual([]);
    expect(resolveStatsDomainsForMutation('PATCH', '/applications/123/row-color')).toEqual([]);
    expect(resolveStatsDomainsForMutation('POST', '/applications/bulk-row-color')).toEqual([]);
    expect(resolveStatsDomainsForMutation('POST', '/import-jobs/upload')).toEqual([]);
    expect(resolveStatsDomainsForMutation('POST', '/applications/export-cybercontrol')).toEqual([]);
    expect(resolveStatsDomainsForMutation('POST', '/auth/login')).toEqual([]);
  });
});

describe('StatisticsInvalidationInterceptor', () => {
  it('invalidates targeted domains on 2xx mutations and skips excluded routes', async () => {
    const invalidate = jest.fn(() => Promise.resolve(undefined));
    const interceptor = new StatisticsInvalidationInterceptor({
      invalidate,
    } as unknown as StatisticsCacheService);

    const makeCtx = (method: string, url: string, statusCode = 200): ExecutionContext =>
      ({
        getType: () => 'http',
        switchToHttp: () => ({
          getRequest: () => ({ method, originalUrl: url }),
          getResponse: () => ({ statusCode }),
        }),
      }) as unknown as ExecutionContext;

    const next: CallHandler = { handle: () => of({ ok: true }) };

    await lastValueFrom(interceptor.intercept(makeCtx('POST', '/applications', 201), next));
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith(['applications'], { reason: 'mutation' });

    await lastValueFrom(interceptor.intercept(makeCtx('POST', '/import-jobs/upload', 201), next));
    await lastValueFrom(
      interceptor.intercept(makeCtx('PATCH', '/applications/123/row-color', 200), next),
    );
    expect(invalidate).toHaveBeenCalledTimes(1);
  });
});

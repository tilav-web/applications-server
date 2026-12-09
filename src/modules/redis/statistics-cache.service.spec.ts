import type { RedisService } from './redis.service';
import { StatisticsCacheService, type StatsInvalidatedEvent } from './statistics-cache.service';

function createMockRedisService() {
  const store = new Map<string, string>();
  const published: Array<{ channel: string; message: string }> = [];

  const mock = {
    store,
    published,
    get: jest.fn((key: string) => Promise.resolve(store.get(key) ?? null)),
    set: jest.fn((key: string, value: string) => {
      store.set(key, value);
      return Promise.resolve('OK' as const);
    }),
    getJson: jest.fn(<T>(key: string): Promise<T | null> => {
      const raw = store.get(key);
      return Promise.resolve(raw ? (JSON.parse(raw) as T) : null);
    }),
    setJson: jest.fn((key: string, value: unknown) => {
      store.set(key, JSON.stringify(value));
      return Promise.resolve('OK' as const);
    }),
    publish: jest.fn((channel: string, message: string) => {
      published.push({ channel, message });
      return Promise.resolve(1);
    }),
    createSubscriber: jest.fn(() => null),
  };

  return mock;
}

describe('StatisticsCacheService', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('caches compute result in Redis and serves subsequent reads from cache (HIT)', async () => {
    const redis = createMockRedisService();
    const service = new StatisticsCacheService(redis as unknown as RedisService);

    const compute = jest.fn(() => Promise.resolve({ total: 42 }));

    const first = await service.getOrCompute({
      domains: ['applications'],
      endpoint: 'apps-statistics',
      scopeKey: 'all',
      params: { period: 'month' },
      compute,
    });
    const second = await service.getOrCompute({
      domains: ['applications'],
      endpoint: 'apps-statistics',
      scopeKey: 'all',
      params: { period: 'month' },
      compute,
    });

    expect(first).toEqual({ total: 42 });
    expect(second).toEqual({ total: 42 });
    expect(compute).toHaveBeenCalledTimes(1);

    await service.onModuleDestroy();
  });

  it('deduplicates concurrent cache misses with single-flight protection (10 requests -> 1 DB compute)', async () => {
    const redis = createMockRedisService();
    const service = new StatisticsCacheService(redis as unknown as RedisService);

    let resolveCompute!: (v: { total: number }) => void;
    const compute = jest.fn(
      () =>
        new Promise<{ total: number }>((resolve) => {
          resolveCompute = resolve;
        }),
    );

    const pending = Array.from({ length: 10 }, () =>
      service.getOrCompute({
        domains: ['applications'],
        endpoint: 'apps-statistics',
        scopeKey: 'all',
        params: { period: 'month' },
        compute,
      }),
    );

    // Yield microtasks so all 10 calls pass Redis getVersion/getJson and join single-flight
    await new Promise((r) => setTimeout(r, 15));
    expect(compute).toHaveBeenCalledTimes(1);

    resolveCompute({ total: 999 });
    const results = await Promise.all(pending);
    expect(results).toHaveLength(10);
    for (const r of results) {
      expect(r).toEqual({ total: 999 });
    }

    await service.onModuleDestroy();
  });

  it('invalidates only targeted domains immediately while keeping other domains cached', async () => {
    const redis = createMockRedisService();
    const service = new StatisticsCacheService(redis as unknown as RedisService);
    service.setCoalesceMsForTest(0);

    let appSeq = 0;
    let dcSeq = 0;
    const computeApps = jest.fn(() => Promise.resolve({ v: ++appSeq }));
    const computeDc = jest.fn(() => Promise.resolve({ v: ++dcSeq }));

    expect(
      await service.getOrCompute({
        domains: ['applications'],
        endpoint: 'apps-statistics',
        scopeKey: 'all',
        params: { period: 'month' },
        compute: computeApps,
      }),
    ).toEqual({ v: 1 });
    expect(
      await service.getOrCompute({
        domains: ['detected_crimes'],
        endpoint: 'dc-map-stats',
        scopeKey: 'all',
        params: { period: 'month' },
        compute: computeDc,
      }),
    ).toEqual({ v: 1 });

    // Invalidate ONLY applications
    await service.invalidate(['applications']);

    expect(
      await service.getOrCompute({
        domains: ['applications'],
        endpoint: 'apps-statistics',
        scopeKey: 'all',
        params: { period: 'month' },
        compute: computeApps,
      }),
    ).toEqual({ v: 2 });
    // detected_crimes remains a cache HIT
    expect(
      await service.getOrCompute({
        domains: ['detected_crimes'],
        endpoint: 'dc-map-stats',
        scopeKey: 'all',
        params: { period: 'month' },
        compute: computeDc,
      }),
    ).toEqual({ v: 1 });
    expect(computeApps).toHaveBeenCalledTimes(2);
    expect(computeDc).toHaveBeenCalledTimes(1);

    await service.onModuleDestroy();
  });

  it('coalesces rapid invalidations into a single SSE/PubSub event and prioritizes excel_import reason', async () => {
    jest.useFakeTimers();
    const redis = createMockRedisService();
    const service = new StatisticsCacheService(redis as unknown as RedisService);
    service.setCoalesceMsForTest(1200);

    const events: StatsInvalidatedEvent[] = [];
    service.onStatsInvalidated((ev) => events.push(ev));

    await service.invalidate(['applications'], { reason: 'mutation' });
    await service.invalidate(['criminal_cases'], { reason: 'excel_import' });
    await service.invalidate(['applications'], { reason: 'mutation' });

    expect(events).toHaveLength(0);

    await jest.advanceTimersByTimeAsync(1200);

    expect(events).toHaveLength(1);
    expect(events[0].domains).toEqual(['applications', 'criminal_cases']);
    expect(events[0].reason).toBe('excel_import');
    expect(redis.published).toHaveLength(1);

    await service.onModuleDestroy();
  });

  it('isolates RBAC district scopes cleanly and normalizes district ordering', () => {
    const redis = createMockRedisService();
    const service = new StatisticsCacheService(redis as unknown as RedisService);

    expect(service.buildScopeKey(null)).toBe('all');
    expect(service.buildScopeKey([])).toBe('none');

    const k1 = service.buildScopeKey(['d-2', 'd-1']);
    const k2 = service.buildScopeKey(['d-1', 'd-2', 'd-1']);
    const k3 = service.buildScopeKey(['d-3']);

    expect(k1).toBe(k2);
    expect(k1).not.toBe(k3);
    expect(k1).not.toBe('all');
  });

  it('gracefully falls back to direct compute when Redis is disconnected', async () => {
    const offlineRedis = {
      get: jest.fn(() => Promise.resolve(null)),
      set: jest.fn(() => Promise.resolve(null)),
      getJson: jest.fn(() => Promise.resolve(null)),
      setJson: jest.fn(() => Promise.resolve(null)),
      publish: jest.fn(() => Promise.resolve(0)),
      createSubscriber: jest.fn(() => null),
    };
    const service = new StatisticsCacheService(offlineRedis as unknown as RedisService);

    const compute = jest.fn(() => Promise.resolve({ ok: true }));
    const res = await service.getOrCompute({
      domains: ['applications'],
      endpoint: 'apps-statistics',
      scopeKey: 'all',
      params: { period: 'today' },
      compute,
    });

    expect(res).toEqual({ ok: true });
    expect(compute).toHaveBeenCalledTimes(1);

    await service.onModuleDestroy();
  });
});

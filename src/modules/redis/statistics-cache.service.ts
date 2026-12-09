import * as crypto from 'node:crypto';

import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type Redis from 'ioredis';

import { RedisService } from './redis.service';

export type StatsDomain = 'applications' | 'criminal_cases' | 'detected_crimes';

export interface StatsInvalidatedEvent {
  type: 'stats_updated';
  domains: StatsDomain[];
  versions: Partial<Record<StatsDomain, number>>;
  reason: string;
  updated_at: string;
}

export interface StatsCacheLookupOptions<T> {
  domains: StatsDomain[];
  endpoint: string;
  scopeKey: string;
  params: Record<string, unknown>;
  /** Non-custom davrlar uchun kun almashinuvi (UTC+5) kalitga qo'shiladi */
  includeDayBucket?: boolean;
  ttlSeconds?: number;
  compute: () => Promise<T>;
}

interface PubSubEnvelope {
  senderId: string;
  event: StatsInvalidatedEvent;
}

type StatsInvalidatedListener = (event: StatsInvalidatedEvent) => void;

const VERSION_KEY_PREFIX = 'stats:ver:';
const DATA_KEY_PREFIX = 'stats:data:';
const PUBSUB_CHANNEL = 'stats:events';
const VERSION_TTL_SECONDS = 7 * 24 * 3600; // 7 kun (data TTL 5 daqiqa bo'lgani uchun xavfsiz)
const DEFAULT_CACHE_TTL_SECONDS = 300; // 5 daqiqa
const MAX_CACHED_PAYLOAD_BYTES = 2 * 1024 * 1024; // 2 MB
const DEFAULT_COALESCE_MS = 1200;
const TASHKENT_OFFSET_MS = 5 * 60 * 60 * 1000;

function stableSerialize(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableSerialize(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableSerialize(v)}`).join(',')}}`;
}

function shortHash(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex').slice(0, 16);
}

/**
 * Dashboard va hisobot statistikasi uchun Redis versiyali kesh,
 * Single-Flight (stampede himoyasi) va 1200ms coalesced real-time xabarnoma xizmati.
 */
@Injectable()
export class StatisticsCacheService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(StatisticsCacheService.name);
  private readonly instanceId = crypto.randomUUID();
  private readonly localVersions = new Map<StatsDomain, number>();
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private readonly listeners = new Set<StatsInvalidatedListener>();

  private subscriber: Redis | null = null;
  private pendingBroadcastDomains = new Set<StatsDomain>();
  private pendingReason = 'mutation';
  private broadcastTimer: NodeJS.Timeout | null = null;
  private coalesceMs = DEFAULT_COALESCE_MS;

  constructor(private readonly redisService: RedisService) {}

  onModuleInit(): void {
    this.initSubscriber();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.broadcastTimer) {
      clearTimeout(this.broadcastTimer);
      this.broadcastTimer = null;
    }
    this.pendingBroadcastDomains.clear();
    this.inFlight.clear();
    this.listeners.clear();

    if (this.subscriber) {
      const sub = this.subscriber;
      this.subscriber = null;
      try {
        await sub.unsubscribe(PUBSUB_CHANNEL).catch(() => undefined);
        await sub.quit().catch(() => undefined);
      } catch {
        // ignore shutdown errors
      }
    }
  }

  /** Unit testlar uchun coalescing oynasini sozlash */
  setCoalesceMsForTest(ms: number): void {
    this.coalesceMs = Math.max(0, ms);
  }

  private initSubscriber(): void {
    const sub = this.redisService.createSubscriber();
    if (!sub) return;

    this.subscriber = sub;
    sub.on('error', (err: Error) => {
      this.logger.warn(`Stats Pub/Sub subscriber xatosi: ${err.message}`);
    });
    sub.on('message', (channel: string, raw: string) => {
      if (channel !== PUBSUB_CHANNEL) return;
      try {
        const envelope = JSON.parse(raw) as PubSubEnvelope;
        if (!envelope || envelope.senderId === this.instanceId || !envelope.event) {
          return;
        }
        // Boshqa replikadan kelgan versiyalarni lokal xotira bilan sinxronlaymiz
        for (const [domain, ver] of Object.entries(envelope.event.versions || {})) {
          if (typeof ver === 'number' && Number.isFinite(ver)) {
            const d = domain as StatsDomain;
            const prev = this.localVersions.get(d) ?? 0;
            if (ver > prev) {
              this.localVersions.set(d, ver);
            }
          }
        }
        this.emitToLocalListeners(envelope.event);
      } catch {
        // ignore malformed pubsub frame
      }
    });

    sub
      .connect()
      .then(() => sub.subscribe(PUBSUB_CHANNEL))
      .catch((err: Error) => {
        this.logger.warn(`Stats Pub/Sub ulanish ogohlantirishi: ${err.message}`);
      });
  }

  /**
   * Foydalanuvchining ruxsat etilgan tumanlar doirasi asosida xavfsiz kesh scope kaliti.
   * - null (viloyat/admin/boss) -> 'all' (hamma adminlar bitta keshni bo'lishadi)
   * - [] -> 'none'
   * - [...ids] -> tartiblangan tuman ID lari xeshi (bir tuman xodimlari bitta keshni bo'lishadi)
   */
  buildScopeKey(assignedDistrictIds: string[] | null): string {
    if (assignedDistrictIds === null) return 'all';
    if (assignedDistrictIds.length === 0) return 'none';
    const normalized = Array.from(new Set(assignedDistrictIds)).sort().join(',');
    return shortHash(normalized);
  }

  private getTashkentDateKey(): string {
    return new Date(Date.now() + TASHKENT_OFFSET_MS).toISOString().slice(0, 10);
  }

  async getVersion(domain: StatsDomain): Promise<number> {
    const key = `${VERSION_KEY_PREFIX}${domain}`;
    const raw = await this.redisService.get(key);
    const local = this.localVersions.get(domain) ?? 0;

    if (raw) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed > 0) {
        const best = Math.max(parsed, local);
        this.localVersions.set(domain, best);
        return best;
      }
    }

    const seeded = local > 0 ? local : Date.now();
    this.localVersions.set(domain, seeded);
    await this.redisService.set(key, String(seeded), VERSION_TTL_SECONDS);
    return seeded;
  }

  async getOrCompute<T>(options: StatsCacheLookupOptions<T>): Promise<T> {
    const uniqueDomains = Array.from(new Set(options.domains)).sort();
    const versionParts = await Promise.all(
      uniqueDomains.map(async (d) => `${d[0]}${await this.getVersion(d)}`),
    );
    const dayBucket = options.includeDayBucket ? this.getTashkentDateKey() : 'static';
    const paramsHash = shortHash(stableSerialize(options.params));
    const cacheKey = `${DATA_KEY_PREFIX}${options.endpoint}:${versionParts.join('_')}:s${options.scopeKey}:d${dayBucket}:${paramsHash}`;

    // 1. Redis HIT tekshiruvi
    const cached = await this.redisService.getJson<T>(cacheKey);
    if (cached !== null) {
      return cached;
    }

    // 2. Single-Flight (stampede himoyasi): bir xil kalit hisoblanayotgan bo'lsa kutamiz
    const existing = this.inFlight.get(cacheKey);
    if (existing) {
      return existing as Promise<T>;
    }

    const ttlSeconds = options.ttlSeconds ?? DEFAULT_CACHE_TTL_SECONDS;
    const promise = (async () => {
      const result = await options.compute();
      try {
        const serialized = JSON.stringify(result);
        if (Buffer.byteLength(serialized, 'utf8') <= MAX_CACHED_PAYLOAD_BYTES) {
          await this.redisService.set(cacheKey, serialized, ttlSeconds);
        } else {
          this.logger.warn(
            `Stats kesh hajm limitidan oshdi (${options.endpoint}, >2MB), Redisga yozilmadi`,
          );
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Stats kesh yozishda xatolik (${options.endpoint}): ${msg}`);
      }
      return result;
    })();

    this.inFlight.set(cacheKey, promise);
    try {
      return await promise;
    } finally {
      this.inFlight.delete(cacheKey);
    }
  }

  /**
   * Ma'lumot o'zgarganda:
   * 1. Redis versiyasini DARHOL oshiradi (O(1) — eski kesh bir zumda yaroqsiz bo'ladi).
   * 2. SSE broadcastni 1200ms oynada birlashtiradi (storm/thundering herd oldini olish).
   */
  async invalidate(
    domains: StatsDomain[],
    options?: { reason?: string; immediateBroadcast?: boolean },
  ): Promise<void> {
    const uniqueDomains = Array.from(new Set(domains));
    if (uniqueDomains.length === 0) return;

    const nowMs = Date.now();
    await Promise.all(
      uniqueDomains.map(async (domain) => {
        const prev = this.localVersions.get(domain) ?? 0;
        const next = Math.max(prev + 1, nowMs);
        this.localVersions.set(domain, next);
        await this.redisService.set(
          `${VERSION_KEY_PREFIX}${domain}`,
          String(next),
          VERSION_TTL_SECONDS,
        );
      }),
    );

    for (const domain of uniqueDomains) {
      this.pendingBroadcastDomains.add(domain);
    }
    const reason = options?.reason || 'mutation';
    if (reason === 'excel_import' || this.pendingReason !== 'excel_import') {
      this.pendingReason = reason;
    }

    if (options?.immediateBroadcast || this.coalesceMs === 0) {
      if (this.broadcastTimer) {
        clearTimeout(this.broadcastTimer);
        this.broadcastTimer = null;
      }
      await this.flushPendingBroadcast();
      return;
    }

    if (!this.broadcastTimer) {
      this.broadcastTimer = setTimeout(() => {
        this.broadcastTimer = null;
        void this.flushPendingBroadcast();
      }, this.coalesceMs);
    }
  }

  onStatsInvalidated(listener: StatsInvalidatedListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private async flushPendingBroadcast(): Promise<void> {
    if (this.pendingBroadcastDomains.size === 0) return;

    const domains = Array.from(this.pendingBroadcastDomains).sort();
    const reason = this.pendingReason;
    this.pendingBroadcastDomains.clear();
    this.pendingReason = 'mutation';

    const versions: Partial<Record<StatsDomain, number>> = {};
    for (const d of domains) {
      const v = this.localVersions.get(d);
      if (v !== undefined) versions[d] = v;
    }

    const event: StatsInvalidatedEvent = {
      type: 'stats_updated',
      domains,
      versions,
      reason,
      updated_at: new Date().toISOString(),
    };

    this.emitToLocalListeners(event);

    const envelope: PubSubEnvelope = {
      senderId: this.instanceId,
      event,
    };
    await this.redisService.publish(PUBSUB_CHANNEL, JSON.stringify(envelope));
  }

  private emitToLocalListeners(event: StatsInvalidatedEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Stats listener xatosi: ${msg}`);
      }
    }
  }
}

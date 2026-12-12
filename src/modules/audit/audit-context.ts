import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

/** O'zgarish qaysi kanal orqali yuz berdi. */
export type AuditSource = 'HTTP' | 'IMPORT' | 'JOB' | 'SCRIPT' | 'SYSTEM';

/**
 * So'rov (yoki fon ish) doirasidagi audit konteksti: «kim, qayerdan, qaysi so'rov/ish bilan».
 * AsyncLocalStorage orqali TypeORM subscriber va fon servislarga uzatiladi.
 */
export interface AuditContext {
  user_id: string | null;
  username: string | null;
  role: string | null;
  ip: string | null;
  request_id: string;
  source: AuditSource;
}

const storage = new AsyncLocalStorage<AuditContext>();

const REQUEST_ID_RE = /^[A-Za-z0-9-]{8,64}$/;

export function sanitizeRequestId(raw: unknown): string | null {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return typeof v === 'string' && REQUEST_ID_RE.test(v.trim()) ? v.trim() : null;
}

export function generateRequestId(): string {
  return randomUUID();
}

export function getAuditContext(): AuditContext | undefined {
  return storage.getStore();
}

export function buildAuditContext(partial: Partial<AuditContext> = {}): AuditContext {
  return {
    user_id: partial.user_id ?? null,
    username: partial.username ?? null,
    role: partial.role ?? null,
    ip: partial.ip ?? null,
    request_id: partial.request_id ?? generateRequestId(),
    source: partial.source ?? 'HTTP',
  };
}

/** `fn` ni berilgan audit kontekstida ishga tushiradi (asinxron zanjir bo'ylab saqlanadi). */
export function runWithAuditContext<T>(partial: Partial<AuditContext>, fn: () => T): T {
  return storage.run(buildAuditContext(partial), fn);
}

/** Fon ish uchun yordamchi: ishni boshlagan foydalanuvchi nomidan IMPORT/JOB kontekstida bajaradi. */
export function runAsJob<T>(
  source: Exclude<AuditSource, 'HTTP'>,
  user: { sub?: string | null; username?: string | null; role?: string | null } | null | undefined,
  jobId: string | null | undefined,
  fn: () => T,
): T {
  return runWithAuditContext(
    {
      source,
      user_id: user?.sub ?? null,
      username: user?.username ?? null,
      role: user?.role ?? null,
      request_id: jobId ? String(jobId).slice(0, 64) : undefined,
    },
    fn,
  );
}

/** `server/scripts/*` uchun: butun skript SCRIPT manbasi bilan ishlaydi. */
export function runAsScript<T>(scriptName: string, fn: () => T): T {
  return runWithAuditContext(
    { source: 'SCRIPT', username: `script:${scriptName}`.slice(0, 120), role: 'SYSTEM' },
    fn,
  );
}

/**
 * Joriy kontekstdagi foydalanuvchi/request_id ni saqlagan holda manbani almashtiradi
 * (masalan, HTTP orqali ishga tushirilgan, lekin fonda ishlaydigan enrichment ishi -> JOB).
 */
export function runInheritingContext<T>(
  source: Exclude<AuditSource, 'HTTP'>,
  fn: () => T,
  overrides: Partial<AuditContext> = {},
): T {
  const current = storage.getStore();
  return runWithAuditContext({ ...(current ?? {}), ...overrides, source }, fn);
}

/** Rejalashtirilgan (cron/setInterval) vazifalar uchun SYSTEM konteksti. */
export function runAsSystem<T>(taskName: string, fn: () => T): T {
  return runWithAuditContext(
    { source: 'SYSTEM', username: taskName.slice(0, 120), role: 'SYSTEM' },
    fn,
  );
}

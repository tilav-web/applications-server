import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Observable, tap } from 'rxjs';

import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { AuditService } from './audit.service';
import {
  generateRequestId,
  getAuditContext,
  runWithAuditContext,
  sanitizeRequestId,
} from './audit-context';
import type { AuditSeverity } from './audit-log.entity';
import { isNoiseAuditEvent } from './audit-noise.util';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const SENSITIVE_KEYS = new Set([
  'password',
  'current_password',
  'new_password',
  'old_password',
  'confirm_password',
  'token',
  'bot_token',
  'telegram_bot_token',
  'access_token',
  'refresh_token',
  'agent_token',
  'secret',
  'hashed_refresh_token',
  'passport',
  'pinfl',
  'card_number',
  'receiver_card_number',
  'sender_card_number',
]);

function maskPhoneValue(v: string): string {
  const digits = v.replace(/\D/g, '');
  if (digits.length <= 4) return '****';
  return `${'*'.repeat(Math.max(digits.length - 4, 4))}${digits.slice(-4)}`;
}

export function sanitizePayload(input: unknown, depth = 0): Record<string, unknown> | null {
  if (!input || typeof input !== 'object' || Array.isArray(input) || depth > 2) {
    return null;
  }
  const out: Record<string, unknown> = {};
  const entries = Object.entries(input as Record<string, unknown>).slice(0, 25);
  for (const [k, v] of entries) {
    if (SENSITIVE_KEYS.has(k.toLowerCase())) {
      out[k] = '[REDACTED]';
    } else if (/phone/i.test(k) && typeof v === 'string' && v) {
      out[k] = maskPhoneValue(v);
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = sanitizePayload(v, depth + 1);
    } else if (Array.isArray(v)) {
      out[k] = `[Array(${v.length})]`;
    } else if (typeof v === 'string' && v.length > 200) {
      out[k] = `${v.slice(0, 200)}...`;
    } else {
      out[k] = v;
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

const ENTITY_KINDS: Array<{ prefix: string; type: string; label: string }> = [
  { prefix: '/applications', type: 'application', label: 'Ariza' },
  { prefix: '/citizens', type: 'citizen', label: 'Fuqaro' },
  { prefix: '/cards', type: 'card', label: 'Plastik karta' },
  { prefix: '/transfers', type: 'transfer', label: 'Pul o‘tkazmasi' },
  { prefix: '/users', type: 'user', label: 'Foydalanuvchi' },
  { prefix: '/documents', type: 'document', label: 'Rasmiy hujjat' },
  { prefix: '/regional-summaries', type: 'regional_summary', label: 'Viloyat svodkasi' },
  { prefix: '/templates', type: 'template', label: 'Shablon' },
  { prefix: '/files', type: 'file', label: 'Fayl' },
  { prefix: '/intelligence', type: 'intelligence', label: 'Dosye / Razvedka' },
  { prefix: '/audit', type: 'security', label: 'Audit / Xavfsizlik' },
  { prefix: '/agent', type: 'agent', label: 'AI Agent' },
  { prefix: '/criminal-cases', type: 'criminal_case', label: 'Jinoyat ishi' },
  { prefix: '/detected-crimes', type: 'detected_crime', label: 'Aniqlangan jinoyat' },
  { prefix: '/import-jobs', type: 'import_job', label: 'Excel import' },
  { prefix: '/notifications', type: 'notification', label: 'Bildirishnoma' },
  { prefix: '/crime-methods', type: 'crime_method', label: 'Jinoyat usuli' },
  { prefix: '/occupation-categories', type: 'occupation_category', label: 'Kasb toifasi' },
  { prefix: '/occupations', type: 'occupation', label: 'Kasb' },
  { prefix: '/extensions', type: 'extension', label: 'Kengaytma' },
  { prefix: '/analytical-report', type: 'analytical_report', label: 'Analitik hisobot' },
  { prefix: '/application-sources', type: 'application_source', label: 'Ariza manbasi' },
  { prefix: '/financial-flow', type: 'financial_flow', label: 'Moliyaviy oqim' },
  { prefix: '/districts', type: 'district', label: 'Tuman' },
  { prefix: '/regions', type: 'region', label: 'Viloyat' },
  { prefix: '/neighborhoods', type: 'neighborhood', label: 'Mahalla' },
  { prefix: '/crimes', type: 'crime', label: 'Jinoyat moddasi' },
  { prefix: '/banks', type: 'bank', label: 'Bank' },
  { prefix: '/payment-providers', type: 'payment_provider', label: 'To‘lov provayderi' },
  { prefix: '/application-statuses', type: 'application_status', label: 'Ariza statusi' },
  { prefix: '/awareness-statuses', type: 'awareness_status', label: 'Xabardorlik statusi' },
  { prefix: '/rejection-reasons', type: 'rejection_reason', label: 'Rad etish sababi' },
  { prefix: '/external-systems', type: 'external_system', label: 'Tashqi tizim' },
  { prefix: '/workplaces', type: 'workplace', label: 'Ish joyi' },
  { prefix: '/staff-activity', type: 'staff_activity', label: 'Hodimlar faoliyati' },
  { prefix: '/transfer-channels', type: 'transfer_channel', label: 'O‘tkazma kanali' },
  { prefix: '/watch-notes', type: 'watch_note', label: 'Eslatma' },
];

export function resolveEntityKind(path: string): { type: string; label: string } {
  for (const k of ENTITY_KINDS) {
    if (path === k.prefix || path.startsWith(`${k.prefix}/`) || path.startsWith(`${k.prefix}?`)) {
      return { type: k.type, label: k.label };
    }
  }
  return { type: 'system', label: 'Ma’lumot' };
}

const VIEW_DETAIL_RE =
  /^\/(applications|citizens|criminal-cases|detected-crimes)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i;

/** GET /applications/:id kabi yagona yozuv sahifasi bo'lsa VIEW_* ma'lumotini qaytaradi. */
export function matchViewDetail(
  method: string,
  path: string,
): { action: string; entity_type: string; entity_id: string; label: string } | null {
  if (method !== 'GET') return null;
  const m = VIEW_DETAIL_RE.exec(path);
  if (!m) return null;
  const kind = resolveEntityKind(`/${m[1]}`);
  return {
    action: `VIEW_${kind.type.toUpperCase()}`,
    entity_type: kind.type,
    entity_id: m[2],
    label: kind.label,
  };
}

/** Login javobidan hodim ID (auth.id) va rolini oladi: login paytida req.user hali yo'q. */
export function extractLoginActor(body: unknown): { id: string; role: string | null } | null {
  const user = (body as { user?: { id?: unknown; role?: unknown } } | null)?.user;
  if (!user || typeof user.id !== 'string') return null;
  return { id: user.id, role: typeof user.role === 'string' ? user.role : null };
}

/** Javob tanasidan yaratilgan yozuv ID si va raqamini (ariza/ish raqami) ajratadi. */
export function extractCreatedRecord(body: unknown): { id: string | null; number: string | null } {
  if (!body || typeof body !== 'object') return { id: null, number: null };
  const root = body as Record<string, unknown>;
  const candidates: Array<Record<string, unknown>> = [root];
  if (root.data && typeof root.data === 'object' && !Array.isArray(root.data)) {
    candidates.push(root.data as Record<string, unknown>);
  }
  let id: string | null = null;
  let number: string | null = null;
  for (const c of candidates) {
    if (!id && typeof c.id === 'string' && c.id) id = c.id;
    if (!number) {
      for (const k of ['application_number', 'case_number', 'ji_number']) {
        const v = c[k];
        if (typeof v === 'string' && v.trim()) {
          number = v.trim();
          break;
        }
      }
    }
  }
  return { id, number };
}

export function classifyAuditEvent(
  method: string,
  path: string,
  statusCode: number,
  username: string | null,
  err?: unknown,
): {
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  summary: string;
  severity: AuditSeverity;
  shouldAudit: boolean;
} {
  const isError = statusCode >= 400;
  if (isNoiseAuditEvent(method, path, statusCode, err)) {
    return {
      action: 'API_REQUEST',
      entity_type: null,
      entity_id: null,
      summary: '',
      severity: 'INFO',
      shouldAudit: false,
    };
  }
  // Fabula matni (shaxsiy ma'lumot) yuboriladi va hech narsa o'zgarmaydi: jurnalga yozilmaydi
  if (/\/applications\/extract-damage\/?$/i.test(path)) {
    return {
      action: 'API_REQUEST',
      entity_type: null,
      entity_id: null,
      summary: '',
      severity: 'INFO',
      shouldAudit: false,
    };
  }
  if (path.includes('/auth/agent-token') && !isError) {
    return {
      action: 'AGENT_TOKEN_ISSUED',
      entity_type: 'auth',
      entity_id: null,
      summary: 'AI agent tokeni berildi',
      severity: 'INFO',
      shouldAudit: true,
    };
  }
  const uuidMatch = path.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  const entityId = uuidMatch ? uuidMatch[0] : null;

  // Auth hodisalari
  if (path.includes('/auth/login')) {
    return {
      action: isError ? 'LOGIN_FAILED' : 'LOGIN_SUCCESS',
      entity_type: 'auth',
      entity_id: null,
      summary: isError
        ? `Tizimga kirish muvaffaqiyatsiz (${username || 'noma’lum'})`
        : `Tizimga muvaffaqiyatli kirdi`,
      severity: isError ? 'WARNING' : 'INFO',
      shouldAudit: true,
    };
  }
  if (path.includes('/auth/logout')) {
    return {
      action: 'LOGOUT',
      entity_type: 'auth',
      entity_id: null,
      summary: 'Tizimdan chiqdi',
      severity: 'INFO',
      shouldAudit: true,
    };
  }
  if (path.includes('/auth/me') || path.includes('/auth/profile')) {
    if (MUTATING_METHODS.has(method)) {
      return {
        action: 'PROFILE_UPDATE',
        entity_type: 'auth',
        entity_id: null,
        summary: 'Shaxsiy profil / parol ma’lumotlarini yangiladi',
        severity: 'WARNING',
        shouldAudit: true,
      };
    }
  }

  // Bo'limni aniqlash
  const kind = resolveEntityKind(path);
  const entityType: string | null = kind.type;
  const entityLabelUz = kind.label;

  // ONLYOFFICE callback (JWT yo'q): RegionalSummariesService muharrir bilan o'zi yozadi
  if (!isError && method === 'POST' && /^\/regional-summaries\/[^/]+\/callback\/?$/.test(path)) {
    return {
      action: 'API_REQUEST',
      entity_type: entityType,
      entity_id: entityId,
      summary: '',
      severity: 'INFO',
      shouldAudit: false,
    };
  }

  // Eksportlar
  if (path.includes('/export')) {
    const isDocx = path.includes('docx');
    return {
      action: isDocx ? 'EXPORT_DOCX' : 'EXPORT_EXCEL',
      entity_type: entityType,
      entity_id: entityId,
      summary: `${entityLabelUz} ma’lumotlarini ${isDocx ? 'Word' : 'Excel'} ga eksport qildi`,
      severity: 'INFO',
      shouldAudit: true,
    };
  }

  // AI Agent read-only so'rovlari
  if (path.startsWith('/agent/') && method === 'GET' && !isError) {
    return {
      action: 'AI_AGENT_QUERY',
      entity_type: 'agent',
      entity_id: entityId,
      summary: `AI Agent orqali ma’lumot so‘radi (${path})`,
      severity: 'INFO',
      shouldAudit: true,
    };
  }

  // Dosye ko'rish / fayl yuklab olish
  if (path.includes('/dossier/') && method === 'GET') {
    return {
      action: 'VIEW_DOSSIER',
      entity_type: entityType,
      entity_id: entityId,
      summary: `360° Dosyeni ko‘rdi`,
      severity: 'INFO',
      shouldAudit: true,
    };
  }
  if (
    (path.includes('/files/download') || /\/documents\/[^/]+\/file/.test(path)) &&
    method === 'GET'
  ) {
    return {
      action: 'DOWNLOAD_FILE',
      entity_type: entityType,
      entity_id: entityId,
      summary: `${entityLabelUz} faylini yuklab oldi`,
      severity: 'INFO',
      shouldAudit: true,
    };
  }

  // Xavfsizlik xatolari (401, 403, 429)
  if (statusCode === 401 || statusCode === 403 || statusCode === 429) {
    return {
      action: statusCode === 429 ? 'RATE_LIMIT_BLOCKED' : 'ACCESS_DENIED',
      entity_type: entityType,
      entity_id: entityId,
      summary:
        statusCode === 429
          ? `So‘rovlar limiti oshib ketdi (${path})`
          : `Ruxsatsiz kirish urinishi (${statusCode}: ${method} ${path})`,
      severity: statusCode === 403 ? 'CRITICAL' : 'WARNING',
      shouldAudit: true,
    };
  }

  // O'zgartiruvchi CRUD amallar
  if (MUTATING_METHODS.has(method)) {
    // Audit settings/block-ip o'zining maxsus audit logini yozadi — dublikat qilmaymiz
    if (path.startsWith('/audit/')) {
      return {
        action: 'AUDIT_ACTION',
        entity_type: 'security',
        entity_id: entityId,
        summary: '',
        severity: 'INFO',
        shouldAudit: false,
      };
    }

    if (method === 'POST') {
      return {
        action: 'CREATE',
        entity_type: entityType,
        entity_id: entityId,
        summary: `Yangi ${entityLabelUz.toLowerCase()} yaratdi`,
        severity: entityType === 'user' ? 'WARNING' : 'INFO',
        shouldAudit: true,
      };
    }
    if (method === 'PATCH' || method === 'PUT') {
      return {
        action: 'UPDATE',
        entity_type: entityType,
        entity_id: entityId,
        summary: `${entityLabelUz} ma’lumotlarini tahrirladi`,
        severity: entityType === 'user' ? 'WARNING' : 'INFO',
        shouldAudit: true,
      };
    }
    if (method === 'DELETE') {
      return {
        action: 'DELETE',
        entity_type: entityType,
        entity_id: entityId,
        summary: `${entityLabelUz} yozuvini o‘chirdi`,
        severity: entityType === 'user' || entityType === 'application' ? 'CRITICAL' : 'WARNING',
        shouldAudit: true,
      };
    }
  }

  return {
    action: 'API_REQUEST',
    entity_type: entityType,
    entity_id: entityId,
    summary: `${method} ${path}`,
    severity: 'INFO',
    shouldAudit: false,
  };
}

type AuditedRequest = Request & {
  user?: JwtAccessPayload;
  __auditLogged?: boolean;
  request_id?: string;
};

@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(private readonly auditService: AuditService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }

    const req = context.switchToHttp().getRequest<AuditedRequest>();
    const res = context.switchToHttp().getResponse<Response>();

    const method = req.method?.toUpperCase() || 'GET';
    const rawPath = req.path || req.originalUrl?.split('?')[0] || '/';
    if (rawPath.includes('/events/stream')) {
      return next.handle();
    }
    const ip = (req.ip || req.socket?.remoteAddress || 'unknown').replace(/^::ffff:/, '');
    const userAgent =
      typeof req.headers?.['user-agent'] === 'string' ? req.headers['user-agent'] : null;
    const startedAt = Date.now();

    const existing = getAuditContext();
    const requestId =
      existing?.request_id ??
      req.request_id ??
      sanitizeRequestId(req.headers?.['x-request-id']) ??
      generateRequestId();
    req.request_id = requestId;

    const handle = (): Observable<unknown> =>
      next.handle().pipe(
        tap({
          next: (body: unknown) => {
            const statusCode = res.statusCode || 200;
            void this.auditService.recordTraffic(ip, method, rawPath, statusCode);

            const username = this.resolveUsername(req);
            const classified = classifyAuditEvent(method, rawPath, statusCode, username);

            let entityId = classified.entity_id;
            let summary = classified.summary;
            if (classified.shouldAudit && classified.action !== 'API_REQUEST') {
              const created = extractCreatedRecord(body);
              if (classified.action === 'CREATE' && !entityId && created.id) {
                entityId = created.id;
              }
              if (
                created.number &&
                (classified.action === 'CREATE' || classified.action === 'UPDATE')
              ) {
                summary = `${summary} (№ ${created.number})`;
              }
            }

            if (classified.shouldAudit) {
              const loginActor =
                classified.action === 'LOGIN_SUCCESS' ? extractLoginActor(body) : null;
              const dispatch = (): void =>
                void this.auditService.log({
                  user_id: req.user?.sub ?? loginActor?.id ?? null,
                  username,
                  role: req.user?.role ?? loginActor?.role ?? null,
                  action: classified.action,
                  entity_type: classified.entity_type,
                  entity_id: entityId,
                  summary,
                  details: MUTATING_METHODS.has(method) ? sanitizePayload(req.body) : null,
                  method,
                  path: rawPath,
                  ip,
                  user_agent: userAgent,
                  status_code: statusCode,
                  is_success: true,
                  severity: classified.severity,
                  duration_ms: Date.now() - startedAt,
                  request_id: requestId,
                });
              if (classified.action === 'AGENT_TOKEN_ISSUED') {
                // soatiga 1 marta; Redis ishlamasa baribir yoziladi
                void this.auditService
                  .shouldLogAgentToken(req.user?.sub ?? req.user?.username ?? 'anon')
                  .then((ok) => {
                    if (ok) dispatch();
                  });
              } else {
                dispatch();
              }
              return;
            }

            // Yagona yozuv sahifasini ko'rish (VIEW_*): foydalanuvchi+yozuv bo'yicha 10 daqiqada 1 marta
            const view = statusCode < 400 ? matchViewDetail(method, rawPath) : null;
            if (view && req.user?.sub) {
              const created = extractCreatedRecord(body);
              void this.logView(
                req,
                view,
                ip,
                userAgent,
                statusCode,
                Date.now() - startedAt,
                requestId,
                created.number,
              );
            }
          },
          error: (err: { status?: number; getStatus?: () => number; message?: string }) => {
            const statusCode =
              typeof err?.getStatus === 'function' ? err.getStatus() : err?.status || 500;
            void this.auditService.recordTraffic(ip, method, rawPath, statusCode);

            const username = this.resolveUsername(req);
            const classified = classifyAuditEvent(method, rawPath, statusCode, username, err);
            if (classified.shouldAudit) {
              req.__auditLogged = true;
              void this.auditService.log({
                user_id: req.user?.sub ?? null,
                username,
                role: req.user?.role ?? null,
                action: classified.action,
                entity_type: classified.entity_type,
                entity_id: classified.entity_id,
                summary: classified.summary,
                details: {
                  error: err?.message || 'Xatolik',
                  ...(MUTATING_METHODS.has(method) ? sanitizePayload(req.body) || {} : {}),
                },
                method,
                path: rawPath,
                ip,
                user_agent: userAgent,
                status_code: statusCode,
                is_success: false,
                severity: classified.severity,
                duration_ms: Date.now() - startedAt,
                request_id: requestId,
              });
            } else if (isNoiseAuditEvent(method, rawPath, statusCode, err)) {
              // shovqin: trafik statistikasi yozildi, audit jurnali yozilmaydi
              req.__auditLogged = true;
            }
          },
        }),
      );

    // Handler (va undagi TypeORM subscriber) shu kontekstda ishlashi uchun subscribe paytida ALS ochiladi
    return new Observable((subscriber) =>
      runWithAuditContext(
        {
          source: 'HTTP',
          request_id: requestId,
          ip,
          user_id: req.user?.sub ?? null,
          username: req.user?.username ?? null,
          role: req.user?.role ?? null,
        },
        () => handle().subscribe(subscriber),
      ),
    );
  }

  private resolveUsername(req: AuditedRequest): string | null {
    const bodyUsername =
      req.body && typeof (req.body as Record<string, unknown>).username === 'string'
        ? ((req.body as Record<string, unknown>).username as string)
        : null;
    return req.user?.username ?? bodyUsername;
  }

  private async logView(
    req: AuditedRequest,
    view: { action: string; entity_type: string; entity_id: string; label: string },
    ip: string,
    userAgent: string | null,
    statusCode: number,
    durationMs: number,
    requestId: string,
    recordNumber: string | null,
  ): Promise<void> {
    const first = await this.auditService.shouldLogView(
      req.user?.sub ?? '',
      view.entity_type,
      view.entity_id,
    );
    if (!first) return;
    await this.auditService.log({
      user_id: req.user?.sub ?? null,
      username: req.user?.username ?? null,
      role: req.user?.role ?? null,
      action: view.action,
      entity_type: view.entity_type,
      entity_id: view.entity_id,
      summary: `${view.label} ma’lumotlarini ko‘rdi${recordNumber ? ` (№ ${recordNumber})` : ''}`,
      details: null,
      method: 'GET',
      path: req.path || req.originalUrl?.split('?')[0] || '/',
      ip,
      user_agent: userAgent,
      status_code: statusCode,
      is_success: true,
      severity: 'INFO',
      duration_ms: durationMs,
      request_id: requestId,
    });
  }
}

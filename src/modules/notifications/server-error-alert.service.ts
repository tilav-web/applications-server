import { HttpException, Injectable, Logger, OnModuleDestroy, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';

import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { TelegramBotService } from './telegram-bot.service';

/**
 * Kod darajasida biriktirilgan texnik nazorat (server xatoliklari) Telegram chat ID lari.
 * Bu ro'yxat `users.telegram_chat_id` jadvaliga UMUMAN bog'lanmagan — shuning uchun:
 * 1. Ushbu chatlarga faqat server xatoliklari boradi (oddiy hodim bildirishnomalari bormaydi).
 * 2. Foydalanuvchi keyinchalik tizimda hodim sifatida shu Telegram ID bilan ro'yxatdan o'tsa ham
 *    hech qanday konflikt yuz bermaydi.
 */
const DEFAULT_SERVER_ERROR_CHAT_IDS = ['5281539071'] as const;

const MAX_TELEGRAM_MESSAGE_LEN = 4000;
const TASHKENT_OFFSET_MS = 5 * 60 * 60 * 1000;
const DEFAULT_DEDUP_WINDOW_MS = 20_000;
const MAX_TRACKED_SIGNATURES = 200;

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
  // Murojaat matni (shaxsiy ma'lumot)
  'text',
  'description',
]);

export interface HttpServerErrorPayload {
  exception: unknown;
  statusCode: number;
  req: Request & { user?: JwtAccessPayload };
}

export interface BackgroundServerErrorPayload {
  source: string;
  error: unknown;
  context?: Record<string, unknown>;
}

interface DedupEntry {
  suppressedCount: number;
  timer: NodeJS.Timeout;
  summaryHeader: string;
}

interface PgLikeDriverError {
  code?: string;
  constraint?: string;
  table?: string;
  column?: string;
  detail?: string;
  routine?: string;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function truncate(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, Math.max(0, maxLen - 1))}…`;
}

function formatTashkentTimestamp(date = new Date()): string {
  return new Date(date.getTime() + TASHKENT_OFFSET_MS).toISOString().replace('T', ' ').slice(0, 19);
}

function sanitizeObject(input: unknown, depth = 0): unknown {
  if (input === null || input === undefined) return input;
  if (typeof input === 'string') return truncate(input, 160);
  if (typeof input !== 'object') return input;
  if (depth > 2) return '[Object]';
  if (Array.isArray(input)) {
    return input.length > 5
      ? `[Array(${input.length})]`
      : input.map((v) => sanitizeObject(v, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>).slice(0, 18)) {
    if (SENSITIVE_KEYS.has(k.toLowerCase())) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = sanitizeObject(v, depth + 1);
    }
  }
  return out;
}

function extractErrorDetails(exception: unknown): {
  name: string;
  message: string;
  stackLines: string;
  pgInfo: string[];
} {
  let name = 'UnknownError';
  let message =
    typeof exception === 'string'
      ? exception
      : typeof exception === 'number' || typeof exception === 'boolean'
        ? String(exception)
        : 'Noma’lum server xatosi';
  let stack = '';
  const pgInfo: string[] = [];

  if (exception instanceof HttpException) {
    name = exception.name || 'HttpException';
    const resp = exception.getResponse();
    if (typeof resp === 'string') {
      message = resp;
    } else if (resp && typeof resp === 'object') {
      const m = (resp as { message?: unknown }).message;
      if (Array.isArray(m)) {
        message = m.map(String).join('; ');
      } else if (typeof m === 'string') {
        message = m;
      } else {
        message = exception.message;
      }
    }
    stack = exception.stack || '';
  } else if (exception instanceof Error) {
    name = exception.name || 'Error';
    message = exception.message || name;
    stack = exception.stack || '';
  } else if (exception && typeof exception === 'object') {
    const obj = exception as Record<string, unknown>;
    if (typeof obj.name === 'string') name = obj.name;
    if (typeof obj.message === 'string') message = obj.message;
    if (typeof obj.stack === 'string') stack = obj.stack;
  }

  // TypeORM QueryFailedError / PostgreSQL driverError tafsilotlari
  if (exception && typeof exception === 'object') {
    const qErr = exception as {
      driverError?: PgLikeDriverError;
      code?: string;
      constraint?: string;
      table?: string;
      column?: string;
      detail?: string;
      query?: string;
    };
    const drv: PgLikeDriverError = qErr.driverError || qErr;
    if (drv.code) pgInfo.push(`PG Code: <code>${escapeHtml(String(drv.code))}</code>`);
    if (drv.constraint)
      pgInfo.push(`Constraint: <code>${escapeHtml(String(drv.constraint))}</code>`);
    if (drv.table) pgInfo.push(`Table: <code>${escapeHtml(String(drv.table))}</code>`);
    if (drv.column) pgInfo.push(`Column: <code>${escapeHtml(String(drv.column))}</code>`);
    if (drv.detail)
      pgInfo.push(`Detail: <code>${escapeHtml(truncate(String(drv.detail), 260))}</code>`);
    if (typeof qErr.query === 'string' && qErr.query.trim()) {
      pgInfo.push(
        `SQL: <code>${escapeHtml(truncate(qErr.query.replace(/\s+/g, ' ').trim(), 280))}</code>`,
      );
    }
  }

  const stackLines = stack
    ? stack
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .slice(0, 10)
        .join('\n')
    : '';

  return { name, message, stackLines, pgInfo };
}

@Injectable()
export class ServerErrorAlertService implements OnModuleDestroy {
  private readonly logger = new Logger(ServerErrorAlertService.name);
  private readonly dedupMap = new Map<string, DedupEntry>();
  private dedupWindowMs = DEFAULT_DEDUP_WINDOW_MS;

  constructor(
    private readonly telegramBotService: TelegramBotService,
    @Optional()
    private readonly configService?: ConfigService,
  ) {}

  onModuleDestroy(): void {
    for (const entry of this.dedupMap.values()) {
      clearTimeout(entry.timer);
    }
    this.dedupMap.clear();
  }

  /** Unit testlar uchun dedup oynasini sozlash */
  setDedupWindowMsForTest(ms: number): void {
    this.dedupWindowMs = Math.max(0, ms);
  }

  getRecipientChatIds(): string[] {
    const ids = new Set<string>(DEFAULT_SERVER_ERROR_CHAT_IDS);
    const rawEnv =
      this.configService?.get<string>('TELEGRAM_SERVER_ERROR_CHAT_IDS') ||
      process.env.TELEGRAM_SERVER_ERROR_CHAT_IDS ||
      '';
    for (const part of rawEnv.split(',')) {
      const clean = part.trim();
      if (/^-?\d+$/.test(clean)) {
        ids.add(clean);
      }
    }
    return Array.from(ids);
  }

  notifyHttpError(payload: HttpServerErrorPayload): void {
    if (payload.statusCode < 500) {
      return;
    }

    try {
      const { exception, statusCode, req } = payload;
      const method = (req.method || 'GET').toUpperCase();
      const rawUrl = req.originalUrl || req.url || '/';
      const cleanPath = rawUrl.split('?')[0];
      const ip = (req.ip || req.socket?.remoteAddress || 'unknown').replace(/^::ffff:/, '');
      const username = req.user?.username || 'anonymous';
      const role = req.user?.role || 'GUEST';

      const { name, message, stackLines, pgInfo } = extractErrorDetails(exception);
      const normPath = cleanPath.replace(
        /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
        ':id',
      );
      const signature = `http:${statusCode}:${method}:${normPath}:${name}:${message.slice(0, 120)}`;
      const summaryHeader = `HTTP ${statusCode} ${method} ${normPath} (${name})`;

      if (this.shouldSuppressDuplicate(signature, summaryHeader)) {
        return;
      }

      const lines: string[] = [
        `🚨 <b>SERVER XATOLIGI (HTTP ${statusCode})</b>`,
        `🕒 <b>Vaqt:</b> <code>${formatTashkentTimestamp()}</code> (UZT)`,
        `🌐 <b>So‘rov:</b> <code>${escapeHtml(method)} ${escapeHtml(truncate(rawUrl, 240))}</code>`,
        `👤 <b>Foydalanuvchi:</b> <code>@${escapeHtml(username)}</code> (${escapeHtml(role)}) • IP: <code>${escapeHtml(ip)}</code>`,
        `💥 <b>Xato turi:</b> <code>${escapeHtml(name)}</code>`,
        `📝 <b>Xabar:</b> ${escapeHtml(truncate(message, 600))}`,
      ];

      if (pgInfo.length > 0) {
        lines.push(`🗄 <b>DB tafsiloti:</b>\n${pgInfo.join('\n')}`);
      }

      const hasQuery = req.query && Object.keys(req.query).length > 0;
      if (hasQuery) {
        const qStr = truncate(JSON.stringify(sanitizeObject(req.query)), 350);
        lines.push(`🔎 <b>Query:</b> <code>${escapeHtml(qStr)}</code>`);
      }

      const rawBody: unknown = req.body;
      const hasBody =
        rawBody !== null &&
        rawBody !== undefined &&
        typeof rawBody === 'object' &&
        Object.keys(rawBody).length > 0;
      if (hasBody) {
        const bStr = truncate(JSON.stringify(sanitizeObject(rawBody)), 450);
        lines.push(`📦 <b>Body:</b> <code>${escapeHtml(bStr)}</code>`);
      }

      if (stackLines) {
        lines.push(`📚 <b>Stack:</b>\n<pre>${escapeHtml(truncate(stackLines, 1200))}</pre>`);
      }

      this.dispatchToRecipients(this.clampMessage(lines.join('\n')));
    } catch (err) {
      this.logger.warn(
        `ServerErrorAlert formatting xatosi: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  notifyBackgroundError(payload: BackgroundServerErrorPayload): void {
    try {
      const { source, error, context } = payload;
      const { name, message, stackLines, pgInfo } = extractErrorDetails(error);
      const signature = `bg:${source}:${name}:${message.slice(0, 120)}`;
      const summaryHeader = `${source} (${name})`;

      if (this.shouldSuppressDuplicate(signature, summaryHeader)) {
        return;
      }

      const lines: string[] = [
        `🚨 <b>SERVER FON XATOLIGI</b>`,
        `🕒 <b>Vaqt:</b> <code>${formatTashkentTimestamp()}</code> (UZT)`,
        `⚙️ <b>Manba:</b> <code>${escapeHtml(truncate(source, 160))}</code>`,
        `💥 <b>Xato turi:</b> <code>${escapeHtml(name)}</code>`,
        `📝 <b>Xabar:</b> ${escapeHtml(truncate(message, 600))}`,
      ];

      if (pgInfo.length > 0) {
        lines.push(`🗄 <b>DB tafsiloti:</b>\n${pgInfo.join('\n')}`);
      }

      if (context && Object.keys(context).length > 0) {
        const ctxStr = truncate(JSON.stringify(sanitizeObject(context)), 450);
        lines.push(`📌 <b>Kontekst:</b> <code>${escapeHtml(ctxStr)}</code>`);
      }

      if (stackLines) {
        lines.push(`📚 <b>Stack:</b>\n<pre>${escapeHtml(truncate(stackLines, 1200))}</pre>`);
      }

      this.dispatchToRecipients(this.clampMessage(lines.join('\n')));
    } catch (err) {
      this.logger.warn(
        `ServerErrorAlert background formatting xatosi: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private shouldSuppressDuplicate(signature: string, summaryHeader: string): boolean {
    if (this.dedupWindowMs <= 0) return false;

    const existing = this.dedupMap.get(signature);
    if (existing) {
      existing.suppressedCount += 1;
      return true;
    }

    if (this.dedupMap.size >= MAX_TRACKED_SIGNATURES) {
      const oldestKey: string | undefined = this.dedupMap.keys().next().value;
      if (oldestKey) {
        const old = this.dedupMap.get(oldestKey);
        if (old) clearTimeout(old.timer);
        this.dedupMap.delete(oldestKey);
      }
    }

    const timer = setTimeout(() => {
      const entry = this.dedupMap.get(signature);
      this.dedupMap.delete(signature);
      if (entry && entry.suppressedCount > 0) {
        const repeatMsg =
          `🔁 <b>Takroriy server xatoligi</b>\n` +
          `📍 <code>${escapeHtml(entry.summaryHeader)}</code>\n` +
          `⚠️ Oxirgi ${Math.round(this.dedupWindowMs / 1000)} soniyada yana <b>${entry.suppressedCount} marta</b> takrorlandi.`;
        this.dispatchToRecipients(repeatMsg);
      }
    }, this.dedupWindowMs);
    timer.unref?.();

    this.dedupMap.set(signature, {
      suppressedCount: 0,
      timer,
      summaryHeader,
    });
    return false;
  }

  private clampMessage(html: string): string {
    if (html.length <= MAX_TELEGRAM_MESSAGE_LEN) return html;
    // Agar <pre> ochilib qolgan bo'lsa xavfsiz yopib qisqartiramiz
    const cut = html.slice(0, MAX_TELEGRAM_MESSAGE_LEN - 20);
    const openPre = (cut.match(/<pre>/g) || []).length;
    const closePre = (cut.match(/<\/pre>/g) || []).length;
    return openPre > closePre ? `${cut}…</pre>` : `${cut}…`;
  }

  private dispatchToRecipients(htmlText: string): void {
    const recipients = this.getRecipientChatIds();
    for (const chatId of recipients) {
      void this.telegramBotService.sendMessage(chatId, htmlText).catch((err: unknown) => {
        this.logger.warn(
          `Server xatoligini Telegramga yuborishda xato (chat=${chatId}): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      });
    }
  }
}

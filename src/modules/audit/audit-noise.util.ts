import { TOKEN_EXPIRED_CODE } from '../../common/guards/token-expired.constant';

/** JWT muddati o'tgan xatosimi (TokenExpiredError / "jwt expired" xabari). */
export function isExpiredTokenError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as {
    name?: unknown;
    code?: unknown;
    message?: unknown;
    response?: { message?: unknown; code?: unknown };
  };
  if (e.name === 'TokenExpiredError') return true;
  // JwtAuthGuard: muddati o'tgan access token uchun 401 javobi { code: 'TOKEN_EXPIRED' }
  if (e.code === TOKEN_EXPIRED_CODE || e.response?.code === TOKEN_EXPIRED_CODE) return true;
  const msg = [e.message, e.response?.message]
    .map((m) => (typeof m === 'string' ? m : ''))
    .join(' ')
    .toLowerCase();
  return /jwt expired|token expired|token has expired/.test(msg);
}

/**
 * Xavfsizlik jurnalini to'ldiradigan shovqin hodisalarni aniqlaydi.
 * - /staff-activity/ping (faol vaqt belgisi, har daqiqada) audit qilinmaydi;
 * - /auth/refresh muvaffaqiyatli chaqiruvi audit qilinmaydi (agent-token alohida: AGENT_TOKEN_ISSUED, soatiga 1 marta);
 * - /auth/refresh dagi 401 xavfsizlik hodisasi emas;
 * - GET dagi 401 faqat sababi MUDDATI O'TGAN token bo'lsa o'tkazib yuboriladi
 *   (token yo'q / yaroqsiz / soxta bo'lsa yoziladi).
 * 403 va muvaffaqiyatsiz login (POST /auth/login 401) saqlanadi. Trafik statistikasi baribir yoziladi.
 */
export function isNoiseAuditEvent(
  method: string,
  path: string,
  statusCode: number,
  err?: unknown,
): boolean {
  const m = (method || 'GET').toUpperCase();
  const isRefresh = /\/auth\/refresh(\/|$)/.test(path);

  // Faol vaqt belgisi: o'z jadvaliga yoziladi (user_activity_days)
  if (path === '/staff-activity/ping') return true;
  if (isRefresh && statusCode < 400) return true;
  if (statusCode === 401 && isRefresh) return true;
  if (statusCode === 401 && m === 'GET' && isExpiredTokenError(err)) return true;
  return false;
}

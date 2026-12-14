import { type CallHandler, type ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { lastValueFrom, of, throwError } from 'rxjs';

import { TOKEN_EXPIRED_CODE } from '../../common/guards/token-expired.constant';
import {
  AuditInterceptor,
  classifyAuditEvent,
  extractCreatedRecord,
  matchViewDetail,
  resolveEntityKind,
  sanitizePayload,
} from './audit.interceptor';
import { getAuditContext } from './audit-context';
import { sanitizeRequestId } from './audit-context';
import { isNoiseAuditEvent } from './audit-noise.util';

const UUID = '3f2b8c1e-1111-4222-8333-444455556666';

function setup(opts: {
  method?: string;
  path?: string;
  status?: number;
  body?: unknown;
  user?: unknown;
  viewFirst?: boolean;
}) {
  const auditService = {
    log: jest.fn().mockResolvedValue(undefined),
    recordTraffic: jest.fn().mockResolvedValue(undefined),
    shouldLogView: jest.fn().mockResolvedValue(opts.viewFirst ?? true),
    shouldLogAgentToken: jest.fn().mockResolvedValue(true),
  };
  const req = {
    method: opts.method ?? 'POST',
    path: opts.path ?? '/applications',
    originalUrl: opts.path ?? '/applications',
    ip: '10.0.0.1',
    headers: { 'user-agent': 'jest' },
    socket: {},
    body: opts.body ?? {},
    user: opts.user ?? { sub: 'auth-1', username: 'ali', role: 'ADMIN' },
  };
  const res = { statusCode: opts.status ?? 201 };
  const ctx = {
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
  } as unknown as ExecutionContext;
  const interceptor = new AuditInterceptor(auditService as never);
  return { interceptor, ctx, auditService, req };
}

describe('AuditInterceptor', () => {
  it('captures the created id and record number from the response body for CREATE', async () => {
    const { interceptor, ctx, auditService } = setup({
      body: { application_number: '12/3', phone_number: '+998901234567', password: 'x' },
    });
    const next: CallHandler = { handle: () => of({ id: UUID, application_number: '12/3' }) };
    await lastValueFrom(interceptor.intercept(ctx, next));

    expect(auditService.log).toHaveBeenCalledTimes(1);
    const entry = auditService.log.mock.calls[0][0] as Record<string, unknown>;
    expect(entry.action).toBe('CREATE');
    expect(entry.entity_id).toBe(UUID);
    expect(entry.summary).toContain('№ 12/3');
    expect(typeof entry.request_id).toBe('string');
    const details = entry.details as Record<string, unknown>;
    expect(details.password).toBe('[REDACTED]');
    expect(details.phone_number).toBe('********4567');
  });

  it('reads data.data.id style responses', () => {
    expect(extractCreatedRecord({ data: { id: 'x1', case_number: '99' } })).toEqual({
      id: 'x1',
      number: '99',
    });
    expect(extractCreatedRecord(null)).toEqual({ id: null, number: null });
  });

  it('runs the handler inside an audit context carrying the user and request id', async () => {
    const { interceptor, ctx } = setup({
      method: 'PATCH',
      path: `/applications/${UUID}`,
      status: 200,
    });
    let seen: ReturnType<typeof getAuditContext>;
    const next: CallHandler = {
      handle: () =>
        of(null).pipe((o) => {
          seen = getAuditContext();
          return o;
        }),
    };
    await lastValueFrom(interceptor.intercept(ctx, next));
    expect(seen!).toMatchObject({
      user_id: 'auth-1',
      username: 'ali',
      role: 'ADMIN',
      source: 'HTTP',
    });
    expect(seen!.request_id).toBeTruthy();
  });

  it('does not audit /auth/refresh successes but traffic is still counted', async () => {
    const { interceptor, ctx, auditService } = setup({ path: '/auth/refresh', status: 200 });
    await lastValueFrom(interceptor.intercept(ctx, { handle: () => of({ ok: true }) }));
    expect(auditService.log).not.toHaveBeenCalled();
    expect(auditService.recordTraffic).toHaveBeenCalled();
  });

  it('logs /auth/agent-token as AGENT_TOKEN_ISSUED once per user per hour (Redis dedupe)', async () => {
    const first = setup({ path: '/auth/agent-token', status: 201 });
    first.auditService.shouldLogAgentToken = jest.fn().mockResolvedValue(true);
    await lastValueFrom(
      first.interceptor.intercept(first.ctx, { handle: () => of({ token: 't' }) }),
    );
    await new Promise((r) => setImmediate(r));
    expect(first.auditService.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'AGENT_TOKEN_ISSUED' }),
    );

    const dup = setup({ path: '/auth/agent-token', status: 201 });
    dup.auditService.shouldLogAgentToken = jest.fn().mockResolvedValue(false);
    await lastValueFrom(dup.interceptor.intercept(dup.ctx, { handle: () => of({ token: 't' }) }));
    await new Promise((r) => setImmediate(r));
    expect(dup.auditService.log).not.toHaveBeenCalled();
  });

  it('GET 401: skipped only for expired tokens; missing/invalid tokens are still audited', async () => {
    expect(isNoiseAuditEvent('GET', '/applications', 401, { name: 'TokenExpiredError' })).toBe(
      true,
    );
    expect(isNoiseAuditEvent('GET', '/applications', 401, new Error('jwt expired'))).toBe(true);
    // JwtAuthGuard: muddati o'tgan access token -> 401 { code: 'TOKEN_EXPIRED' }
    const expiredFromGuard = new UnauthorizedException({
      statusCode: 401,
      message: 'Sessiya muddati tugagan, iltimos qaytadan kiring',
      code: TOKEN_EXPIRED_CODE,
    });
    expect(isNoiseAuditEvent('GET', '/applications', 401, expiredFromGuard)).toBe(true);
    // token yo'q / soxta: oddiy 401 — yoziladi
    expect(
      isNoiseAuditEvent(
        'GET',
        '/applications',
        401,
        new UnauthorizedException("Autentifikatsiyadan o'tilmagan"),
      ),
    ).toBe(false);
    expect(isNoiseAuditEvent('GET', '/applications', 401, new Error('invalid signature'))).toBe(
      false,
    );
    expect(isNoiseAuditEvent('GET', '/applications', 401)).toBe(false);

    const forged = setup({ method: 'GET', path: '/applications', status: 401 });
    await expect(
      lastValueFrom(
        forged.interceptor.intercept(forged.ctx, {
          handle: () => throwError(() => ({ status: 401, message: 'invalid signature' })),
        }),
      ),
    ).rejects.toBeDefined();
    expect(forged.auditService.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'ACCESS_DENIED' }),
    );

    const expired = setup({ method: 'GET', path: '/applications', status: 401 });
    await expect(
      lastValueFrom(
        expired.interceptor.intercept(expired.ctx, {
          handle: () =>
            throwError(() => ({ status: 401, name: 'TokenExpiredError', message: 'jwt expired' })),
        }),
      ),
    ).rejects.toBeDefined();
    expect(expired.auditService.log).not.toHaveBeenCalled();
  });

  it('audits the changes Excel export as EXPORT_EXCEL', () => {
    expect(classifyAuditEvent('GET', '/audit/changes/export/excel', 200, 'admin')).toMatchObject({
      action: 'EXPORT_EXCEL',
      shouldAudit: true,
    });
  });

  it('only accepts safe client request ids', () => {
    expect(sanitizeRequestId('abcd-1234-efgh')).toBe('abcd-1234-efgh');
    expect(sanitizeRequestId('short')).toBeNull();
    expect(sanitizeRequestId('has space and:colon_1234')).toBeNull();
    expect(sanitizeRequestId('a'.repeat(65))).toBeNull();
  });

  it('keeps traffic stats but skips audit for 401 on /auth/refresh and GET 401', async () => {
    const a = setup({ path: '/auth/refresh', status: 401 });
    await expect(
      lastValueFrom(
        a.interceptor.intercept(a.ctx, {
          handle: () => throwError(() => ({ status: 401, message: 'expired' })),
        }),
      ),
    ).rejects.toBeDefined();
    expect(a.auditService.log).not.toHaveBeenCalled();
    expect(a.auditService.recordTraffic).toHaveBeenCalledWith(
      '10.0.0.1',
      'POST',
      '/auth/refresh',
      401,
    );

    expect(isNoiseAuditEvent('GET', '/applications', 401)).toBe(false);
    expect(isNoiseAuditEvent('GET', '/applications', 403)).toBe(false);
    expect(isNoiseAuditEvent('POST', '/auth/login', 401)).toBe(false);
  });

  it('keeps failed logins and 403 events', () => {
    expect(classifyAuditEvent('POST', '/auth/login', 401, 'bob')).toMatchObject({
      action: 'LOGIN_FAILED',
      shouldAudit: true,
    });
    expect(classifyAuditEvent('DELETE', `/applications/${UUID}`, 403, 'bob')).toMatchObject({
      action: 'ACCESS_DENIED',
      severity: 'CRITICAL',
      shouldAudit: true,
    });
  });

  it('maps previously-unclassified paths to proper entity types', () => {
    expect(resolveEntityKind('/criminal-cases/x').type).toBe('criminal_case');
    expect(resolveEntityKind('/detected-crimes').type).toBe('detected_crime');
    expect(resolveEntityKind('/import-jobs/excel').type).toBe('import_job');
    expect(resolveEntityKind('/notifications/read').type).toBe('notification');
    expect(resolveEntityKind('/crime-methods/1').label).toBe('Jinoyat usuli');
    expect(resolveEntityKind('/occupation-categories').label).toBe('Kasb toifasi');
    expect(resolveEntityKind('/extensions').type).toBe('extension');
    expect(resolveEntityKind('/analytical-report/x').type).toBe('analytical_report');
    expect(resolveEntityKind('/application-sources').type).toBe('application_source');
    expect(resolveEntityKind('/districts/x').type).toBe('district');
    expect(resolveEntityKind('/neighborhoods').label).toBe('Mahalla');
    expect(resolveEntityKind('/banks').type).toBe('bank');
    expect(resolveEntityKind('/payment-providers').type).toBe('payment_provider');
    expect(resolveEntityKind('/application-statuses').type).toBe('application_status');
    expect(resolveEntityKind('/crimes').type).toBe('crime');
    expect(resolveEntityKind('/regions').type).toBe('region');
    expect(resolveEntityKind('/unknown').type).toBe('system');
    expect(classifyAuditEvent('POST', '/criminal-cases', 201, 'a').entity_type).toBe(
      'criminal_case',
    );
  });

  it('regional summaries: entity kind mapped; OnlyOffice callback not auto-audited on success', () => {
    expect(resolveEntityKind('/regional-summaries').type).toBe('regional_summary');
    expect(classifyAuditEvent('POST', '/regional-summaries', 201, 'a')).toMatchObject({
      action: 'CREATE',
      entity_type: 'regional_summary',
      shouldAudit: true,
    });
    expect(
      classifyAuditEvent('POST', `/regional-summaries/${UUID}/callback`, 200, null).shouldAudit,
    ).toBe(false);
    expect(
      classifyAuditEvent('POST', `/regional-summaries/${UUID}/callback`, 401, null).shouldAudit,
    ).toBe(true);
  });

  it('logs VIEW_* for single record GETs only once per window', async () => {
    const first = setup({ method: 'GET', path: `/criminal-cases/${UUID}`, status: 200 });
    await lastValueFrom(
      first.interceptor.intercept(first.ctx, { handle: () => of({ id: UUID, case_number: '55' }) }),
    );
    await new Promise((r) => setImmediate(r));
    expect(first.auditService.log).toHaveBeenCalledTimes(1);
    expect(first.auditService.log.mock.calls[0][0]).toMatchObject({
      action: 'VIEW_CRIMINAL_CASE',
      entity_id: UUID,
    });

    const dup = setup({
      method: 'GET',
      path: `/criminal-cases/${UUID}`,
      status: 200,
      viewFirst: false,
    });
    await lastValueFrom(dup.interceptor.intercept(dup.ctx, { handle: () => of({ id: UUID }) }));
    await new Promise((r) => setImmediate(r));
    expect(dup.auditService.log).not.toHaveBeenCalled();

    expect(matchViewDetail('GET', `/applications/${UUID}/cards`)).toBeNull();
    expect(matchViewDetail('GET', `/citizens/${UUID}`)?.action).toBe('VIEW_CITIZEN');
  });

  it('masks phones partially in sanitized payloads', () => {
    expect(sanitizePayload({ phone: '+998 90 123 45 67', name: 'Ali' })).toEqual({
      phone: '********4567',
      name: 'Ali',
    });
  });
});

import { NotImplementedException } from '@nestjs/common';
import type { Request } from 'express';

import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { ServerErrorAlertService } from './server-error-alert.service';
import type { TelegramBotService } from './telegram-bot.service';

describe('ServerErrorAlertService', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  function createService() {
    const sendMessage = jest.fn(() => Promise.resolve(true));
    const service = new ServerErrorAlertService({
      sendMessage,
    } as unknown as TelegramBotService);
    service.setDedupWindowMsForTest(0);
    return { service, sendMessage };
  }

  function makeReq(overrides: Partial<Request & { user?: JwtAccessPayload }> = {}) {
    return {
      method: 'POST',
      originalUrl: '/applications',
      url: '/applications',
      ip: '::ffff:10.106.0.66',
      query: {},
      body: {
        application_number: 'M0110229/2026-99999',
        password: 'super-secret-password',
        card_number: '8600123412341234',
      },
      user: {
        sub: 'auth-1',
        username: 'islom.davronov',
        role: 'DISTRICT_OFFICER',
        is_root: false,
      },
      ...overrides,
    } as unknown as Request & { user?: JwtAccessPayload };
  }

  it('sends full server error details (including PG info, stack, redacted secrets) to 5281539071', () => {
    const { service, sendMessage } = createService();

    const pgErr = Object.assign(new Error('duplicate key value violates unique constraint'), {
      name: 'QueryFailedError',
      driverError: {
        code: '23505',
        constraint: 'UQ_applications_active_number',
        table: 'applications',
        detail: 'Key (application_number)=(M0110229/2026-99999) already exists.',
      },
      query: 'INSERT INTO "applications" ("application_number") VALUES ($1)',
    });

    service.notifyHttpError({
      exception: pgErr,
      statusCode: 500,
      req: makeReq(),
    });

    expect(sendMessage).toHaveBeenCalledTimes(1);
    const [chatId, html] = sendMessage.mock.calls[0] as unknown as [string, string];
    expect(chatId).toBe('5281539071');
    expect(html).toContain('SERVER XATOLIGI (HTTP 500)');
    expect(html).toContain('POST /applications');
    expect(html).toContain('@islom.davronov');
    expect(html).toContain('QueryFailedError');
    expect(html).toContain('23505');
    expect(html).toContain('UQ_applications_active_number');
    expect(html).toContain('[REDACTED]');
    expect(html).not.toContain('super-secret-password');
    expect(html).not.toContain('8600123412341234');
    expect(html).toContain('<pre>');

    service.onModuleDestroy();
  });

  it('ignores 4xx client errors and notifies on 501 / 5xx server errors', () => {
    const { service, sendMessage } = createService();

    service.notifyHttpError({
      exception: new Error('Not found'),
      statusCode: 404,
      req: makeReq({ method: 'GET', originalUrl: '/applications/123' }),
    });
    service.notifyHttpError({
      exception: new Error('Conflict'),
      statusCode: 409,
      req: makeReq(),
    });
    expect(sendMessage).not.toHaveBeenCalled();

    service.notifyHttpError({
      exception: new NotImplementedException('Endpoint hali joriy qilinmagan'),
      statusCode: 501,
      req: makeReq({ method: 'POST', originalUrl: '/reports/custom-501' }),
    });
    expect(sendMessage).toHaveBeenCalledTimes(1);
    const [, html] = sendMessage.mock.calls[0] as unknown as [string, string];
    expect(html).toContain('HTTP 501');
    expect(html).toContain('Endpoint hali joriy qilinmagan');

    service.onModuleDestroy();
  });

  it('coalesces identical burst errors within dedup window into 1 initial alert + 1 repeat summary', async () => {
    jest.useFakeTimers();
    const { service, sendMessage } = createService();
    service.setDedupWindowMsForTest(20_000);

    const err = new TypeError('Cannot read properties of undefined');
    for (let i = 0; i < 4; i++) {
      service.notifyHttpError({ exception: err, statusCode: 500, req: makeReq() });
    }

    // Only the first full alert sent immediately
    expect(sendMessage).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(20_000);

    // Summary sent after window for the 3 suppressed duplicates
    expect(sendMessage).toHaveBeenCalledTimes(2);
    const [, summaryHtml] = sendMessage.mock.calls[1] as unknown as [string, string];
    expect(summaryHtml).toContain('3 marta');

    service.onModuleDestroy();
  });

  it('sends background job and process errors with context', () => {
    const { service, sendMessage } = createService();

    service.notifyBackgroundError({
      source: 'ImportJobsService (APPLICATIONS)',
      error: new Error('Excel sheet corrupted'),
      context: { jobId: 'job-1', fileName: 'test.xlsx', token: 'secret-tok' },
    });

    expect(sendMessage).toHaveBeenCalledTimes(1);
    const [chatId, html] = sendMessage.mock.calls[0] as unknown as [string, string];
    expect(chatId).toBe('5281539071');
    expect(html).toContain('SERVER FON XATOLIGI');
    expect(html).toContain('ImportJobsService (APPLICATIONS)');
    expect(html).toContain('Excel sheet corrupted');
    expect(html).not.toContain('secret-tok');

    service.onModuleDestroy();
  });
});

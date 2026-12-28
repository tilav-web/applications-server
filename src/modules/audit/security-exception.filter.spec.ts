import {
  type ArgumentsHost,
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import type { HttpAdapterHost } from '@nestjs/core';
import { QueryFailedError } from 'typeorm';

import type { ServerErrorAlertService } from '../notifications/server-error-alert.service';
import type { AuditService } from './audit.service';
import { SecurityExceptionFilter } from './security-exception.filter';

describe('SecurityExceptionFilter', () => {
  let replyMock: jest.Mock;
  let auditService: { recordTraffic: jest.Mock; log: jest.Mock };
  let serverErrorAlert: { notifyHttpError: jest.Mock };
  let filter: SecurityExceptionFilter;

  const createHttpHost = (reqOverrides: Record<string, unknown> = {}): ArgumentsHost => {
    const req = {
      method: 'POST',
      path: '/applications',
      originalUrl: '/applications',
      ip: '10.0.0.1',
      headers: { 'user-agent': 'jest' },
      body: {},
      ...reqOverrides,
    };
    const res = {};
    return {
      getType: () => 'http',
      getArgByIndex: (idx: number) => (idx === 0 ? req : idx === 1 ? res : undefined),
      switchToHttp: () => ({
        getRequest: () => req,
        getResponse: () => res,
        getNext: () => undefined,
      }),
    } as unknown as ArgumentsHost;
  };

  beforeEach(() => {
    replyMock = jest.fn();
    const httpAdapterHost = {
      httpAdapter: {
        reply: replyMock,
        isHeadersSent: () => false,
      },
    } as unknown as HttpAdapterHost;

    auditService = {
      recordTraffic: jest.fn().mockResolvedValue(undefined),
      log: jest.fn().mockResolvedValue(undefined),
    };
    serverErrorAlert = {
      notifyHttpError: jest.fn(),
    };

    filter = new SecurityExceptionFilter(
      httpAdapterHost,
      auditService as unknown as AuditService,
      serverErrorAlert as unknown as ServerErrorAlertService,
    );
  });

  it('converts unhandled PG 23505 QueryFailedError into HTTP 409 and does NOT send 500 Telegram alert', () => {
    const pgErr = new QueryFailedError('INSERT INTO transfers ...', [], {
      code: '23505',
      table: 'transfers',
      constraint: 'UQ_6a909992251fdc3b8f0ee840eb3',
      detail: 'Key (transaction_id)=(92800892) already exists.',
    } as unknown as Error);

    filter.catch(pgErr, createHttpHost());

    expect(serverErrorAlert.notifyHttpError).not.toHaveBeenCalled();
    expect(replyMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        statusCode: 409,
        error: 'Conflict',
      }),
      409,
    );
  });

  it('converts unhandled PG 22P02 / 22001 QueryFailedError into HTTP 400 without triggering 500 alert', () => {
    const pgErr = new QueryFailedError('SELECT ...', [], {
      code: '22P02',
    } as unknown as Error);

    filter.catch(pgErr, createHttpHost({ method: 'GET', path: '/applications/not-a-uuid' }));

    expect(serverErrorAlert.notifyHttpError).not.toHaveBeenCalled();
    expect(replyMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        statusCode: 400,
        error: 'Bad Request',
      }),
      400,
    );
  });

  it('still sends HTTP 500 and triggers ServerErrorAlertService for genuine server/schema PG errors', () => {
    const schemaErr = new QueryFailedError('SELECT missing_col FROM transfers', [], {
      code: '42703',
    } as unknown as Error);

    filter.catch(schemaErr, createHttpHost());

    expect(serverErrorAlert.notifyHttpError).toHaveBeenCalledWith(
      expect.objectContaining({
        exception: schemaErr,
        statusCode: 500,
      }),
    );
    expect(replyMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        statusCode: 500,
      }),
      500,
    );
  });

  it('preserves 403 security audit logging and passes explicit HttpExceptions through untouched', () => {
    const forbidden = new ForbiddenException('Ruxsat yo‘q');
    filter.catch(forbidden, createHttpHost({ method: 'DELETE', path: '/applications/1' }));

    expect(serverErrorAlert.notifyHttpError).not.toHaveBeenCalled();
    expect(auditService.recordTraffic).toHaveBeenCalledWith(
      '10.0.0.1',
      'DELETE',
      '/applications/1',
      403,
    );
    expect(auditService.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'ACCESS_DENIED',
        status_code: 403,
        severity: 'CRITICAL',
      }),
    );
    expect(replyMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ statusCode: 403 }),
      403,
    );
  });

  it('passes explicit ConflictException and BadRequestException through without remapping', () => {
    filter.catch(new ConflictException('Aniq konflikt'), createHttpHost());
    expect(replyMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ statusCode: 409, message: 'Aniq konflikt' }),
      409,
    );

    filter.catch(new BadRequestException('Noto‘g‘ri'), createHttpHost());
    expect(replyMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ statusCode: 400, message: 'Noto‘g‘ri' }),
      400,
    );
  });
});

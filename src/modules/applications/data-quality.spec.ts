import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  RequestMethod,
} from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import type { SelectQueryBuilder } from 'typeorm';

import { Role } from '../../common/enums/role.enum';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { classifyAuditEvent } from '../audit/audit.interceptor';
import { CODE_LABELS, fieldLabel } from '../audit/audit-labels';
import { buildCatalogSection, groupOf, RECORD_SECTIONS } from '../notifications/record-sections';
import { resolveStatsDomainsForMutation } from '../redis/statistics-invalidation.interceptor';
import { ApplicationStatusHistory } from './application-status-history.entity';
import { ApplicationsController } from './applications.controller';
import { ApplicationsBulkService } from './applications-bulk.service';
import { applyDamageStatus, clearDamageStatus } from './damage-status.util';
import { BulkUpdateStatusDto } from './dto/bulk-update-status.dto';
import { CreateApplicationDto } from './dto/create-application.dto';
import { ExtractDamageDto } from './dto/extract-damage.dto';
import { UpdateApplicationDto } from './dto/update-application.dto';
import {
  applyQualityIssueFilter,
  MONEY_IN_TEXT_PATTERN,
  QUALITY_ISSUES,
} from './quality-issue.util';
import { ApplicationStatus } from './statuses/application-status.entity';

const ID_1 = '11111111-1111-4111-8111-111111111111';
const ID_2 = '22222222-2222-4222-8222-222222222222';
const STATUS_NEW = '33333333-3333-4333-8333-333333333333';
const STATUS_DONE = '44444444-4444-4444-8444-444444444444';
const user = (role: Role): JwtAccessPayload => ({ sub: 'auth-1', username: 'u', role });

const errorsOf = (cls: new () => object, value: object) =>
  validateSync(plainToInstance(cls, value)).map((e) => e.property);

describe('quality_issue filter', () => {
  const run = (value: unknown) => {
    const andWhere = jest.fn();
    applyQualityIssueFilter({ andWhere } as unknown as SelectQueryBuilder<object>, value);
    return andWhere.mock.calls[0] as [string, Record<string, unknown>] | undefined;
  };

  it.each([
    ['no_damage', ['damage_status IS NULL', 'FROM transfers', 'FROM application_damages']],
    ['damage_in_text', ['damage_status IS NULL', 'app.description ~* :qualityMoneyPattern']],
    ['bad_card', ['app.card_id', 't.sender_card_id', 't.receiver_card_id', 'luhn_is_valid']],
    ['transfer_no_date', ['t.transfer_at IS NULL', 't.transfer_date']],
    ['transfer_no_amount', ['t.amount IS NULL OR t.amount <= 0']],
    ['no_method', ['app.crime_method_id IS NULL']],
    ['repeat_unlinked', ["app.repeat_type <> 'PRIMARY' AND app.parent_application_id IS NULL"]],
  ])('%s', (value, fragments) => {
    const [sql] = run(value)!;
    for (const fragment of fragments) expect(sql).toContain(fragment);
  });

  it('any joins every other condition with OR', () => {
    const [sql, params] = run('any')!;
    for (const value of QUALITY_ISSUES.filter((v) => v !== 'any' && v !== 'damage_in_text')) {
      expect(sql).toContain(run(value)![0]);
    }
    expect(params).toEqual({});
  });

  it('passes the money pattern as a parameter', () => {
    expect(run('damage_in_text')![1]).toEqual({ qualityMoneyPattern: MONEY_IN_TEXT_PATTERN });
  });

  it('ignores an empty value', () => {
    expect(run(undefined)).toBeUndefined();
    expect(run('')).toBeUndefined();
  });

  it.each([['bad'], [['no_method', 'any']], [5], ['NO_DAMAGE'], ['__proto__']])(
    'rejects %p with 400',
    (value) => {
      expect(() => run(value)).toThrow(BadRequestException);
    },
  );
});

describe('damage_status DTO and labels', () => {
  it.each([CreateApplicationDto, UpdateApplicationDto])(
    '%p accepts only NONE/UNKNOWN/null',
    (c) => {
      for (const ok of ['NONE', 'UNKNOWN', null, undefined]) {
        expect(errorsOf(c, { damage_status: ok })).toEqual([]);
      }
      for (const bad of ['', 'none', 'X', 1]) {
        expect(errorsOf(c, { damage_status: bad })).toEqual(['damage_status']);
      }
    },
  );

  it('has Uzbek labels in history and is a selectable notification field', () => {
    expect(fieldLabel('application', 'damage_status')).toBe('Zarar holati');
    expect(CODE_LABELS.damage_status).toEqual({ NONE: 'Zarar yo‘q', UNKNOWN: 'Summasi noma’lum' });
    expect(groupOf('damage_status')).toBe('money');
    const section = buildCatalogSection(RECORD_SECTIONS[0], ['damage_status']);
    expect(section.groups.find((g) => g.key === 'money')!.fields).toContainEqual({
      key: 'damage_status',
      label: 'Zarar holati',
    });
  });
});

describe('clearDamageStatus / applyDamageStatus', () => {
  const fake = (rows: Array<{ id: string }>) => {
    const update = jest.fn();
    const query = jest.fn().mockResolvedValue(rows);
    return { manager: { query, getRepository: () => ({ update }) } as never, query, update };
  };

  it('clears only the applications the query returns', async () => {
    const { manager, query, update } = fake([{ id: ID_1 }]);
    await clearDamageStatus(manager, [ID_1, ID_1, null, ID_2]);
    expect(query.mock.calls[0][1]).toEqual([[ID_1, ID_2]]);
    expect(query.mock.calls[0][0]).toContain('a.damage_status IS NOT NULL');
    expect(update).toHaveBeenCalledWith(expect.anything(), { damage_status: null });
  });

  it('does nothing without ids or matches', async () => {
    const empty = fake([]);
    await clearDamageStatus(empty.manager, [null]);
    expect(empty.query).not.toHaveBeenCalled();
    await clearDamageStatus(empty.manager, [ID_1]);
    expect(empty.update).not.toHaveBeenCalled();
  });

  it('applies the wanted value only when nothing blocks it', async () => {
    const free = fake([]);
    await applyDamageStatus(free.manager, ID_1, 'NONE', null);
    expect(free.update).toHaveBeenCalledWith(expect.anything(), { damage_status: 'NONE' });
    const blocked = fake([{ id: ID_1 }]);
    await applyDamageStatus(blocked.manager, ID_1, 'NONE', null);
    expect(blocked.update).not.toHaveBeenCalled();
  });
});

describe('extract-damage', () => {
  const controller = new ApplicationsController({} as never, {} as never);

  it('returns amount and currency from the existing extractor', () => {
    expect(controller.extractDamage({ text: "Jami 16 mln so'm zarar" })).toEqual({
      amount: 16_000_000,
      currency: 'UZS',
    });
    expect(controller.extractDamage({ text: 'zarar yo‘q' })).toEqual({
      amount: null,
      currency: 'UZS',
    });
  });

  it('limits the text and requires a string', () => {
    expect(errorsOf(ExtractDamageDto, { text: 'a'.repeat(20000) })).toEqual([]);
    expect(errorsOf(ExtractDamageDto, { text: 'a'.repeat(20001) })).toEqual(['text']);
    expect(errorsOf(ExtractDamageDto, {})).toEqual(['text']);
  });

  it('has the roles of create and static routes come before :id', () => {
    const proto = ApplicationsController.prototype as unknown as Record<string, object>;
    expect(Reflect.getMetadata('roles', proto.extractDamage)).toEqual(
      Reflect.getMetadata('roles', proto.create),
    );
    expect(Reflect.getMetadata('roles', proto.bulkUpdateStatus)).toEqual(
      Reflect.getMetadata('roles', proto.bulkUpdateRowColor),
    );
    const order = Object.getOwnPropertyNames(proto);
    expect(order.indexOf('bulkUpdateStatus')).toBeLessThan(order.indexOf('update'));
    expect(Reflect.getMetadata(PATH_METADATA, proto.bulkUpdateStatus)).toBe('bulk/status');
    expect(Reflect.getMetadata(METHOD_METADATA, proto.bulkUpdateStatus)).toBe(RequestMethod.PATCH);
  });

  it.each([200, 201, 400, 500])('is not written to audit_logs (status %i)', (status) => {
    for (const path of ['/applications/extract-damage', '/api/applications/extract-damage']) {
      expect(classifyAuditEvent('POST', path, status, 'u').shouldAudit).toBe(false);
    }
  });

  it('does not invalidate statistics, unlike bulk status', () => {
    expect(resolveStatsDomainsForMutation('POST', '/api/applications/extract-damage')).toEqual([]);
    expect(resolveStatsDomainsForMutation('PATCH', '/api/applications/bulk/status')).toEqual([
      'applications',
    ]);
  });
});

describe('PATCH /applications/bulk/status', () => {
  const deadline = new Date('2026-12-30T00:00:00Z');
  const appRow = (id: string, over: object = {}) => ({
    id,
    status_id: STATUS_NEW,
    status: 'YANGI',
    district_id: 'd1',
    closed_at: null,
    deadline_at: deadline,
    decision_number: null,
    decision_date: null,
    decision_note: null,
    ...over,
  });
  const done = {
    id: STATUS_DONE,
    name: 'Hal qilindi',
    code: 'HAL_QILINDI',
    category: 'CLOSED',
    requires_decision: false,
    requires_rejection_reason: false,
  };

  function setup(apps: Array<ReturnType<typeof appRow>>, target: object | null = done) {
    const appRepo = { find: jest.fn().mockResolvedValue(apps), save: jest.fn() };
    const historyRepo = { create: jest.fn((d: object) => d), save: jest.fn() };
    const statusRepo = {
      findOne: jest.fn().mockResolvedValue(target),
      find: jest.fn().mockResolvedValue([{ id: STATUS_NEW, name: 'Yangi' }]),
    };
    const manager = {
      getRepository: (entity: unknown) =>
        entity === ApplicationStatus
          ? statusRepo
          : entity === ApplicationStatusHistory
            ? historyRepo
            : appRepo,
    };
    const applicationRepo = {
      manager: { transaction: (cb: (m: object) => unknown) => cb(manager) },
    };
    const userRepo = {
      findOne: jest.fn().mockResolvedValue({ id: 'u-1', assigned_districts: [{ id: 'd1' }] }),
    };
    const sync = { syncApplicationById: jest.fn() };
    const sla = { scheduleForApplication: jest.fn() };
    const service = new ApplicationsBulkService(
      applicationRepo as never,
      userRepo as never,
      sync as never,
      sla as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const call = (role: Role = Role.ADMIN, note?: string) =>
      service.bulkUpdateStatus({ ids: [ID_1, ID_2], status_id: STATUS_DONE, note }, user(role));
    return { call, appRepo, historyRepo, sync, sla };
  }

  const expectNothingWritten = (s: ReturnType<typeof setup>) => {
    expect(s.appRepo.save).not.toHaveBeenCalled();
    expect(s.historyRepo.save).not.toHaveBeenCalled();
    expect(s.sla.scheduleForApplication).not.toHaveBeenCalled();
  };

  it('updates, skips the ones already in the status and records history', async () => {
    const closed = appRow(ID_2, { status_id: STATUS_DONE });
    const s = setup([appRow(ID_1), closed]);
    await expect(s.call(Role.ADMIN, ' Izoh ')).resolves.toEqual({ updated: 1, skipped: 1 });
    expect(s.appRepo.save).toHaveBeenCalledTimes(1);
    expect(s.appRepo.save.mock.calls[0][0]).toMatchObject({
      id: ID_1,
      status_id: STATUS_DONE,
      status: 'HAL_QILINDI',
      closed_at: expect.any(Date) as Date,
      deadline_at: deadline,
    });
    expect(s.historyRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        application_id: ID_1,
        action: 'CLOSED',
        from_status_name: 'Yangi',
        to_status_name: 'Hal qilindi',
        old_deadline_at: deadline,
        new_deadline_at: deadline,
        note: 'Izoh',
        changed_by_id: 'u-1',
      }),
    );
    expect(s.sync.syncApplicationById).toHaveBeenCalledWith(ID_1);
    expect(s.sla.scheduleForApplication).toHaveBeenCalledWith(
      ID_1,
      undefined,
      undefined,
      deadline.getTime(),
    );
  });

  it('reopening clears closed_at', async () => {
    const s = setup([appRow(ID_1, { closed_at: new Date() }), appRow(ID_2)], {
      ...done,
      category: 'IN_PROGRESS',
    });
    await s.call();
    expect(s.appRepo.save.mock.calls[0][0]).toMatchObject({ closed_at: null });
    expect(s.historyRepo.save.mock.calls[0][0]).toMatchObject({ action: 'STATUS_CHANGED' });
  });

  it('rejects BOSS with 403', async () => {
    const s = setup([appRow(ID_1), appRow(ID_2)]);
    await expect(s.call(Role.BOSS)).rejects.toThrow(ForbiddenException);
    expectNothingWritten(s);
  });

  it('rejects the whole request when one id is outside the officer districts', async () => {
    const s = setup([appRow(ID_1), appRow(ID_2, { district_id: 'd2' })]);
    await expect(s.call(Role.DISTRICT_OFFICER)).rejects.toThrow(ForbiddenException);
    expectNothingWritten(s);
  });

  it('allows an officer inside the districts', async () => {
    const s = setup([appRow(ID_1), appRow(ID_2)]);
    await expect(s.call(Role.DISTRICT_OFFICER)).resolves.toEqual({ updated: 2, skipped: 0 });
  });

  it.each(['requires_decision', 'requires_rejection_reason'])('rejects a %s status', async (f) => {
    const s = setup([appRow(ID_1), appRow(ID_2)], { ...done, [f]: true });
    await expect(s.call()).rejects.toThrow(BadRequestException);
    expectNothingWritten(s);
  });

  it('rejects the "extended" status because it needs a new deadline', async () => {
    const s = setup([appRow(ID_1), appRow(ID_2)], { ...done, category: 'EXTENDED' });
    await expect(s.call()).rejects.toThrow(BadRequestException);
    expectNothingWritten(s);
  });

  it('keeps the result when the background link sync fails', async () => {
    const s = setup([appRow(ID_1), appRow(ID_2)]);
    s.sync.syncApplicationById.mockRejectedValueOnce(new Error('xato'));
    await expect(s.call()).resolves.toEqual({ updated: 2, skipped: 0 });
    await new Promise((r) => setImmediate(r));
    expect(s.sync.syncApplicationById).toHaveBeenCalledTimes(2);
  });

  it('rejects an unknown status with 400', async () => {
    const s = setup([appRow(ID_1), appRow(ID_2)], null);
    await expect(s.call()).rejects.toThrow(BadRequestException);
    expectNothingWritten(s);
  });

  it('rejects missing or deleted ids with 404', async () => {
    const s = setup([appRow(ID_1)]);
    await expect(s.call()).rejects.toThrow(NotFoundException);
    expectNothingWritten(s);
    expect(s.appRepo.find.mock.calls[0][0]).toMatchObject({ where: { is_deleted: false } });
  });

  it('validates ids, status_id and note', () => {
    const base = { ids: [ID_1], status_id: STATUS_DONE };
    expect(errorsOf(BulkUpdateStatusDto, base)).toEqual([]);
    const many = Array.from(
      { length: 201 },
      (_, i) => `11111111-1111-4111-8111-${String(i).padStart(12, '0')}`,
    );
    expect(errorsOf(BulkUpdateStatusDto, { ...base, ids: many.slice(0, 200) })).toEqual([]);
    for (const ids of [[], many, [ID_1, ID_1], ['x'], undefined]) {
      expect(errorsOf(BulkUpdateStatusDto, { ...base, ids })).toEqual(['ids']);
    }
    expect(errorsOf(BulkUpdateStatusDto, { ids: [ID_1] })).toEqual(['status_id']);
    expect(errorsOf(BulkUpdateStatusDto, { ...base, note: 5 })).toEqual(['note']);
  });
});

describe('quality_issue in bulk filter selection', () => {
  it('forwards the raw value to the filter builder so an invalid one is not ignored', async () => {
    const build = jest.fn().mockRejectedValue(new BadRequestException());
    const service = new ApplicationsBulkService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(
      service.resolveBulkTargetApps({ mode: 'filter', filters: { quality_issue: 5 } }, build),
    ).rejects.toThrow(BadRequestException);
    expect(build.mock.calls[0][0]).toMatchObject({ quality_issue: 5 });
  });
});

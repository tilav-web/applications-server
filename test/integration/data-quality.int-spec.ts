import { randomUUID } from 'node:crypto';

import { type DataSource, In } from 'typeorm';

import { ApplicationRepeatType } from '../../src/common/enums/appeal-classification.enum';
import { Role } from '../../src/common/enums/role.enum';
import { Application } from '../../src/modules/applications/application.entity';
import { ApplicationStatusHistory } from '../../src/modules/applications/application-status-history.entity';
import { ApplicationsService } from '../../src/modules/applications/applications.service';
import { ApplicationsBulkService } from '../../src/modules/applications/applications-bulk.service';
import { CrimeMethod } from '../../src/modules/applications/crimes/methods/crime-method.entity';
import {
  applyDamageStatus,
  clearDamageStatus,
} from '../../src/modules/applications/damage-status.util';
import { ApplicationDamage } from '../../src/modules/applications/damages/application-damage.entity';
import { District } from '../../src/modules/applications/districts/district.entity';
import {
  MONEY_IN_TEXT_PATTERN,
  type QualityIssue,
} from '../../src/modules/applications/quality-issue.util';
import {
  ApplicationStatus,
  ApplicationStatusCategory,
} from '../../src/modules/applications/statuses/application-status.entity';
import { Card } from '../../src/modules/applications/transfers/cards/card.entity';
import { Transfer } from '../../src/modules/applications/transfers/transfer.entity';
import { AuditChangeSubscriber } from '../../src/modules/audit/audit-change.subscriber';
import { runWithAuditContext } from '../../src/modules/audit/audit-context';
import { EntityChangeLog } from '../../src/modules/audit/entity-change-log.entity';
import { Auth } from '../../src/modules/auth/auth.entity';
import { User } from '../../src/modules/users/user.entity';
import { createIntegrationDataSource, resetAndMigrateDatabase } from './pg-test-harness';

/** Luhn bo'yicha to'g'ri va noto'g'ri sun'iy raqamlar */
const GOOD_CARD = '4111111111111111';
const BAD_CARD = '4111111111111112';

describe('Data quality on real PostgreSQL', () => {
  let ds: DataSource;
  let district: District;
  let method: CrimeMethod;
  let actor: User;

  const repo = <T extends object>(cls: new () => T) => ds.getRepository(cls);
  const save = <T extends object>(cls: new () => T, v: object): Promise<T> =>
    repo(cls).save(repo(cls).create(v as never)) as Promise<T>;
  const mkApp = (over: object = {}) =>
    save(Application, {
      application_number: `Q-${randomUUID().slice(0, 8)}`,
      district_id: district.id,
      crime_method_id: method.id,
      ...over,
    });
  const mkTransfer = (app: Application, over: object = {}) =>
    save(Transfer, { application_id: app.id, amount: 10, transfer_date: '2026-12-01', ...over });
  const audited = <T>(work: () => Promise<T>) =>
    runWithAuditContext(
      { source: 'HTTP', request_id: randomUUID(), user_id: actor.auth_id, role: Role.STAFF },
      work,
    );
  const luhnExists = async () =>
    (await ds.query(`SELECT 1 FROM pg_proc WHERE proname = 'luhn_is_valid'`)).length === 1;
  const columnExists = async () =>
    (
      await ds.query(
        `SELECT 1 FROM information_schema.columns WHERE table_name = 'applications' AND column_name = 'damage_status'`,
      )
    ).length === 1;

  beforeAll(async () => {
    ds = createIntegrationDataSource();
    await ds.initialize();
    await resetAndMigrateDatabase(ds);
    new AuditChangeSubscriber(ds);
    district = await save(District, { name: 'Sinov tumani' });
    method = await save(CrimeMethod, { name: 'Sinov usuli', code: 'SINOV' });
    const auth = await save(Auth, { username: 'sinov', password: 'x', role: Role.STAFF });
    actor = await save(User, { auth_id: auth.id, first_name: 'Sinov', last_name: 'Hodim' });
  });

  afterAll(async () => {
    if (ds?.isInitialized) await ds.destroy();
  });

  it('migration goes down and up again', async () => {
    expect([await columnExists(), await luhnExists()]).toEqual([true, true]);
    await ds.undoLastMigration({ transaction: 'each' });
    expect([await columnExists(), await luhnExists()]).toEqual([false, false]);
    await ds.runMigrations({ transaction: 'each' });
    expect([await columnExists(), await luhnExists()]).toEqual([true, true]);
  });

  it.each([
    [GOOD_CARD, true],
    [BAD_CARD, false],
    ['79927398713', true],
    ['79927398710', false],
    ['8600123456789013', false],
    ['8600123456789012', true],
    ['abc', false],
    ['', false],
    [null, null],
  ])('luhn_is_valid(%p) = %p', async (value, expected) => {
    const [row] = await ds.query(`SELECT luhn_is_valid($1) AS ok`, [value]);
    expect(row.ok).toBe(expected);
  });

  it.each([
    ["3.641.000 so'm yechilgan", true],
    ['3 641 000 so‘m', true],
    ['500 сўмни ўтказган', true],
    ['500 СЎМ', true],
    ['200000 сум', true],
    ['150 000 sum', true],
    ['16 mln', true],
    ['16 МЛН', true],
    ['1,5 млн.', true],
    ['300 ming', true],
    ['300 минг', true],
    ['2 500 АҚШ доллари', true],
    ['100 dollar', true],
    ['100 долларов', true],
    ['2500 $', true],
    ['$2500', true],
    ['summa noma’lum', false],
    ['102 сумма', false],
    ['5 summa', false],
    ['2 ta telefon, 15.12.2026 kuni', false],
    ['so‘m yechilgan', false],
  ])('money pattern: %p -> %p', async (text, expected) => {
    const [row] = await ds.query(`SELECT $1::text ~* $2::text AS ok`, [
      text,
      MONEY_IN_TEXT_PATTERN,
    ]);
    expect(row.ok).toBe(expected);
  });

  it('each quality_issue value returns exactly its applications', async () => {
    const badCard = await save(Card, { card_number: BAD_CARD });
    const goodCard = await save(Card, { card_number: GOOD_CARD });
    const masked = await save(Card, { card_number: null, masked_number: '411111******1112' });

    const clean = await mkApp();
    await mkTransfer(clean, { sender_card_id: goodCard.id, receiver_card_id: masked.id });
    const empty = await mkApp({ description: 'matnda summa yo‘q' });
    // belgilangan: fabulada summa bor, lekin "zarar yo'q" deyilgan
    await mkApp({ damage_status: 'NONE', description: "500 000 so'm" });
    const inText = await mkApp({ description: "Jami 500 000 so'm zarar" });
    const withDamage = await mkApp({ description: '5 mln' });
    await save(ApplicationDamage, { application_id: withDamage.id, amount: 5 });
    const ownCard = await mkApp({ card_id: badCard.id, damage_status: 'UNKNOWN' });
    const receiver = await mkApp();
    await mkTransfer(receiver, { receiver_card_id: badCard.id });
    const sender = await mkApp();
    await mkTransfer(sender, { sender_card_id: badCard.id });
    const noDate = await mkApp();
    await mkTransfer(noDate, { transfer_date: null });
    const atOnly = await mkApp();
    await mkTransfer(atOnly, { transfer_date: null, transfer_at: new Date() });
    const noAmount = await mkApp();
    await mkTransfer(noAmount, { amount: null });
    const zero = await mkApp();
    await mkTransfer(zero, { amount: 0 });
    // Asosiy o'tkazma faqat applications.transfer_id orqali bog'langan holat
    const loose = await save(Transfer, { amount: null, transfer_date: '2026-12-01' });
    const byTransferId = await mkApp({ transfer_id: loose.id });
    const noMethod = await mkApp({ crime_method_id: null, damage_status: 'NONE' });
    const unlinked = await mkApp({
      repeat_type: ApplicationRepeatType.REPEAT,
      damage_status: 'NONE',
    });
    await mkApp({
      repeat_type: ApplicationRepeatType.REPEAT,
      parent_application_id: clean.id,
      damage_status: 'NONE',
    });
    const deleted = await mkApp({ is_deleted: true, crime_method_id: null });

    const service = new ApplicationsService(
      repo(Application),
      repo(Transfer),
      repo(ApplicationStatus),
      repo(User),
      ...(Array(9).fill({}) as [never, never, never, never, never, never, never, never, never]),
    );
    const found = async (quality_issue: QualityIssue) => {
      const { qb } = await service['buildApplicationFilterQuery']({ quality_issue });
      return (await qb.getMany()).map((a) => a.id).sort();
    };
    const ids = (...apps: Application[]) => apps.map((a) => a.id).sort();

    expect(await found('no_damage')).toEqual(ids(empty, inText));
    expect(await found('damage_in_text')).toEqual(ids(inText));
    expect(await found('bad_card')).toEqual(ids(ownCard, receiver, sender));
    expect(await found('transfer_no_date')).toEqual(ids(noDate));
    expect(await found('transfer_no_amount')).toEqual(ids(noAmount, zero, byTransferId));
    expect(await found('no_method')).toEqual(ids(noMethod));
    expect(await found('repeat_unlinked')).toEqual(ids(unlinked));
    const any = [empty, inText, ownCard, receiver, sender, noDate, noAmount, zero, byTransferId];
    expect(await found('any')).toEqual(ids(...any, noMethod, unlinked));
    expect(deleted.is_deleted).toBe(true);
  });

  it('damage_status is cleared by a transfer or damage, with history', async () => {
    const app = await mkApp({ damage_status: 'NONE' });
    const other = await mkApp({ damage_status: 'UNKNOWN' });
    await mkTransfer(app);
    await audited(() => ds.transaction((m) => clearDamageStatus(m, [app.id, other.id])));
    expect((await repo(Application).findOneByOrFail({ id: app.id })).damage_status).toBeNull();
    expect((await repo(Application).findOneByOrFail({ id: other.id })).damage_status).toBe(
      'UNKNOWN',
    );
    const logs = await repo(EntityChangeLog).findBy({ entity_id: app.id, action: 'UPDATE' });
    expect(logs.map((l) => l.changes?.damage_status)).toEqual([{ old: 'NONE', new: null }]);

    await audited(() => ds.transaction((m) => applyDamageStatus(m, app.id, 'NONE', null)));
    expect((await repo(Application).findOneByOrFail({ id: app.id })).damage_status).toBeNull();
    const free = await mkApp();
    await audited(() => ds.transaction((m) => applyDamageStatus(m, free.id, 'NONE', null)));
    expect((await repo(Application).findOneByOrFail({ id: free.id })).damage_status).toBe('NONE');
  });

  it('bulk status writes history and change log in one transaction', async () => {
    const from = await save(ApplicationStatus, { name: 'Sinov yangi', code: 'S_YANGI' });
    const to = await save(ApplicationStatus, {
      name: 'Sinov yopildi',
      code: 'S_YOPILDI',
      category: ApplicationStatusCategory.CLOSED,
    });
    const deadline_at = new Date('2026-12-30T10:00:00Z');
    const a = await mkApp({ status_id: from.id, status: from.code, deadline_at });
    const b = await mkApp({ status_id: to.id, status: to.code });
    const scheduleForApplication = jest.fn();
    const service = new ApplicationsBulkService(
      repo(Application),
      repo(User),
      { syncApplicationById: jest.fn() } as never,
      { scheduleForApplication } as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const currentUser = { sub: actor.auth_id, username: 'sinov', role: Role.STAFF };

    await expect(
      service.bulkUpdateStatus({ ids: [a.id, randomUUID()], status_id: to.id }, currentUser),
    ).rejects.toThrow('topilmadi');
    expect((await repo(Application).findOneByOrFail({ id: a.id })).status_id).toBe(from.id);

    const result = await audited(() =>
      service.bulkUpdateStatus({ ids: [a.id, b.id], status_id: to.id }, currentUser),
    );
    expect(result).toEqual({ updated: 1, skipped: 1 });

    const saved = await repo(Application).findOneByOrFail({ id: a.id });
    expect([saved.status_id, saved.status, saved.deadline_at]).toEqual([
      to.id,
      'S_YOPILDI',
      deadline_at,
    ]);
    expect(saved.closed_at).toBeInstanceOf(Date);
    const history = await repo(ApplicationStatusHistory).findBy({
      application_id: In([a.id, b.id]),
    });
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      application_id: a.id,
      action: 'CLOSED',
      from_status_name: 'Sinov yangi',
      to_status_name: 'Sinov yopildi',
      changed_by_id: actor.id,
    });
    const logs = await repo(EntityChangeLog).findBy({ entity_id: a.id });
    const change = logs.find((l) => l.changes?.status_id && l.action !== 'CREATE');
    expect(change?.user_id).toBe(actor.auth_id);
    expect(change?.changes).toMatchObject({ status_id: { old: from.id, new: to.id } });
    expect(change?.changes).toHaveProperty('closed_at');
    expect(change?.changes).not.toHaveProperty('deadline_at');
    expect(scheduleForApplication).toHaveBeenCalledWith(
      a.id,
      undefined,
      undefined,
      deadline_at.getTime(),
    );
  });
});

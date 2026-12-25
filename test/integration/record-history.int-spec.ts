import { randomUUID } from 'node:crypto';

import { NotFoundException } from '@nestjs/common';
import type { DataSource } from 'typeorm';

import { Role } from '../../src/common/enums/role.enum';
import type { JwtAccessPayload } from '../../src/common/types/jwt-payload.interface';
import { Application } from '../../src/modules/applications/application.entity';
import { Citizen } from '../../src/modules/applications/citizens/citizen.entity';
import { CrimeMethod } from '../../src/modules/applications/crimes/methods/crime-method.entity';
import { ApplicationDamage } from '../../src/modules/applications/damages/application-damage.entity';
import { District } from '../../src/modules/applications/districts/district.entity';
import { Card } from '../../src/modules/applications/transfers/cards/card.entity';
import { CardPhone } from '../../src/modules/applications/transfers/cards/card-phone.entity';
import { trackCardPhones } from '../../src/modules/applications/transfers/cards/track-card-phones.util';
import { Transfer } from '../../src/modules/applications/transfers/transfer.entity';
import { AuditChangeService } from '../../src/modules/audit/audit-change.service';
import { AuditChangeSubscriber } from '../../src/modules/audit/audit-change.subscriber';
import { type AuditSource, runWithAuditContext } from '../../src/modules/audit/audit-context';
import { AuditDisplayService } from '../../src/modules/audit/audit-display.service';
import { AuditLog } from '../../src/modules/audit/audit-log.entity';
import { EntityChangeLog } from '../../src/modules/audit/entity-change-log.entity';
import { RecordHistoryService } from '../../src/modules/audit/record-history.service';
import { Auth } from '../../src/modules/auth/auth.entity';
import { PhoneEntity } from '../../src/modules/intelligence/entities/phone.entity';
import { RecordViewsService } from '../../src/modules/staff-activity/record-views.service';
import { User } from '../../src/modules/users/user.entity';
import { createIntegrationDataSource, resetAndMigrateDatabase } from './pg-test-harness';

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i;

describe('Record history on real PostgreSQL', () => {
  let ds: DataSource;
  let history: RecordHistoryService;
  let user: User;
  let admin: JwtAccessPayload;
  let officer: JwtAccessPayload;
  let districtA: District;
  let districtB: District;
  let method: CrimeMethod;
  let citizen: Citizen;
  let card: Card;
  let app: Application;
  let other: Application;
  let transfer: Transfer;

  const repo = <T extends object>(cls: new () => T) => ds.getRepository(cls);
  const save = <T extends object>(cls: new () => T, v: object): Promise<T> =>
    repo(cls).save(repo(cls).create(v as never)) as Promise<T>;
  /** Bitta HTTP saqlash: hamma o'zgarish bitta request_id bilan */
  const request = async (
    target: { type: string; id: string } | null,
    work: () => Promise<unknown>,
    source: AuditSource = 'HTTP',
  ) => {
    const request_id = randomUUID();
    await runWithAuditContext(
      { source, request_id, user_id: user.auth_id, username: 'tarix_1', role: Role.STAFF },
      work,
    );
    if (target) {
      await save(AuditLog, {
        user_id: user.auth_id,
        username: 'tarix_1',
        action: 'UPDATE',
        entity_type: target.type,
        entity_id: target.id,
        method: 'PATCH',
        path: '/x',
        status_code: 200,
        is_success: true,
        request_id,
      });
    }
  };
  const of = (a: Application) => ({ type: 'application', id: a.id });
  const read = (a: Application, as = admin, page = 1, limit = 50) =>
    history.getHistory({ entity_type: 'application', entity_id: a.id, page, limit }, as);
  const latest = async (a: Application) => (await read(a)).items[0];

  beforeAll(async () => {
    ds = createIntegrationDataSource();
    await ds.initialize();
    await resetAndMigrateDatabase(ds);
    new AuditChangeSubscriber(ds);
    const display = new AuditDisplayService(ds);
    history = new RecordHistoryService(
      ds,
      new AuditChangeService(repo(EntityChangeLog), repo(User), ds, display),
      display,
    );

    districtA = await save(District, { name: 'Tarix A' });
    districtB = await save(District, { name: 'Tarix B' });
    method = await save(CrimeMethod, { name: 'Soxta bank xodimi', group_name: 'T' });
    const auth = await save(Auth, { username: 'tarix_1', password: 'x', role: Role.STAFF });
    user = await save(User, { auth_id: auth.id, first_name: 'Ali', last_name: 'Karimov' });
    const offAuth = await save(Auth, {
      username: 'tarix_o',
      password: 'x',
      role: Role.DISTRICT_OFFICER,
    });
    await save(User, {
      auth_id: offAuth.id,
      first_name: 'Vali',
      assigned_districts: [districtA],
    });
    admin = { sub: auth.id, username: 'tarix_1', role: Role.SUPER_ADMIN };
    officer = { sub: offAuth.id, username: 'tarix_o', role: Role.DISTRICT_OFFICER };
    card = await save(Card, { card_number: '8600123456781234' });
    citizen = await save(Citizen, { full_name: 'Olimov Olim', district_id: districtA.id });

    const mkApp = (application_number: string, district_id: string) =>
      save(Application, {
        application_number,
        district_id,
        date: new Date('2026-12-20T00:00:00Z'),
        citizen_id: citizen.id,
        created_by_id: user.id,
      });
    const reqId = randomUUID();
    await runWithAuditContext(
      { source: 'HTTP', request_id: reqId, user_id: user.auth_id, username: 'tarix_1' },
      async () => {
        app = await mkApp('T-1', districtA.id);
        transfer = await save(Transfer, {
          application_id: app.id,
          amount: 500000,
          currency: 'UZS',
          sender_card_id: card.id,
        });
      },
    );
    await request(null, async () => {
      other = await mkApp('T-2', districtB.id);
    });
  });

  afterAll(async () => {
    await ds?.destroy();
  });

  it('yaratish bitta blok: «Murojaat kiritildi», ism va rol bilan', async () => {
    const res = await read(app);
    expect(res.meta.total).toBe(1);
    expect(res.tracked_since).toBeNull();
    expect(res.items[0]).toMatchObject({
      actor: 'Karimov Ali',
      action: 'CREATE',
      title: 'Murojaat kiritildi',
      source: null,
    });
    expect(res.items[0].changes.map((c) => [c.entity_type, c.action])).toEqual([
      ['application', 'CREATE'],
      ['transfer', 'CREATE'],
    ]);
  });

  it('bitta saqlash = bitta blok: usul va o‘tkazma summasi, kodlarsiz', async () => {
    await request(of(app), async () => {
      await repo(Application).save({ id: app.id, crime_method_id: method.id });
      await repo(Transfer).save({ id: transfer.id, amount: 700000 });
    });
    const block = await latest(app);
    expect(block.title).toBe('Jinoyat usuli, O‘tkazma: summa');
    expect(block.changes.flatMap((c) => c.fields)).toEqual([
      { field: 'crime_method_id', label: 'Jinoyat usuli', old: null, new: 'Soxta bank xodimi' },
      { field: 'amount', label: 'Summa', old: '500 000', new: '700 000' },
    ]);
  });

  it('fuqaro tahriri faqat uni saqlagan murojaatda ko‘rinadi', async () => {
    const before = (await read(app)).meta.total;
    await request(of(other), () => repo(Citizen).save({ id: citizen.id, address: 'Yangi ko‘cha' }));
    expect((await latest(other)).title).toBe('Fuqaro: manzil');
    expect((await read(app)).meta.total).toBe(before);
  });

  it('ajratilgan o‘tkazmaning keyingi tahriri bu yerda chiqmaydi, yangi joyida chiqadi', async () => {
    const moved = await save(Transfer, { amount: 10, currency: 'UZS' });
    await request(of(app), () => repo(Transfer).save({ id: moved.id, application_id: app.id }));
    expect((await latest(app)).title).toBe('O‘tkazma biriktirildi');
    await request(of(other), () => repo(Transfer).save({ id: moved.id, application_id: other.id }));
    expect((await latest(app)).title).toBe('O‘tkazma ajratildi');
    expect((await latest(other)).title).toBe('O‘tkazma biriktirildi');
    const count = (await read(app)).meta.total;
    await request(null, () => repo(Transfer).save({ id: moved.id, amount: 20 }));
    expect((await read(app)).meta.total).toBe(count);
    expect((await latest(other)).title).toBe('O‘tkazma: summa');
  });

  it('o‘chirilgan o‘tkazma va zarar tarixda qoladi', async () => {
    const damage = await save(ApplicationDamage, { application_id: app.id, amount: 5 });
    await request(of(app), async () => {
      await repo(ApplicationDamage).remove(damage);
      await repo(Transfer).remove(await repo(Transfer).findOneByOrFail({ id: transfer.id }));
    });
    const block = await latest(app);
    expect(block.title.split(', ').sort()).toEqual(['O‘tkazma o‘chirildi', 'Zarar o‘chirildi']);
    const tr = block.changes.find((c) => c.entity_type === 'transfer');
    expect(tr?.fields.find((f) => f.field === 'sender_card_id')?.old).toBe('8600 12** **** 1234');
  });

  it('faqat texnik maydon o‘zgargan saqlash chiqmaydi', async () => {
    const before = (await read(app)).meta.total;
    await request(of(app), () => repo(Application).save({ id: app.id, row_color: 'red' }));
    expect((await read(app)).meta.total).toBe(before);
  });

  it('javobda birorta UUID ko‘rinmaydi va sahifalash bloklar bo‘yicha', async () => {
    const all = await read(app);
    const shown = all.items.map((b) => [
      b.title,
      b.actor,
      b.changes.map((c) => [c.record, c.fields.map((f) => [f.label, f.old, f.new])]),
    ]);
    expect(JSON.stringify(shown)).not.toMatch(UUID);
    const pages = [await read(app, admin, 1, 2), await read(app, admin, 2, 2)];
    expect(pages.flatMap((p) => p.items.map((b) => b.id))).toEqual(
      all.items.slice(0, 4).map((b) => b.id),
    );
    expect(pages[0].meta.total).toBe(all.meta.total);
  });

  it('tuman hodimi: begona murojaat yopiq, begona yozuv nomi ochilmaydi', async () => {
    await expect(read(other, officer)).rejects.toBeInstanceOf(NotFoundException);
    const stranger = await save(Citizen, { full_name: 'Begona Fuqaro', district_id: districtB.id });
    await request(of(app), () =>
      repo(Application).save({
        id: app.id,
        citizen_id: stranger.id,
        parent_application_id: other.id,
      }),
    );
    await request(of(app), () => repo(Application).save({ id: app.id, citizen_id: citizen.id }));
    const text = JSON.stringify((await read(app, officer)).items);
    expect(text).toContain('Olimov Olim');
    expect(text).not.toContain('Begona Fuqaro');
    expect(text).not.toContain('T-2');
    expect(JSON.stringify((await read(app)).items)).toContain('Begona Fuqaro');
  });

  it('jurnaldan oldin yaratilgan yozuvda boshlanish sanasi qaytadi', async () => {
    await ds.query(`UPDATE applications SET created_at = '2020-01-01' WHERE id = $1`, [other.id]);
    expect((await read(other)).tracked_since).toBeInstanceOf(Date);
  });

  it('karta telefoni: biriktirish karta tarixiga niqoblangan holda tushadi', async () => {
    const phone = await save(PhoneEntity, { phone_number: '998901234567', citizen_id: citizen.id });
    const record = await trackCardPhones(ds.manager, card.id);
    await save(CardPhone, { card_id: card.id, phone_id: phone.id, is_active: true });
    await record();
    const log = await repo(EntityChangeLog).findOneOrFail({
      where: { entity_type: 'card', entity_id: card.id, action: 'UPDATE' },
    });
    const names = await new AuditDisplayService(ds).load([log]);
    expect(names.describe(log).fields).toEqual([
      {
        field: 'linked_numbers',
        label: 'Bog‘langan telefonlar',
        old: null,
        new: 'Raqam: ********4567, Egasi: Olimov Olim, Faol: Ha, Turi: SMS-xabarnoma',
      },
    ]);
  });

  it('kim ko‘rgan: 10 daqiqa ichidagi takror bitta, dosye fuqaroga qo‘shiladi', async () => {
    const view = (at: string, action: string, entity_type: string, id: string, path = '/x') =>
      ds.query(
        `INSERT INTO audit_logs (user_id, username, action, entity_type, entity_id, method, path, status_code, is_success, created_at)
         VALUES ($1, 'tarix_1', $2, $3, $4, 'GET', $5, 200, true, $6)`,
        [user.auth_id, action, entity_type, id, path, at],
      );
    await view('2026-12-20T05:00:00Z', 'VIEW_APPLICATION', 'application', app.id);
    await view('2026-12-20T09:00:00Z', 'VIEW_APPLICATION', 'application', app.id);
    const dossier = `/intelligence/dossier/citizen/${citizen.id}`;
    await view('2026-12-20T05:00:00Z', 'VIEW_DOSSIER', 'intelligence', citizen.id, dossier);
    await view('2026-12-20T05:04:00Z', 'VIEW_DOSSIER', 'intelligence', citizen.id, dossier);

    const views = new RecordViewsService(ds);
    expect(await views.getViewers('application', app.id)).toEqual([
      {
        user_id: user.id,
        name: 'Karimov Ali',
        role: 'Navbatchi hodim',
        views: 2,
        first_at: new Date('2026-12-20T05:00:00Z'),
        last_at: new Date('2026-12-20T09:00:00Z'),
      },
    ]);
    expect((await views.getViewers('citizen', citizen.id)).map((v) => v.views)).toEqual([1]);
    expect(await views.getViewers('application', other.id)).toEqual([]);
  });
});

import { randomUUID } from 'node:crypto';

import { NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { DataSource } from 'typeorm';

import { Role } from '../../src/common/enums/role.enum';
import { RolesGuard } from '../../src/common/guards/roles.guard';
import { Application } from '../../src/modules/applications/application.entity';
import { ApplicationStatusHistory } from '../../src/modules/applications/application-status-history.entity';
import { Citizen } from '../../src/modules/applications/citizens/citizen.entity';
import { District } from '../../src/modules/applications/districts/district.entity';
import { AuditChangeService } from '../../src/modules/audit/audit-change.service';
import { AuditDisplayService } from '../../src/modules/audit/audit-display.service';
import { AuditLog } from '../../src/modules/audit/audit-log.entity';
import { EntityChangeLog } from '../../src/modules/audit/entity-change-log.entity';
import { RecordHistoryService } from '../../src/modules/audit/record-history.service';
import { Auth } from '../../src/modules/auth/auth.entity';
import { CriminalCase } from '../../src/modules/criminal-cases/entities/criminal-case.entity';
import { StaffActivityController } from '../../src/modules/staff-activity/staff-activity.controller';
import { StaffOverviewService } from '../../src/modules/staff-activity/staff-overview.service';
import { StaffTimelineService } from '../../src/modules/staff-activity/staff-timeline.service';
import { User } from '../../src/modules/users/user.entity';
import { createIntegrationDataSource, resetAndMigrateDatabase } from './pg-test-harness';

/** Hamma sana Toshkent vaqtida beriladi */
const at = (s: string) => new Date(`${s}+05:00`);
const custom = (startDate: string, endDate = startDate) => ({
  period: 'custom' as const,
  startDate,
  endDate,
});

describe('Staff overview on real PostgreSQL', () => {
  let ds: DataSource;
  let overview: StaffOverviewService;
  let timeline: StaffTimelineService;
  let ali: User;
  let vali: User;
  let idle: User;
  let citizen: Citizen;
  const apps: Application[] = [];

  const save = <T extends object>(cls: new () => T, v: object): Promise<T> =>
    ds.getRepository(cls).save(ds.getRepository(cls).create(v as never)) as Promise<T>;
  const staff = async (username: string, last_name: string, role = Role.STAFF) => {
    const auth = await save(Auth, { username, password: 'x', role });
    return save(User, { auth_id: auth.id, first_name: 'Test', last_name });
  };
  const audit = (who: User | null, when: string, v: Partial<AuditLog>) =>
    save(AuditLog, {
      user_id: who?.auth_id ?? null,
      method: 'GET',
      path: '/x',
      status_code: 200,
      is_success: true,
      created_at: at(when),
      ...v,
    });
  /** Bitta saqlash: audit qatori + o'zgarishlar, bitta request_id */
  const edit = async (
    who: User,
    when: string,
    owner: { type: string; id: string; path?: string } | null,
    logs: Array<[string, string, string, object?]>,
    source = 'HTTP',
  ) => {
    const request_id = randomUUID();
    for (const [entity_type, entity_id, action, changes] of logs) {
      await save(EntityChangeLog, {
        entity_type,
        entity_id,
        action,
        changes: changes ?? { description: { old: 'a', new: 'b' } },
        user_id: who.auth_id,
        username: 'x',
        source,
        request_id,
        created_at: at(when),
      });
    }
    if (owner) {
      await audit(who, when, {
        action: 'UPDATE',
        method: 'PATCH',
        entity_type: owner.type,
        entity_id: owner.id,
        path: owner.path ?? `/${owner.type}s/${owner.id}`,
        request_id,
      });
    }
  };
  const row = async (who: User, q: object) =>
    (await overview.getOverview(q)).items.find((i) => i.id === who.auth_id)!;

  beforeAll(async () => {
    ds = createIntegrationDataSource();
    await ds.initialize();
    await resetAndMigrateDatabase(ds);
    const display = new AuditDisplayService(ds);
    const history = new RecordHistoryService(
      ds,
      new AuditChangeService(
        ds.getRepository(EntityChangeLog),
        ds.getRepository(User),
        ds,
        display,
      ),
      display,
    );
    overview = new StaffOverviewService(ds);
    timeline = new StaffTimelineService(ds, overview, display, history);

    ali = await staff('ish_1', 'Aliyev');
    vali = await staff('Ish_2', 'Valiyev', Role.DISTRICT_OFFICER);
    idle = await staff('ish_3', 'Bekorov');
    const gone = await staff('ish_4', 'Ketgan');
    const district = await save(District, { name: 'Ish Test' });
    citizen = await save(Citizen, { full_name: 'Namuna Fuqaro' });

    const mkApp = async (n: string, who: User, when: string) => {
      const a = await save(Application, {
        application_number: n,
        date: new Date(),
        district_id: district.id,
        created_by_id: who.id,
      });
      await ds.query('UPDATE applications SET created_at = $2 WHERE id = $1', [a.id, at(when)]);
      apps.push(a);
      return a;
    };
    const mkCase = async (n: string, who: User, when: string) => {
      const c = await save(CriminalCase, { case_number: n, created_by_id: who.id });
      await ds.query('UPDATE criminal_cases SET created_at = $2 WHERE id = $1', [c.id, at(when)]);
      return c;
    };

    // --- Jurnal boshlanishidan oldin (1-dekabr): 6 ta ommaviy import va 1 ta qo'lda
    for (let i = 0; i < 6; i++) await mkCase(`ESKI-${i}`, ali, `2026-12-01T10:00:0${i}`);
    await mkCase('QOLDA-1', ali, '2026-12-01T11:00:00');
    await save(ApplicationStatusHistory, {
      application_id: (await mkApp('I-0', vali, '2026-12-01T09:00:00')).id,
      action: 'STATUS_CHANGED',
      changed_by_id: ali.id,
      created_at: at('2026-12-01T12:00:00'),
    });
    await audit(null, '2026-12-01T08:00:00', { action: 'LOGIN_SUCCESS', username: 'ISH_2' });

    // --- 20-dekabr: Ali
    const a1 = await mkApp('I-1', ali, '2026-12-20T00:01:00');
    await edit(ali, '2026-12-20T00:01:00', null, [
      ['application', a1.id, 'CREATE'],
      ['citizen', citizen.id, 'UPDATE'],
    ]);
    const a2 = await mkApp('I-2', ali, '2026-12-19T23:59:00');
    await edit(ali, '2026-12-19T23:59:00', null, [['application', a2.id, 'CREATE']]);
    const own = (id: string) => ({ type: 'application', id });
    // Bitta murojaat ikki marta: 1 ta yozuv; bog'liq karta/o'tkazma alohida sanalmaydi
    await edit(ali, '2026-12-20T10:00:00', own(a1.id), [
      ['application', a1.id, 'UPDATE'],
      ['citizen', citizen.id, 'UPDATE', { full_name: { old: 'A', new: 'B' } }],
    ]);
    await edit(ali, '2026-12-20T10:05:00', own(a1.id), [
      ['application', a1.id, 'UPDATE', { deadline_at: { old: null, new: '2026-12-30' } }],
    ]);
    // Faqat o'tkazma o'zgargan: egasi baribir murojaat
    await edit(ali, '2026-12-20T10:20:00', own(a2.id), [
      ['transfer', randomUUID(), 'UPDATE', { amount: { old: 1, new: 2 } }],
    ]);
    // Faqat texnik maydon, shaxsiy sozlama, ma'lumotnoma yaratish — "o'zgartirgan" emas
    await edit(ali, '2026-12-20T10:30:00', own(apps[0].id), [
      ['application', apps[0].id, 'UPDATE', { row_color: { old: null, new: 'red' } }],
    ]);
    await edit(
      ali,
      '2026-12-20T10:31:00',
      { type: 'notification', id: ali.id, path: '/notifications/preferences' },
      [['user', ali.id, 'UPDATE', { notification_prefs: { old: 1, new: 2 } }]],
    );
    await edit(ali, '2026-12-20T10:32:00', null, [['district', district.id, 'CREATE']]);
    // Import: yangi ish importdan, hodimga 1 ta "import"
    const imported = await mkCase('IMP-1', ali, '2026-12-20T11:00:00');
    await edit(
      ali,
      '2026-12-20T11:00:00',
      null,
      [['criminal_case', imported.id, 'CREATE']],
      'IMPORT',
    );
    await audit(ali, '2026-12-20T11:01:00', {
      action: 'JOB_COMPLETED',
      method: 'JOB',
      entity_type: 'import_job',
      path: '/jobs/excel_import:CRIMINAL_CASES',
      details: { file_name: 'namuna.xlsx', created: 1, updated: 4 },
    });
    // Ko'rish: a1 ikki marta, a2 bir marta, dosye bir marta
    for (const [id, t] of [
      [a1.id, '12:00'],
      [a1.id, '12:15'],
      [a2.id, '12:20'],
    ]) {
      await audit(ali, `2026-12-20T${t}:00`, {
        action: 'VIEW_APPLICATION',
        entity_type: 'application',
        entity_id: id,
        path: `/applications/${id}`,
      });
    }
    await audit(ali, '2026-12-20T12:30:00', {
      action: 'VIEW_DOSSIER',
      entity_type: 'intelligence',
      entity_id: citizen.id,
      path: `/intelligence/dossier/citizen/${citizen.id}`,
    });
    await audit(ali, '2026-12-20T13:00:00', {
      action: 'EXPORT_EXCEL',
      entity_type: 'application',
      path: '/applications/export/excel',
    });
    // Ish emas: AI, muvaffaqiyatsiz
    await audit(ali, '2026-12-20T18:00:00', { action: 'AI_AGENT_QUERY', path: '/agent/tools' });
    await audit(ali, '2026-12-20T18:01:00', {
      action: 'EXPORT_EXCEL',
      path: '/applications/export/excel',
      is_success: false,
    });
    await ds.query(
      `INSERT INTO user_activity_days (user_id, day, first_active_at, last_active_at, active_minutes, sections, hours)
       VALUES ($1, '2026-12-20', $2, $3, 30, '{"applications": 20, "cards": 10}', '{"10": 25, "12": 5}')`,
      [ali.id, at('2026-12-20T10:00:00'), at('2026-12-20T12:30:45')],
    );
    await edit(gone, '2026-12-20T10:00:00', own(a1.id), [['application', a1.id, 'UPDATE']]);
    await ds.query('DELETE FROM auth WHERE id = $1', [gone.auth_id]);
  });

  afterAll(async () => {
    await ds?.destroy();
  });

  it('kunlik ko‘rsatkichlar qo‘lda hisoblangan bilan teng', async () => {
    expect(await row(ali, custom('2026-12-20'))).toEqual({
      id: ali.auth_id,
      name: 'Aliyev Test',
      role: Role.STAFF,
      role_label: expect.any(String),
      last_active_at: at('2026-12-20T13:00:00').toISOString(),
      active: true,
      active_minutes: 30,
      created: 1,
      changed: 2,
      status_changed: 0,
      viewed: 3,
      exported: 1,
      imported: 1,
    });
  });

  it('Toshkent kuni: 23:59 kechaga, 00:01 bugunga', async () => {
    expect((await row(ali, custom('2026-12-19'))).created).toBe(1);
    expect((await row(ali, custom('2026-12-19', '2026-12-20'))).created).toBe(2);
  });

  it('jurnal boshlanishidan oldin: ommaviy import sanalmaydi, yo‘q ma’lumot null', async () => {
    const r = await row(ali, custom('2026-12-01'));
    expect(r).toMatchObject({
      created: 1,
      status_changed: 1,
      changed: null,
      active_minutes: null,
      viewed: 0,
    });
  });

  it('hech narsa qilmagan hodim ro‘yxatda, o‘chirilgani yo‘q; eski kirish login orqali topiladi', async () => {
    const { items } = await overview.getOverview(custom('2026-12-20'));
    expect(items.map((i) => i.name)).toEqual(['Aliyev Test', 'Bekorov Test', 'Valiyev Test']);
    expect(await row(idle, custom('2026-12-20'))).toMatchObject({
      active: false,
      last_active_at: null,
      changed: 0,
      created: 0,
    });
    expect(await row(vali, custom('2026-12-20'))).toMatchObject({
      active: false,
      last_active_at: at('2026-12-01T08:00:00').toISOString(),
    });
    expect((await row(vali, custom('2026-12-01'))).active).toBe(true);
  });

  it('hodim sahifasi umumiy jadval bilan teng, kun/soat yig‘indisi mos', async () => {
    const q = custom('2026-12-18', '2026-12-20');
    const res = await overview.getUser(ali.auth_id, q);
    expect(res.user).toEqual(await row(ali, q));
    expect(res.days.map((d) => [d.day, d.minutes, d.works, d.viewed])).toEqual([
      ['2026-12-18', null, 0, 0],
      ['2026-12-19', null, 1, 0],
      // 1 kiritish + 3 tahrir + 1 ma'lumotnoma + 1 import + 1 eksport
      ['2026-12-20', 30, 7, 4],
    ]);
    expect(res.hours[10]).toEqual({ hour: 10, minutes: 25, works: 4, viewed: 0 });
    expect(res.hours[12]).toEqual({ hour: 12, minutes: 5, works: 0, viewed: 4 });
    expect(res.sections).toEqual([
      { section: 'applications', minutes: 20 },
      { section: 'cards', minutes: 10 },
    ]);
    await expect(overview.getUser(randomUUID(), q)).rejects.toThrow(NotFoundException);
  });

  it('lenta: ketma-ket ishlar birlashadi, nomlar va filtr to‘g‘ri', async () => {
    const all = await timeline.getTimeline(ali.auth_id, custom('2026-12-20'));
    expect(all.items.map((i) => [i.kind, i.count, i.record, i.detail])).toEqual([
      ['export', 1, null, 'Murojaatlar ro‘yxati (Excel)'],
      ['viewed', 1, 'Namuna Fuqaro', null],
      ['viewed', 1, 'I-2', null],
      ['viewed', 2, 'I-1', null],
      [
        'import',
        1,
        null,
        'Excel import: jinoyat ishlari · namuna.xlsx · 1 ta yangi, 4 ta yangilandi',
      ],
      ['other', 1, 'Ish Test', null],
      ['changed', 1, 'I-2', 'O‘tkazma: summa'],
      ['changed', 2, 'I-1', 'Fabula, Muddat, Fuqaro: f.i.sh.'],
      ['created', 1, 'I-1', null],
    ]);
    expect(all.items.every((i) => !/[0-9a-f]{8}-[0-9a-f]{4}/.test(i.detail ?? ''))).toBe(true);
    expect(all.items[3].from).toEqual(at('2026-12-20T12:00:00'));
    expect(all.items[3].deleted).toBe(false);

    const page2 = await timeline.getTimeline(ali.auth_id, {
      ...custom('2026-12-20'),
      page: 2,
      limit: 4,
    });
    expect(page2.meta).toMatchObject({ total: 9, totalPages: 3 });
    expect(page2.items.map((i) => i.kind)).toEqual(['import', 'other', 'changed', 'changed']);

    const views = await timeline.getTimeline(ali.auth_id, {
      ...custom('2026-12-20'),
      kind: 'viewed',
    });
    expect(views.items).toHaveLength(3);
  });

  it('faqat SUPER_ADMIN va BOSS kira oladi', () => {
    const guard = new RolesGuard(new Reflector());
    const can = (method: 'getOverview' | 'getUser' | 'getTimeline', role: Role) => {
      try {
        return guard.canActivate({
          getHandler: () => Reflect.get(StaffActivityController.prototype, method) as unknown,
          getClass: () => StaffActivityController,
          switchToHttp: () => ({ getRequest: () => ({ user: { sub: 'x', role } }) }),
        } as never);
      } catch {
        return false;
      }
    };
    for (const m of ['getOverview', 'getUser', 'getTimeline'] as const) {
      expect([Role.SUPER_ADMIN, Role.BOSS].map((r) => can(m, r))).toEqual([true, true]);
      expect([Role.STAFF, Role.DISTRICT_OFFICER, Role.ADMIN].map((r) => can(m, r))).toEqual([
        false,
        false,
        false,
      ]);
    }
  });
});

import { randomUUID } from 'node:crypto';

import type { DataSource } from 'typeorm';

import { Role } from '../../src/common/enums/role.enum';
import { Application } from '../../src/modules/applications/application.entity';
import { Citizen } from '../../src/modules/applications/citizens/citizen.entity';
import { CrimeMethod } from '../../src/modules/applications/crimes/methods/crime-method.entity';
import { District } from '../../src/modules/applications/districts/district.entity';
import { Transfer } from '../../src/modules/applications/transfers/transfer.entity';
import { AuditChangeService } from '../../src/modules/audit/audit-change.service';
import { AuditChangeSubscriber } from '../../src/modules/audit/audit-change.subscriber';
import { type AuditSource, runWithAuditContext } from '../../src/modules/audit/audit-context';
import { AuditDisplayService } from '../../src/modules/audit/audit-display.service';
import { fieldLabel } from '../../src/modules/audit/audit-labels';
import { EntityChangeLog } from '../../src/modules/audit/entity-change-log.entity';
import { RecordHistoryService } from '../../src/modules/audit/record-history.service';
import { SystemSetting } from '../../src/modules/audit/system-setting.entity';
import { Auth } from '../../src/modules/auth/auth.entity';
import { CriminalCase } from '../../src/modules/criminal-cases/entities/criminal-case.entity';
import { DetectedCrime } from '../../src/modules/detected-crimes/entities/detected-crime.entity';
import { Notification } from '../../src/modules/notifications/notification.entity';
import { NotificationsService } from '../../src/modules/notifications/notifications.service';
import type { ChangeLine } from '../../src/modules/notifications/record-change.util';
import {
  RecordChangeNotifier,
  type RecordTarget,
} from '../../src/modules/notifications/record-change-notifier.service';
import { RecordSectionsService } from '../../src/modules/notifications/record-sections';
import { ResponsibilityMatchService } from '../../src/modules/responsibilities/responsibility-match.service';
import { UserResponsibility } from '../../src/modules/responsibilities/user-responsibility.entity';
import { User } from '../../src/modules/users/user.entity';
import { createIntegrationDataSource, resetAndMigrateDatabase } from './pg-test-harness';

describe('Change notifications on real PostgreSQL', () => {
  let ds: DataSource;
  let notifier: RecordChangeNotifier;
  let notifications: NotificationsService;
  let sections: RecordSectionsService;
  let actor: User;
  let officer: User;
  let regional: User;
  let method: CrimeMethod;
  let otherMethod: CrimeMethod;
  let districtA: District;
  let districtB: District;
  let citizen: Citizen;

  const repo = <T extends object>(cls: new () => T) => ds.getRepository(cls);
  const save = <T extends object>(cls: new () => T, v: object): Promise<T> =>
    repo(cls).save(repo(cls).create(v as never)) as Promise<T>;

  /** Interceptor qiladigan ish: oldingi mas'ullar -> saqlash -> xabarlar */
  const request = async (
    target: RecordTarget | null,
    work: () => Promise<unknown>,
    {
      by = actor,
      source = 'HTTP',
      request_id = randomUUID(),
    }: { by?: User; source?: AuditSource; request_id?: string } = {},
  ) => {
    await repo(Notification).clear();
    const since = new Date();
    const before = target ? await notifier.responsibleBefore(target) : null;
    await runWithAuditContext({ source, request_id, user_id: by.auth_id, role: Role.STAFF }, work);
    await notifier.notifyRequest({
      request_id,
      source,
      user_id: by.auth_id,
      since,
      target,
      before,
    });
    return repo(Notification).find({ order: { created_at: 'ASC' } });
  };
  const to = (list: Notification[], u: User) => list.filter((n) => n.user_id === u.id);
  const linesOf = (n: Notification) =>
    (n.metadata?.changes as ChangeLine[]).map((l) => [l.key, l.old, l.new]);

  const mkApp = (over: object = {}) =>
    save(Application, {
      application_number: `X-${randomUUID().slice(0, 6)}`,
      district_id: districtA.id,
      date: new Date('2026-12-20T00:00:00Z'),
      citizen_id: citizen.id,
      crime_method_id: method.id,
      ...over,
    });
  const appTarget = (a: Application): RecordTarget => ({ kind: 'APPLICATION', id: a.id });
  const setPrefs = (u: User, prefs: object) =>
    repo(User).update(u.id, { notification_prefs: prefs });

  beforeAll(async () => {
    ds = createIntegrationDataSource();
    await ds.initialize();
    await resetAndMigrateDatabase(ds);
    new AuditChangeSubscriber(ds);
    const display = new AuditDisplayService(ds);
    const history = new RecordHistoryService(
      ds,
      new AuditChangeService(repo(EntityChangeLog), repo(User), ds, display),
      display,
    );
    const match = new ResponsibilityMatchService(ds);
    sections = new RecordSectionsService(display);
    const bot = { escapeHtml: (s: string) => s, sendMessage: jest.fn().mockResolvedValue(true) };
    notifications = new NotificationsService(
      repo(Notification),
      repo(User),
      repo(SystemSetting),
      repo(Application),
      bot as never,
      {} as never,
      match,
      sections,
    );
    notifier = new RecordChangeNotifier(ds, match, history, display, notifications, bot as never);

    districtA = await save(District, { name: 'Sinov A' });
    districtB = await save(District, { name: 'Sinov B' });
    method = await save(CrimeMethod, { name: 'Sinov usuli', group_name: 'T' });
    otherMethod = await save(CrimeMethod, { name: 'Boshqa usul', group_name: 'T' });
    citizen = await save(Citizen, { full_name: 'Sinov Fuqaro', district_id: districtA.id });
    const mkUser = async (username: string, role: Role, districts: District[] = []) => {
      const auth = await save(Auth, { username, password: 'x', role });
      return save(User, {
        auth_id: auth.id,
        first_name: username,
        last_name: 'Sinov',
        assigned_districts: districts,
      });
    };
    actor = await mkUser('actor', Role.STAFF);
    officer = await mkUser('officer', Role.DISTRICT_OFFICER, [districtA]);
    regional = await mkUser('regional', Role.STAFF);
    for (const u of [actor, officer, regional]) {
      for (const entity_type of ['APPLICATION', 'CRIMINAL_CASE', 'DETECTED_CRIME']) {
        await save(UserResponsibility, {
          user_id: u.id,
          entity_type,
          criterion: 'CRIME_METHOD',
          crime_method_id: method.id,
        });
      }
    }
  });

  afterAll(async () => {
    await ds?.destroy();
  });
  beforeEach(async () => {
    for (const u of [actor, officer, regional]) await setPrefs(u, {});
  });

  it('saving without a change tells nobody', async () => {
    const a = await mkApp();
    const sent = await request(appTarget(a), async () => {
      const again = await repo(Application).findOneByOrFail({ id: a.id });
      await repo(Application).save(again);
    });
    expect(sent).toEqual([]);
  });

  it('fields missing from the request are not reported as removed', async () => {
    const a = await mkApp({ extension_reason: 'Asos', decision_number: '7' });
    const sent = await request(appTarget(a), async () => {
      // Forma yubormagan maydonlar DTO orqali `undefined` bo'lib keladi, bog'lanish esa null
      const loaded = await repo(Application).findOneOrFail({
        where: { id: a.id },
        relations: { criminal_case: true },
      });
      Object.assign(loaded, { extension_reason: undefined, decision_number: undefined });
      await repo(Application).save(loaded);
    });
    expect(sent).toEqual([]);
    expect(await repo(EntityChangeLog).countBy({ entity_id: a.id, action: 'UPDATE' })).toBe(0);
    const stored = await repo(Application).findOneByOrFail({ id: a.id });
    expect([stored.extension_reason, stored.decision_number]).toEqual(['Asos', '7']);
  });

  it('says what changed, from what to what, who and why; not to the person who did it', async () => {
    const a = await mkApp({ decision_number: '11' });
    const sent = await request(appTarget(a), async () => {
      a.decision_number = '12';
      a.description = 'yangi matn';
      await repo(Application).save(a);
    });
    expect(to(sent, actor)).toEqual([]);
    expect(sent.map((n) => n.user_id).sort()).toEqual([officer.id, regional.id].sort());
    const [n] = to(sent, regional);
    expect(n.type).toBe('RECORD_CHANGED');
    // Matn boshida o'chiq — faqat qaror raqami
    expect(linesOf(n)).toEqual([['decision_number', '11', '12']]);
    expect(n.title).toContain(a.application_number);
    expect(n.message).toContain('11 → 12');
    expect(n.message).toContain('actor');
    expect(n.message).toContain('Sababi: Usul: Sinov usuli');
    expect(n.link_url).toBe(`/applications/${a.id}?change=${String(n.metadata?.change_id)}`);
  });

  it('follows each person’s own choice of fields', async () => {
    const a = await mkApp();
    await setPrefs(regional, {
      changes: { APPLICATION: { description: true, decision_number: false } },
    });
    const sent = await request(appTarget(a), async () => {
      a.decision_number = '5';
      a.description = 'matn';
      await repo(Application).save(a);
    });
    expect(linesOf(to(sent, regional)[0])).toEqual([['description', null, 'matn']]);
    expect(linesOf(to(sent, officer)[0])).toEqual([['decision_number', null, '5']]);

    const quiet = await request(appTarget(a), async () => {
      a.decision_number = '6';
      await repo(Application).save(a);
    });
    expect(to(quiet, regional)).toEqual([]);
  });

  it('works the same for initiated and detected crimes', async () => {
    const c = await save(CriminalCase, {
      case_number: 'JI-1',
      external_stat_id: 'S-1',
      crime_method_id: method.id,
      district_id: districtA.id,
      procedural_stage: null,
      damage_amount: 100,
    });
    const sentCase = await request({ kind: 'CRIMINAL_CASE', id: c.id }, () =>
      repo(CriminalCase).save({ id: c.id, damage_amount: 2500000 } as never),
    );
    expect(linesOf(to(sentCase, officer)[0])).toEqual([['damage_amount', '100', '2 500 000']]);

    const d = await save(DetectedCrime, {
      criminal_case_id: c.id,
      detected_at: new Date('2026-12-20T00:00:00Z'),
    });
    const sentDetected = await request({ kind: 'DETECTED_CRIME', id: d.id }, () =>
      repo(DetectedCrime).save({ id: d.id, mjtk_article: '155-modda' } as never),
    );
    expect(to(sentDetected, officer)[0].link_url).toMatch(`/detected-crimes/${d.id}?change=`);
  });

  it('a transfer added from another page still reaches the owner of the record', async () => {
    const a = await mkApp();
    const sent = await request(null, () =>
      save(Transfer, { application_id: a.id, amount: 1500000, currency: 'UZS' }),
    );
    expect(linesOf(to(sent, officer)[0])).toEqual([['transfer:add', null, '1 500 000 UZS']]);
  });

  it('a new record is not reported as changed', async () => {
    const sent = await request(null, async () => {
      const a = await mkApp();
      a.decision_number = '1';
      await repo(Application).save(a);
      await save(Transfer, { application_id: a.id, amount: 5, currency: 'UZS' });
    });
    expect(sent).toEqual([]);
  });

  it('tells who the record became, and stopped being, responsible for', async () => {
    const a = await mkApp({ crime_method_id: otherMethod.id });
    const gained = await request(appTarget(a), async () => {
      a.crime_method_id = method.id;
      await repo(Application).save(a);
    });
    expect(to(gained, regional).map((n) => n.type)).toEqual(['NEW_APPLICATION']);
    expect(to(gained, regional)[0].title).toContain('Sizga tegishli bo‘ldi');

    const lost = await request(appTarget(a), async () => {
      a.crime_method_id = otherMethod.id;
      a.decision_number = '9';
      await repo(Application).save(a);
    });
    const [n] = to(lost, regional);
    expect(n.type).toBe('RESPONSIBILITY_LOST');
    expect(linesOf(n)).toEqual([['crime_method_id', 'Sinov usuli', 'Boshqa usul']]);
  });

  it('a district officer who loses the record gets no link and no foreign record names', async () => {
    const a = await mkApp();
    const sent = await request(appTarget(a), async () => {
      a.district_id = districtB.id;
      await repo(Application).save(a);
    });
    const [n] = to(sent, officer);
    expect(n.type).toBe('RESPONSIBILITY_LOST');
    expect(n.link_url).toBeNull();
    expect(to(sent, regional)[0].type).toBe('RECORD_CHANGED');
  });

  it('deletion is reported to the people who were responsible', async () => {
    const a = await mkApp();
    const sent = await request(appTarget(a), async () => {
      a.is_deleted = true;
      a.deleted_at = new Date();
      await repo(Application).save(a);
    });
    const [n] = to(sent, officer);
    expect(n.type).toBe('RECORD_CHANGED');
    expect(linesOf(n)).toEqual([['record:delete', null, null]]);
    expect(n.title).toContain('o‘chirildi');
    expect(n.link_url).toBeNull();
  });

  it('a bulk action gives one summary per person', async () => {
    const apps = await Promise.all(Array.from({ length: 7 }, () => mkApp()));
    const sent = await request(
      null,
      async () => {
        for (const a of apps) await repo(Application).save({ id: a.id, decision_number: 'B' });
      },
      { source: 'IMPORT' },
    );
    expect(sent).toHaveLength(2);
    expect(to(sent, officer)[0].title).toBe('Sizga tegishli 7 ta murojaat o‘zgardi');
    expect(to(sent, officer)[0].message).toContain('7 ta');
  });

  it('a repeated request id does not bring old changes back', async () => {
    const a = await mkApp();
    const request_id = randomUUID();
    await request(
      appTarget(a),
      async () => {
        a.decision_number = '1';
        await repo(Application).save(a);
      },
      { request_id },
    );
    await new Promise((r) => setTimeout(r, 1100));
    expect(await request(appTarget(a), () => Promise.resolve(), { request_id })).toEqual([]);
  });

  it('turning the bell off for a section clears only that section', async () => {
    await repo(Notification).clear();
    for (const entity_type of ['APPLICATION', 'CRIMINAL_CASE']) {
      await save(Notification, {
        user_id: regional.id,
        type: 'RECORD_CHANGED',
        title: entity_type,
        message: '-',
        metadata: { entity_type },
      });
    }
    await expect(
      notifications.updateMyPreferences(regional.auth_id, {
        channels: { 'changed:APPLICATION': { bell: false } },
      }),
    ).rejects.toThrow(); // bot sozlamasi bu testda yo'q, lekin yozish undan oldin tugaydi
    const rows = await repo(Notification).find({ order: { title: 'ASC' } });
    expect(rows.map((r) => [r.title, r.is_read])).toEqual([
      ['APPLICATION', true],
      ['CRIMINAL_CASE', false],
    ]);
  });

  it('every field offered in the settings has a readable name', () => {
    for (const s of sections.getCatalog()) {
      const fields = s.groups.flatMap((g) => g.fields);
      expect(fields.length).toBeGreaterThan(20);
      expect(new Set(fields.map((f) => f.key)).size).toBe(fields.length);
      expect(fields.filter((f) => !f.label || f.label.includes('_') || f.label === f.key)).toEqual(
        [],
      );
      // Yangi ustun jimgina "Boshqa"ga tushganini ko'rib, guruhini tanlash uchun
      expect(s.groups.find((g) => g.key === 'other')?.fields.map((f) => f.key)).toMatchSnapshot(
        s.kind,
      );
    }
    expect(fieldLabel('application', 'status_id')).toBeTruthy();
  });
});

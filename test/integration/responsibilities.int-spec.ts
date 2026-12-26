import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import type { DataSource } from 'typeorm';

import { Role } from '../../src/common/enums/role.enum';
import type { JwtAccessPayload } from '../../src/common/types/jwt-payload.interface';
import { Application } from '../../src/modules/applications/application.entity';
import { Crime } from '../../src/modules/applications/crimes/crime.entity';
import { CrimeMethod } from '../../src/modules/applications/crimes/methods/crime-method.entity';
import { ApplicationDamage } from '../../src/modules/applications/damages/application-damage.entity';
import { District } from '../../src/modules/applications/districts/district.entity';
import { Card } from '../../src/modules/applications/transfers/cards/card.entity';
import { Transfer } from '../../src/modules/applications/transfers/transfer.entity';
import { SystemSetting } from '../../src/modules/audit/system-setting.entity';
import { Auth } from '../../src/modules/auth/auth.entity';
import { CriminalCase } from '../../src/modules/criminal-cases/entities/criminal-case.entity';
import { DetectedCrime } from '../../src/modules/detected-crimes/entities/detected-crime.entity';
import { Notification } from '../../src/modules/notifications/notification.entity';
import { NotificationsService } from '../../src/modules/notifications/notifications.service';
import { ResponsibilitiesService } from '../../src/modules/responsibilities/responsibilities.service';
import type {
  ResponsibilityEntityType,
  ResponsibilityInput,
} from '../../src/modules/responsibilities/responsibility.types';
import { ResponsibilityMatchService } from '../../src/modules/responsibilities/responsibility-match.service';
import { UserResponsibility } from '../../src/modules/responsibilities/user-responsibility.entity';
import { User } from '../../src/modules/users/user.entity';
import { createIntegrationDataSource, resetAndMigrateDatabase } from './pg-test-harness';

const ALIAS = { APPLICATION: 'app', CRIMINAL_CASE: 'cc', DETECTED_CRIME: 'dc' } as const;
const ENTITY = {
  APPLICATION: Application,
  CRIMINAL_CASE: CriminalCase,
  DETECTED_CRIME: DetectedCrime,
} as const;
const KINDS = Object.keys(ENTITY) as ResponsibilityEntityType[];

describe('Responsibilities on real PostgreSQL', () => {
  let ds: DataSource;
  let match: ResponsibilityMatchService;
  let service: ResponsibilitiesService;
  let notifications: NotificationsService;
  let districtA: District;
  let districtB: District;
  let method: CrimeMethod;
  let otherMethod: CrimeMethod;
  let crime: Crime;
  let otherCrime: Crime;
  let root: User;
  let officerA: User;
  let officerB: User;
  let staff: User;
  const rec: Record<ResponsibilityEntityType, Record<string, string>> = {
    APPLICATION: {},
    CRIMINAL_CASE: {},
    DETECTED_CRIME: {},
  };

  const as = (u: User, role: Role): JwtAccessPayload => ({ sub: u.auth_id, username: 'x', role });
  const mkUser = async (name: string, role: Role, districts: District[], isRoot = false) => {
    const auth = await ds
      .getRepository(Auth)
      .save(
        ds.getRepository(Auth).create({ username: name, password: 'x', role, is_root: isRoot }),
      );
    return ds.getRepository(User).save(
      ds.getRepository(User).create({
        auth_id: auth.id,
        first_name: name,
        assigned_districts: districts,
      }),
    );
  };
  const setItems = async (u: User, items: ResponsibilityInput[]) => {
    await ds.getRepository(UserResponsibility).delete({ user_id: u.id });
    if (items.length) await service.saveMine(u.auth_id, items, true);
  };
  /** "Menga tegishli" ro'yxati (tuman cheklovini ro'yxat so'rovining o'zi qo'yadi) */
  const mineIds = async (u: User, kind: ResponsibilityEntityType, scoped: District[] | null) => {
    const a = ALIAS[kind];
    const qb = ds.getRepository<{ id: string }>(ENTITY[kind]).createQueryBuilder(a);
    qb.where(`${a}.is_deleted = false`);
    if (kind === 'DETECTED_CRIME') qb.innerJoin('dc.criminal_case', 'cc');
    if (scoped) {
      const ids = scoped.map((d) => d.id);
      qb.andWhere(
        kind === 'APPLICATION'
          ? 'app.district_id IN (:...ids)'
          : '(cc.district_id IN (:...ids) OR cc.cyber_district_id IN (:...ids))',
        { ids },
      );
    }
    await match.applyMineFilter(qb, kind, a, u.auth_id);
    return (await qb.getMany()).map((r) => r.id).sort();
  };
  const matchedIds = async (u: User, kind: ResponsibilityEntityType) =>
    (await match.findMatches(kind, Object.values(rec[kind])))
      .filter((m) => m.user_id === u.id)
      .map((m) => m.record_id)
      .sort();
  const ids = (kind: ResponsibilityEntityType, ...keys: string[]) =>
    keys.map((k) => rec[kind][k]).sort();
  const notes = (u: User) =>
    ds.getRepository(Notification).find({ where: { user_id: u.id }, order: { created_at: 'ASC' } });

  beforeAll(async () => {
    ds = createIntegrationDataSource();
    await ds.initialize();
    await resetAndMigrateDatabase(ds);

    match = new ResponsibilityMatchService(ds);
    notifications = new NotificationsService(
      ds.getRepository(Notification),
      ds.getRepository(User),
      ds.getRepository(SystemSetting),
      ds.getRepository(Application),
      { escapeHtml: (s: string) => s, sendMessage: () => Promise.resolve(true) } as never,
      {} as never,
      match,
      {} as never,
    );
    service = new ResponsibilitiesService(
      ds.getRepository(UserResponsibility),
      ds.getRepository(User),
      ds.getRepository(Auth),
      ds,
      notifications,
    );

    const save = <T extends object>(cls: new () => T, v: object): Promise<T> =>
      ds.getRepository(cls).save(ds.getRepository(cls).create(v as never)) as Promise<T>;
    districtA = await save(District, { name: 'Mas Test A' });
    districtB = await save(District, { name: 'Mas Test B' });
    method = await save(CrimeMethod, { name: 'Mas usul 1', group_name: 'T' });
    otherMethod = await save(CrimeMethod, { name: 'Mas usul 2', group_name: 'T' });
    crime = await save(Crime, { article: '901-modda', title: 'T1', scope: 'APPLICATION' });
    otherCrime = await save(Crime, { article: '902-modda', title: 'T2', scope: 'APPLICATION' });
    root = await mkUser('root_x', Role.SUPER_ADMIN, [], true);
    officerA = await mkUser('officer_a', Role.DISTRICT_OFFICER, [districtA]);
    officerB = await mkUser('officer_b', Role.DISTRICT_OFFICER, [districtB]);
    staff = await mkUser('staff_x', Role.STAFF, []);

    const shared = await save(Card, { card_number: '8600111122223333' });
    const lonely = await save(Card, { card_number: '8600111122224444' });
    const ownPair = await save(Card, { card_number: '8600111122225555' });

    for (const kind of ['APPLICATION', 'CRIMINAL_CASE'] as const) {
      const base = (n: string) =>
        kind === 'APPLICATION'
          ? { application_number: `M-${n}`, date: new Date() }
          : { case_number: `CC-${n}` };
      const amount = (v: number) => (kind === 'CRIMINAL_CASE' ? { damage_amount: v } : {});
      const mk = async (key: string, extra: object) => {
        const row = await save(ENTITY[kind] as new () => { id: string }, {
          ...base(key),
          district_id: districtA.id,
          ...extra,
        });
        rec[kind][key] = row.id;
        return row.id;
      };
      const fk = kind === 'APPLICATION' ? 'application_id' : 'criminal_case_id';
      await mk('method', { crime_method_id: method.id, crime_id: otherCrime.id });
      await mk('crime', { crime_id: crime.id, crime_method_id: otherMethod.id });
      await mk('methodB', { crime_method_id: method.id, district_id: districtB.id });
      const big = await mk('big', amount(60_000_000));
      if (kind === 'APPLICATION') {
        await save(ApplicationDamage, { application_id: big, amount: 60_000_000, currency: 'UZS' });
      }
      await mk('small', amount(1_000_000));
      const card = await mk('sharedCard', {});
      await save(Transfer, { [fk]: card, receiver_card_id: shared.id, amount: 10 });
      const alone = await mk('lonelyCard', {});
      await save(Transfer, { [fk]: alone, receiver_card_id: lonely.id, amount: 10 });
      // Yagona kartali yozuvlar bir-biriga takroriy bo'lib qolmasin
      if (kind === 'APPLICATION') {
        await ds.query(`DELETE FROM transfers WHERE receiver_card_id = $1`, [lonely.id]);
      }
      const deleted = await mk('deleted', { crime_method_id: method.id });
      await ds.getRepository(ENTITY[kind]).update(deleted, { is_deleted: true });
    }
    // Aniqlangan jinoyat — shu ishlarning o'zi: usul, summa, karta ishdan o'qiladi
    for (const [key, criminal_case_id] of Object.entries(rec.CRIMINAL_CASE)) {
      const row = await save(DetectedCrime, {
        case_number: `DC-${key}`,
        criminal_case_id,
        detected_at: new Date(),
        is_deleted: key === 'deleted',
      });
      rec.DETECTED_CRIME[key] = row.id;
    }
    // Murojaat va o'zining jinoyat ishi bitta karta bilan — takroriy EMAS
    const caseId = (await save(CriminalCase, { case_number: 'CC-own', district_id: districtA.id }))
      .id;
    const appId = (
      await save(Application, {
        application_number: 'M-own',
        district_id: districtA.id,
        criminal_case_id: caseId,
      })
    ).id;
    await save(Transfer, { criminal_case_id: caseId, receiver_card_id: ownPair.id, amount: 10 });
    await save(Transfer, { application_id: appId, receiver_card_id: ownPair.id, amount: 10 });
    rec.CRIMINAL_CASE.own = caseId;
    rec.APPLICATION.own = appId;
  });

  afterAll(async () => {
    if (ds?.isInitialized) await ds.destroy();
  });

  describe.each(KINDS)('%s', (kind) => {
    const cases: Array<[string, () => Omit<ResponsibilityInput, 'entity_type'>, string[]]> = [
      [
        'CRIME_METHOD',
        () => ({ criterion: 'CRIME_METHOD', crime_method_id: method.id }),
        ['method'],
      ],
      ['CRIME', () => ({ criterion: 'CRIME', crime_id: crime.id }), ['crime']],
      ['MIN_AMOUNT', () => ({ criterion: 'MIN_AMOUNT', min_amount: 50_000_000 }), ['big']],
      ['REPEAT', () => ({ criterion: 'REPEAT' }), ['sharedCard']],
    ];

    it.each(cases)(
      '%s: notification recipients equal the "Menga tegishli" list, inside own district',
      async (_name, item, expected) => {
        await setItems(officerA, [{ entity_type: kind, ...item() }]);
        const viaNotice = await matchedIds(officerA, kind);
        expect(viaNotice).toEqual(ids(kind, ...expected));
        expect(await mineIds(officerA, kind, [districtA])).toEqual(viaNotice);
      },
    );

    it('combines criteria with OR and gives one match with every reason', async () => {
      await setItems(officerA, [
        { entity_type: kind, criterion: 'CRIME_METHOD', crime_method_id: method.id },
        { entity_type: kind, criterion: 'CRIME', crime_id: otherCrime.id },
        { entity_type: kind, criterion: 'MIN_AMOUNT', min_amount: 50_000_000 },
      ]);
      expect(await mineIds(officerA, kind, [districtA])).toEqual(ids(kind, 'method', 'big'));
      const [m] = await match.findMatches(kind, [rec[kind].method]);
      expect(m.reasons.sort()).toEqual(['Modda: 902-modda', 'Usul: Mas usul 1']);
      await setItems(officerA, []);
    });

    it('province-level staff match every district; other kinds stay separate', async () => {
      await setItems(staff, [
        { entity_type: kind, criterion: 'CRIME_METHOD', crime_method_id: method.id },
      ]);
      expect(await matchedIds(staff, kind)).toEqual(ids(kind, 'method', 'methodB'));
      expect(await mineIds(staff, kind, null)).toEqual(ids(kind, 'method', 'methodB'));
      for (const other of KINDS.filter((k) => k !== kind)) {
        expect(await matchedIds(staff, other)).toEqual([]);
        expect(await mineIds(staff, other, null)).toEqual([]);
      }
      await setItems(staff, []);
    });
  });

  describe('who may change what', () => {
    const app = (id: string): ResponsibilityInput => ({
      entity_type: 'APPLICATION',
      criterion: 'CRIME_METHOD',
      crime_method_id: id,
    });

    beforeEach(async () => {
      await ds.getRepository(UserResponsibility).delete({ user_id: officerA.id });
      await ds.query('DELETE FROM notifications');
      await service.saveForUser(as(root, Role.SUPER_ADMIN), officerA.auth_id, [app(method.id)]);
    });

    it('admin assignment is told to the person', async () => {
      const [n] = await notes(officerA);
      expect(n.type).toBe('RESPONSIBILITY_ASSIGNED');
      expect(n.message).toContain('Usul: Mas usul 1');
    });

    it('adding own responsibility needs no warning and keeps the admin row', async () => {
      const { items } = await service.saveMine(
        officerA.auth_id,
        [app(method.id), app(otherMethod.id)],
        false,
      );
      expect(items.map((i) => [i.crime_method_id, i.source]).sort()).toEqual(
        [
          [method.id, 'ADMIN'],
          [otherMethod.id, 'SELF'],
        ].sort(),
      );
      expect(await notes(root)).toHaveLength(0);
    });

    it('removing an admin row: 409 and nothing saved; confirmed: saved and admins are told', async () => {
      await expect(
        service.saveMine(officerA.auth_id, [app(otherMethod.id)], false),
      ).rejects.toMatchObject({
        constructor: ConflictException,
        response: { code: 'ADMIN_RESPONSIBILITY', items: [{ label: 'Usul: Mas usul 1' }] },
      });
      expect((await service.getForAuth(officerA.auth_id)).items).toHaveLength(1);
      expect(await notes(root)).toHaveLength(0);

      await service.saveMine(officerA.auth_id, [app(otherMethod.id)], true);
      const [n] = await notes(root);
      expect(n.type).toBe('RESPONSIBILITY_CHANGED');
      expect(n.title).toContain('officer_a');
      expect(n.message).toContain('olib tashlandi: Usul: Mas usul 1');
      expect(n.message).toContain('qo‘shildi: Usul: Mas usul 2');
    });

    it('rejects non-root callers, unknown references and two amount limits', async () => {
      await expect(
        service.saveForUser(as(staff, Role.STAFF), officerA.auth_id, []),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        service.saveMine(officerA.auth_id, [app(method.id), app(root.id)], false),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.saveMine(
          officerA.auth_id,
          [
            app(method.id),
            { entity_type: 'APPLICATION', criterion: 'MIN_AMOUNT', min_amount: 1 },
            { entity_type: 'APPLICATION', criterion: 'MIN_AMOUNT', min_amount: 2 },
          ],
          false,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('bulk add/remove touches only the given items and replaces the amount limit', async () => {
      const user_ids = [officerA.auth_id, officerB.auth_id];
      const amount = (v: number): ResponsibilityInput => ({
        entity_type: 'APPLICATION',
        criterion: 'MIN_AMOUNT',
        min_amount: v,
      });
      const caller = as(root, Role.SUPER_ADMIN);
      await service.bulk(caller, { action: 'add', user_ids, items: [app(method.id), amount(10)] });
      await service.bulk(caller, { action: 'add', user_ids, items: [amount(20)] });
      const res = await service.bulk(caller, {
        action: 'remove',
        user_ids,
        items: [app(method.id)],
      });
      expect(res).toEqual({ changed_users: 2 });
      for (const id of user_ids) {
        const { items } = await service.getForAuth(id);
        expect(items.map((i) => [i.criterion, i.min_amount])).toEqual([['MIN_AMOUNT', 20]]);
      }
      const overview = await service.getOverview(caller);
      expect(overview.assignments).toHaveLength(2);
      expect(overview.counts.length).toBeGreaterThan(0);
    });
  });

  it('daily digest: everyone gets their own scope, leaders get the whole system', async () => {
    await ds.query('DELETE FROM notifications');
    await setItems(officerA, [
      { entity_type: 'CRIMINAL_CASE', criterion: 'CRIME_METHOD', crime_method_id: method.id },
    ]);
    await setItems(officerB, []);
    const noDistrict = await mkUser('officer_none', Role.DISTRICT_OFFICER, []);

    expect(await notifications.sendDailyDigest()).toEqual({ sentCount: 4 });

    const text = async (u: User) => (await notes(u))[0]?.message ?? null;
    const alive = async (table: string) =>
      Number(
        (
          await ds.query<Array<{ c: string }>>(
            `SELECT COUNT(*) c FROM ${table} WHERE NOT is_deleted`,
          )
        )[0].c,
      );
    expect(await text(root)).toContain(`Bugungi murojaatlar: ${await alive('applications')} ta`);
    expect(await text(root)).toContain(`jinoyatlar: ${await alive('criminal_cases')} ta`);
    expect(await text(officerB)).toContain('Bugungi murojaatlar: 1 ta');
    expect(await text(officerB)).toContain('Aniqlangan jinoyatlar: 1 ta');
    expect(await text(officerB)).not.toContain('Sizga tegishli');
    expect(await text(officerA)).toContain('Sizga tegishli: 1 ta yangi');
    expect(await text(officerA)).toMatch(/Umumiy zarar: 60.000.0\d0 so‘m/);
    expect(await text(noDistrict)).toBeNull();
  });

  it('creating a criminal case notifies only the responsible person', async () => {
    await ds.query('DELETE FROM notifications');
    await notifications.onRecordCreated('CRIMINAL_CASE', rec.CRIMINAL_CASE.method, root.auth_id);
    const all = await ds.getRepository(Notification).find();
    expect(all.map((n) => [n.user_id, n.type, n.link_url])).toEqual([
      [officerA.id, 'NEW_CRIMINAL_CASE', `/criminal-cases/${rec.CRIMINAL_CASE.method}`],
    ]);
    expect(all[0].message).toContain('Sababi: Usul: Mas usul 1');
  });
});

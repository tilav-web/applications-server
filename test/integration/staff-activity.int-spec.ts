import type { DataSource, EntityManager } from 'typeorm';

import { Role } from '../../src/common/enums/role.enum';
import { loadStaffDirectory } from '../../src/common/utils/staff-identity.util';
import { Application } from '../../src/modules/applications/application.entity';
import { ApplicationDamage } from '../../src/modules/applications/damages/application-damage.entity';
import { replaceDamages } from '../../src/modules/applications/damages/replace-damages.util';
import { District } from '../../src/modules/applications/districts/district.entity';
import { trackTransferFields } from '../../src/modules/applications/transfers/custom-fields/track-transfer-fields.util';
import { TransferCustomField } from '../../src/modules/applications/transfers/custom-fields/transfer-custom-field.entity';
import { Transfer } from '../../src/modules/applications/transfers/transfer.entity';
import { captureDirectWrite } from '../../src/modules/audit/audit-change.capture';
import { AuditChangeSubscriber } from '../../src/modules/audit/audit-change.subscriber';
import { EntityChangeLog } from '../../src/modules/audit/entity-change-log.entity';
import { Auth } from '../../src/modules/auth/auth.entity';
import { StaffActivityService } from '../../src/modules/staff-activity/staff-activity.service';
import { User } from '../../src/modules/users/user.entity';
import { createIntegrationDataSource, resetAndMigrateDatabase } from './pg-test-harness';

interface DayRow {
  day: string;
  active_minutes: number;
  sections: Record<string, number>;
  hours: Record<string, number>;
}

describe('Staff activity on real PostgreSQL', () => {
  let ds: DataSource;
  let user: User;
  let app: Application;

  const save = <T extends object>(cls: new () => T, v: object): Promise<T> =>
    ds.getRepository(cls).save(ds.getRepository(cls).create(v as never)) as Promise<T>;
  const days = (): Promise<DayRow[]> =>
    ds.query(
      `SELECT day::text, active_minutes, sections, hours FROM user_activity_days
       WHERE user_id = $1 ORDER BY day`,
      [user.id],
    );
  /** Baza soatini `at` ga qo'yib ping yuboradi (faqat shu ulanishda) */
  const pingAt = async (at: string, section: unknown = 'applications', authId = user.auth_id) => {
    const qr = ds.createQueryRunner();
    try {
      await qr.query('CREATE SCHEMA IF NOT EXISTS fake_clock');
      await qr.query(
        `CREATE OR REPLACE FUNCTION fake_clock.clock_timestamp() RETURNS timestamptz
         LANGUAGE sql AS $f$ SELECT '${at}'::timestamptz $f$`,
      );
      await qr.query('SET search_path = fake_clock, public, pg_catalog');
      const fake = { query: (s: string, p: unknown[]) => qr.query(s, p) };
      await new StaffActivityService(fake as never).ping(authId, section);
    } finally {
      await qr.query('RESET search_path');
      await qr.release();
    }
  };
  const logsDuring = async (work: (m: EntityManager) => Promise<unknown>) => {
    const repo = ds.getRepository(EntityChangeLog);
    const before = new Set((await repo.find()).map((r) => r.id));
    await ds.transaction(work);
    return (await repo.find()).filter((r) => !before.has(r.id));
  };

  beforeAll(async () => {
    ds = createIntegrationDataSource();
    await ds.initialize();
    await resetAndMigrateDatabase(ds);
    new AuditChangeSubscriber(ds);

    const auth = await save(Auth, { username: 'faol_1', password: 'x', role: Role.STAFF });
    user = await save(User, { auth_id: auth.id, first_name: 'Ali', last_name: 'Karimov' });
    const district = await save(District, { name: 'Faol Test' });
    app = await save(Application, {
      application_number: 'FT-1',
      date: new Date(),
      district_id: district.id,
      created_by_id: user.id,
    });
  });

  afterAll(async () => {
    await ds?.destroy();
  });

  describe('ping', () => {
    beforeEach(() => ds.query('DELETE FROM user_activity_days'));

    it('bir daqiqa bir necha oynadan kelsa ham bir marta sanaladi', async () => {
      await pingAt('2026-12-25T05:00:05Z', 'applications');
      await pingAt('2026-12-25T05:00:55Z', 'cards');
      await pingAt('2026-12-25T05:01:01Z', 'cards');
      expect(await days()).toEqual([
        {
          day: '2026-12-25',
          active_minutes: 2,
          sections: { applications: 1, cards: 1 },
          hours: { '10': 2 },
        },
      ]);
    });

    it('bir vaqtdagi pinglar ham bitta daqiqa', async () => {
      const service = new StaffActivityService(ds);
      // Daqiqa chegarasiga to'g'ri kelib qolmasligi uchun
      const ms = Date.now() % 60_000;
      if (ms > 57_000) await new Promise((r) => setTimeout(r, 60_100 - ms));
      await Promise.all(
        Array.from({ length: 8 }, () => service.ping(user.auth_id, 'applications')),
      );
      expect((await days()).map((d) => d.active_minutes)).toEqual([1]);
    });

    it('kun Toshkent vaqti bilan almashadi (23:59 / 00:01)', async () => {
      await pingAt('2026-12-25T18:59:30Z');
      await pingAt('2026-12-25T19:01:00Z');
      expect((await days()).map((d) => [d.day, d.active_minutes, d.hours])).toEqual([
        ['2026-12-25', 1, { '23': 1 }],
        ['2026-12-26', 1, { '0': 1 }],
      ]);
    });

    it("noma'lum bo'lim other, noma'lum hodim yozilmaydi", async () => {
      await pingAt('2026-12-25T05:00:00Z', '/applications/1?q=x');
      await pingAt('2026-12-25T06:00:00Z', 'cards', '00000000-0000-4000-8000-000000000000');
      const rows = await days();
      expect(rows).toHaveLength(1);
      expect(rows[0].sections).toEqual({ other: 1 });
      const [{ n }] = await ds.query('SELECT count(*)::int AS n FROM user_activity_days');
      expect(n).toBe(1);
    });
  });

  describe('auditdagi bo‘shliqlar', () => {
    it('zarar tahriri shu qatorning o‘zida, o‘zgarmagani jurnalga tushmaydi', async () => {
      const mk = (amount: number, order: number, organization_name = 'Org') =>
        ds.getRepository(ApplicationDamage).create({
          application_id: app.id,
          amount,
          order,
          organization_name,
          currency: 'UZS',
        });
      const where = { application_id: app.id };
      const created = await logsDuring((m) => replaceDamages(m, where, [mk(100, 0), mk(200, 1)]));
      expect(created.map((l) => l.action)).toEqual(['CREATE', 'CREATE']);
      const ids = (await ds.getRepository(ApplicationDamage).find({ where })).map((d) => d.id);

      expect(
        await logsDuring((m) => replaceDamages(m, where, [mk(100, 0), mk(200, 1)])),
      ).toHaveLength(0);

      const edited = await logsDuring((m) => replaceDamages(m, where, [mk(100, 0), mk(250, 1)]));
      expect(edited).toHaveLength(1);
      expect(edited[0].action).toBe('UPDATE');
      expect(Object.keys(edited[0].changes ?? {})).toEqual(['amount']);
      const after = await ds.getRepository(ApplicationDamage).find({ where });
      expect(after.map((d) => d.id).sort()).toEqual(ids.sort());
      expect(after.map((d) => Number(d.amount)).sort()).toEqual([100, 250]);

      const removed = await logsDuring((m) => replaceDamages(m, where, [mk(100, 0)]));
      expect(removed.map((l) => l.action)).toEqual(['DELETE']);
    });

    it('update()/delete() va qo‘shimcha maydonlar tarixga tushadi', async () => {
      const tr = await save(Transfer, { application_id: app.id, amount: 500, currency: 'UZS' });
      const repoOf = (m: EntityManager) => m.getRepository(Transfer);

      const upd = await logsDuring((m) =>
        captureDirectWrite(m, Transfer, { id: tr.id }, () =>
          repoOf(m).update(tr.id, { amount: 700 }),
        ),
      );
      expect(upd).toHaveLength(1);
      expect(upd[0]).toMatchObject({ entity_type: 'transfer', entity_id: tr.id, action: 'UPDATE' });
      expect(Object.keys(upd[0].changes ?? {})).toEqual(['amount']);

      const same = await logsDuring((m) =>
        captureDirectWrite(m, Transfer, { id: tr.id }, () =>
          repoOf(m).update(tr.id, { amount: 700 }),
        ),
      );
      expect(same).toHaveLength(0);

      const field = await logsDuring(async (m) => {
        const record = await trackTransferFields(m, tr.id);
        const repo = m.getRepository(TransferCustomField);
        await repo.save(
          repo.create({ transfer_id: tr.id, label: 'IMEI', type: 'STRING', value: 'abc' } as never),
        );
        await record();
      });
      expect(field).toHaveLength(1);
      expect(field[0].entity_id).toBe(tr.id);
      expect(field[0].changes?.custom_fields.old).toBeNull();

      const del = await logsDuring((m) =>
        captureDirectWrite(m, Transfer, { id: tr.id }, () => repoOf(m).delete(tr.id)),
      );
      expect(del.map((l) => [l.entity_id, l.action])).toEqual([[tr.id, 'DELETE']]);
    });

    it('import qaytarilganda murojaatning uzilgan o‘tkazmasi (relation sharti) yoziladi', async () => {
      const tr = await save(Transfer, { amount: 10, currency: 'UZS' });
      await ds.getRepository(Application).update(app.id, { transfer_id: tr.id });
      const logs = await logsDuring((m) =>
        captureDirectWrite(m, Application, { transfer: { id: tr.id } }, () =>
          m.query('UPDATE applications SET transfer_id = NULL WHERE transfer_id = $1', [tr.id]),
        ),
      );
      expect(logs).toHaveLength(1);
      expect(logs[0].changes?.transfer_id).toEqual({ old: tr.id, new: null });
    });

    it('ish bekor bo‘lsa jurnal ham bekor bo‘ladi', async () => {
      const logs = ds.getRepository(EntityChangeLog);
      const before = await logs.count();
      await expect(
        ds.transaction(async (m) => {
          await captureDirectWrite(m, Application, { id: app.id }, () =>
            m.getRepository(Application).update(app.id, { description: 'yangi' }),
          );
          throw new Error('bekor');
        }),
      ).rejects.toThrow('bekor');
      expect(await logs.count()).toBe(before);
    });
  });

  it('auth.id va users.id bog‘lanadi: kiritgan soni applications bilan teng', async () => {
    const dir = await loadStaffDirectory(ds);
    const me = dir.fromLog(user.auth_id);
    expect(me).toMatchObject({ user_id: user.id, name: 'Karimov Ali', role: Role.STAFF });
    expect(dir.fromLog(null, 'FAOL_1')).toBe(me);
    expect(await ds.getRepository(Application).countBy({ created_by_id: me?.user_id })).toBe(1);
  });
});

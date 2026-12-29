import { PassThrough } from 'node:stream';

import * as ExcelJS from 'exceljs';
import type { DataSource } from 'typeorm';

import { Role } from '../../src/common/enums/role.enum';
import { LinkDetectedCrimesToCriminalCases1769700000000 as LinkMigration } from '../../src/migrations/1769700000000-LinkDetectedCrimesToCriminalCases';
import { Application } from '../../src/modules/applications/application.entity';
import { ApplicationStatusHistory } from '../../src/modules/applications/application-status-history.entity';
import { Crime } from '../../src/modules/applications/crimes/crime.entity';
import { District } from '../../src/modules/applications/districts/district.entity';
import { Neighborhood } from '../../src/modules/applications/neighborhoods/neighborhood.entity';
import { ApplicationStatus } from '../../src/modules/applications/statuses/application-status.entity';
import { Auth } from '../../src/modules/auth/auth.entity';
import { CriminalCasesService } from '../../src/modules/criminal-cases/criminal-cases.service';
import { CriminalCasesImportService } from '../../src/modules/criminal-cases/criminal-cases-import.service';
import { CriminalCase } from '../../src/modules/criminal-cases/entities/criminal-case.entity';
import { DetectedCrimesService } from '../../src/modules/detected-crimes/detected-crimes.service';
import { DetectedCrime } from '../../src/modules/detected-crimes/entities/detected-crime.entity';
import { DetectedCrimeStatus } from '../../src/modules/detected-crimes/entities/detected-crime-status.entity';
import { InvestigatingOrgan } from '../../src/modules/detected-crimes/entities/investigating-organ.entity';
import { Investigator } from '../../src/modules/detected-crimes/entities/investigator.entity';
import { User } from '../../src/modules/users/user.entity';
import { createIntegrationDataSource, resetAndMigrateDatabase } from './pg-test-harness';

const HEAD = ['id', 'ЖИ рақами', 'ЖК моддаси', 'туман', 'Жиноят матни', 'Жиноят фош этилганми'];
/** 278/8 dan bitta J.I. raqami ostida uch epizod, 169 dan bitta ish */
const report = async (solved = 'Йўқ', ji = 'J-55'): Promise<Buffer> => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet');
  ws.addRow(HEAD);
  for (const id of [901, 902, 903]) {
    ws.addRow([id, ji, '278/8-модда', 'Намуна тумани', `${id}-эпизод`, solved]);
  }
  ws.addRow([904, 'J-77', '169-модда', 'Намуна тумани', 'бошқа иш', solved]);
  return Buffer.from(await wb.xlsx.writeBuffer());
};

describe('Criminal case ↔ «Aniqlangan» link on real PostgreSQL', () => {
  let ds: DataSource;
  let importer: CriminalCasesImportService;
  let cases: CriminalCasesService;
  let detected: DetectedCrimesService;
  const admin = { sub: '', username: 'x', role: Role.ADMIN };
  const CHOSEN = { detectedArticles: ['278/8-modda'] };

  /** Ish ID si -> bog'lanish holati */
  const links = async (): Promise<Record<string, string>> => {
    const rows = await ds.query<Array<{ ext: string; solved: boolean; state: string }>>(
      `SELECT cc.external_stat_id AS ext, cc.is_solved AS solved,
              CASE WHEN dc.id IS NULL THEN 'none'
                   WHEN dc.is_deleted THEN 'off:' || dc.link_source ELSE dc.link_source END AS state
       FROM criminal_cases cc LEFT JOIN detected_crimes dc ON dc.criminal_case_id = cc.id
       ORDER BY 1`,
    );
    // Yagona qoida: faol bog'lanish = fosh etilgan ish
    for (const r of rows) expect(r.solved).toBe(!/^(none|off)/.test(r.state));
    return Object.fromEntries(rows.map((r) => [r.ext, r.state]));
  };
  const idOf = async (ext: string) =>
    (await ds.getRepository(CriminalCase).findOneByOrFail({ external_stat_id: ext })).id;
  const run = (file: Buffer, opts?: { detectedArticles: string[] }) =>
    importer.importExcel(file, admin, undefined, opts);

  beforeAll(async () => {
    ds = createIntegrationDataSource();
    await ds.initialize();
    await resetAndMigrateDatabase(ds);
    const auth = await ds
      .getRepository(Auth)
      .save({ username: 'routing', password: 'x', role: Role.ADMIN });
    admin.sub = auth.id;
    await ds.getRepository(User).save({ auth_id: auth.id, first_name: 'A', last_name: 'Namuna' });
    await ds.getRepository(District).save({ name: 'Namuna tumani' });
    await ds
      .getRepository(DetectedCrimeStatus)
      .save({ name: 'Namuna holat', code: 'NAMUNA', is_default: true });
    const repo = ds.getRepository.bind(ds);
    importer = new CriminalCasesImportService(
      repo(CriminalCase),
      repo(Application),
      repo(District),
      repo(Neighborhood),
      repo(Crime),
      repo(User),
      {} as never,
      {} as never,
    );
    cases = new CriminalCasesService(
      repo(CriminalCase),
      repo(Application),
      repo(ApplicationStatus),
      repo(ApplicationStatusHistory),
      repo(District),
      repo(Neighborhood),
      repo(Crime),
      repo(InvestigatingOrgan),
      repo(Investigator),
      repo(User),
    );
    detected = new DetectedCrimesService(
      repo(DetectedCrime),
      {} as never,
      {} as never,
      repo(ApplicationStatus),
      repo(DetectedCrimeStatus),
      repo(District),
      {} as never,
      repo(User),
      {} as never,
      {} as never,
    );
  });

  beforeEach(() => ds.query('TRUNCATE criminal_cases CASCADE'));

  afterAll(async () => {
    if (ds?.isInitialized) await ds.destroy();
  });

  it('writes every row as a case and links only the chosen articles, without copies', async () => {
    const first = await run(await report(), CHOSEN);
    expect(first.errors).toEqual([]);
    expect(first).toMatchObject({ createdCount: 4, detectedLinkedCount: 3 });
    const after = { '901': 'ARTICLE', '902': 'ARTICLE', '903': 'ARTICLE', '904': 'none' };
    expect(await links()).toEqual(after);

    // Qayta yuklash, hatto modda tanlanmasa va hisobotda «yo'q» bo'lsa ham, belgini o'chirmaydi
    const again = await run(await report('Йўқ', 'J-56'));
    expect(again).toMatchObject({ createdCount: 0, updatedCount: 4, detectedLinkedCount: 0 });
    expect(await links()).toEqual(after);

    const list = await detected.findAll({ search: 'J-56' }, admin);
    expect(list.items).toHaveLength(3);
    expect(new Set(list.items.map((d) => d.case_number)).size).toBe(3);
    expect(list.items[0]).toMatchObject({
      decision_number: 'J-56',
      district: { name: 'Namuna tumani' },
      crime_status: { is_default: true },
    });
    expect((await detected.getStats(admin)).total).toBe(3);
    const view = await detected.findOne(list.items[0].id, admin);
    expect(view.description).toMatch(/эпизод/);
  });

  it('follows the report while only the report decided', async () => {
    await run(await report('Ҳа'));
    expect(Object.values(await links())).toEqual(['REPORT', 'REPORT', 'REPORT', 'REPORT']);
    await run(await report('Йўқ'));
    expect(Object.values(await links())).toEqual(Array(4).fill('off:REPORT'));
  });

  it('one button marks and undoes; the extra data survives, the staff decision wins', async () => {
    await run(await report());
    const id = await idOf('904');
    const mark = (v: boolean) => cases.bulkUpdateSolved({ mode: 'ids', ids: [id] }, v, admin);

    await mark(true);
    expect((await links())['904']).toBe('STAFF');
    const { detected_crime } = await cases.findOne(id, admin);
    const dcId = detected_crime!.id;
    expect(Date.now() - new Date(detected_crime!.detected_at).getTime()).toBeLessThan(60_000);
    await ds.getRepository(DetectedCrime).update(dcId, { decision_note: 'chora' });

    await run(await report('Йўқ'));
    expect((await links())['904']).toBe('STAFF');

    await mark(false);
    expect((await links())['904']).toBe('off:STAFF');
    expect((await cases.findOne(id, admin)).detected_crime).toBeNull();
    await expect(detected.findOne(dcId, admin)).rejects.toThrow('topilmadi');
    // Hodim qaytargan ishni modda tanlovi qayta qo'shmaydi, hisobotdagi «ha» esa qo'shadi
    await run(await report('Йўқ'), { detectedArticles: ['169-modda'] });
    expect((await links())['904']).toBe('off:STAFF');
    await run(await report('Ҳа'));
    expect((await links())['904']).toBe('REPORT');
    expect(await ds.getRepository(DetectedCrime).findOneBy({ id: dcId })).toMatchObject({
      decision_note: 'chora',
      is_deleted: false,
    });

    await cases.remove(id, admin);
    expect((await detected.findAll({ limit: 50 }, admin)).items.map((d) => d.id)).not.toContain(
      dcId,
    );
  });

  it('two people marking the same cases at once still give one link per case', async () => {
    await run(await report());
    const ids = await Promise.all(['901', '902', '903', '904'].map(idOf));
    await Promise.all(
      [ids, [...ids].reverse(), ids].map((list) =>
        cases.bulkUpdateSolved({ mode: 'ids', ids: list }, true, admin),
      ),
    );
    expect(await links()).toEqual({
      '901': 'STAFF',
      '902': 'STAFF',
      '903': 'STAFF',
      '904': 'STAFF',
    });
  });

  it('migration: solved cases get a link, an old separate record becomes a case, down works', async () => {
    const migration = new LinkMigration();
    const qr = ds.createQueryRunner();
    await run(await report('Ҳа'));
    await qr.startTransaction();
    try {
      await migration.down(qr);
      await qr.query(`DELETE FROM detected_crimes`);
      await qr.query(
        `INSERT INTO detected_crimes (title, description, decision_number, external_stat_id, detected_at, estimated_damage)
         VALUES ('Eski', 'matn', 'J-900', '900', now(), 500), ('Bor', 'matn', 'J-55', '901', now(), 1)`,
      );
      await migration.up(qr);
      const rows = (await qr.query(
        `SELECT cc.external_stat_id AS ext, cc.is_solved, dc.case_number, v.estimated_damage::float AS damage,
                dc.created_at = cc.created_at AS same_day
         FROM detected_crimes dc JOIN criminal_cases cc ON cc.id = dc.criminal_case_id
         JOIN detected_crime_details v ON v.id = dc.id ORDER BY 1`,
      )) as Array<Record<string, unknown>>;
      expect(rows.map((r) => r.ext)).toEqual(['900', '901', '902', '903', '904']);
      expect(rows.every((r) => r.is_solved)).toBe(true);
      expect(rows[0].damage).toBe(500);
      const numbers = rows.slice(2).map((r) => r.case_number);
      expect(new Set(numbers).size).toBe(3);
      for (const n of numbers) expect(n).toMatch(/^AJ-\d{4}-\d{4}$/);
      expect(rows.slice(2).every((r) => r.same_day)).toBe(true);
    } finally {
      await qr.rollbackTransaction();
      await qr.release();
    }
  });

  it('Excel eksporti ro‘yxat bilan bir xil filtr va tartibda, ariza raqamlari bilan', async () => {
    await run(await report());
    await ds.getRepository(Application).save({
      application_number: 'NAMUNA-1',
      description: 'Namuna',
      date: '2026-01-01',
      criminal_case_id: await idOf('904'),
    } as never);
    const exportRows = async (query: Parameters<typeof cases.findAll>[0]) => {
      const res = Object.assign(new PassThrough(), { setHeader: jest.fn() });
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      await cases.exportExcel(query, res as never, admin);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(Buffer.concat(chunks) as never);
      const rows: string[][] = [];
      wb.worksheets[0].eachRow((row) => rows.push((row.values as unknown[]).map(String)));
      return rows;
    };

    const query = { sort_by: 'initiated_at', sort_order: 'asc' };
    const listed = await cases.findAll(query, admin);
    const rows = await exportRows(query);
    // Sarlavha + ishlar + jami
    expect(rows).toHaveLength(listed.meta.total + 2);
    expect(rows.slice(1, -1).map((r) => r[3])).toEqual(listed.items.map((i) => i.external_stat_id));

    const linked = await exportRows({ search: 'J-77', link_state: 'linked' });
    expect(linked).toHaveLength(3);
    expect(linked[1]).toEqual(expect.arrayContaining(['904', 'NAMUNA-1']));
  });
});

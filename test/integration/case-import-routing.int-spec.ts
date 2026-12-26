import * as ExcelJS from 'exceljs';
import type { DataSource } from 'typeorm';

import { Role } from '../../src/common/enums/role.enum';
import { Application } from '../../src/modules/applications/application.entity';
import { Crime } from '../../src/modules/applications/crimes/crime.entity';
import { District } from '../../src/modules/applications/districts/district.entity';
import { Neighborhood } from '../../src/modules/applications/neighborhoods/neighborhood.entity';
import { Auth } from '../../src/modules/auth/auth.entity';
import { CriminalCasesImportService } from '../../src/modules/criminal-cases/criminal-cases-import.service';
import { CriminalCase } from '../../src/modules/criminal-cases/entities/criminal-case.entity';
import { DetectedCrime } from '../../src/modules/detected-crimes/entities/detected-crime.entity';
import { DetectedCrimeStatus } from '../../src/modules/detected-crimes/entities/detected-crime-status.entity';
import { User } from '../../src/modules/users/user.entity';
import { createIntegrationDataSource, resetAndMigrateDatabase } from './pg-test-harness';

/** Hisobot fayli: 278/8 dan bitta J.I. raqami ostida uch epizod, 169 dan bitta ish */
const report = async (ji = 'J-55', ids = [901, 902, 903]): Promise<Buffer> => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet');
  ws.addRow(['id', 'ЖИ рақами', 'ЖК моддаси', 'туман', 'Жиноят матни', 'Тавсифи', 'Кибер ']);
  for (const [i, id] of ids.entries()) {
    ws.addRow([
      id,
      ji,
      '278/8-модда',
      'Намуна тумани',
      `${901 + i}-эпизод`,
      'Унча оғир бўлмаган',
      1,
    ]);
  }
  ws.addRow([904, 'J-77', '169-модда', 'Намуна тумани', 'бошқа иш', 'Оғир', 1]);
  return Buffer.from(await wb.xlsx.writeBuffer());
};

describe('Case report rows routed to detected crimes on real PostgreSQL', () => {
  let ds: DataSource;
  let service: CriminalCasesImportService;
  const admin = { sub: '', username: 'x', role: Role.ADMIN };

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
    const statuses = ds.getRepository(DetectedCrimeStatus);
    if (!(await statuses.findOne({ where: { code: 'TERGOVGA_YUBORILDI' } }))) {
      await statuses.save({ name: 'Tergovga yuborildi', code: 'TERGOVGA_YUBORILDI' });
    }
    service = new CriminalCasesImportService(
      ds.getRepository(CriminalCase),
      ds.getRepository(Application),
      ds.getRepository(District),
      ds.getRepository(Neighborhood),
      ds.getRepository(Crime),
      ds.getRepository(User),
      {} as never,
      {} as never,
      undefined,
      ds.getRepository(DetectedCrime),
    );
  });

  afterAll(async () => {
    if (ds?.isInitialized) await ds.destroy();
  });

  it('saves every episode, then updates them, and reports what is already a criminal case', async () => {
    const opts = { detectedArticles: ['278/8-modda'] };
    const first = await service.importExcel(await report(), admin, undefined, opts);
    expect(first.errors).toEqual([]);
    expect(first).toMatchObject({ detectedCreatedCount: 3, createdCount: 1 });

    const rows = await ds
      .getRepository(DetectedCrime)
      .find({ order: { external_stat_id: 'ASC' }, relations: { crime: true, crime_status: true } });
    expect(rows.map((r) => r.decision_number)).toEqual(['J-55', 'J-55', 'J-55']);
    expect(new Set(rows.map((r) => r.case_number)).size).toBe(3);
    expect(rows[0]).toMatchObject({
      title: '278/8-modda — Namuna tumani',
      description: '901-эпизод',
      crime_gravity: 'UNCHA_OGIR_BOLMAGAN',
      crime_status: { code: 'TERGOVGA_YUBORILDI' },
    });
    expect(rows[0].stat_flags?.is_cyber).toBe(true);
    expect(rows[0].crime?.article).toContain('278/8');

    const again = await service.importExcel(await report('J-56'), admin, undefined, opts);
    expect(again.errors).toEqual([]);
    expect(again).toMatchObject({ detectedCreatedCount: 0, detectedUpdatedCount: 3 });
    expect(await ds.getRepository(DetectedCrime).count()).toBe(3);

    // Tashqi tizim birinchi epizodga yangi ID berdi: ikkinchi nusxa yaratilmaydi
    const reissued = await service.importExcel(
      await report('J-56', [950, 902, 903]),
      admin,
      undefined,
      opts,
    );
    expect(reissued).toMatchObject({ detectedCreatedCount: 0, detectedUpdatedCount: 3 });
    expect(await ds.getRepository(DetectedCrime).count()).toBe(3);

    const preview = await service.previewArticles(await report());
    expect(preview.articles.map((a) => [a.count, a.existingCaseCount])).toEqual([
      [3, 0],
      [1, 1],
    ]);
  });
});

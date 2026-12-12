/**
 * Statistika muvofiqlik skripti (faqat o'qish; ilovaga va build'ga kirmaydi).
 *
 * Bir davr uchun 3 domen (arizalar, qo'zg'atilgan jinoyatlar, aniqlangan jinoyatlar) bo'yicha:
 *   dashboard KPI jami  =  xarita jami  =  tuman hisoboti (qatorlar yig'indisi + hudud ko'rsatilmagan)
 * ni solishtiradi va farqlarni chop etadi. Farq bo'lsa chiqish kodi 1.
 *
 * Ishlatish (server/ papkasidan; DB_HOST, DB_PORT, DB_USERNAME, DB_PASSWORD, DB_NAME env dan):
 *   npx ts-node scripts/stats-consistency.ts --from 2026-11-01 --to 2026-11-30
 *
 * Xavfsizlik: ulanish `default_transaction_read_only=on` bilan ochiladi, faqat SELECT ishlatiladi.
 * Servislar (ApplicationsStatisticsService, CriminalCasesStatisticsService, DetectedCrimesService.getMapStats)
 * haqiqiy kodidan foydalaniladi, KPI jami esa shu servislardagi bir xil shartlar bilan SQL orqali hisoblanadi.
 */
import 'dotenv/config';
import 'reflect-metadata';

import { DataSource } from 'typeorm';

import { tashkentDayEnd, tashkentDayStart } from '../src/common/utils/tashkent-date.util';
import { Application } from '../src/modules/applications/application.entity';
import { ApplicationsStatisticsService } from '../src/modules/applications/applications-statistics.service';
import { ApplicationDamage } from '../src/modules/applications/damages/application-damage.entity';
import { District } from '../src/modules/applications/districts/district.entity';
import { Transfer } from '../src/modules/applications/transfers/transfer.entity';
import { CriminalCasesStatisticsService } from '../src/modules/criminal-cases/criminal-cases-statistics.service';
import { CriminalCase } from '../src/modules/criminal-cases/entities/criminal-case.entity';
import { DetectedCrime } from '../src/modules/detected-crimes/entities/detected-crime.entity';
import { DetectedCrimesService } from '../src/modules/detected-crimes/detected-crimes.service';
import { User } from '../src/modules/users/user.entity';

interface Check {
  domain: string;
  label: string;
  value: number;
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function sum(rows: Array<{ count?: number; totalCount?: number }>, key: 'count' | 'totalCount') {
  return rows.reduce((s, r) => s + Number(r[key] ?? 0), 0);
}

async function main(): Promise<void> {
  const from = arg('from');
  const to = arg('to');
  if (!from || !to || !/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
    console.error(
      'Ishlatish: npx ts-node scripts/stats-consistency.ts --from YYYY-MM-DD --to YYYY-MM-DD',
    );
    process.exit(2);
  }

  const ds = new DataSource({
    type: 'postgres',
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT || '5434', 10),
    username: process.env.DB_USERNAME || 'postgres',
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME || 'uvd_app_db',
    entities: [__dirname + '/../src/modules/**/*.entity{.ts,.js}'],
    synchronize: false,
    extra: { options: '-c default_transaction_read_only=on' },
  });
  await ds.initialize();

  // Servislar bilan bir xil Toshkent chegaralari (tashkent-date.util.ts orqali)
  const start = tashkentDayStart(from);
  const end = tashkentDayEnd(to);

  const districtRepo = ds.getRepository(District);
  const userRepo = ds.getRepository(User);
  const appStats = new ApplicationsStatisticsService(
    ds.getRepository(Application),
    ds.getRepository(Transfer),
    ds.getRepository(ApplicationDamage),
    districtRepo,
    userRepo,
  );
  const ccStats = new CriminalCasesStatisticsService(
    ds.getRepository(CriminalCase),
    districtRepo,
    userRepo,
  );
  // Faqat getMapStats ishlatiladi (repo/districtRepo/userRepo); qolgan bog'liqliklar kerak emas
  const dcService = new DetectedCrimesService(
    ds.getRepository(DetectedCrime),
    undefined as never, // suspectRepo
    undefined as never, // evidenceRepo
    undefined as never, // statusRepo
    undefined as never, // crimeStatusRepo
    districtRepo,
    undefined as never, // citizenRepo
    userRepo,
    undefined as never,
    undefined as never,
  );

  const checks: Check[] = [];
  const add = (domain: string, label: string, value: number) =>
    checks.push({ domain, label, value });
  const scalar = async (sql: string, params: unknown[]): Promise<number> => {
    const rows: Array<{ n: string }> = await ds.query(sql, params);
    return Number(rows[0]?.n ?? 0);
  };

  // ---- Arizalar ----
  const appsKpi = await appStats.getStatistics('custom', from, to);
  const appsReport = await appStats.getDistrictReport('custom', from, to);
  add(
    'applications',
    'dashboard KPI (summary.totalApplications)',
    appsKpi.summary.totalApplications,
  );
  add(
    'applications',
    "xarita: tumanlar yig'indisi + hudud ko'rsatilmagan",
    sum(appsKpi.byDistrict, 'count') + (appsKpi.unassignedCount ?? 0),
  );
  add('applications', 'hisobot: summary.totalCount', appsReport.summary.totalCount);
  add('applications', "hisobot: qatorlar yig'indisi", sum(appsReport.rows, 'totalCount'));
  add(
    'applications',
    "SQL: is_deleted=false va sana oralig'i",
    await scalar(
      `SELECT COUNT(*)::int AS n FROM applications a
       WHERE a.is_deleted = false AND COALESCE(a.date, a.created_at) BETWEEN $1 AND $2`,
      [start, end],
    ),
  );

  // ---- Qo'zg'atilgan jinoyatlar ----
  const ccMap = await ccStats.getMapStats({ period: 'custom', startDate: from, endDate: to });
  const ccReport = await ccStats.getDistrictReport('custom', from, to);
  add(
    'criminal_cases',
    'dashboard KPI (SQL, getStats sharti)',
    await scalar(
      `SELECT COUNT(*)::int AS n FROM criminal_cases cc
       WHERE cc.is_deleted = false
         AND COALESCE(cc.initiated_at, cc.registered_at, cc.created_at) BETWEEN $1 AND $2`,
      [start, end],
    ),
  );
  add('criminal_cases', 'xarita: total', ccMap.total);
  add(
    'criminal_cases',
    "xarita: tumanlar yig'indisi + hudud ko'rsatilmagan",
    sum(ccMap.byDistrict, 'count') + (ccMap.unassignedCount ?? 0),
  );
  add('criminal_cases', 'hisobot: summary.totalCount', ccReport.summary.totalCount);
  add('criminal_cases', "hisobot: qatorlar yig'indisi", sum(ccReport.rows, 'totalCount'));

  // ---- Aniqlangan jinoyatlar ----
  const dcMap = await dcService.getMapStats({ period: 'custom', startDate: from, endDate: to });
  add(
    'detected_crimes',
    'dashboard KPI (SQL, detected_at)',
    await scalar(
      `SELECT COUNT(*)::int AS n FROM detected_crimes dc
       WHERE dc.is_deleted = false AND dc.detected_at >= $1 AND dc.detected_at <= $2`,
      [start, end],
    ),
  );
  add('detected_crimes', 'xarita: total', dcMap.total);
  add(
    'detected_crimes',
    "xarita: tumanlar yig'indisi + hudud ko'rsatilmagan",
    sum(dcMap.byDistrict, 'count') + (dcMap.unassignedCount ?? 0),
  );

  // ---- Chop etish ----
  console.log(`Davr: ${from} .. ${to} (Asia/Tashkent)\n`);
  let failed = false;
  for (const domain of ['applications', 'criminal_cases', 'detected_crimes']) {
    const rows = checks.filter((c) => c.domain === domain);
    const ref = rows[0].value;
    console.log(`[${domain}]`);
    for (const r of rows) {
      const diff = r.value - ref;
      if (diff !== 0) failed = true;
      console.log(
        `  ${String(r.value).padStart(8)}  ${diff === 0 ? 'OK  ' : `FARQ ${diff > 0 ? '+' : ''}${diff}`.padEnd(8)}  ${r.label}`,
      );
    }
    console.log('');
  }
  await ds.destroy();
  console.log(failed ? 'NATIJA: farqlar topildi' : 'NATIJA: barcha domenlarda 0 farq');
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(2);
});

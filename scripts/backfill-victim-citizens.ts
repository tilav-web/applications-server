/**
 * Jinoyat ishlari jabrlanuvchisini `citizens` ga bog'lash (backfill) — AGENTS §1.A.4.
 *
 * Qoida import bilan bir xil (src/modules/criminal-cases/criminal-cases-victim.util.ts):
 *   victim_full_name (kamida 3 so'z) + victim_birth_date ikkalasi bor va mavjud fuqaro bilan teng,
 *   aynan bitta nomzod bo'lsa bog'lanadi. Faqat ism bo'yicha HECH QACHON. Yangi fuqaro yaratilmaydi.
 *
 * Standart rejim — DRY-RUN (DB ga yozmaydi, ulanish read-only): sonlar va namuna chop etiladi.
 * `--apply` — bitta tranzaksiyada FAQAT victim_citizen_id IS NULL bo'lgan qatorlarga yozadi.
 *
 * Ishlatish (server/ papkasidan; DB_HOST, DB_PORT, DB_USERNAME, DB_PASSWORD, DB_NAME env dan):
 *   npx ts-node scripts/backfill-victim-citizens.ts            # dry-run
 *   npx ts-node scripts/backfill-victim-citizens.ts --apply    # yozish
 */
import 'dotenv/config';
import 'reflect-metadata';

import { DataSource } from 'typeorm';

import { recordEntityChange } from '../src/modules/audit/audit-change.helper';
import { withScriptAudit } from '../src/modules/audit/audit-script.helper';
import { findVictimCitizenId } from '../src/modules/criminal-cases/criminal-cases-victim.util';

interface CaseRow {
  id: string;
  case_number: string | null;
  victim_full_name: string;
  victim_birth_date: string;
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');

  const ds = new DataSource({
    type: 'postgres',
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT || '5434', 10),
    username: process.env.DB_USERNAME || 'postgres',
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME || 'uvd_app_db',
    entities: [__dirname + '/../src/modules/**/*.entity{.ts,.js}'],
    synchronize: false,
    extra: apply ? {} : { options: '-c default_transaction_read_only=on' },
  });
  await ds.initialize();

  try {
    await withScriptAudit('backfill-victim-citizens', ds, () => run(ds, apply));
  } finally {
    await ds.destroy();
  }
}

async function run(ds: DataSource, apply: boolean): Promise<void> {
  {
    const rows: CaseRow[] = await ds.query(
      `SELECT id, case_number, victim_full_name, victim_birth_date::text AS victim_birth_date
         FROM criminal_cases
        WHERE is_deleted = false
          AND victim_citizen_id IS NULL
          AND victim_full_name IS NOT NULL AND victim_full_name <> ''
          AND victim_birth_date IS NOT NULL`,
    );

    const matches: Array<{ row: CaseRow; citizenId: string }> = [];
    const cache = new Map<string, string | null>();
    for (const row of rows) {
      const key = `${row.victim_full_name.trim().toLowerCase()}|${row.victim_birth_date}`;
      let citizenId = cache.get(key);
      if (citizenId === undefined) {
        citizenId = await findVictimCitizenId(
          ds.manager,
          row.victim_full_name,
          row.victim_birth_date,
        );
        cache.set(key, citizenId);
      }
      if (citizenId) matches.push({ row, citizenId });
    }

    console.log(`Rejim: ${apply ? 'APPLY (yozish)' : 'DRY-RUN (yozilmaydi)'}`);
    console.log(`Nomzod ishlar (ism + tug'ilgan sana bor, bog'lanmagan): ${rows.length}`);
    console.log(`Ishonchli moslik topildi: ${matches.length}`);
    console.log(`Moslik topilmadi / noaniq (NULL qoladi): ${rows.length - matches.length}`);
    console.log('Namuna (10 tagacha):');
    for (const m of matches.slice(0, 10)) {
      console.log(
        `  ${m.row.case_number ?? m.row.id} | ${m.row.victim_full_name} | ${m.row.victim_birth_date} -> citizen ${m.citizenId}`,
      );
    }

    if (!apply) {
      console.log('Yozish uchun --apply bilan qayta ishga tushiring.');
      return;
    }

    let updated = 0;
    await ds.transaction(async (manager) => {
      for (const m of matches) {
        const res: [unknown, number] = await manager.query(
          `UPDATE criminal_cases SET victim_citizen_id = $1
            WHERE id = $2 AND victim_citizen_id IS NULL`,
          [m.citizenId, m.row.id],
        );
        const affected = Array.isArray(res) ? Number(res[1] ?? 0) : 0;
        updated += affected;
        if (affected > 0) {
          await recordEntityChange(manager, {
            entity_type: 'criminal_case',
            entity_id: m.row.id,
            action: 'UPDATE',
            changes: { victim_citizen_id: { old: null, new: m.citizenId } },
            summary: m.row.case_number,
          });
        }
      }
    });
    console.log(`Yangilandi: ${updated}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

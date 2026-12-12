/**
 * Yetim kartalar hisoboti (FAQAT O'QISH; hech narsa o'chirilmaydi — siyosat: yetim kartalar saqlanadi).
 *
 * "Yetim" karta — hech bir ish ma'lumotiga bog'lanmagan karta: `cards.id` ga ishora qiluvchi barcha
 * tashqi kalitlar (transfers.sender_card_id/receiver_card_id/card_id, applications.card_id,
 * criminal_case_cards.card_id, entity_application_links.card_id, *_custom_fields.card_id va h.k.)
 * pg katalogidan dinamik topiladi; `card_phones` (kartaning o'z atributi) hisobga olinmaydi.
 * Aniqlangan jinoyatlar kartaga to'g'ridan-to'g'ri FK saqlamaydi (jinoyat ishi / ariza orqali bog'lanadi).
 *
 * `cards` da `source` ustuni yo'q, shuning uchun taqsimot oy (created_at) bo'yicha va
 * qo'shimcha belgilar (citizen_id bor-yo'qligi, card_phones bor-yo'qligi) bo'yicha beriladi.
 *
 * Ishlatish (server/ papkasidan): npx ts-node scripts/orphan-cards-report.ts
 */
import 'dotenv/config';
import 'reflect-metadata';

import { DataSource } from 'typeorm';

interface FkRef {
  table_name: string;
  column_name: string;
}

async function main(): Promise<void> {
  const ds = new DataSource({
    type: 'postgres',
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT || '5434', 10),
    username: process.env.DB_USERNAME || 'postgres',
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME || 'uvd_app_db',
    synchronize: false,
    extra: { options: '-c default_transaction_read_only=on' },
  });
  await ds.initialize();

  try {
    const refs: FkRef[] = await ds.query(`
      SELECT cl.relname AS table_name, att.attname AS column_name
        FROM pg_constraint con
        JOIN pg_class cl ON cl.oid = con.conrelid
        JOIN pg_class ref ON ref.oid = con.confrelid
        JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = ANY (con.conkey)
       WHERE con.contype = 'f' AND ref.relname = 'cards' AND cl.relname <> 'card_phones'
       ORDER BY 1, 2`);

    // Identifikatorlar pg katalogidan olingan (foydalanuvchi kiritmagan), shuning uchun xavfsiz
    const notExists = refs
      .map(
        (r) =>
          `AND NOT EXISTS (SELECT 1 FROM "${r.table_name}" t WHERE t."${r.column_name}" = c.id)`,
      )
      .join('\n          ');

    const base = `FROM cards c WHERE TRUE ${notExists}`;
    const [{ total }] = await ds.query(`SELECT COUNT(*)::int AS total FROM cards`);
    const [{ orphan }] = await ds.query(`SELECT COUNT(*)::int AS orphan ${base}`);

    console.log("Tekshirilgan bog'lanishlar (FK):");
    for (const r of refs) console.log(`  ${r.table_name}.${r.column_name}`);
    console.log(`\nJami kartalar: ${total}`);
    console.log(`Yetim kartalar: ${orphan}`);

    const byMonth: Array<{ month: string; cnt: number }> = await ds.query(
      `SELECT to_char(c.created_at, 'YYYY-MM') AS month, COUNT(*)::int AS cnt ${base}
        GROUP BY 1 ORDER BY 1`,
    );
    console.log("\nOy (created_at) bo'yicha:");
    for (const r of byMonth) console.log(`  ${r.month}: ${r.cnt}`);

    const byFlags: Array<{ has_citizen: boolean; has_phones: boolean; cnt: number }> =
      await ds.query(
        `SELECT (c.citizen_id IS NOT NULL) AS has_citizen,
                EXISTS (SELECT 1 FROM card_phones cp WHERE cp.card_id = c.id) AS has_phones,
                COUNT(*)::int AS cnt
           ${base}
          GROUP BY 1, 2 ORDER BY 3 DESC`,
      );
    console.log("\nBelgilar bo'yicha (fuqaro / telefon bog'langanmi):");
    for (const r of byFlags) {
      console.log(
        `  fuqaro: ${r.has_citizen ? 'ha' : "yo'q"}, telefon: ${r.has_phones ? 'ha' : "yo'q"} -> ${r.cnt}`,
      );
    }
    console.log("\nSiyosat: yetim kartalar O'CHIRILMAYDI (faqat hisobot).");
  } finally {
    await ds.destroy();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

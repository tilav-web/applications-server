import { MigrationInterface, QueryRunner } from 'typeorm';

import { normalizeBankAlias } from '../modules/applications/transfers/banks/bank-alias.entity';

/**
 * Bir xil bankning kirill/lotin/qisqa nomlari. Migration har guruh uchun bazadagi mavjud bankni
 * topadi (nom kaliti bo'yicha) va guruhdagi barcha nomlarni o'sha bankka alias qilib yozadi.
 * Bazada bo'lmagan bank uchun hech narsa yaratilmaydi.
 */
export const BANK_ALIAS_GROUPS: string[][] = [
  [
    'NBU',
    'НБУ',
    'Ўзмиллийбанк',
    'Узмиллийбанк',
    "O'zmilliybank",
    'Uzmilliybank',
    "O'zbekiston Milliy banki",
    'Milliy bank',
    'National Bank of Uzbekistan',
    'Национальный банк Узбекистана',
  ],
  ['Xalq Banki', 'Халқ банк', 'Халк банк', 'Xalq bank', 'Народный банк'],
  [
    'SQB',
    'Sanoatqurilishbank',
    "O'zsanoatqurilishbank",
    'Узсаноаткурилишбанк',
    'Узпромстройбанк',
    'UzPSB',
    'Uzpromstroybank',
  ],
  ['Ipotekabank', 'Ипотека-банк', 'Ипотекабанк', 'Ipoteka bank'],
  ['Agrobank', 'Агробанк'],
  ['Aloqabank', 'Алоқабанк', 'Алокабанк'],
  ['Asakabank', 'Асакабанк'],
  ['Davrbank', 'Давр-банк', 'Давр банк', 'Davr bank'],
  ['Orient Finans', 'Ориент Финанс', 'Ориент Финанс банк', 'Orient Finans bank', 'OFB'],
  ['Universalbank', 'Универсал банк', 'Universal bank'],
  ['Trastbank', 'Трастбанк', 'Trust bank'],
  ['Kapitalbank', 'Капиталбанк', 'Kapital bank'],
  ['Hamkorbank', 'Хамкорбанк', 'Ҳамкорбанк', 'Hamkor bank'],
  ['Anorbank', 'Анорбанк', 'Anor bank'],
  ['TBC Bank', 'ТБС Банк', 'TBCBank'],
  ['Uzum Bank', 'Узум банк'],
  ['Hayot Bank', 'Ҳаёт банк', 'Хаёт банк'],
  ['Smart Bank', 'Смарт банк'],
  ["Ipak Yo'li", 'Ипак Йўли', 'Ипак йули', 'Ipakyulibank', 'Ipak yuli'],
  ['Turonbank', 'Туронбанк'],
  ['Garant bank', 'Garandbank', 'Гарант банк'],
  ['Mikrokreditbank', 'Микрокредитбанк'],
  ['BRB', 'БРБ', 'Biznesni rivojlantirish banki', 'Business Development Bank'],
  ['InFinBank', 'Инфинбанк'],
  ['Asia Alliance Bank', 'Азия Альянс банк'],
  ['Poytaxt bank', 'Пойтахт банк'],
  ['Tenge bank', 'Тенге банк'],
];

/** Moliyaviy oqimni fayldan (Excel/PDF) yuklash: import partiyalari, bank aliaslari, o'tkazma manbasi. */
export class CreateFlowImports1768900000000 implements MigrationInterface {
  name = 'CreateFlowImports1768900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "flow_import_batches" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "file_name" character varying(255) NOT NULL,
        "file_sha256" character varying(64) NOT NULL,
        "minio_key" character varying(500),
        "source_kind" character varying(10) NOT NULL,
        "mode" character varying(20) NOT NULL,
        "application_id" uuid,
        "criminal_case_id" uuid,
        "status" character varying(20) NOT NULL DEFAULT 'COMMITTED',
        "stats" jsonb,
        "decisions" jsonb,
        "created_by" uuid,
        "rolled_back_by" uuid,
        "rolled_back_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "PK_flow_import_batches_id" PRIMARY KEY ("id"),
        CONSTRAINT "FK_flow_import_batches_application_id" FOREIGN KEY ("application_id")
          REFERENCES "applications"("id") ON DELETE SET NULL,
        CONSTRAINT "FK_flow_import_batches_criminal_case_id" FOREIGN KEY ("criminal_case_id")
          REFERENCES "criminal_cases"("id") ON DELETE SET NULL,
        CONSTRAINT "FK_flow_import_batches_created_by" FOREIGN KEY ("created_by")
          REFERENCES "users"("id") ON DELETE SET NULL,
        CONSTRAINT "FK_flow_import_batches_rolled_back_by" FOREIGN KEY ("rolled_back_by")
          REFERENCES "users"("id") ON DELETE SET NULL
      );
    `);
    // Bitta fayl faqat bir marta saqlanadi (bekor qilingan import qayta yuklanishi mumkin)
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_flow_import_batches_sha256_committed"
         ON "flow_import_batches" ("file_sha256") WHERE "status" = 'COMMITTED';`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_flow_import_batches_created_at" ON "flow_import_batches" ("created_at" DESC);`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "bank_aliases" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "bank_id" uuid NOT NULL,
        "alias" character varying(120) NOT NULL,
        "label" character varying(150),
        CONSTRAINT "PK_bank_aliases_id" PRIMARY KEY ("id"),
        CONSTRAINT "FK_bank_aliases_bank_id" FOREIGN KEY ("bank_id")
          REFERENCES "banks"("id") ON DELETE CASCADE
      );
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_bank_aliases_alias" ON "bank_aliases" ("alias");`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_bank_aliases_bank_id" ON "bank_aliases" ("bank_id");`,
    );

    await queryRunner.query(
      `ALTER TABLE "transfers" ADD COLUMN IF NOT EXISTS "import_batch_id" uuid;`,
    );
    await queryRunner.query(`ALTER TABLE "transfers" ADD COLUMN IF NOT EXISTS "source_ref" jsonb;`);
    await queryRunner.query(`
      DO $$ BEGIN
        ALTER TABLE "transfers" ADD CONSTRAINT "FK_transfers_import_batch_id"
          FOREIGN KEY ("import_batch_id") REFERENCES "flow_import_batches"("id") ON DELETE SET NULL;
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_transfers_import_batch_id" ON "transfers" ("import_batch_id");`,
    );
    // Dublikat o'tkazma qidiruvi: jo'natuvchi + summa + vaqt oralig'i
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_transfers_sender_amount_at" ON "transfers" ("sender_card_id", "amount", "transfer_at");`,
    );

    await this.seedBankAliases(queryRunner);
  }

  private async seedBankAliases(queryRunner: QueryRunner): Promise<void> {
    const banks: Array<{ id: string; name: string | null }> = await queryRunner.query(
      `SELECT "id", "name" FROM "banks" WHERE "name" IS NOT NULL ORDER BY "created_at" ASC`,
    );
    const bankByKey = new Map<string, string>();
    for (const b of banks) {
      const key = normalizeBankAlias(b.name);
      if (key && !bankByKey.has(key)) bankByKey.set(key, b.id);
    }

    const rows = new Map<string, { bankId: string; label: string }>();
    // 1) Har bir mavjud bankning o'z nomi
    for (const b of banks) {
      const key = normalizeBankAlias(b.name);
      if (key && bankByKey.get(key) === b.id && !rows.has(key)) {
        rows.set(key, { bankId: b.id, label: b.name ?? key });
      }
    }
    // 2) Guruhlar: guruhdagi istalgan nom bazadagi bankka mos kelsa — butun guruh o'sha bankka
    for (const group of BANK_ALIAS_GROUPS) {
      const keys = group.map((g) => ({ key: normalizeBankAlias(g), label: g }));
      const bankId = keys.map((k) => (k.key ? bankByKey.get(k.key) : undefined)).find(Boolean);
      if (!bankId) continue;
      for (const k of keys) {
        if (k.key && !rows.has(k.key)) rows.set(k.key, { bankId, label: k.label });
      }
    }

    for (const [alias, { bankId, label }] of rows) {
      await queryRunner.query(
        `INSERT INTO "bank_aliases" ("bank_id", "alias", "label") VALUES ($1, $2, $3)
         ON CONFLICT ("alias") DO NOTHING`,
        [bankId, alias, label.slice(0, 150)],
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_transfers_sender_amount_at";`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_transfers_import_batch_id";`);
    await queryRunner.query(
      `ALTER TABLE "transfers" DROP CONSTRAINT IF EXISTS "FK_transfers_import_batch_id";`,
    );
    await queryRunner.query(`ALTER TABLE "transfers" DROP COLUMN IF EXISTS "source_ref";`);
    await queryRunner.query(`ALTER TABLE "transfers" DROP COLUMN IF EXISTS "import_batch_id";`);
    await queryRunner.query(`DROP TABLE IF EXISTS "bank_aliases";`);
    await queryRunner.query(`DROP TABLE IF EXISTS "flow_import_batches";`);
  }
}

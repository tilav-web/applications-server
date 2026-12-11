import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * AGENTS.md 1A-9: POS-terminal va merchant identifikatorlari real ob'ektlar bo'lgani uchun o'z
 * master jadvallariga ko'chiriladi. `transfers` jadvalida faqat FK qoladi.
 *
 * 1767800000000 migratsiyasi `transfers.terminal_id` / `transfers.merchant_id` ni varchar sifatida
 * qo'shgan edi. Bu migratsiya ulardagi mavjud qiymatlarni normallashtirib master jadvallarga
 * ko'chiradi va varchar ustunlarni FK (uuid) ga almashtiradi.
 *
 * Normallashtirish `normalizeTerminalMerchantCode()` bilan bir xil: trim, UPPER, bo'shliqlarsiz,
 * faqat A-Z, 0-9, `_`, `-`.
 */
export class NormalizeTerminalsAndMerchants1768000000000 implements MigrationInterface {
  name = 'NormalizeTerminalsAndMerchants1768000000000';

  private normalizeSql(column: string): string {
    return `NULLIF(LEFT(REGEXP_REPLACE(UPPER(REGEXP_REPLACE(TRIM(${column}), '\\s+', '', 'g')), '[^A-Z0-9_-]', '', 'g'), 64), '')`;
  }

  private async columnType(
    queryRunner: QueryRunner,
    table: string,
    column: string,
  ): Promise<string | null> {
    const rows = (await queryRunner.query(
      `SELECT data_type FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2`,
      [table, column],
    )) as Array<{ data_type: string }>;
    return rows[0]?.data_type ?? null;
  }

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "payment_terminals" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "code" varchar(64) NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "PK_payment_terminals_id" PRIMARY KEY ("id")
      );
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_payment_terminals_code" ON "payment_terminals" ("code");`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "merchants" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "code" varchar(64) NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "PK_merchants_id" PRIMARY KEY ("id")
      );
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_merchants_code" ON "merchants" ("code");`,
    );

    // ---- Terminal: transfers.terminal_id (varchar) -> transfers.payment_terminal_id (uuid FK)
    await queryRunner.query(
      `ALTER TABLE "transfers" ADD COLUMN IF NOT EXISTS "payment_terminal_id" uuid;`,
    );
    if ((await this.columnType(queryRunner, 'transfers', 'terminal_id')) === 'character varying') {
      await queryRunner.query(`
        INSERT INTO "payment_terminals" ("code")
        SELECT DISTINCT ${this.normalizeSql('"terminal_id"')} AS code
          FROM "transfers"
         WHERE ${this.normalizeSql('"terminal_id"')} IS NOT NULL
        ON CONFLICT ("code") DO NOTHING;
      `);
      await queryRunner.query(`
        UPDATE "transfers" t
           SET "payment_terminal_id" = pt."id"
          FROM "payment_terminals" pt
         WHERE pt."code" = ${this.normalizeSql('t."terminal_id"')};
      `);
      await queryRunner.query(`DROP INDEX IF EXISTS "IDX_transfers_terminal_id";`);
      await queryRunner.query(`ALTER TABLE "transfers" DROP COLUMN "terminal_id";`);
    }

    // ---- Merchant: transfers.merchant_id (varchar) -> transfers.merchant_id (uuid FK)
    const merchantType = await this.columnType(queryRunner, 'transfers', 'merchant_id');
    if (merchantType === 'character varying') {
      await queryRunner.query(`DROP INDEX IF EXISTS "IDX_transfers_merchant_id";`);
      await queryRunner.query(
        `ALTER TABLE "transfers" RENAME COLUMN "merchant_id" TO "merchant_code_legacy";`,
      );
      await queryRunner.query(`ALTER TABLE "transfers" ADD COLUMN "merchant_id" uuid;`);
      await queryRunner.query(`
        INSERT INTO "merchants" ("code")
        SELECT DISTINCT ${this.normalizeSql('"merchant_code_legacy"')} AS code
          FROM "transfers"
         WHERE ${this.normalizeSql('"merchant_code_legacy"')} IS NOT NULL
        ON CONFLICT ("code") DO NOTHING;
      `);
      await queryRunner.query(`
        UPDATE "transfers" t
           SET "merchant_id" = m."id"
          FROM "merchants" m
         WHERE m."code" = ${this.normalizeSql('t."merchant_code_legacy"')};
      `);
      await queryRunner.query(`ALTER TABLE "transfers" DROP COLUMN "merchant_code_legacy";`);
    } else if (merchantType === null) {
      await queryRunner.query(`ALTER TABLE "transfers" ADD COLUMN "merchant_id" uuid;`);
    }

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_transfers_payment_terminal_id" ON "transfers" ("payment_terminal_id");
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_transfers_merchant_id" ON "transfers" ("merchant_id");
    `);
    await queryRunner.query(`
      DO $$ BEGIN
        ALTER TABLE "transfers"
          ADD CONSTRAINT "FK_transfers_payment_terminal_id"
          FOREIGN KEY ("payment_terminal_id") REFERENCES "payment_terminals"("id") ON DELETE SET NULL;
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    `);
    await queryRunner.query(`
      DO $$ BEGIN
        ALTER TABLE "transfers"
          ADD CONSTRAINT "FK_transfers_merchant_id"
          FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE SET NULL;
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "transfers" DROP CONSTRAINT IF EXISTS "FK_transfers_merchant_id";`,
    );
    await queryRunner.query(
      `ALTER TABLE "transfers" DROP CONSTRAINT IF EXISTS "FK_transfers_payment_terminal_id";`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_transfers_merchant_id";`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_transfers_payment_terminal_id";`);

    // Kodlarni qayta varchar ustunlarga qaytarish (1767800000000 holati)
    await queryRunner.query(
      `ALTER TABLE "transfers" ADD COLUMN IF NOT EXISTS "terminal_id" varchar(64);`,
    );
    await queryRunner.query(`
      UPDATE "transfers" t SET "terminal_id" = pt."code"
        FROM "payment_terminals" pt WHERE pt."id" = t."payment_terminal_id";
    `);
    await queryRunner.query(
      `ALTER TABLE "transfers" ADD COLUMN IF NOT EXISTS "merchant_code_legacy" varchar(64);`,
    );
    await queryRunner.query(`
      UPDATE "transfers" t SET "merchant_code_legacy" = m."code"
        FROM "merchants" m WHERE m."id" = t."merchant_id";
    `);
    await queryRunner.query(`ALTER TABLE "transfers" DROP COLUMN IF EXISTS "merchant_id";`);
    await queryRunner.query(
      `ALTER TABLE "transfers" RENAME COLUMN "merchant_code_legacy" TO "merchant_id";`,
    );
    await queryRunner.query(`ALTER TABLE "transfers" DROP COLUMN IF EXISTS "payment_terminal_id";`);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_transfers_terminal_id" ON "transfers" ("terminal_id");`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_transfers_merchant_id" ON "transfers" ("merchant_id");`,
    );

    await queryRunner.query(`DROP TABLE IF EXISTS "merchants";`);
    await queryRunner.query(`DROP TABLE IF EXISTS "payment_terminals";`);
  }
}

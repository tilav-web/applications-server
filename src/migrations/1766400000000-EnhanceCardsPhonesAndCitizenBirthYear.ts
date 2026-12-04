import { MigrationInterface, QueryRunner } from 'typeorm';

export class EnhanceCardsPhonesAndCitizenBirthYear1766400000000 implements MigrationInterface {
  name = 'EnhanceCardsPhonesAndCitizenBirthYear1766400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. cards jadvaliga ixtiyoriy bank/karta rekvizitlarini qo'shish
    await queryRunner.query(`
      ALTER TABLE "cards"
        ADD COLUMN IF NOT EXISTS "card_type" character varying(30),
        ADD COLUMN IF NOT EXISTS "account_number" character varying(30),
        ADD COLUMN IF NOT EXISTS "bank_branch" character varying(255),
        ADD COLUMN IF NOT EXISTS "issued_date" date,
        ADD COLUMN IF NOT EXISTS "card_status" character varying(30),
        ADD COLUMN IF NOT EXISTS "notes" text
    `);

    // 2. citizens jadvaliga taxminiy yosh / tug'ilgan yil uchun ixtiyoriy birth_year ustunini qo'shish
    await queryRunner.query(`
      ALTER TABLE "citizens"
        ADD COLUMN IF NOT EXISTS "birth_year" smallint
    `);

    await queryRunner.query(`
      UPDATE "citizens"
      SET "birth_year" = EXTRACT(YEAR FROM "birth_date")::smallint
      WHERE "birth_date" IS NOT NULL
        AND "birth_year" IS NULL
        AND EXTRACT(YEAR FROM "birth_date") BETWEEN 1900 AND 2100
    `);

    // 3. cards <-> phones ko'pga-ko'p bog'lanish jadvali (bitta kartada aniq 1 ta faol raqam kafolati bilan)
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "card_phones" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "card_id" uuid NOT NULL,
        "phone_id" uuid NOT NULL,
        "is_active" boolean NOT NULL DEFAULT false,
        "link_type" character varying(30) NOT NULL DEFAULT 'SMS_INFORMING',
        "note" character varying(255),
        CONSTRAINT "PK_card_phones" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_card_phones_card_phone" UNIQUE ("card_id", "phone_id"),
        CONSTRAINT "FK_card_phones_card" FOREIGN KEY ("card_id") REFERENCES "cards"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_card_phones_phone" FOREIGN KEY ("phone_id") REFERENCES "phones"("id") ON DELETE CASCADE
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_card_phones_card_id" ON "card_phones" ("card_id")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_card_phones_phone_id" ON "card_phones" ("phone_id")
    `);

    // PostgreSQL partial unique index: har bir kartada ko'pi bilan 1 ta is_active = true raqam bo'lishi kafolatlanadi
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_card_phones_one_active_per_card"
      ON "card_phones" ("card_id")
      WHERE "is_active" = true
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_card_phones_one_active_per_card"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_card_phones_phone_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_card_phones_card_id"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "card_phones"`);

    await queryRunner.query(`
      ALTER TABLE "citizens"
        DROP COLUMN IF EXISTS "birth_year"
    `);

    await queryRunner.query(`
      ALTER TABLE "cards"
        DROP COLUMN IF EXISTS "notes",
        DROP COLUMN IF EXISTS "card_status",
        DROP COLUMN IF EXISTS "issued_date",
        DROP COLUMN IF EXISTS "bank_branch",
        DROP COLUMN IF EXISTS "account_number",
        DROP COLUMN IF EXISTS "card_type"
    `);
  }
}

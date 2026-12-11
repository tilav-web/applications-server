import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddEvidenceTransfersDamagesToCasesAndCrimes1767900000000
  implements MigrationInterface
{
  name = 'AddEvidenceTransfersDamagesToCasesAndCrimes1767900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "transfers"
      ADD COLUMN IF NOT EXISTS "criminal_case_id" uuid,
      ADD COLUMN IF NOT EXISTS "detected_crime_id" uuid;
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_transfers_criminal_case_id" ON "transfers" ("criminal_case_id");
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_transfers_detected_crime_id" ON "transfers" ("detected_crime_id");
    `);
    await queryRunner.query(`
      DO $$ BEGIN
        ALTER TABLE "transfers"
          ADD CONSTRAINT "FK_transfers_criminal_case_id"
          FOREIGN KEY ("criminal_case_id") REFERENCES "criminal_cases"("id") ON DELETE SET NULL;
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    `);
    await queryRunner.query(`
      DO $$ BEGIN
        ALTER TABLE "transfers"
          ADD CONSTRAINT "FK_transfers_detected_crime_id"
          FOREIGN KEY ("detected_crime_id") REFERENCES "detected_crimes"("id") ON DELETE SET NULL;
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    `);

    await queryRunner.query(`
      ALTER TABLE "application_damages"
      ALTER COLUMN "application_id" DROP NOT NULL,
      ADD COLUMN IF NOT EXISTS "criminal_case_id" uuid,
      ADD COLUMN IF NOT EXISTS "detected_crime_id" uuid;
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_application_damages_criminal_case_id" ON "application_damages" ("criminal_case_id");
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_application_damages_detected_crime_id" ON "application_damages" ("detected_crime_id");
    `);
    await queryRunner.query(`
      DO $$ BEGIN
        ALTER TABLE "application_damages"
          ADD CONSTRAINT "FK_application_damages_criminal_case_id"
          FOREIGN KEY ("criminal_case_id") REFERENCES "criminal_cases"("id") ON DELETE CASCADE;
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    `);
    await queryRunner.query(`
      DO $$ BEGIN
        ALTER TABLE "application_damages"
          ADD CONSTRAINT "FK_application_damages_detected_crime_id"
          FOREIGN KEY ("detected_crime_id") REFERENCES "detected_crimes"("id") ON DELETE CASCADE;
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    `);

    await queryRunner.query(`
      ALTER TABLE "criminal_cases"
      ADD COLUMN IF NOT EXISTS "suspect_tree" jsonb DEFAULT '[]'::jsonb;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "criminal_cases" DROP COLUMN IF EXISTS "suspect_tree";`);

    await queryRunner.query(
      `ALTER TABLE "application_damages" DROP CONSTRAINT IF EXISTS "FK_application_damages_detected_crime_id";`,
    );
    await queryRunner.query(
      `ALTER TABLE "application_damages" DROP CONSTRAINT IF EXISTS "FK_application_damages_criminal_case_id";`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_application_damages_detected_crime_id";`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_application_damages_criminal_case_id";`,
    );
    await queryRunner.query(`
      ALTER TABLE "application_damages"
      DROP COLUMN IF EXISTS "detected_crime_id",
      DROP COLUMN IF EXISTS "criminal_case_id";
    `);

    await queryRunner.query(
      `ALTER TABLE "transfers" DROP CONSTRAINT IF EXISTS "FK_transfers_detected_crime_id";`,
    );
    await queryRunner.query(
      `ALTER TABLE "transfers" DROP CONSTRAINT IF EXISTS "FK_transfers_criminal_case_id";`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_transfers_detected_crime_id";`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_transfers_criminal_case_id";`);
    await queryRunner.query(`
      ALTER TABLE "transfers"
      DROP COLUMN IF EXISTS "detected_crime_id",
      DROP COLUMN IF EXISTS "criminal_case_id";
    `);
  }
}

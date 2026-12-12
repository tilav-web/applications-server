import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Jinoyat ishi jabrlanuvchisini master `citizens` jadvaliga bog'lash (AGENTS §1.A.4).
 * Ustun NULL bo'lishi mumkin: faqat ishonchli moslashda (ism + tug'ilgan sana) to'ldiriladi.
 */
export class AddCriminalCaseVictimCitizenId1768200000000 implements MigrationInterface {
  name = 'AddCriminalCaseVictimCitizenId1768200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "criminal_cases" ADD COLUMN IF NOT EXISTS "victim_citizen_id" uuid NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_criminal_cases_victim_citizen_id" ON "criminal_cases" ("victim_citizen_id")`,
    );
    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'FK_criminal_cases_victim_citizen_id'
        ) THEN
          ALTER TABLE "criminal_cases"
            ADD CONSTRAINT "FK_criminal_cases_victim_citizen_id"
            FOREIGN KEY ("victim_citizen_id") REFERENCES "citizens"("id") ON DELETE SET NULL;
        END IF;
      END $$;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "criminal_cases" DROP CONSTRAINT IF EXISTS "FK_criminal_cases_victim_citizen_id"`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_criminal_cases_victim_citizen_id"`);
    await queryRunner.query(
      `ALTER TABLE "criminal_cases" DROP COLUMN IF EXISTS "victim_citizen_id"`,
    );
  }
}

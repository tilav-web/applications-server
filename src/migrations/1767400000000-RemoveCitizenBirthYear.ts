import type { MigrationInterface, QueryRunner } from 'typeorm';

export class RemoveCitizenBirthYear1767400000000 implements MigrationInterface {
  name = 'RemoveCitizenBirthYear1767400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "citizens"
        DROP COLUMN IF EXISTS "birth_year"
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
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
  }
}

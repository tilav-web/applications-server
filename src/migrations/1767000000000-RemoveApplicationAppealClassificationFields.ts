import type { MigrationInterface, QueryRunner } from 'typeorm';

export class RemoveApplicationAppealClassificationFields1767000000000 implements MigrationInterface {
  name = 'RemoveApplicationAppealClassificationFields1767000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL statement_timeout = 0;`);

    await queryRunner.query(`
      DROP INDEX IF EXISTS "IDX_applications_appeal_type";
    `);

    await queryRunner.query(`
      ALTER TABLE "applications"
      DROP COLUMN IF EXISTS "applicant_type",
      DROP COLUMN IF EXISTS "submission_form",
      DROP COLUMN IF EXISTS "appeal_type";
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "applications"
      ADD COLUMN IF NOT EXISTS "appeal_type" varchar(30) NOT NULL DEFAULT 'APPEAL',
      ADD COLUMN IF NOT EXISTS "submission_form" varchar(30) NOT NULL DEFAULT 'WRITTEN',
      ADD COLUMN IF NOT EXISTS "applicant_type" varchar(30) NOT NULL DEFAULT 'INDIVIDUAL';
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_applications_appeal_type" ON "applications" ("appeal_type");
    `);
  }
}

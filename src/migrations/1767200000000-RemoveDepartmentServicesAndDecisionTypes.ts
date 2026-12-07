import type { MigrationInterface, QueryRunner } from 'typeorm';

export class RemoveDepartmentServicesAndDecisionTypes1767200000000 implements MigrationInterface {
  name = 'RemoveDepartmentServicesAndDecisionTypes1767200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL statement_timeout = 0;`);

    await queryRunner.query(`
      DROP INDEX IF EXISTS "IDX_applications_department_service_id";
    `);

    await queryRunner.query(`
      ALTER TABLE "applications"
      DROP CONSTRAINT IF EXISTS "FK_applications_dept_service",
      DROP CONSTRAINT IF EXISTS "FK_applications_dec_type";
    `);

    await queryRunner.query(`
      ALTER TABLE "applications"
      DROP COLUMN IF EXISTS "department_service_id" CASCADE,
      DROP COLUMN IF EXISTS "decision_type_id" CASCADE;
    `);

    await queryRunner.query(`
      ALTER TABLE "detected_crimes"
      DROP CONSTRAINT IF EXISTS "FK_dc_dept_service",
      DROP CONSTRAINT IF EXISTS "FK_dc_decision";
    `);

    await queryRunner.query(`
      ALTER TABLE "detected_crimes"
      DROP COLUMN IF EXISTS "department_service_id" CASCADE,
      DROP COLUMN IF EXISTS "decision_type_id" CASCADE;
    `);

    await queryRunner.query(`
      ALTER TABLE "application_status_history"
      DROP COLUMN IF EXISTS "decision_type_name";
    `);

    await queryRunner.query(`
      DROP TABLE IF EXISTS "department_services" CASCADE;
    `);

    await queryRunner.query(`
      DROP TABLE IF EXISTS "decision_types" CASCADE;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "department_services" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "name" varchar(255) NOT NULL UNIQUE,
        "short_name" varchar(50),
        "is_active" boolean NOT NULL DEFAULT true,
        CONSTRAINT "PK_department_services" PRIMARY KEY ("id")
      );
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "decision_types" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "name" varchar(255) NOT NULL UNIQUE,
        "is_active" boolean NOT NULL DEFAULT true,
        CONSTRAINT "PK_decision_types" PRIMARY KEY ("id")
      );
    `);

    await queryRunner.query(`
      ALTER TABLE "applications"
      ADD COLUMN IF NOT EXISTS "department_service_id" uuid,
      ADD COLUMN IF NOT EXISTS "decision_type_id" uuid;
    `);

    await queryRunner.query(`
      ALTER TABLE "applications"
      ADD CONSTRAINT "FK_applications_dept_service" FOREIGN KEY ("department_service_id") REFERENCES "department_services"("id") ON DELETE SET NULL,
      ADD CONSTRAINT "FK_applications_dec_type" FOREIGN KEY ("decision_type_id") REFERENCES "decision_types"("id") ON DELETE SET NULL;
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_applications_department_service_id" ON "applications" ("department_service_id");
    `);

    await queryRunner.query(`
      ALTER TABLE "detected_crimes"
      ADD COLUMN IF NOT EXISTS "department_service_id" uuid NULL,
      ADD COLUMN IF NOT EXISTS "decision_type_id" uuid NULL;
    `);

    await queryRunner.query(`
      ALTER TABLE "detected_crimes"
      ADD CONSTRAINT "FK_dc_dept_service" FOREIGN KEY ("department_service_id") REFERENCES "department_services"("id") ON DELETE SET NULL,
      ADD CONSTRAINT "FK_dc_decision" FOREIGN KEY ("decision_type_id") REFERENCES "decision_types"("id") ON DELETE SET NULL;
    `);

    await queryRunner.query(`
      ALTER TABLE "application_status_history"
      ADD COLUMN IF NOT EXISTS "decision_type_name" varchar(255) NULL;
    `);
  }
}

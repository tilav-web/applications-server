import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateCriminalCasesTableAndLinkApplications1766500000000 implements MigrationInterface {
  name = 'CreateCriminalCasesTableAndLinkApplications1766500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "criminal_cases" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),

        "external_stat_id" character varying(64),
        "account_type" character varying(80),
        "case_number" character varying(120),
        "previous_case_numbers" jsonb NOT NULL DEFAULT '[]'::jsonb,

        "is_attempt_jk25" character varying(60),
        "crime_id" uuid,
        "crime_article_raw" character varying(120),
        "crime_part" character varying(60),
        "crime_band" character varying(60),

        "committed_at" TIMESTAMP WITH TIME ZONE,
        "committed_time_note" character varying(80),
        "decision_label" character varying(160),
        "initiated_at" TIMESTAMP WITH TIME ZONE,
        "registered_at" TIMESTAMP WITH TIME ZONE,

        "region_name" character varying(120),
        "district_id" uuid,
        "neighborhood_id" uuid,
        "cyber_district_id" uuid,
        "sector" character varying(40),

        "card_approval_status" character varying(120),
        "investigation_result" character varying(255),
        "crime_gravity" character varying(120),
        "classification" character varying(255),

        "investigating_organ_id" uuid,
        "investigator_id" uuid,
        "investigator_raw" character varying(255),

        "fabula" text,
        "fabula_search_latin" text,
        "extracted_card_numbers" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "stat_flags" jsonb NOT NULL DEFAULT '{}'::jsonb,

        "refusal_organ" character varying(255),
        "is_solved" boolean NOT NULL DEFAULT false,
        "solved_raw" character varying(40),
        "officer_notes" text,

        "created_by_id" uuid,
        "updated_by_id" uuid,
        "last_imported_at" TIMESTAMP WITH TIME ZONE,

        "is_deleted" boolean NOT NULL DEFAULT false,
        "deleted_at" TIMESTAMP WITH TIME ZONE,
        "deleted_by_id" uuid,

        CONSTRAINT "PK_criminal_cases" PRIMARY KEY ("id"),
        CONSTRAINT "FK_criminal_cases_crime" FOREIGN KEY ("crime_id") REFERENCES "crimes"("id") ON DELETE SET NULL,
        CONSTRAINT "FK_criminal_cases_district" FOREIGN KEY ("district_id") REFERENCES "districts"("id") ON DELETE SET NULL,
        CONSTRAINT "FK_criminal_cases_neighborhood" FOREIGN KEY ("neighborhood_id") REFERENCES "neighborhoods"("id") ON DELETE SET NULL,
        CONSTRAINT "FK_criminal_cases_cyber_district" FOREIGN KEY ("cyber_district_id") REFERENCES "districts"("id") ON DELETE SET NULL,
        CONSTRAINT "FK_criminal_cases_investigating_organ" FOREIGN KEY ("investigating_organ_id") REFERENCES "investigating_organs"("id") ON DELETE SET NULL,
        CONSTRAINT "FK_criminal_cases_investigator" FOREIGN KEY ("investigator_id") REFERENCES "investigators"("id") ON DELETE SET NULL,
        CONSTRAINT "FK_criminal_cases_created_by" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL,
        CONSTRAINT "FK_criminal_cases_updated_by" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL
      )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_criminal_cases_active_external_stat_id"
      ON "criminal_cases" ("external_stat_id")
      WHERE "is_deleted" = false AND "external_stat_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_criminal_cases_case_number"
      ON "criminal_cases" ("case_number")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_criminal_cases_district_id"
      ON "criminal_cases" ("district_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_criminal_cases_cyber_district_id"
      ON "criminal_cases" ("cyber_district_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_criminal_cases_crime_id"
      ON "criminal_cases" ("crime_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_criminal_cases_initiated_at"
      ON "criminal_cases" ("initiated_at")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_criminal_cases_is_solved"
      ON "criminal_cases" ("is_solved")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_criminal_cases_created_by_id"
      ON "criminal_cases" ("created_by_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_criminal_cases_is_deleted_initiated_at"
      ON "criminal_cases" ("is_deleted", "initiated_at")
    `);

    // 1 : N bog'lanish: applications.criminal_case_id -> criminal_cases.id
    await queryRunner.query(`
      ALTER TABLE "applications"
        ADD COLUMN IF NOT EXISTS "criminal_case_id" uuid
    `);

    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'FK_applications_criminal_case'
        ) THEN
          ALTER TABLE "applications"
            ADD CONSTRAINT "FK_applications_criminal_case"
            FOREIGN KEY ("criminal_case_id")
            REFERENCES "criminal_cases"("id")
            ON DELETE SET NULL;
        END IF;
      END $$;
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_applications_criminal_case_id"
      ON "applications" ("criminal_case_id")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_applications_criminal_case_id"`);
    await queryRunner.query(`
      ALTER TABLE "applications"
        DROP CONSTRAINT IF EXISTS "FK_applications_criminal_case",
        DROP COLUMN IF EXISTS "criminal_case_id"
    `);

    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_criminal_cases_is_deleted_initiated_at"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_criminal_cases_created_by_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_criminal_cases_is_solved"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_criminal_cases_initiated_at"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_criminal_cases_crime_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_criminal_cases_cyber_district_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_criminal_cases_district_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_criminal_cases_case_number"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_criminal_cases_active_external_stat_id"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "criminal_cases"`);
  }
}

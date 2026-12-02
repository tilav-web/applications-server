import { MigrationInterface, QueryRunner } from 'typeorm';

export class EnhanceDetectedCrimesAndInvestigators1765900000000 implements MigrationInterface {
  name = 'EnhanceDetectedCrimesAndInvestigators1765900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. Mahallalar master jadvaliga "sector" (1-4) ustunini qo'shish
    await queryRunner.query(`
      ALTER TABLE "neighborhoods"
      ADD COLUMN IF NOT EXISTS "sector" integer NULL
    `);

    // 2. Yangi Master jadval: Tergov organlari ("investigating_organs")
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "investigating_organs" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "name" character varying(255) NOT NULL,
        "short_name" character varying(120) NULL,
        "district_id" uuid NULL,
        "is_active" boolean NOT NULL DEFAULT true,
        CONSTRAINT "PK_investigating_organs" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_investigating_organs_name" UNIQUE ("name"),
        CONSTRAINT "FK_investigating_organs_district"
          FOREIGN KEY ("district_id") REFERENCES "districts"("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_investigating_organs_name_lower"
      ON "investigating_organs" (LOWER("name"))
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_investigating_organs_district_id"
      ON "investigating_organs" ("district_id")
    `);

    // 3. Yangi Master jadval: Tergovchilar va Surishtiruvchilar ("investigators")
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "investigators" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "full_name" character varying(200) NOT NULL,
        "position" character varying(120) NULL,
        "rank" character varying(100) NULL,
        "phone_number" character varying(30) NULL,
        "investigating_organ_id" uuid NULL,
        "district_id" uuid NULL,
        "is_active" boolean NOT NULL DEFAULT true,
        CONSTRAINT "PK_investigators" PRIMARY KEY ("id"),
        CONSTRAINT "FK_investigators_organ"
          FOREIGN KEY ("investigating_organ_id") REFERENCES "investigating_organs"("id") ON DELETE SET NULL,
        CONSTRAINT "FK_investigators_district"
          FOREIGN KEY ("district_id") REFERENCES "districts"("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_investigators_full_name_lower"
      ON "investigators" (LOWER("full_name"))
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_investigators_organ_id"
      ON "investigators" ("investigating_organ_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_investigators_district_id"
      ON "investigators" ("district_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_investigators_full_name"
      ON "investigators" ("full_name")
    `);

    // 4. "detected_crimes" jadvaliga 1-Shakl / tahliliy_hisobot ustunlari va FK larni qo'shish
    await queryRunner.query(`
      ALTER TABLE "detected_crimes"
        ADD COLUMN IF NOT EXISTS "external_stat_id" character varying(64) NULL,
        ADD COLUMN IF NOT EXISTS "account_type" character varying(80) NULL,
        ADD COLUMN IF NOT EXISTS "fabula_hash" character varying(64) NULL,
        ADD COLUMN IF NOT EXISTS "committed_at" TIMESTAMP WITH TIME ZONE NULL,
        ADD COLUMN IF NOT EXISTS "committed_time_note" character varying(80) NULL,
        ADD COLUMN IF NOT EXISTS "registered_at" TIMESTAMP WITH TIME ZONE NULL,
        ADD COLUMN IF NOT EXISTS "crime_part" character varying(50) NULL,
        ADD COLUMN IF NOT EXISTS "crime_band" character varying(50) NULL,
        ADD COLUMN IF NOT EXISTS "is_attempt_jk25" boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS "crime_gravity" character varying(40) NULL,
        ADD COLUMN IF NOT EXISTS "crime_category_label" character varying(255) NULL,
        ADD COLUMN IF NOT EXISTS "neighborhood_id" uuid NULL,
        ADD COLUMN IF NOT EXISTS "sector" integer NULL,
        ADD COLUMN IF NOT EXISTS "cyber_district_id" uuid NULL,
        ADD COLUMN IF NOT EXISTS "investigating_organ_id" uuid NULL,
        ADD COLUMN IF NOT EXISTS "investigator_id" uuid NULL,
        ADD COLUMN IF NOT EXISTS "card_approval_status" character varying(100) NULL,
        ADD COLUMN IF NOT EXISTS "investigation_result" character varying(255) NULL,
        ADD COLUMN IF NOT EXISTS "is_solved" boolean NULL,
        ADD COLUMN IF NOT EXISTS "stat_flags" jsonb NULL DEFAULT '{}'::jsonb,
        ADD COLUMN IF NOT EXISTS "previous_decision_numbers" jsonb NOT NULL DEFAULT '[]'::jsonb
    `);

    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FK_detected_crimes_neighborhood') THEN
          ALTER TABLE "detected_crimes"
          ADD CONSTRAINT "FK_detected_crimes_neighborhood"
          FOREIGN KEY ("neighborhood_id") REFERENCES "neighborhoods"("id") ON DELETE SET NULL;
        END IF;

        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FK_detected_crimes_cyber_district') THEN
          ALTER TABLE "detected_crimes"
          ADD CONSTRAINT "FK_detected_crimes_cyber_district"
          FOREIGN KEY ("cyber_district_id") REFERENCES "districts"("id") ON DELETE SET NULL;
        END IF;

        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FK_detected_crimes_investigating_organ') THEN
          ALTER TABLE "detected_crimes"
          ADD CONSTRAINT "FK_detected_crimes_investigating_organ"
          FOREIGN KEY ("investigating_organ_id") REFERENCES "investigating_organs"("id") ON DELETE SET NULL;
        END IF;

        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FK_detected_crimes_investigator') THEN
          ALTER TABLE "detected_crimes"
          ADD CONSTRAINT "FK_detected_crimes_investigator"
          FOREIGN KEY ("investigator_id") REFERENCES "investigators"("id") ON DELETE SET NULL;
        END IF;
      END$$;
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_detected_crimes_active_external_stat_id"
      ON "detected_crimes" ("external_stat_id")
      WHERE "is_deleted" = false AND "external_stat_id" IS NOT NULL
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_detected_crimes_neighborhood_id"
      ON "detected_crimes" ("neighborhood_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_detected_crimes_investigator_id"
      ON "detected_crimes" ("investigator_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_detected_crimes_organ_id"
      ON "detected_crimes" ("investigating_organ_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_detected_crimes_fabula_hash"
      ON "detected_crimes" ("fabula_hash")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_detected_crimes_fabula_hash"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_detected_crimes_organ_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_detected_crimes_investigator_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_detected_crimes_neighborhood_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_detected_crimes_active_external_stat_id"`);

    await queryRunner.query(`
      ALTER TABLE "detected_crimes"
        DROP CONSTRAINT IF EXISTS "FK_detected_crimes_investigator",
        DROP CONSTRAINT IF EXISTS "FK_detected_crimes_investigating_organ",
        DROP CONSTRAINT IF EXISTS "FK_detected_crimes_cyber_district",
        DROP CONSTRAINT IF EXISTS "FK_detected_crimes_neighborhood"
    `);

    await queryRunner.query(`
      ALTER TABLE "detected_crimes"
        DROP COLUMN IF EXISTS "previous_decision_numbers",
        DROP COLUMN IF EXISTS "stat_flags",
        DROP COLUMN IF EXISTS "is_solved",
        DROP COLUMN IF EXISTS "investigation_result",
        DROP COLUMN IF EXISTS "card_approval_status",
        DROP COLUMN IF EXISTS "investigator_id",
        DROP COLUMN IF EXISTS "investigating_organ_id",
        DROP COLUMN IF EXISTS "cyber_district_id",
        DROP COLUMN IF EXISTS "sector",
        DROP COLUMN IF EXISTS "neighborhood_id",
        DROP COLUMN IF EXISTS "crime_category_label",
        DROP COLUMN IF EXISTS "crime_gravity",
        DROP COLUMN IF EXISTS "is_attempt_jk25",
        DROP COLUMN IF EXISTS "crime_band",
        DROP COLUMN IF EXISTS "crime_part",
        DROP COLUMN IF EXISTS "registered_at",
        DROP COLUMN IF EXISTS "committed_time_note",
        DROP COLUMN IF EXISTS "committed_at",
        DROP COLUMN IF EXISTS "fabula_hash",
        DROP COLUMN IF EXISTS "account_type",
        DROP COLUMN IF EXISTS "external_stat_id"
    `);

    await queryRunner.query(`DROP TABLE IF EXISTS "investigators"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "investigating_organs"`);
    await queryRunner.query(`ALTER TABLE "neighborhoods" DROP COLUMN IF EXISTS "sector"`);
  }
}

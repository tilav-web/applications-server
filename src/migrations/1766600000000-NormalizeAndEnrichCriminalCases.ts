import { MigrationInterface, QueryRunner } from 'typeorm';

export class NormalizeAndEnrichCriminalCases1766600000000 implements MigrationInterface {
  name = 'NormalizeAndEnrichCriminalCases1766600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. criminal_cases jadvaliga analitik va sifat nazorati ustunlarini qo'shish
    await queryRunner.query(`
      ALTER TABLE "criminal_cases"
        ADD COLUMN IF NOT EXISTS "extracted_phone_numbers" jsonb NOT NULL DEFAULT '[]'::jsonb,
        ADD COLUMN IF NOT EXISTS "procedural_stage" varchar(40),
        ADD COLUMN IF NOT EXISTS "damage_amount" numeric(18, 2),
        ADD COLUMN IF NOT EXISTS "damage_currency" varchar(10) DEFAULT 'UZS',
        ADD COLUMN IF NOT EXISTS "crime_method_id" uuid,
        ADD COLUMN IF NOT EXISTS "platform" varchar(60),
        ADD COLUMN IF NOT EXISTS "appeal_channel" varchar(30),
        ADD COLUMN IF NOT EXISTS "appeal_number_raw" varchar(80),
        ADD COLUMN IF NOT EXISTS "victim_full_name" varchar(255),
        ADD COLUMN IF NOT EXISTS "victim_birth_date" date,
        ADD COLUMN IF NOT EXISTS "has_data_quality_warning" boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS "data_quality_notes" varchar(255);
    `);

    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'FK_criminal_cases_crime_method'
        ) THEN
          ALTER TABLE "criminal_cases"
            ADD CONSTRAINT "FK_criminal_cases_crime_method"
            FOREIGN KEY ("crime_method_id") REFERENCES "crime_methods"("id") ON DELETE SET NULL;
        END IF;
      END $$;
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_criminal_cases_procedural_stage" ON "criminal_cases" ("procedural_stage");
      CREATE INDEX IF NOT EXISTS "IDX_criminal_cases_crime_method_id" ON "criminal_cases" ("crime_method_id");
      CREATE INDEX IF NOT EXISTS "IDX_criminal_cases_platform" ON "criminal_cases" ("platform");
      CREATE INDEX IF NOT EXISTS "IDX_criminal_cases_damage_amount" ON "criminal_cases" ("damage_amount");
      CREATE INDEX IF NOT EXISTS "IDX_criminal_cases_has_dq_warning" ON "criminal_cases" ("has_data_quality_warning");
      CREATE INDEX IF NOT EXISTS "IDX_criminal_cases_appeal_number_raw" ON "criminal_cases" ("appeal_number_raw");
    `);

    // 2. Yagona master `cards` bilan M:N bog'lovchi jadval (`criminal_case_cards`)
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "criminal_case_cards" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
        "criminal_case_id" uuid NOT NULL,
        "card_id" uuid NOT NULL,
        "role" varchar(20) NOT NULL DEFAULT 'UNKNOWN',
        "source" varchar(20) NOT NULL DEFAULT 'FABULA',
        CONSTRAINT "PK_criminal_case_cards" PRIMARY KEY ("id"),
        CONSTRAINT "FK_criminal_case_cards_cc" FOREIGN KEY ("criminal_case_id") REFERENCES "criminal_cases"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_criminal_case_cards_card" FOREIGN KEY ("card_id") REFERENCES "cards"("id") ON DELETE CASCADE
      );
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_criminal_case_cards_pair" ON "criminal_case_cards" ("criminal_case_id", "card_id");
      CREATE INDEX IF NOT EXISTS "IDX_criminal_case_cards_card_id" ON "criminal_case_cards" ("card_id");
    `);

    // 3. Yagona master `phones` bilan M:N bog'lovchi jadval (`criminal_case_phones`)
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "criminal_case_phones" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
        "criminal_case_id" uuid NOT NULL,
        "phone_id" uuid NOT NULL,
        "role" varchar(20) NOT NULL DEFAULT 'UNKNOWN',
        "source" varchar(20) NOT NULL DEFAULT 'FABULA',
        CONSTRAINT "PK_criminal_case_phones" PRIMARY KEY ("id"),
        CONSTRAINT "FK_criminal_case_phones_cc" FOREIGN KEY ("criminal_case_id") REFERENCES "criminal_cases"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_criminal_case_phones_phone" FOREIGN KEY ("phone_id") REFERENCES "phones"("id") ON DELETE CASCADE
      );
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_criminal_case_phones_pair" ON "criminal_case_phones" ("criminal_case_id", "phone_id");
      CREATE INDEX IF NOT EXISTS "IDX_criminal_case_phones_phone_id" ON "criminal_case_phones" ("phone_id");
    `);

    // 4. Dublikat tumanlar (masalan "Chiroqchi tumani" -> "Chiroqchi t.") va mahallalarni xavfsiz birlashtirish
    await queryRunner.query(`
      DO $$
      DECLARE
        pair_rec RECORD;
        mfy_rec RECORD;
        canon_mfy_id uuid;
      BEGIN
        FOR pair_rec IN
          WITH normalized AS (
            SELECT
              d.id,
              d.name,
              (d.name ~* '(shahar|shahri|sh\\.?)$') AS is_city,
              LOWER(
                REGEXP_REPLACE(
                  REGEXP_REPLACE(
                    REPLACE(REPLACE(REPLACE(REPLACE(d.name, '‘', ''''), '’', ''''), 'ʻ', ''''), 'ʼ', ''''),
                    '\\s*(tumani|tuman|shahri|shahar|tum\\.?|sh\\.?|t\\.?)\\s*$',
                    '',
                    'i'
                  ),
                  '[''\`.,\\-\\s]+',
                  '',
                  'g'
                )
              ) AS stem,
              (
                (SELECT COUNT(*) FROM applications a WHERE a.district_id = d.id) * 100
                + (CASE WHEN d.region_id IS NOT NULL THEN 50 ELSE 0 END)
                + (SELECT COUNT(*) FROM user_assigned_districts uad WHERE uad.district_id = d.id) * 10
              ) AS priority_score
            FROM districts d
          ),
          ranked AS (
            SELECT
              id,
              name,
              stem,
              is_city,
              FIRST_VALUE(id) OVER (
                PARTITION BY stem, is_city
                ORDER BY priority_score DESC, name ASC, id ASC
              ) AS canon_id,
              COUNT(*) OVER (PARTITION BY stem, is_city) AS grp_cnt
            FROM normalized
            WHERE stem <> ''
          )
          SELECT id AS dup_id, canon_id
          FROM ranked
          WHERE grp_cnt > 1 AND id <> canon_id
        LOOP
          -- Barcha FK ustunlarni kanonik tumanga o'tkazish
          UPDATE applications SET district_id = pair_rec.canon_id WHERE district_id = pair_rec.dup_id;
          UPDATE application_custom_fields SET district_id = pair_rec.canon_id WHERE district_id = pair_rec.dup_id;
          UPDATE citizens SET district_id = pair_rec.canon_id WHERE district_id = pair_rec.dup_id;
          UPDATE criminal_cases SET district_id = pair_rec.canon_id WHERE district_id = pair_rec.dup_id;
          UPDATE criminal_cases SET cyber_district_id = pair_rec.canon_id WHERE cyber_district_id = pair_rec.dup_id;
          UPDATE detected_crimes SET district_id = pair_rec.canon_id WHERE district_id = pair_rec.dup_id;
          UPDATE detected_crimes SET cyber_district_id = pair_rec.canon_id WHERE cyber_district_id = pair_rec.dup_id;
          UPDATE investigating_organs SET district_id = pair_rec.canon_id WHERE district_id = pair_rec.dup_id;
          UPDATE investigators SET district_id = pair_rec.canon_id WHERE district_id = pair_rec.dup_id;
          UPDATE workplaces SET district_id = pair_rec.canon_id WHERE district_id = pair_rec.dup_id;

          -- Hodim tuman biriktirishlarini dublikatsiz ko'chirish
          INSERT INTO user_assigned_districts (user_id, district_id)
          SELECT user_id, pair_rec.canon_id
          FROM user_assigned_districts
          WHERE district_id = pair_rec.dup_id
          ON CONFLICT DO NOTHING;
          DELETE FROM user_assigned_districts WHERE district_id = pair_rec.dup_id;

          -- Mahallalarni kanonik tumanga birlashtirish (bir xil nomli MFY bo'lsa ulash, bo'lmasa ko'chirish)
          FOR mfy_rec IN
            SELECT id, name FROM neighborhoods WHERE district_id = pair_rec.dup_id
          LOOP
            SELECT n.id INTO canon_mfy_id
            FROM neighborhoods n
            WHERE n.district_id = pair_rec.canon_id
              AND LOWER(REGEXP_REPLACE(REPLACE(REPLACE(REPLACE(n.name, '‘', ''''), '’', ''''), 'ʻ', ''''), '[''\`.,\\-\\s"]+', '', 'g'))
                = LOWER(REGEXP_REPLACE(REPLACE(REPLACE(REPLACE(mfy_rec.name, '‘', ''''), '’', ''''), 'ʻ', ''''), '[''\`.,\\-\\s"]+', '', 'g'))
            LIMIT 1;

            IF canon_mfy_id IS NOT NULL THEN
              UPDATE citizens SET neighborhood_id = canon_mfy_id WHERE neighborhood_id = mfy_rec.id;
              UPDATE criminal_cases SET neighborhood_id = canon_mfy_id WHERE neighborhood_id = mfy_rec.id;
              UPDATE detected_crimes SET neighborhood_id = canon_mfy_id WHERE neighborhood_id = mfy_rec.id;
              UPDATE workplaces SET neighborhood_id = canon_mfy_id WHERE neighborhood_id = mfy_rec.id;
              DELETE FROM neighborhoods WHERE id = mfy_rec.id;
            ELSE
              UPDATE neighborhoods SET district_id = pair_rec.canon_id WHERE id = mfy_rec.id;
            END IF;
          END LOOP;

          -- Bo'shagan dublikat tumanni o'chirish
          DELETE FROM districts WHERE id = pair_rec.dup_id;
        END LOOP;
      END $$;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "criminal_case_phones";`);
    await queryRunner.query(`DROP TABLE IF EXISTS "criminal_case_cards";`);
    await queryRunner.query(`
      ALTER TABLE "criminal_cases"
        DROP CONSTRAINT IF EXISTS "FK_criminal_cases_crime_method",
        DROP COLUMN IF EXISTS "data_quality_notes",
        DROP COLUMN IF EXISTS "has_data_quality_warning",
        DROP COLUMN IF EXISTS "victim_birth_date",
        DROP COLUMN IF EXISTS "victim_full_name",
        DROP COLUMN IF EXISTS "appeal_number_raw",
        DROP COLUMN IF EXISTS "appeal_channel",
        DROP COLUMN IF EXISTS "platform",
        DROP COLUMN IF EXISTS "crime_method_id",
        DROP COLUMN IF EXISTS "damage_currency",
        DROP COLUMN IF EXISTS "damage_amount",
        DROP COLUMN IF EXISTS "procedural_stage",
        DROP COLUMN IF EXISTS "extracted_phone_numbers";
    `);
  }
}

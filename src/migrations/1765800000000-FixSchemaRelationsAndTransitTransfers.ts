import { MigrationInterface, QueryRunner } from 'typeorm';

export class FixSchemaRelationsAndTransitTransfers1765800000000 implements MigrationInterface {
  name = 'FixSchemaRelationsAndTransitTransfers1765800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. Tranzit o'tkazmalarni birlamchi jabrlanuvchi zararidan ajratish ustunlari
    await queryRunner.query(`
      ALTER TABLE "transfers"
      ADD COLUMN IF NOT EXISTS "is_transit" boolean NOT NULL DEFAULT false
    `);

    await queryRunner.query(`
      ALTER TABLE "transfers"
      ADD COLUMN IF NOT EXISTS "parent_transfer_id" uuid
    `);

    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'FK_transfers_parent_transfer'
        ) THEN
          ALTER TABLE "transfers"
          ADD CONSTRAINT "FK_transfers_parent_transfer"
          FOREIGN KEY ("parent_transfer_id") REFERENCES "transfers"("id") ON DELETE SET NULL;
        END IF;
      END $$;
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_transfers_is_transit"
      ON "transfers" ("is_transit")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_transfers_parent_transfer_id"
      ON "transfers" ("parent_transfer_id")
    `);

    // 2. applications.transfer_id uchun qolib ketgan Foreign Key cheklovi
    await queryRunner.query(`
      UPDATE "applications" a
      SET "transfer_id" = NULL
      WHERE a."transfer_id" IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM "transfers" t WHERE t."id" = a."transfer_id")
    `);

    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'FK_applications_transfer'
        ) THEN
          ALTER TABLE "applications"
          ADD CONSTRAINT "FK_applications_transfer"
          FOREIGN KEY ("transfer_id") REFERENCES "transfers"("id") ON DELETE SET NULL;
        END IF;
      END $$;
    `);

    // 3. transfers.receiver_identifier_id dagi dublikat FK ni tozalash
    await queryRunner.query(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FK_transfers_receiver_ident')
           AND EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FK_transfers_receiver_identifier_id') THEN
          ALTER TABLE "transfers" DROP CONSTRAINT "FK_transfers_receiver_identifier_id";
        END IF;
      END $$;
    `);

    // 4. entity_application_links: citizen_id FK ni ON DELETE SET NULL ga o'tkazish va barcha indekslarni yaratish
    await queryRunner.query(`
      DO $$
      DECLARE
        fk_rec RECORD;
      BEGIN
        FOR fk_rec IN
          SELECT c.conname
          FROM pg_constraint c
          JOIN pg_class t ON c.conrelid = t.oid
          JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ANY(c.conkey)
          WHERE t.relname = 'entity_application_links'
            AND c.contype = 'f'
            AND a.attname = 'citizen_id'
        LOOP
          EXECUTE format('ALTER TABLE "entity_application_links" DROP CONSTRAINT %I', fk_rec.conname);
        END LOOP;
      END $$;
    `);

    await queryRunner.query(`
      ALTER TABLE "entity_application_links"
      ADD CONSTRAINT "FK_entity_links_citizen"
      FOREIGN KEY ("citizen_id") REFERENCES "citizens"("id") ON DELETE SET NULL
    `);

    // Bo'sh va dublikat qatorlarni tozalab, partial unique indekslarni xavfsiz o'rnatish
    await queryRunner.query(`
      DELETE FROM "entity_application_links"
      WHERE "citizen_id" IS NULL
        AND "card_id" IS NULL
        AND "phone_id" IS NULL
        AND "identifier_id" IS NULL
    `);

    await queryRunner.query(`
      DELETE FROM "entity_application_links" a
      USING "entity_application_links" b
      WHERE a."id" > b."id"
        AND a."application_id" = b."application_id"
        AND a."role" = b."role"
        AND (
          (a."card_id" IS NOT NULL AND a."card_id" = b."card_id")
          OR (a."phone_id" IS NOT NULL AND a."phone_id" = b."phone_id")
          OR (a."identifier_id" IS NOT NULL AND a."identifier_id" = b."identifier_id")
          OR (
            a."citizen_id" IS NOT NULL
            AND a."card_id" IS NULL
            AND a."phone_id" IS NULL
            AND a."identifier_id" IS NULL
            AND b."card_id" IS NULL
            AND b."phone_id" IS NULL
            AND b."identifier_id" IS NULL
            AND a."citizen_id" = b."citizen_id"
          )
        )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_entity_links_app_citizen_only_role"
      ON "entity_application_links" ("application_id", "citizen_id", "role")
      WHERE "citizen_id" IS NOT NULL
        AND "card_id" IS NULL
        AND "phone_id" IS NULL
        AND "identifier_id" IS NULL
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_entity_links_app_card_role"
      ON "entity_application_links" ("application_id", "card_id", "role")
      WHERE "card_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_entity_links_app_phone_role"
      ON "entity_application_links" ("application_id", "phone_id", "role")
      WHERE "phone_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_entity_links_app_identifier_role"
      ON "entity_application_links" ("application_id", "identifier_id", "role")
      WHERE "identifier_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_entity_links_app_role"
      ON "entity_application_links" ("application_id", "role")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_entity_links_citizen_id"
      ON "entity_application_links" ("citizen_id")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_entity_links_card_id"
      ON "entity_application_links" ("card_id")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_entity_links_phone_id"
      ON "entity_application_links" ("phone_id")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_entity_links_identifier_id"
      ON "entity_application_links" ("identifier_id")
    `);

    // 5. detected_crimes.case_number: soft-deleted yozuvlar qayta ishlatishni bloklamasligi uchun partial unique index
    await queryRunner.query(`
      DO $$
      DECLARE
        uq_rec RECORD;
      BEGIN
        FOR uq_rec IN
          SELECT c.conname
          FROM pg_constraint c
          JOIN pg_class t ON c.conrelid = t.oid
          JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ANY(c.conkey)
          WHERE t.relname = 'detected_crimes'
            AND c.contype = 'u'
            AND a.attname = 'case_number'
        LOOP
          EXECUTE format('ALTER TABLE "detected_crimes" DROP CONSTRAINT %I', uq_rec.conname);
        END LOOP;
      END $$;
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_detected_crimes_active_case_number"
      ON "detected_crimes" ("case_number")
      WHERE "is_deleted" = false AND "case_number" IS NOT NULL
    `);

    // 6. Qolib ketgan muhim FK va qidiruv indekslarini yaratish
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_application_documents_application_id"
      ON "application_documents" ("application_id")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_audit_logs_created_at"
      ON "audit_logs" ("created_at")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_audit_logs_user_created"
      ON "audit_logs" ("user_id", "created_at")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_digital_identifiers_normalized_value"
      ON "digital_identifiers" ("normalized_value")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_tcf_transfer_id"
      ON "transfer_custom_fields" ("transfer_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_tcf_card_id"
      ON "transfer_custom_fields" ("card_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_tcf_citizen_id"
      ON "transfer_custom_fields" ("citizen_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_tcf_bank_id"
      ON "transfer_custom_fields" ("bank_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_tcf_payment_provider_id"
      ON "transfer_custom_fields" ("payment_provider_id")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_application_damages_bank_id"
      ON "application_damages" ("bank_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_application_damages_payment_provider_id"
      ON "application_damages" ("payment_provider_id")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_occupations_category_id"
      ON "occupations" ("category_id")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_user_assigned_districts_district_id"
      ON "user_assigned_districts" ("district_id")
    `);

    // 7. neighborhoods -> districts FK kafolati
    await queryRunner.query(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'neighborhoods')
           AND NOT EXISTS (
             SELECT 1
             FROM pg_constraint c
             JOIN pg_class t ON c.conrelid = t.oid
             JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ANY(c.conkey)
             WHERE t.relname = 'neighborhoods'
               AND c.contype = 'f'
               AND a.attname = 'district_id'
           ) THEN
          ALTER TABLE "neighborhoods"
          ADD CONSTRAINT "FK_neighborhoods_district"
          FOREIGN KEY ("district_id") REFERENCES "districts"("id") ON DELETE CASCADE;
        END IF;
      END $$;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_user_assigned_districts_district_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_occupations_category_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_application_damages_payment_provider_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_application_damages_bank_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_tcf_payment_provider_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_tcf_bank_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_tcf_citizen_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_tcf_card_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_tcf_transfer_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_digital_identifiers_normalized_value"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_audit_logs_user_created"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_audit_logs_created_at"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_application_documents_application_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_detected_crimes_active_case_number"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_entity_links_identifier_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_entity_links_phone_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_entity_links_card_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_entity_links_citizen_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_entity_links_app_role"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_entity_links_app_identifier_role"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_entity_links_app_phone_role"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_entity_links_app_card_role"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_entity_links_app_citizen_only_role"`);
    await queryRunner.query(
      `ALTER TABLE "applications" DROP CONSTRAINT IF EXISTS "FK_applications_transfer"`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_transfers_parent_transfer_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_transfers_is_transit"`);
    await queryRunner.query(
      `ALTER TABLE "transfers" DROP CONSTRAINT IF EXISTS "FK_transfers_parent_transfer"`,
    );
    await queryRunner.query(`ALTER TABLE "transfers" DROP COLUMN IF EXISTS "parent_transfer_id"`);
    await queryRunner.query(`ALTER TABLE "transfers" DROP COLUMN IF EXISTS "is_transit"`);
  }
}

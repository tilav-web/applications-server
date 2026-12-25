import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Hodim mas'uliyatlari: yozuv turi (murojaat / jinoyat ishi / aniqlangan jinoyat) × mezon.
 * `user_assigned_crime_methods` murojaatlar mas'uliyatiga ko'chiriladi; eski jadval zaxira bo'lib qoladi
 * (kod uni endi o'qimaydi va yozmaydi).
 */
export class CreateUserResponsibilities1769200000000 implements MigrationInterface {
  name = 'CreateUserResponsibilities1769200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "user_responsibilities" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "user_id" uuid NOT NULL,
        "entity_type" character varying(20) NOT NULL,
        "criterion" character varying(20) NOT NULL,
        "crime_method_id" uuid,
        "crime_id" uuid,
        "min_amount" numeric(18,2),
        "source" character varying(10) NOT NULL DEFAULT 'SELF',
        "assigned_by_id" uuid,
        CONSTRAINT "PK_user_responsibilities" PRIMARY KEY ("id"),
        CONSTRAINT "FK_user_resp_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_user_resp_method" FOREIGN KEY ("crime_method_id") REFERENCES "crime_methods"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_user_resp_crime" FOREIGN KEY ("crime_id") REFERENCES "crimes"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_user_resp_assigned_by" FOREIGN KEY ("assigned_by_id") REFERENCES "users"("id") ON DELETE SET NULL,
        CONSTRAINT "CHK_user_resp_entity" CHECK ("entity_type" IN ('APPLICATION', 'CRIMINAL_CASE', 'DETECTED_CRIME')),
        CONSTRAINT "CHK_user_resp_source" CHECK ("source" IN ('ADMIN', 'SELF')),
        CONSTRAINT "CHK_user_resp_criterion" CHECK (
          ("criterion" = 'CRIME_METHOD' AND "crime_method_id" IS NOT NULL AND "crime_id" IS NULL AND "min_amount" IS NULL)
          OR ("criterion" = 'CRIME' AND "crime_id" IS NOT NULL AND "crime_method_id" IS NULL AND "min_amount" IS NULL)
          OR ("criterion" = 'MIN_AMOUNT' AND "min_amount" > 0 AND "crime_id" IS NULL AND "crime_method_id" IS NULL)
          OR ("criterion" = 'REPEAT' AND "crime_id" IS NULL AND "crime_method_id" IS NULL AND "min_amount" IS NULL)
        )
      );
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_user_resp_method" ON "user_responsibilities" ("user_id", "entity_type", "crime_method_id") WHERE "criterion" = 'CRIME_METHOD'`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_user_resp_crime" ON "user_responsibilities" ("user_id", "entity_type", "crime_id") WHERE "criterion" = 'CRIME'`,
    );
    // Summa chegarasi va "takroriy" — har yozuv turi uchun bittadan
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_user_resp_single" ON "user_responsibilities" ("user_id", "entity_type", "criterion") WHERE "criterion" IN ('MIN_AMOUNT', 'REPEAT')`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_user_resp_entity" ON "user_responsibilities" ("entity_type", "criterion")`,
    );
    // Kim belgilagani saqlanmagan — admin belgilagan deb olinadi (hodim o'zgartirsa ogohlantirish chiqadi)
    await queryRunner.query(`
      INSERT INTO "user_responsibilities" ("user_id", "entity_type", "criterion", "crime_method_id", "source")
      SELECT "user_id", 'APPLICATION', 'CRIME_METHOD', "crime_method_id", 'ADMIN'
      FROM "user_assigned_crime_methods"
      ON CONFLICT DO NOTHING
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "user_responsibilities"`);
  }
}

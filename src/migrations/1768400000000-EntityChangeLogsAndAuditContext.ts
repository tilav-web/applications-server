import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Audit yaxshilanishi:
 *  - audit_logs: request_id va source ustunlari (HTTP so'rov / fon ish bilan bog'lash uchun);
 *  - entity_change_logs: yozuv darajasidagi o'zgarishlar tarixi (kim, qachon, qaysi maydon: eski -> yangi);
 *  - audit_retention_days sozlamasi 365 kundan past bo'lsa 365 ga ko'tariladi (0 = cheksiz saqlanadi).
 */
export class EntityChangeLogsAndAuditContext1768400000000 implements MigrationInterface {
  name = 'EntityChangeLogsAndAuditContext1768400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "request_id" varchar(64)`,
    );
    await queryRunner.query(
      `ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "source" varchar(16) NOT NULL DEFAULT 'HTTP'`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_audit_logs_request_id" ON "audit_logs" ("request_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_audit_logs_entity" ON "audit_logs" ("entity_type", "entity_id")`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "entity_change_logs" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" timestamp with time zone NOT NULL DEFAULT now(),
        "entity_type" varchar(64) NOT NULL,
        "entity_id" varchar(128) NOT NULL,
        "action" varchar(16) NOT NULL,
        "changes" jsonb,
        "user_id" varchar(64),
        "username" varchar(128),
        "role" varchar(64),
        "request_id" varchar(64),
        "source" varchar(16) NOT NULL DEFAULT 'HTTP',
        "summary" varchar(512),
        CONSTRAINT "PK_entity_change_logs" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_entity_change_logs_entity" ON "entity_change_logs" ("entity_type", "entity_id", "created_at")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_entity_change_logs_request" ON "entity_change_logs" ("request_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_entity_change_logs_user_created" ON "entity_change_logs" ("user_id", "created_at")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_entity_change_logs_created_at" ON "entity_change_logs" ("created_at")`,
    );

    // Saqlash muddati 365 kundan past bo'lmasligi kerak (0 = cheksiz)
    await queryRunner.query(`
      UPDATE "system_settings"
         SET "value" = '365'
       WHERE "key" = 'audit_retention_days'
         AND "value" ~ '^[0-9]+$'
         AND "value"::int BETWEEN 1 AND 364
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "entity_change_logs"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_audit_logs_entity"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_audit_logs_request_id"`);
    await queryRunner.query(`ALTER TABLE "audit_logs" DROP COLUMN IF EXISTS "source"`);
    await queryRunner.query(`ALTER TABLE "audit_logs" DROP COLUMN IF EXISTS "request_id"`);
  }
}

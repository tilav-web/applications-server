import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateRegionalSummaries1768600000000 implements MigrationInterface {
  name = 'CreateRegionalSummaries1768600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "regional_summaries" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "title" character varying(255) NOT NULL,
        "summary_date" date NOT NULL,
        "current_version" integer NOT NULL DEFAULT 1,
        "file_name" character varying(255) NOT NULL,
        "size" bigint NOT NULL DEFAULT 0,
        "doc_key" character varying(100),
        "created_by_id" uuid,
        "deleted_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "PK_regional_summaries_id" PRIMARY KEY ("id"),
        CONSTRAINT "FK_regional_summaries_created_by" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL
      );
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_regional_summaries_created_by_id" ON "regional_summaries" ("created_by_id");`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_regional_summaries_summary_date" ON "regional_summaries" ("summary_date");`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_regional_summaries_deleted_at" ON "regional_summaries" ("deleted_at");`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "regional_summary_versions" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "summary_id" uuid NOT NULL,
        "version" integer NOT NULL,
        "file_key" character varying(500) NOT NULL,
        "size" bigint NOT NULL DEFAULT 0,
        "content_sha256" character varying(64),
        "source" character varying(16) NOT NULL,
        "edited_by_id" uuid,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "PK_regional_summary_versions_id" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_regional_summary_versions_summary_version" UNIQUE ("summary_id", "version"),
        CONSTRAINT "FK_regional_summary_versions_summary" FOREIGN KEY ("summary_id") REFERENCES "regional_summaries"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_regional_summary_versions_edited_by" FOREIGN KEY ("edited_by_id") REFERENCES "users"("id") ON DELETE SET NULL
      );
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_regional_summary_versions_summary_id" ON "regional_summary_versions" ("summary_id");`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_regional_summary_versions_summary_id";`);
    await queryRunner.query(`DROP TABLE IF EXISTS "regional_summary_versions";`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_regional_summaries_deleted_at";`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_regional_summaries_summary_date";`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_regional_summaries_created_by_id";`);
    await queryRunner.query(`DROP TABLE IF EXISTS "regional_summaries";`);
  }
}

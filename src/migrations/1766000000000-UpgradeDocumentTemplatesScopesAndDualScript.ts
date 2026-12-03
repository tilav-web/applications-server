import { MigrationInterface, QueryRunner } from 'typeorm';

export class UpgradeDocumentTemplatesScopesAndDualScript1766000000000 implements MigrationInterface {
  name = 'UpgradeDocumentTemplatesScopesAndDualScript1766000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "document_templates"
      ADD COLUMN IF NOT EXISTS "template_scope" character varying(40) NOT NULL DEFAULT 'APPLICATION_SINGLE',
      ADD COLUMN IF NOT EXISTS "template_code" character varying(100) NULL,
      ADD COLUMN IF NOT EXISTS "file_name_krill" character varying(255) NULL,
      ADD COLUMN IF NOT EXISTS "file_size_krill" bigint NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS "doc_key_krill" character varying(100) NULL,
      ADD COLUMN IF NOT EXISTS "available_tags_krill" jsonb NOT NULL DEFAULT '[]'::jsonb,
      ADD COLUMN IF NOT EXISTS "editable_fields" jsonb NOT NULL DEFAULT '[]'::jsonb
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_document_templates_scope_active"
      ON "document_templates" ("template_scope", "is_active")
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_document_templates_code"
      ON "document_templates" ("template_code")
      WHERE "template_code" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_document_templates_code"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_document_templates_scope_active"`);
    await queryRunner.query(`
      ALTER TABLE "document_templates"
      DROP COLUMN IF EXISTS "editable_fields",
      DROP COLUMN IF EXISTS "available_tags_krill",
      DROP COLUMN IF EXISTS "doc_key_krill",
      DROP COLUMN IF EXISTS "file_size_krill",
      DROP COLUMN IF EXISTS "file_name_krill",
      DROP COLUMN IF EXISTS "template_code",
      DROP COLUMN IF EXISTS "template_scope"
    `);
  }
}

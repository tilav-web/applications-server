import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateUploadedFilesTable1767500000000 implements MigrationInterface {
  name = 'CreateUploadedFilesTable1767500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "uploaded_files" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "file_key" character varying(512) NOT NULL,
        "folder" character varying(120) NOT NULL DEFAULT 'attachments',
        "original_name" character varying(500),
        "mime_type" character varying(150),
        "size_bytes" bigint,
        "uploaded_by_user_id" uuid,
        "uploaded_by_auth_id" uuid,
        "district_id" uuid,
        CONSTRAINT "PK_uploaded_files_id" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_uploaded_files_file_key" UNIQUE ("file_key"),
        CONSTRAINT "FK_uploaded_files_user" FOREIGN KEY ("uploaded_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL,
        CONSTRAINT "FK_uploaded_files_district" FOREIGN KEY ("district_id") REFERENCES "districts"("id") ON DELETE SET NULL
      );
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_uploaded_files_district_id"
      ON "uploaded_files" ("district_id");
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_uploaded_files_uploaded_by_auth_id"
      ON "uploaded_files" ("uploaded_by_auth_id");
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_uploaded_files_uploaded_by_auth_id";`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_uploaded_files_district_id";`);
    await queryRunner.query(`DROP TABLE IF EXISTS "uploaded_files";`);
  }
}

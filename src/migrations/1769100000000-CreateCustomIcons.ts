import { MigrationInterface, QueryRunner } from 'typeorm';

/** Hodimlar yuklagan SVG ikonkalar (kasb va kasb toifalari uchun). */
export class CreateCustomIcons1769100000000 implements MigrationInterface {
  name = 'CreateCustomIcons1769100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "custom_icons" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "name" character varying(100) NOT NULL,
        "svg" text NOT NULL,
        "sha256" character varying(64) NOT NULL,
        CONSTRAINT "PK_custom_icons_id" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_custom_icons_sha256" UNIQUE ("sha256")
      );
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`UPDATE "occupations" SET "icon" = NULL WHERE "icon" LIKE 'svg:%'`);
    await queryRunner.query(
      `UPDATE "occupation_categories" SET "icon" = NULL WHERE "icon" LIKE 'svg:%'`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "custom_icons"`);
  }
}

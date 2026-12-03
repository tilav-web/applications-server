import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddSortOrderToCrimes1766100000000 implements MigrationInterface {
  name = 'AddSortOrderToCrimes1766100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_name = 'crimes' AND column_name = 'sort_order'
        ) THEN
          ALTER TABLE "crimes" ADD COLUMN "sort_order" integer NOT NULL DEFAULT 0;
          WITH ordered AS (
            SELECT
              id,
              ROW_NUMBER() OVER (
                ORDER BY COALESCE("article", "title", '') ASC, "created_at" ASC
              ) AS rn
            FROM "crimes"
          )
          UPDATE "crimes" c
          SET "sort_order" = ordered.rn
          FROM ordered
          WHERE c.id = ordered.id;
        END IF;
      END $$;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "crimes"
      DROP COLUMN IF EXISTS "sort_order"
    `);
  }
}

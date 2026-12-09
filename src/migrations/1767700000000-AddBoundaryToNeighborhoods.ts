import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddBoundaryToNeighborhoods1767700000000 implements MigrationInterface {
  name = 'AddBoundaryToNeighborhoods1767700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "neighborhoods"
      ADD COLUMN IF NOT EXISTS "boundary_geojson" jsonb,
      ADD COLUMN IF NOT EXISTS "boundary_area_km2" double precision,
      ADD COLUMN IF NOT EXISTS "boundary_updated_at" TIMESTAMP WITH TIME ZONE,
      ADD COLUMN IF NOT EXISTS "boundary_updated_by" uuid;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "neighborhoods"
      DROP COLUMN IF EXISTS "boundary_updated_by",
      DROP COLUMN IF EXISTS "boundary_updated_at",
      DROP COLUMN IF EXISTS "boundary_area_km2",
      DROP COLUMN IF EXISTS "boundary_geojson";
    `);
  }
}

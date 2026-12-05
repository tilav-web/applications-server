import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddPopulationToDistricts1766800000000 implements MigrationInterface {
  name = 'AddPopulationToDistricts1766800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "districts"
        ADD COLUMN IF NOT EXISTS "population" integer;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "districts" DROP COLUMN IF EXISTS "population";
    `);
  }
}

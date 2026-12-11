import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddTerminalAndMerchantToTransfers1767800000000 implements MigrationInterface {
  name = 'AddTerminalAndMerchantToTransfers1767800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "transfers"
      ADD COLUMN IF NOT EXISTS "terminal_id" varchar(64),
      ADD COLUMN IF NOT EXISTS "merchant_id" varchar(64);
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_transfers_terminal_id" ON "transfers" ("terminal_id");
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_transfers_merchant_id" ON "transfers" ("merchant_id");
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_transfers_merchant_id";`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_transfers_terminal_id";`);
    await queryRunner.query(`
      ALTER TABLE "transfers"
      DROP COLUMN IF EXISTS "merchant_id",
      DROP COLUMN IF EXISTS "terminal_id";
    `);
  }
}

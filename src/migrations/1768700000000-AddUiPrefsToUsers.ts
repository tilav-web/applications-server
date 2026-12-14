import { MigrationInterface, QueryRunner } from 'typeorm';

/** Hodimning interfeys ko'rinishi sozlamasi (rejim, asosiy rang, sirt uslubi). */
export class AddUiPrefsToUsers1768700000000 implements MigrationInterface {
  name = 'AddUiPrefsToUsers1768700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "ui_prefs" jsonb NOT NULL DEFAULT '{}'::jsonb`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN IF EXISTS "ui_prefs"`);
  }
}

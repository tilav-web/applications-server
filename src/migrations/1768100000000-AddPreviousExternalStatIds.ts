import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * e-cyber ba'zan xuddi shu jinoyat ishini yangi `external_stat_id` bilan qayta beradi. Import
 * "barmoq izi" bo'yicha mavjud ishni yangilab, eski stat ID larni shu ustunda saqlaydi.
 */
export class AddPreviousExternalStatIds1768100000000 implements MigrationInterface {
  name = 'AddPreviousExternalStatIds1768100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "criminal_cases" ADD COLUMN IF NOT EXISTS "previous_external_stat_ids" text[] NOT NULL DEFAULT '{}'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "criminal_cases" DROP COLUMN IF EXISTS "previous_external_stat_ids"`,
    );
  }
}

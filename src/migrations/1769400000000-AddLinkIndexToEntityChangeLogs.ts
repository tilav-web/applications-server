import { MigrationInterface, QueryRunner } from 'typeorm';

/** Yozuv tarixi: "shu murojaatga bog'langan o'tkazma va zararlar" jurnaldan tez topilishi uchun. */
export class AddLinkIndexToEntityChangeLogs1769400000000 implements MigrationInterface {
  name = 'AddLinkIndexToEntityChangeLogs1769400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_entity_change_logs_links"
      ON "entity_change_logs" USING gin ("changes" jsonb_path_ops)
      WHERE entity_type IN ('transfer', 'application_damage')
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_entity_change_logs_links"`);
  }
}

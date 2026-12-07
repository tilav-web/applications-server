import type { MigrationInterface, QueryRunner } from 'typeorm';

const UZ_SEARCH_NORM_INDEXES = [
  'IDX_citizens_full_name_uz_trgm',
  'IDX_citizens_full_name_uz_exact',
  'IDX_applications_description_uz_trgm',
  'IDX_applications_app_number_uz_trgm',
  'IDX_criminal_cases_fabula_uz_trgm',
  'IDX_criminal_cases_case_num_uz_trgm',
  'IDX_criminal_cases_victim_uz_trgm',
  'IDX_detected_crimes_title_uz_trgm',
  'IDX_detected_crimes_desc_uz_trgm',
  'IDX_cards_full_name_uz_trgm',
  'IDX_districts_name_uz_trgm',
  'IDX_neighborhoods_name_uz_trgm',
] as const;

export class ReindexUzSearchNormAndSyncAgentRelease1767300000000 implements MigrationInterface {
  name = 'ReindexUzSearchNormAndSyncAgentRelease1767300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL statement_timeout = 0;`);

    // 1. Rebuild all functional uz_search_norm indexes after 1767100000000 updated Cyrillic upper-to-lower handling
    for (const indexName of UZ_SEARCH_NORM_INDEXES) {
      await queryRunner.query(`
        DO $$
        BEGIN
          IF EXISTS (
            SELECT 1 FROM pg_indexes
            WHERE schemaname = 'public' AND indexname = '${indexName}'
          ) THEN
            EXECUTE 'REINDEX INDEX "${indexName}"';
          END IF;
        END $$;
      `);
    }

    // 2. Sync legacy local_voice_bridge release metadata to applications-agent v0.4.0
    await queryRunner.query(`
      UPDATE "extensions"
      SET
        "name" = 'Ovozli yozish (Applications Agent)',
        "download_url" = '/downloads/applications-agent.exe',
        "version" = '0.4.0'
      WHERE "code" = 'local_voice_bridge'
        AND (
          "download_url" IS NULL
          OR "download_url" = '/downloads/local-voice-bridge.exe'
          OR "version" IN ('0.1.0', '0.2.0', '0.3.0')
        );
    `);
  }

  public async down(_queryRunner: QueryRunner): Promise<void> {
    // No-op: reindexed functional indexes and synced release metadata remain valid
  }
}

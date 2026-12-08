import type { QueryRunner } from 'typeorm';

import { FixSchemaRelationsAndTransitTransfers1765800000000 } from '../../migrations/1765800000000-FixSchemaRelationsAndTransitTransfers';

describe('FixSchemaRelationsAndTransitTransfers1765800000000 migration', () => {
  it('creates transit columns, applications.transfer_id FK, all 4 partial unique indexes on entity_application_links, and active case_number index in safe order', async () => {
    const executedSql: string[] = [];
    const queryRunner = {
      query: jest.fn((sql: string) => {
        executedSql.push(sql);
        return Promise.resolve();
      }),
    } as unknown as QueryRunner;

    const migration = new FixSchemaRelationsAndTransitTransfers1765800000000();
    await migration.up(queryRunner);

    const joined = executedSql.join('\n');
    expect(joined).toContain(
      'ADD COLUMN IF NOT EXISTS "is_transit" boolean NOT NULL DEFAULT false',
    );
    expect(joined).toContain('ADD COLUMN IF NOT EXISTS "parent_transfer_id" uuid');
    expect(joined).toContain('FK_transfers_parent_transfer');
    expect(joined).toContain('FK_applications_transfer');
    expect(joined).toContain('ON DELETE SET NULL');

    // Deduplication of entity_application_links must run BEFORE partial unique index creation
    const dedupIdx = executedSql.findIndex((s) =>
      s.includes('DELETE FROM "entity_application_links" a'),
    );
    const uqCardIdx = executedSql.findIndex((s) => s.includes('UQ_entity_links_app_card_role'));
    expect(dedupIdx).toBeGreaterThanOrEqual(0);
    expect(uqCardIdx).toBeGreaterThan(dedupIdx);

    expect(joined).toContain('UQ_entity_links_app_citizen_only_role');
    expect(joined).toContain('UQ_entity_links_app_phone_role');
    expect(joined).toContain('UQ_entity_links_app_identifier_role');
    expect(joined).toContain('UQ_detected_crimes_active_case_number');
    expect(joined).toContain('IDX_application_documents_application_id');
    expect(joined).toContain('IDX_audit_logs_created_at');
  });

  it('cleanly reverts indexes, FKs, and transit columns on down()', async () => {
    const executedSql: string[] = [];
    const queryRunner = {
      query: jest.fn((sql: string) => {
        executedSql.push(sql);
        return Promise.resolve();
      }),
    } as unknown as QueryRunner;

    const migration = new FixSchemaRelationsAndTransitTransfers1765800000000();
    await migration.down(queryRunner);

    const joined = executedSql.join('\n');
    expect(joined).toContain('DROP CONSTRAINT IF EXISTS "FK_applications_transfer"');
    expect(joined).toContain('DROP COLUMN IF EXISTS "is_transit"');
    expect(joined).toContain('DROP INDEX IF EXISTS "UQ_entity_links_app_card_role"');
  });
});

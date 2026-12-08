import type { DataSource } from 'typeorm';

import { createIntegrationDataSource, resetAndMigrateDatabase } from './pg-test-harness';

describe('PostgreSQL Migrations & Schema Integrity (Real DB)', () => {
  let dataSource: DataSource;

  beforeAll(async () => {
    dataSource = createIntegrationDataSource();
    await dataSource.initialize();
    await resetAndMigrateDatabase(dataSource);
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      await dataSource.destroy();
    }
  });

  it('applies all migrations cleanly from an empty database', async () => {
    const applied: Array<{ name: string }> = await dataSource.query(
      'SELECT name FROM migrations ORDER BY id ASC',
    );
    expect(applied.length).toBeGreaterThanOrEqual(40);
    // Ensure every applied migration has a valid numeric TypeORM timestamp suffix
    expect(applied.every((m) => /\d{13}$/.test(m.name))).toBe(true);
  });

  it('has uz_search_norm() PostgreSQL function and normalizes Cyrillic/Latin apostrophes', async () => {
    const fnRows: Array<{ proname: string }> = await dataSource.query(
      `SELECT proname FROM pg_proc WHERE proname = 'uz_search_norm'`,
    );
    expect(fnRows.length).toBeGreaterThan(0);

    const [normRow] = await dataSource.query<Array<{ cyr: string; lat: string }>>(
      `SELECT uz_search_norm($1) AS cyr, uz_search_norm($2) AS lat`,
      ['Ғузор Қарши', "G'uzor Qarshi"],
    );

    expect(normRow.cyr).toBeTruthy();
    expect(normRow.cyr).toBe(normRow.lat);
  });

  it('enforces entity-to-database schema parity (0 missing tables or columns after migrations)', async () => {
    const dbColumnsRows: Array<{ table_name: string; column_name: string }> =
      await dataSource.query(
        `SELECT table_name, column_name
           FROM information_schema.columns
          WHERE table_schema = 'public'`,
      );

    const dbTables = new Map<string, Set<string>>();
    for (const row of dbColumnsRows) {
      let cols = dbTables.get(row.table_name);
      if (!cols) {
        cols = new Set<string>();
        dbTables.set(row.table_name, cols);
      }
      cols.add(row.column_name);
    }

    const drift: string[] = [];
    for (const meta of dataSource.entityMetadatas) {
      const tableCols = dbTables.get(meta.tableName);
      if (!tableCols) {
        drift.push(`Missing table: ${meta.tableName} (entity ${meta.name})`);
        continue;
      }
      for (const col of meta.columns) {
        if (!tableCols.has(col.databaseName)) {
          drift.push(
            `Missing column: ${meta.tableName}.${col.databaseName} (entity ${meta.name}.${col.propertyName})`,
          );
        }
      }
    }

    expect(drift).toEqual([]);
  });

  it('has unique deduplication constraints/indexes on master tables', async () => {
    const indexRows: Array<{ tablename: string; indexname: string; indexdef: string }> =
      await dataSource.query(
        `SELECT tablename, indexname, indexdef
           FROM pg_indexes
          WHERE schemaname = 'public'
            AND indexdef ILIKE '%UNIQUE%'`,
      );

    const uniqueByTable = new Map<string, string[]>();
    for (const row of indexRows) {
      const list = uniqueByTable.get(row.tablename) ?? [];
      list.push(row.indexdef);
      uniqueByTable.set(row.tablename, list);
    }

    expect(uniqueByTable.get('cards')?.some((d) => d.includes('card_number'))).toBe(true);
    expect(uniqueByTable.get('citizens')?.some((d) => d.includes('passport'))).toBe(true);
    expect(uniqueByTable.get('citizens')?.some((d) => d.includes('pinfl'))).toBe(true);
    expect(uniqueByTable.get('districts')?.some((d) => d.includes('lower'))).toBe(true);
    expect(uniqueByTable.get('neighborhoods')?.some((d) => d.includes('district_id'))).toBe(true);
    expect(uniqueByTable.get('banks')?.some((d) => d.includes('lower'))).toBe(true);
    expect(uniqueByTable.get('crimes')?.some((d) => d.includes('article'))).toBe(true);
    expect(uniqueByTable.get('payment_providers')?.some((d) => d.includes('lower'))).toBe(true);
    expect(uniqueByTable.get('application_statuses')?.some((d) => d.includes('name'))).toBe(true);
    expect(uniqueByTable.get('uploaded_files')?.some((d) => d.includes('file_key'))).toBe(true);
  });

  it('supports undoLastMigration() and idempotent re-application of the latest migration', async () => {
    const beforeCount = (
      await dataSource.query<Array<{ cnt: number }>>('SELECT COUNT(*)::int AS cnt FROM migrations')
    )[0].cnt;

    await dataSource.undoLastMigration({ transaction: 'each' });
    const afterUndoCount = (
      await dataSource.query<Array<{ cnt: number }>>('SELECT COUNT(*)::int AS cnt FROM migrations')
    )[0].cnt;
    expect(afterUndoCount).toBe(beforeCount - 1);

    const reapplied = await dataSource.runMigrations({ transaction: 'each' });
    expect(reapplied).toHaveLength(1);

    const afterRedoCount = (
      await dataSource.query<Array<{ cnt: number }>>('SELECT COUNT(*)::int AS cnt FROM migrations')
    )[0].cnt;
    expect(afterRedoCount).toBe(beforeCount);
  });
});

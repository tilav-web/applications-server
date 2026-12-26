import { AuditChangeSubscriber } from './audit-change.subscriber';
import { runWithAuditContext } from './audit-context';
import { EntityChangeLog } from './entity-change-log.entity';

function metadata(tableName: string, names: string[]) {
  return {
    tableName,
    columns: names.map((n) => ({
      propertyName: n,
      databaseName: n,
      getEntityValue: (e: Record<string, unknown>) => e?.[n],
    })),
    getEntityIdMap: (e: Record<string, unknown>) => (e?.id ? { id: e.id } : undefined),
  };
}

function makeSubscriber() {
  const ds = { subscribers: [] as unknown[] };
  const sub = new AuditChangeSubscriber(ds as never);
  return { ds, sub };
}

describe('AuditChangeSubscriber', () => {
  const appMeta = metadata('applications', [
    'id',
    'application_number',
    'status_id',
    'note',
    'is_deleted',
    'updated_at',
  ]);

  it('registers itself on the DataSource', () => {
    const { ds, sub } = makeSubscriber();
    expect(ds.subscribers).toContain(sub);
  });

  it('writes only changed columns using event.manager (same transaction) with the audit context', async () => {
    const { sub } = makeSubscriber();
    const manager = { insert: jest.fn().mockResolvedValue(undefined) };

    await runWithAuditContext(
      { user_id: 'auth-1', username: 'ali', role: 'ADMIN', request_id: 'req-12345678' },
      () =>
        sub.afterUpdate({
          metadata: appMeta,
          manager,
          databaseEntity: {
            id: 'a1',
            application_number: '77',
            status_id: 's1',
            note: 'x',
            updated_at: 1,
          },
          entity: { id: 'a1', application_number: '77', status_id: 's2', note: 'x', updated_at: 2 },
          updatedColumns: [{ propertyName: 'status_id' }],
        } as never),
    );

    expect(manager.insert).toHaveBeenCalledTimes(1);
    const [target, rows] = manager.insert.mock.calls[0] as [
      unknown,
      Array<Record<string, unknown>>,
    ];
    const row = rows[0];
    expect(target).toBe(EntityChangeLog);
    expect(row).toMatchObject({
      entity_type: 'application',
      entity_id: 'a1',
      action: 'UPDATE',
      user_id: 'auth-1',
      username: 'ali',
      role: 'ADMIN',
      request_id: 'req-12345678',
      source: 'HTTP',
      summary: '77',
    });
    expect(row.changes).toEqual({ status_id: { old: 's1', new: 's2' } });
  });

  it('does nothing for non-audited tables, noise-only updates and databaseEntity-less updates', async () => {
    const { sub } = makeSubscriber();
    const manager = { insert: jest.fn() };
    await sub.afterUpdate({
      metadata: metadata('notifications', ['id', 'x']),
      manager,
      databaseEntity: { id: '1', x: 1 },
      entity: { id: '1', x: 2 },
    } as never);
    await sub.afterUpdate({
      metadata: appMeta,
      manager,
      databaseEntity: { id: 'a1', updated_at: 1 },
      entity: { id: 'a1', updated_at: 2 },
    } as never);
    await sub.afterUpdate({
      metadata: appMeta,
      manager,
      entity: { status_id: 's2' },
    } as never);
    expect(manager.insert).not.toHaveBeenCalled();
  });

  it('writes nothing when no column was written, even if TypeORM nulled missing fields', async () => {
    const { sub } = makeSubscriber();
    const manager = { insert: jest.fn() };
    await sub.afterUpdate({
      metadata: appMeta,
      manager,
      databaseEntity: { id: 'a1', application_number: '77', note: 'x' },
      entity: { id: 'a1', application_number: null, note: null },
      updatedColumns: [],
      updatedRelations: [],
    } as never);
    expect(manager.insert).not.toHaveBeenCalled();
  });

  it('records SOFT_DELETE when is_deleted flips and CREATE/DELETE snapshots', async () => {
    const { sub } = makeSubscriber();
    const manager = { insert: jest.fn().mockResolvedValue(undefined) };

    await sub.afterUpdate({
      metadata: appMeta,
      manager,
      databaseEntity: { id: 'a1', is_deleted: false },
      entity: { id: 'a1', is_deleted: true },
      updatedColumns: [{ propertyName: 'is_deleted' }],
    } as never);
    expect((manager.insert.mock.calls[0][1][0] as { action: string }).action).toBe('SOFT_DELETE');

    await sub.afterInsert({
      metadata: appMeta,
      manager,
      entity: { id: 'a2', application_number: '5', note: 'n', status_id: null },
    } as never);
    const created = manager.insert.mock.calls[1][1][0] as {
      action: string;
      entity_id: string;
      changes: object;
    };
    expect(created.action).toBe('CREATE');
    expect(created.entity_id).toBe('a2');
    expect(Object.keys(created.changes).sort()).toEqual(['application_number', 'note']);

    await sub.afterRemove({
      metadata: appMeta,
      manager,
      entityId: 'a2',
      databaseEntity: { id: 'a2', note: 'n' },
    } as never);
    expect((manager.insert.mock.calls[2][1][0] as { action: string }).action).toBe('DELETE');
  });

  it('falls back to SYSTEM source without context and never throws when the insert fails', async () => {
    const { sub } = makeSubscriber();
    const manager = { insert: jest.fn().mockRejectedValue(new Error('boom')) };
    await expect(
      sub.afterInsert({ metadata: appMeta, manager, entity: { id: 'a3', note: 'x' } } as never),
    ).resolves.toBeUndefined();

    const ok = { insert: jest.fn().mockResolvedValue(undefined) };
    await sub.afterInsert({
      metadata: appMeta,
      manager: ok,
      entity: { id: 'a4', note: 'x' },
    } as never);
    expect((ok.insert.mock.calls[0][1][0] as { source: string; user_id: unknown }).source).toBe(
      'SYSTEM',
    );
    expect((ok.insert.mock.calls[0][1][0] as { user_id: unknown }).user_id).toBeNull();
  });

  describe('transactions (buffering + savepoints)', () => {
    function txManager(failInsert = false) {
      const queries: string[] = [];
      const queryRunner = {
        isTransactionActive: true,
        query: jest.fn((q: string) => {
          queries.push(q);
          return Promise.resolve([]);
        }),
      };
      const manager = {
        queryRunner,
        insert: jest.fn(() =>
          failInsert ? Promise.reject(new Error('insert failed')) : Promise.resolve(undefined),
        ),
      };
      return { queryRunner, manager, queries };
    }

    it('buffers rows per transaction and flushes ONE multi-row insert before commit, behind a savepoint', async () => {
      const { sub } = makeSubscriber();
      const { queryRunner, manager, queries } = txManager();
      for (const id of ['a1', 'a2', 'a3']) {
        await sub.afterInsert({
          metadata: appMeta,
          manager,
          queryRunner,
          entity: { id, note: 'x' },
        } as never);
      }
      expect(manager.insert).not.toHaveBeenCalled();

      await sub.beforeTransactionCommit({ queryRunner, manager } as never);
      expect(manager.insert).toHaveBeenCalledTimes(1);
      expect((manager.insert.mock.calls[0] as unknown[][])[1]).toHaveLength(3);
      expect(queries[0]).toMatch(/^SAVEPOINT audit_chg_\d+$/);
      expect(queries[1]).toMatch(/^RELEASE SAVEPOINT audit_chg_\d+$/);

      // bufer tozalangan: ikkinchi commit hech narsa yozmaydi
      await sub.beforeTransactionCommit({ queryRunner, manager } as never);
      expect(manager.insert).toHaveBeenCalledTimes(1);
    });

    it('drops buffered rows on rollback', async () => {
      const { sub } = makeSubscriber();
      const { queryRunner, manager } = txManager();
      await sub.afterInsert({
        metadata: appMeta,
        manager,
        queryRunner,
        entity: { id: 'a1', note: 'x' },
      } as never);
      sub.afterTransactionRollback({ queryRunner } as never);
      await sub.beforeTransactionCommit({ queryRunner, manager } as never);
      expect(manager.insert).not.toHaveBeenCalled();
    });

    it('nested rollback drops only rows at/above the rolled-back depth; outer rows survive', async () => {
      const { sub } = makeSubscriber();
      const { queryRunner, manager } = txManager();
      const qr = queryRunner as unknown as { transactionDepth: number };
      qr.transactionDepth = 1;
      await sub.afterInsert({
        metadata: appMeta,
        manager,
        queryRunner,
        entity: { id: 'outer', note: 'x' },
      } as never);
      qr.transactionDepth = 2;
      await sub.afterInsert({
        metadata: appMeta,
        manager,
        queryRunner,
        entity: { id: 'inner', note: 'x' },
      } as never);

      qr.transactionDepth = 1; // ichki rollbackdan keyin (TypeORM kamaytiradi)
      sub.afterTransactionRollback({ queryRunner } as never);

      // ichki commit (depth 2) hech narsa yozmaydi
      qr.transactionDepth = 2;
      await sub.beforeTransactionCommit({ queryRunner, manager } as never);
      expect(manager.insert).not.toHaveBeenCalled();

      qr.transactionDepth = 1;
      await sub.beforeTransactionCommit({ queryRunner, manager } as never);
      const rows = (manager.insert.mock.calls[0] as unknown[][])[1] as Array<{ entity_id: string }>;
      expect(rows.map((r) => r.entity_id)).toEqual(['outer']);
    });

    it('when the audit insert throws: ROLLBACK TO SAVEPOINT is issued and the commit flow does not throw', async () => {
      const { sub } = makeSubscriber();
      const { queryRunner, manager, queries } = txManager(true);
      await sub.afterInsert({
        metadata: appMeta,
        manager,
        queryRunner,
        entity: { id: 'a1', note: 'x' },
      } as never);
      await expect(
        sub.beforeTransactionCommit({ queryRunner, manager } as never),
      ).resolves.toBeUndefined();
      expect(queries.some((q) => /^ROLLBACK TO SAVEPOINT audit_chg_\d+$/.test(q))).toBe(true);
    });
  });
});

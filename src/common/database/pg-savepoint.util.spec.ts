import { ConflictException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';

import { insertOrRecoverUnique, runWithUniqueSavepoint } from './pg-savepoint.util';

function makePgUniqueError(): Error & { code: string } {
  const err = new Error('duplicate key value violates unique constraint') as Error & {
    code: string;
  };
  err.code = '23505';
  return err;
}

describe('pg-savepoint.util — PostgreSQL 25P02 transaction recovery', () => {
  it('wraps write in SAVEPOINT / RELEASE SAVEPOINT on success inside an active transaction', async () => {
    const queries: string[] = [];
    const manager = {
      queryRunner: { isTransactionActive: true },
      query: jest.fn((sql: string) => {
        queries.push(sql);
        return Promise.resolve([]);
      }),
    } as unknown as EntityManager;

    const result = await insertOrRecoverUnique(
      manager,
      () => Promise.resolve({ id: 'created-1' }),
      () => Promise.resolve(null),
    );

    expect(result).toEqual({ id: 'created-1' });
    expect(queries).toHaveLength(2);
    expect(queries[0]).toMatch(/^SAVEPOINT sp_[0-9a-f]{12}$/);
    const spName = queries[0].replace('SAVEPOINT ', '');
    expect(queries[1]).toBe(`RELEASE SAVEPOINT ${spName}`);
  });

  it('executes ROLLBACK TO SAVEPOINT before findExisting on 23505 inside an active transaction', async () => {
    const events: string[] = [];
    const manager = {
      queryRunner: { isTransactionActive: true },
      query: jest.fn((sql: string) => {
        events.push(sql);
        return Promise.resolve([]);
      }),
    } as unknown as EntityManager;

    const recovered = await insertOrRecoverUnique(
      manager,
      () => {
        events.push('INSERT_23505');
        return Promise.reject(makePgUniqueError());
      },
      () => {
        events.push('FIND_EXISTING');
        return Promise.resolve({ id: 'existing-1' });
      },
    );

    expect(recovered).toEqual({ id: 'existing-1' });
    expect(events[0]).toMatch(/^SAVEPOINT sp_[0-9a-f]{12}$/);
    const spName = events[0].replace('SAVEPOINT ', '');
    expect(events).toEqual([
      `SAVEPOINT ${spName}`,
      'INSERT_23505',
      `ROLLBACK TO SAVEPOINT ${spName}`,
      `RELEASE SAVEPOINT ${spName}`,
      'FIND_EXISTING',
    ]);
  });

  it('rolls back savepoint and rethrows non-unique database errors without running fallback', async () => {
    const queries: string[] = [];
    const manager = {
      queryRunner: { isTransactionActive: true },
      query: jest.fn((sql: string) => {
        queries.push(sql);
        return Promise.resolve([]);
      }),
    } as unknown as EntityManager;
    const findExisting = jest.fn();

    await expect(
      insertOrRecoverUnique(
        manager,
        () => Promise.reject(new Error('connection reset')),
        findExisting,
      ),
    ).rejects.toThrow('connection reset');

    expect(findExisting).not.toHaveBeenCalled();
    expect(queries[0]).toMatch(/^SAVEPOINT sp_/);
    expect(queries[1]).toMatch(/^ROLLBACK TO SAVEPOINT sp_/);
    expect(queries[2]).toMatch(/^RELEASE SAVEPOINT sp_/);
  });

  it('falls back to plain unique-violation recovery when no transaction is active', async () => {
    const query = jest.fn();
    const repoLike = {
      manager: {
        queryRunner: { isTransactionActive: false },
        query,
      },
    };

    const res = await insertOrRecoverUnique(
      repoLike as unknown as EntityManager,
      () => Promise.reject(makePgUniqueError()),
      () => Promise.resolve({ id: 'raced-non-tx' }),
    );

    expect(res).toEqual({ id: 'raced-non-tx' });
    expect(query).not.toHaveBeenCalled();
  });

  it('allows custom unique-violation error mapping via runWithUniqueSavepoint', async () => {
    const manager = {
      queryRunner: { isTransactionActive: true },
      query: jest.fn().mockResolvedValue([]),
    } as unknown as EntityManager;

    await expect(
      runWithUniqueSavepoint(
        manager,
        () => Promise.reject(makePgUniqueError()),
        () => Promise.reject(new ConflictException('Already linked')),
      ),
    ).rejects.toThrow(ConflictException);
  });
});

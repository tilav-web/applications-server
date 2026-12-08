import { ForbiddenException } from '@nestjs/common';
import type { EntityManager, Repository } from 'typeorm';

import {
  insertOrRecoverUnique,
  runWithUniqueSavepoint,
} from '../src/common/database/pg-savepoint.util';
import { Role } from '../src/common/enums/role.enum';
import { normalizeCardNumber } from '../src/common/utils/normalization.util';
import type { Application } from '../src/modules/applications/application.entity';
import { ApplicationsBulkService } from '../src/modules/applications/applications-bulk.service';
import type { User } from '../src/modules/users/user.entity';

interface SimulatedCardRow {
  id: string;
  card_number: string;
  bank_name: string;
}

/**
 * Deterministic PostgreSQL Transaction State Machine:
 * Mirrors real PostgreSQL `25P02` (current transaction is aborted) behavior:
 * - An uncaught error (such as `23505`) inside an active transaction poisons the transaction
 *   until `ROLLBACK TO SAVEPOINT <sp>` restores a clean savepoint.
 * - Any subsequent query on a poisoned transaction throws PostgreSQL `25P02`.
 */
class PgTransactionStateMachine {
  private aborted = false;
  private readonly savepoints: string[] = [];
  public readonly sqlLog: string[] = [];

  public readonly manager = {
    queryRunner: { isTransactionActive: true },
    query: jest.fn((sql: string) => {
      this.sqlLog.push(sql);
      if (sql.startsWith('SAVEPOINT ')) {
        if (this.aborted) {
          return Promise.reject(this.makePgError('25P02', 'current transaction is aborted'));
        }
        this.savepoints.push(sql.slice('SAVEPOINT '.length).trim());
        return Promise.resolve([]);
      }
      if (sql.startsWith('ROLLBACK TO SAVEPOINT ')) {
        const name = sql.slice('ROLLBACK TO SAVEPOINT '.length).trim();
        const idx = this.savepoints.lastIndexOf(name);
        if (idx === -1) {
          return Promise.reject(this.makePgError('3B001', `savepoint "${name}" does not exist`));
        }
        this.savepoints.length = idx + 1;
        this.aborted = false;
        return Promise.resolve([]);
      }
      if (sql.startsWith('RELEASE SAVEPOINT ')) {
        const name = sql.slice('RELEASE SAVEPOINT '.length).trim();
        const idx = this.savepoints.lastIndexOf(name);
        if (idx !== -1) {
          this.savepoints.length = idx;
        }
        return Promise.resolve([]);
      }
      if (this.aborted) {
        return Promise.reject(this.makePgError('25P02', 'current transaction is aborted'));
      }
      return Promise.resolve([{ ok: true }]);
    }),
  } as unknown as EntityManager;

  public executeWrite<T>(fn: () => T): Promise<T> {
    if (this.aborted) {
      return Promise.reject(this.makePgError('25P02', 'current transaction is aborted'));
    }
    try {
      return Promise.resolve(fn());
    } catch (err) {
      this.aborted = true;
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }

  public isAborted(): boolean {
    return this.aborted;
  }

  public makePgError(code: string, message: string): Error & { code: string } {
    const err = new Error(message) as Error & { code: string };
    err.code = code;
    return err;
  }
}

describe('Concurrent Entity Deduplication & Savepoint Recovery (E2E)', () => {
  it('reproduces 25P02 transaction poisoning when 23505 is caught without SAVEPOINT', async () => {
    const tx = new PgTransactionStateMachine();
    const uniqueError = tx.makePgError('23505', 'duplicate key value violates unique constraint');

    await expect(
      tx.executeWrite(() => {
        throw uniqueError;
      }),
    ).rejects.toMatchObject({ code: '23505' });

    // Without SAVEPOINT, the next query in the same transaction fails with 25P02
    expect(tx.isAborted()).toBe(true);
    await expect(tx.manager.query('SELECT 1')).rejects.toMatchObject({ code: '25P02' });
  });

  it('deduplicates 10 concurrent inserts of the same 16-digit card inside active transactions without 25P02', async () => {
    const cardTable = new Map<string, SimulatedCardRow>();
    let seq = 0;

    const createOrGetCardInTx = async (rawCardNumber: string, bankName: string) => {
      const tx = new PgTransactionStateMachine();
      const normalized = normalizeCardNumber(rawCardNumber);
      if (!normalized) {
        throw new Error('Invalid card number');
      }

      // Simulate concurrent race where all callers read "not found" before racing on INSERT
      await Promise.resolve();

      const card = await insertOrRecoverUnique(
        tx.manager,
        () =>
          tx.executeWrite(() => {
            if (cardTable.has(normalized)) {
              throw tx.makePgError(
                '23505',
                'duplicate key value violates unique constraint "UQ_cards_card_number"',
              );
            }
            const created: SimulatedCardRow = {
              id: `card-${++seq}`,
              card_number: normalized,
              bank_name: bankName,
            };
            cardTable.set(normalized, created);
            return created;
          }),
        () => Promise.resolve(cardTable.get(normalized) ?? null),
      );

      // Follow-up write inside the exact same transaction MUST succeed (no 25P02)
      const followUp = await tx.manager.query<Array<{ ok: boolean }>>('INSERT INTO transfers ...');
      expect(followUp[0]?.ok).toBe(true);
      expect(tx.isAborted()).toBe(false);
      return { card, sqlLog: tx.sqlLog };
    };

    const rawVariants = [
      '8600 1234 5678 9012',
      '8600-1234-5678-9012',
      '8600123456789012',
      ' 8600 1234 5678 9012 ',
      '8600.1234.5678.9012',
      '8600 1234 5678 9012',
      '8600-1234-5678-9012',
      '8600123456789012',
      '8600 1234 5678 9012',
      '8600123456789012',
    ];

    const results = await Promise.all(
      rawVariants.map((variant, idx) => createOrGetCardInTx(variant, `Kapitalbank #${idx}`)),
    );

    // Master entity invariant: strictly 1 unique row in `cards`
    expect(cardTable.size).toBe(1);
    const canonicalId = results[0].card.id;
    expect(results.every((r) => r.card.id === canonicalId)).toBe(true);

    // 1 winner issued SAVEPOINT -> RELEASE; 9 losers issued SAVEPOINT -> ROLLBACK TO -> RELEASE
    const rollbackCount = results.filter((r) =>
      r.sqlLog.some((q) => q.startsWith('ROLLBACK TO SAVEPOINT ')),
    ).length;
    expect(rollbackCount).toBe(9);
  });

  it('re-throws non-23505 errors after rolling back the savepoint cleanly', async () => {
    const tx = new PgTransactionStateMachine();
    const fkError = tx.makePgError('23503', 'insert or update violates foreign key constraint');

    await expect(
      runWithUniqueSavepoint(
        tx.manager,
        () =>
          tx.executeWrite(() => {
            throw fkError;
          }),
        () => Promise.resolve('should-not-recover'),
      ),
    ).rejects.toMatchObject({ code: '23503' });

    expect(tx.isAborted()).toBe(false);
    expect(tx.sqlLog.some((q) => q.startsWith('ROLLBACK TO SAVEPOINT '))).toBe(true);
  });
});

describe('ApplicationsBulkService Ownership & District Isolation (E2E)', () => {
  const APP_1 = '11111111-1111-4111-8111-111111111111';
  const DISTRICT_A = '22222222-2222-4222-8222-222222222222';
  const DISTRICT_B = '33333333-3333-4333-8333-333333333333';

  const makeBulkService = (
    targetRows: Array<{
      id: string;
      district_id: string | null;
      created_by_id: string | null;
      parent_application_id: string | null;
      root_application_id: string | null;
    }>,
    userRecord: Partial<User> | null,
  ) => {
    const mockAppRepo = {
      find: jest.fn(() => Promise.resolve(targetRows)),
      delete: jest.fn(() => Promise.resolve({ affected: targetRows.length })),
      manager: {
        transaction: jest.fn((cb: (m: unknown) => Promise<unknown>) => cb({})),
      },
    } as unknown as Repository<Application>;

    const mockUserRepo = {
      findOne: jest.fn(() => Promise.resolve(userRecord)),
    } as unknown as Repository<User>;

    return new ApplicationsBulkService(
      mockAppRepo,
      mockUserRepo,
      { removeEntitiesForApplication: jest.fn() } as never,
      { cancelApplicationTimers: jest.fn() } as never,
      { unlinkAllForApplication: jest.fn() } as never,
      { emitBulkChanged: jest.fn() } as never,
      {
        rebalanceChainAfterDelete: jest.fn(),
        normalizeChainLinksOnDelete: jest.fn(),
      } as never,
    );
  };

  it('blocks STAFF from bulk-deleting an application created by another officer', async () => {
    const service = makeBulkService(
      [
        {
          id: APP_1,
          district_id: DISTRICT_A,
          created_by_id: 'other-officer-user-id',
          parent_application_id: null,
          root_application_id: null,
        },
      ],
      { id: 'staff-user-id', auth_id: 'staff-auth-id', assigned_districts: [] },
    );

    await expect(
      service.bulkRemove({ mode: 'ids', ids: [APP_1] }, jest.fn(), {
        sub: 'staff-auth-id',
        username: 'staff1',
        role: Role.STAFF,
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('blocks OPERATOR from bulk-deleting an application outside their assigned district', async () => {
    const service = makeBulkService(
      [
        {
          id: APP_1,
          district_id: DISTRICT_B,
          created_by_id: 'operator-user-id',
          parent_application_id: null,
          root_application_id: null,
        },
      ],
      {
        id: 'operator-user-id',
        auth_id: 'operator-auth-id',
        assigned_districts: [{ id: DISTRICT_A } as never],
      },
    );

    await expect(
      service.bulkRemove({ mode: 'ids', ids: [APP_1] }, jest.fn(), {
        sub: 'operator-auth-id',
        username: 'op1',
        role: Role.OPERATOR,
      }),
    ).rejects.toThrow(ForbiddenException);
  });
});

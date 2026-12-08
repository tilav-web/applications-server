import { randomBytes } from 'crypto';
import type { EntityManager, ObjectLiteral, Repository } from 'typeorm';

import { isPgUniqueViolation } from '../utils/normalization.util';

type SavepointTarget =
  EntityManager | Repository<ObjectLiteral> | { manager?: EntityManager } | null | undefined;

function extractTransactionalManager(target: SavepointTarget): EntityManager | null {
  if (!target) return null;
  const candidate =
    'query' in target && typeof target.query === 'function'
      ? (target as EntityManager)
      : 'manager' in target && target.manager
        ? target.manager
        : null;

  if (
    candidate &&
    typeof candidate.query === 'function' &&
    candidate.queryRunner?.isTransactionActive
  ) {
    return candidate;
  }
  return null;
}

/**
 * PostgreSQL tranzaksiyasi ichida `23505` (unique_violation) xatosini tranzaksiyani
 * `25P02 (current transaction is aborted)` holatiga tushirmasdan ushlab qolish uchun
 * SAVEPOINT ichida bajaradi. Tranzaksiya faol bo'lmasa oddiy try/catch sifatida ishlaydi.
 */
export async function runWithUniqueSavepoint<T>(
  target: SavepointTarget,
  writeFn: () => Promise<T>,
  onUniqueViolation: (err: unknown) => Promise<T>,
): Promise<T> {
  const txManager = extractTransactionalManager(target);
  if (!txManager) {
    try {
      return await writeFn();
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        return onUniqueViolation(err);
      }
      throw err;
    }
  }

  const sp = `sp_${randomBytes(6).toString('hex')}`;
  await txManager.query(`SAVEPOINT ${sp}`);
  try {
    const result = await writeFn();
    await txManager.query(`RELEASE SAVEPOINT ${sp}`);
    return result;
  } catch (err) {
    await txManager.query(`ROLLBACK TO SAVEPOINT ${sp}`).catch(() => undefined);
    await txManager.query(`RELEASE SAVEPOINT ${sp}`).catch(() => undefined);
    if (isPgUniqueViolation(err)) {
      return onUniqueViolation(err);
    }
    throw err;
  }
}

/**
 * Find-or-create operatsiyasi uchun SAVEPOINT himoyasi:
 * `insertFn` da `23505` chiqsa savepoint orqaga qaytariladi va `findExistingFn` orqali
 * parallel yozilgan mavjud yozuv qaytariladi.
 */
export async function insertOrRecoverUnique<T>(
  target: SavepointTarget,
  insertFn: () => Promise<T>,
  findExistingFn: () => Promise<T | null>,
): Promise<T> {
  return runWithUniqueSavepoint(target, insertFn, async (err) => {
    const existing = await findExistingFn();
    if (!existing) throw err;
    return existing;
  });
}

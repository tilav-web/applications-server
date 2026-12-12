import { Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';

import { sanitizeJsonValue } from './audit-change.util';
import { EntityChangeLog } from './entity-change-log.entity';

const logger = new Logger('AuditChangeWriter');
const INSERT_CHUNK = 500;
let savepointSeq = 0;

/**
 * Audit qatorlarini biznes tranzaksiyasini buzmasdan yozadi: faol tranzaksiyada har bir yozuv
 * SAVEPOINT ichida bajariladi, xatoda faqat savepointgacha qaytariladi (Postgres tranzaksiyasi
 * "aborted" holatiga tushmaydi) va ogohlantirish yoziladi.
 */
export async function insertChangeRowsSafely(
  manager: EntityManager | null | undefined,
  rows: Array<Partial<EntityChangeLog>>,
): Promise<void> {
  if (!manager || typeof manager.insert !== 'function' || rows.length === 0) return;
  const qr = manager.queryRunner;
  const useSavepoint = Boolean(qr && qr.isTransactionActive);
  const name = `audit_chg_${++savepointSeq}`;
  try {
    if (useSavepoint) await qr!.query(`SAVEPOINT ${name}`);
    const clean = rows.map((r) => sanitizeJsonValue(r) as Partial<EntityChangeLog>);
    for (let i = 0; i < clean.length; i += INSERT_CHUNK) {
      await manager.insert(EntityChangeLog, clean.slice(i, i + INSERT_CHUNK) as never);
    }
    if (useSavepoint) await qr!.query(`RELEASE SAVEPOINT ${name}`);
  } catch (err) {
    logger.warn(`Change log yozilmadi: ${err instanceof Error ? err.message : String(err)}`);
    if (useSavepoint) {
      try {
        await qr!.query(`ROLLBACK TO SAVEPOINT ${name}`);
        await qr!.query(`RELEASE SAVEPOINT ${name}`);
      } catch (rbErr) {
        logger.warn(
          `Savepoint qaytarilmadi: ${rbErr instanceof Error ? rbErr.message : String(rbErr)}`,
        );
      }
    }
  }
}

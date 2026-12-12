import type { EntityManager } from 'typeorm';

import { type AuditContext, getAuditContext } from './audit-context';
import { insertChangeRowsSafely } from './audit-change.writer';
import { diffPlain, sanitizeJsonValue, sliceChars } from './audit-change.util';
import {
  type EntityChangeAction,
  EntityChangeLog,
  type EntityChangeMap,
} from './entity-change-log.entity';

export interface RecordChangeInput {
  entity_type: string;
  entity_id: string;
  action: EntityChangeAction;
  changes?: EntityChangeMap | null;
  summary?: string | null;
}

export function buildChangeRow(
  input: RecordChangeInput,
  ctx: AuditContext | undefined = getAuditContext(),
): Partial<EntityChangeLog> {
  return sanitizeJsonValue({
    entity_type: sliceChars(input.entity_type, 64),
    entity_id: sliceChars(String(input.entity_id), 128),
    action: input.action,
    changes: input.changes && Object.keys(input.changes).length > 0 ? input.changes : null,
    summary: input.summary ? sliceChars(input.summary, 512) : null,
    user_id: ctx?.user_id ?? null,
    username: ctx?.username ? sliceChars(ctx.username, 128) : null,
    role: ctx?.role ?? null,
    request_id: ctx?.request_id ?? null,
    source: ctx?.source ?? 'SYSTEM',
  }) as Partial<EntityChangeLog>;
}

/**
 * QueryBuilder `.update()/.delete()` va xom SQL TypeORM subscriberlarni chetlab o'tadi.
 * Muhim bunday yo'llar shu yordamchi orqali ALOHIDA yozadi. `manager` — biznes ma'lumot bilan
 * bir xil tranzaksiya (shunda audit ham commit/rollback bo'ladi). Hech qachon xato tashlamaydi.
 */
export async function recordEntityChange(
  manager: EntityManager | null | undefined,
  input: RecordChangeInput | RecordChangeInput[],
): Promise<void> {
  const list = Array.isArray(input) ? input : [input];
  if (!manager || typeof manager.insert !== 'function' || list.length === 0) return;
  const ctx = getAuditContext();
  // SAVEPOINT ichida yoziladi: xato biznes tranzaksiyasini buzmaydi
  await insertChangeRowsSafely(
    manager,
    list.map((i) => buildChangeRow(i, ctx)),
  );
}

/** Maydon-darajasidagi o'zgarishni (old -> new) hisoblab yozadi. */
export async function recordFieldChange(
  manager: EntityManager | null | undefined,
  input: {
    entity_type: string;
    entity_id: string;
    action?: EntityChangeAction;
    before?: Record<string, unknown> | null;
    after: Record<string, unknown>;
    summary?: string | null;
  },
): Promise<void> {
  const changes = diffPlain(input.before ?? null, input.after);
  if (Object.keys(changes).length === 0) return;
  await recordEntityChange(manager, {
    entity_type: input.entity_type,
    entity_id: input.entity_id,
    action: input.action ?? 'UPDATE',
    changes,
    summary: input.summary,
  });
}

/** Ommaviy soft-delete / restore: har bir yozuv uchun alohida qator. */
export async function recordSoftDeleteBatch(
  manager: EntityManager | null | undefined,
  entityType: string,
  rows: Array<{ id: string; summary?: string | null }>,
  action: 'SOFT_DELETE' | 'RESTORE' = 'SOFT_DELETE',
  extra?: EntityChangeMap,
): Promise<void> {
  const changes: EntityChangeMap = {
    is_deleted: { old: action === 'RESTORE', new: action === 'SOFT_DELETE' },
    ...(extra ?? {}),
  };
  await recordEntityChange(
    manager,
    rows.map((r) => ({
      entity_type: entityType,
      entity_id: r.id,
      action,
      changes,
      summary: r.summary ?? null,
    })),
  );
}

import type {
  EntityManager,
  EntityTarget,
  FindOptionsRelations,
  FindOptionsWhere,
  ObjectLiteral,
} from 'typeorm';
import { In } from 'typeorm';

import { buildChangeRow, recordEntityChange } from './audit-change.helper';
import {
  AUDITED_TABLES,
  classifyUpdateAction,
  type ColumnAccessor,
  diffForUpdate,
  redactAndTruncate,
  resolveSummary,
  snapshotForDelete,
} from './audit-change.util';
import { insertChangeRowsSafely } from './audit-change.writer';
import type { EntityChangeLog } from './entity-change-log.entity';

const READ_CHUNK = 1000;

/**
 * `repo.update()` / `repo.delete()` / QueryBuilder / xom SQL TypeORM subscriberni chetlab o'tadi.
 * Bu yordamchi `where` ga tushgan qatorlarni ishdan oldin va keyin o'qib, haqiqiy farqni
 * (eski -> yangi) yoki o'chirilganini `entity_change_logs` ga yozadi. `manager` — ish bajariladigan
 * tranzaksiya, shunda jurnal ham u bilan birga commit/rollback bo'ladi.
 */
export async function captureDirectWrite<E extends ObjectLiteral & { id: string }, T>(
  manager: EntityManager | null | undefined,
  target: EntityTarget<E>,
  where: FindOptionsWhere<E> | FindOptionsWhere<E>[],
  work: () => Promise<T>,
): Promise<T> {
  // Birlik testlaridagi soxta manager'larda metadata bo'lmaydi
  if (!manager?.connection?.hasMetadata?.(target)) return work();
  const metadata = manager.connection.getMetadata(target);
  const meta = AUDITED_TABLES[metadata.tableName];
  if (!meta) return work();

  const repo = manager.getRepository(target);
  const read = (w: FindOptionsWhere<E> | FindOptionsWhere<E>[]) =>
    repo.find({ where: w, loadEagerRelations: false });

  const before = await read(where);
  const result = await work();
  if (before.length === 0) return result;

  const after = new Map<string, E>();
  for (let i = 0; i < before.length; i += READ_CHUNK) {
    const ids = before.slice(i, i + READ_CHUNK).map((r) => r.id);
    for (const row of await read({ id: In(ids) } as unknown as FindOptionsWhere<E>)) {
      after.set(row.id, row);
    }
  }

  const columns = metadata.columns as unknown as ColumnAccessor[];
  const rows: Array<Partial<EntityChangeLog>> = [];
  for (const prev of before) {
    const next = after.get(prev.id);
    const changes = next ? diffForUpdate(columns, prev, next) : snapshotForDelete(columns, prev);
    if (next && Object.keys(changes).length === 0) continue;
    rows.push(
      buildChangeRow({
        entity_type: meta.entity_type,
        entity_id: prev.id,
        action: next ? classifyUpdateAction(changes) : 'DELETE',
        changes,
        summary: resolveSummary(meta, next ?? prev),
      }),
    );
  }
  await insertChangeRowsSafely(manager, rows);
  return result;
}

/** Ketma-ket 9+ raqam (karta, telefon, JSHSHIR) — oxirgi 4 tasi qoladi. ID lar niqoblanmaydi. */
function maskDigitRuns(value: unknown, key = ''): unknown {
  if (typeof value === 'number')
    return maskDigitRuns(String(value)) === String(value) ? value : maskDigitRuns(String(value));
  if (typeof value === 'string') {
    if (key.endsWith('_id')) return value;
    return value.replace(/\d(?:[ -]?\d){8,}/g, (run) => {
      const digits = run.replace(/\D/g, '');
      return `${'*'.repeat(digits.length - 4)}${digits.slice(-4)}`;
    });
  }
  if (Array.isArray(value)) return value.map((v) => maskDigitRuns(v));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, maskDigitRuns(v, k)]),
    );
  }
  return value;
}

/**
 * Har saqlashda o'chirib qayta yoziladigan ichki ro'yxat (qo'shimcha maydonlar, gumonlanuvchilar,
 * dalillar) farqi: faqat olib tashlangan va qo'shilgan elementlar. O'zgarmagan bo'lsa null.
 */
export function diffChildItems(
  field: string,
  before: ReadonlyArray<Record<string, unknown>>,
  after: ReadonlyArray<Record<string, unknown>>,
): Record<string, { old: unknown; new: unknown }> | null {
  const encode = (list: ReadonlyArray<Record<string, unknown>>) =>
    list.map((item) =>
      JSON.stringify(
        Object.fromEntries(
          Object.entries(item)
            .filter(([, v]) => v !== null && v !== undefined && v !== '')
            .sort(([a], [b]) => a.localeCompare(b)),
        ),
      ),
    );
  const added = encode(after);
  const removed: string[] = [];
  for (const key of encode(before)) {
    const at = added.indexOf(key);
    if (at >= 0) added.splice(at, 1);
    else removed.push(key);
  }
  if (added.length === 0 && removed.length === 0) return null;
  const decode = (list: string[]) =>
    list.length === 0
      ? null
      : redactAndTruncate(
          field,
          list.map((s) => maskDigitRuns(JSON.parse(s))),
        );
  return { [field]: { old: decode(removed), new: decode(added) } };
}

/**
 * Ichki ro'yxatni kuzatadi: ishdan oldin chaqiriladi, qaytargan funksiyasi ishdan keyin.
 * Farq egasining (murojaat, aniqlangan jinoyat, o'tkazma) o'zgarishi sifatida yoziladi.
 */
export async function trackChildItems<E extends ObjectLiteral>(
  manager: EntityManager | null | undefined,
  target: EntityTarget<E>,
  where: FindOptionsWhere<E>,
  owner: { entity_type: string; entity_id: string; field: string },
  pick: (row: E) => Record<string, unknown> | null,
  relations?: FindOptionsRelations<E>,
): Promise<() => Promise<void>> {
  if (!manager?.connection?.hasMetadata?.(target)) return () => Promise.resolve();
  const read = async () => {
    const rows = await manager
      .getRepository(target)
      .find({ where, relations, loadEagerRelations: false });
    return rows.map(pick).filter((r): r is Record<string, unknown> => r !== null);
  };
  const before = await read();
  return async () => {
    const changes = diffChildItems(owner.field, before, await read());
    if (!changes) return;
    await recordEntityChange(manager, {
      entity_type: owner.entity_type,
      entity_id: owner.entity_id,
      action: 'UPDATE',
      changes,
    });
  };
}

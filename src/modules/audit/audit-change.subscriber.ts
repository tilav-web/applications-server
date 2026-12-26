import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  DataSource,
  type EntityManager,
  type EntitySubscriberInterface,
  type InsertEvent,
  type QueryRunner,
  type RecoverEvent,
  type RemoveEvent,
  type SoftRemoveEvent,
  type TransactionCommitEvent,
  type TransactionRollbackEvent,
  type UpdateEvent,
} from 'typeorm';
import type { EntityMetadata } from 'typeorm/metadata/EntityMetadata';

import { buildChangeRow } from './audit-change.helper';
import {
  AUDITED_TABLES,
  classifyUpdateAction,
  type ColumnAccessor,
  diffForUpdate,
  resolveSummary,
  snapshotForCreate,
  snapshotForDelete,
} from './audit-change.util';
import { insertChangeRowsSafely } from './audit-change.writer';
import type { EntityChangeLog, EntityChangeMap } from './entity-change-log.entity';

type AnyRecord = Record<string, unknown>;

/** TypeORM ichki hisoblagichi (ochiq typings da yo'q): 1 = tashqi, 2+ = ichki savepoint */
function depthOf(qr: QueryRunner, fallback: number): number {
  const d = (qr as unknown as { transactionDepth?: number }).transactionDepth;
  return typeof d === 'number' ? d : fallback;
}

/**
 * Audit qilinadigan entitylar (AUDITED_TABLES) uchun INSERT/UPDATE/DELETE o'zgarishlarini
 * `entity_change_logs` ga yozadi. `event.manager` ishlatiladi, ya'ni biznes ma'lumot bilan bir xil
 * tranzaksiyada commit/rollback bo'ladi.
 *
 * Eslatma: `repo.update()` / QueryBuilder `.update()` / xom SQL da `databaseEntity` yo'q — bunday
 * yo'llar `audit-change.helper.ts` orqali qo'lda yoziladi.
 */
@Injectable()
export class AuditChangeSubscriber implements EntitySubscriberInterface {
  /** Tranzaksiya (queryRunner) bo'yicha buferlangan qatorlar: commit oldidan bitta INSERT bilan yoziladi */
  private readonly buffers = new WeakMap<
    QueryRunner,
    { manager: EntityManager; rows: Array<{ row: Partial<EntityChangeLog>; depth: number }> }
  >();

  constructor(@InjectDataSource() dataSource: DataSource) {
    dataSource.subscribers.push(this);
  }

  private columnsOf(metadata: EntityMetadata): ColumnAccessor[] {
    return metadata.columns;
  }

  private entityIdOf(metadata: EntityMetadata, ...sources: Array<unknown>): string | null {
    for (const src of sources) {
      if (!src) continue;
      const map = metadata.getEntityIdMap(src);
      if (map) {
        const vals = Object.values(map).filter((v) => v !== undefined && v !== null);
        if (vals.length > 0) return vals.map(String).join(':');
      }
    }
    return null;
  }

  private async write(
    manager: EntityManager | undefined,
    metadata: EntityMetadata,
    entityId: string | null,
    action: 'CREATE' | 'UPDATE' | 'DELETE' | 'SOFT_DELETE' | 'RESTORE',
    changes: EntityChangeMap | null,
    summarySource: AnyRecord | null | undefined,
    queryRunner?: QueryRunner,
  ): Promise<void> {
    const meta = AUDITED_TABLES[metadata.tableName];
    if (!meta || !entityId || !manager) return;
    const row = buildChangeRow({
      entity_type: meta.entity_type,
      entity_id: entityId,
      action,
      changes,
      summary: resolveSummary(meta, summarySource),
    });

    if (queryRunner && queryRunner.isTransactionActive) {
      // Faol tranzaksiya: bufer, commit oldidan (beforeTransactionCommit) yoziladi
      const depth = depthOf(queryRunner, 1);
      const buf = this.buffers.get(queryRunner);
      if (buf) buf.rows.push({ row, depth });
      else this.buffers.set(queryRunner, { manager, rows: [{ row, depth }] });
      return;
    }
    await insertChangeRowsSafely(manager, [row]);
  }

  /** Commit oldidan bufer bir martalik ko'p qatorli INSERT bilan (SAVEPOINT ostida) yoziladi. */
  async beforeTransactionCommit(event: TransactionCommitEvent): Promise<void> {
    // Ichki (nested) commit faqat savepoint ni bo'shatadi: tashqi commit gacha kutamiz
    if (depthOf(event.queryRunner, 1) > 1) return;
    const buf = this.buffers.get(event.queryRunner);
    if (!buf) return;
    this.buffers.delete(event.queryRunner);
    await insertChangeRowsSafely(
      buf.manager,
      buf.rows.map((r) => r.row),
    );
  }

  /**
   * Rollback bo'lsa biznes ma'lumot bilan birga audit qatorlari ham tashlanadi.
   * Ichki (savepoint) rollback da faqat shu chuqurlikdagi va undan chuqur qatorlar tashlanadi:
   * tashqi tranzaksiya buferlagan qatorlar saqlanadi.
   */
  afterTransactionRollback(event: TransactionRollbackEvent): void {
    const remainingDepth = depthOf(event.queryRunner, 0); // rollbackdan keyingi chuqurlik
    const buf = this.buffers.get(event.queryRunner);
    if (!buf) return;
    if (remainingDepth <= 0) {
      this.buffers.delete(event.queryRunner);
      return;
    }
    const rolledBackDepth = remainingDepth + 1;
    buf.rows = buf.rows.filter((r) => r.depth < rolledBackDepth);
  }

  async afterInsert(event: InsertEvent<AnyRecord>): Promise<void> {
    if (!AUDITED_TABLES[event.metadata.tableName] || !event.entity) return;
    await this.write(
      event.manager,
      event.metadata,
      this.entityIdOf(event.metadata, event.entity),
      'CREATE',
      snapshotForCreate(this.columnsOf(event.metadata), event.entity),
      event.entity,
      event.queryRunner,
    );
  }

  async afterUpdate(event: UpdateEvent<AnyRecord>): Promise<void> {
    const { metadata } = event;
    if (!AUDITED_TABLES[metadata.tableName]) return;
    // databaseEntity bo'lmasa (repo.update / QueryBuilder) eski qiymat ham, id ham noma'lum
    if (!event.databaseEntity || !event.entity) return;

    // Faqat haqiqatan yozilgan ustunlar. TypeORM saqlashdan keyin `undefined` maydonlarni null qilib
    // qo'yadi: hammasi solishtirilsa, o'zgarishsiz saqlash "maydon o'chirildi" bo'lib ko'rinadi.
    const written = [
      ...(event.updatedColumns ?? []),
      ...(event.updatedRelations ?? []).flatMap((r) => r.joinColumns),
    ] as unknown as Array<{ propertyName: string }>;
    if (written.length === 0) return;

    const changes = diffForUpdate(
      this.columnsOf(metadata),
      event.databaseEntity,
      event.entity,
      written,
    );
    if (Object.keys(changes).length === 0) return;

    await this.write(
      event.manager,
      metadata,
      this.entityIdOf(metadata, event.databaseEntity, event.entity),
      classifyUpdateAction(changes),
      changes,
      { ...event.databaseEntity, ...event.entity },
      event.queryRunner,
    );
  }

  async afterRemove(event: RemoveEvent<AnyRecord>): Promise<void> {
    if (!AUDITED_TABLES[event.metadata.tableName]) return;
    const source = event.databaseEntity ?? event.entity;
    const id =
      (event.entityId !== undefined && event.entityId !== null ? String(event.entityId) : null) ??
      this.entityIdOf(event.metadata, event.databaseEntity, event.entity);
    await this.write(
      event.manager,
      event.metadata,
      id,
      'DELETE',
      source ? snapshotForDelete(this.columnsOf(event.metadata), source) : null,
      source,
      event.queryRunner,
    );
  }

  async afterSoftRemove(event: SoftRemoveEvent<AnyRecord>): Promise<void> {
    if (!AUDITED_TABLES[event.metadata.tableName]) return;
    await this.write(
      event.manager,
      event.metadata,
      this.entityIdOf(event.metadata, event.databaseEntity, event.entity),
      'SOFT_DELETE',
      null,
      event.databaseEntity ?? event.entity,
      event.queryRunner,
    );
  }

  async afterRecover(event: RecoverEvent<AnyRecord>): Promise<void> {
    if (!AUDITED_TABLES[event.metadata.tableName]) return;
    await this.write(
      event.manager,
      event.metadata,
      this.entityIdOf(event.metadata, event.databaseEntity, event.entity),
      'RESTORE',
      null,
      event.databaseEntity ?? event.entity,
      event.queryRunner,
    );
  }
}

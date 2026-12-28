import { type EntityManager, In } from 'typeorm';

import type { ApplicationDamageStatus } from '../../common/enums/damage-status.enum';
import { captureDirectWrite } from '../audit/audit-change.capture';
import { Application } from './application.entity';

/** Murojaatda kamida bitta o'tkazma yoki zarar bandi bor (`alias` — applications jadvali) */
export function hasMoneyRecordSql(alias: string): string {
  return `(EXISTS (SELECT 1 FROM transfers t WHERE t.id = ${alias}.transfer_id OR t.application_id = ${alias}.id) OR EXISTS (SELECT 1 FROM application_damages d WHERE d.application_id = ${alias}.id))`;
}

async function writeDamageStatus(
  manager: EntityManager,
  ids: string[],
  damageStatus: ApplicationDamageStatus | null,
): Promise<void> {
  const where = { id: In(ids) };
  // `repo.update()` subscriberni chetlab o'tadi — tarixda ko'rinishi uchun
  await captureDirectWrite(manager, Application, where, () =>
    manager.getRepository(Application).update(where, { damage_status: damageStatus }),
  );
}

/** Berilganlardan o'tkazma yoki zarari bor murojaatlar */
async function withMoneyRecords(manager: EntityManager, ids: string[], onlyMarked: boolean) {
  const rows: Array<{ id: string }> | undefined = await manager.query(
    `SELECT a.id FROM applications a WHERE a.id = ANY($1::uuid[])${onlyMarked ? ' AND a.damage_status IS NOT NULL' : ''} AND ${hasMoneyRecordSql('a')}`,
    [ids],
  );
  return (rows ?? []).map((r) => r.id);
}

/** O'tkazma yoki zarar qo'shilgandan keyin belgini olib tashlaydi (o'sha tranzaksiyada) */
export async function clearDamageStatus(
  manager: EntityManager | null | undefined,
  applicationIds: ReadonlyArray<string | null | undefined>,
): Promise<void> {
  const ids = [...new Set(applicationIds.filter((id): id is string => Boolean(id)))];
  // Birlik testlaridagi soxta manager'larda query bo'lmaydi
  if (ids.length === 0 || typeof manager?.query !== 'function') return;
  const marked = await withMoneyRecords(manager, ids, true);
  if (marked.length > 0) await writeDamageStatus(manager, marked, null);
}

/**
 * Tahrirdan keyingi yakuniy qiymat: o'tkazma yoki zarar bor bo'lsa har doim null, aks holda
 * `wanted`. `current` bilan bir xil bo'lsa yozilmaydi.
 */
export async function applyDamageStatus(
  manager: EntityManager,
  applicationId: string,
  wanted: ApplicationDamageStatus | null,
  current: ApplicationDamageStatus | null,
): Promise<void> {
  if ((wanted === null && current === null) || typeof manager.query !== 'function') return;
  const blocked = (await withMoneyRecords(manager, [applicationId], false)).length > 0;
  const next = blocked ? null : wanted;
  if (next !== current) await writeDamageStatus(manager, [applicationId], next);
}

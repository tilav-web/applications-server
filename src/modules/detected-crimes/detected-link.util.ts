import type { EntityManager } from 'typeorm';

import { toTashkentYmd } from '../../common/utils/tashkent-date.util';
import type { DetectedLinkSource } from './entities/detected-crime.entity';

/**
 * Keyingi ichki kodlar (AJ-YYYY-NNNN) uchun oxirgi band raqam. Lock tranzaksiya oxirigacha turadi,
 * shuning uchun chaqiruvchi kodni shu tranzaksiyada saqlashi shart.
 */
async function lockLastNumber(manager: EntityManager, year: string): Promise<number> {
  await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
    `detected_crimes_case_number_${year}`,
  ]);
  const rows: Array<{ last: string | null }> = await manager.query(
    `SELECT MAX(SUBSTRING(case_number FROM '^AJ-[0-9]{4}-([0-9]{1,15})$')::bigint) AS last
     FROM detected_crimes WHERE case_number LIKE $1`,
    [`AJ-${year}-%`],
  );
  return Number(rows[0]?.last ?? 0);
}

/**
 * «Aniqlangan jinoyatlar»ni ishlarning `is_solved` belgisiga moslaydi — YAGONA joy. `is_solved` yoki
 * `is_deleted` o'zgargan har bir amal shu tranzaksiya ichida chaqiradi.
 * - fosh etilgan ish: bog'lanish yaratiladi yoki (avvalgi choralari bilan) tiklanadi;
 * - fosh etilmagan yoki o'chirilgan ish: bog'lanish yashiriladi, ma'lumoti saqlanib qoladi.
 * Jurnalga alohida yozilmaydi: o'zgarish ishning tarixida «Fosh etilgan» bo'lib turadi.
 */
export async function syncDetectedLinks(
  manager: EntityManager,
  caseIds: readonly string[],
  source: DetectedLinkSource,
  actorUserId: string | null = null,
): Promise<{ linkedIds: string[] }> {
  if (caseIds.length === 0) return { linkedIds: [] };

  await manager.query(
    `UPDATE detected_crimes dc
     SET is_deleted = true, deleted_at = now(), deleted_by_id = $2, updated_at = now(),
         link_source = CASE WHEN cc.is_deleted THEN dc.link_source ELSE $3 END
     FROM criminal_cases cc
     WHERE cc.id = dc.criminal_case_id AND cc.id = ANY($1::uuid[])
       AND NOT dc.is_deleted AND (cc.is_deleted OR NOT cc.is_solved)`,
    [caseIds, actorUserId, source],
  );
  // Hodim yoki modda bo'yicha qaror hisobotnikidan ustun turadi, hodimniki esa hammasidan
  if (source !== 'REPORT') {
    await manager.query(
      `UPDATE detected_crimes SET link_source = $2, updated_at = now()
       WHERE criminal_case_id = ANY($1::uuid[]) AND NOT is_deleted
         AND link_source <> 'STAFF' AND link_source <> $2`,
      [caseIds, source],
    );
  }

  const missing: Array<{ id: string; restore: boolean }> = await manager.query(
    `SELECT cc.id, dc.id IS NOT NULL AS restore
     FROM criminal_cases cc LEFT JOIN detected_crimes dc ON dc.criminal_case_id = cc.id
     WHERE cc.id = ANY($1::uuid[]) AND cc.is_solved AND NOT cc.is_deleted
       AND (dc.id IS NULL OR dc.is_deleted)`,
    [caseIds],
  );
  if (missing.length === 0) return { linkedIds: [] };

  const restoreIds = missing.filter((m) => m.restore).map((m) => m.id);
  if (restoreIds.length > 0) {
    await manager.query(
      `UPDATE detected_crimes
       SET is_deleted = false, deleted_at = NULL, deleted_by_id = NULL, updated_at = now(),
           link_source = $2
       WHERE criminal_case_id = ANY($1::uuid[])`,
      [restoreIds, source],
    );
  }
  const newIds = missing.filter((m) => !m.restore).map((m) => m.id);
  if (newIds.length > 0) {
    const year = toTashkentYmd(new Date()).slice(0, 4);
    const last = await lockLastNumber(manager, year);
    // Hisobotdan kelgan ishda aniqlangan sana — qo'zg'atilgan sana, hodim bosganda — hozir
    await manager.query(
      `INSERT INTO detected_crimes
         (case_number, criminal_case_id, link_source, detected_at, qualification_type,
          crime_status_id, created_by_id)
       SELECT 'AJ-' || $2::text || '-' || LPAD(x.n, GREATEST(4, LENGTH(x.n)), '0'),
              x.id, $4::varchar, x.at, 'CRIMINAL',
              (SELECT id FROM detected_crime_statuses ORDER BY is_default DESC, sort_order LIMIT 1),
              $5::uuid
       FROM (
         SELECT d.id, d.at, ($3::bigint + ROW_NUMBER() OVER (ORDER BY d.at, d.id))::text AS n
         FROM (
           SELECT id, CASE WHEN $4::varchar = 'STAFF' THEN now()
                           ELSE COALESCE(initiated_at, registered_at, now()) END AS at
           FROM criminal_cases WHERE id = ANY($1::uuid[])
         ) d
       ) x
       ON CONFLICT (criminal_case_id) DO NOTHING`,
      [newIds, year, last, source, actorUserId],
    );
  }
  const linked: Array<{ id: string }> = await manager.query(
    `SELECT id FROM detected_crimes WHERE criminal_case_id = ANY($1::uuid[]) AND NOT is_deleted`,
    [missing.map((m) => m.id)],
  );
  return { linkedIds: linked.map((r) => r.id) };
}

/** Ishning hozirgi bog'lanishi: hisobot hodim qarorini bekor qilmasligi uchun */
export interface DetectedLinkState {
  active: boolean;
  source: DetectedLinkSource;
}

export async function loadDetectedLinks(
  manager: EntityManager,
): Promise<Map<string, DetectedLinkState>> {
  const rows: Array<{ case_id: string; active: boolean; source: DetectedLinkSource }> =
    await manager.query(
      `SELECT criminal_case_id AS case_id, NOT is_deleted AS active, link_source AS source
       FROM detected_crimes`,
    );
  return new Map(rows.map((r) => [r.case_id, { active: r.active, source: r.source }]));
}

/**
 * Hisobot (import, qayta tahlil) natijasi bilan mavjud qarorni birlashtiradi:
 * hodim belgilagan yoki moddasi bo'yicha qo'yilgan ishni hisobotdagi «yo'q» bekor qilmaydi;
 * hodim qaytargan ishni modda tanlovi qayta qo'shmaydi.
 */
export function resolveSolved(
  reportSolved: boolean,
  link: DetectedLinkState | undefined,
  articleChosen = false,
): { isSolved: boolean; source: DetectedLinkSource } {
  if (link?.active && link.source !== 'REPORT') return { isSolved: true, source: link.source };
  const undoneByStaff = link !== undefined && !link.active && link.source === 'STAFF';
  if (articleChosen && !undoneByStaff) return { isSolved: true, source: 'ARTICLE' };
  return { isSolved: reportSolved, source: 'REPORT' };
}

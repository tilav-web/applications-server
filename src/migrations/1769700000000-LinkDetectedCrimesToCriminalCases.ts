import { MigrationInterface, QueryRunner } from 'typeorm';

/** Jinoyat ishida ham bor bo'lgan ustunlar: endi faqat ishdan o'qiladi */
const DUPLICATED: ReadonlyArray<readonly [column: string, type: string, fromCase: string]> = [
  ['title', 'character varying(255)', `COALESCE('J.I. № ' || cc.case_number, dc.case_number, '—')`],
  ['description', 'text', 'cc.fabula'],
  ['fabula_hash', 'character varying(64)', 'NULL'],
  ['crime_id', 'uuid REFERENCES "crimes"("id") ON DELETE SET NULL', 'cc.crime_id'],
  [
    'crime_method_id',
    'uuid REFERENCES "crime_methods"("id") ON DELETE SET NULL',
    'cc.crime_method_id',
  ],
  ['crime_part', 'character varying(50)', 'LEFT(cc.crime_part, 50)'],
  ['crime_band', 'character varying(50)', 'LEFT(cc.crime_band, 50)'],
  ['is_attempt_jk25', 'boolean NOT NULL DEFAULT false', 'false'],
  ['crime_gravity', 'character varying(40)', 'NULL'],
  ['crime_category_label', 'character varying(255)', 'cc.classification'],
  ['district_id', 'uuid REFERENCES "districts"("id") ON DELETE SET NULL', 'cc.district_id'],
  [
    'neighborhood_id',
    'uuid REFERENCES "neighborhoods"("id") ON DELETE SET NULL',
    'cc.neighborhood_id',
  ],
  [
    'cyber_district_id',
    'uuid REFERENCES "districts"("id") ON DELETE SET NULL',
    'cc.cyber_district_id',
  ],
  ['sector', 'integer', 'NULL'],
  [
    'investigating_organ_id',
    'uuid REFERENCES "investigating_organs"("id") ON DELETE SET NULL',
    'cc.investigating_organ_id',
  ],
  [
    'investigator_id',
    'uuid REFERENCES "investigators"("id") ON DELETE SET NULL',
    'cc.investigator_id',
  ],
  ['external_stat_id', 'character varying(64)', 'cc.external_stat_id'],
  ['account_type', 'character varying(80)', 'cc.account_type'],
  ['committed_at', 'TIMESTAMP WITH TIME ZONE', 'cc.committed_at'],
  ['committed_time_note', 'character varying(80)', 'cc.committed_time_note'],
  ['registered_at', 'TIMESTAMP WITH TIME ZONE', 'cc.registered_at'],
  ['card_approval_status', 'character varying(100)', 'LEFT(cc.card_approval_status, 100)'],
  ['investigation_result', 'character varying(255)', 'cc.investigation_result'],
  ['is_solved', 'boolean', 'cc.is_solved'],
  ['stat_flags', `jsonb DEFAULT '{}'`, `'{}'::jsonb`],
  ['platform', 'character varying(100)', 'cc.platform'],
  ['suspect_tree', `jsonb DEFAULT '[]'`, 'cc.suspect_tree'],
  ['estimated_damage', 'numeric(18,2)', 'cc.damage_amount'],
  ['officer_notes', 'text', 'cc.officer_notes'],
  ['decision_number', 'character varying(120)', 'cc.case_number'],
  ['previous_decision_numbers', `jsonb NOT NULL DEFAULT '[]'`, 'cc.previous_case_numbers'],
  ['decision_date', 'TIMESTAMP WITH TIME ZONE', 'cc.initiated_at'],
];

/**
 * Aniqlangan jinoyat — jinoyat ishining keyingi bosqichi: alohida nusxa emas, ishga bog'langan
 * qo'shimcha yozuv. Takror ustunlar olib tashlanadi, fosh etilgan ishlar uchun bog'lanish yaratiladi.
 */
export class LinkDetectedCrimesToCriminalCases1769700000000 implements MigrationInterface {
  name = 'LinkDetectedCrimesToCriminalCases1769700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "detected_crimes"
         ADD COLUMN "criminal_case_id" uuid,
         ADD COLUMN "link_source" character varying(10) NOT NULL DEFAULT 'REPORT'`,
    );

    // Avval alohida kiritilgan yozuv yo'qolmasin: ishi topilsa ulanadi, topilmasa undan ish yaratiladi
    await queryRunner.query(
      `UPDATE "detected_crimes" dc SET criminal_case_id = m.case_id
       FROM (
         SELECT DISTINCT ON (cc.id) cc.id AS case_id, d.id AS detected_id
         FROM "detected_crimes" d
         JOIN "criminal_cases" cc ON cc.external_stat_id = d.external_stat_id AND NOT cc.is_deleted
         WHERE NOT d.is_deleted
         ORDER BY cc.id, d.created_at
       ) m
       WHERE dc.id = m.detected_id`,
    );
    await queryRunner.query(
      `INSERT INTO "criminal_cases" (
         id, created_at, updated_at, external_stat_id, account_type, case_number,
         previous_case_numbers, crime_id, crime_part, crime_band, committed_at, committed_time_note,
         initiated_at, registered_at, district_id, neighborhood_id, cyber_district_id, sector,
         card_approval_status, investigation_result, crime_gravity, classification,
         investigating_organ_id, investigator_id, fabula, damage_amount, crime_method_id, platform,
         suspect_tree, officer_notes, is_solved, created_by_id, is_deleted, deleted_at, deleted_by_id)
       SELECT id, created_at, updated_at,
              CASE WHEN EXISTS (SELECT 1 FROM "criminal_cases" x
                                WHERE x.external_stat_id = dc.external_stat_id AND NOT x.is_deleted)
                   THEN NULL ELSE external_stat_id END,
              account_type, decision_number, previous_decision_numbers, crime_id, crime_part,
              crime_band, committed_at, committed_time_note, COALESCE(decision_date, detected_at),
              registered_at, district_id, neighborhood_id, cyber_district_id, sector::text,
              card_approval_status, investigation_result, crime_gravity, crime_category_label,
              investigating_organ_id, investigator_id, COALESCE(description, title),
              estimated_damage, crime_method_id, LEFT(platform, 60), suspect_tree, officer_notes,
              true, created_by_id, is_deleted, deleted_at, deleted_by_id
       FROM "detected_crimes" dc WHERE criminal_case_id IS NULL`,
    );
    await queryRunner.query(
      `UPDATE "detected_crimes" SET criminal_case_id = id WHERE criminal_case_id IS NULL`,
    );
    await queryRunner.query(
      `UPDATE "criminal_cases" cc SET is_solved = true
       FROM "detected_crimes" dc
       WHERE dc.criminal_case_id = cc.id AND NOT dc.is_deleted AND NOT cc.is_solved`,
    );
    for (const table of ['transfers', 'application_damages']) {
      await queryRunner.query(
        `UPDATE "${table}" t SET criminal_case_id = dc.criminal_case_id
         FROM "detected_crimes" dc
         WHERE t.detected_crime_id = dc.id AND t.criminal_case_id IS NULL`,
      );
    }

    await queryRunner.query(
      `ALTER TABLE "detected_crimes" ${DUPLICATED.map(([c]) => `DROP COLUMN IF EXISTS "${c}"`).join(', ')}`,
    );

    // Fosh etilgan ishlar «Aniqlangan jinoyatlar»da o'zi chiqadi. created_at ishniki: bu yozuvlar
    // "bugun qo'shilgan" hisobiga kirmasin.
    await queryRunner.query(
      `INSERT INTO "detected_crimes" (
         created_at, case_number, criminal_case_id, link_source, detected_at, qualification_type,
         crime_status_id)
       SELECT x.created_at, 'AJ-' || x.year || '-' || LPAD(x.n, GREATEST(4, LENGTH(x.n)), '0'),
              x.id, 'REPORT', x.at, 'CRIMINAL',
              (SELECT id FROM "detected_crime_statuses" ORDER BY is_default DESC, sort_order LIMIT 1)
       FROM (
       SELECT cc.id, cc.created_at, c.at, y.year,
              (y.last + ROW_NUMBER() OVER (ORDER BY c.at, cc.id))::text AS n
       FROM "criminal_cases" cc
       CROSS JOIN LATERAL (
         SELECT COALESCE(cc.initiated_at, cc.registered_at, cc.created_at) AS at) c
       CROSS JOIN (
         SELECT t.year, COALESCE((
                  SELECT MAX(SUBSTRING(d.case_number FROM '^AJ-[0-9]{4}-([0-9]{1,15})$')::bigint)
                  FROM "detected_crimes" d WHERE d.case_number LIKE 'AJ-' || t.year || '-%'), 0) AS last
         FROM (SELECT to_char(now() AT TIME ZONE 'Asia/Tashkent', 'YYYY') AS year) t
       ) y
       WHERE cc.is_solved AND NOT cc.is_deleted
         AND NOT EXISTS (SELECT 1 FROM "detected_crimes" d WHERE d.criminal_case_id = cc.id)
       ) x`,
    );

    await queryRunner.query(
      `ALTER TABLE "detected_crimes"
         ALTER COLUMN "criminal_case_id" SET NOT NULL,
         ALTER COLUMN "qualification_type" SET DEFAULT 'CRIMINAL',
         ADD CONSTRAINT "FK_detected_crimes_criminal_case"
           FOREIGN KEY ("criminal_case_id") REFERENCES "criminal_cases"("id") ON DELETE CASCADE,
         ADD CONSTRAINT "CHK_detected_crimes_link_source"
           CHECK ("link_source" IN ('REPORT', 'ARTICLE', 'STAFF'))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_detected_crimes_criminal_case_id" ON "detected_crimes" ("criminal_case_id")`,
    );

    // Hisobot va xabar SQL'lari uchun: aniqlangan jinoyat + ishning umumiy maydonlari.
    // criminal_cases dagi shu ustunlar turi o'zgarsa, avval view qayta yaratiladi.
    await queryRunner.query(
      `CREATE VIEW "detected_crime_details" AS
       SELECT dc.id, dc.created_at, dc.updated_at, dc.case_number, dc.criminal_case_id,
              dc.link_source, dc.report_number, dc.kusp_number, dc.detected_at,
              dc.qualification_type, dc.mjtk_article, dc.detection_source_id,
              dc.channel_or_source_url, dc.crime_status_id, dc.status_id, dc.deadline_at,
              dc.closed_at, dc.detected_by_id, dc.created_by_id, dc.is_deleted,
              cc.case_number AS decision_number, cc.external_stat_id, cc.crime_id,
              cc.crime_method_id, cc.district_id, cc.cyber_district_id, cc.neighborhood_id,
              cc.investigating_organ_id, cc.investigator_id, cc.is_solved, cc.suspect_tree,
              cc.fabula AS description,
              CASE WHEN UPPER(COALESCE(cc.damage_currency, 'UZS')) = 'UZS'
                   THEN cc.damage_amount END AS estimated_damage
       FROM "detected_crimes" dc
       JOIN "criminal_cases" cc ON cc.id = dc.criminal_case_id`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP VIEW IF EXISTS "detected_crime_details"`);
    await queryRunner.query(
      `ALTER TABLE "detected_crimes" ${DUPLICATED.map(([c, type]) => `ADD COLUMN "${c}" ${type}`).join(', ')}`,
    );
    await queryRunner.query(
      `UPDATE "detected_crimes" dc
       SET ${DUPLICATED.map(([c, , from]) => `"${c}" = ${from}`).join(', ')}
       FROM "criminal_cases" cc WHERE cc.id = dc.criminal_case_id`,
    );
    await queryRunner.query(
      `ALTER TABLE "detected_crimes"
         ALTER COLUMN "title" SET NOT NULL,
         ALTER COLUMN "qualification_type" SET DEFAULT 'PRE_INVESTIGATION',
         DROP COLUMN "criminal_case_id",
         DROP COLUMN "link_source"`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_detected_crimes_active_external_stat_id" ON "detected_crimes" ("external_stat_id")
       WHERE is_deleted = false AND external_stat_id IS NOT NULL`,
    );
    for (const c of [
      'crime_id',
      'crime_method_id',
      'district_id',
      'neighborhood_id',
      'investigator_id',
      'fabula_hash',
    ]) {
      await queryRunner.query(
        `CREATE INDEX "IDX_detected_crimes_${c}" ON "detected_crimes" ("${c}")`,
      );
    }
    await queryRunner.query(
      `CREATE INDEX "IDX_detected_crimes_organ_id" ON "detected_crimes" ("investigating_organ_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_detected_crimes_title_uz_trgm" ON "detected_crimes" USING gin (uz_search_norm(title::text) gin_trgm_ops)`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_detected_crimes_desc_uz_trgm" ON "detected_crimes" USING gin (uz_search_norm(description) gin_trgm_ops)`,
    );
  }
}

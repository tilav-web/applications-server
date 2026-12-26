import { HISTORY_HIDDEN_FIELDS } from '../audit/audit-labels';

/** Hodim qo'lda kiritadigan asosiy yozuvlar: jurnal turi -> jadval */
export const PRIMARY_RECORDS = {
  application: 'applications',
  criminal_case: 'criminal_cases',
  detected_crime: 'detected_crimes',
} as const;

/**
 * Ish turlari. `other` — ma'lumotnoma, karta kabi yordamchi yozuv yaratilgani: lentada ko'rinadi,
 * "Kiritgan" soniga qo'shilmaydi.
 */
export const WORK_KINDS = [
  'created',
  'changed',
  'status',
  'viewed',
  'export',
  'import',
  'login',
  'other',
] as const;
export type WorkKind = (typeof WORK_KINDS)[number];

/** Ko'rish va kirishdan tashqari, natijasi bor ishlar (grafikdagi "ishlar soni") */
export const ACTION_KINDS: readonly WorkKind[] = [
  'created',
  'changed',
  'status',
  'export',
  'import',
  'other',
];

const PRIMARY_LIST = Object.keys(PRIMARY_RECORDS)
  .map((t) => `'${t}'`)
  .join(', ');

/** Jurnal yuritilishidan oldin import belgisi yo'q: bir daqiqada shuncha yozuv qo'lda kiritilmaydi */
const BULK_PER_MINUTE = 5;

const IMPORT_PATH = `^/(criminal-cases/import|(detected-crimes|financial-flow)/import/commit)/?$`;
/** Hodimning o'z sozlamalari — ish emas */
const PERSONAL_PATH = `^/(auth|notifications|extensions)(/|$)`;

/** Audit qatorining ish turi; ish bo'lmasa NULL. `a` — audit_logs. Regex faqat POST qatorlarda ishlaydi */
const AUDIT_KIND = `CASE
  WHEN a.action LIKE 'VIEW\\_%' THEN 'viewed'
  WHEN a.action = 'LOGIN_SUCCESS' THEN 'login'
  WHEN a.action LIKE 'EXPORT\\_%' OR a.action LIKE '%DOWNLOAD' OR a.action = 'DOWNLOAD_FILE' THEN 'export'
  WHEN a.action = 'JOB_COMPLETED' AND a.entity_type = 'import_job' THEN 'import'
  WHEN a.action <> 'CREATE' OR a.path = '/auth/agent-token' THEN NULL
  WHEN a.path ~ '(/from-template|/bulk-generate|^/analytical-report/docx)/?$' THEN 'export'
  WHEN a.path ~ '${IMPORT_PATH}' THEN 'import'
  WHEN a.path = '/import-jobs/upload' AND a.created_at < (SELECT at FROM log_start) THEN 'import'
END`;

/** Dosye manzilidagi tur: /intelligence/dossier/citizen/<id> */
const DOSSIER_TYPE = `(regexp_match(a.path, '/dossier/([a-z_]+)/'))[1]`;

/** Aniqlangan jinoyat alohida kiritilmaydi — ishning belgisi, "Kiritgan" soniga ikki marta kirmasin */
const CREATED_RECORDS = Object.entries(PRIMARY_RECORDS).filter(([t]) => t !== 'detected_crime');

const createdPart = ([type, table]: [string, string]) => `
  SELECT t.user_id, t.created_at AS at, 'created' AS kind, '${type}' AS entity_type,
         t.id::text AS entity_id, NULL::text AS request_id, NULL::uuid AS audit_id
  FROM (
    SELECT x.id, x.created_at, s.user_id,
           count(*) OVER (PARTITION BY x.created_by_id, date_trunc('minute', x.created_at)) AS bulk
    FROM ${table} x JOIN staff s ON s.user_id = x.created_by_id
    WHERE x.created_at BETWEEN $1 AND $2
  ) t
  WHERE (t.created_at >= (SELECT at FROM log_start) OR t.bulk < ${BULK_PER_MINUTE})
    AND NOT EXISTS (
      SELECT 1 FROM entity_change_logs i
      WHERE i.entity_type = '${type}' AND i.entity_id = t.id::text AND i.action = 'CREATE'
        AND (i.source <> 'HTTP' OR EXISTS (
          SELECT 1 FROM audit_logs ia WHERE ia.request_id = i.request_id AND ia.path ~ '${IMPORT_PATH}')))`;

/**
 * Hodimlar ishlari — ko'rsatkichlar, grafik va lenta uchun yagona manba (sonlar farq qilmasin).
 * Parametrlar: $1 boshlanish, $2 tugash, $3 `HISTORY_HIDDEN_FIELDS`, $4 users.id yoki NULL (hamma).
 *
 * `works(user_id, at, kind, entity_type, entity_id, request_id, audit_id)`
 */
export const WORKS_CTE = `
log_start AS (
  SELECT COALESCE(min(created_at), 'infinity'::timestamptz) AS at FROM entity_change_logs
),
staff AS (
  SELECT u.id AS user_id, a.id::text AS auth_id, lower(a.username) AS login
  FROM users u JOIN auth a ON a.id = u.auth_id
  WHERE $4::uuid IS NULL OR u.id = $4::uuid
),
audit AS (
  SELECT * FROM (
    SELECT s.user_id, a.id, a.created_at, a.request_id, a.entity_type, a.entity_id, a.path,
           ${AUDIT_KIND} AS kind
    FROM audit_logs a JOIN staff s ON s.auth_id = a.user_id
    WHERE a.created_at BETWEEN $1 AND $2 AND a.is_success
  ) k WHERE k.kind IS NOT NULL
),
requests AS (
  SELECT c.request_id, s.user_id, max(c.created_at) AS at,
         bool_or(c.action = 'CREATE' AND c.entity_type IN (${PRIMARY_LIST})) AS creates
  FROM entity_change_logs c JOIN staff s ON s.auth_id = c.user_id
  WHERE c.created_at BETWEEN $1 AND $2 AND c.source = 'HTTP' AND c.request_id IS NOT NULL
    AND (c.action <> 'UPDATE' OR (c.changes - $3::text[]) <> '{}'::jsonb)
  GROUP BY c.request_id, s.user_id
),
changed AS (
  SELECT r.user_id, r.at, r.request_id, o.entity_type, o.entity_id, o.is_new
  FROM requests r
  LEFT JOIN LATERAL (
    SELECT a.entity_type, a.entity_id, a.path, (${AUDIT_KIND}) AS kind
    FROM audit_logs a WHERE a.request_id = r.request_id AND a.method <> 'GET' LIMIT 1
  ) q ON true
  CROSS JOIN LATERAL (
    SELECT DISTINCT ON (l.entity_type, l.entity_id) l.entity_type, l.entity_id, l.is_new
    FROM (
      SELECT c.entity_type, c.entity_id, bool_or(c.action = 'CREATE') AS is_new,
             CASE WHEN c.entity_type = q.entity_type AND c.entity_id = q.entity_id THEN 0
                  WHEN c.entity_type IN (${PRIMARY_LIST}) THEN 2 ELSE 3 END AS rank
      FROM entity_change_logs c
      WHERE c.request_id = r.request_id
        AND (c.action <> 'UPDATE' OR (c.changes - $3::text[]) <> '{}'::jsonb)
      GROUP BY c.entity_type, c.entity_id
      UNION ALL
      SELECT q.entity_type, q.entity_id, false, 1
      WHERE q.entity_type IN (${PRIMARY_LIST}) AND q.entity_id IS NOT NULL
    ) l
    WHERE l.rank = (
      SELECT CASE
        WHEN bool_or(m.entity_type = q.entity_type AND m.entity_id = q.entity_id) THEN 0
        WHEN q.entity_type IN (${PRIMARY_LIST}) AND q.entity_id IS NOT NULL THEN 1
        WHEN bool_or(m.entity_type IN (${PRIMARY_LIST})) THEN 2 ELSE 3 END
      FROM entity_change_logs m WHERE m.request_id = r.request_id
        AND (m.action <> 'UPDATE' OR (m.changes - $3::text[]) <> '{}'::jsonb))
    ORDER BY l.entity_type, l.entity_id
  ) o
  WHERE NOT r.creates AND q.kind IS NULL AND COALESCE(q.path, '') !~ '${PERSONAL_PATH}'
),
works AS (
  ${CREATED_RECORDS.map(createdPart).join('\n  UNION ALL')}
  UNION ALL
  SELECT user_id, at, CASE WHEN is_new THEN 'other' ELSE 'changed' END, entity_type, entity_id,
         request_id, NULL
  FROM changed
  UNION ALL
  SELECT s.user_id, h.created_at, 'status', 'application', h.application_id::text, NULL, NULL
  FROM application_status_history h JOIN staff s ON s.user_id = h.changed_by_id
  WHERE h.created_at BETWEEN $1 AND $2 AND h.action <> 'CREATED'
  UNION ALL
  SELECT user_id, created_at, kind,
         CASE WHEN path LIKE '%/dossier/%' THEN ${DOSSIER_TYPE.replace('a.path', 'path')}
              ELSE entity_type END,
         entity_id, request_id, id
  FROM audit
  UNION ALL
  -- Eski kirish qatorlarida hodim ID si yo'q
  SELECT s.user_id, a.created_at, 'login', 'auth', NULL, NULL, a.id
  FROM audit_logs a JOIN staff s ON s.login = lower(a.username)
  WHERE a.created_at BETWEEN $1 AND $2 AND a.action = 'LOGIN_SUCCESS' AND a.is_success
    AND a.user_id IS NULL
)`;

/** Holat o'zgarishi jurnal boshlangach "o'zgartirgan" ichida ham bor — lenta va grafikda takrorlanmasin */
export const NOT_REPEATED = `(w.kind <> 'status' OR w.at < (SELECT at FROM log_start))`;

export const worksParams = (range: { start: Date; end: Date }, userId: string | null = null) => [
  range.start,
  range.end,
  [...HISTORY_HIDDEN_FIELDS],
  userId,
];

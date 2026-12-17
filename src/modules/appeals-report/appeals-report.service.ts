import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';

import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { getAllowedDistrictIds } from '../../common/utils/district-scope.util';
import { tashkentDayEnd, tashkentDayStart } from '../../common/utils/tashkent-date.util';
import { Application } from '../applications/application.entity';
import { User } from '../users/user.entity';
import {
  type AppealsReportRow,
  buildAppealsReportDocx,
  type ReportScript,
} from './appeals-report.util';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Arizalar shu sanadagi tuman bo'yicha guruhlanadi, tuman esa ariza raqamining prefiksidan
 * ("M0110401/2026-56816" -> M0110401 = Qarshi sh.) olinadi: arizaga biriktirilgan tuman
 * ~5% hollarda fuqaroning yashash tumani bo'lib, svodkadagi tartibga mos kelmaydi.
 * Prefiks -> tuman bog'lanishi tizimdagi arizalarning eng ko'p uchragan tumanidan aniqlanadi.
 */
const ROWS_SQL = `
WITH prefix_district AS (
  SELECT DISTINCT ON (pre) pre, district_id
  FROM (
    SELECT split_part(application_number, '/', 1) AS pre, district_id, count(*) AS n
    FROM applications
    WHERE is_deleted = false AND district_id IS NOT NULL AND application_number LIKE '%/%'
    GROUP BY 1, 2
  ) t
  ORDER BY pre, n DESC
)
SELECT
  a.id,
  a.application_number,
  to_char(a.date AT TIME ZONE 'Asia/Tashkent', 'YYYY-MM-DD') AS date,
  a.description,
  a.officer_notes,
  a.repeat_type,
  aw.name AS awareness,
  a.awareness_note,
  gd.name AS group_district,
  c.full_name AS citizen_name,
  cd.name AS citizen_district,
  nb.name AS neighborhood,
  cr.title AS crime_title,
  cm.name AS crime_method,
  oc.name AS occupation,
  wp.name AS workplace,
  cc.case_number AS criminal_case_number,
  COALESCE((
    SELECT sum(t.amount) FROM transfers t
    WHERE t.application_id = a.id AND t.is_transit = false AND t.parent_transfer_id IS NULL
      AND COALESCE(t.currency, 'UZS') = 'UZS'
  ), 0) + COALESCE((
    SELECT sum(x.amount) FROM application_damages x
    WHERE x.application_id = a.id AND COALESCE(x.currency, 'UZS') = 'UZS'
  ), 0) AS damage_uzs,
  (
    SELECT string_agg(to_char(s.total, 'FM999999999990.00') || ' ' || s.currency, ' + ')
    FROM (
      SELECT currency, sum(amount) AS total FROM (
        SELECT t.currency, t.amount FROM transfers t
        WHERE t.application_id = a.id AND t.is_transit = false AND t.parent_transfer_id IS NULL
        UNION ALL
        SELECT x.currency, x.amount FROM application_damages x WHERE x.application_id = a.id
      ) u
      WHERE COALESCE(currency, 'UZS') <> 'UZS' AND amount IS NOT NULL
      GROUP BY currency
    ) s
  ) AS damage_other
FROM applications a
LEFT JOIN prefix_district pd ON pd.pre = split_part(a.application_number, '/', 1)
LEFT JOIN districts gd ON gd.id = COALESCE(pd.district_id, a.district_id)
LEFT JOIN citizens c ON c.id = a.citizen_id
LEFT JOIN districts cd ON cd.id = c.district_id
LEFT JOIN neighborhoods nb ON nb.id = c.neighborhood_id
LEFT JOIN crimes cr ON cr.id = a.crime_id
LEFT JOIN crime_methods cm ON cm.id = a.crime_method_id
LEFT JOIN occupations oc ON oc.id = c.occupation_id
LEFT JOIN workplaces wp ON wp.id = COALESCE(a.workplace_id, c.workplace_id)
LEFT JOIN awareness_statuses aw ON aw.id = a.awareness_status_id
LEFT JOIN criminal_cases cc ON cc.id = a.criminal_case_id AND cc.is_deleted = false
WHERE a.is_deleted = false
  AND a.date >= $1 AND a.date <= $2
  AND ($3::uuid[] IS NULL OR a.district_id = ANY($3::uuid[]))
ORDER BY a.application_number
`;

type RawRow = Omit<AppealsReportRow, 'damage_uzs'> & { damage_uzs: string | number | null };

@Injectable()
export class AppealsReportService {
  constructor(
    @InjectRepository(Application)
    private readonly applicationRepo: Repository<Application>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
  ) {}

  async loadRows(date: string, currentUser?: JwtAccessPayload): Promise<AppealsReportRow[]> {
    const scope = await getAllowedDistrictIds(this.userRepo, currentUser);
    if (scope !== null && scope.length === 0) return [];
    const raw: RawRow[] = await this.applicationRepo.query(ROWS_SQL, [
      tashkentDayStart(date),
      tashkentDayEnd(date),
      scope,
    ]);
    return raw.map((r) => ({ ...r, damage_uzs: Number(r.damage_uzs) || 0 }));
  }

  async buildDocx(
    date: string | undefined,
    script: string | undefined,
    currentUser?: JwtAccessPayload,
  ): Promise<{ buffer: Buffer; fileName: string; count: number }> {
    if (!date || !ISO_DATE.test(date) || Number.isNaN(Date.parse(date))) {
      throw new BadRequestException('Sana YYYY-MM-DD formatida bo‘lishi kerak');
    }
    const s: ReportScript = script === 'lotin' ? 'lotin' : 'krill';
    const rows = await this.loadRows(date, currentUser);
    const buffer = await buildAppealsReportDocx(rows, date, s);
    const dmy = date.split('-').reverse().join('.');
    const fileName = s === 'krill' ? `${dmy} Мурожаатлар.docx` : `${dmy} Murojaatlar.docx`;
    return { buffer, fileName, count: rows.length };
  }
}

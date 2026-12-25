import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In } from 'typeorm';

import { normalizePagination } from '../../common/utils/pagination.util';
import { AuditDisplayService } from '../audit/audit-display.service';
import { ENTITY_TYPE_LABELS_UZ } from '../audit/audit-labels';
import { AuditLog } from '../audit/audit-log.entity';
import { EntityChangeLog } from '../audit/entity-change-log.entity';
import { RecordHistoryService } from '../audit/record-history.service';
import type { StaffTimelineQueryDto, TimelineKind } from './dto/staff-activity-query.dto';
import { StaffOverviewService } from './staff-overview.service';
import { resolvePeriod } from './staff-period.util';
import { NOT_REPEATED, type WorkKind, WORKS_CTE, worksParams } from './staff-works.sql';

export interface TimelineItem {
  id: string;
  kind: WorkKind;
  /** Oxirgisining vaqti; `from` — birlashtirilgan bo'lsa birinchisiniki */
  at: Date;
  from: Date | null;
  count: number;
  entity_type: string | null;
  entity_id: string | null;
  entity: string | null;
  record: string | null;
  /** Yozuv o'chirilgan — havola berilmaydi */
  deleted: boolean;
  /** Nima o'zgargani yoki nima yuklab olingani */
  detail: string | null;
}

interface GroupRow {
  kind: WorkKind;
  at: Date;
  first_at: Date;
  n: number;
  entity_type: string | null;
  entity_id: string | null;
  requests: string[] | null;
  audits: string[] | null;
  total: number;
}

const FILTER_KINDS: Record<TimelineKind, WorkKind[]> = {
  created: ['created'],
  changed: ['changed', 'status'],
  viewed: ['viewed'],
  export: ['export', 'import'],
};

const DOSSIER_LABELS: Record<string, string> = { phone: 'Telefon', identifier: 'Identifikator' };

@Injectable()
export class StaffTimelineService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly overview: StaffOverviewService,
    private readonly display: AuditDisplayService,
    private readonly history: RecordHistoryService,
  ) {}

  /** Ketma-ket bir xil ishlar (bir kunda, bitta yozuv ustida) bitta qatorga yig'iladi */
  async getTimeline(authId: string, q: StaffTimelineQueryDto) {
    const { page, limit } = normalizePagination(q.page, q.limit, 30, 100);
    return this.list(authId, q, page, limit);
  }

  async list(authId: string, q: StaffTimelineQueryDto, page: number, limit: number) {
    const period = resolvePeriod(q);
    const staff = await this.overview.findStaff(authId);
    const kinds = q.kind ? FILTER_KINDS[q.kind] : null;

    const rows = await this.dataSource.query<GroupRow[]>(
      `WITH ${WORKS_CTE},
       marked AS (
         SELECT w.*, CASE WHEN (w.kind, w.entity_type, w.entity_id, la.action, la.path,
                                (w.at AT TIME ZONE 'Asia/Tashkent')::date)
                IS NOT DISTINCT FROM lag((w.kind, w.entity_type, w.entity_id, la.action, la.path,
                                (w.at AT TIME ZONE 'Asia/Tashkent')::date)) OVER o THEN 0 ELSE 1 END AS is_first
         FROM works w LEFT JOIN audit_logs la ON la.id = w.audit_id AND w.kind IN ('export', 'import')
         WHERE ${NOT_REPEATED} AND ($5::text[] IS NULL OR w.kind = ANY($5))
         WINDOW o AS (ORDER BY w.at, w.kind, w.entity_id)
       ),
       grouped AS (
         SELECT m.*, sum(is_first) OVER (ORDER BY m.at, m.kind, m.entity_id) AS grp FROM marked m
       )
       SELECT kind, entity_type, entity_id, max(at) AS at, min(at) AS first_at, count(*)::int AS n,
              array_agg(request_id) FILTER (WHERE request_id IS NOT NULL) AS requests,
              array_agg(audit_id::text) FILTER (WHERE audit_id IS NOT NULL) AS audits,
              (count(*) OVER ())::int AS total
       FROM grouped GROUP BY grp, kind, entity_type, entity_id
       ORDER BY max(at) DESC, grp DESC LIMIT $6 OFFSET $7`,
      [...worksParams(period, staff.user_id), kinds, limit, (page - 1) * limit],
    );
    const total = rows[0]?.total ?? 0;
    const totalPages = Math.ceil(total / limit) || 1;

    const [records, changes, audits] = await Promise.all([
      this.display.recordNames(rows),
      this.changeTexts(rows),
      this.auditRows(rows),
    ]);
    return {
      items: rows.map((r): TimelineItem => {
        const key = `${r.entity_type}:${r.entity_id}`;
        const known = !!r.entity_type && !!r.entity_id && r.kind !== 'import' && r.kind !== 'login';
        const record = known ? records.get(key) : undefined;
        const audit = audits.get(r.audits?.[r.audits.length - 1] ?? '');
        return {
          id: `${r.kind}:${r.at.getTime()}:${r.entity_id ?? ''}`,
          kind: r.kind,
          at: r.at,
          from: r.n > 1 ? r.first_at : null,
          count: r.n,
          entity_type: known ? r.entity_type : null,
          entity_id: known ? r.entity_id : null,
          entity: known
            ? (ENTITY_TYPE_LABELS_UZ[r.entity_type!] ?? DOSSIER_LABELS[r.entity_type!] ?? null)
            : null,
          record: record?.name ?? null,
          deleted: known && record?.deleted !== false,
          detail:
            r.kind === 'export' || r.kind === 'import'
              ? audit
                ? workTitle(audit)
                : null
              : (changes.get(r) ?? null),
        };
      }),
      meta: {
        total,
        page,
        limit,
        totalPages,
        hasNextPage: page < totalPages,
        hasPreviousPage: page > 1,
      },
    };
  }

  /** Tahrir matni yozuv tarixidagi sarlavha bilan bir xil: "Usul, Summa; O‘tkazma qo‘shildi" */
  private async changeTexts(rows: GroupRow[]): Promise<Map<GroupRow, string>> {
    const edits = rows.filter((r) => r.kind === 'changed' && r.requests?.length);
    if (edits.length === 0) return new Map();
    const logs = await this.dataSource.getRepository(EntityChangeLog).find({
      where: { request_id: In(edits.flatMap((r) => r.requests ?? [])) },
      order: { created_at: 'ASC' },
    });
    const names = await this.display.load(logs);
    const byRequest = new Map<string, EntityChangeLog[]>();
    for (const l of logs) {
      const key = l.request_id ?? '';
      const list = byRequest.get(key);
      if (list) list.push(l);
      else byRequest.set(key, [l]);
    }
    const out = new Map<GroupRow, string>();
    for (const row of edits) {
      const own = (row.requests ?? []).flatMap((r) => byRequest.get(r) ?? []);
      const block = this.history.toBlock(
        '',
        own,
        { type: row.entity_type ?? '', id: row.entity_id ?? '' },
        names,
      );
      if (block?.title) out.set(row, block.title);
    }
    return out;
  }

  private async auditRows(rows: GroupRow[]): Promise<Map<string, AuditLog>> {
    const ids = rows
      .filter((r) => r.kind === 'export' || r.kind === 'import')
      .flatMap((r) => r.audits?.slice(-1) ?? []);
    if (ids.length === 0) return new Map();
    const found = await this.dataSource.getRepository(AuditLog).findBy({ id: In(ids) });
    return new Map(found.map((a) => [a.id, a]));
  }
}

const EXPORT_TITLES: Array<[RegExp, string]> = [
  [/\/from-template/, 'Shablondan hujjat tayyorlandi'],
  [/\/bulk-generate/, 'Shablondan bir nechta hujjat tayyorlandi'],
  [/^\/analytical-report/, 'Tahliliy hisobot (Word)'],
  [/^\/appeals-report/, 'Murojaatlar hisoboti (Word)'],
  [/\/cybercontrol-template/, 'Kiber nazorat shabloni (Excel)'],
  [/\/operational-matrix/, 'Tezkor jadval (Excel)'],
  [/\/registry/, 'Murojaatlar reyestri (Excel)'],
  [/\/district-report/, 'Tumanlar kesimi hisoboti (Excel)'],
  [/^\/regional-summaries/, 'Viloyat svodkasi'],
  [/\/dossier\/.*docx/, 'Dosye (Word)'],
  [/\/dossier\//, 'Dosye (Excel)'],
  [/^\/staff-activity/, 'Hodimlar faoliyati (Excel)'],
  [/^\/audit/, 'O‘zgarishlar jurnali (Excel)'],
  [/^\/applications\/export/, 'Murojaatlar ro‘yxati (Excel)'],
  [/^\/criminal-cases/, 'Jinoyat ishlari ro‘yxati (Excel)'],
  [/^\/detected-crimes/, 'Aniqlangan jinoyatlar ro‘yxati (Excel)'],
  [/^\/citizens/, 'Fuqarolar ro‘yxati (Excel)'],
  [/^\/cards/, 'Kartalar ro‘yxati (Excel)'],
  [/^\/transfers/, 'O‘tkazmalar ro‘yxati (Excel)'],
  [/^\/documents/, 'Rasmiy hujjat fayli'],
  [/^\/files/, 'Biriktirilgan fayl'],
];

const IMPORT_SUBJECTS: Array<[RegExp, string]> = [
  [/CRIMINAL_CASES|criminal-cases/, 'Jinoyat ishlari'],
  [/DETECTED_CRIMES|detected-crimes/, 'Aniqlangan jinoyatlar'],
  [/financial-flow/, 'Moliyaviy oqim'],
];

/** Eksport/import ishining nomi */
export function workTitle(audit: Pick<AuditLog, 'path' | 'details' | 'entity_type'>): string {
  const path = audit.path.split('?')[0];
  if (/import/.test(path)) {
    const subject = IMPORT_SUBJECTS.find(([re]) => re.test(path))?.[1];
    const d = (audit.details ?? {}) as {
      file_name?: unknown;
      created?: unknown;
      updated?: unknown;
    };
    const counts = [
      Number(d.created) > 0 && `${Number(d.created)} ta yangi`,
      Number(d.updated) > 0 && `${Number(d.updated)} ta yangilandi`,
    ].filter(Boolean);
    return [
      subject ? `Excel import: ${subject.toLowerCase()}` : 'Excel import',
      typeof d.file_name === 'string' && d.file_name,
      counts.join(', '),
    ]
      .filter(Boolean)
      .join(' · ');
  }
  return EXPORT_TITLES.find(([re]) => re.test(path))?.[1] ?? 'Fayl yuklab olindi';
}

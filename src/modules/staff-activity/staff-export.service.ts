import { Injectable } from '@nestjs/common';
import * as ExcelJS from 'exceljs';

import {
  applyExcelAutoFilter,
  formatExcelDate,
  sanitizeExcelRow,
  styleExcelDataRow,
  styleExcelHeaderRow,
  styleExcelTotalRow,
} from '../../common/utils/excel-style.util';
import { formatMoment } from '../audit/audit-display.service';
import type {
  StaffExportDto,
  StaffPeriodDto,
  StaffTimelineQueryDto,
} from './dto/staff-activity-query.dto';
import {
  type StaffMetrics,
  StaffOverviewService,
  type TrackedSince,
} from './staff-overview.service';
import { type ResponsibleState, StaffResponsibilityService } from './staff-responsibility.service';
import { StaffTimelineService } from './staff-timeline.service';
import type { WorkKind } from './staff-works.sql';

const NO_DATA = 'ma’lumot yo‘q';
/** Bitta fayldagi ishlar chegarasi; oshsa "Izoh" varag'ida yoziladi */
export const EXPORT_MAX_WORKS = 5000;

const KIND_LABELS: Record<WorkKind, string> = {
  created: 'Kiritdi',
  changed: 'Tahrirladi',
  status: 'Holatini o‘zgartirdi',
  viewed: 'Ko‘rdi',
  export: 'Yuklab oldi',
  import: 'Import qildi',
  login: 'Tizimga kirdi',
  other: 'Qo‘shdi',
};

const STATE_LABELS: Record<ResponsibleState, string> = {
  changed: 'O‘zgartirgan yoki kiritgan',
  opened: 'Ochib ko‘rgan',
  other: 'Boshqa mas’ul ishlagan',
  untouched: 'Tegmagan',
};

const METRICS: Array<{ key: keyof StaffMetrics; header: string; meaning: string }> = [
  {
    key: 'active_minutes',
    header: 'Faol vaqt (daqiqa)',
    meaning:
      'Tizim oynasi ochiq turgan va sichqoncha yoki klaviatura ishlatilgan daqiqalar. Shunchaki ochiq qolgan oyna qo‘shilmaydi.',
  },
  {
    key: 'created',
    header: 'Kiritgan',
    meaning:
      'Qo‘lda kiritilgan murojaat, jinoyat ishi va aniqlangan jinoyatlar. Excel import qo‘shilmaydi.',
  },
  {
    key: 'changed',
    header: 'O‘zgartirgan',
    meaning:
      'Kamida bitta maydoni o‘zgargan turli yozuvlar. Bitta yozuv bir necha marta saqlansa ham 1 ta.',
  },
  {
    key: 'status_changed',
    header: 'Holatini o‘zgartirgan',
    meaning: 'Statusi, muddati yoki qarori o‘zgartirilgan murojaatlar.',
  },
  { key: 'viewed', header: 'Ko‘rgan', meaning: 'Ochib ko‘rilgan turli yozuvlar va dosyelar.' },
  {
    key: 'exported',
    header: 'Eksport / hujjat',
    meaning: 'Yuklab olingan Excel, Word va shablondan tayyorlangan hujjatlar.',
  },
  { key: 'imported', header: 'Import', meaning: 'Excel import. Bitta fayl — bitta ish.' },
];

const SINCE: Partial<Record<keyof StaffMetrics, keyof TrackedSince>> = {
  active_minutes: 'active',
  changed: 'changed',
  viewed: 'audit',
  exported: 'audit',
};

const RESPONSIBLE_MEANING =
  'Davrda tushgan va hodimning hozirgi mas’uliyatiga mos yozuvlar. "Ishlagan" — hodim ularni ochgan, kiritgan yoki o‘zgartirgan. Bitta yozuvga bir necha hodim mas’ul bo‘lishi mumkin, shuning uchun hodimlar bo‘yicha jami chiqarilmaydi.';

const moment = (at: Date | string | null) =>
  at ? formatMoment(at instanceof Date ? at.toISOString() : at) : '';

type Column = { header: string; key: string; width: number };

function addSheet(
  wb: ExcelJS.Workbook,
  name: string,
  columns: Column[],
  rows: Array<Record<string, unknown>>,
  wrap: string[] = [],
): ExcelJS.Worksheet {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = columns;
  styleExcelHeaderRow(ws.getRow(1));
  for (const row of rows) styleExcelDataRow(ws.addRow(sanitizeExcelRow(row)), wrap);
  if (rows.length > 0) applyExcelAutoFilter(ws);
  return ws;
}

@Injectable()
export class StaffExportService {
  constructor(
    private readonly overview: StaffOverviewService,
    private readonly timeline: StaffTimelineService,
    private readonly responsibility: StaffResponsibilityService,
  ) {}

  /** Umumiy jadval: `ids` — ekranda ko'rinib turgan hodimlar, o'sha tartibda */
  async exportOverview(q: StaffExportDto): Promise<Buffer> {
    const data = await this.overview.getOverview(q);
    const byId = new Map(data.items.map((i) => [i.id, i]));
    const rows = q.ids ? q.ids.flatMap((id) => byId.get(id) ?? []) : data.items;

    const wb = this.workbook();
    const ws = addSheet(
      wb,
      'Hodimlar',
      [
        { header: 'Hodim', key: 'name', width: 32 },
        { header: 'Rol', key: 'role_label', width: 20 },
        { header: 'Oxirgi faolligi', key: 'last', width: 20 },
        ...METRICS.map((m) => ({ header: m.header, key: m.key, width: 16 })),
        { header: 'Mas’uliyati bo‘yicha: jami', key: 'resp_total', width: 18 },
        { header: 'Mas’uliyati bo‘yicha: ishlagan', key: 'resp_worked', width: 18 },
      ],
      rows.map((r) => ({
        name: r.name,
        role_label: r.role_label,
        last: r.last_active_at ? moment(r.last_active_at) : 'Hech qachon kirmagan',
        ...this.metricCells(r),
        resp_total: r.responsible?.total ?? 'belgilanmagan',
        resp_worked: r.responsible?.worked ?? '',
      })),
    );
    if (rows.length > 0) {
      const total: Record<string, unknown> = {
        name: 'Jami',
        role_label: `${rows.length} ta hodim`,
      };
      for (const { key } of METRICS) {
        const values = rows.map((r) => r[key]).filter((v): v is number => v !== null);
        total[key] = values.length ? values.reduce((a, b) => a + b, 0) : NO_DATA;
      }
      styleExcelTotalRow(ws.addRow(total));
    }
    this.addNotes(wb, data);
    return this.write(wb);
  }

  /** Bitta hodim: ko'rsatkichlar, ishlar lentasi (ekrandagi tur filtri bilan) va mas'uliyati */
  async exportUser(authId: string, q: StaffTimelineQueryDto): Promise<Buffer> {
    const period: StaffPeriodDto = { period: q.period, startDate: q.startDate, endDate: q.endDate };
    const [data, works, resp] = await Promise.all([
      this.overview.getUser(authId, period),
      this.timeline.list(authId, q, 1, EXPORT_MAX_WORKS),
      this.responsibility.list(authId, period, 1, EXPORT_MAX_WORKS),
    ]);
    const cells = this.metricCells(data.user);

    const wb = this.workbook();
    addSheet(
      wb,
      'Ko‘rsatkichlar',
      [
        { header: 'Ko‘rsatkich', key: 'label', width: 34 },
        { header: 'Qiymat', key: 'value', width: 34 },
      ],
      [
        { label: 'Hodim', value: data.user.name },
        { label: 'Rol', value: data.user.role_label },
        {
          label: 'Oxirgi faolligi',
          value: moment(data.user.last_active_at) || 'Hech qachon kirmagan',
        },
        ...METRICS.map((m) => ({ label: m.header, value: cells[m.key] })),
      ],
    );
    addSheet(
      wb,
      'Ishlar',
      [
        { header: 'Vaqti', key: 'at', width: 18 },
        { header: 'Ish', key: 'kind', width: 22 },
        { header: 'Yozuv turi', key: 'entity', width: 20 },
        { header: 'Yozuv', key: 'record', width: 32 },
        { header: 'Tafsilot', key: 'detail', width: 60 },
        { header: 'Necha marta', key: 'count', width: 13 },
      ],
      works.items.map((i) => ({
        at: moment(i.at),
        kind: KIND_LABELS[i.kind],
        entity: i.entity ?? '',
        record: i.record ?? (i.entity_id ? 'o‘chirilgan yozuv' : ''),
        detail: i.detail ?? '',
        count: i.count,
      })),
      ['detail'],
    );
    if (resp.assigned) {
      addSheet(
        wb,
        'Mas’uliyati bo‘yicha',
        [
          { header: 'Yozuv turi', key: 'entity', width: 20 },
          { header: 'Yozuv', key: 'record', width: 28 },
          { header: 'Tushgan vaqti', key: 'created', width: 18 },
          { header: 'Muddat', key: 'deadline', width: 14 },
          { header: 'Muddati o‘tgan', key: 'overdue', width: 14 },
          { header: 'Holat', key: 'state', width: 28 },
          { header: 'Ishlagan boshqa mas’ullar', key: 'others', width: 34 },
          { header: 'Nega tegishli', key: 'reasons', width: 40 },
        ],
        resp.items.map((r) => ({
          entity: r.entity,
          record: r.record ?? '',
          created: moment(r.created_at),
          deadline: r.deadline_at ? formatExcelDate(r.deadline_at) : '',
          overdue: r.overdue ? 'Ha' : '',
          state: STATE_LABELS[r.state],
          others: r.others.join(', '),
          reasons: r.reasons.join(', '),
        })),
        ['others', 'reasons'],
      );
    }
    this.addNotes(wb, data, [
      ...(works.meta.total > EXPORT_MAX_WORKS
        ? [`Ishlar ${works.meta.total} ta, faylga oxirgi ${EXPORT_MAX_WORKS} tasi kirdi.`]
        : []),
      ...(resp.meta.total > EXPORT_MAX_WORKS
        ? [
            `Mas’uliyatiga mos yozuv ${resp.meta.total} ta, faylga eng eski ${EXPORT_MAX_WORKS} tasi kirdi.`,
          ]
        : []),
      ...(q.kind ? ['Ishlar varag‘i ekrandagi tur filtri bilan chiqarilgan.'] : []),
    ]);
    return this.write(wb);
  }

  private metricCells(m: StaffMetrics): Record<keyof StaffMetrics, number | string> {
    return Object.fromEntries(METRICS.map(({ key }) => [key, m[key] ?? NO_DATA])) as Record<
      keyof StaffMetrics,
      number | string
    >;
  }

  /** Lug'at faylning ichida: raqam boshqacha talqin qilinmasin */
  private addNotes(
    wb: ExcelJS.Workbook,
    data: { period: { start_day: string; end_day: string }; tracked_since: TrackedSince },
    extra: string[] = [],
  ): void {
    const { start_day, end_day } = data.period;
    addSheet(
      wb,
      'Izoh',
      [
        { header: 'Nima', key: 'name', width: 30 },
        { header: 'Ma’nosi', key: 'meaning', width: 90 },
        { header: 'Qachondan yig‘iladi', key: 'since', width: 20 },
      ],
      [
        {
          name: 'Davr',
          meaning: `${formatExcelDate(start_day)} – ${formatExcelDate(end_day)} (Toshkent vaqti)`,
        },
        { name: 'Fayl olingan vaqt', meaning: moment(new Date()) },
        { name: 'Muhim', meaning: 'Bu faollik, ish sifatining bahosi emas.' },
        ...METRICS.map((m) => {
          const since = SINCE[m.key];
          const day = since && data.tracked_since[since];
          return {
            name: m.header,
            meaning: m.meaning,
            since: since ? (day ? formatExcelDate(day) : 'hali yo‘q') : 'boshidan',
          };
        }),
        { name: 'Mas’uliyati bo‘yicha', meaning: RESPONSIBLE_MEANING, since: '' },
        ...extra.map((meaning) => ({ name: 'Eslatma', meaning })),
      ],
      ['meaning'],
    );
  }

  private workbook(): ExcelJS.Workbook {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'E-cyber';
    return wb;
  }

  private async write(wb: ExcelJS.Workbook): Promise<Buffer> {
    return Buffer.from(await wb.xlsx.writeBuffer());
  }
}

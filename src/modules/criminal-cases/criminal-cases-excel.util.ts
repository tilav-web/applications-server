import * as ExcelJS from 'exceljs';

import {
  applyExcelAutoFilter,
  formatExcelDate,
  sanitizeExcelRow,
  styleExcelDataRow,
  styleExcelHeaderRow,
  styleExcelTotalRow,
} from '../../common/utils/excel-style.util';
import { CODE_LABELS } from '../audit/audit-labels';
import { effectiveProceduralStage } from './criminal-cases.utils';
import type { CriminalCase } from './entities/criminal-case.entity';

/** Bitta faylga yoziladigan eng ko'p ish (xotira chegarasi) */
export const CRIMINAL_CASES_EXPORT_MAX_ROWS = 10_000;
/** Excel katagiga sig'adigan eng uzun matn */
const CELL_MAX_LENGTH = 32_000;

const TEXT_KEYS = ['case_number', 'stat_id', 'previous_numbers', 'applications', 'cards'];

/** Ro'yxatdagi jinoyat ishlari. `total` — filtrga mos hamma ishlar soni (chegaradan ko'p bo'lishi mumkin). */
export function buildCriminalCasesWorkbook(
  cases: CriminalCase[],
  applicationNumbers: Map<string, string[]>,
  total: number,
): ExcelJS.Workbook {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'E-cyber';
  workbook.created = new Date();

  const ws = workbook.addWorksheet('Qo‘zg‘atilgan jinoyatlar', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  ws.columns = [
    { header: '№', key: 'idx', width: 6 },
    { header: 'ЖИ raqami', key: 'case_number', width: 22 },
    { header: 'Hisob ID', key: 'stat_id', width: 14 },
    { header: 'Avvalgi ЖИ raqamlari', key: 'previous_numbers', width: 22 },
    { header: 'JK moddasi', key: 'article', width: 16 },
    { header: 'Qismi', key: 'part', width: 12 },
    { header: 'Bandi', key: 'band', width: 12 },
    { header: 'Og‘irlik darajasi', key: 'gravity', width: 24 },
    { header: 'Zarar summasi', key: 'damage', width: 20 },
    { header: 'Valyuta', key: 'currency', width: 10 },
    { header: 'Jinoyat usuli', key: 'method', width: 32 },
    { header: 'Platforma', key: 'platform', width: 18 },
    { header: 'Tuman', key: 'district', width: 18 },
    { header: 'Mahalla', key: 'neighborhood', width: 22 },
    { header: 'Kiber jinoyat tumani', key: 'cyber_district', width: 20 },
    { header: 'Sodir etilgan sana', key: 'committed_at', width: 14 },
    { header: 'Qo‘zg‘atilgan sana', key: 'initiated_at', width: 14 },
    { header: 'Tergovchi', key: 'investigator', width: 32 },
    { header: 'Tergov organi', key: 'organ', width: 36 },
    { header: 'Protsessual holat', key: 'stage', width: 22 },
    { header: 'Aniqlangan', key: 'solved', width: 12 },
    { header: 'Biriktirilgan arizalar soni', key: 'applications_count', width: 14 },
    { header: 'Biriktirilgan ariza raqamlari', key: 'applications', width: 28 },
    { header: 'Jabrlanuvchi', key: 'victim', width: 32 },
    { header: 'Matndagi kartalar', key: 'cards', width: 24 },
    { header: 'Jinoyat matni (fabula)', key: 'fabula', width: 60 },
  ];
  styleExcelHeaderRow(ws.getRow(1));
  applyExcelAutoFilter(ws);

  cases.forEach((cc, index) => {
    const numbers = applicationNumbers.get(cc.id) ?? [];
    const stage = effectiveProceduralStage(cc.procedural_stage, cc.is_solved);
    // Zarar kiritilmagan bo'lsa katak bo'sh qoladi: 0 so'm bilan adashmasin
    const damage = cc.damage_amount === null ? null : Number(cc.damage_amount);
    const row = ws.addRow(
      sanitizeExcelRow({
        idx: index + 1,
        case_number: cc.case_number || '—',
        stat_id: cc.external_stat_id || '—',
        previous_numbers: (cc.previous_case_numbers ?? []).map((p) => p.number).join(', ') || '—',
        article: cc.crime?.article || cc.crime_article_raw || '—',
        part: cc.crime_part || '—',
        band: cc.crime_band || '—',
        gravity: cc.crime_gravity || '—',
        damage,
        currency: damage === null ? '—' : (cc.damage_currency || 'UZS').toUpperCase(),
        method: cc.crime_method?.name || '—',
        platform: cc.platform ? CODE_LABELS.platform[cc.platform] || cc.platform : '—',
        district: cc.district?.name || '—',
        neighborhood: cc.neighborhood?.name || '—',
        cyber_district: cc.cyber_district?.name || '—',
        committed_at: formatExcelDate(cc.committed_at),
        initiated_at: formatExcelDate(cc.initiated_at),
        investigator: cc.investigator?.full_name || cc.investigator_raw || '—',
        organ: cc.investigating_organ?.name || '—',
        stage: CODE_LABELS.procedural_stage[stage] || stage,
        solved: cc.is_solved ? 'Ha' : 'Yo‘q',
        applications_count: numbers.length,
        applications: numbers.filter(Boolean).join(', ') || '—',
        victim: cc.victim_full_name || '—',
        cards: (cc.extracted_card_numbers ?? []).join(', ') || '—',
        fabula: cc.fabula?.slice(0, CELL_MAX_LENGTH) || '—',
      }),
    );
    styleExcelDataRow(row, ['fabula']);
    for (const key of TEXT_KEYS) row.getCell(key).numFmt = '@';
    row.getCell('damage').numFmt = '#,##0.00';
    row.getCell('damage').alignment = { horizontal: 'right', vertical: 'middle' };
    row.getCell('applications_count').alignment = { horizontal: 'center', vertical: 'middle' };
  });

  const last = ws.rowCount;
  if (last >= 2) {
    const column = (key: string) => {
      const { letter } = ws.getColumn(key);
      return `${letter}2:${letter}${last}`;
    };
    const totalRow = ws.addRow({
      gravity: 'JAMI ZARAR (UZS):',
      damage: { formula: `SUMIF(${column('currency')},"UZS",${column('damage')})` },
      currency: 'UZS',
    });
    styleExcelTotalRow(totalRow);
    totalRow.getCell('damage').numFmt = '#,##0.00';
    totalRow.getCell('damage').alignment = { horizontal: 'right', vertical: 'middle' };
  }
  if (total > cases.length) {
    ws.addRow({
      case_number: `Diqqat: ${total} ta ishdan ${cases.length} tasi yozildi. Qolganini olish uchun filtrni toraytiring.`,
    }).font = { bold: true };
  }
  return workbook;
}

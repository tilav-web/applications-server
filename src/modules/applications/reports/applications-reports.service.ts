import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as ExcelJS from 'exceljs';
import { In, Repository } from 'typeorm';

import { ApplicationRepeatType } from '../../../common/enums/appeal-classification.enum';
import type { JwtAccessPayload } from '../../../common/types/jwt-payload.interface';
import { getAllowedDistrictIds } from '../../../common/utils/district-scope.util';
import {
  buildDualScriptLikeParam,
  sqlDualScriptLike,
} from '../../../common/utils/dual-script-search.util';
import { sanitizeExcelValue } from '../../../common/utils/excel-style.util';
import { escapeLikePattern } from '../../../common/utils/normalization.util';
import {
  parseOptionalBooleanFlag,
  parseOptionalReportNumber,
} from '../../../common/utils/report-filter.util';
import { User } from '../../users/user.entity';
import { Application } from '../application.entity';
import { shouldIncludeInDamageTotal } from '../application-chain.util';
import { Crime } from '../crimes/crime.entity';
import { District } from '../districts/district.entity';
import { OccupationCategory } from '../occupations/occupation-category.entity';
import { Transfer } from '../transfers/transfer.entity';
import {
  DepartmentServicesQueryDto,
  OperationalMatrixQueryDto,
  RegistryReportQueryDto,
} from './dto/report-query.dto';

export const QASHQADARYO_ORDERED_DISTRICTS = [
  'Qarshi sh.',
  'Qarshi t.',
  "G'uzor t.",
  'Koson t.',
  "Yakkabog' t.",
  'Shahrisabz t.',
  'Chiroqchi t.',
  'Qamashi t.',
  'Kitob t.',
  'Kasbi t.',
  'Dehqonobod t.',
  'Nishon t.',
  'Mirishkor t.',
  'Muborak t.',
  "Ko'kdala t.",
  'Shahrisabz sh.',
  'VIIB ATSJKKB',
];

export interface OperationalMatrixRow {
  index: number;
  district_name: string;
  district_id: string | null;

  // 1 kunda (kunlik)
  daily_total: number;
  daily_fraud: number;
  daily_theft: number;
  daily_insult: number;
  daily_photo_distribution: number;
  daily_mistake_transfer: number;
  daily_other: number;

  // Moddalar kesimida dinamika
  m168_month: number;
  m168_year: number;
  m169_month: number;
  m169_year: number;
  other_month: number;
  other_year: number;

  // Jami murojaatlar
  month_total: number;
  year_total: number;
  total_168_169: number;
  repeated_count: number;

  // Tezkor tadbirlar
  search_fund: number;
  card_blocked: number;
  sanction_taken: number;

  // Jarayonda
  in_progress_total: number;
  in_progress_initiate: number;
  in_progress_other: number;

  // Rad etilgan (JPK)
  rejected_total: number;
  rejected_deceived: number;
  rejected_credit: number;
  rejected_photo: number;
  rejected_insult: number;
  rejected_money: number;
  rejected_other: number;

  // Jinoyat ishi qo'zg'atilgan (J/I)
  initiated_total: number;

  // Boshqa qarorlar
  other_crime_case: number;
  combined_case: number;
  transferred_territory: number;
}

export interface DepartmentServiceItem {
  daily: number;
  period: number;
}

export interface DepartmentServicesRow {
  index: number;
  district_name: string;
  district_id: string | null;
  organized_crime: DepartmentServiceItem;
  criminal_investigation: DepartmentServiceItem;
  cyber_security: DepartmentServiceItem;
  crime_prevention: DepartmentServiceItem;
  traffic_safety: DepartmentServiceItem;
  public_order: DepartmentServiceItem;
  probation: DepartmentServiceItem;
  spiritual_educational: DepartmentServiceItem;
  total: DepartmentServiceItem;
}

export interface RegistryReportItem {
  index: number;
  id: string;
  source: string;
  officer: string;
  date: string;
  district: string;
  application_number: string;
  author_name: string;
  description: string;
  crime_type: string;
  loss_amount: number;
  crime_method: string;
  additional_notes: string;
  card_numbers: string;
  banks: string;
  providers: string;
  phone_number: string;
  birth_date: string;
  awareness_status: string;
  occupation_category: string;
  occupation: string;
  workplace: string;
  work_position: string;
}

interface OccupationAnalysisInput {
  dateMs?: number;
  districtName: string;
  occupationCategory: string;
  occupation: string;
  workplace: string;
  lossAmount: number;
}

const UNSPECIFIED_OCCUPATION_CATEGORY = 'Кўрсатилмаган';
const UNSPECIFIED_DISTRICT_NAME = "Hududi ko'rsatilmagan";

@Injectable()
export class ApplicationsReportsService {
  constructor(
    @InjectRepository(Application)
    private readonly applicationRepo: Repository<Application>,
    @InjectRepository(District)
    private readonly districtRepo: Repository<District>,
    @InjectRepository(Crime)
    private readonly crimeRepo: Repository<Crime>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
  ) {}

  private computeApplicationLossUzs(app: Application): number {
    if (!shouldIncludeInDamageTotal(app.repeat_type)) return 0;
    const seenTransferIds = new Set<string>();
    let sum = 0;
    const addTransfer = (tr?: Transfer | null) => {
      if (!tr) return;
      if (tr.id) {
        if (seenTransferIds.has(tr.id)) return;
        seenTransferIds.add(tr.id);
      }
      if (tr.is_transit) return;
      if (!tr.currency || tr.currency.toUpperCase() === 'UZS') {
        sum += Number(tr.amount || 0);
      }
    };
    addTransfer(app.transfer);
    for (const cf of app.custom_fields || []) addTransfer(cf.transfer);
    for (const dmg of app.damages || []) {
      if (!dmg.currency || dmg.currency.toUpperCase() === 'UZS') {
        sum += Number(dmg.amount || 0);
      }
    }
    return sum;
  }

  private isCriminalCaseApplication(app: Application): boolean {
    if (app.criminal_case_id) return true;
    const code = (app.application_status?.code || app.status || '').toUpperCase();
    if (
      code === 'JINOYAT_ISHI_QOZGATILDI' ||
      code === 'JINOYAT_ISHI' ||
      code.includes('JI_') ||
      (code.includes('JINOYAT') && !code.includes('RAD'))
    ) {
      return true;
    }
    const decName = (app.decision_type?.name || '').toLowerCase();
    if (decName.includes('rad')) return false;
    return decName.includes('jinoyat') || decName.includes('j/i') || decName.includes('j/і');
  }

  private matchesReportFiltersInMemory(
    app: Application,
    dto?: {
      districtId?: string;
      crimeId?: string;
      minAmount?: number;
      maxAmount?: number;
      repeatType?: string;
      hasCriminalCase?: string;
    },
  ): boolean {
    if (!dto) return true;
    if (dto.districtId?.trim() && (app.district_id || app.district?.id) !== dto.districtId.trim()) {
      return false;
    }
    if (dto.crimeId?.trim() && (app.crime_id || app.crime?.id) !== dto.crimeId.trim()) {
      return false;
    }
    const minAmt = parseOptionalReportNumber(dto.minAmount);
    const maxAmt = parseOptionalReportNumber(dto.maxAmount);
    if (minAmt !== undefined || maxAmt !== undefined) {
      const amount = this.computeApplicationLossUzs(app);
      if (minAmt !== undefined && amount < minAmt) return false;
      if (maxAmt !== undefined && amount > maxAmt) return false;
    }
    if (dto.repeatType?.trim()) {
      const rt = dto.repeatType.trim().toUpperCase();
      const isRepeat =
        app.repeat_type === ApplicationRepeatType.REPEAT ||
        app.repeat_type === ApplicationRepeatType.DUPLICATE ||
        app.repeat_type === ApplicationRepeatType.SUPPLEMENTAL;
      if (rt === 'ALL_REPEAT' || rt === 'REPEAT_GROUP') {
        if (!isRepeat) return false;
      } else if (rt === 'PRIMARY') {
        if (isRepeat) return false;
      } else if (String(app.repeat_type || ApplicationRepeatType.PRIMARY).toUpperCase() !== rt) {
        return false;
      }
    }
    const ccFlag = parseOptionalBooleanFlag(dto.hasCriminalCase);
    if (ccFlag === 'true' && !this.isCriminalCaseApplication(app)) return false;
    if (ccFlag === 'false' && this.isCriminalCaseApplication(app)) return false;
    return true;
  }

  private resolveDistrictDisplayName(rawName?: string | null): string {
    const trimmed = rawName?.trim();
    if (!trimmed) return UNSPECIFIED_DISTRICT_NAME;
    const matched = QASHQADARYO_ORDERED_DISTRICTS.find(
      (d) =>
        d.toLowerCase() === trimmed.toLowerCase() ||
        d.toLowerCase().includes(trimmed.toLowerCase()),
    );
    return matched || trimmed;
  }

  private async loadActiveOccupationCategoryNames(): Promise<string[]> {
    try {
      const repo = this.applicationRepo.manager?.getRepository(OccupationCategory);
      if (!repo) return [];
      const cats = await repo.find({
        where: { is_active: true },
        order: { sort_order: 'ASC', name: 'ASC' },
      });
      return cats.map((c) => c.name?.trim()).filter((n): n is string => Boolean(n));
    } catch {
      return [];
    }
  }

  private formatTopCounts(counts: Map<string, number>, limit = 3): string {
    if (counts.size === 0) return '—';
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, limit)
      .map(([name, cnt]) => `${name} (${cnt})`)
      .join(', ');
  }

  private mapApplicationsToOccupationInputs(
    applications: Application[],
  ): OccupationAnalysisInput[] {
    return applications.map((app) => {
      const appDate = new Date(app.date || app.created_at);
      return {
        dateMs: Number.isNaN(appDate.getTime()) ? undefined : appDate.getTime(),
        districtName: this.resolveDistrictDisplayName(app.district?.name),
        occupationCategory:
          app.citizen?.occupation_category?.name?.trim() || UNSPECIFIED_OCCUPATION_CATEGORY,
        occupation: app.citizen?.occupation?.name?.trim() || '',
        workplace: (app.workplace?.name || app.citizen?.workplace?.name || '').trim(),
        lossAmount: this.computeApplicationLossUzs(app),
      };
    });
  }

  private async appendOccupationCategoriesSheet(
    workbook: ExcelJS.Workbook,
    params: {
      title: string;
      inputs: OccupationAnalysisInput[];
      totalLabel: string;
      dailyRange?: { startMs: number; endMs: number };
      secondaryRange?: { label: string; startMs: number; endMs: number };
      districtFilterName?: string | null;
    },
  ): Promise<void> {
    const sheet = workbook.addWorksheet('Касб_тоифалари', {
      views: [{ state: 'frozen', xSplit: 2, ySplit: 4 }],
    });

    const catalogNames = await this.loadActiveOccupationCategoryNames();
    const seenCategories = new Set<string>(catalogNames);
    for (const item of params.inputs) {
      seenCategories.add(item.occupationCategory || UNSPECIFIED_OCCUPATION_CATEGORY);
    }

    const orderedCategories = Array.from(seenCategories).sort((a, b) => {
      if (a === UNSPECIFIED_OCCUPATION_CATEGORY) return 1;
      if (b === UNSPECIFIED_OCCUPATION_CATEGORY) return -1;
      const idxA = catalogNames.indexOf(a);
      const idxB = catalogNames.indexOf(b);
      if (idxA !== -1 && idxB !== -1) return idxA - idxB;
      if (idxA !== -1) return -1;
      if (idxB !== -1) return 1;
      return a.localeCompare(b);
    });

    if (orderedCategories.length === 0) {
      orderedCategories.push(UNSPECIFIED_OCCUPATION_CATEGORY);
    }

    interface CatBucket {
      daily: number;
      secondary: number;
      total: number;
      loss: number;
      occupations: Map<string, number>;
      workplaces: Map<string, number>;
    }

    const buckets = new Map<string, CatBucket>();
    for (const cat of orderedCategories) {
      buckets.set(cat, {
        daily: 0,
        secondary: 0,
        total: 0,
        loss: 0,
        occupations: new Map(),
        workplaces: new Map(),
      });
    }

    const matrixCounts = new Map<string, Map<string, number>>();
    for (const dist of QASHQADARYO_ORDERED_DISTRICTS) {
      matrixCounts.set(dist, new Map());
    }

    let grandTotalCount = 0;
    for (const item of params.inputs) {
      const cat = item.occupationCategory || UNSPECIFIED_OCCUPATION_CATEGORY;
      const bucket = buckets.get(cat)!;
      bucket.total += 1;
      bucket.loss += item.lossAmount;
      grandTotalCount += 1;

      if (
        params.dailyRange &&
        item.dateMs !== undefined &&
        item.dateMs >= params.dailyRange.startMs &&
        item.dateMs <= params.dailyRange.endMs
      ) {
        bucket.daily += 1;
      }
      if (
        params.secondaryRange &&
        item.dateMs !== undefined &&
        item.dateMs >= params.secondaryRange.startMs &&
        item.dateMs <= params.secondaryRange.endMs
      ) {
        bucket.secondary += 1;
      }
      if (item.occupation) {
        bucket.occupations.set(item.occupation, (bucket.occupations.get(item.occupation) || 0) + 1);
      }
      if (item.workplace) {
        bucket.workplaces.set(item.workplace, (bucket.workplaces.get(item.workplace) || 0) + 1);
      }

      const dist = item.districtName || UNSPECIFIED_DISTRICT_NAME;
      if (!matrixCounts.has(dist)) {
        matrixCounts.set(dist, new Map());
      }
      const distMap = matrixCounts.get(dist)!;
      distMap.set(cat, (distMap.get(cat) || 0) + 1);
    }

    const hasDaily = Boolean(params.dailyRange);
    const hasSecondary = Boolean(params.secondaryRange);

    const summaryHeaders: Array<{ text: string; width: number }> = [
      { text: '№', width: 6 },
      { text: 'Касб тоифаси', width: 30 },
    ];
    if (hasDaily) summaryHeaders.push({ text: '1 кунда', width: 13 });
    if (hasSecondary && params.secondaryRange) {
      summaryHeaders.push({ text: params.secondaryRange.label, width: 14 });
    }
    summaryHeaders.push(
      { text: params.totalLabel, width: 16 },
      { text: 'Улуш (%)', width: 12 },
      { text: 'Моддий зарар (сўм)', width: 22 },
      { text: 'Асосий касб турлари (Топ 3)', width: 38 },
      { text: 'Асосий иш жойлари / ташкилотлар (Топ 3)', width: 38 },
    );

    sheet.mergeCells(`A1:${sheet.getColumn(summaryHeaders.length).letter}1`);
    const titleCell = sheet.getCell('A1');
    titleCell.value = sanitizeExcelValue(params.title);
    titleCell.font = { name: 'Calibri', size: 13, bold: true, color: { argb: 'FF0F172A' } };
    titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
    sheet.getRow(1).height = 28;

    sheet.mergeCells(`A3:${sheet.getColumn(summaryHeaders.length).letter}3`);
    const subTitle1 = sheet.getCell('A3');
    subTitle1.value = '1. КАСБ ТОИФАЛАРИ КЕСИМИДА УМУМИЙ ТАҲЛИЛ';
    subTitle1.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF1E3A5F' } };
    subTitle1.alignment = { horizontal: 'left', vertical: 'middle' };
    sheet.getRow(3).height = 22;

    const headerRow = sheet.getRow(4);
    headerRow.height = 28;
    summaryHeaders.forEach((h, idx) => {
      const col = idx + 1;
      const cell = headerRow.getCell(col);
      cell.value = h.text;
      cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF0F172A' } };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FF94A3B8' } },
        left: { style: 'thin', color: { argb: 'FF94A3B8' } },
        bottom: { style: 'thin', color: { argb: 'FF94A3B8' } },
        right: { style: 'thin', color: { argb: 'FF94A3B8' } },
      };
      sheet.getColumn(col).width = Math.max(sheet.getColumn(col).width || 0, h.width);
    });

    const firstSummaryRow = 5;
    let curRow = firstSummaryRow;
    const totalColOffset = 2 + (hasDaily ? 1 : 0) + (hasSecondary ? 1 : 0) + 1;
    const shareColIdx = totalColOffset + 1;
    const lossColIdx = totalColOffset + 2;

    orderedCategories.forEach((catName, idx) => {
      const b = buckets.get(catName)!;
      const sharePct =
        grandTotalCount > 0 ? Number(((b.total / grandTotalCount) * 100).toFixed(1)) : 0;
      const rowVals: Array<string | number> = [idx + 1, sanitizeExcelValue(catName)];
      if (hasDaily) rowVals.push(b.daily);
      if (hasSecondary) rowVals.push(b.secondary);
      rowVals.push(
        b.total,
        sharePct,
        b.loss,
        sanitizeExcelValue(this.formatTopCounts(b.occupations)),
        sanitizeExcelValue(this.formatTopCounts(b.workplaces)),
      );

      const xlRow = sheet.getRow(curRow);
      xlRow.values = rowVals;
      xlRow.height = 22;
      xlRow.eachCell((cell, colNum) => {
        cell.font = { name: 'Calibri', size: 10, bold: colNum === 2 };
        cell.alignment = {
          vertical: 'middle',
          horizontal:
            colNum === 2 || colNum > lossColIdx
              ? 'left'
              : colNum === lossColIdx
                ? 'right'
                : 'center',
          wrapText: colNum > lossColIdx,
        };
        if (colNum === shareColIdx) cell.numFmt = '0.0';
        if (colNum === lossColIdx) cell.numFmt = '#,##0 "UZS"';
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        };
      });
      curRow++;
    });

    const lastSummaryRow = curRow - 1;
    const summaryTotalRow = sheet.getRow(curRow);
    const summaryTotalVals: Array<string | number | { formula: string }> = ['', 'ЖАМИ'];
    for (let c = 3; c <= summaryHeaders.length; c++) {
      if (c === shareColIdx) {
        summaryTotalVals.push(grandTotalCount > 0 ? 100 : 0);
      } else if (c <= lossColIdx) {
        const colLetter = sheet.getColumn(c).letter;
        summaryTotalVals.push({
          formula: `SUM(${colLetter}${firstSummaryRow}:${colLetter}${lastSummaryRow})`,
        });
      } else {
        summaryTotalVals.push('');
      }
    }
    summaryTotalRow.values = summaryTotalVals;
    summaryTotalRow.height = 24;
    summaryTotalRow.eachCell((cell, colNum) => {
      cell.font = { name: 'Calibri', size: 10, bold: true };
      cell.alignment = {
        vertical: 'middle',
        horizontal: colNum === 2 ? 'left' : colNum === lossColIdx ? 'right' : 'center',
      };
      if (colNum === shareColIdx) cell.numFmt = '0.0';
      if (colNum === lossColIdx) cell.numFmt = '#,##0 "UZS"';
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFEDD5' } };
      cell.border = {
        top: { style: 'medium', color: { argb: 'FF475569' } },
        bottom: { style: 'double', color: { argb: 'FF475569' } },
        left: { style: 'thin', color: { argb: 'FF94A3B8' } },
        right: { style: 'thin', color: { argb: 'FF94A3B8' } },
      };
    });

    // 2. Hududlar x Kasb toifalari matritsasi
    const matrixStartRow = curRow + 2;
    const matrixColsCount = orderedCategories.length + 3;
    const matrixEndColLetter = sheet.getColumn(matrixColsCount).letter;

    sheet.mergeCells(`A${matrixStartRow}:${matrixEndColLetter}${matrixStartRow}`);
    const subTitle2 = sheet.getCell(`A${matrixStartRow}`);
    subTitle2.value = '2. ҲУДУДЛАР ВА КАСБ ТОИФАЛАРИ КЕСИМИДА ТАҚСИМОТ';
    subTitle2.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF1E3A5F' } };
    subTitle2.alignment = { horizontal: 'left', vertical: 'middle' };
    sheet.getRow(matrixStartRow).height = 22;

    const mHeaderRowNum = matrixStartRow + 1;
    const mHeaderRow = sheet.getRow(mHeaderRowNum);
    mHeaderRow.height = 30;
    const mHeaders = [
      '№',
      'Шаҳар / туман',
      ...orderedCategories.map((c) => sanitizeExcelValue(c)),
      'ЖАМИ',
    ];
    mHeaders.forEach((txt, idx) => {
      const col = idx + 1;
      const cell = mHeaderRow.getCell(col);
      cell.value = txt;
      cell.font = { name: 'Calibri', size: 9, bold: true };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE0F2FE' } };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FF94A3B8' } },
        left: { style: 'thin', color: { argb: 'FF94A3B8' } },
        bottom: { style: 'thin', color: { argb: 'FF94A3B8' } },
        right: { style: 'thin', color: { argb: 'FF94A3B8' } },
      };
      if (col >= 3 && (sheet.getColumn(col).width || 0) < 15) {
        sheet.getColumn(col).width = 16;
      }
    });

    const filteredDistrictNames = Array.from(matrixCounts.keys()).filter((d) => {
      if (!params.districtFilterName) return true;
      return d === params.districtFilterName;
    });

    const firstMatrixDataRow = mHeaderRowNum + 1;
    let mCurRow = firstMatrixDataRow;
    const lastCatColLetter = sheet.getColumn(orderedCategories.length + 2).letter;

    filteredDistrictNames.forEach((distName, idx) => {
      const distMap = matrixCounts.get(distName)!;
      const rowVals: Array<string | number | { formula: string }> = [
        idx + 1,
        sanitizeExcelValue(distName),
        ...orderedCategories.map((cat) => distMap.get(cat) || 0),
        { formula: `SUM(C${mCurRow}:${lastCatColLetter}${mCurRow})` },
      ];
      const xlRow = sheet.getRow(mCurRow);
      xlRow.values = rowVals;
      xlRow.height = 20;
      xlRow.eachCell((cell, colNum) => {
        cell.font = {
          name: 'Calibri',
          size: 10,
          bold: colNum === 2 || colNum === matrixColsCount,
        };
        cell.alignment = {
          vertical: 'middle',
          horizontal: colNum === 2 ? 'left' : 'center',
        };
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        };
      });
      mCurRow++;
    });

    if (mCurRow > firstMatrixDataRow) {
      const lastMatrixDataRow = mCurRow - 1;
      const mTotalRow = sheet.getRow(mCurRow);
      const mTotalVals: Array<string | number | { formula: string }> = ['', 'ЖАМИ'];
      for (let c = 3; c <= matrixColsCount; c++) {
        const colLetter = sheet.getColumn(c).letter;
        mTotalVals.push({
          formula: `SUM(${colLetter}${firstMatrixDataRow}:${colLetter}${lastMatrixDataRow})`,
        });
      }
      mTotalRow.values = mTotalVals;
      mTotalRow.height = 24;
      mTotalRow.eachCell((cell, colNum) => {
        cell.font = { name: 'Calibri', size: 10, bold: true };
        cell.alignment = { vertical: 'middle', horizontal: colNum === 2 ? 'left' : 'center' };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFEDD5' } };
        cell.border = {
          top: { style: 'medium', color: { argb: 'FF475569' } },
          bottom: { style: 'double', color: { argb: 'FF475569' } },
          left: { style: 'thin', color: { argb: 'FF94A3B8' } },
          right: { style: 'thin', color: { argb: 'FF94A3B8' } },
        };
      });
    }

    sheet.getColumn(1).width = 6;
    sheet.getColumn(2).width = 30;
  }

  // =========================================================================
  // 1. VILOYAT TEZKOR STATISTIK HISOBOTI (OPERATIONAL MATRIX)
  // =========================================================================
  async getOperationalMatrix(
    dto?: OperationalMatrixQueryDto,
    currentUser?: JwtAccessPayload,
  ): Promise<{
    date: string;
    rows: OperationalMatrixRow[];
    total: OperationalMatrixRow;
  }> {
    const res = await this.getOperationalMatrixInternal(dto, currentUser);
    return {
      date: res.date,
      rows: res.rows,
      total: res.total,
    };
  }

  private async getOperationalMatrixInternal(
    dto?: OperationalMatrixQueryDto,
    currentUser?: JwtAccessPayload,
  ): Promise<{
    date: string;
    rows: OperationalMatrixRow[];
    total: OperationalMatrixRow;
    filteredApps: Application[];
    dayStart: Date;
    dayEnd: Date;
    monthStart: Date;
  }> {
    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    const parsedTarget = dto?.date ? new Date(dto.date) : new Date();
    const targetDate = Number.isNaN(parsedTarget.getTime()) ? new Date() : parsedTarget;
    const targetDateStr = targetDate.toISOString().substring(0, 10);

    const dayStart = new Date(
      targetDate.getFullYear(),
      targetDate.getMonth(),
      targetDate.getDate(),
      0,
      0,
      0,
      0,
    );
    const dayEnd = new Date(
      targetDate.getFullYear(),
      targetDate.getMonth(),
      targetDate.getDate(),
      23,
      59,
      59,
      999,
    );

    const monthStart = new Date(targetDate.getFullYear(), targetDate.getMonth(), 1, 0, 0, 0, 0);
    const yearStart = new Date(targetDate.getFullYear(), 0, 1, 0, 0, 0, 0);

    // Barcha arizalarni munosabatlari bilan olamiz (yil boshidan hozirgacha)
    const appQb = this.applicationRepo
      .createQueryBuilder('app')
      .leftJoinAndSelect('app.district', 'district')
      .leftJoinAndSelect('app.crime', 'crime')
      .leftJoinAndSelect('app.citizen', 'citizen')
      .leftJoinAndSelect('app.workplace', 'workplace')
      .leftJoinAndSelect('citizen.occupation_category', 'occ_category')
      .leftJoinAndSelect('citizen.occupation', 'occupation')
      .leftJoinAndSelect('citizen.workplace', 'citizen_workplace')
      .leftJoinAndSelect('app.transfer', 'transfer')
      .leftJoinAndSelect('app.application_status', 'application_status')
      .leftJoinAndSelect('app.rejection_reason', 'rejection_reason')
      .leftJoinAndSelect('app.decision_type', 'decision_type')
      .leftJoinAndSelect('app.damages', 'damages')
      .leftJoinAndSelect('app.custom_fields', 'custom_fields')
      .leftJoinAndSelect('custom_fields.transfer', 'cf_transfer')
      .where('app.is_deleted = false')
      .andWhere('COALESCE(app.date, app.created_at) >= :yearStart', { yearStart })
      .andWhere('COALESCE(app.date, app.created_at) <= :dayEnd', { dayEnd });

    if (allowedDistrictIds !== null) {
      if (allowedDistrictIds.length === 0) {
        appQb.andWhere('1 = 0');
      } else {
        appQb.andWhere('app.district_id IN (:...allowedDistrictIds)', { allowedDistrictIds });
      }
    }

    if (dto?.districtId?.trim()) {
      appQb.andWhere('app.district_id = :reqDistrictId', { reqDistrictId: dto.districtId.trim() });
    }
    if (dto?.crimeId?.trim()) {
      appQb.andWhere('app.crime_id = :reqCrimeId', { reqCrimeId: dto.crimeId.trim() });
    }

    const applications = await appQb.getMany();

    const dbDistricts = await this.districtRepo.find();
    const districtMapByName = new Map<string, District>();
    for (const d of dbDistricts) {
      if (d.name) {
        districtMapByName.set(d.name.toLowerCase().trim(), d);
      }
    }

    // Telefon raqamlar bo'yicha takroriylikni aniqlash
    const phoneCounts = new Map<string, number>();
    for (const app of applications) {
      const phone = app.citizen?.phone_number;
      if (phone) {
        phoneCounts.set(phone, (phoneCounts.get(phone) || 0) + 1);
      }
    }

    // 17 ta tuman bo'yicha hisoblagichlarni tayyorlaymiz
    const rowsMap = new Map<string, OperationalMatrixRow>();
    QASHQADARYO_ORDERED_DISTRICTS.forEach((name, idx) => {
      const matchedDb = districtMapByName.get(name.toLowerCase().trim());
      rowsMap.set(name, {
        index: idx + 1,
        district_name: name,
        district_id: matchedDb?.id || null,
        daily_total: 0,
        daily_fraud: 0,
        daily_theft: 0,
        daily_insult: 0,
        daily_photo_distribution: 0,
        daily_mistake_transfer: 0,
        daily_other: 0,
        m168_month: 0,
        m168_year: 0,
        m169_month: 0,
        m169_year: 0,
        other_month: 0,
        other_year: 0,
        month_total: 0,
        year_total: 0,
        total_168_169: 0,
        repeated_count: 0,
        search_fund: 0,
        card_blocked: 0,
        sanction_taken: 0,
        in_progress_total: 0,
        in_progress_initiate: 0,
        in_progress_other: 0,
        rejected_total: 0,
        rejected_deceived: 0,
        rejected_credit: 0,
        rejected_photo: 0,
        rejected_insult: 0,
        rejected_money: 0,
        rejected_other: 0,
        initiated_total: 0,
        other_crime_case: 0,
        combined_case: 0,
        transferred_territory: 0,
      });
    });

    // Arizalarni taqsimlaymiz
    const filteredApps: Application[] = [];
    for (const app of applications) {
      if (!this.matchesReportFiltersInMemory(app, dto)) continue;
      filteredApps.push(app);
      const appDate = new Date(app.date || app.created_at);
      const isDaily = appDate >= dayStart && appDate <= dayEnd;
      const isMonthly = appDate >= monthStart && appDate <= dayEnd;
      const isYearly = appDate >= yearStart && appDate <= dayEnd;

      // Tumanni aniqlash (noma'lum tumanlarni Qarshi sh. ga qo'shib yubormaymiz!)
      let distName = app.district?.name?.trim();
      if (!distName || !rowsMap.has(distName)) {
        const found = distName
          ? QASHQADARYO_ORDERED_DISTRICTS.find(
              (d) =>
                d.toLowerCase() === distName!.toLowerCase() ||
                d.toLowerCase().includes(distName!.toLowerCase()),
            )
          : undefined;
        distName = found || distName || "Hududi ko'rsatilmagan";
        if (!rowsMap.has(distName)) {
          rowsMap.set(distName, {
            index: rowsMap.size + 1,
            district_name: distName,
            district_id: app.district_id || null,
            daily_total: 0,
            daily_fraud: 0,
            daily_theft: 0,
            daily_insult: 0,
            daily_photo_distribution: 0,
            daily_mistake_transfer: 0,
            daily_other: 0,
            m168_month: 0,
            m168_year: 0,
            m169_month: 0,
            m169_year: 0,
            other_month: 0,
            other_year: 0,
            month_total: 0,
            year_total: 0,
            total_168_169: 0,
            repeated_count: 0,
            search_fund: 0,
            card_blocked: 0,
            sanction_taken: 0,
            in_progress_total: 0,
            in_progress_initiate: 0,
            in_progress_other: 0,
            rejected_total: 0,
            rejected_deceived: 0,
            rejected_credit: 0,
            rejected_photo: 0,
            rejected_insult: 0,
            rejected_money: 0,
            rejected_other: 0,
            initiated_total: 0,
            other_crime_case: 0,
            combined_case: 0,
            transferred_territory: 0,
          });
        }
      }

      const row = rowsMap.get(distName)!;
      if (!row.district_id && (app.district_id || app.district?.id)) {
        row.district_id = app.district_id || app.district?.id || null;
      }
      const crimeName = (app.crime?.article || app.crime?.title || '').toLowerCase();
      const status = (app.application_status?.code || app.status || '').toUpperCase();
      const statusCategory = String(app.application_status?.category || '').toUpperCase();

      const isFraud = crimeName.includes('firib') || crimeName.includes('168');
      const isTheft =
        crimeName.includes('o‘g‘ri') ||
        crimeName.includes("o'g'ri") ||
        crimeName.includes('ўғри') ||
        crimeName.includes('169');
      const isInsult = crimeName.includes('haqorat') || crimeName.includes('ҳақорат');
      const isPhoto = crimeName.includes('rasm') || crimeName.includes('расм');
      const isMistake = crimeName.includes('adash') || crimeName.includes('адаш');

      // 1. Kunlik ko'rsatkichlar
      if (isDaily) {
        row.daily_total++;
        if (isFraud) row.daily_fraud++;
        else if (isTheft) row.daily_theft++;
        else if (isInsult) row.daily_insult++;
        else if (isPhoto) row.daily_photo_distribution++;
        else if (isMistake) row.daily_mistake_transfer++;
        else row.daily_other++;
      }

      // 2. Moddalar dinamikasi
      if (isMonthly) {
        row.month_total++;
        if (isFraud) row.m168_month++;
        else if (isTheft) row.m169_month++;
        else row.other_month++;
      }

      if (isYearly) {
        row.year_total++;
        if (isFraud) {
          row.m168_year++;
          row.total_168_169++;
        } else if (isTheft) {
          row.m169_year++;
          row.total_168_169++;
        } else {
          row.other_year++;
        }

        // Takroriy murojaatlar
        if (app.citizen?.phone_number && (phoneCounts.get(app.citizen.phone_number) || 0) > 1) {
          row.repeated_count++;
        }

        // Tezkor choralar
        if (app.suspect_tree && (app.suspect_tree as unknown[]).length > 0) {
          row.search_fund++;
        }
        const notesLower = (app.officer_notes || '').toLowerCase();
        const descLower = (app.description || '').toLowerCase();
        const transferStatusUpper = String(app.transfer?.status || '').toUpperCase();
        if (
          transferStatusUpper === 'MUZLATILGAN' ||
          notesLower.includes('card block') ||
          notesLower.includes('karta blok') ||
          notesLower.includes('bloklan') ||
          notesLower.includes('muzlat')
        ) {
          row.card_blocked++;
        }
        if (descLower.includes('sanksiya') || notesLower.includes('sanksiya')) {
          row.sanction_taken++;
        }

        // Statuslar va natijalar (application_status.category + rejection_reason + decision_type asosida)
        const decisionText = (
          app.decision_type?.name ||
          app.decision_note ||
          app.officer_notes ||
          ''
        ).toLowerCase();
        const rejectionText = (
          app.rejection_reason?.name ||
          app.decision_note ||
          app.officer_notes ||
          app.description ||
          ''
        ).toLowerCase();

        if (
          status === 'YANGI' ||
          status === 'JARAYONDA' ||
          status.includes('JARAYON') ||
          statusCategory === 'OPEN' ||
          statusCategory === 'NEW' ||
          statusCategory === 'IN_PROGRESS' ||
          statusCategory === 'EXTENDED'
        ) {
          row.in_progress_total++;
          if (
            notesLower.includes("qo'zg'atiladi") ||
            notesLower.includes('qo‘zg‘atiladi') ||
            notesLower.includes('қўзғатилади')
          ) {
            row.in_progress_initiate++;
          } else {
            row.in_progress_other++;
          }
        } else if (
          status === 'RAD_ETILDI' ||
          status.includes('RAD') ||
          Boolean(app.rejection_reason_id)
        ) {
          row.rejected_total++;
          if (rejectionText.includes('kredit') || rejectionText.includes('кредит'))
            row.rejected_credit++;
          else if (rejectionText.includes('rasm') || rejectionText.includes('расм'))
            row.rejected_photo++;
          else if (rejectionText.includes('haqorat') || rejectionText.includes('ҳақорат'))
            row.rejected_insult++;
          else if (
            rejectionText.includes('pul') ||
            rejectionText.includes('пул') ||
            rejectionText.includes('kart')
          )
            row.rejected_money++;
          else if (rejectionText.includes('aldangan') || rejectionText.includes('алданган'))
            row.rejected_deceived++;
          else row.rejected_other++;
        } else if (
          status === 'HAL_QILINDI' ||
          status.includes('HAL') ||
          status.includes('J/I') ||
          status.includes('JI_') ||
          decisionText.includes("qo'zg'at") ||
          decisionText.includes('қўзғат')
        ) {
          row.initiated_total++;
        } else {
          // Boshqa yakuniy qarorlar
          if (decisionText.includes('birlashtir') || decisionText.includes('бирлаштир')) {
            row.combined_case++;
          } else if (
            decisionText.includes('hudud') ||
            decisionText.includes('юборилган') ||
            decisionText.includes('yuborilgan')
          ) {
            row.transferred_territory++;
          } else {
            row.other_crime_case++;
          }
        }
      }
    }

    const rows = Array.from(rowsMap.values()).filter(
      (r) => !dto?.districtId?.trim() || r.district_id === dto.districtId.trim(),
    );

    // JAMI hisoblagichi
    const total: OperationalMatrixRow = {
      index: 0,
      district_name: 'ЖАМИ',
      district_id: null,
      daily_total: 0,
      daily_fraud: 0,
      daily_theft: 0,
      daily_insult: 0,
      daily_photo_distribution: 0,
      daily_mistake_transfer: 0,
      daily_other: 0,
      m168_month: 0,
      m168_year: 0,
      m169_month: 0,
      m169_year: 0,
      other_month: 0,
      other_year: 0,
      month_total: 0,
      year_total: 0,
      total_168_169: 0,
      repeated_count: 0,
      search_fund: 0,
      card_blocked: 0,
      sanction_taken: 0,
      in_progress_total: 0,
      in_progress_initiate: 0,
      in_progress_other: 0,
      rejected_total: 0,
      rejected_deceived: 0,
      rejected_credit: 0,
      rejected_photo: 0,
      rejected_insult: 0,
      rejected_money: 0,
      rejected_other: 0,
      initiated_total: 0,
      other_crime_case: 0,
      combined_case: 0,
      transferred_territory: 0,
    };

    for (const r of rows) {
      total.daily_total += r.daily_total;
      total.daily_fraud += r.daily_fraud;
      total.daily_theft += r.daily_theft;
      total.daily_insult += r.daily_insult;
      total.daily_photo_distribution += r.daily_photo_distribution;
      total.daily_mistake_transfer += r.daily_mistake_transfer;
      total.daily_other += r.daily_other;
      total.m168_month += r.m168_month;
      total.m168_year += r.m168_year;
      total.m169_month += r.m169_month;
      total.m169_year += r.m169_year;
      total.other_month += r.other_month;
      total.other_year += r.other_year;
      total.month_total += r.month_total;
      total.year_total += r.year_total;
      total.total_168_169 += r.total_168_169;
      total.repeated_count += r.repeated_count;
      total.search_fund += r.search_fund;
      total.card_blocked += r.card_blocked;
      total.sanction_taken += r.sanction_taken;
      total.in_progress_total += r.in_progress_total;
      total.in_progress_initiate += r.in_progress_initiate;
      total.in_progress_other += r.in_progress_other;
      total.rejected_total += r.rejected_total;
      total.rejected_deceived += r.rejected_deceived;
      total.rejected_credit += r.rejected_credit;
      total.rejected_photo += r.rejected_photo;
      total.rejected_insult += r.rejected_insult;
      total.rejected_money += r.rejected_money;
      total.rejected_other += r.rejected_other;
      total.initiated_total += r.initiated_total;
      total.other_crime_case += r.other_crime_case;
      total.combined_case += r.combined_case;
      total.transferred_territory += r.transferred_territory;
    }

    return {
      date: targetDateStr,
      rows,
      total,
      filteredApps,
      dayStart,
      dayEnd,
      monthStart,
    };
  }

  // =========================================================================
  // 2. SOHAVIY XIZMATLAR VA YO'NALISHLAR KESIMI (DEPARTMENT SERVICES)
  // =========================================================================
  async getDepartmentServices(
    dto?: DepartmentServicesQueryDto,
    currentUser?: JwtAccessPayload,
  ): Promise<{
    date: string;
    rows: DepartmentServicesRow[];
    total: DepartmentServicesRow;
  }> {
    const res = await this.getDepartmentServicesInternal(dto, currentUser);
    return {
      date: res.date,
      rows: res.rows,
      total: res.total,
    };
  }

  private async getDepartmentServicesInternal(
    dto?: DepartmentServicesQueryDto,
    currentUser?: JwtAccessPayload,
  ): Promise<{
    date: string;
    rows: DepartmentServicesRow[];
    total: DepartmentServicesRow;
    filteredApps: Application[];
    dayStart: Date;
    dayEnd: Date;
  }> {
    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    const parsedTarget = dto?.date ? new Date(dto.date) : new Date();
    const targetDate = Number.isNaN(parsedTarget.getTime()) ? new Date() : parsedTarget;
    const targetDateStr = targetDate.toISOString().substring(0, 10);

    const dayStart = new Date(
      targetDate.getFullYear(),
      targetDate.getMonth(),
      targetDate.getDate(),
      0,
      0,
      0,
      0,
    );
    const dayEnd = new Date(
      targetDate.getFullYear(),
      targetDate.getMonth(),
      targetDate.getDate(),
      23,
      59,
      59,
      999,
    );

    const parsedPeriodStart = dto?.startDate ? new Date(dto.startDate) : null;
    const periodStart =
      parsedPeriodStart && !Number.isNaN(parsedPeriodStart.getTime())
        ? parsedPeriodStart
        : new Date(targetDate.getFullYear(), targetDate.getMonth(), 1, 0, 0, 0, 0);
    let periodEnd = dayEnd;
    if (dto?.endDate) {
      const parsedPeriodEnd = new Date(dto.endDate);
      if (!Number.isNaN(parsedPeriodEnd.getTime())) {
        parsedPeriodEnd.setHours(23, 59, 59, 999);
        periodEnd = parsedPeriodEnd;
      }
    }

    const deptQb = this.applicationRepo
      .createQueryBuilder('app')
      .leftJoinAndSelect('app.district', 'district')
      .leftJoinAndSelect('app.crime', 'crime')
      .leftJoinAndSelect('app.citizen', 'citizen')
      .leftJoinAndSelect('app.workplace', 'workplace')
      .leftJoinAndSelect('citizen.occupation_category', 'occ_category')
      .leftJoinAndSelect('citizen.occupation', 'occupation')
      .leftJoinAndSelect('citizen.workplace', 'citizen_workplace')
      .leftJoinAndSelect('app.department_service', 'department_service')
      .leftJoinAndSelect('app.application_status', 'application_status')
      .leftJoinAndSelect('app.decision_type', 'decision_type')
      .leftJoinAndSelect('app.transfer', 'transfer')
      .leftJoinAndSelect('app.damages', 'damages')
      .leftJoinAndSelect('app.custom_fields', 'custom_fields')
      .leftJoinAndSelect('custom_fields.transfer', 'cf_transfer')
      .where('app.is_deleted = false')
      .andWhere('COALESCE(app.date, app.created_at) >= :periodStart', { periodStart })
      .andWhere('COALESCE(app.date, app.created_at) <= :periodEnd', { periodEnd });

    if (allowedDistrictIds !== null) {
      if (allowedDistrictIds.length === 0) {
        deptQb.andWhere('1 = 0');
      } else {
        deptQb.andWhere('app.district_id IN (:...allowedDistrictIds)', { allowedDistrictIds });
      }
    }
    if (dto?.districtId?.trim()) {
      deptQb.andWhere('app.district_id = :deptDistrictId', {
        deptDistrictId: dto.districtId.trim(),
      });
    }
    if (dto?.crimeId?.trim()) {
      deptQb.andWhere('app.crime_id = :deptCrimeId', { deptCrimeId: dto.crimeId.trim() });
    }

    const applications = await deptQb.getMany();

    const dbDistricts = await this.districtRepo.find();
    const districtMapByName = new Map<string, District>();
    for (const d of dbDistricts) {
      if (d.name) {
        districtMapByName.set(d.name.toLowerCase().trim(), d);
      }
    }

    const rowsMap = new Map<string, DepartmentServicesRow>();
    QASHQADARYO_ORDERED_DISTRICTS.forEach((name, idx) => {
      const matchedDb = districtMapByName.get(name.toLowerCase().trim());
      rowsMap.set(name, {
        index: idx + 1,
        district_name: name,
        district_id: matchedDb?.id || null,
        organized_crime: { daily: 0, period: 0 },
        criminal_investigation: { daily: 0, period: 0 },
        cyber_security: { daily: 0, period: 0 },
        crime_prevention: { daily: 0, period: 0 },
        traffic_safety: { daily: 0, period: 0 },
        public_order: { daily: 0, period: 0 },
        probation: { daily: 0, period: 0 },
        spiritual_educational: { daily: 0, period: 0 },
        total: { daily: 0, period: 0 },
      });
    });

    const filteredApps: Application[] = [];
    for (const app of applications) {
      if (!this.matchesReportFiltersInMemory(app, dto)) continue;
      filteredApps.push(app);
      const appDate = new Date(app.date || app.created_at);
      const isDaily = appDate >= dayStart && appDate <= dayEnd;

      let distName = app.district?.name?.trim();
      if (!distName || !rowsMap.has(distName)) {
        const found = distName
          ? QASHQADARYO_ORDERED_DISTRICTS.find(
              (d) =>
                d.toLowerCase() === distName!.toLowerCase() ||
                d.toLowerCase().includes(distName!.toLowerCase()),
            )
          : undefined;
        distName = found || distName || "Hududi ko'rsatilmagan";
        if (!rowsMap.has(distName)) {
          rowsMap.set(distName, {
            index: rowsMap.size + 1,
            district_name: distName,
            district_id: app.district_id || null,
            organized_crime: { daily: 0, period: 0 },
            criminal_investigation: { daily: 0, period: 0 },
            cyber_security: { daily: 0, period: 0 },
            crime_prevention: { daily: 0, period: 0 },
            traffic_safety: { daily: 0, period: 0 },
            public_order: { daily: 0, period: 0 },
            probation: { daily: 0, period: 0 },
            spiritual_educational: { daily: 0, period: 0 },
            total: { daily: 0, period: 0 },
          });
        }
      }

      const row = rowsMap.get(distName)!;
      if (!row.district_id && (app.district_id || app.district?.id)) {
        row.district_id = app.district_id || app.district?.id || null;
      }
      const deptCode = (
        app.department_service?.short_name ||
        app.department_service?.name ||
        ''
      ).toLowerCase();
      const crimeName = (app.crime?.article || app.crime?.title || '').toLowerCase();

      // Xizmatlarga taqsimlash: avval real department_service bo'yicha, aks holda jinoyat moddasi bo'yicha
      let service: keyof Omit<
        DepartmentServicesRow,
        'index' | 'district_name' | 'district_id' | 'total'
      > = 'cyber_security';

      if (deptCode) {
        if (deptCode.includes('uyokk') || deptCode.includes('uyush') || deptCode.includes('уюш')) {
          service = 'organized_crime';
        } else if (
          deptCode.includes('jqk') ||
          deptCode.includes('jqx') ||
          deptCode.includes('qidiruv') ||
          deptCode.includes('қидирув')
        ) {
          service = 'criminal_investigation';
        } else if (
          deptCode.includes('kiber') ||
          deptCode.includes('atsj') ||
          deptCode.includes('кибер') ||
          deptCode.includes('cyber')
        ) {
          service = 'cyber_security';
        } else if (
          deptCode.includes('yhx') ||
          deptCode.includes('yhxx') ||
          deptCode.includes("yo'l") ||
          deptCode.includes('yo‘l') ||
          deptCode.includes('yoʻl') ||
          deptCode.includes('yul') ||
          deptCode.includes('йўл')
        ) {
          service = 'traffic_safety';
        } else if (
          deptCode.includes('jts') ||
          deptCode.includes('jamoat') ||
          deptCode.includes('жамоат')
        ) {
          service = 'public_order';
        } else if (deptCode.includes('prob') || deptCode.includes('проб')) {
          service = 'probation';
        } else if (
          deptCode.includes('mmix') ||
          deptCode.includes("ma'nav") ||
          deptCode.includes('ma‘nav') ||
          deptCode.includes('maʻnav') ||
          deptCode.includes('manav') ||
          deptCode.includes('маънав')
        ) {
          service = 'spiritual_educational';
        } else if (
          deptCode.includes('hqpx') ||
          deptCode.includes('prof') ||
          deptCode.includes('проф')
        ) {
          service = 'crime_prevention';
        } else {
          service = 'cyber_security';
        }
      } else if (
        crimeName.includes('firib') ||
        crimeName.includes('karta') ||
        crimeName.includes('kiber')
      ) {
        service = 'cyber_security';
      } else if (
        crimeName.includes("o'g'ri") ||
        crimeName.includes('o‘g‘ri') ||
        crimeName.includes('ўғри')
      ) {
        service = 'criminal_investigation';
      } else if (crimeName.includes('uyush') || crimeName.includes('guruh')) {
        service = 'organized_crime';
      } else if (
        crimeName.includes('yo‘l') ||
        crimeName.includes("yo'l") ||
        crimeName.includes('avto')
      ) {
        service = 'traffic_safety';
      } else if (crimeName.includes('jamoat') || crimeName.includes('bezori')) {
        service = 'public_order';
      } else if (crimeName.includes('nazorat') || crimeName.includes('probatsiya')) {
        service = 'probation';
      } else {
        service = 'crime_prevention';
      }

      row[service].period++;
      row.total.period++;

      if (isDaily) {
        row[service].daily++;
        row.total.daily++;
      }
    }

    const rows = Array.from(rowsMap.values()).filter(
      (r) => !dto?.districtId?.trim() || r.district_id === dto.districtId.trim(),
    );

    const total: DepartmentServicesRow = {
      index: 0,
      district_name: 'ЖАМИ',
      district_id: null,
      organized_crime: { daily: 0, period: 0 },
      criminal_investigation: { daily: 0, period: 0 },
      cyber_security: { daily: 0, period: 0 },
      crime_prevention: { daily: 0, period: 0 },
      traffic_safety: { daily: 0, period: 0 },
      public_order: { daily: 0, period: 0 },
      probation: { daily: 0, period: 0 },
      spiritual_educational: { daily: 0, period: 0 },
      total: { daily: 0, period: 0 },
    };

    for (const r of rows) {
      total.organized_crime.daily += r.organized_crime.daily;
      total.organized_crime.period += r.organized_crime.period;
      total.criminal_investigation.daily += r.criminal_investigation.daily;
      total.criminal_investigation.period += r.criminal_investigation.period;
      total.cyber_security.daily += r.cyber_security.daily;
      total.cyber_security.period += r.cyber_security.period;
      total.crime_prevention.daily += r.crime_prevention.daily;
      total.crime_prevention.period += r.crime_prevention.period;
      total.traffic_safety.daily += r.traffic_safety.daily;
      total.traffic_safety.period += r.traffic_safety.period;
      total.public_order.daily += r.public_order.daily;
      total.public_order.period += r.public_order.period;
      total.probation.daily += r.probation.daily;
      total.probation.period += r.probation.period;
      total.spiritual_educational.daily += r.spiritual_educational.daily;
      total.spiritual_educational.period += r.spiritual_educational.period;
      total.total.daily += r.total.daily;
      total.total.period += r.total.period;
    }

    return {
      date: targetDateStr,
      rows,
      total,
      filteredApps,
      dayStart,
      dayEnd,
    };
  }

  // =========================================================================
  // 3. BATAFSIL ANALITIK REESTR / JURNAL (REGISTRY REPORT)
  // =========================================================================
  async getRegistryReport(
    dto: RegistryReportQueryDto,
    currentUser?: JwtAccessPayload,
    maxAllowedLimit = 500,
  ): Promise<{
    items: RegistryReportItem[];
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  }> {
    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    const page = Math.max(1, dto.page || 1);
    const limit = Math.min(Math.max(dto.limit || 50, 1), maxAllowedLimit);
    const skip = (page - 1) * limit;

    const qb = this.applicationRepo
      .createQueryBuilder('app')
      .leftJoinAndSelect('app.citizen', 'citizen')
      .leftJoinAndSelect('app.workplace', 'workplace')
      .leftJoinAndSelect('citizen.occupation_category', 'occ_category')
      .leftJoinAndSelect('citizen.occupation', 'occupation')
      .leftJoinAndSelect('citizen.workplace', 'citizen_workplace')
      .leftJoinAndSelect('app.district', 'district')
      .leftJoinAndSelect('app.crime', 'crime')
      .leftJoinAndSelect('app.crime_method', 'crime_method')
      .leftJoinAndSelect('app.application_status', 'application_status')
      .leftJoinAndSelect('app.source', 'source')
      .leftJoinAndSelect('app.awareness_status', 'awareness_status')
      .leftJoinAndSelect('app.created_by', 'created_by')
      .leftJoinAndSelect('app.card', 'card')
      .leftJoinAndSelect('card.bank', 'card_bank')
      .leftJoinAndSelect('app.transfer', 'transfer')
      .leftJoinAndSelect('transfer.payment_provider', 'payment_provider')
      .leftJoinAndSelect('transfer.sender_card', 'sender_card')
      .leftJoinAndSelect('sender_card.bank', 'sender_bank')
      .leftJoinAndSelect('app.damages', 'damages')
      .leftJoinAndSelect('app.custom_fields', 'custom_fields')
      .leftJoinAndSelect('custom_fields.citizen', 'cf_citizen')
      .leftJoinAndSelect('custom_fields.card', 'cf_card')
      .leftJoinAndSelect('custom_fields.transfer', 'cf_transfer')
      .where('app.is_deleted = false');

    if (allowedDistrictIds !== null) {
      if (allowedDistrictIds.length === 0) {
        qb.andWhere('1 = 0');
      } else {
        qb.andWhere('app.district_id IN (:...allowedDistrictIds)', { allowedDistrictIds });
      }
    }

    if (dto.search?.trim()) {
      const s = `%${escapeLikePattern(dto.search.trim())}%`;
      const sNorm = buildDualScriptLikeParam(dto.search.trim());
      qb.andWhere(
        `(app.application_number ILIKE :s OR ${sqlDualScriptLike('app.application_number', 'sNorm')} OR app.description ILIKE :s OR ${sqlDualScriptLike('app.description', 'sNorm')} OR citizen.full_name ILIKE :s OR ${sqlDualScriptLike('citizen.full_name', 'sNorm')} OR citizen.phone_number ILIKE :s)`,
        { s, sNorm },
      );
    }

    if (dto.applicationNumber?.trim()) {
      qb.andWhere(
        `(app.application_number ILIKE :regAppNum OR ${sqlDualScriptLike('app.application_number', 'regAppNumNorm')})`,
        {
          regAppNum: `%${escapeLikePattern(dto.applicationNumber.trim())}%`,
          regAppNumNorm: buildDualScriptLikeParam(dto.applicationNumber.trim()),
        },
      );
    }

    if (dto.citizenName?.trim()) {
      qb.andWhere(
        `(citizen.full_name ILIKE :regCitName OR ${sqlDualScriptLike('citizen.full_name', 'regCitNameNorm')})`,
        {
          regCitName: `%${escapeLikePattern(dto.citizenName.trim())}%`,
          regCitNameNorm: buildDualScriptLikeParam(dto.citizenName.trim()),
        },
      );
    }

    if (dto.cardNumber?.trim()) {
      const cardDigits = dto.cardNumber.replace(/\D/g, '') || dto.cardNumber.trim();
      const regCardQ = `%${escapeLikePattern(cardDigits)}%`;
      qb.andWhere(
        `(
          card.card_number ILIKE :regCardQ OR card.masked_number ILIKE :regCardQ
          OR sender_card.card_number ILIKE :regCardQ OR sender_card.masked_number ILIKE :regCardQ
          OR EXISTS (
            SELECT 1 FROM transfers t
            LEFT JOIN cards rc ON rc.id = t.receiver_card_id
            WHERE (t.id = app.transfer_id OR t.application_id = app.id)
              AND (rc.card_number ILIKE :regCardQ OR rc.masked_number ILIKE :regCardQ)
          )
        )`,
        { regCardQ },
      );
    }

    if (dto.phoneNumber?.trim()) {
      const phoneDigits = dto.phoneNumber.replace(/\D/g, '') || dto.phoneNumber.trim();
      const regPhoneQ = `%${escapeLikePattern(phoneDigits)}%`;
      qb.andWhere(
        `(
          citizen.phone_number ILIKE :regPhoneQ
          OR CAST(app.suspect_tree AS text) ILIKE :regPhoneQ
        )`,
        { regPhoneQ },
      );
    }

    if (dto.description?.trim()) {
      qb.andWhere(
        `(app.description ILIKE :regDesc OR ${sqlDualScriptLike('app.description', 'regDescNorm')} OR app.officer_notes ILIKE :regDesc OR ${sqlDualScriptLike('app.officer_notes', 'regDescNorm')})`,
        {
          regDesc: `%${escapeLikePattern(dto.description.trim())}%`,
          regDescNorm: buildDualScriptLikeParam(dto.description.trim()),
        },
      );
    }

    if (dto.districtId) {
      qb.andWhere('app.district_id = :dId', { dId: dto.districtId });
    }

    if (dto.crimeId) {
      qb.andWhere('app.crime_id = :cId', { cId: dto.crimeId });
    }

    if (dto.crimeMethodId) {
      qb.andWhere('app.crime_method_id = :cmId', { cmId: dto.crimeMethodId });
    }

    if (dto.status?.trim()) {
      const st = dto.status.trim().toUpperCase();
      if (st === 'REJECTED') {
        qb.andWhere("UPPER(COALESCE(application_status.code, app.status, '')) LIKE '%RAD%'");
      } else if (st === 'RESOLVED') {
        qb.andWhere(
          `(
            UPPER(COALESCE(application_status.code, app.status, '')) LIKE '%HAL%'
            OR UPPER(COALESCE(application_status.code, app.status, '')) LIKE '%JI_%'
            OR UPPER(COALESCE(application_status.category, '')) = 'CLOSED'
          ) AND UPPER(COALESCE(application_status.code, app.status, '')) NOT LIKE '%RAD%'`,
        );
      } else if (st === 'NEW') {
        qb.andWhere(
          `(
            UPPER(COALESCE(application_status.category, '')) IN ('OPEN', 'NEW')
            OR UPPER(COALESCE(application_status.code, app.status, '')) = 'YANGI'
          )
          AND UPPER(COALESCE(application_status.code, app.status, '')) NOT LIKE '%RAD%'
          AND UPPER(COALESCE(application_status.code, app.status, '')) NOT LIKE '%HAL%'`,
        );
      } else if (st === 'IN_PROGRESS') {
        qb.andWhere(
          `UPPER(COALESCE(application_status.code, app.status, '')) NOT LIKE '%RAD%'
          AND UPPER(COALESCE(application_status.code, app.status, '')) NOT LIKE '%HAL%'
          AND UPPER(COALESCE(application_status.code, app.status, '')) NOT LIKE '%JI_%'
          AND UPPER(COALESCE(application_status.category, '')) != 'CLOSED'
          AND UPPER(COALESCE(application_status.category, '')) NOT IN ('OPEN', 'NEW')
          AND UPPER(COALESCE(application_status.code, app.status, '')) != 'YANGI'`,
        );
      } else {
        const rawStatus = dto.status.trim();
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          rawStatus,
        );
        if (isUuid) {
          qb.andWhere('app.status_id = :exactStatusId', { exactStatusId: rawStatus });
        } else {
          qb.andWhere("UPPER(COALESCE(application_status.code, app.status, '')) = :exactStatus", {
            exactStatus: st,
          });
        }
      }
    }

    const ccFlag = parseOptionalBooleanFlag(dto.hasCriminalCase);
    if (ccFlag === 'true' || ccFlag === 'false') {
      const criminalCaseCondition = `(
        app.criminal_case_id IS NOT NULL
        OR UPPER(COALESCE(application_status.code, app.status, '')) IN ('JINOYAT_ISHI', 'JINOYAT_ISHI_QOZGATILDI')
        OR UPPER(COALESCE(application_status.code, app.status, '')) LIKE '%JI_%'
        OR (
          UPPER(COALESCE(application_status.code, app.status, '')) LIKE '%JINOYAT%'
          AND UPPER(COALESCE(application_status.code, app.status, '')) NOT LIKE '%RAD%'
        )
        OR EXISTS (
          SELECT 1 FROM decision_types dt
          WHERE dt.id = app.decision_type_id
            AND (LOWER(dt.name) LIKE '%jinoyat%' OR LOWER(dt.name) LIKE '%j/i%')
            AND LOWER(dt.name) NOT LIKE '%rad%'
        )
      )`;
      qb.andWhere(ccFlag === 'true' ? criminalCaseCondition : `NOT ${criminalCaseCondition}`);
    }

    const minAmt = parseOptionalReportNumber(dto.minAmount);
    const maxAmt = parseOptionalReportNumber(dto.maxAmount);
    if (minAmt !== undefined || maxAmt !== undefined) {
      const lossSubquery = `(CASE WHEN app.repeat_type = 'DUPLICATE' THEN 0 ELSE ((SELECT COALESCE(SUM(t.amount), 0) FROM transfers t WHERE (t.id = app.transfer_id OR t.application_id = app.id) AND COALESCE(t.is_transit, false) = false AND (t.currency IS NULL OR UPPER(t.currency) = 'UZS')) + (SELECT COALESCE(SUM(d.amount), 0) FROM application_damages d WHERE d.application_id = app.id AND (d.currency IS NULL OR UPPER(d.currency) = 'UZS'))) END)`;
      if (minAmt !== undefined) {
        qb.andWhere(`${lossSubquery} >= :minAmount`, { minAmount: minAmt });
      }
      if (maxAmt !== undefined) {
        qb.andWhere(`${lossSubquery} <= :maxAmount`, { maxAmount: maxAmt });
      }
    }

    if (dto.startDate) {
      const parsedStart = new Date(dto.startDate);
      if (!Number.isNaN(parsedStart.getTime())) {
        qb.andWhere('COALESCE(app.date, app.created_at) >= :startDate', {
          startDate: parsedStart,
        });
      }
    }

    if (dto.endDate) {
      const e = new Date(dto.endDate);
      if (!Number.isNaN(e.getTime())) {
        e.setHours(23, 59, 59, 999);
        qb.andWhere('COALESCE(app.date, app.created_at) <= :endDate', { endDate: e });
      }
    }

    qb.orderBy('app.date', 'DESC', 'NULLS LAST').addOrderBy('app.created_at', 'DESC');

    const [applications, total] = await qb.skip(skip).take(limit).getManyAndCount();

    const extraTransfersMap = new Map<string, Transfer[]>();
    const pageAppIds = applications.map((a) => a.id).filter(Boolean);
    if (pageAppIds.length > 0 && this.applicationRepo.manager?.getRepository) {
      const linkedTransfers = await this.applicationRepo.manager.getRepository(Transfer).find({
        where: { application_id: In(pageAppIds) },
        relations: { payment_provider: true, sender_card: { bank: true } },
      });
      for (const tr of linkedTransfers) {
        if (!tr.application_id) continue;
        const arr = extraTransfersMap.get(tr.application_id) || [];
        arr.push(tr);
        extraTransfersMap.set(tr.application_id, arr);
      }
    }

    const items: RegistryReportItem[] = applications.map((app, idx) => {
      const authorName = app.citizen?.full_name?.trim() || '';

      // Karta raqamlarini jamlash
      const cardList: string[] = [];
      const bankList: string[] = [];
      const providerList: string[] = [];

      if (app.card?.card_number) {
        cardList.push(app.card.card_number);
        if (app.card.bank?.name) bankList.push(app.card.bank.name);
      }
      if (app.transfer?.sender_card?.card_number) {
        if (!cardList.includes(app.transfer.sender_card.card_number)) {
          cardList.push(app.transfer.sender_card.card_number);
        }
        if (
          app.transfer.sender_card.bank?.name &&
          !bankList.includes(app.transfer.sender_card.bank.name)
        ) {
          bankList.push(app.transfer.sender_card.bank.name);
        }
      }
      if (app.transfer?.payment_provider?.name) {
        providerList.push(app.transfer.payment_provider.name);
      }

      // Qo'shimcha kartalar
      if (app.custom_fields) {
        for (const cf of app.custom_fields) {
          if (cf.card?.card_number && !cardList.includes(cf.card.card_number)) {
            cardList.push(cf.card.card_number);
          }
        }
      }

      const dateStr = app.date
        ? new Date(app.date).toISOString().substring(0, 10)
        : new Date(app.created_at).toISOString().substring(0, 10);

      const officerName = app.created_by
        ? [app.created_by.last_name, app.created_by.first_name].filter(Boolean).join(' ').trim() ||
          '—'
        : '—';

      const seenTransferIds = new Set<string>();
      let totalRegistryLoss = 0;
      const includeLoss = shouldIncludeInDamageTotal(app.repeat_type);
      const addRegistryTransfer = (tr?: Transfer | null) => {
        if (!tr) return;
        if (tr.id) {
          if (seenTransferIds.has(tr.id)) return;
          seenTransferIds.add(tr.id);
        }
        if (tr.payment_provider?.name && !providerList.includes(tr.payment_provider.name)) {
          providerList.push(tr.payment_provider.name);
        }
        if (tr.sender_card?.card_number && !cardList.includes(tr.sender_card.card_number)) {
          cardList.push(tr.sender_card.card_number);
          if (tr.sender_card.bank?.name && !bankList.includes(tr.sender_card.bank.name)) {
            bankList.push(tr.sender_card.bank.name);
          }
        }
        if (!includeLoss || tr.is_transit) return;
        if (!tr.currency || tr.currency.toUpperCase() === 'UZS') {
          totalRegistryLoss += Number(tr.amount || 0);
        }
      };

      addRegistryTransfer(app.transfer);
      if (app.custom_fields) {
        for (const cf of app.custom_fields) {
          addRegistryTransfer(cf.transfer);
        }
      }
      for (const et of extraTransfersMap.get(app.id) || []) {
        addRegistryTransfer(et);
      }
      if (includeLoss && Array.isArray(app.damages)) {
        for (const dmg of app.damages) {
          if (!dmg.currency || dmg.currency.toUpperCase() === 'UZS') {
            totalRegistryLoss += Number(dmg.amount || 0);
          }
        }
      }

      return {
        index: skip + idx + 1,
        id: app.id,
        source: app.source?.name || '—',
        officer: officerName,
        date: dateStr,
        district: app.district?.name || '—',
        application_number: app.application_number || '—',
        author_name: authorName || '—',
        description: app.description || '—',
        crime_type: app.crime?.article || app.crime?.title || '—',
        loss_amount: totalRegistryLoss,
        crime_method: app.crime_method?.name || '—',
        additional_notes: app.officer_notes || '',
        card_numbers: cardList.join(', ') || '—',
        banks: bankList.join(', ') || '—',
        providers: providerList.join(', ') || '—',
        phone_number: app.citizen?.phone_number || '—',
        birth_date: app.citizen?.birth_date
          ? new Date(app.citizen.birth_date).toISOString().substring(0, 10)
          : '—',
        awareness_status: app.awareness_status?.name || '—',
        occupation_category: app.citizen?.occupation_category?.name || '—',
        occupation: app.citizen?.occupation?.name || '—',
        workplace: app.workplace?.name || app.citizen?.workplace?.name || '—',
        work_position: app.work_position || app.citizen?.work_position || '—',
      };
    });

    return {
      items,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  // =========================================================================
  // 4. EXCEL EXPORT: VILOYAT TEZKOR STATISTIKASI (IMAGE 1 REPLIKATSIYASI)
  // =========================================================================
  async exportOperationalMatrixExcel(
    dto?: OperationalMatrixQueryDto,
    currentUser?: JwtAccessPayload,
  ): Promise<ExcelJS.Workbook> {
    const data = await this.getOperationalMatrixInternal(dto, currentUser);
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'E-cyber';
    workbook.created = new Date();

    const sheet = workbook.addWorksheet('Тезкор_кўрсаткичлар', {
      views: [{ state: 'frozen', xSplit: 2, ySplit: 5 }],
    });

    // Sarlavha (Title) — barcha 36 ustun (A..AJ)
    sheet.mergeCells('A1:AJ1');
    const titleCell = sheet.getCell('A1');
    titleCell.value = `${data.date} КУНИДАГИ КЕЛИБ ТУШГАН МУРОЖААТЛАР БЎЙИЧА ТЕЗКОР ҲИСОБОТ`;
    titleCell.font = { name: 'Calibri', size: 13, bold: true, color: { argb: 'FF0F172A' } };
    titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
    sheet.getRow(1).height = 28;

    // 1-Qavat Header (Merged Groups)
    sheet.mergeCells('A3:A5');
    sheet.getCell('A3').value = '№';

    sheet.mergeCells('B3:B5');
    sheet.getCell('B3').value = 'Шаҳар / туманлар';

    // 1 kunda guruhi
    sheet.mergeCells('C3:I3');
    sheet.getCell('C3').value = '1 кунда, шундан';

    sheet.mergeCells('C4:C5');
    sheet.getCell('C4').value = `${data.date} кунидаги жами`;

    sheet.getCell('D4').value = 'Фирибгарлик';
    sheet.getCell('E4').value = 'Ўғрилик';
    sheet.getCell('F4').value = 'Ҳақорат қилиш';
    sheet.getCell('G4').value = 'Расм тарқатиш';
    sheet.getCell('H4').value = 'Адашиб ташлаган';
    sheet.getCell('I4').value = 'Бошқа';

    // Moddalar kesimida
    sheet.mergeCells('J3:O3');
    sheet.getCell('J3').value = 'Моддалар кесимида динамика';
    sheet.getCell('J4').value = '168-м (Ой)';
    sheet.getCell('K4').value = '168-м (Йил)';
    sheet.getCell('L4').value = '169-м (Ой)';
    sheet.getCell('M4').value = '169-м (Йил)';
    sheet.getCell('N4').value = 'Бошқа (Ой)';
    sheet.getCell('O4').value = 'Бошқа (Йил)';

    // Jami murojaatlar
    sheet.mergeCells('P3:S3');
    sheet.getCell('P3').value = 'Мурожаатлар';
    sheet.getCell('P4').value = 'Ой бошидан жами';
    sheet.getCell('Q4').value = 'Йил бошидан жами';
    sheet.getCell('R4').value = 'Шундан 168/169-м';
    sheet.getCell('S4').value = 'Шундан такрорий';

    // Tezkor tadbirlar
    sheet.mergeCells('T3:V3');
    sheet.getCell('T3').value = 'Тезкор чоралар';
    sheet.getCell('T4').value = 'Қидирув фонди';
    sheet.getCell('U4').value = 'Card Block берилди';
    sheet.getCell('V4').value = 'Санкция олинди';

    // Jarayonda
    sheet.mergeCells('W3:Y3');
    sheet.getCell('W3').value = 'Жараёнда';
    sheet.getCell('W4').value = 'ЖАМИ';
    sheet.getCell('X4').value = 'қўзғатилади';
    sheet.getCell('Y4').value = 'бошқа';

    // Rad etilgan (JPK)
    sheet.mergeCells('Z3:AF3');
    sheet.getCell('Z3').value = 'ЖИ қўзғатиш рад этилган';
    sheet.getCell('Z4').value = 'ЖАМИ';
    sheet.getCell('AA4').value = 'Алданган';
    sheet.getCell('AB4').value = 'Кредит';
    sheet.getCell('AC4').value = 'Расм';
    sheet.getCell('AD4').value = 'Ҳақорат';
    sheet.getCell('AE4').value = 'Пул б-н боғлиқ';
    sheet.getCell('AF4').value = 'Бошқа';

    // Jinoyat ishi qo'zg'atilgan (J/I)
    sheet.mergeCells('AG3:AG5');
    sheet.getCell('AG3').value = 'Ж/И қўзғатилган';

    // Boshqa qarorlar
    sheet.mergeCells('AH3:AJ3');
    sheet.getCell('AH3').value = 'Бошқа';
    sheet.getCell('AH4').value = 'Иш доирасида';
    sheet.getCell('AI4').value = 'Бирлаштирилган';
    sheet.getCell('AJ4').value = 'Ҳудудийлик б-н';

    // 5-qator: Ustunlar raqami (1, 2, 3...)
    const colCount = 36;
    for (let c = 1; c <= colCount; c++) {
      const cell = sheet.getRow(5).getCell(c);
      if (!cell.value) {
        cell.value = c;
      }
    }

    // Ranglar va stil berish (Header styling)
    const headerRow3 = sheet.getRow(3);
    const headerRow4 = sheet.getRow(4);
    const headerRow5 = sheet.getRow(5);

    headerRow3.height = 22;
    headerRow4.height = 26;
    headerRow5.height = 18;

    [headerRow3, headerRow4, headerRow5].forEach((row) => {
      row.eachCell((cell) => {
        cell.font = { name: 'Calibri', size: 9, bold: true };
        cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        cell.border = {
          top: { style: 'thin', color: { argb: 'FF94A3B8' } },
          left: { style: 'thin', color: { argb: 'FF94A3B8' } },
          bottom: { style: 'thin', color: { argb: 'FF94A3B8' } },
          right: { style: 'thin', color: { argb: 'FF94A3B8' } },
        };
      });
    });

    // Ranglar (Pastel groups matching Image 1):
    // 1 kunda (Pinkish / violet tint: FCE7F3)
    for (let c = 3; c <= 9; c++) {
      sheet.getCell(3, c).fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFFCE7F3' },
      };
      sheet.getCell(4, c).fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFFDF2F8' },
      };
    }
    // Moddalar (Light cyan: E0F2FE)
    for (let c = 10; c <= 15; c++) {
      sheet.getCell(3, c).fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFE0F2FE' },
      };
      sheet.getCell(4, c).fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFF0F9FF' },
      };
    }
    // Jami murojaatlar (Light yellow: FEF9C3)
    for (let c = 16; c <= 19; c++) {
      sheet.getCell(3, c).fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFFEF9C3' },
      };
      sheet.getCell(4, c).fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFFEFCE8' },
      };
    }
    // Jarayonda (Soft orange: FFEDD5)
    for (let c = 23; c <= 25; c++) {
      sheet.getCell(3, c).fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFFFEDD5' },
      };
      sheet.getCell(4, c).fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFFFF7ED' },
      };
    }
    // Rad etilgan (Soft green: DCFCE7)
    for (let c = 26; c <= 32; c++) {
      sheet.getCell(3, c).fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFDCFCE7' },
      };
      sheet.getCell(4, c).fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFF0FDF4' },
      };
    }

    // 17 ta tuman ma'lumotlarini qo'shish
    let currentRowNum = 6;
    for (const r of data.rows) {
      const row = sheet.getRow(currentRowNum);
      row.values = [
        r.index,
        sanitizeExcelValue(r.district_name),
        r.daily_total,
        r.daily_fraud,
        r.daily_theft,
        r.daily_insult,
        r.daily_photo_distribution,
        r.daily_mistake_transfer,
        r.daily_other,
        r.m168_month,
        r.m168_year,
        r.m169_month,
        r.m169_year,
        r.other_month,
        r.other_year,
        r.month_total,
        r.year_total,
        r.total_168_169,
        r.repeated_count,
        r.search_fund,
        r.card_blocked,
        r.sanction_taken,
        r.in_progress_total,
        r.in_progress_initiate,
        r.in_progress_other,
        r.rejected_total,
        r.rejected_deceived,
        r.rejected_credit,
        r.rejected_photo,
        r.rejected_insult,
        r.rejected_money,
        r.rejected_other,
        r.initiated_total,
        r.other_crime_case,
        r.combined_case,
        r.transferred_territory,
      ];

      row.height = 20;
      row.eachCell((cell, colNumber) => {
        cell.font = { name: 'Calibri', size: 10, bold: colNumber === 2 };
        cell.alignment = {
          horizontal: colNumber === 2 ? 'left' : 'center',
          vertical: 'middle',
        };
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        };
      });

      currentRowNum++;
    }

    // Pastki JAMI satri
    const totalRowNum = currentRowNum;
    const totalRow = sheet.getRow(totalRowNum);
    const totalValues: (string | number | { formula: string })[] = ['', 'ЖАМИ'];

    for (let c = 3; c <= colCount; c++) {
      const colLetter = sheet.getColumn(c).letter;
      totalValues.push({ formula: `SUM(${colLetter}6:${colLetter}${totalRowNum - 1})` });
    }
    totalRow.values = totalValues;
    totalRow.height = 24;

    totalRow.eachCell((cell, colNumber) => {
      cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF000000' } };
      cell.alignment = {
        horizontal: colNumber === 2 ? 'left' : 'center',
        vertical: 'middle',
      };
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFFFEDD5' }, // Iliq shaftoli / sarg'ish jami foni
      };
      cell.border = {
        top: { style: 'medium', color: { argb: 'FF475569' } },
        bottom: { style: 'double', color: { argb: 'FF475569' } },
        left: { style: 'thin', color: { argb: 'FF94A3B8' } },
        right: { style: 'thin', color: { argb: 'FF94A3B8' } },
      };
    });

    // Ustun kengliklari
    sheet.getColumn(1).width = 5;
    sheet.getColumn(2).width = 18;
    for (let c = 3; c <= colCount; c++) {
      sheet.getColumn(c).width = 9;
    }

    await this.appendOccupationCategoriesSheet(workbook, {
      title: `${data.date} КУНИДАГИ МУРОЖААТЛАРНИНГ КАСБ ТОИФАЛАРИ КЕСИМИДАГИ ТАҲЛИЛИ`,
      inputs: this.mapApplicationsToOccupationInputs(data.filteredApps),
      dailyRange: { startMs: data.dayStart.getTime(), endMs: data.dayEnd.getTime() },
      secondaryRange: {
        label: 'Ой бошидан',
        startMs: data.monthStart.getTime(),
        endMs: data.dayEnd.getTime(),
      },
      totalLabel: 'Йил бошидан',
      districtFilterName: dto?.districtId?.trim() ? data.rows[0]?.district_name || null : undefined,
    });

    return workbook;
  }

  // =========================================================================
  // 5. EXCEL EXPORT: SOHAVIY XIZMATLAR (IMAGE 3 REPLIKATSIYASI)
  // =========================================================================
  async exportDepartmentServicesExcel(
    dto?: DepartmentServicesQueryDto,
    currentUser?: JwtAccessPayload,
  ): Promise<ExcelJS.Workbook> {
    const data = await this.getDepartmentServicesInternal(dto, currentUser);
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'E-cyber';
    workbook.created = new Date();

    const sheet = workbook.addWorksheet('Соҳавий_хизматлар', {
      views: [{ state: 'frozen', xSplit: 2, ySplit: 4 }],
    });

    sheet.mergeCells('A1:T1');
    const titleCell = sheet.getCell('A1');
    titleCell.value = `СОҲАВИЙ ХИЗМАТЛАР КЎРСАТКИЧЛАРИ ҲИСОБОТИ (${data.date})`;
    titleCell.font = { name: 'Calibri', size: 13, bold: true };
    titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
    sheet.getRow(1).height = 26;

    sheet.mergeCells('A3:A4');
    sheet.getCell('A3').value = '№';
    sheet.mergeCells('B3:B4');
    sheet.getCell('B3').value = 'Туман (шаҳар)';

    const services = [
      'Уюшган жиноятчиликка қарши',
      'Жиноят қидирув хизмати',
      'Киберхавфсизлик (АТСЖКҚБ)',
      'Ҳуқуқбузарликлар профилактикаси',
      'Йўл ҳаракати хавфсизлиги',
      'Жамоат тартибини сақлаш',
      'Пробация хизмати',
      'Маънавий-маърифий ишлар',
      'Жами кўрсаткич',
    ];

    let startCol = 3;
    services.forEach((s) => {
      const endCol = startCol + 1;
      const startLetter = sheet.getColumn(startCol).letter;
      const endLetter = sheet.getColumn(endCol).letter;

      sheet.mergeCells(`${startLetter}3:${endLetter}3`);
      sheet.getCell(`${startLetter}3`).value = s;

      sheet.getCell(`${startLetter}4`).value = 'Бир кунда';
      sheet.getCell(`${endLetter}4`).value = 'Тадбир бошидан';

      startCol += 2;
    });

    const headerRow3 = sheet.getRow(3);
    const headerRow4 = sheet.getRow(4);
    headerRow3.height = 24;
    headerRow4.height = 20;

    [headerRow3, headerRow4].forEach((row) => {
      row.eachCell((cell) => {
        cell.font = { name: 'Calibri', size: 9, bold: true };
        cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
        cell.border = {
          top: { style: 'thin', color: { argb: 'FF94A3B8' } },
          left: { style: 'thin', color: { argb: 'FF94A3B8' } },
          bottom: { style: 'thin', color: { argb: 'FF94A3B8' } },
          right: { style: 'thin', color: { argb: 'FF94A3B8' } },
        };
      });
    });

    let current = 5;
    for (const r of data.rows) {
      const row = sheet.getRow(current);
      row.values = [
        r.index,
        sanitizeExcelValue(r.district_name),
        r.organized_crime.daily,
        r.organized_crime.period,
        r.criminal_investigation.daily,
        r.criminal_investigation.period,
        r.cyber_security.daily,
        r.cyber_security.period,
        r.crime_prevention.daily,
        r.crime_prevention.period,
        r.traffic_safety.daily,
        r.traffic_safety.period,
        r.public_order.daily,
        r.public_order.period,
        r.probation.daily,
        r.probation.period,
        r.spiritual_educational.daily,
        r.spiritual_educational.period,
        r.total.daily,
        r.total.period,
      ];
      row.height = 19;
      row.eachCell((cell, colNumber) => {
        cell.font = { name: 'Calibri', size: 10, bold: colNumber === 2 };
        cell.alignment = {
          horizontal: colNumber === 2 ? 'left' : 'center',
          vertical: 'middle',
        };
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        };
      });
      current++;
    }

    const totalRow = sheet.getRow(current);
    const totalVals: (string | number | { formula: string })[] = ['', 'ЖАМИ'];
    for (let c = 3; c <= 20; c++) {
      const colLetter = sheet.getColumn(c).letter;
      totalVals.push({ formula: `SUM(${colLetter}5:${colLetter}${current - 1})` });
    }
    totalRow.values = totalVals;
    totalRow.height = 24;
    totalRow.eachCell((cell, colNumber) => {
      cell.font = { name: 'Calibri', size: 10, bold: true };
      cell.alignment = { horizontal: colNumber === 2 ? 'left' : 'center', vertical: 'middle' };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
      cell.border = {
        top: { style: 'medium', color: { argb: 'FF475569' } },
        bottom: { style: 'double', color: { argb: 'FF475569' } },
        left: { style: 'thin', color: { argb: 'FF94A3B8' } },
        right: { style: 'thin', color: { argb: 'FF94A3B8' } },
      };
    });

    sheet.getColumn(1).width = 5;
    sheet.getColumn(2).width = 18;
    for (let c = 3; c <= 20; c++) {
      sheet.getColumn(c).width = 12;
    }

    await this.appendOccupationCategoriesSheet(workbook, {
      title: `СОҲАВИЙ ХИЗМАТЛАР ВА КАСБ ТОИФАЛАРИ ТАҲЛИЛИ (${data.date})`,
      inputs: this.mapApplicationsToOccupationInputs(data.filteredApps),
      dailyRange: { startMs: data.dayStart.getTime(), endMs: data.dayEnd.getTime() },
      totalLabel: 'Давр давомида',
      districtFilterName: dto?.districtId?.trim() ? data.rows[0]?.district_name || null : undefined,
    });

    return workbook;
  }

  // =========================================================================
  // 6. EXCEL EXPORT: BATAFSIL REESTR / JURNAL (IMAGE 2 REPLIKATSIYASI)
  // =========================================================================
  async exportRegistryExcel(
    dto: RegistryReportQueryDto,
    currentUser?: JwtAccessPayload,
  ): Promise<ExcelJS.Workbook> {
    const data = await this.getRegistryReport(
      { ...dto, page: 1, limit: 10000 },
      currentUser,
      10000,
    );
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'E-cyber';
    workbook.created = new Date();

    const sheet = workbook.addWorksheet('Мурожаатлар_реестри', {
      views: [{ state: 'frozen', xSplit: 2, ySplit: 2 }],
    });

    sheet.getRow(1).height = 36;
    sheet.getRow(2).height = 18;

    const headers = [
      { text: '№', width: 6, fill: 'FFDCFCE7' },
      { text: 'МУРОЖААТ МАНБАСИ\n(102 тизими / ариза)', width: 16, fill: 'FFDCFCE7' },
      { text: 'Э-материалдаги\nижрочи', width: 20, fill: 'FFDCFCE7' },
      { text: 'Сана', width: 12, fill: 'FFDCFCE7' },
      { text: 'Хабар тушган\nҳудуд', width: 15, fill: 'FFDCFCE7' },
      { text: 'Э-материал\nрақами', width: 16, fill: 'FFDCFCE7' },
      { text: 'Мурожаат муаллифи\n(Ф.И.Ш)', width: 26, fill: 'FFDCFCE7' },
      { text: 'Ҳолатнинг қисқача мазмуни\n(Фабула)', width: 45, fill: 'FFDCFCE7' },
      { text: 'Мурожаат тури\n(модда)', width: 16, fill: 'FFBAE6FD' },
      { text: 'Моддий зарар\nмиқдори (сўм)', width: 18, fill: 'FFBAE6FD' },
      { text: 'Содир этиш\nусули', width: 24, fill: 'FFBAE6FD' },
      { text: 'Қўшимча изоҳ', width: 22, fill: 'FFBAE6FD' },
      { text: 'Жабрланувчи\nкарта рақами', width: 20, fill: 'FFFEF08A' },
      { text: 'Қайси банкка\nтегишли', width: 18, fill: 'FFFEF08A' },
      { text: 'Қайси мобил\nиловадан', width: 16, fill: 'FFFEF08A' },
      { text: 'Аризачининг\nтелефон рақами', width: 18, fill: 'FFBBF7D0' },
      { text: 'Туғилган куни,\nойи, йили', width: 15, fill: 'FFBBF7D0' },
      { text: 'Тарғибот\nҳолати', width: 34, fill: 'FFE0E7FF' },
      { text: 'Касб\nтоифаси', width: 24, fill: 'FFFEF3C7' },
      { text: 'Касб\nтури', width: 24, fill: 'FFFEF3C7' },
      { text: 'Иш жойи /\nташкилот', width: 28, fill: 'FFFEF3C7' },
      { text: 'Лавозими', width: 22, fill: 'FFFEF3C7' },
    ];

    headers.forEach((h, idx) => {
      const colNum = idx + 1;
      const cell1 = sheet.getCell(1, colNum);
      const cell2 = sheet.getCell(2, colNum);

      cell1.value = h.text;
      cell2.value = colNum;

      cell1.font = { name: 'Calibri', size: 9, bold: true };
      cell2.font = { name: 'Calibri', size: 9, bold: true, color: { argb: 'FF64748B' } };

      cell1.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      cell2.alignment = { horizontal: 'center', vertical: 'middle' };

      cell1.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: h.fill } };
      cell2.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };

      [cell1, cell2].forEach((c) => {
        c.border = {
          top: { style: 'thin', color: { argb: 'FF94A3B8' } },
          left: { style: 'thin', color: { argb: 'FF94A3B8' } },
          bottom: { style: 'thin', color: { argb: 'FF94A3B8' } },
          right: { style: 'thin', color: { argb: 'FF94A3B8' } },
        };
      });

      sheet.getColumn(colNum).width = h.width;
    });

    sheet.autoFilter = {
      from: 'A2',
      to: `${sheet.getColumn(headers.length).letter}2`,
    };

    let rowIdx = 3;
    for (const item of data.items) {
      const row = sheet.getRow(rowIdx);
      row.values = [
        item.index,
        sanitizeExcelValue(item.source),
        sanitizeExcelValue(item.officer),
        sanitizeExcelValue(item.date),
        sanitizeExcelValue(item.district),
        sanitizeExcelValue(item.application_number),
        sanitizeExcelValue(item.author_name),
        sanitizeExcelValue(item.description),
        sanitizeExcelValue(item.crime_type),
        item.loss_amount,
        sanitizeExcelValue(item.crime_method),
        sanitizeExcelValue(item.additional_notes),
        sanitizeExcelValue(item.card_numbers),
        sanitizeExcelValue(item.banks),
        sanitizeExcelValue(item.providers),
        sanitizeExcelValue(item.phone_number),
        sanitizeExcelValue(item.birth_date),
        sanitizeExcelValue(item.awareness_status),
        sanitizeExcelValue(item.occupation_category),
        sanitizeExcelValue(item.occupation),
        sanitizeExcelValue(item.workplace),
        sanitizeExcelValue(item.work_position),
      ];

      row.height = 24;
      row.eachCell((cell, colNumber) => {
        cell.font = { name: 'Calibri', size: 9 };
        cell.alignment = {
          vertical: 'middle',
          horizontal:
            colNumber === 10 ? 'right' : [1, 4, 6, 16, 17].includes(colNumber) ? 'center' : 'left',
          wrapText: [8, 11, 12, 13, 19, 20, 21].includes(colNumber),
        };
        if (colNumber === 10 && typeof cell.value === 'number') {
          cell.numFmt = '#,##0 "UZS"';
        }
        if ([6, 13, 16].includes(colNumber)) {
          cell.numFmt = '@';
        }
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        };
      });

      rowIdx++;
    }

    if (rowIdx > 3) {
      const totalRow = sheet.getRow(rowIdx);
      totalRow.getCell(9).value = 'ЖАМИ ЗАРАР:';
      totalRow.getCell(10).value = { formula: `SUM(J3:J${rowIdx - 1})` };
      totalRow.height = 26;
      for (let col = 1; col <= headers.length; col++) {
        const c = totalRow.getCell(col);
        c.font = { name: 'Calibri', size: 10, bold: true };
        c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
        c.border = {
          top: { style: 'thin', color: { argb: 'FF000000' } },
          bottom: { style: 'double', color: { argb: 'FF000000' } },
          left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
        };
      }
      totalRow.getCell(9).alignment = { horizontal: 'right', vertical: 'middle' };
      totalRow.getCell(10).alignment = { horizontal: 'right', vertical: 'middle' };
      totalRow.getCell(10).numFmt = '#,##0 "UZS"';
    }

    const occInputs: OccupationAnalysisInput[] = data.items.map((item) => ({
      districtName: this.resolveDistrictDisplayName(item.district),
      occupationCategory:
        item.occupation_category && item.occupation_category !== '—'
          ? item.occupation_category
          : UNSPECIFIED_OCCUPATION_CATEGORY,
      occupation: item.occupation && item.occupation !== '—' ? item.occupation : '',
      workplace: item.workplace && item.workplace !== '—' ? item.workplace : '',
      lossAmount: item.loss_amount || 0,
    }));

    await this.appendOccupationCategoriesSheet(workbook, {
      title: 'БАТАФСИЛ РЕЕСТР БЎЙИЧА КАСБ ТОИФАЛАРИ ТАҲЛИЛИ',
      inputs: occInputs,
      totalLabel: 'Жами мурожаатлар',
      districtFilterName: dto.districtId?.trim()
        ? data.items[0]
          ? this.resolveDistrictDisplayName(data.items[0].district)
          : null
        : undefined,
    });

    return workbook;
  }
}

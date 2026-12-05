import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as ExcelJS from 'exceljs';
import { In, Repository } from 'typeorm';

import { CrimeGravity } from '../../common/enums/crime-gravity.enum';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { getAllowedDistrictIds } from '../../common/utils/district-scope.util';
import { Crime } from '../applications/crimes/crime.entity';
import { CrimeMethod } from '../applications/crimes/methods/crime-method.entity';
import { DecisionType } from '../applications/decision-types/decision-type.entity';
import { DepartmentService } from '../applications/department-services/department-service.entity';
import { District } from '../applications/districts/district.entity';
import { Neighborhood } from '../applications/neighborhoods/neighborhood.entity';
import { SuspectFieldConfig } from '../applications/suspect-fields/suspect-field-config.entity';
import { User } from '../users/user.entity';
import {
  DC_CARD_STATUS_OPTIONS,
  DC_CLUE_IMPORT_COLUMNS,
  DC_DETENTION_STATUS_LABELS,
  DC_ENTRY_KIND_LABELS,
  DC_EVIDENCE_TYPE_LABELS,
  DC_GENDER_LABELS,
  DC_GRAVITY_LABELS,
  DC_IMPORT_MAX_ROWS,
  DC_IMPORT_TEMPLATE_SIGNATURE,
  DC_MAIN_IMPORT_COLUMNS,
  DC_MEASURE_EVIDENCE_IMPORT_COLUMNS,
  DC_MEASURE_TYPE_LABELS,
  DC_QUALIFICATION_LABELS,
  DC_SHEET_NAMES,
  DC_SUSPECT_IMPORT_COLUMNS,
  DC_SUSPECT_ROLE_LABELS,
  DC_YES_NO_LABELS,
  type DcImportColumnDef,
  type DcImportColumnGroup,
  type DcImportDropdownKey,
} from './detected-crimes-import.types';
import { DetectedCrimeQualification } from './entities/detected-crime.entity';
import { DetectedCrimeStatus } from './entities/detected-crime-status.entity';
import { DetectionSource } from './entities/detection-source.entity';
import { InvestigatingOrgan } from './entities/investigating-organ.entity';
import { Investigator } from './entities/investigator.entity';

const GROUP_HEADER_COLORS: Record<DcImportColumnGroup, { bg: string; fg: string }> = {
  stat_core: { bg: 'FF1E3A5F', fg: 'FFFFFFFF' },
  qualification: { bg: 'FF312E81', fg: 'FFFFFFFF' },
  location_organ: { bg: 'FF065F46', fg: 'FFFFFFFF' },
  operational: { bg: 'FF7C2D12', fg: 'FFFFFFFF' },
  suspect: { bg: 'FF4C1D95', fg: 'FFFFFFFF' },
  notes: { bg: 'FF334155', fg: 'FFFFFFFF' },
};

interface DcTemplateDropdownDataset {
  lists: Record<DcImportDropdownKey, string[]>;
  sampleDefaults: Partial<Record<string, string>>;
  stats: Array<{ label: string; count: number }>;
}

@Injectable()
export class DetectedCrimesImportTemplateService {
  constructor(
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    @InjectRepository(District)
    private readonly districtRepo: Repository<District>,
    @InjectRepository(Neighborhood)
    private readonly neighborhoodRepo: Repository<Neighborhood>,
    @InjectRepository(Crime)
    private readonly crimeRepo: Repository<Crime>,
    @InjectRepository(CrimeMethod)
    private readonly crimeMethodRepo: Repository<CrimeMethod>,
    @InjectRepository(DetectionSource)
    private readonly detectionSourceRepo: Repository<DetectionSource>,
    @InjectRepository(DepartmentService)
    private readonly deptServiceRepo: Repository<DepartmentService>,
    @InjectRepository(DetectedCrimeStatus)
    private readonly crimeStatusRepo: Repository<DetectedCrimeStatus>,
    @InjectRepository(DecisionType)
    private readonly decisionTypeRepo: Repository<DecisionType>,
    @InjectRepository(InvestigatingOrgan)
    private readonly organRepo: Repository<InvestigatingOrgan>,
    @InjectRepository(Investigator)
    private readonly investigatorRepo: Repository<Investigator>,
    @InjectRepository(SuspectFieldConfig)
    private readonly suspectFieldRepo: Repository<SuspectFieldConfig>,
  ) {}

  private async loadDropdownDataset(
    currentUser?: JwtAccessPayload,
  ): Promise<DcTemplateDropdownDataset> {
    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);

    const [
      allDistricts,
      neighborhoods,
      crimes,
      crimeMethods,
      detectionSources,
      deptServices,
      crimeStatuses,
      decisionTypes,
      organs,
      investigators,
      officers,
      suspectFields,
    ] = await Promise.all([
      allowedDistrictIds !== null
        ? allowedDistrictIds.length > 0
          ? this.districtRepo.find({
              where: { id: In(allowedDistrictIds) },
              relations: { region: true },
              order: { name: 'ASC' },
            })
          : Promise.resolve([])
        : this.districtRepo.find({
            relations: { region: true },
            order: { name: 'ASC' },
          }),
      allowedDistrictIds !== null
        ? allowedDistrictIds.length > 0
          ? this.neighborhoodRepo.find({
              where: { district_id: In(allowedDistrictIds) },
              relations: { district: true },
              order: { name: 'ASC' },
            })
          : Promise.resolve([])
        : this.neighborhoodRepo.find({
            relations: { district: true },
            order: { name: 'ASC' },
          }),
      this.crimeRepo.find({
        where: { scope: 'CRIMINAL_CODE' },
        order: { sort_order: 'ASC', article: 'ASC' },
      }),
      this.crimeMethodRepo.find({
        where: { is_active: true },
        order: { sort_order: 'ASC', name: 'ASC' },
      }),
      this.detectionSourceRepo.find({
        where: { is_active: true },
        order: { sort_order: 'ASC', name: 'ASC' },
      }),
      this.deptServiceRepo.find({ where: { is_active: true }, order: { name: 'ASC' } }),
      this.crimeStatusRepo.find({
        where: { is_active: true },
        order: { sort_order: 'ASC', name: 'ASC' },
      }),
      this.decisionTypeRepo.find({ where: { is_active: true }, order: { name: 'ASC' } }),
      this.organRepo.find({ where: { is_active: true }, order: { name: 'ASC' } }),
      this.investigatorRepo.find({
        where: { is_active: true },
        order: { full_name: 'ASC' },
      }),
      this.userRepo.find({
        order: { last_name: 'ASC', first_name: 'ASC' },
      }),
      this.suspectFieldRepo.find({
        where: { is_active: true },
        order: { sort_order: 'ASC', label: 'ASC' },
      }),
    ]);

    const qashqadaryoDistricts = allDistricts.filter(
      (d) => !d.region || d.region.code === 'QASHQADARYO',
    );
    const scopedDistricts = qashqadaryoDistricts.length > 0 ? qashqadaryoDistricts : allDistricts;
    const scopedDistrictSet = new Set(scopedDistricts.map((d) => d.id));

    const districtNames = scopedDistricts.map((d) => (d.name || '').trim()).filter(Boolean);
    const neighborhoodLabels = neighborhoods
      .filter((n) => !n.district_id || scopedDistrictSet.has(n.district_id))
      .map((n) => {
        const dName = n.district?.name?.trim();
        return dName ? `${dName} — ${n.name.trim()}` : n.name.trim();
      })
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b));

    const crimeLabels = crimes
      .map((c) => {
        const art = (c.article || '').trim();
        const title = (c.title || '').trim();
        if (art && title && art.toLowerCase() !== title.toLowerCase()) {
          return `${art} — ${title}`;
        }
        return art || title;
      })
      .filter(Boolean);

    const crimeMethodNames = crimeMethods.map((m) => m.name.trim()).filter(Boolean);
    const detectionSourceNames = detectionSources.map((s) => s.name.trim()).filter(Boolean);
    const deptServiceNames = deptServices.map((d) => d.name.trim()).filter(Boolean);
    const crimeStatusNames = crimeStatuses.map((s) => s.name.trim()).filter(Boolean);
    const decisionTypeNames = decisionTypes.map((d) => d.name.trim()).filter(Boolean);
    const organNames = organs.map((o) => o.name.trim()).filter(Boolean);
    const investigatorLabels = investigators
      .map((inv) => [inv.position?.trim(), inv.full_name.trim()].filter(Boolean).join(' '))
      .filter(Boolean);
    const officerNames = officers
      .map((u) => [u.last_name, u.first_name].filter(Boolean).join(' ').trim())
      .filter((n) => n.length > 0);
    const suspectFieldLabels = suspectFields.map((s) => s.label.trim()).filter(Boolean);

    const lists: Record<DcImportDropdownKey, string[]> = {
      yes_no: [DC_YES_NO_LABELS.yes, DC_YES_NO_LABELS.no],
      sectors: ['1', '2', '3', '4'],
      districts: districtNames,
      neighborhoods: neighborhoodLabels,
      crimes: crimeLabels,
      crime_methods: crimeMethodNames,
      detection_sources: detectionSourceNames,
      department_services: deptServiceNames,
      crime_statuses: crimeStatusNames,
      decision_types: decisionTypeNames,
      investigating_organs: organNames,
      investigators: investigatorLabels,
      officers: officerNames,
      qualification_types: Object.values(DetectedCrimeQualification).map(
        (k) => DC_QUALIFICATION_LABELS[k],
      ),
      crime_gravities: Object.values(CrimeGravity).map((k) => DC_GRAVITY_LABELS[k]),
      card_statuses: [...DC_CARD_STATUS_OPTIONS],
      genders: [DC_GENDER_LABELS.male, DC_GENDER_LABELS.female],
      suspect_roles: Object.values(DC_SUSPECT_ROLE_LABELS),
      detention_statuses: Object.values(DC_DETENTION_STATUS_LABELS),
      suspect_fields:
        suspectFieldLabels.length > 0
          ? suspectFieldLabels
          : ['Plastik karta', 'Telefon raqami', 'Telegram username', 'Kripto-hamyon', 'IP manzil'],
      entry_kinds: [DC_ENTRY_KIND_LABELS.MEASURE, DC_ENTRY_KIND_LABELS.EVIDENCE],
      measure_and_evidence_types: [
        ...Object.values(DC_MEASURE_TYPE_LABELS),
        ...Object.values(DC_EVIDENCE_TYPE_LABELS),
      ],
    };

    const defaultCrime =
      crimeLabels.find((c) => c.startsWith('168')) || crimeLabels[0] || '168-modda';
    const defaultStatus =
      crimeStatuses.find((s) => s.is_default || s.code === 'TERGOVGA_YUBORILDI')?.name ||
      crimeStatusNames[0] ||
      '';

    const sampleDefaults: Partial<Record<string, string>> = {
      crime_article: defaultCrime,
      decision_type: decisionTypeNames[0] || "Jinoyat ishi qo'zg'atilgan",
      district: districtNames[0] || '',
      cyber_district: districtNames[0] || '',
      neighborhood: neighborhoodLabels[0] || '',
      investigating_organ: organNames[0] || 'Qarshi shahar IIO FMB TB',
      investigator: investigatorLabels[0] || 'Tergovchi Aliyev A.A.',
      crime_method: crimeMethodNames[0] || '',
      detection_source: detectionSourceNames[0] || '',
      department_service: deptServiceNames[0] || '',
      crime_status: defaultStatus,
      detected_by: officerNames[0] || '',
      field_type: lists.suspect_fields[0] || 'Telegram username',
    };

    const stats: Array<{ label: string; count: number }> = [
      { label: 'Tumanlar', count: districtNames.length },
      { label: 'Mahallalar (MFY)', count: neighborhoodLabels.length },
      { label: 'Jinoyat moddalari (JK)', count: crimeLabels.length },
      { label: 'Jinoyat sodir etish usullari', count: crimeMethodNames.length },
      { label: 'Aniqlash manbalari', count: detectionSourceNames.length },
      { label: 'Sohaviy xizmatlar', count: deptServiceNames.length },
      { label: 'Aniqlangan jinoyat statuslari', count: crimeStatusNames.length },
      { label: 'Yakuniy qaror turlari', count: decisionTypeNames.length },
      { label: 'Tergov organlari', count: organNames.length },
      { label: 'Tergovchilar / Surishtiruvchilar', count: investigatorLabels.length },
      { label: 'Faol xodimlar', count: officerNames.length },
      { label: 'Raqamli iz katalogi', count: lists.suspect_fields.length },
    ];

    return { lists, sampleDefaults, stats };
  }

  private colIndexToLetter(colNum: number): string {
    let n = colNum;
    let letter = '';
    while (n > 0) {
      const rem = (n - 1) % 26;
      letter = String.fromCharCode(65 + rem) + letter;
      n = Math.floor((n - 1) / 26);
    }
    return letter;
  }

  private computeDropdownRanges(
    lists: Record<DcImportDropdownKey, string[]>,
  ): Map<DcImportDropdownKey, string> {
    const rangeMap = new Map<DcImportDropdownKey, string>();
    const keys = Object.keys(lists) as DcImportDropdownKey[];
    keys.forEach((key, idx) => {
      const values = lists[key];
      if (values.length > 0) {
        const colLetter = this.colIndexToLetter(idx + 1);
        const lastRow = values.length + 1;
        rangeMap.set(key, `'${DC_SHEET_NAMES.LISTS}'!$${colLetter}$2:$${colLetter}$${lastRow}`);
      }
    });
    return rangeMap;
  }

  private buildHiddenListsSheet(
    workbook: ExcelJS.Workbook,
    lists: Record<DcImportDropdownKey, string[]>,
  ): void {
    const ws = workbook.addWorksheet(DC_SHEET_NAMES.LISTS);
    ws.state = 'hidden';

    const keys = Object.keys(lists) as DcImportDropdownKey[];
    keys.forEach((key, idx) => {
      const colNumber = idx + 1;
      ws.getCell(1, colNumber).value = key;
      lists[key].forEach((val, rowIdx) => {
        ws.getCell(rowIdx + 2, colNumber).value = val;
      });
    });

    const metaCol = keys.length + 2;
    ws.getCell(1, metaCol).value = 'TEMPLATE_SIGNATURE';
    ws.getCell(2, metaCol).value = DC_IMPORT_TEMPLATE_SIGNATURE;
    ws.getCell(3, metaCol).value = new Date().toISOString();
  }

  private setupDataSheet(
    workbook: ExcelJS.Workbook,
    sheetName: string,
    columns: DcImportColumnDef[],
    dropdownRanges: Map<DcImportDropdownKey, string>,
    sampleDefaults: Partial<Record<string, string>>,
    frozenCols = 2,
  ): ExcelJS.Worksheet {
    const ws = workbook.addWorksheet(sheetName, {
      views: [{ state: 'frozen', ySplit: 1, xSplit: frozenCols }],
    });

    ws.columns = columns.map((c) => ({
      header: c.header,
      key: c.key,
      width: c.width,
    }));

    columns.forEach((col, i) => {
      const colRef = ws.getColumn(i + 1);
      colRef.font = { name: 'Calibri', size: 10, color: { argb: 'FF0F172A' } };
      colRef.alignment = { vertical: 'top', horizontal: 'left', wrapText: true };
      if (col.isTextFormat) {
        colRef.numFmt = '@';
      }
    });

    const headerRow = ws.getRow(1);
    headerRow.height = 38;
    columns.forEach((col, i) => {
      const cell = headerRow.getCell(i + 1);
      const colors = GROUP_HEADER_COLORS[col.group];
      cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: colors.fg } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: colors.bg } };
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
        left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
        bottom: { style: 'medium', color: { argb: 'FF0F172A' } },
        right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      };
    });

    // 2-qator: [NAMUNA] qatori (importda avtomatik tashlab ketiladi)
    const sampleRow = ws.getRow(2);
    columns.forEach((col, i) => {
      const cell = sampleRow.getCell(i + 1);
      const fallback = sampleDefaults[col.key];
      const rawVal =
        col.sampleValue !== undefined && col.sampleValue !== ''
          ? col.sampleValue
          : (fallback ?? '');
      cell.value = rawVal === '' ? null : rawVal;
      if (col.isTextFormat) {
        cell.numFmt = '@';
      }
      cell.font = { name: 'Calibri', size: 9.5, italic: true, color: { argb: 'FF64748B' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
      cell.alignment = { vertical: 'top', horizontal: 'left', wrapText: true };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
        left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        bottom: { style: 'dashed', color: { argb: 'FF94A3B8' } },
        right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      };
    });
    sampleRow.commit();

    const validationEndRow = DC_IMPORT_MAX_ROWS + 2;
    columns.forEach((col, i) => {
      if (!col.dropdownKey) return;
      const formula = dropdownRanges.get(col.dropdownKey);
      if (!formula) return;
      for (let r = 3; r <= validationEndRow; r++) {
        const cell = ws.getCell(r, i + 1);
        cell.dataValidation = {
          type: 'list',
          allowBlank: true,
          formulae: [formula],
          showErrorMessage: true,
          errorStyle: 'warning',
          errorTitle: "Ro'yxatdan tanlang",
          error: "Tavsiya: ochiladigan ro'yxatdagi bazada mavjud qiymatlardan birini tanlang.",
        };
      }
    });

    return ws;
  }

  private buildGuideSheet(
    workbook: ExcelJS.Workbook,
    stats: Array<{ label: string; count: number }>,
  ): void {
    const ws = workbook.addWorksheet(DC_SHEET_NAMES.GUIDE);
    ws.columns = [
      { header: "Bo'lim / Maydon", key: 'col1', width: 34 },
      { header: 'Exceldagi qiymat (Tanlanadigan)', key: 'col2', width: 34 },
      { header: 'Tizim kodi / Rejim', key: 'col3', width: 22 },
      { header: 'Izoh va Ishlash Qoidalari', key: 'col4', width: 68 },
    ];

    const titleRow = ws.getRow(1);
    ws.mergeCells('A1:D1');
    titleRow.height = 32;
    titleRow.getCell(1).value =
      "ANIQLANGAN JINOYATLARNI EXCEL ORQALI YUKLASH VA «ЖИ РАҚАМИ»NI OMMAVIY YANGILASH — YO'RIQNOMA";
    titleRow.getCell(1).font = {
      name: 'Calibri',
      size: 13,
      bold: true,
      color: { argb: 'FFFFFFFF' },
    };
    titleRow.getCell(1).fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF0F172A' },
    };
    titleRow.getCell(1).alignment = { vertical: 'middle', horizontal: 'center' };

    const addSectionHeader = (title: string) => {
      const row = ws.addRow([title, '', '', '']);
      ws.mergeCells(`A${row.number}:D${row.number}`);
      row.height = 24;
      row.getCell(1).font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF1E3A5F' } };
      row.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
      row.getCell(1).alignment = { vertical: 'middle', horizontal: 'left' };
    };

    const addRuleRow = (a: string, b: string, c: string, d: string) => {
      const row = ws.addRow([a, b, c, d]);
      row.height = 24;
      row.eachCell({ includeEmpty: true }, (cell) => {
        cell.font = { name: 'Calibri', size: 10, color: { argb: 'FF0F172A' } };
        cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        };
      });
    };

    addSectionHeader('1. TO‘RT XIL MOSLASHUVCHAN ISHLASH VA NUSXA KO‘CHIRISH REJIMI');
    addRuleRow(
      '1-rejim: 1:1 Nusxa ko‘chirish (Ctrl+C → Ctrl+V)',
      'tahliliy_hisobot.xlsx A6:AJ... → Shablon A3',
      'COPY-PASTE 1:1',
      "Shablonning 1-sahifasidagi A dan AJ gacha (1..36) ustunlari rasmiy tahliliy_hisobot.xlsx bilan ustun-ma-ustun 100% bir xil tartibda joylashtirilgan! Hisobotdagi A6:AJ... qatorlarini shunchaki Ctrl+C qilib shablonning A3 katagiga Ctrl+V qiling va AK ustunidan boshlab qo'shimcha ma'lumotlarni yozib keting!",
    );
    addRuleRow(
      '2-rejim: Rasmiy tahliliy hisobot faylini to‘g‘ridan-to‘g‘ri yuklash',
      'tahliliy_hisobot.xlsx (o‘zgartirmasdan)',
      'EXCEL HISOBOT AUTO',
      "Statistika tizimidan yuklab olingan tahliliy_hisobot.xlsx faylini shablonga ko'chirmasdan ham to'g'ridan-to'g'ri yuklashingiz mumkin (sarlavha 5-qatorda bo'lsa ham avtomatik taniladi).",
    );
    addRuleRow(
      '3-rejim: «ЖИ рақами»ni ommaviy yangilash',
      'Yangi ЖИ рақами bilan kelgan Excel',
      'BULK JI SYNC',
      "Bir necha kundan so'ng vaqtinchalik ID (masalan: ID998740) o'rniga doimiy «ЖИ рақами» bilan kelgan Excel yuklanganda, tizim Stat ID (id) hamda Ro'yxatga olingan sana + Tuman + Fabula orqali yozuvni topib, dublikat yaratmasdan JI raqamini yangilaydi (eski raqam tarixda saqlanadi).",
    );
    addRuleRow(
      '4-rejim: Davomidan ustun (AK..BM) va Qo‘shimcha tablar (2, 3, 4-sahifa)',
      'AK..BM ustunlari hamda 2, 3, 4-sahifalar',
      'EXTRA + TABS',
      "AK ustunidan boshlab Jinoyat usuli, Aniqlash manbasi, Zarar summasi, Platforma, Asosiy gumonlanuvchi va kartani kiritish mumkin. Bir nechta gumonlanuvchi, iz va choralar bo'lsa 2-, 3-, 4-sahifalarning 1-ustuniga o'sha jinoyatning «id» (A ustun), «JI raqami» (C ustun) yoki «Bog'lash kodi» (AK ustun) ni yozing.",
    );
    addRuleRow(
      'Namuna qatori ([NAMUNA])',
      '2-qatordagi kulrang namuna',
      'AUTO-SKIP',
      "Barcha sahifalardagi 2-qator ([NAMUNA]) faqat ko'rgazma uchun — uni o'chirmasangiz ham tizim import vaqtida avtomatik tashlab ketadi. Haqiqiy ma'lumotlarni 3-qatordan boshlab kiriting.",
    );
    addRuleRow(
      'Yagona ob’ektlar tamoyili (Deduplikatsiya)',
      'Fuqaro, Karta, Mahalla, Organ, Tergovchi',
      'DEDUP',
      "Gumonlanuvchi fuqaro (JSHSHIR / Pasport / Telefon), Mahalla, Tergov organi va Tergovchi bazada mavjud bo'lsa qayta yaratilmasdan mavjud yozuvga bog'lanadi.",
    );

    ws.addRow([]);
    addSectionHeader("2. ASOSIY ENUM QIYMATLARI (O'ZBEKCHA NOMI VA TIZIM KODI)");
    addRuleRow('Maydon', 'Exceldagi nomi', 'Tizim kodi', 'Izoh');

    for (const [code, label] of Object.entries(DC_QUALIFICATION_LABELS)) {
      addRuleRow('Malakalash turi', label, code, '1-sahifa: Malakalash turi ustuni uchun');
    }
    for (const [code, label] of Object.entries(DC_GRAVITY_LABELS)) {
      addRuleRow("Og'irlik darajasi (Tavsifi)", label, code, '1-sahifa: Tavsifi ustuni uchun');
    }
    for (const [code, label] of Object.entries(DC_SUSPECT_ROLE_LABELS)) {
      addRuleRow('Jinoyatdagi roli', label, code, '1- va 2-sahifa: Gumonlanuvchi roli');
    }
    for (const [code, label] of Object.entries(DC_DETENTION_STATUS_LABELS)) {
      addRuleRow('Ehtiyot chorasi / Holati', label, code, '1- va 2-sahifa: Gumonlanuvchi holati');
    }
    for (const [code, label] of Object.entries(DC_MEASURE_TYPE_LABELS)) {
      addRuleRow("Ko'rilgan chora turi (4-sahifa)", label, code, 'Yozuv turi = Ko‘rilgan chora');
    }
    for (const [code, label] of Object.entries(DC_EVIDENCE_TYPE_LABELS)) {
      addRuleRow('Ashyoviy dalil turi (4-sahifa)', label, code, 'Yozuv turi = Ashyoviy dalil');
    }

    ws.addRow([]);
    addSectionHeader("3. SHABLONGA YUKLANGAN JONLI BAZA MA'LUMOTNOMALARI");
    addRuleRow("Ma'lumotnoma nomi", 'Mavjud yozuvlar soni', 'Holat', 'Generatsiya vaqti');
    const nowStr = new Date().toISOString().slice(0, 19).replace('T', ' ');
    for (const st of stats) {
      addRuleRow(
        st.label,
        `${st.count} ta`,
        st.count > 0 ? 'Faol (Dropdown ulangan)' : "Bo'sh",
        nowStr,
      );
    }
  }

  async generateTemplateWorkbook(currentUser?: JwtAccessPayload): Promise<ExcelJS.Workbook> {
    const dataset = await this.loadDropdownDataset(currentUser);
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'UVD Aniqlangan Jinoyatlar Tizimi';
    workbook.created = new Date();
    workbook.modified = new Date();
    workbook.views = [
      {
        x: 0,
        y: 0,
        width: 10000,
        height: 20000,
        firstSheet: 0,
        activeTab: 0,
        visibility: 'visible',
      },
    ];

    const dropdownRanges = this.computeDropdownRanges(dataset.lists);

    // 1-sahifa: Aniqlangan jinoyatlar (A..AJ 1-Shakl 1:1 + AK..BM davomidagi ustunlar; A..C muzlatilgan)
    this.setupDataSheet(
      workbook,
      DC_SHEET_NAMES.CRIMES,
      DC_MAIN_IMPORT_COLUMNS,
      dropdownRanges,
      dataset.sampleDefaults,
      3,
    );

    // 2-sahifa: Gumonlanuvchilar
    this.setupDataSheet(
      workbook,
      DC_SHEET_NAMES.SUSPECTS,
      DC_SUSPECT_IMPORT_COLUMNS,
      dropdownRanges,
      dataset.sampleDefaults,
    );

    // 3-sahifa: Raqamli izlar va Kartalar
    this.setupDataSheet(
      workbook,
      DC_SHEET_NAMES.CLUES,
      DC_CLUE_IMPORT_COLUMNS,
      dropdownRanges,
      dataset.sampleDefaults,
    );

    // 4-sahifa: Choralar va Dalillar
    this.setupDataSheet(
      workbook,
      DC_SHEET_NAMES.MEASURES_EVIDENCES,
      DC_MEASURE_EVIDENCE_IMPORT_COLUMNS,
      dropdownRanges,
      dataset.sampleDefaults,
    );

    // 5-sahifa: Yo'riqnoma va Enumlar
    this.buildGuideSheet(workbook, dataset.stats);

    // 6-sahifa: Yashirin dropdown ro'yxatlar
    this.buildHiddenListsSheet(workbook, dataset.lists);

    return workbook;
  }
}

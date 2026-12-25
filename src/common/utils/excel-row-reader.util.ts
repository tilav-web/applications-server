import { Readable } from 'node:stream';

import * as ExcelJS from 'exceljs';

/** ExcelJS.Worksheet ning faqat importga kerakli, yengil (uslubsiz) ko'rinishi */
export interface LightCell {
  value: unknown;
}
export interface LightRow {
  getCell(col: number): LightCell;
  eachCell(opts: { includeEmpty: false }, cb: (cell: LightCell, colNumber: number) => void): void;
}
export interface LightSheet {
  readonly rowCount: number;
  getRow(rowNumber: number): LightRow;
}

/** Oqimli o'qish muvaffaqiyatsiz bo'lsa, to'liq yuklash faqat shu hajmgacha xavfsiz */
const FULL_LOAD_FALLBACK_MAX_BYTES = 5 * 1024 * 1024;

class ArrayRow implements LightRow {
  constructor(private readonly values: readonly unknown[]) {}

  getCell(col: number): LightCell {
    return { value: this.values[col] ?? null };
  }

  eachCell(_opts: { includeEmpty: false }, cb: (cell: LightCell, colNumber: number) => void): void {
    this.values.forEach((value, col) => {
      if (value !== null && value !== undefined) cb({ value }, col);
    });
  }
}

class ArraySheet implements LightSheet {
  private readonly rows = new Map<number, unknown[]>();
  rowCount = 0;

  add(row: ExcelJS.Row): void {
    const values: unknown[] = [];
    row.eachCell({ includeEmpty: false }, (cell, col) => {
      values[col] = cell.value;
    });
    if (values.length === 0) return;
    this.rows.set(row.number, values);
    this.rowCount = Math.max(this.rowCount, row.number);
  }

  getRow(rowNumber: number): LightRow {
    return new ArrayRow(this.rows.get(rowNumber) ?? []);
  }
}

async function streamFirstSheet(buffer: Buffer): Promise<LightSheet | null> {
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from([buffer]), {
    worksheets: 'emit',
    sharedStrings: 'cache',
    styles: 'cache', // sana formatidagi raqamlarni Date ga aylantirish uchun kerak
    hyperlinks: 'ignore',
    entries: 'ignore',
  });

  let fallback: LightSheet | null = null;
  for await (const worksheet of reader) {
    // Varaqlar zip tartibida keladi — kitobdagi birinchi varaq nomi bo'yicha aniqlanadi
    const firstName = (reader as unknown as { model?: { sheets?: Array<{ name: string }> } }).model
      ?.sheets?.[0]?.name;
    const name = (worksheet as unknown as { name?: string }).name;

    const isFirst = !!firstName && name === firstName;
    if (!isFirst && fallback) continue;

    const sheet = new ArraySheet();
    for await (const row of worksheet) sheet.add(row);
    if (isFirst) return sheet;
    fallback = sheet;
  }
  return fallback;
}

/**
 * Birinchi varaqni oqimli o'qiydi. `workbook.xlsx.load()` har bir katak uchun og'ir obyekt yaratadi:
 * 20 MB (75 ming qator) fayl Node heap chegarasidan oshib, butun serverni yiqitgan (2026-12-25).
 * Bu yerda faqat qiymatlar saqlanadi.
 */
export async function readFirstSheetLight(buffer: Buffer): Promise<LightSheet | null> {
  try {
    return await streamFirstSheet(buffer);
  } catch (err) {
    if (buffer.length > FULL_LOAD_FALLBACK_MAX_BYTES) throw err;
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
    return workbook.worksheets[0] ?? null;
  }
}

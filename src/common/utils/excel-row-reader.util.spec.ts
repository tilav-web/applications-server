import * as ExcelJS from 'exceljs';

import { readFirstSheetLight } from './excel-row-reader.util';

describe('readFirstSheetLight', () => {
  it('reads the first sheet with the same values as a full ExcelJS load', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Birinchi');
    ws.addRow(['id', 'Сана', 'Матн']);
    ws.addRow([]);
    ws.addRow([5877663, new Date(Date.UTC(2026, 4, 16)), 'Фабула & <матн>']);
    ws.getCell('B3').numFmt = 'dd.mm.yyyy';
    ws.getCell('D3').value = { richText: [{ text: 'қалин ' }, { text: 'матн' }] };
    wb.addWorksheet('Иккинчи').addRow(['boshqa varaq']);
    const buffer = Buffer.from(await wb.xlsx.writeBuffer());

    const sheet = await readFirstSheetLight(buffer);

    expect(sheet?.rowCount).toBe(3);
    const row = sheet!.getRow(3);
    expect(row.getCell(1).value).toBe(5877663);
    expect(row.getCell(2).value).toEqual(new Date(Date.UTC(2026, 4, 16)));
    expect(row.getCell(3).value).toBe('Фабула & <матн>');
    expect(row.getCell(4).value).toMatchObject({
      richText: [{ text: 'қалин ' }, { text: 'матн' }],
    });
    expect(row.getCell(9).value).toBeNull();
    expect(sheet!.getRow(2).getCell(1).value).toBeNull();

    const seen: number[] = [];
    sheet!.getRow(1).eachCell({ includeEmpty: false }, (_c, col) => seen.push(col));
    expect(seen).toEqual([1, 2, 3]);
  });

  it('keeps Cyrillic text intact across stream chunk boundaries', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Sheet');
    const texts = Array.from({ length: 4000 }, (_, i) =>
      `${'a'.repeat(i % 7)}Фуқаро ${i} ўз картасидан пул ечилганини маълум қилган`.repeat(3),
    );
    texts.forEach((t) => ws.addRow([t]));

    // Umumiy matnlar jadvali va katak ichidagi (inline) matn — ikkala saqlash usuli
    for (const useSharedStrings of [true, false]) {
      const buffer = Buffer.from(await wb.xlsx.writeBuffer({ useSharedStrings }));
      const sheet = await readFirstSheetLight(buffer);
      const broken = texts.filter((t, i) => sheet!.getRow(i + 1).getCell(1).value !== t);
      expect(broken).toEqual([]);
    }
  });

  it('rejects a corrupt file instead of hanging', async () => {
    await expect(
      readFirstSheetLight(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01])),
    ).rejects.toThrow();
  });
});

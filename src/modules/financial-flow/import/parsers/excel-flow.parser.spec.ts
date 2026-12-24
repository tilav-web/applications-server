import * as ExcelJS from 'exceljs';

import { syntheticCard } from '../test-helpers';
import { parseExcelFlow } from './excel-flow.parser';
import { classifyServiceTarget, parseAmount, parseDateTime } from './flow-value.util';

const V = syntheticCard('560000000000001'); // jabrlanuvchi 1
const W = syntheticCard('986000000000002'); // jabrlanuvchi 2
const A = syntheticCard('561400000000003');
const B = syntheticCard('561400000000004');
const C = syntheticCard('986000000000005');
const D = syntheticCard('626200000000006');
const E = syntheticCard('860000000000007');
const NB = '\u00A0';

/**
 * Haqiqiy "crime-transactions" faylining tuzilishi va g'aroyibliklari:
 * merged ota kartalar, NBSP summalar, siljigan ustun, aynan takror qator, izoh, reyestr, Anketa.
 */
async function buildWorkbook(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Лист1');
  const header = ['', 'Karta 1', 'Summa', 'Vaqt', 'Terminal ID', 'MerchandID', 'Ilova'];
  for (let g = 2; g <= 4; g++)
    header.push(`Karta ${g}`, 'Summa', 'Vaqt', 'Terminal ID', 'MerchandID', 'Ilova');
  header.push('Karta 5');
  ws.getRow(2).values = header;

  // 3-qator: V → A → B → bankomat
  ws.getCell('B3').value = V;
  ws.getCell('C3').value = `1${NB}000${NB}000,00`;
  ws.getCell('D3').value = '2026-11-08 15:54:53';
  ws.getCell('E3').value = '99900027';
  ws.getCell('F3').value = '99900000014';
  ws.getCell('G3').value = 'ALIF UZ U2U 075';
  ws.getCell('H3').value = A;
  ws.getCell('I3').value = `500${NB}000,00`;
  ws.getCell('J3').value = '2026-11-08 16:02:11';
  ws.getCell('K3').value = '99800001';
  ws.getCell('L3').value = '199000001';
  ws.getCell('M3').value = 'CLICK P2P';
  ws.getCell('N3').value = B;
  ws.getCell('O3').value = `300${NB}000,00`;
  ws.getCell('P3').value = '2026-11-08 16:03:47';
  ws.getCell('Q3').value = '29900007';
  ws.getCell('R3').value = '01199000000001S';
  ws.getCell('S3').value = 'AKB InFinBank Fergana';
  ws.getCell('T3').value = '↑Выдача наличных через банкомат';
  // 4-qator: B dan merchantga to'lov (N3:N4 merged)
  ws.getCell('O4').value = `200${NB}000,00`;
  ws.getCell('P4').value = '2026-11-08 16:30:00';
  ws.getCell('Q4').value = '14610GSH';
  ws.getCell('R4').value = '0049900000002NC';
  ws.getCell('S4').value = 'ORSIK';
  ws.getCell('T4').value = 'Cross pay';
  ws.mergeCells('N3:N4');
  // 5-qator: V → C, C dan chiqimda summa yo'q (ustunlar chapga siljigan)
  ws.getCell('C5').value = `700${NB}000,00`;
  ws.getCell('D5').value = '2026-11-08 22:18:07';
  ws.getCell('E5').value = '99900026';
  ws.getCell('F5').value = '99900000015';
  ws.getCell('G5').value = 'ALIF UZ U2H 075';
  ws.getCell('H5').value = C;
  ws.getCell('I5').value = '2026-11-08 22:25:12';
  ws.getCell('J5').value = '23611J0I';
  ws.getCell('K5').value = '01199000000002U';
  ws.getCell('L5').value = 'UCOIN WALLET SP';
  // 6-qator: 3-qator 1-guruhining aynan nusxasi
  ws.getCell('C6').value = `1${NB}000${NB}000,00`;
  ws.getCell('D6').value = '2026-11-08 15:54:53';
  ws.getCell('E6').value = '99900027';
  ws.getCell('F6').value = '99900000014';
  ws.getCell('G6').value = 'ALIF UZ U2U 075';
  ws.getCell('H6').value = A;
  ws.mergeCells('B3:B6');
  // 8-qator: ikkinchi jabrlanuvchi W → D → E, E da izoh
  ws.getCell('B8').value = W;
  ws.getCell('C8').value = '2500000,50';
  ws.getCell('D8').value = '2026-11-09 10:00:00';
  ws.getCell('E8').value = '2566EJBI';
  ws.getCell('F8').value = '009900000000001';
  ws.getCell('G8').value = 'Alif uz h2u 045';
  ws.getCell('H8').value = D;
  ws.getCell('I8').value = '1 000 000,00';
  ws.getCell('J8').value = '2026-11-09 09:00:00'; // otadan oldin!
  ws.getCell('K8').value = '99900027';
  ws.getCell('L8').value = '99900000014';
  ws.getCell('M8').value = 'ALIF UZ U2U 075';
  ws.getCell('N8').value = E;
  ws.getCell('O8').value = 'Майдалаб ишлатиб юборган';
  // 9–10 bo'sh, 11+: reyestr
  ws.getCell('A11').value = 1;
  ws.getCell('B11').value = V;
  ws.getCell('C11').value = '08.11.202615:54';
  ws.getCell('D11').value = '1000000 сум';
  ws.getCell('E11').value = 'Агробанк';
  ws.getCell('A12').value = 2;
  ws.getCell('B12').value = W;
  ws.getCell('C12').value = '01.11.202610:00';
  ws.getCell('D12').value = '5000 сум';
  // Egalar ro'yxati (H..L)
  ws.getCell('H13').value = 'OWNER ONE None';
  ws.getCell('I13').value = '31234567890123';
  ws.getCell('J13').value = A;
  ws.getCell('K13').value = 'Hamkorbank';
  ws.getCell('L13').value = '+998900000002';

  const an = wb.addWorksheet('Anketa - 1795695703');
  an.addRow(['Карта', 'Тури', 'Банк', 'ПИНФЛ', 'Ф.И.О', 'Телефон']);
  an.addRow([`'${B}'`, 'Карта', 'Davrbank', "'41234567890124'", 'OWNER TWO', "'+998900000001'"]);
  an.addRow([`'${A}'`, 'Карта', 'Hamkorbank', "'99999999999999'", 'OWNER ONE', "''"]);

  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe('parseExcelFlow', () => {
  let draft: Awaited<ReturnType<typeof parseExcelFlow>>;

  beforeAll(async () => {
    draft = await parseExcelFlow(await buildWorkbook(), 'test.xlsx');
  });

  const edge = (id: string) => draft.edges.find((e) => e.id === id)!;

  it('zanjir boshlari (jabrlanuvchi kartalari) aniqlanadi', () => {
    expect(draft.roots.sort()).toEqual([V, W].sort());
    expect(draft.source.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("guruh N summasi — Karta N dan keyingi ustundagi kartaga o'tkazma", () => {
    const e = edge('r3g1');
    expect(e).toMatchObject({
      depth: 0,
      fromCard: V,
      targetKind: 'CARD',
      toCard: A,
      amount: 1_000_000,
    });
    expect(e.at).toBe('2026-11-08T15:54:53+05:00');
    expect(e.atPrecision).toBe('second');
    expect(e.terminal).toBe('99900027');
    expect(e.merchantId).toBe('99900000014');
    expect(e.provider).toBe('Alif');
    expect(e.sourceRef.cells.find((c) => c.field === 'amount')).toMatchObject({ cell: 'C3' });
  });

  it("ota-bola bog'lanishi va chuqurlik", () => {
    expect(edge('r3g2')).toMatchObject({
      depth: 1,
      parentId: 'r3g1',
      fromCard: A,
      toCard: B,
      amount: 500_000,
    });
    expect(edge('r3g3')).toMatchObject({
      depth: 2,
      parentId: 'r3g2',
      fromCard: B,
      targetKind: 'CASH',
    });
  });

  it('merged ota karta pastki qatorga yoyiladi; Cross pay — merchantga to‘lov', () => {
    expect(edge('r4g3')).toMatchObject({
      fromCard: B,
      parentId: 'r3g2',
      targetKind: 'PLATFORM',
      targetLabel: 'ORSIK',
      amount: 200_000,
    });
  });

  it("siljigan ustun: summa bo'sh, vaqt/kodlar turiga qarab o'qiladi va ogohlantiriladi", () => {
    const e = edge('r5g2');
    expect(e).toMatchObject({
      fromCard: C,
      amount: null,
      at: '2026-11-08T22:25:12+05:00',
      terminal: '23611J0I',
    });
    expect(e.targetKind).toBe('CRYPTO');
    expect(e.targetLabel).toBe('UCOIN WALLET SP');
    expect(draft.issues.some((i) => i.code === 'COLUMNS_SHIFTED' && i.edgeId === 'r5g2')).toBe(
      true,
    );
  });

  it('faylning o‘zidagi aynan takror qator birlashtiriladi', () => {
    expect(draft.edges.find((e) => e.id === 'r6g1')).toBeUndefined();
    expect(edge('r3g1').occurrences).toBe(2);
    expect(edge('r3g1').duplicateRows).toEqual([6]);
    expect(draft.issues.some((i) => i.code === 'DUP_IN_FILE')).toBe(true);
  });

  it("karta o'rnidagi izoh kartaga yoziladi, o'tkazma yaratilmaydi", () => {
    expect(draft.nodes.find((n) => n.card === E)?.note).toBe('Майдалаб ишлатиб юборган');
    expect(draft.edges.some((e) => e.fromCard === E)).toBe(false);
  });

  it("kasrli summa va zanjir jadvali ≥2 bo'sh qatorda tugaydi", () => {
    expect(edge('r8g1').amount).toBe(2_500_000.5);
    expect(draft.edges.every((e) => e.sourceRef.row < 11)).toBe(true);
    expect(draft.sheets[0].chainRows).toEqual([2, 8]);
  });

  it('reyestr zanjir bilan solishtiriladi', () => {
    expect(draft.registry).toHaveLength(2);
    expect(draft.registry[0].matchedEdgeId).toBe('r3g1');
    expect(draft.registry[1].matchedEdgeId).toBeNull();
    expect(draft.issues.some((i) => i.code === 'REGISTRY_MISSING_IN_CHAIN')).toBe(true);
  });

  it('reyestr vaqti jadvaldan soatlab farq qilsa ham summasi bir xil yozuvlar tartib bilan juftlanadi', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Лист1');
    ws.getRow(2).values = [
      '',
      'Karta 1',
      'Summa',
      'Vaqt',
      'Terminal ID',
      'MerchandID',
      'Ilova',
      'Karta 2',
    ];
    ws.getCell('B3').value = V;
    ws.getCell('C3').value = '300 000,00';
    ws.getCell('D3').value = '2026-12-22 20:38:37';
    ws.getCell('H3').value = A;
    ws.getCell('C4').value = '1 930 000,00';
    ws.getCell('D4').value = '2026-12-22 20:45:21';
    ws.getCell('H4').value = A;
    ws.getCell('C5').value = '1 930 000,00';
    ws.getCell('D5').value = '2026-12-22 21:01:08';
    ws.getCell('H5').value = A;
    ws.mergeCells('B3:B5');
    // Reyestr: jabrlanuvchi aytgan vaqt (1 soat 10 daqiqa keyin)
    ws.getCell('A8').value = 1;
    ws.getCell('B8').value = V;
    ws.getCell('C8').value = '2026-12-22 20:38:00';
    ws.getCell('D8').value = '300.000';
    ws.getCell('B9').value = V;
    ws.getCell('C9').value = '2026-12-22 21:55:00';
    ws.getCell('D9').value = '1.930.000';
    ws.getCell('B10').value = V;
    ws.getCell('C10').value = '2026-12-22 22:11:00';
    ws.getCell('D10').value = '1.930.000';
    const d = await parseExcelFlow(Buffer.from(await wb.xlsx.writeBuffer()), 'shift.xlsx');
    expect(d.registry.map((r) => r.matchedEdgeId)).toEqual(['r3g1', 'r4g1', 'r5g1']);
    expect(d.issues.filter((i) => i.code === 'REGISTRY_TIME_DIFF')).toHaveLength(2);
    expect(d.issues.some((i) => i.code === 'REGISTRY_MISSING_IN_CHAIN')).toBe(false);
  });

  it("egalar: ro'yxat va Anketa birlashadi, apostrof/None tozalanadi, ziddiyat ko'rsatiladi", () => {
    const b = draft.owners.find((o) => o.card === B)!;
    expect(b).toMatchObject({
      pinfl: '41234567890124',
      fullName: 'OWNER TWO',
      phone: '998900000001',
      bank: 'Davrbank',
    });
    const a = draft.owners.find((o) => o.card === A)!;
    expect(a.fullName).toBe('OWNER ONE');
    expect(a.pinfl).toBe('31234567890123');
    expect(draft.issues.some((i) => i.code === 'OWNER_CONFLICT_IN_FILE' && i.card === A)).toBe(
      true,
    );
    expect(draft.nodes.find((n) => n.card === B)?.bank).toBe('Davrbank');
  });

  it("chap panel uchun varaq nusxasi va merge'lar qaytariladi", () => {
    const sheet = draft.sheets[0];
    expect(sheet.merges).toEqual(expect.arrayContaining(['N3:N4', 'B3:B6']));
    expect(sheet.cells.some(([r, c, t]) => r === 3 && c === 3 && t.includes('000,00'))).toBe(true);
  });

  it('zanjir sarlavhasi bo‘lmasa NO_CHAIN_TABLE xatosi', async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('x').addRow(['a', 'b']);
    const d = await parseExcelFlow(Buffer.from(await wb.xlsx.writeBuffer()), 'x.xlsx');
    expect(d.edges).toHaveLength(0);
    expect(d.issues[0].code).toBe('NO_CHAIN_TABLE');
  });
});

describe('flow-value util', () => {
  it('karta yo‘q qatorda xizmat turi: kripto yoki to‘lov', () => {
    for (const d of ['UCOIN WALLET SP', 'BINANCE P2P', 'USDT TRC20 obmen', 'Kripto hamyon'])
      expect(classifyServiceTarget(d)).toBe('CRYPTO');
    for (const d of ['PAYNET XB 2 ANY NEW', 'KORZINKA', 'ORSIK'])
      expect(classifyServiceTarget(d)).toBe('PLATFORM');
    expect(classifyServiceTarget(null)).toBeNull();
    expect(classifyServiceTarget('  ')).toBeNull();
  });
  it('summalar', () => {
    expect(parseAmount(`2${NB}758${NB}000,00`)).toBe(2_758_000);
    expect(parseAmount('19900003,72')).toBe(19_900_003.72);
    expect(parseAmount('2758000 сум')).toBe(2_758_000);
    expect(parseAmount('1.500.000')).toBe(1_500_000);
  });
  it('sanalar', () => {
    expect(parseDateTime('08.11.202615:54')).toEqual({
      iso: '2026-11-08T15:54:00+05:00',
      precision: 'minute',
    });
    expect(parseDateTime('10/11/2026, 13:59')?.iso).toBe('2026-11-10T13:59:00+05:00');
    expect(parseDateTime('2026-02-30 10:00:00')).toBeNull();
  });
});

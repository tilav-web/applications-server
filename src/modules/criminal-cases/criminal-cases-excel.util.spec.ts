import { buildCriminalCasesWorkbook } from './criminal-cases-excel.util';
import type { CriminalCase } from './entities/criminal-case.entity';

const makeCase = (over: Partial<CriminalCase>) =>
  ({
    id: 'cc-1',
    case_number: 'ID0000001',
    external_stat_id: '1000001',
    previous_case_numbers: [],
    extracted_card_numbers: [],
    crime: { article: '168-modda' },
    damage_amount: null,
    damage_currency: 'UZS',
    platform: null,
    procedural_stage: null,
    is_solved: false,
    ...over,
  }) as unknown as CriminalCase;

describe('buildCriminalCasesWorkbook', () => {
  const cell = (ws: ReturnType<typeof sheet>, row: number, key: string) =>
    ws.getRow(row).getCell(key).value;
  const sheet = (...args: Parameters<typeof buildCriminalCasesWorkbook>) =>
    buildCriminalCasesWorkbook(...args).worksheets[0];

  it('ish ma’lumotlari, ariza raqamlari va nomlar yoziladi', () => {
    const ws = sheet(
      [
        makeCase({
          damage_amount: '350000.00',
          platform: 'TELEGRAM',
          procedural_stage: 'IN_INVESTIGATION',
          initiated_at: new Date('2026-12-23T20:00:00Z'),
          extracted_card_numbers: ['0000000000000001'],
        }),
      ],
      new Map([['cc-1', ['M01/2026-1', 'M01/2026-2']]]),
      1,
    );
    expect(cell(ws, 2, 'case_number')).toBe('ID0000001');
    expect(cell(ws, 2, 'damage')).toBe(350000);
    expect(cell(ws, 2, 'platform')).toBe('Telegram');
    expect(cell(ws, 2, 'stage')).toBe('Faol tergovda');
    // Toshkent vaqti bo'yicha kun
    expect(cell(ws, 2, 'initiated_at')).toBe('24.12.2026');
    expect(cell(ws, 2, 'applications_count')).toBe(2);
    expect(cell(ws, 2, 'applications')).toBe('M01/2026-1, M01/2026-2');
    // Karta raqami matn bo'lib qoladi, Excel uni yaxlitlamaydi
    expect(cell(ws, 2, 'cards')).toBe('0000000000000001');
  });

  it('zarar kiritilmagan bo‘lsa 0 emas, bo‘sh; jami faqat so‘mdagi zarar', () => {
    const ws = sheet([makeCase({}), makeCase({ damage_amount: '10' })], new Map(), 2);
    expect(cell(ws, 2, 'damage')).toBeNull();
    expect(cell(ws, 4, 'damage')).toEqual({ formula: 'SUMIF(J2:J3,"UZS",I2:I3)' });
  });

  it('formula bo‘lib ishlaydigan matn zararsizlantiriladi', () => {
    const ws = sheet([makeCase({ fabula: '=HYPERLINK("x")' })], new Map(), 1);
    expect(cell(ws, 2, 'fabula')).toBe('\'=HYPERLINK("x")');
  });

  it('chegaradan oshsa faylning o‘zida ogohlantiradi', () => {
    const ws = sheet([makeCase({})], new Map(), 12_000);
    expect(cell(ws, 4, 'case_number')).toEqual(expect.stringContaining('12000 ta ishdan 1 tasi'));
  });
});

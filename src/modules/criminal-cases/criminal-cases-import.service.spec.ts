import * as fs from 'node:fs';
import * as path from 'node:path';

import * as ExcelJS from 'exceljs';

import {
  buildCriminalCaseSearchLatin,
  extractCardNumbersFromText,
  parseExcelDateFlexible,
  parseSolvedBoolean,
} from './criminal-cases.utils';
import { CriminalCasesImportService, parseDetectedArticles } from './criminal-cases-import.service';
import type { CriminalCase } from './entities/criminal-case.entity';

const makeWorkbookBuffer = async (caseNum: string, cardStatus: string, externalId = 5877663) => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet');
  ws.addRow(['Ҳисобга олинган жиноятлар рўйхати']);
  ws.addRow([]);
  ws.addRow([]);
  ws.addRow([]);
  ws.addRow([
    'id',
    'Ҳисоб',
    'ЖИ рақами',
    'ЖК 25 м.',
    'ЖК моддаси',
    'қисми',
    'банди',
    'Содир этилган вақти',
    'Қўзғатиш ёки рад этиш (б/в)',
    'Қўзғатилган вақти',
    'Рўйхатга олинган сана',
    'Вилоят',
    'туман',
    'махалла',
    'Карточка статуси',
    'Тергов натижаси',
    'Тавсифи',
    'Таснифи',
    'Орган',
    'Кимнинг иш юритувида ФИШ',
    'Жиноят матни',
    'Сектор',
    'Маҳалла ҳудудида',
    'Жамоат жойи',
    'Махсус',
    'Миллий гвардия ҳудуд тури',
    'Миллий гвардия ҳудуд номи',
    'Махсус объект ёки ЖИЭМ ҳудудида',
    'ИИБ ',
    'Кибер ',
    'Бозор ҳудуди ',
    'Кибер жиноят тумани',
    'ИИО',
    'Қўзғатишни рад қилган орган',
    'Cодир этилган соати',
    'Жиноят фош этилганми',
  ]);
  ws.addRow([
    externalId,
    'Асосий',
    caseNum,
    null,
    '168-модда',
    '3-қисми',
    'г',
    '16.05.2026',
    'Жиноят иши қўзғатилган',
    '12.06.2026',
    '12.06.2026 22:00:30',
    'Қашқадарё вилояти',
    'Косон тумани',
    'Казокли МФЙ',
    cardStatus,
    null,
    'Оғир',
    'Ахборот технологияларидан фойдаланиб содир этилган',
    'Косон тумани ИИБ Тергов бўлинмаси',
    'Суриштирувчи TILOVMURODOVA DINORA NUSRAT QIZI',
    'Фуқаро Тилововнинг 8600 0417 2046 8516 картасидан пул ечилган',
    2,
    'Ҳа',
    null,
    null,
    null,
    null,
    null,
    'Ҳа',
    'Ҳа',
    null,
    'Қарши шаҳри',
    'Ҳа',
    null,
    'Тунда',
    'Йўқ',
  ]);
  return Buffer.from(await wb.xlsx.writeBuffer());
};

describe('CriminalCasesImportService & Utils', () => {
  it('extracts unique 16-digit card numbers from fabula text without duplicates', () => {
    const fabula =
      'Фуқаро Тилововнинг 8600 0417 2046 8516 ва 9860-1201-3344-5566 карталаридан, шунингдек 8600041720468516 рақамидан пул ечилган (тел: 998901234567).';
    expect(extractCardNumbersFromText(fabula)).toEqual(['8600041720468516', '9860120133445566']);
  });

  it('builds dual-script Latin search text while preserving verbatim fabula separately', () => {
    const search = buildCriminalCaseSearchLatin({
      external_stat_id: '5877663',
      case_number: 'M0011/2026-232',
      previous_case_numbers: [
        { number: 'ID998740', replaced_by: 'M0011/2026-232', replaced_at: '2026-06-20T00:00:00Z' },
      ],
      fabula: 'Тиловов Жасур 8600 0417 2046 8516 картасидан',
    });
    expect(search).toContain('Tilovov Jasur');
    expect(search).toContain('ID998740');
    expect(search).toContain('M0011/2026-232');
  });

  it('parses 1-Shakl DD.MM.YYYY and DD.MM.YYYY HH:mm:ss dates and solved flags', () => {
    const d1 = parseExcelDateFlexible('16.05.2026');
    expect(d1).toBeInstanceOf(Date);
    expect(d1?.getUTCFullYear()).toBe(2026);

    const d2 = parseExcelDateFlexible('12.06.2026 22:00:30');
    expect(d2).toBeInstanceOf(Date);

    expect(parseSolvedBoolean('Ҳа')).toBe(true);
    expect(parseSolvedBoolean('Йўқ')).toBe(false);
    expect(parseSolvedBoolean('Ha')).toBe(true);
  });

  it('reads Excel Date/serial/ISO cells as Tashkent wall-clock time', () => {
    // ExcelJS Date: wall-clock 2026-12-01 00:00 stored as UTC components
    expect(parseExcelDateFlexible(new Date('2026-12-01T00:00:00Z'))?.toISOString()).toBe(
      '2026-11-30T19:00:00.000Z',
    );
    expect(parseExcelDateFlexible(new Date('2026-12-01T14:30:00Z'))?.toISOString()).toBe(
      '2026-12-01T09:30:00.000Z',
    );
    // serial 46357 = 2026-12-01
    expect(parseExcelDateFlexible(46357)?.toISOString()).toBe('2026-11-30T19:00:00.000Z');
    expect(parseExcelDateFlexible(46357.5)?.toISOString()).toBe('2026-12-01T07:00:00.000Z');
    // zone-less ISO strings are Tashkent
    expect(parseExcelDateFlexible('2026-12-01')?.toISOString()).toBe('2026-11-30T19:00:00.000Z');
    expect(parseExcelDateFlexible('2026-12-01 10:15:00')?.toISOString()).toBe(
      '2026-12-01T05:15:00.000Z',
    );
    // explicit offset is respected
    expect(parseExcelDateFlexible('2026-12-01T10:00:00Z')?.toISOString()).toBe(
      '2026-12-01T10:00:00.000Z',
    );
  });

  function createHarness() {
    const storedCases: CriminalCase[] = [];
    const storedDistricts: Array<{ id: string; name: string }> = [
      { id: 'dist-koson', name: 'Koson tumani' },
      { id: 'dist-qarshi', name: 'Qarshi shahri' },
    ];
    const storedCrimes: Array<{ id: string; article: string; title: string }> = [
      { id: 'crime-168', article: '168-modda', title: 'Firibgarlik' },
      { id: 'crime-169', article: '169-modda', title: "O'g'rilik" },
    ];
    const syncedUpdates: Array<{ ccId: string; oldNum: string; newNum: string }> = [];

    let seq = 1;
    const criminalCaseRepo = {
      findOne: jest.fn(({ where }: { where: Record<string, unknown> }) => {
        const extCond = where.external_stat_id as { _type?: string } | string | undefined;
        const caseCond = where.case_number as { _value?: string } | string | undefined;
        const caseVal =
          typeof caseCond === 'string'
            ? caseCond.toLowerCase()
            : typeof caseCond?._value === 'string'
              ? caseCond._value.toLowerCase()
              : null;

        if (typeof extCond === 'string') {
          return Promise.resolve(
            storedCases.find((c) => c.external_stat_id === extCond && !c.is_deleted) || null,
          );
        }
        if (caseVal) {
          const requireNullExt = Boolean(
            extCond && typeof extCond === 'object' && extCond._type === 'isNull',
          );
          return Promise.resolve(
            storedCases.find(
              (c) =>
                !c.is_deleted &&
                (c.case_number || '').toLowerCase() === caseVal &&
                (!requireNullExt || c.external_stat_id == null),
            ) || null,
          );
        }
        return Promise.resolve(null);
      }),
      find: jest.fn(({ where }: { where: Record<string, unknown> }) => {
        const ids = (where.external_stat_id as { _type?: string; _value?: unknown })?._value;
        if (Array.isArray(ids)) {
          return Promise.resolve(storedCases.filter((c) => ids.includes(c.external_stat_id)));
        }
        const caseVal = (where.case_number as { _value?: string })?._value?.toLowerCase();
        const notExt = (where.external_stat_id as { _type?: string; _value?: string })?._value;
        const committed = where.committed_at as Date | { _type?: string };
        return Promise.resolve(
          storedCases.filter(
            (c) =>
              !c.is_deleted &&
              (c.case_number || '').toLowerCase() === caseVal &&
              c.external_stat_id !== notExt &&
              (committed instanceof Date
                ? c.committed_at?.getTime() === committed.getTime()
                : c.committed_at == null),
          ),
        );
      }),
      create: jest.fn((data: Partial<CriminalCase>) => ({
        id: `cc-${seq++}`,
        is_deleted: false,
        previous_case_numbers: [],
        extracted_card_numbers: [],
        stat_flags: {},
        ...data,
      })),
      save: jest.fn((entity: CriminalCase) => {
        const idx = storedCases.findIndex((c) => c.id === entity.id);
        if (idx >= 0) {
          storedCases[idx] = { ...entity } as CriminalCase;
          return Promise.resolve(storedCases[idx]);
        }
        storedCases.push({ ...entity } as CriminalCase);
        return Promise.resolve(entity);
      }),
    };

    const applicationRepo = {
      createQueryBuilder: jest.fn(() => {
        let newNum = '';
        let ccId = '';
        let oldNum = '';
        const qb = {
          update: () => qb,
          set: (v: { decision_number: string }) => {
            newNum = v.decision_number;
            return qb;
          },
          where: (_sql: string, params: { ccId: string }) => {
            ccId = params.ccId;
            return qb;
          },
          andWhere: (_sql: string, params: { oldNum: string }) => {
            oldNum = params.oldNum;
            return qb;
          },
          execute: () => {
            syncedUpdates.push({ ccId, oldNum, newNum });
            return Promise.resolve({ affected: 2 });
          },
        };
        return qb;
      }),
    };

    const districtRepo = {
      find: jest.fn(() => Promise.resolve(storedDistricts)),
      create: jest.fn((d: { name: string }) => ({ id: `dist-${seq++}`, ...d })),
      save: jest.fn((d: { id: string; name: string }) => Promise.resolve(d)),
      findOne: jest.fn(() => Promise.resolve(null)),
    };

    const neighborhoodRepo = {
      findOne: jest.fn(() => Promise.resolve(null)),
      create: jest.fn((n: { district_id: string; name: string }) => ({ id: `nb-${seq++}`, ...n })),
      save: jest.fn((n: { id: string; district_id: string; name: string }) => Promise.resolve(n)),
    };

    const crimeRepo = {
      find: jest.fn(() => Promise.resolve(storedCrimes)),
      create: jest.fn((c: { article: string; title: string }) => ({ id: `crime-${seq++}`, ...c })),
      save: jest.fn((c: { id: string; article: string; title: string }) => Promise.resolve(c)),
      findOne: jest.fn(() => Promise.resolve(null)),
    };

    const userRepo = {
      findOne: jest.fn(() => Promise.resolve({ id: 'user-1', auth_id: 'auth-1' })),
    };

    const organsService = {
      findOrCreate: jest.fn(({ name }: { name: string }) => Promise.resolve({ id: `org-1`, name })),
    };

    const investigatorsService = {
      findOrCreate: jest.fn(({ full_name }: { full_name: string }) =>
        Promise.resolve({
          id: `inv-1`,
          full_name,
        }),
      ),
    };

    const storedDetected: Array<{
      id: string;
      external_stat_id: string | null;
      case_number: string | null;
      decision_number?: string | null;
      previous_decision_numbers?: Array<{ number: string }>;
      district_id?: string | null;
      description?: string | null;
      crime_gravity?: string | null;
      sector?: number | null;
      is_deleted: boolean;
    }> = [];
    let ajSeq = 0;
    const detectedCrimeRepo = {
      manager: {
        getRepository: () => ({ findOne: () => Promise.resolve({ id: 'status-1' }) }),
        transaction: (run: (m: unknown) => Promise<unknown>) =>
          run({
            query: (sql: string) =>
              Promise.resolve(sql.includes('MAX(') ? [{ max_seq: ajSeq++ }] : []),
            save: (e: (typeof storedDetected)[number]) => detectedCrimeRepo.save(e),
          }),
      },
      findOne: jest.fn(({ where }: { where: Record<string, unknown> }) => {
        const ext = where.external_stat_id;
        if (typeof ext === 'string') {
          return Promise.resolve(
            storedDetected.find((d) => d.external_stat_id === ext && !d.is_deleted) || null,
          );
        }
        return Promise.resolve(null);
      }),
      find: jest.fn(() => Promise.resolve([])),
      create: jest.fn((data: Record<string, unknown>) => ({
        id: `dc-${seq++}`,
        is_deleted: false,
        ...data,
      })),
      save: jest.fn((entity: (typeof storedDetected)[number]) => {
        const idx = storedDetected.findIndex((d) => d.id === entity.id);
        if (idx >= 0) storedDetected[idx] = { ...entity };
        else storedDetected.push({ ...entity });
        return Promise.resolve(entity);
      }),
    };

    const service = new CriminalCasesImportService(
      criminalCaseRepo as never,
      applicationRepo as never,
      districtRepo as never,
      neighborhoodRepo as never,
      crimeRepo as never,
      userRepo as never,
      organsService as never,
      investigatorsService as never,
      undefined,
      detectedCrimeRepo as never,
    );

    return {
      service,
      storedCases,
      storedDetected,
      storedDistricts,
      storedCrimes,
      syncedUpdates,
    };
  }

  it('upserts by external_stat_id, archives temporary ID -> official case_number, preserves verbatim fabula, and syncs linked applications', async () => {
    const { service, storedCases, syncedUpdates } = createHarness();

    // 1-import: vaqtinchalik ID998649 bilan
    const buf1 = await makeWorkbookBuffer('ID998649', 'Янги');
    const res1 = await service.importExcel(buf1, { sub: 'auth-1' } as never);
    expect(res1.detectedHeaderRow).toBe(5);
    expect(res1.createdCount).toBe(1);
    expect(res1.updatedCount).toBe(0);
    expect(res1.errorCount).toBe(0);
    expect(storedCases).toHaveLength(1);
    expect(storedCases[0].case_number).toBe('ID998649');
    expect(storedCases[0].district_id).toBe('dist-koson');
    expect(storedCases[0].cyber_district_id).toBe('dist-qarshi');
    expect(storedCases[0].crime_id).toBe('crime-168');
    // Verbatim Cyrillic fabula preserved
    expect(storedCases[0].fabula).toContain('Фуқаро Тилововнинг');
    expect(storedCases[0].extracted_card_numbers).toEqual(['8600041720468516']);

    // 2-import: ayni external_stat_id=5877663 endi rasmiy M0011/2026-232 raqamini oldi
    const buf2 = await makeWorkbookBuffer('M0011/2026-232', 'Раҳбар тасдиқлаган');
    const res2 = await service.importExcel(buf2, { sub: 'auth-1' } as never);
    expect(res2.createdCount).toBe(0);
    expect(res2.updatedCount).toBe(1);
    expect(res2.caseNumberChangedCount).toBe(1);
    expect(storedCases).toHaveLength(1); // Dublikat yaratilmadi!
    expect(storedCases[0].case_number).toBe('M0011/2026-232');
    expect(storedCases[0].card_approval_status).toBe('Раҳбар тасдиқлаган');
    expect(storedCases[0].previous_case_numbers).toHaveLength(1);
    expect(storedCases[0].previous_case_numbers[0].number).toBe('ID998649');
    expect(storedCases[0].previous_case_numbers[0].replaced_by).toBe('M0011/2026-232');
    expect(syncedUpdates).toEqual([
      { ccId: storedCases[0].id, oldNum: 'ID998649', newNum: 'M0011/2026-232' },
    ]);
  });

  it('imports the real sample tahliliy_hisobot (11).xlsx file cleanly if present', async () => {
    const samplePath = path.resolve(process.cwd(), '..', 'tahliliy_hisobot (11).xlsx');
    if (!fs.existsSync(samplePath)) {
      return;
    }

    const { service, storedCases } = createHarness();
    const buffer = fs.readFileSync(samplePath);
    const res = await service.importExcel(buffer, { sub: 'auth-1' } as never);

    expect(res.detectedHeaderRow).toBe(5);
    expect(res.totalRows).toBeGreaterThan(0);
    expect(res.errorCount).toBe(0);
    expect(res.createdCount).toBe(res.totalRows);
    expect(storedCases.length).toBe(res.totalRows);
    expect(storedCases[0].external_stat_id).toBeTruthy();
    expect(storedCases[0].case_number).toBeTruthy();
    expect(storedCases[0].fabula).toBeTruthy();
  });

  it('keeps distinct 1-Shakl episodes with different external_stat_id even when sharing the same case_number', async () => {
    const { service, storedCases } = createHarness();
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Sheet');
    ws.addRow(['Ҳисобга олинган жиноятлар рўйхати']);
    ws.addRow([]);
    ws.addRow([]);
    ws.addRow([]);
    ws.addRow(['id', 'Ҳисоб', 'ЖИ рақами', 'ЖК моддаси', 'туман', 'Жиноят матни']);
    ws.addRow([
      5877663,
      'Асосий',
      '104011/2026-288нт',
      '168-модда',
      'Косон тумани',
      '1-эпизод 8600 0417 2046 8516',
    ]);
    ws.addRow([
      5877664,
      'Асосий',
      '104011/2026-288нт',
      '168-модда',
      'Косон тумани',
      '2-эпизод 8600 0417 2046 8516',
    ]);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());

    const res = await service.importExcel(buf, { sub: 'auth-1' } as never);
    expect(res.createdCount).toBe(2);
    expect(res.updatedCount).toBe(0);
    expect(storedCases).toHaveLength(2);
    expect(storedCases.map((c) => c.external_stat_id)).toEqual(['5877663', '5877664']);
  });

  describe('article routing to detected crimes (no cross-table duplicates)', () => {
    const ARTICLE_KEY = '168-modda';

    it('routes selected article rows to detected crimes and counts them in progress', async () => {
      const { service, storedCases, storedDetected } = createHarness();
      const progress: number[] = [];
      const res = await service.importExcel(
        await makeWorkbookBuffer('ID1', 'Янги', 111),
        { sub: 'auth-1' } as never,
        (p) => progress.push(p.processedRows),
        { detectedArticles: [ARTICLE_KEY] },
      );
      expect(res.detectedCreatedCount).toBe(1);
      expect(res.createdDetectedIds).toHaveLength(1);
      expect(storedDetected).toHaveLength(1);
      expect(storedCases).toHaveLength(0);
      // `continue` bilan o'tilgan qator ham progressda hisoblanadi
      expect(progress).toContain(1);
    });

    const makeEpisodes = async (jiNumber: string, article = '278/8-модда') => {
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('Sheet');
      ws.addRow(['id', 'ЖИ рақами', 'ЖК моддаси', 'туман', 'Жиноят матни', 'Таснифи', 'Сектор']);
      ws.addRow([901, jiNumber, article, 'Косон тумани', '1-эпизод', 'x', 2]);
      ws.addRow([902, jiNumber, article, 'Косон тумани', '2-эпизод', 'x', 0]);
      ws.addRow([903, 'M-1', '169-модда', 'Косон тумани', 'бошқа', 'x', 0]);
      ws.addRow(['Жами', null, null, null, null, null, null]);
      return Buffer.from(await wb.xlsx.writeBuffer());
    };

    it('keeps every episode of one J.I. number: it goes to decision_number, the inner code stays unique', async () => {
      const { service, storedCases, storedDetected } = createHarness();
      const preview = await service.previewArticles(await makeEpisodes('J-55'));
      const key = preview.articles.find((a) => a.label.startsWith('278/8'))!.key;
      expect(preview.totalRows).toBe(3);

      const res = await service.importExcel(
        await makeEpisodes('J-55'),
        { sub: 'auth-1' } as never,
        undefined,
        { detectedArticles: [key] },
      );
      expect(res.errors).toEqual([]);
      expect(res.detectedCreatedCount).toBe(2);
      expect(storedCases).toHaveLength(1);
      expect(storedDetected.map((d) => d.decision_number)).toEqual(['J-55', 'J-55']);
      expect(new Set(storedDetected.map((d) => d.case_number)).size).toBe(2);
      expect(storedDetected[0].case_number).toMatch(/^AJ-\d{4}-0001$/);
      expect(storedDetected[0].sector).toBe(2);
    });

    it('updates routed rows on re-import and keeps the old J.I. number in history', async () => {
      const { service, storedDetected } = createHarness();
      const opts = { detectedArticles: ['278/8-modda'] };
      const user = { sub: 'auth-1' } as never;
      await service.importExcel(await makeEpisodes('ID-1'), user, undefined, opts);
      const res = await service.importExcel(await makeEpisodes('J-55'), user, undefined, opts);
      expect(res.detectedCreatedCount).toBe(0);
      expect(res.detectedUpdatedCount).toBe(2);
      expect(storedDetected).toHaveLength(2);
      expect(storedDetected[0].decision_number).toBe('J-55');
      expect(storedDetected[0].previous_decision_numbers?.[0].number).toBe('ID-1');
    });

    it('routes rows without an article when that group is chosen', async () => {
      const { service, storedDetected } = createHarness();
      const file = await makeEpisodes('J-55', '');
      const preview = await service.previewArticles(file);
      const group = preview.articles.find((a) => a.count === 2)!;
      await service.importExcel(file, { sub: 'auth-1' } as never, undefined, {
        detectedArticles: [group.key],
      });
      expect(storedDetected).toHaveLength(2);
    });

    it('parses the chosen articles from the upload form', () => {
      expect(parseDetectedArticles('["168-modda", 5]')).toEqual(['168-modda']);
      expect(parseDetectedArticles('168-modda, 169-modda')).toEqual(['168-modda', '169-modda']);
      expect(parseDetectedArticles(' ')).toBeUndefined();
    });

    it('skips routing when the same stat ID already exists as a criminal case', async () => {
      const { service, storedCases, storedDetected } = createHarness();
      await service.importExcel(await makeWorkbookBuffer('ID1', 'Янги', 222), {
        sub: 'auth-1',
      } as never);
      expect(storedCases).toHaveLength(1);

      const res = await service.importExcel(
        await makeWorkbookBuffer('ID1', 'Янги', 222),
        { sub: 'auth-1' } as never,
        undefined,
        { detectedArticles: [ARTICLE_KEY] },
      );
      expect(storedDetected).toHaveLength(0);
      expect(storedCases).toHaveLength(1);
      expect(res.crossTableConflictCount).toBe(1);
      expect(res.skippedCount).toBe(1);
      expect(res.errors[0].message).toContain('Jinoyat ishlari');
    });

    it('does not create a criminal case for a stat ID already routed to detected crimes', async () => {
      const { service, storedCases, storedDetected } = createHarness();
      await service.importExcel(
        await makeWorkbookBuffer('ID1', 'Янги', 333),
        { sub: 'auth-1' } as never,
        undefined,
        { detectedArticles: [ARTICLE_KEY] },
      );
      expect(storedDetected).toHaveLength(1);

      const res = await service.importExcel(await makeWorkbookBuffer('ID1', 'Янги', 333), {
        sub: 'auth-1',
      } as never);
      expect(storedCases).toHaveLength(0);
      expect(res.createdCount).toBe(0);
      expect(res.crossTableConflictCount).toBe(1);
      expect(res.errors[0].message).toContain('Aniqlangan jinoyatlar');
    });
  });
  describe('re-issued stat ID fingerprint guard and manual value preservation', () => {
    const makeSimpleBuffer = async (
      rows: Array<Array<string | number | null>>,
    ): Promise<Buffer> => {
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('Sheet');
      ws.addRow(['Ҳисобга олинган жиноятлар рўйхати']);
      ws.addRow([]);
      ws.addRow([]);
      ws.addRow([]);
      ws.addRow([
        'id',
        'ЖИ рақами',
        'ЖК моддаси',
        'қисми',
        'Содир этилган вақти',
        'туман',
        'Жиноят матни',
      ]);
      for (const r of rows) ws.addRow(r);
      return Buffer.from(await wb.xlsx.writeBuffer());
    };

    it('updates the existing case (no second row) when the same case is re-issued under a new stat ID', async () => {
      const { service, storedCases } = createHarness();
      const row = (id: number) => [
        id,
        'M1/2026-1',
        '168-модда',
        '2-қисми',
        '16.05.2026',
        'Косон тумани',
        'Фуқаро Иванов 5 000 000 сўм зарар кўрган',
      ];
      await service.importExcel(await makeSimpleBuffer([row(111)]), { sub: 'auth-1' } as never);
      expect(storedCases).toHaveLength(1);

      const res = await service.importExcel(await makeSimpleBuffer([row(222)]), {
        sub: 'auth-1',
      } as never);
      expect(res.createdCount).toBe(0);
      expect(res.updatedCount).toBe(1);
      expect(storedCases).toHaveLength(1);
      expect(storedCases[0].external_stat_id).toBe('222');
      expect(storedCases[0].previous_external_stat_ids).toEqual(['111']);
    });

    it('matches a re-issued case even when the stored damage came from an older parser', async () => {
      const { service, storedCases } = createHarness();
      const row = (id: number) => [
        id,
        'M3/2026-3',
        '168-модда',
        '2-қисми',
        '16.05.2026',
        'Косон тумани',
        'Жами 16 млн сўм зарар, шундан 500 000 сўмни ўтказган',
      ];
      await service.importExcel(await makeSimpleBuffer([row(111)]), { sub: 'auth-1' } as never);
      storedCases[0].damage_amount = '500000.00'; // eski parser natijasi
      const res = await service.importExcel(await makeSimpleBuffer([row(222)]), {
        sub: 'auth-1',
      } as never);
      expect(res.createdCount).toBe(0);
      expect(storedCases).toHaveLength(1);
      expect(storedCases[0].external_stat_id).toBe('222');
      expect(storedCases[0].previous_external_stat_ids).toEqual(['111']);
    });

    it('does not merge two rows when both stat IDs are present in the same file', async () => {
      const { service, storedCases } = createHarness();
      const row = (id: number) => [
        id,
        'M4/2026-4',
        '168-модда',
        '2-қисми',
        '16.05.2026',
        'Косон тумани',
        'Бир хил матн',
      ];
      await service.importExcel(await makeSimpleBuffer([row(111)]), { sub: 'auth-1' } as never);
      const res = await service.importExcel(await makeSimpleBuffer([row(111), row(222)]), {
        sub: 'auth-1',
      } as never);
      expect(res.createdCount).toBe(1);
      expect(storedCases.map((c) => c.external_stat_id).sort()).toEqual(['111', '222']);
    });

    it('still inserts a new row when the fabula differs (different episode)', async () => {
      const { service, storedCases } = createHarness();
      const row = (id: number, fabula: string) => [
        id,
        'M1/2026-1',
        '168-модда',
        '2-қисми',
        '16.05.2026',
        'Косон тумани',
        fabula,
      ];
      await service.importExcel(await makeSimpleBuffer([row(111, 'Биринчи эпизод')]), {
        sub: 'auth-1',
      } as never);
      const res = await service.importExcel(await makeSimpleBuffer([row(222, 'Иккинчи эпизод')]), {
        sub: 'auth-1',
      } as never);
      expect(res.createdCount).toBe(1);
      expect(storedCases).toHaveLength(2);
    });

    it('keeps manually set district/crime_part/fabula when the re-import row has them empty', async () => {
      const { service, storedCases } = createHarness();
      await service.importExcel(
        await makeSimpleBuffer([
          [333, 'M2/2026-2', '168-модда', '1-қисми', '16.05.2026', 'Косон тумани', 'Матн'],
        ]),
        { sub: 'auth-1' } as never,
      );
      expect(storedCases).toHaveLength(1);
      storedCases[0].district_id = 'manual-district';
      storedCases[0].crime_part = '3-қисми';

      const res = await service.importExcel(
        await makeSimpleBuffer([
          [333, 'M2/2026-2', '168-модда', null, '16.05.2026', 'Номаълум туман', null],
        ]),
        { sub: 'auth-1' } as never,
      );
      expect(res.updatedCount).toBe(1);
      expect(storedCases[0].district_id).toBe('manual-district');
      expect(storedCases[0].crime_part).toBe('3-қисми');
      expect(storedCases[0].fabula).toBe('Матн');
    });
  });
});

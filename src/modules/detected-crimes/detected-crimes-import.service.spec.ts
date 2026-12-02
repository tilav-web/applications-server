import * as fs from 'node:fs';
import * as path from 'node:path';

import * as ExcelJS from 'exceljs';
import type { Repository } from 'typeorm';

import { Role } from '../../common/enums/role.enum';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import type { Crime } from '../applications/crimes/crime.entity';
import type { DecisionType } from '../applications/decision-types/decision-type.entity';
import type { District } from '../applications/districts/district.entity';
import type { Neighborhood } from '../applications/neighborhoods/neighborhood.entity';
import type { User } from '../users/user.entity';
import { DetectedCrimesImportService } from './detected-crimes-import.service';
import type { DetectedCrime } from './entities/detected-crime.entity';
import type { DetectedCrimeStatus } from './entities/detected-crime-status.entity';
import type { DetectionSource } from './entities/detection-source.entity';
import type { InvestigatingOrgan } from './entities/investigating-organ.entity';
import type { Investigator } from './entities/investigator.entity';
import { InvestigatingOrgansService } from './investigating-organs.service';
import { InvestigatorsService, parseInvestigatorRawLabel } from './investigators.service';

const ADMIN_USER: JwtAccessPayload = {
  sub: 'auth-admin',
  username: 'admin',
  role: Role.ADMIN,
};

async function buildStatWorkbookBuffer(
  rows: Array<{
    id?: string | number | null;
    ji: string;
    article: string;
    part: string;
    band: string;
    committedAt: string;
    initiatedAt: string;
    registeredAt: string;
    district: string;
    mahalla: string;
    cardStatus: string;
    gravity: string;
    organ: string;
    investigator: string;
    fabula: string;
    sector: number;
    hourNote: string;
    isSolved: string | null;
  }>,
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet');
  ws.getCell('A1').value = 'Ҳисобга олинган жиноятлар рўйхати';
  ws.getRow(5).values = [
    undefined,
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
  ];

  rows.forEach((r, idx) => {
    ws.getRow(6 + idx).values = [
      undefined,
      r.id ?? null,
      'Асосий',
      r.ji,
      null,
      r.article,
      r.part,
      r.band,
      r.committedAt,
      'Жиноят иши қўзғатилган',
      r.initiatedAt,
      r.registeredAt,
      'Қашқадарё вилояти',
      r.district,
      r.mahalla,
      r.cardStatus,
      null,
      r.gravity,
      'Ахборот технологияларидан фойдаланиб содир этилган',
      r.organ,
      r.investigator,
      r.fabula,
      r.sector,
      1,
      null,
      1,
      null,
      null,
      null,
      null,
      1,
      null,
      r.district,
      1,
      null,
      r.hourNote,
      r.isSolved,
    ];
  });

  const arrayBuf = await wb.xlsx.writeBuffer();
  return Buffer.from(arrayBuf);
}

describe('DetectedCrimesImportService (1-Shakl / tahliliy_hisobot & Bulk JI Update)', () => {
  let importService: DetectedCrimesImportService;
  let storedCrimes: DetectedCrime[];
  let storedNeighborhoods: Neighborhood[];
  let storedCrimeArticles: Crime[];
  let storedOrgans: InvestigatingOrgan[];
  let storedInvestigators: Investigator[];
  let seqCounter: number;

  const qashqadaryoDistricts: District[] = [
    { id: 'd-koson', name: 'Koson t.', region: { code: 'QASHQADARYO' } } as District,
    { id: 'd-mirishkor', name: 'Mirishkor t.', region: { code: 'QASHQADARYO' } } as District,
    { id: 'd-kokdala', name: "Ko'kdala t.", region: { code: 'QASHQADARYO' } } as District,
    { id: 'd-qarshi-sh', name: 'Qarshi sh.', region: { code: 'QASHQADARYO' } } as District,
    { id: 'd-qarshi-t', name: 'Qarshi t.', region: { code: 'QASHQADARYO' } } as District,
    { id: 'd-guzor', name: "G'uzor t.", region: { code: 'QASHQADARYO' } } as District,
  ];

  beforeEach(() => {
    storedCrimes = [];
    storedNeighborhoods = [
      {
        id: 'n-xonobod',
        name: 'Xonobod MFY',
        district_id: 'd-qarshi-t',
        sector: null,
      } as Neighborhood,
    ];
    storedCrimeArticles = [];
    storedOrgans = [];
    storedInvestigators = [];
    seqCounter = 0;

    const crimeCaseRepo = {
      find: jest.fn(() =>
        Promise.resolve(
          storedCrimes.map((c) => ({
            ...c,
            crime: storedCrimeArticles.find((a) => a.id === c.crime_id) || null,
            district: qashqadaryoDistricts.find((d) => d.id === c.district_id) || null,
            neighborhood: storedNeighborhoods.find((n) => n.id === c.neighborhood_id) || null,
            investigating_organ:
              storedOrgans.find((o) => o.id === c.investigating_organ_id) || null,
            investigator: storedInvestigators.find((i) => i.id === c.investigator_id) || null,
          })),
        ),
      ),
      create: jest.fn((d: Partial<DetectedCrime>) => ({ ...d }) as DetectedCrime),
      save: jest.fn((entity: DetectedCrime) => {
        if (!entity.id) {
          entity.id = `dc-${storedCrimes.length + 1}`;
          storedCrimes.push(entity);
        } else {
          const idx = storedCrimes.findIndex((x) => x.id === entity.id);
          if (idx >= 0) storedCrimes[idx] = entity;
        }
        return Promise.resolve(entity);
      }),
      manager: {
        query: jest.fn(() => {
          const cur = seqCounter;
          seqCounter += 1;
          return Promise.resolve([{ max_seq: cur }]);
        }),
      },
    };

    const districtRepo = {
      find: jest.fn(() => Promise.resolve(qashqadaryoDistricts)),
    };

    const neighborhoodRepo = {
      find: jest.fn(({ where }: { where?: { district_id?: string } }) =>
        Promise.resolve(
          where?.district_id
            ? storedNeighborhoods.filter((n) => n.district_id === where.district_id)
            : storedNeighborhoods,
        ),
      ),
      create: jest.fn((d: Partial<Neighborhood>) => ({ ...d }) as Neighborhood),
      save: jest.fn((n: Neighborhood) => {
        if (!n.id) {
          n.id = `nb-${storedNeighborhoods.length + 1}`;
          storedNeighborhoods.push(n);
        } else {
          const idx = storedNeighborhoods.findIndex((x) => x.id === n.id);
          if (idx >= 0) storedNeighborhoods[idx] = n;
        }
        return Promise.resolve(n);
      }),
    };

    const crimeRepo = {
      find: jest.fn(() => Promise.resolve(storedCrimeArticles)),
      create: jest.fn((d: Partial<Crime>) => ({ ...d }) as Crime),
      save: jest.fn((c: Crime) => {
        c.id = `cr-${storedCrimeArticles.length + 1}`;
        storedCrimeArticles.push(c);
        return Promise.resolve(c);
      }),
    };

    const decisionTypeRepo = {
      find: jest.fn(() =>
        Promise.resolve([
          {
            id: 'dt-ji',
            name: "Jinoyat ishi qo'zg'atilgan (X/Y)",
            is_active: true,
          } as DecisionType,
        ]),
      ),
      create: jest.fn((d: Partial<DecisionType>) => ({ ...d }) as DecisionType),
      save: jest.fn((d: DecisionType) => Promise.resolve({ id: 'dt-new', ...d })),
    };

    const crimeStatusRepo = {
      find: jest.fn(() =>
        Promise.resolve([
          { id: 'cst-tergov', code: 'TERGOVGA_YUBORILDI', name: 'Tergovga yuborildi' },
        ]),
      ),
    };

    const detectionSourceRepo = {
      find: jest.fn(() =>
        Promise.resolve([{ id: 'src-cyber', code: 'CYBER_MONITORING', name: 'Kiber-monitoring' }]),
      ),
    };

    const organRepo = {
      findOne: jest.fn(({ where }: { where: Array<{ name: { _value?: string } | string }> }) => {
        const targets = Array.isArray(where) ? where : [where];
        return Promise.resolve(
          storedOrgans.find((o) =>
            targets.some((w) => {
              const raw = typeof w.name === 'string' ? w.name : w.name?._value || '';
              return o.name.toLowerCase() === raw.toLowerCase();
            }),
          ) || null,
        );
      }),
      create: jest.fn((d: Partial<InvestigatingOrgan>) => ({ ...d }) as InvestigatingOrgan),
      save: jest.fn((o: InvestigatingOrgan) => {
        if (!o.id) {
          o.id = `org-${storedOrgans.length + 1}`;
          storedOrgans.push(o);
        }
        return Promise.resolve(o);
      }),
    };

    const investigatorRepo = {
      findOne: jest.fn(
        ({ where }: { where: Array<{ full_name: { _value?: string } | string }> }) => {
          const targets = Array.isArray(where) ? where : [where];
          return Promise.resolve(
            storedInvestigators.find((inv) =>
              targets.some((w) => {
                const raw =
                  typeof w.full_name === 'string' ? w.full_name : w.full_name?._value || '';
                return inv.full_name.toLowerCase() === raw.toLowerCase();
              }),
            ) || null,
          );
        },
      ),
      create: jest.fn((d: Partial<Investigator>) => ({ ...d }) as Investigator),
      save: jest.fn((inv: Investigator) => {
        if (!inv.id) {
          inv.id = `inv-${storedInvestigators.length + 1}`;
          storedInvestigators.push(inv);
        }
        return Promise.resolve(inv);
      }),
    };

    const userRepo = {
      findOne: jest.fn().mockResolvedValue({ id: 'u-admin', assigned_districts: [] }),
    };

    const organsService = new InvestigatingOrgansService(
      organRepo as unknown as Repository<InvestigatingOrgan>,
    );
    const investigatorsService = new InvestigatorsService(
      investigatorRepo as unknown as Repository<Investigator>,
    );

    importService = new DetectedCrimesImportService(
      crimeCaseRepo as unknown as Repository<DetectedCrime>,
      districtRepo as unknown as Repository<District>,
      neighborhoodRepo as unknown as Repository<Neighborhood>,
      crimeRepo as unknown as Repository<Crime>,
      decisionTypeRepo as unknown as Repository<DecisionType>,
      crimeStatusRepo as unknown as Repository<DetectedCrimeStatus>,
      detectionSourceRepo as unknown as Repository<DetectionSource>,
      organRepo as unknown as Repository<InvestigatingOrgan>,
      investigatorRepo as unknown as Repository<Investigator>,
      userRepo as unknown as Repository<User>,
      organsService,
      investigatorsService,
    );
  });

  it('parses investigator titles & full names cleanly from Cyrillic and Latin labels', () => {
    expect(parseInvestigatorRawLabel('Суриштирувчи TILOVMURODOVA DINORA NUSRAT QIZI')).toEqual({
      position: 'Surishtiruvchi',
      fullName: 'Tilovmurodova Dinora Nusrat qizi',
    });

    expect(parseInvestigatorRawLabel('Катта терговчи DJABBAROV SANJAR XAKIMOVICH')).toEqual({
      position: 'Katta tergovchi',
      fullName: 'Djabbarov Sanjar Xakimovich',
    });
  });

  it('imports initial Excel and then bulk-updates ЖИ рақами without creating duplicates (both via Stat ID and fallback)', async () => {
    const day1Buf = await buildStatWorkbookBuffer([
      {
        id: 5877663,
        ji: 'ID998740',
        article: '168-модда',
        part: '3-қисми',
        band: 'г',
        committedAt: '16.05.2026',
        initiatedAt: '12.06.2026',
        registeredAt: '12.06.2026 22:00:30',
        district: 'Косон тумани',
        mahalla: 'Казокли МФЙ',
        cardStatus: 'Янги',
        gravity: 'Оғир',
        organ: 'Ички ишлар органлари Косон тумани ИИБ Тергов бўлинмаси',
        investigator: 'Суриштирувчи TILOVMURODOVA DINORA NUSRAT QIZI',
        fabula:
          'Косон тумани Қозоқли МФЙда яшовчи Назарова Зуҳра 102 тармоғига мурожаат қилиб 7.980.000 сўм алданиб қолганлигини билдирган.',
        sector: 4,
        hourNote: 'Тунда',
        isSolved: 'Йўқ',
      },
      {
        id: 5877777,
        ji: 'ID998888',
        article: '169-модда',
        part: '3-қисми',
        band: 'б',
        committedAt: '24.05.2026',
        initiatedAt: '12.06.2026',
        registeredAt: '12.06.2026 21:55:10',
        district: 'Қарши тумани',
        mahalla: 'Хонобод МФЙ',
        cardStatus: 'Янги',
        gravity: 'Оғир',
        organ: 'Ички ишлар органлари Қарши тумани ИИБ Тергов гуруҳи',
        investigator: 'Терговчи BOTIROV BEKZOD AVAZ O‘G‘LI',
        fabula:
          'Қарши тумани Хонобод МФЙда яшовчи Йўлдошев Дили банк пластик картасидан 3 млн 374 минг сўм пуллари ечиб олинганлигини билдирган.',
        sector: 2,
        hourNote: '15:40',
        isSolved: 'Йўқ',
      },
    ]);

    const preview1 = await importService.preview(day1Buf, ADMIN_USER);
    expect(preview1.totalRows).toBe(2);
    expect(preview1.newCount).toBe(2);
    expect(preview1.errorCount).toBe(0);

    const commit1 = await importService.commit(day1Buf, ADMIN_USER);
    expect(commit1.createdCount).toBe(2);
    expect(storedCrimes).toHaveLength(2);
    expect(storedOrgans).toHaveLength(2);
    expect(storedInvestigators).toHaveLength(2);
    // Mavjud Xonobod MFY dublikat qilinmasdan sektori 2 bilan бойitildi
    expect(storedNeighborhoods.find((n) => n.id === 'n-xonobod')?.sector).toBe(2);

    // 5 kundan keyin: bir xil jinoyatlar YANGI 10 xonali ЖИ рақами bilan keladi!
    // 1-qatorda id (5877663) saqlangan, 2-qatorda hatto id ham o'zgarib ketgan (fallback tekshiruvi!)
    const day5Buf = await buildStatWorkbookBuffer([
      {
        id: 5877663,
        ji: '240102-2026-00145',
        article: '168-модда',
        part: '3-қисми',
        band: 'г',
        committedAt: '16.05.2026',
        initiatedAt: '12.06.2026',
        registeredAt: '12.06.2026 22:00:30',
        district: 'Косон тумани',
        mahalla: 'Казокли МФЙ',
        cardStatus: 'Раҳбар тасдиқлаган',
        gravity: 'Оғир',
        organ: 'Ички ишлар органлари Косон тумани ИИБ Тергов бўлинмаси',
        investigator: 'Суриштирувчи TILOVMURODOVA DINORA NUSRAT QIZI',
        fabula:
          'Косон тумани Қозоқли МФЙда яшовчи Назарова Зуҳра 102 тармоғига мурожаат қилиб 7.980.000 сўм алданиб қолганлигини билдирган.',
        sector: 4,
        hourNote: 'Тунда',
        isSolved: 'Йўқ',
      },
      {
        id: 9999999, // Hatto tashqi id o'zgarganda ham Sana + Tuman + Fabula orqali topadi!
        ji: '240105-2026-00299',
        article: '169-модда',
        part: '3-қисми',
        band: 'б',
        committedAt: '24.05.2026',
        initiatedAt: '12.06.2026',
        registeredAt: '12.06.2026 21:55:10',
        district: 'Қарши тумани',
        mahalla: 'Хонобод МФЙ',
        cardStatus: 'Раҳбар тасдиқлаган',
        gravity: 'Оғир',
        organ: 'Ички ишлар органлари Қарши тумани ИИБ Тергов гуруҳи',
        investigator: 'Терговчи BOTIROV BEKZOD AVAZ O‘G‘LI',
        fabula:
          'Қарши тумани Хонобод МФЙда яшовчи Йўлдошев Дили банк пластик картасидан 3 млн 374 минг сўм пуллари ечиб олинганлигини билдирган.',
        sector: 2,
        hourNote: '15:40',
        isSolved: 'Ҳа',
      },
    ]);

    const preview2 = await importService.preview(day5Buf, ADMIN_USER);
    expect(preview2.newCount).toBe(0);
    expect(preview2.updateJiCount).toBe(2);

    const commit2 = await importService.commit(day5Buf, ADMIN_USER);
    expect(commit2.createdCount).toBe(0);
    expect(commit2.updatedJiCount).toBe(2);
    expect(storedCrimes).toHaveLength(2); // Dublikat yaratilmadi!

    expect(storedCrimes[0].decision_number).toBe('240102-2026-00145');
    expect(storedCrimes[0].previous_decision_numbers).toEqual([
      expect.objectContaining({ number: 'ID998740', replaced_by: '240102-2026-00145' }),
    ]);
    expect(storedCrimes[1].decision_number).toBe('240105-2026-00299');
    expect(storedCrimes[1].is_solved).toBe(true);
    expect(storedCrimes[1].previous_decision_numbers).toEqual([
      expect.objectContaining({ number: 'ID998888', replaced_by: '240105-2026-00299' }),
    ]);

    // 3-marta xuddi shu fayl qayta tashlansa — barchasi UNCHANGED bo'ladi
    const preview3 = await importService.preview(day5Buf, ADMIN_USER);
    expect(preview3.unchangedCount).toBe(2);
    expect(preview3.newCount).toBe(0);
    expect(preview3.updateJiCount).toBe(0);
  });

  it('parses real workspace tahliliy_hisobot (11).xlsx cleanly with 0 errors and deduplicates master entities', async () => {
    const samplePath = path.resolve(__dirname, '../../../../tahliliy_hisobot (11).xlsx');
    if (!fs.existsSync(samplePath)) return;

    const buf = fs.readFileSync(samplePath);
    const preview = await importService.preview(buf, ADMIN_USER);
    expect(preview.detectedHeaderRow).toBe(5);
    expect(preview.totalRows).toBe(20);
    expect(preview.errorCount).toBe(0);
    expect(preview.newCount).toBe(20);

    const commit = await importService.commit(buf, ADMIN_USER);
    expect(commit.createdCount).toBe(20);
    expect(commit.failedCount).toBe(0);
    // 20 ta ish ichida aynan 6 ta unikal tergov organi va 7 nafar unikal tergovchi bor!
    expect(storedOrgans).toHaveLength(6);
    expect(storedInvestigators).toHaveLength(7);
    // 3 xil JK moddasi: 168-modda, 169-modda, 278/8-modda
    expect(storedCrimeArticles).toHaveLength(3);
  });
});

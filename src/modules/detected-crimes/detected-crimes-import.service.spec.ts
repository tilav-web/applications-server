import * as fs from 'node:fs';
import * as path from 'node:path';

import * as ExcelJS from 'exceljs';
import type { Repository } from 'typeorm';

import { Role } from '../../common/enums/role.enum';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { normalizeForDualScriptSearch } from '../../common/utils/dual-script-search.util';
import type { Citizen } from '../applications/citizens/citizen.entity';
import type { Crime } from '../applications/crimes/crime.entity';
import type { CrimeMethod } from '../applications/crimes/methods/crime-method.entity';
import type { District } from '../applications/districts/district.entity';
import type { Neighborhood } from '../applications/neighborhoods/neighborhood.entity';
import type { SuspectFieldConfig } from '../applications/suspect-fields/suspect-field-config.entity';
import type { Card } from '../applications/transfers/cards/card.entity';
import type { User } from '../users/user.entity';
import {
  applyDistrictAndNeighborhood,
  DetectedCrimesImportService,
  inferClueFieldMeta,
  suspectIdentifiersConflict,
} from './detected-crimes-import.service';
import { DC_SHEET_NAMES } from './detected-crimes-import.types';
import { DetectedCrimesImportTemplateService } from './detected-crimes-import-template.service';
import type { DetectedCrime } from './entities/detected-crime.entity';
import type { DetectedCrimeEvidence } from './entities/detected-crime-evidence.entity';
import type { DetectedCrimeStatus } from './entities/detected-crime-status.entity';
import type { DetectedCrimeSuspect } from './entities/detected-crime-suspect.entity';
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
  let templateService: DetectedCrimesImportTemplateService;
  let storedCrimes: DetectedCrime[];
  let storedNeighborhoods: Neighborhood[];
  let storedCrimeArticles: Crime[];
  let storedOrgans: InvestigatingOrgan[];
  let storedInvestigators: Investigator[];
  let storedCitizens: Citizen[];
  let storedSuspectLinks: DetectedCrimeSuspect[];
  let storedEvidences: DetectedCrimeEvidence[];
  let storedCards: Card[];
  let seqCounter: number;
  let querySqls: string[];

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
    storedCitizens = [];
    storedSuspectLinks = [];
    storedEvidences = [];
    storedCards = [];
    seqCounter = 0;
    querySqls = [];

    const saveCrime = jest.fn((entity: DetectedCrime) => {
      if (!entity.id) {
        entity.id = `dc-${storedCrimes.length + 1}`;
        storedCrimes.push(entity);
      } else {
        const idx = storedCrimes.findIndex((x) => x.id === entity.id);
        if (idx >= 0) storedCrimes[idx] = entity;
      }
      return Promise.resolve(entity);
    });
    const managerQuery = jest.fn((sql?: string) => {
      querySqls.push(String(sql ?? ''));
      if (String(sql ?? '').includes('pg_advisory_xact_lock')) return Promise.resolve([]);
      const cur = seqCounter;
      seqCounter += 1;
      return Promise.resolve([{ max_seq: cur }]);
    });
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
      save: saveCrime,
      manager: {
        query: managerQuery,
        // Ish raqamini berish + saqlash bitta tranzaksiyada (advisory lock) - mock manager
        transaction: jest.fn(
          async (
            cb: (m: { query: typeof managerQuery; save: typeof saveCrime }) => Promise<unknown>,
          ) => cb({ query: managerQuery, save: saveCrime }),
        ),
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
      find: jest.fn(() => Promise.resolve(storedOrgans)),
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
      find: jest.fn(() => Promise.resolve(storedInvestigators)),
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
      find: jest.fn(() => Promise.resolve([])),
      findOne: jest.fn().mockResolvedValue({ id: 'u-admin', assigned_districts: [] }),
    };

    const crimeMethodRepo = {
      find: jest.fn(() =>
        Promise.resolve([{ id: 'cm-apk', name: 'Zararli APK ilova yuborish', is_active: true }]),
      ),
    };

    const suspectFieldRepo = {
      find: jest.fn(() =>
        Promise.resolve([
          { id: 'sf-card', key: 'card', label: 'Plastik karta', is_active: true },
          { id: 'sf-tg', key: 'telegram_username', label: 'Telegram username', is_active: true },
        ]),
      ),
    };

    const citizenRepo = {
      findOne: jest.fn(({ where }: { where: Record<string, string> }) => {
        const found = storedCitizens.find(
          (c) =>
            (where.pinfl && c.pinfl === where.pinfl) ||
            (where.passport && c.passport === where.passport) ||
            (where.phone_number && c.phone_number === where.phone_number),
        );
        return Promise.resolve(found || null);
      }),
      createQueryBuilder: jest.fn(() => {
        let params: Record<string, string> = {};
        const qb: {
          where: jest.Mock;
          andWhere: jest.Mock;
          getOne: jest.Mock;
          getMany: jest.Mock;
          orderBy: jest.Mock;
          take: jest.Mock;
        } = {
          orderBy: jest.fn(() => qb),
          take: jest.fn(() => qb),
          getMany: jest.fn(() =>
            Promise.resolve(
              storedCitizens.filter(
                (c) =>
                  Boolean(params.normName) &&
                  normalizeForDualScriptSearch(c.full_name || '') === params.normName &&
                  (!params.birthDate || String(c.birth_date || '') === params.birthDate),
              ),
            ),
          ),
          where: jest.fn((_sql: string, p?: Record<string, string>) => {
            if (p) params = { ...params, ...p };
            return qb;
          }),
          andWhere: jest.fn((_sql: string, p?: Record<string, string>) => {
            if (p) params = { ...params, ...p };
            return qb;
          }),
          getOne: jest.fn(() => {
            const found = storedCitizens.find((c) => {
              if (
                params.normName &&
                normalizeForDualScriptSearch(c.full_name || '') !== params.normName
              ) {
                return false;
              }
              if (params.birthDate && String(c.birth_date || '') !== params.birthDate) {
                return false;
              }
              return Boolean(params.normName);
            });
            return Promise.resolve(found || null);
          }),
        };
        return qb;
      }),
      create: jest.fn((d: Partial<Citizen>) => ({ ...d }) as Citizen),
      save: jest.fn((c: Citizen) => {
        if (!c.id) {
          c.id = `cit-${storedCitizens.length + 1}`;
          storedCitizens.push(c);
        }
        return Promise.resolve(c);
      }),
    };

    const suspectRepo = {
      find: jest.fn(({ where }: { where: { detected_crime_id: string } }) =>
        Promise.resolve(
          storedSuspectLinks.filter((s) => s.detected_crime_id === where.detected_crime_id),
        ),
      ),
      create: jest.fn((d: Partial<DetectedCrimeSuspect>) => ({ ...d }) as DetectedCrimeSuspect),
      save: jest.fn((s: DetectedCrimeSuspect) => {
        if (!s.id) {
          s.id = `dcs-${storedSuspectLinks.length + 1}`;
          storedSuspectLinks.push(s);
        }
        return Promise.resolve(s);
      }),
    };

    const evidenceRepo = {
      find: jest.fn(({ where }: { where: { detected_crime_id: string } }) =>
        Promise.resolve(
          storedEvidences.filter((e) => e.detected_crime_id === where.detected_crime_id),
        ),
      ),
      create: jest.fn((d: Partial<DetectedCrimeEvidence>) => ({ ...d }) as DetectedCrimeEvidence),
      save: jest.fn((e: DetectedCrimeEvidence) => {
        if (!e.id) {
          e.id = `dce-${storedEvidences.length + 1}`;
          storedEvidences.push(e);
        }
        return Promise.resolve(e);
      }),
    };

    const cardRepo = {
      findOne: jest.fn(({ where }: { where: { card_number: string } }) =>
        Promise.resolve(storedCards.find((c) => c.card_number === where.card_number) || null),
      ),
      create: jest.fn((d: Partial<Card>) => ({ ...d }) as Card),
      save: jest.fn((c: Card) => {
        if (!c.id) {
          c.id = `card-${storedCards.length + 1}`;
          storedCards.push(c);
        }
        return Promise.resolve(c);
      }),
    };

    const organsService = new InvestigatingOrgansService(
      organRepo as unknown as Repository<InvestigatingOrgan>,
    );
    const investigatorsService = new InvestigatorsService(
      investigatorRepo as unknown as Repository<Investigator>,
    );

    templateService = new DetectedCrimesImportTemplateService(
      userRepo as unknown as Repository<User>,
      districtRepo as unknown as Repository<District>,
      neighborhoodRepo as unknown as Repository<Neighborhood>,
      crimeRepo as unknown as Repository<Crime>,
      crimeMethodRepo as unknown as Repository<CrimeMethod>,
      detectionSourceRepo as unknown as Repository<DetectionSource>,
      crimeStatusRepo as unknown as Repository<DetectedCrimeStatus>,
      organRepo as unknown as Repository<InvestigatingOrgan>,
      investigatorRepo as unknown as Repository<Investigator>,
      suspectFieldRepo as unknown as Repository<SuspectFieldConfig>,
    );

    importService = new DetectedCrimesImportService(
      crimeCaseRepo as unknown as Repository<DetectedCrime>,
      districtRepo as unknown as Repository<District>,
      neighborhoodRepo as unknown as Repository<Neighborhood>,
      crimeRepo as unknown as Repository<Crime>,
      crimeStatusRepo as unknown as Repository<DetectedCrimeStatus>,
      detectionSourceRepo as unknown as Repository<DetectionSource>,
      organRepo as unknown as Repository<InvestigatingOrgan>,
      investigatorRepo as unknown as Repository<Investigator>,
      userRepo as unknown as Repository<User>,
      organsService,
      investigatorsService,
      crimeMethodRepo as unknown as Repository<CrimeMethod>,
      suspectFieldRepo as unknown as Repository<SuspectFieldConfig>,
      citizenRepo as unknown as Repository<Citizen>,
      suspectRepo as unknown as Repository<DetectedCrimeSuspect>,
      evidenceRepo as unknown as Repository<DetectedCrimeEvidence>,
      cardRepo as unknown as Repository<Card>,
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

  it('stage-3 matches by Tashkent day (stored time differs) and skips candidates with a different stat id', async () => {
    const baseRow = {
      id: 5877663 as string | number | null,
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
      isSolved: 'Йўқ' as string | null,
    };
    await importService.commit(await buildStatWorkbookBuffer([baseRow]), ADMIN_USER);
    expect(storedCrimes).toHaveLength(1);
    // Old import stored the same day at 00:00 Tashkent (different time of day)
    storedCrimes[0].registered_at = new Date('2026-06-12T00:00:00+05:00');

    // New JI, no stat id -> same day + district matches (single candidate)
    const noId = await buildStatWorkbookBuffer([{ ...baseRow, id: null, ji: '240102-2026-00145' }]);
    const p1 = await importService.preview(noId, ADMIN_USER);
    expect(p1.newCount).toBe(0);

    // Different JI + different fabula, same day: must NOT merge into the stored crime
    const diffCrime = await buildStatWorkbookBuffer([
      {
        ...baseRow,
        id: null,
        ji: '240102-2026-00147',
        fabula:
          'Mutlaqo boshqa voqea: Ахмедов Бахтиёр Telegram орқали 1 500 000 сўм ўғирлаб кетилган.',
      },
    ]);
    const p3 = await importService.preview(diffCrime, ADMIN_USER);
    expect(p3.newCount).toBe(1);

    // Legacy row without JI, no stat id, midnight time, no fabula agreement: loose branch still matches
    const storedJi = storedCrimes[0].decision_number;
    storedCrimes[0].decision_number = null;
    const sameJiOtherText = await buildStatWorkbookBuffer([
      { ...baseRow, id: null, ji: '240102-2026-00149', fabula: 'Qisqa matn' },
    ]);
    const p4 = await importService.preview(sameJiOtherText, ADMIN_USER);
    expect(p4.newCount).toBe(0);

    // Stored time is neither midnight nor the incoming time -> loose branch refuses
    storedCrimes[0].registered_at = new Date('2026-06-12T10:00:00+05:00');
    const p5 = await importService.preview(sameJiOtherText, ADMIN_USER);
    expect(p5.newCount).toBe(1);
    storedCrimes[0].registered_at = new Date('2026-06-12T00:00:00+05:00');
    storedCrimes[0].decision_number = storedJi;

    // New JI with a DIFFERENT stat id and no fabula agreement -> must not match the other record
    const otherId = await buildStatWorkbookBuffer([
      { ...baseRow, id: 1111111, ji: '240102-2026-00146', fabula: 'Boshqa matn' },
    ]);
    const p2 = await importService.preview(otherId, ADMIN_USER);
    expect(p2.newCount).toBe(1);

    // Different stat id but fabula agrees -> still matches (fabula path is unfiltered)
    const otherIdSameText = await buildStatWorkbookBuffer([
      { ...baseRow, id: 2222222, ji: '240102-2026-00148' },
    ]);
    const p6 = await importService.preview(otherIdSameText, ADMIN_USER);
    expect(p6.newCount).toBe(0);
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

  it('generates multi-sheet Excel template and imports both continuing columns and extra tabs (with [NAMUNA] skip & deduplication)', async () => {
    const wb = await templateService.generateTemplateWorkbook(ADMIN_USER);
    const sheetNames = wb.worksheets.map((w) => w.name);
    expect(sheetNames).toEqual([
      DC_SHEET_NAMES.CRIMES,
      DC_SHEET_NAMES.SUSPECTS,
      DC_SHEET_NAMES.CLUES,
      DC_SHEET_NAMES.MEASURES_EVIDENCES,
      DC_SHEET_NAMES.GUIDE,
      DC_SHEET_NAMES.LISTS,
    ]);

    // Faqat bo'sh shablon ([NAMUNA] qatorlari bilan) yuklansa -> 0 ta qator (namuna tashlab ketiladi)
    const emptyTemplateBuf = Buffer.from(await wb.xlsx.writeBuffer());
    const emptyPreview = await importService.preview(emptyTemplateBuf, ADMIN_USER);
    expect(emptyPreview.totalRows).toBe(0);
    expect(emptyPreview.orphanErrorsCount).toBe(0);

    // 1-sahifaga 3-qator qilib real yozuv + davomidagi qo'shimcha ustunlar + inline gumonlanuvchi va iz kiritamiz
    const mainWs = wb.getWorksheet(DC_SHEET_NAMES.CRIMES)!;
    const headerRow = mainWs.getRow(1);
    const colIdxByHeader = new Map<string, number>();
    headerRow.eachCell((cell, colNum) => {
      if (typeof cell.value === 'string') {
        colIdxByHeader.set(cell.value.trim(), colNum);
      }
    });

    const r3 = mainWs.getRow(3);
    r3.getCell(colIdxByHeader.get("Bog'lash kodi (№)")!).value = '1';
    r3.getCell(colIdxByHeader.get('id')!).value = '7770001';
    r3.getCell(colIdxByHeader.get('JI raqami')!).value = '26102202/2026-00555';
    r3.getCell(colIdxByHeader.get('JK moddasi *')!).value = '168-modda — Firibgarlik';
    r3.getCell(colIdxByHeader.get('Qismi')!).value = '3';
    r3.getCell(colIdxByHeader.get('Bandi')!).value = 'g';
    r3.getCell(colIdxByHeader.get('Tuman *')!).value = 'Qarshi sh.';
    r3.getCell(colIdxByHeader.get('Maxalla')!).value = 'Qarshi t. — Xonobod MFY';
    r3.getCell(colIdxByHeader.get('Jinoyat matni *')!).value =
      'Telegram orqali zararli APK yuborib, fuqaro kartasidan 12 500 000 so‘m yechib olingan.';
    // Davomidan qo'shilgan ustunlar:
    r3.getCell(colIdxByHeader.get('Jinoyat sodir etish usuli')!).value =
      'Zararli APK ilova yuborish';
    r3.getCell(colIdxByHeader.get('Platforma / Tarmoq')!).value = 'Telegram';
    r3.getCell(colIdxByHeader.get('Taxminiy zarar summasi (UZS)')!).value = 12500000;
    r3.getCell(colIdxByHeader.get('Xodim izohi (Tezkor qaydlar)')!).value =
      'Kiber-monitoring orqali fosh etildi';
    r3.getCell(colIdxByHeader.get('Gumonlanuvchi (F.I.SH)')!).value = "Karimov Jasur Anvar o'g'li";
    r3.getCell(colIdxByHeader.get('Gumonlanuvchi telefoni')!).value = '+998901234567';
    r3.getCell(colIdxByHeader.get('Gumonlanuvchi JSHSHIR')!).value = '31506981234567';
    r3.getCell(colIdxByHeader.get('Asosiy firibgar kartasi / Raqamli iz')!).value =
      '9860111122223333';

    const setRowValues = (ws: ExcelJS.Worksheet, rowNum: number, vals: Array<string | number>) => {
      const row = ws.getRow(rowNum);
      vals.forEach((v, i) => {
        row.getCell(i + 1).value = v === '' ? null : v;
      });
      row.commit();
    };

    // 2-sahifa: Yana ikkinchi gumonlanuvchi (Dropper) Bog'lash kodi = "1" orqali
    const suspWs = wb.getWorksheet(DC_SHEET_NAMES.SUSPECTS)!;
    setRowValues(suspWs, 3, [
      '1',
      "Toshmatov Sardor Olim o'g'li",
      '+998917778899',
      'AD7654321',
      '32004991234567',
      '1999-04-20',
      'Erkak',
      'Qarshi sh.',
      '',
      '',
      'Karta egasi (Dropper)',
      'Tilxatda',
      "Yo'q",
      'Plastik kartasini bergan',
    ]);

    // 3-sahifa: Qo'shimcha Telegram akkaunt izi
    const clueWs = wb.getWorksheet(DC_SHEET_NAMES.CLUES)!;
    setRowValues(clueWs, 3, ['1', 'Telegram username', '@apk_dropper_uz', 'APK tarqatgan profil']);

    // 4-sahifa: 1 ta chora + 1 ta ashyoviy dalil
    const measWs = wb.getWorksheet(DC_SHEET_NAMES.MEASURES_EVIDENCES)!;
    setRowValues(measWs, 3, [
      '1',
      "Ko'rilgan chora",
      'Chora: Karta / bank hisobi bloklandi',
      '9860111122223333 kartasi vaqtincha bloklandi',
      'XAT-101',
      '2026-11-26',
      '',
    ]);
    setRowValues(measWs, 4, [
      '1',
      'Ashyoviy dalil',
      'Dalil: Mobil telefon (IMEI)',
      'Redmi Note 13 Pro',
      '864512059998877',
      '2026-11-26',
      'Gumonlanuvchidan olindi',
    ]);

    const filledBuf = Buffer.from(await wb.xlsx.writeBuffer());
    const preview = await importService.preview(filledBuf, ADMIN_USER);
    expect(preview.totalRows).toBe(1);
    expect(preview.newCount).toBe(1);
    expect(preview.errorCount).toBe(0);
    expect(preview.orphanErrorsCount).toBe(0);
    expect(preview.rows[0].suspectsCount).toBe(2); // 1 inline + 1 tab 2
    expect(preview.rows[0].cluesCount).toBe(2); // 1 inline card + 1 tab 3 telegram
    expect(preview.rows[0].measuresCount).toBe(1);
    expect(preview.rows[0].evidencesCount).toBe(1);

    const commit = await importService.commit(filledBuf, ADMIN_USER);
    expect(commit.createdCount).toBe(1);
    expect(commit.linkedSuspectsCount).toBe(2);
    expect(commit.linkedCluesCount).toBe(2);
    expect(commit.linkedMeasuresCount).toBe(1);
    expect(commit.linkedEvidencesCount).toBe(1);

    expect(storedCrimes[0].crime_method_id).toBe('cm-apk');
    expect(storedCrimes[0].platform).toBe('Telegram');
    expect(storedCrimes[0].estimated_damage).toBe(12500000);
    expect(storedCrimes[0].suspect_tree).toHaveLength(2);
    expect(storedCrimes[0].measures).toHaveLength(1);
    expect(storedCitizens).toHaveLength(2);
    expect(storedSuspectLinks).toHaveLength(2);
    expect(storedEvidences).toHaveLength(1);
    expect(storedCards).toHaveLength(1);
    expect(storedCards[0].card_number).toBe('9860111122223333');
  }, 20000);

  it('supports direct 1:1 Ctrl+C -> Ctrl+V of A6:AJ25 from real tahliliy_hisobot (11).xlsx into A3 of template + AK.. continuing columns', async () => {
    const samplePath = path.resolve(__dirname, '../../../../tahliliy_hisobot (11).xlsx');
    if (!fs.existsSync(samplePath)) return;

    const srcWb = new ExcelJS.Workbook();
    await srcWb.xlsx.readFile(samplePath);
    const srcWs = srcWb.worksheets[0];

    const tplWb = await templateService.generateTemplateWorkbook(ADMIN_USER);
    const tplMainWs = tplWb.getWorksheet(DC_SHEET_NAMES.CRIMES)!;

    // A6:AJ25 (20 ta qator, 1..36 ustun) ni aynan katak-ma-katak A3:AJ22 ga ko'chiramiz (Ctrl+C -> Ctrl+V)
    for (let srcRowNum = 6; srcRowNum <= 25; srcRowNum++) {
      const targetRowNum = srcRowNum - 3; // 6 -> 3, 25 -> 22
      const srcRow = srcWs.getRow(srcRowNum);
      const dstRow = tplMainWs.getRow(targetRowNum);
      for (let col = 1; col <= 36; col++) {
        dstRow.getCell(col).value = srcRow.getCell(col).value;
      }
      dstRow.commit();
    }

    // 1-ko'chirilgan qatorning davomiga (AL=38, AN=40, AR=44, AZ=52) qo'shimcha ma'lumot yozamiz
    const firstPastedRow = tplMainWs.getRow(3);
    const rawIdVal = firstPastedRow.getCell(1).value;
    const firstStatId =
      typeof rawIdVal === 'number' || typeof rawIdVal === 'string' ? String(rawIdVal).trim() : '';
    firstPastedRow.getCell(38).value = 'Zararli APK ilova yuborish'; // AL: Jinoyat usuli
    firstPastedRow.getCell(40).value = 7980000; // AN: Taxminiy zarar
    firstPastedRow.getCell(44).value = "Eshmatov Dilshod Rustam o'g'li"; // AR: Gumonlanuvchi FISH
    firstPastedRow.getCell(52).value = '8600999988887777'; // AZ: Firibgar kartasi
    firstPastedRow.commit();

    // 3-sahifada ham A ustundagi Stat ID orqali qo'shimcha iz bog'laymiz
    const clueWs = tplWb.getWorksheet(DC_SHEET_NAMES.CLUES)!;
    const clueRow = clueWs.getRow(3);
    clueRow.getCell(1).value = firstStatId;
    clueRow.getCell(2).value = 'Telegram username';
    clueRow.getCell(3).value = '@copy_paste_test';
    clueRow.commit();

    const pastedBuf = Buffer.from(await tplWb.xlsx.writeBuffer());
    const preview = await importService.preview(pastedBuf, ADMIN_USER);
    expect(preview.totalRows).toBe(20);
    expect(preview.newCount).toBe(20);
    expect(preview.errorCount).toBe(0);
    expect(preview.orphanErrorsCount).toBe(0);
    expect(preview.rows[0].externalStatId).toBe(firstStatId);
    expect(preview.rows[0].suspectsCount).toBe(1);
    expect(preview.rows[0].cluesCount).toBe(2);

    const commit = await importService.commit(pastedBuf, ADMIN_USER);
    expect(commit.createdCount).toBe(20);
    expect(commit.failedCount).toBe(0);
    expect(commit.linkedSuspectsCount).toBe(1);
    expect(commit.linkedCluesCount).toBe(2);
    expect(storedCrimes[0].crime_method_id).toBe('cm-apk');
    expect(storedCrimes[0].estimated_damage).toBe(7980000);
    expect(storedCards[0].card_number).toBe('8600999988887777');
  }, 20000);

  it('parseUzDate reads Excel Date/serial cells as Tashkent wall-clock time', () => {
    type Parser = { parseUzDate: (v: unknown) => { date: Date | null; iso: string | null } };
    const parse = (v: unknown) => (importService as unknown as Parser).parseUzDate(v);
    const a = parse(new Date('2026-12-01T00:00:00Z'));
    expect(a.iso).toBe('2026-12-01');
    expect(a.date?.toISOString()).toBe('2026-11-30T19:00:00.000Z');
    const b = parse(46357); // 2026-12-01
    expect(b.iso).toBe('2026-12-01');
    expect(b.date?.toISOString()).toBe('2026-11-30T19:00:00.000Z');
    const c = parse(46357.75); // 18:00 wall-clock
    expect(c.iso).toBe('2026-12-01');
    expect(c.date?.toISOString()).toBe('2026-12-01T13:00:00.000Z');
    expect(parse('01.12.2026 10:00').date?.toISOString()).toBe('2026-12-01T05:00:00.000Z');
  });

  describe('Section 5 import hardening', () => {
    const baseStatRow = {
      id: 5877663 as string | number | null,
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
      isSolved: 'Йўқ' as string | null,
    };

    it('stage-3 without a district does not widen to all districts (loose same-day branch skipped)', async () => {
      await importService.commit(await buildStatWorkbookBuffer([baseStatRow]), ADMIN_USER);
      expect(storedCrimes).toHaveLength(1);
      storedCrimes[0].registered_at = new Date('2026-06-12T00:00:00+05:00');
      storedCrimes[0].decision_number = null;
      storedCrimes[0].external_stat_id = null;

      // Tuman bor -> loose same-day branch bog'laydi (oldingi xatti-harakat saqlanadi)
      const withDistrict = await buildStatWorkbookBuffer([
        { ...baseStatRow, id: null, ji: 'X-1', fabula: 'Qisqa matn' },
      ]);
      expect((await importService.preview(withDistrict, ADMIN_USER)).newCount).toBe(0);

      // Tuman yo'q + fabula mos emas -> bir xil kun bo'lsa ham bog'lanmaydi (yangi qator)
      const noDistrictOtherText = await buildStatWorkbookBuffer([
        { ...baseStatRow, id: null, ji: 'X-1', district: '', fabula: 'Qisqa matn' },
      ]);
      expect((await importService.preview(noDistrictOtherText, ADMIN_USER)).newCount).toBe(1);

      // Tuman yo'q + fabula mos + bir xil Toshkent kuni -> fabula yo'li baribir ishlaydi
      const noDistrictSameText = await buildStatWorkbookBuffer([
        { ...baseStatRow, id: null, ji: 'X-1', district: '' },
      ]);
      expect((await importService.preview(noDistrictSameText, ADMIN_USER)).newCount).toBe(0);

      // Tuman yo'q + fabula mos, lekin boshqa kun -> nomzodlar faqat bir xil kundan olinadi
      const noDistrictOtherDay = await buildStatWorkbookBuffer([
        {
          ...baseStatRow,
          id: null,
          ji: 'X-1',
          district: '',
          registeredAt: '20.06.2026 10:00:00',
        },
      ]);
      expect((await importService.preview(noDistrictOtherDay, ADMIN_USER)).newCount).toBe(1);
    });

    async function templateBuf(extra: Record<string, string | number>): Promise<Buffer> {
      const wb = await templateService.generateTemplateWorkbook(ADMIN_USER);
      const ws = wb.getWorksheet(DC_SHEET_NAMES.CRIMES)!;
      const col = new Map<string, number>();
      ws.getRow(1).eachCell((cell, n) => {
        if (typeof cell.value === 'string') col.set(cell.value.trim(), n);
      });
      const r = ws.getRow(3);
      const base: Record<string, string | number> = {
        "Bog'lash kodi (№)": '1',
        id: '7770099',
        'JI raqami': '26102202/2026-00999',
        'JK moddasi *': '168-modda — Firibgarlik',
        'Tuman *': 'Qarshi sh.',
        'Jinoyat matni *': 'Telegram orqali fuqaro kartasidan pul yechib olingan.',
        ...extra,
      };
      for (const [k, v] of Object.entries(base)) r.getCell(col.get(k)!).value = v;
      return Buffer.from(await wb.xlsx.writeBuffer());
    }

    it('parses locale amounts on commit and reports unparseable amounts as a row error', async () => {
      const ok = await templateBuf({ 'Taxminiy zarar summasi (UZS)': "1 500 000,50 so'm" });
      const res = await importService.commit(ok, ADMIN_USER);
      expect(res.createdCount).toBe(1);
      expect(storedCrimes[0].estimated_damage).toBe(1500000.5);

      const bad = await templateBuf({
        id: '7770100',
        'JI raqami': '26102202/2026-01000',
        'Jinoyat matni *': 'Boshqa voqea: Instagram orqali tovar sotib olish nomi bilan aldangan.',
        'Taxminiy zarar summasi (UZS)': 'ko‘p pul',
      });
      const preview = await importService.preview(bad, ADMIN_USER);
      // Ogohlantirish: qator xato emas, summa bo'sh qoladi
      expect(preview.errorCount).toBe(0);
      expect(preview.warningCount).toBe(1);
      expect(preview.rows[0].warnings?.[0]).toContain('summasi');
      const res2 = await importService.commit(bad, ADMIN_USER);
      expect(res2.createdCount).toBe(1);
      expect(res2.failedCount).toBe(0);
      expect(res2.warnings).toHaveLength(1);
      expect(storedCrimes[1].estimated_damage).toBeNull();
    });

    it('mergeSuspectTreeNodes only collects 16-digit cards for fieldKey=card', () => {
      type Merge = {
        mergeSuspectTreeNodes: (
          tree: unknown[],
          clues: Array<{ fieldKey: string; fieldLabel: string; value: string; note: null }>,
        ) => { merged: unknown[]; cardNumbers: string[] };
      };
      const mk = (fieldKey: string, value: string) => ({
        fieldKey,
        fieldLabel: fieldKey,
        value,
        note: null,
      });
      const res = (importService as unknown as Merge).mergeSuspectTreeNodes(
        [],
        [
          mk('card', '8600 1234 5678 9012'),
          mk('card', '860012******9012'),
          mk('card', '12345678901234567890123'),
          mk('card', '901234567'),
          mk('phone', '+998901234567'),
          mk('telegram_username', '@user2024'),
          mk('digital_clue', '8600123456789012'),
        ],
      );
      expect(res.cardNumbers).toEqual(['8600123456789012']);
      expect(res.merged).toHaveLength(7);
    });

    describe('suspect linking', () => {
      type Upsert = {
        upsertSuspectCitizen: (
          s: Record<string, unknown>,
          resolve: () => null,
          map: Map<string, Neighborhood[]>,
        ) => Promise<Citizen | null>;
      };
      const suspect = (over: Record<string, unknown>) => ({
        fullName: "Karimov Jasur Anvar o'g'li",
        phone: null,
        passport: null,
        pinfl: null,
        birthDate: null,
        gender: null,
        districtRaw: null,
        neighborhoodRaw: null,
        address: null,
        ...over,
      });
      const link = (over: Record<string, unknown>) =>
        (importService as unknown as Upsert).upsertSuspectCitizen(
          suspect(over),
          () => null,
          new Map(),
        );

      it('rejects a phone/passport match when PINFL or birth date conflict, creating a new citizen', async () => {
        storedCitizens.push({
          id: 'cit-old',
          full_name: 'Boshqa Odam',
          phone_number: '998901234567',
          passport: 'AA1234567',
          pinfl: '31506981234567',
          birth_date: '1998-06-15',
        } as Citizen);

        const byPhone = await link({ phone: '998901234567', pinfl: '30101995111111' });
        expect(byPhone?.id).not.toBe('cit-old');
        expect(storedCitizens).toHaveLength(2);

        const byPassport = await link({
          fullName: 'Yangi Odam Birov',
          passport: 'AA1234567',
          pinfl: '30101990222222',
        });
        expect(byPassport?.id).not.toBe('cit-old');
        // pasport egasi zid -> yangi fuqaroga pasport yozilmaydi (unikal indeks buzilmasin)
        expect(byPassport?.passport).toBeNull();

        const byBirthConflict = await link({ phone: '998901234567', birthDate: '1990-01-01' });
        expect(byBirthConflict?.id).not.toBe('cit-old');

        // Zid bo'lmasa - mavjud fuqaro biriktiriladi
        const ok = await link({ phone: '998901234567', birthDate: '1998-06-15' });
        expect(ok?.id).toBe('cit-old');
      });

      it('does not assign a passport/PINFL to the matched citizen when another citizen already holds it', async () => {
        storedCitizens.push(
          { id: 'cit-a', full_name: 'A Odam Birov', pinfl: '30101990222222' } as Citizen,
          { id: 'cit-b', full_name: 'B Odam Birov', passport: 'AB7654321' } as Citizen,
        );
        const res = await link({ pinfl: '30101990222222', passport: 'AB7654321' });
        expect(res?.id).toBe('cit-a');
        expect(res?.passport).toBeUndefined();
      });

      it('does not merge a 3-word exact-name match with an identifier-less citizen without equal birth dates', async () => {
        storedCitizens.push({
          id: 'cit-namesake',
          full_name: "Karimov Jasur Anvar o'g'li",
          birth_date: null,
        } as Citizen);

        const noBirth = await link({});
        expect(noBirth?.id).not.toBe('cit-namesake');
        expect(storedCitizens).toHaveLength(2);

        const withBirth = await link({ birthDate: '1990-01-01' });
        expect(withBirth?.id).not.toBe('cit-namesake');
        expect(storedCitizens).toHaveLength(3);
      });

      it('links by name + equal birth date (oldest namesake) when no identifiers conflict', async () => {
        storedCitizens.push(
          {
            id: 'cit-a',
            full_name: "Karimov Jasur Anvar o'g'li",
            birth_date: '1990-01-01',
            pinfl: '30101990222222',
          } as Citizen,
          {
            id: 'cit-b',
            full_name: "Karimov Jasur Anvar o'g'li",
            birth_date: '1990-01-01',
          } as Citizen,
        );
        // cit-a PINFLi zid -> cit-b tanlanadi
        const res = await link({ birthDate: '1990-01-01', pinfl: '30101990999999' });
        expect(res?.id).toBe('cit-b');
        expect(storedCitizens).toHaveLength(2);
      });
    });

    it('applyDistrictAndNeighborhood clears the old mahalla when the district changes without a new mahalla', () => {
      const t = { district_id: 'd1', neighborhood_id: 'n1' };
      applyDistrictAndNeighborhood(t, 'd2', null);
      expect(t).toEqual({ district_id: 'd2', neighborhood_id: null });

      const same = { district_id: 'd1', neighborhood_id: 'n1' };
      applyDistrictAndNeighborhood(same, 'd1', null);
      expect(same).toEqual({ district_id: 'd1', neighborhood_id: 'n1' });

      const withNb = { district_id: 'd1', neighborhood_id: 'n1' };
      applyDistrictAndNeighborhood(withNb, 'd2', 'n9');
      expect(withNb).toEqual({ district_id: 'd2', neighborhood_id: 'n9' });

      const noDistrict = { district_id: 'd1', neighborhood_id: 'n1' };
      applyDistrictAndNeighborhood(noDistrict, null, null);
      expect(noDistrict).toEqual({ district_id: 'd1', neighborhood_id: 'n1' });
    });

    it('generates the case number inside a transaction under the shared advisory lock', async () => {
      await importService.commit(await templateBuf({}), ADMIN_USER);
      expect(storedCrimes[0].case_number).toMatch(/^AJ-\d{4}-0001$/);
      expect(querySqls.some((q) => q.includes('pg_advisory_xact_lock'))).toBe(true);
    });
  });
});

describe('inferClueFieldMeta', () => {
  it.each([
    ['+998901234567', 'phone', '+998901234567'],
    ['998901234567', 'phone', '+998901234567'],
    ['0901234567', 'phone', '+998901234567'],
    ['90 123 45 67', 'phone', '+998901234567'],
    ['8600 1234 5678 9012', 'card', '8600123456789012'],
    ['123 45 67 89', 'digital_clue', '123 45 67 89'],
    ['860012******9012', 'card', '860012******9012'],
    ['8600 12** **** 9012', 'card', '860012******9012'],
    ['@user2024', 'telegram_username', '@user2024'],
    ['https://t.me/x', 'url', 'https://t.me/x'],
    ['12345678901234567890', 'digital_clue', '12345678901234567890'],
  ])('%s -> %s', (raw, key, normalized) => {
    const meta = inferClueFieldMeta(raw);
    expect(meta.key).toBe(key);
    expect(meta.normalized).toBe(normalized);
  });

  it('keeps masked cards as card clues (no card row is created for them)', () => {
    expect(inferClueFieldMeta('860012******9012').key).toBe('card');
  });
});

describe('suspectIdentifiersConflict', () => {
  it('flags conflicting non-null identifiers only', () => {
    expect(suspectIdentifiersConflict({ pinfl: 'A' }, { pinfl: 'B' })).toBe(true);
    expect(suspectIdentifiersConflict({ passport: 'A' }, { passport: 'B' })).toBe(true);
    expect(
      suspectIdentifiersConflict({ birth_date: '1990-01-01' }, { birthDate: '1991-01-01' }),
    ).toBe(true);
    expect(suspectIdentifiersConflict({ pinfl: null }, { pinfl: 'B' })).toBe(false);
    expect(
      suspectIdentifiersConflict(
        { birth_date: new Date('1990-01-01T00:00:00Z') },
        { birthDate: '1990-01-01' },
      ),
    ).toBe(false);
  });
});

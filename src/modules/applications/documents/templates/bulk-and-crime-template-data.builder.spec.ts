import { ApplicationRepeatType } from '../../../../common/enums/appeal-classification.enum';
import { TemplateScope } from '../../../../common/enums/template-scope.enum';
import {
  type DetectedCrime,
  DetectedCrimeQualification,
} from '../../../detected-crimes/entities/detected-crime.entity';
import type { Application } from '../../application.entity';
import type { Transfer } from '../../transfers/transfer.entity';
import {
  buildApplicationsBulkTemplateContext,
  buildDetectedCrimesBulkTemplateContext,
} from './bulk-template-data.builder';
import {
  buildDetectedCrimeTemplateContext,
  formatDetectedCrimeFullArticle,
} from './detected-crime-template-data.builder';
import { DocxEngineService } from './docx-engine.service';
import { buildOfficialSeedTemplates } from './templates-seed.builder';

describe('DetectedCrime, Universal & Bulk Template Context Builders + Seeded DOCX Integration', () => {
  const docxEngine = new DocxEngineService();

  it('builds DETECTED_CRIME_SINGLE & UNIVERSAL_SINGLE context with full article, suspects, evidences, and record.*', () => {
    const crimeEntity = {
      id: 'dc-1',
      case_number: '240011/2026-15Ж',
      kusp_number: 'КУСП-778',
      decision_number: '2026-15Ж',
      title: 'Телеграм орқали пластик картадан пул ечиш',
      description: 'Номаълум шахс APK юбориб 7 500 000 сўм ечиб олган',
      qualification_type: DetectedCrimeQualification.CRIMINAL,
      is_attempt_jk25: true,
      crime: { article: '169-модда', title: 'Ўғирлик' },
      crime_part: '3-қисми',
      crime_band: 'б',
      crime_method: { name: 'Зарарли АПК илова', group_name: 'Кибер ўғирлик' },
      district: { name: 'Қарши шаҳри' },
      neighborhood: { name: 'Наво МФЙ' },
      estimated_damage: 7_500_000,
      is_solved: true,
      detected_at: new Date('2026-12-02T10:00:00Z'),
      investigator: { full_name: 'Рахимов Жасур', position: 'Катта терговчи' },
      investigating_organ: { name: 'Қарши шаҳар ИИО ФМБ ТБ', short_name: 'Қарши ш. ИИО ФМБ' },
      suspects: [
        {
          id: 's-1',
          role_in_crime: 'IJROCHI',
          detention_status: 'USHLANGAN',
          citizen: {
            full_name: 'Турсунов Бобур Шухратович',
            birth_date: '1999-05-14',
            phone_number: '998912223344',
            district: { name: 'Косон тумани' },
          },
        },
      ],
      evidences: [
        {
          id: 'ev-1',
          evidence_type: 'PHONE',
          name: 'Redmi Note 13',
          serial_or_identifier: '864411009988776',
        },
      ],
      measures: [{ id: 'm-1', title: 'Карта блокланди', result: 'Ижро этилди' }],
    } as unknown as DetectedCrime;

    expect(formatDetectedCrimeFullArticle(crimeEntity, 'lotin')).toContain('JK 25-modda');
    expect(formatDetectedCrimeFullArticle(crimeEntity, 'lotin')).toContain('169-modda');
    expect(formatDetectedCrimeFullArticle(crimeEntity, 'lotin')).toContain('3-qismi');

    const krillCtx = buildDetectedCrimeTemplateContext(crimeEntity, null, 'krill');
    const dcObj = krillCtx.detected_crime as Record<string, string>;
    const recordObj = krillCtx.record as Record<string, string>;
    const suspectsArr = krillCtx.suspects as Array<Record<string, string>>;

    expect(dcObj.case_number).toBe('240011/2026-15Ж');
    expect(dcObj.estimated_damage.replace(/\s+/g, ' ')).toBe('7 500 000');
    expect(suspectsArr).toHaveLength(1);
    expect(suspectsArr[0].full_name).toContain('Турсунов Бобур');
    expect(recordObj.number).toBe('240011/2026-15Ж');
    expect(recordObj.district_name).toContain('Қарши');
  });

  it('builds APPLICATION_BULK context matching reports/28.11.2026 Мурожаатлар.docx (criminal vs non-criminal summary + district grouping)', () => {
    const apps = [
      {
        id: 'a-1',
        application_number: 'M-101',
        date: new Date('2026-11-28T09:00:00Z'),
        repeat_type: ApplicationRepeatType.PRIMARY,
        district: { name: 'Қарши шаҳри' },
        crime: { article: '168-модда', title: 'Фирибгарлик' },
        crime_method: { name: 'Сохта ҳавола' },
        awareness_status: { name: 'ОАВ орқали огоҳлантирилган' },
        citizen: {
          full_name: 'Алиев Вали',
          occupation: { name: 'Тадбиркор' },
        },
        description: 'Телеграмда сохта ҳаволага кирган',
      },
      {
        id: 'a-2',
        application_number: 'M-102',
        date: new Date('2026-11-28T10:00:00Z'),
        repeat_type: ApplicationRepeatType.PRIMARY,
        district: { name: 'Қарши шаҳри' },
        crime: { article: '169-модда', title: 'Ўғирлик' },
        crime_method: { name: 'Зарарли АПК илова' },
        citizen: { full_name: 'Каримова Нигора' },
        description: 'Тўй таклифномаси АПК очилган',
      },
      {
        id: 'a-3',
        application_number: 'M-103',
        date: new Date('2026-11-28T11:00:00Z'),
        repeat_type: ApplicationRepeatType.REPEAT,
        district: { name: 'Косон тумани' },
        citizen: { full_name: 'Норматов Сардор' },
        description: 'Такрорий мурожаат қилган',
      },
    ] as unknown as Application[];

    const transfersMap = new Map<string, Transfer[]>([
      [
        'a-1',
        [
          {
            id: 't1',
            application_id: 'a-1',
            amount: 4_000_000,
            currency: 'UZS',
            is_transit: false,
          } as Transfer,
        ],
      ],
      [
        'a-2',
        [
          {
            id: 't2',
            application_id: 'a-2',
            amount: 6_000_000,
            currency: 'UZS',
            is_transit: false,
          } as Transfer,
        ],
      ],
    ]);

    const ctx = buildApplicationsBulkTemplateContext(apps, transfersMap, null, 'krill', {
      reportDate: '2026-11-28',
    });

    const summary = ctx.summary as Record<string, unknown>;
    const byDistrict = ctx.by_district as Array<Record<string, unknown>>;

    expect(ctx.total_count).toBe(3);
    expect(String(ctx.total_amount).replace(/\s+/g, ' ')).toBe('10 000 000');
    expect(summary.criminal_count).toBe(2);
    expect(summary.non_criminal_count).toBe(1);
    expect(String(summary.non_criminal_breakdown_text)).toContain('Такрорий – 1 та');
    expect(byDistrict).toHaveLength(2);
    expect(byDistrict[0].district_name_upper).toBe('ҚАРШИ ШАҲРИ');
    expect(byDistrict[0].count).toBe(2);
    expect((byDistrict[0].items as unknown[]).length).toBe(2);
  });

  it('builds DETECTED_CRIME_BULK context matching reports/02.12.2026 Жиноят таҳлили.docx (169 theft vs 168 fraud breakdown + 5-column rows)', () => {
    const crimes = [
      {
        id: 'c-1',
        case_number: '24001/2026-1',
        district: { name: 'Қарши шаҳри' },
        crime: { article: '169-модда', title: 'Ўғирлик' },
        crime_part: '3-қисми',
        crime_band: 'б',
        crime_method: { name: 'Зарарли АПК илова' },
        estimated_damage: 12_000_000,
        is_solved: false,
        description: 'АПК орқали ечилган',
        detected_at: new Date('2026-12-02T08:00:00Z'),
      },
      {
        id: 'c-2',
        case_number: '24001/2026-2',
        district: { name: 'Шаҳрисабз тумани' },
        crime: { article: '168-модда', title: 'Фирибгарлик' },
        crime_part: '3-қисми',
        crime_method: { name: 'Сохта инвестиция' },
        estimated_damage: 25_000_000,
        is_solved: true,
        description: 'Сохта биржа орқали алдаган',
        detected_at: new Date('2026-12-02T09:00:00Z'),
      },
    ] as unknown as DetectedCrime[];

    const ctx = buildDetectedCrimesBulkTemplateContext(crimes, null, 'krill', {
      reportDate: '2026-12-02',
    });

    const summary = ctx.summary as Record<string, unknown>;
    const items = ctx.items as Array<Record<string, string>>;

    expect(ctx.total_count).toBe(2);
    expect(String(ctx.total_damage).replace(/\s+/g, ' ')).toBe('37 000 000');
    expect(summary.theft_count).toBe(1);
    expect(summary.fraud_count).toBe(1);
    expect(summary.solved_count).toBe(1);
    expect(summary.unsolved_count).toBe(1);
    expect(String(summary.theft_districts_inline)).toContain('Қарши ш.- 1та');
    expect(items).toHaveLength(2);
    expect(items[0].index).toBe('1');
    expect(items[0].full_article).toContain('169-модда');
  });

  it('builds all 9 official seeded templates across all 5 TemplateScopes in both Lotin & Kirill and validates + renders every single one without errors', async () => {
    const seeds = await buildOfficialSeedTemplates();
    expect(seeds.length).toBeGreaterThanOrEqual(9);

    const scopesCovered = new Set(seeds.map((s) => s.template_scope));
    expect(scopesCovered).toEqual(
      new Set([
        TemplateScope.UNIVERSAL_SINGLE,
        TemplateScope.APPLICATION_SINGLE,
        TemplateScope.DETECTED_CRIME_SINGLE,
        TemplateScope.DETECTED_CRIME_BULK,
        TemplateScope.APPLICATION_BULK,
      ]),
    );

    const dummyBulkAppsCtx = buildApplicationsBulkTemplateContext(
      [
        {
          id: 'app-seed-1',
          application_number: 'AR-01',
          district: { name: 'Qarshi shahri' },
          crime: { article: '168-modda', title: 'Firibgarlik' },
          crime_method: { name: 'Soxta havola' },
          citizen: { full_name: 'Karimov A.' },
          description: 'Sinov fabulasi',
        } as unknown as Application,
      ],
      new Map(),
      null,
      'krill',
    );

    const dummyBulkCrimesCtx = buildDetectedCrimesBulkTemplateContext(
      [
        {
          id: 'dc-seed-1',
          case_number: '24001/1',
          district: { name: 'Qarshi shahri' },
          crime: { article: '169-modda', title: 'O‘g‘irlik' },
          crime_part: '3-qismi',
          description: 'Sinov jinoyat fabulasi',
          detected_at: new Date(),
        } as unknown as DetectedCrime,
      ],
      null,
      'krill',
    );

    for (const seed of seeds) {
      const lotinCheck = docxEngine.validateTemplate(seed.lotinBuffer);
      const krillCheck = docxEngine.validateTemplate(seed.krillBuffer);
      expect(lotinCheck.valid).toBe(true);
      expect(krillCheck.valid).toBe(true);

      const sampleCtx =
        seed.template_scope === TemplateScope.APPLICATION_BULK
          ? dummyBulkAppsCtx
          : seed.template_scope === TemplateScope.DETECTED_CRIME_BULK
            ? dummyBulkCrimesCtx
            : {
                record: { number: 'TEST-1', district_name: 'Qarshi sh.' },
                citizen: { full_name: 'Sinov Fuqaro' },
                detected_crime: { case_number: '24001/1', full_article: '168-modda' },
                officer: { full_name: 'Mayor Aliyev', position: 'Katta inspektor' },
                head: { full_name: 'Podpolkovnik Valiyev', position: 'Boshqarma boshlig‘i' },
              };

      const renderedLotin = docxEngine.renderTemplate(seed.lotinBuffer, sampleCtx);
      const renderedKrill = docxEngine.renderTemplate(seed.krillBuffer, sampleCtx);
      expect(renderedLotin.length).toBeGreaterThan(500);
      expect(renderedKrill.length).toBeGreaterThan(500);
    }
  });
});

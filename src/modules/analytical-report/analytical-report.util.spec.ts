import type { AnalyticalReportData } from './analytical-report.types';
import {
  buildAnalyticalReportDocx,
  buildAnalyticalReportParagraphs,
  buildPeriodPhrases,
  dominantAgeRange,
  formatCount,
  formatMoneyUzs,
  formatPercent,
  latinToCyrillic,
  shiftIsoYear,
  splitTopItems,
} from './analytical-report.util';

const NOW = new Date(2026, 11, 11);

function sample(): AnalyticalReportData {
  return {
    startDate: '2026-01-01',
    endDate: '2026-11-30',
    applications: {
      total: 6691,
      prevTotal: 7327,
      repeat: 187,
      topDistricts: [
        { label: 'Қарши ш.', count: 945 },
        { label: 'Қарши т.', count: 691 },
      ],
    },
    crimes: {
      total: 6267,
      prevTotal: 4284,
      theft: 3450,
      fraud: 2637,
      otherArticles: [{ label: 'ҳақорат қилиш (140-м)', count: 45 }],
      otherRest: 49,
    },
    methods: [{ label: 'сохта трейдинг', count: 641 }],
    methodsOther: 1209,
    solved: { operative: 2067, ic: 344 },
    damage: { total: 33_471_000_000, recovered: 5_753_000_000 },
    victimsAge: {
      under18: 335,
      from18to30: 1715,
      from31to40: 1809,
      from41to50: 1321,
      from51to60: 780,
      over60: 631,
    },
    investigationText: '1-qator\n\n2-qator',
    apkText: '',
    closingText: 'Yakun',
  };
}

describe('analytical-report util', () => {
  it('lotindan kirillga o‘giradi', () => {
    expect(latinToCyrillic('Qarshi sh.')).toBe('Қарши ш.');
    expect(latinToCyrillic("G'uzor t.")).toBe('Ғузор т.');
    expect(latinToCyrillic('Yakkabog‘ t.')).toBe('Яккабоғ т.');
    expect(latinToCyrillic('Shahrisabz')).toBe('Шаҳрисабз');
    expect(latinToCyrillic('Kitob')).toBe('Китоб');
    expect(latinToCyrillic("Pul ko'paytirish")).toBe('Пул кўпайтириш');
    expect(latinToCyrillic('Onlayn savdo, e‘lon')).toBe('Онлайн савдо, эълон');
    expect(latinToCyrillic('Қарши')).toBe('Қарши');
  });

  it('raqam, foiz va summalarni formatlaydi', () => {
    expect(formatCount(6691)).toBe('6 691');
    expect(formatPercent(187, 6691)).toBe('2,8');
    expect(formatPercent(55, 100)).toBe('55');
    expect(formatPercent(1, 0)).toBe('0');
    expect(formatMoneyUzs(33_471_500_000)).toBe('33 млрд 471 млн сўм');
    expect(formatMoneyUzs(5_000_000_000)).toBe('5 млрд сўм');
    expect(formatMoneyUzs(750_000)).toBe('750 000 сўм');
  });

  it('davr iboralari', () => {
    expect(buildPeriodPhrases('2026-01-01', '2026-11-30', NOW).during).toBe(
      'жорий йилнинг 11 ойи давомида',
    );
    expect(buildPeriodPhrases('2025-01-01', '2025-12-31', NOW).within).toBe(
      '2025 йилнинг 12 ойида',
    );
    expect(buildPeriodPhrases('2026-12-01', '2026-12-11', NOW).during).toBe(
      '01.12.2026–11.12.2026 даврида',
    );
    expect(shiftIsoYear('2024-02-29', -1)).toBe('2023-02-28');
  });

  it('eng katta yosh guruhi qo‘shnisi bilan birlashadi', () => {
    expect(dominantAgeRange(sample().victimsAge)).toBe('18 - 40 ёшли');
    expect(
      dominantAgeRange({
        under18: 0,
        from18to30: 0,
        from31to40: 0,
        from41to50: 0,
        from51to60: 0,
        over60: 0,
      }),
    ).toBeNull();
  });

  it('top elementlar va qolganlari', () => {
    expect(
      splitTopItems(
        [
          { label: 'a', count: 1 },
          { label: 'b', count: 5 },
          { label: 'c', count: 3 },
        ],
        2,
      ),
    ).toEqual({
      top: [
        { label: 'b', count: 5 },
        { label: 'c', count: 3 },
      ],
      rest: 1,
    });
  });

  it('namunadagi kabi matn tuzadi', () => {
    const texts = buildAnalyticalReportParagraphs(sample(), NOW).map((p) => p.text);
    expect(texts[0]).toBe(
      'Қашқадарё вилоятида жорий йилнинг 11 ойи давомида содир этилган ахборот технологиялари соҳасидаги жиноятлар аҳволи юзасидан',
    );
    expect(texts).toContain(
      'Жорий йилнинг 11 ойи якуни бўйича ахборот технологиялари соҳасидаги жиноий ҳолатлар билан боғлиқ 6 691 та мурожаат (7 327/6 691) келиб тушиб, 636 тага ёки 8,7 фоизга камайган.',
    );
    expect(texts).toContain(
      'Жорий йилнинг 11 ойида вилоят ҳудудида Ахборот технологиялари соҳасида 6 267 та жиноят қайд этилиб, ўтган йилга нисбатан 1 983 тага (4 284/6 267) ошган.',
    );
    expect(texts).toContain(
      'Жорий йил 11 ой якунида 2 067 та (оператив) жиноят фош этилган бўлса, ИЦ ҳисоботига кўра бу кўрсатгич 344 тани ташкил этмоқда.',
    );
    expect(texts).toContain(
      'Қашқадарёда 11 ойда содир этилган кибержиноятлар натижасида фуқароларга 33 млрд 471 млн сўм моддий зарар етказилган.',
    );
    expect(texts).toContain('– 1 209 таси бошқа турдаги усулларга тўғри келган.');
    expect(texts).toContain('1-qator');
    expect(texts).toContain('2-qator');
    expect(texts).not.toContain('АПК Қўриқчи иловасига уланиш ҳолати');
    expect(texts[texts.length - 1]).toBe('Маърузам тугади.');
  });

  it('qo‘lda kiritilmagan ko‘rsatkichlar jumlasi tushib qoladi', () => {
    const data = sample();
    data.solved.ic = null;
    data.damage.recovered = null;
    data.applications.prevTotal = 0;
    const texts = buildAnalyticalReportParagraphs(data, NOW).map((p) => p.text);
    expect(texts.some((t) => t.includes('ИЦ ҳисоботига'))).toBe(false);
    expect(texts.some((t) => t.includes('қопланган'))).toBe(false);
    expect(texts.some((t) => t.includes('6 691 та мурожаат келиб тушган.'))).toBe(true);
  });

  it('raqamlar, tushunchalar va qavsdagi izohlarni rang bilan belgilaydi', () => {
    const paras = buildAnalyticalReportParagraphs(sample(), NOW);
    for (const p of paras) {
      expect(p.segments.map((s) => s.text).join('')).toBe(p.text);
      expect(p.text).not.toMatch(/[\uE000\uE001]/);
    }
    const apps = paras.find((p) => p.text.includes('та мурожаат'))!;
    const tones = (t: string) => apps.segments.find((s) => s.text === t)?.tone;
    expect(tones(formatCount(6691))).toBe('num');
    expect(tones('мурожаат')).toBe('key');
    expect(tones(`(${formatCount(7327)}/${formatCount(6691)})`)).toBe('note');
    expect(tones('камайган')).toBe('down');
    const manual = paras.find((p) => p.text === '1-qator')!;
    expect(manual.segments[0]).toEqual({ text: '1', tone: 'num' });
  });

  it('haqiqiy DOCX (zip) qaytaradi', async () => {
    const buf = await buildAnalyticalReportDocx(sample(), NOW);
    expect(buf.subarray(0, 2).toString()).toBe('PK');
    expect(buf.length).toBeGreaterThan(3000);
  });
});

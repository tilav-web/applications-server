import { parseInvestigatorRawLabel } from '../detected-crimes/investigators.service';
import {
  analyzeCriminalCaseFabula,
  deriveProceduralStageAndSolved,
  detectCrimeMethodCodeFromText,
  effectiveProceduralStage,
  extractDamageFromText,
  normalizeDistrictKey,
  parseSolvedBoolean,
  reconcileProceduralStageWithSolved,
} from './criminal-cases.utils';

describe('criminal-cases.utils & investigator normalizer', () => {
  it('normalizes abbreviated and full district names identically while separating city vs district', () => {
    expect(normalizeDistrictKey('Chiroqchi t.')).toEqual({
      full: 'chiroqchi t.',
      stem: 'chiroqchi',
      isCity: false,
    });
    expect(normalizeDistrictKey('Чироқчи тумани')).toEqual({
      full: 'chiroqchi tumani',
      stem: 'chiroqchi',
      isCity: false,
    });
    expect(normalizeDistrictKey("G'uzor t.").stem).toBe(normalizeDistrictKey('Ғузор тумани').stem);
    expect(normalizeDistrictKey('Qarshi sh.')).toMatchObject({ stem: 'qarshi', isCity: true });
    expect(normalizeDistrictKey('Қарши шаҳри')).toMatchObject({ stem: 'qarshi', isCity: true });
    expect(normalizeDistrictKey('Qarshi t.')).toMatchObject({ stem: 'qarshi', isCity: false });
  });

  it('derives procedural_stage and true is_solved from investigation_result and card_approval_status', () => {
    expect(
      deriveProceduralStageAndSolved({
        solvedRaw: null,
        investigationResult: 'ЖПКнинг 388-моддаси (айблов хулосаси билан)',
        cardApprovalStatus: 'Судга юборилди',
      }),
    ).toEqual({ proceduralStage: 'SENT_TO_COURT', isSolved: true });

    expect(
      deriveProceduralStageAndSolved({
        solvedRaw: null,
        investigationResult: 'ЖПКнинг 84-моддаси 5-қисм 2-банди (чин кўнгилдан пушаймон)',
        cardApprovalStatus: 'Жиноят иши тугатилган',
      }),
    ).toEqual({ proceduralStage: 'TERMINATED', isSolved: true });

    expect(
      deriveProceduralStageAndSolved({
        solvedRaw: null,
        investigationResult: 'ЖПКнинг 364-моддаси 1-қисми 2-банди (қидирув)',
        cardApprovalStatus: 'Тўхтатилган',
      }),
    ).toEqual({ proceduralStage: 'WANTED', isSolved: true });

    expect(
      deriveProceduralStageAndSolved({
        solvedRaw: null,
        investigationResult: 'ЖПКнинг 364-моддаси 1-қисми 1-банди (айбланувчи номалум)',
        cardApprovalStatus: 'Тўхтатилган',
      }),
    ).toEqual({ proceduralStage: 'SUSPENDED_UNKNOWN', isSolved: false });

    expect(
      deriveProceduralStageAndSolved({
        solvedRaw: null,
        investigationResult: null,
        cardApprovalStatus: 'Тасдиқланган',
      }),
    ).toEqual({ proceduralStage: 'IN_INVESTIGATION', isSolved: false });
  });

  it('extracts structured damage, cards with roles, phones, platform, method, victim, and 102/112 appeal info from fabula', () => {
    const fabula =
      'Қарши шаҳар, “Ойдин” МФЙда яшовчи 26.06.1981 йилда туғилган фуқаро Сатторова Сохиба Пирназаровна 2026 йил 17 август куни Қашқадарё вилояти ИИБ 112 рақамига мурожаат (Е№-37390) қилиб, Телеграм месенджери орқали zararli APK файл юклаб олганидан сўнг ўзига тегишли бўлган 9860 1901 1060 9921 рақамли картасидан номаълум шахс 16 млн. сўм пулларини 8600 0417 2046 8516 рақамли картага ўтказиб олгани ва +998 90 123-45-67 рақамидан қўнғироқ қилганини билдирган.';

    const insights = analyzeCriminalCaseFabula(fabula, '169-модда');
    expect(insights.damageAmount).toBe(16_000_000);
    expect(insights.damageCurrency).toBe('UZS');
    expect(insights.platform).toBe('TELEGRAM');
    expect(insights.crimeMethodCode).toBe('1');
    expect(insights.appealChannel).toBe('112');
    expect(insights.appealNumberRaw).toBe('E№-37390');
    expect(insights.victimFullName).toBe('Сатторова Сохиба Пирназаровна');
    expect(insights.victimBirthDate).toBe('1981-06-26');
    expect(insights.phoneNumbers).toEqual(['998901234567']);
    expect(insights.cards).toEqual([
      { cardNumber: '9860190110609921', role: 'VICTIM' },
      { cardNumber: '8600041720468516', role: 'SUSPECT' },
    ]);

    expect(extractDamageFromText('картасидан 3.641.000 сўм ечиб олинган')).toEqual({
      damageAmount: 3_641_000,
      damageCurrency: 'UZS',
    });
    expect(extractDamageFromText('2 500 АҚШ доллари миқдорида зарар')).toEqual({
      damageAmount: 2_500,
      damageCurrency: 'USD',
    });
  });

  it('strips extended investigator positions and rejects bare generic titles like Surishtiruvchi', () => {
    expect(
      parseInvestigatorRawLabel("Bo'linma Boshlig'i Islomov Farruxjon Ubaydullo o'g'li"),
    ).toEqual({
      fullName: "Islomov Farruxjon Ubaydullo o'g'li",
      position: "Bo'linma boshlig'i",
    });
    expect(
      parseInvestigatorRawLabel(
        "Tuman/shahar Iib Boshlig'i O'rinbosari Tursunov Shohruh Mannon o'g'li",
      ),
    ).toEqual({
      fullName: "Tursunov Shohruh Mannon o'g'li",
      position: "Tuman/shahar IIB boshlig'i o'rinbosari",
    });
    expect(parseInvestigatorRawLabel('Surishtiruvchi')).toEqual({
      fullName: '',
      position: 'Surishtiruvchi',
    });
  });

  it('prefers the total (jami/zarar) amount over a smaller direct amount in the same fabula', () => {
    expect(
      extractDamageFromText("Jami 16 mln so'm zarar yetkazilgan, shundan 500 000 so'mni o'tkazgan"),
    ).toEqual({ damageAmount: 16_000_000, damageCurrency: 'UZS' });
    expect(
      extractDamageFromText('Жами 16 млн сўм зарар етказилган, 500 000 сўмни ўтказган'),
    ).toEqual({ damageAmount: 16_000_000, damageCurrency: 'UZS' });
    // faqat bitta summa — o'zgarmaydi
    expect(extractDamageFromText("500 000 so'm yechib olingan")).toEqual({
      damageAmount: 500_000,
      damageCurrency: 'UZS',
    });
    // kalit so'z yaqinidagi summa kattaroq tasodifiy summadan ustun
    expect(extractDamageFromText("Hisobda 50 mln so'm bor edi, jami zarar 2 000 000 so'm")).toEqual(
      { damageAmount: 2_000_000, damageCurrency: 'UZS' },
    );
  });

  it('parseSolvedBoolean checks negatives before positives', () => {
    expect(parseSolvedBoolean('Фош этилмаган')).toBe(false);
    expect(parseSolvedBoolean('fosh etilmagan')).toBe(false);
    expect(parseSolvedBoolean('Ёчилмаган, етилмаган')).toBe(false);
    expect(parseSolvedBoolean('Йўқ')).toBe(false);
    expect(parseSolvedBoolean("yo'q")).toBe(false);
    expect(parseSolvedBoolean('нет')).toBe(false);
    expect(parseSolvedBoolean('Фош этилган')).toBe(true);
    expect(parseSolvedBoolean('Ҳа')).toBe(true);
    expect(parseSolvedBoolean('ha')).toBe(true);
    expect(parseSolvedBoolean(null)).toBe(false);
  });

  it('maps a NULL stage by is_solved (same as list filter) and reconciles stage with is_solved', () => {
    expect(effectiveProceduralStage(null, false)).toBe('SUSPENDED_UNKNOWN');
    expect(effectiveProceduralStage(null, true)).toBe('SENT_TO_COURT');
    expect(effectiveProceduralStage('WANTED', false)).toBe('WANTED');
    expect(reconcileProceduralStageWithSolved('SENT_TO_COURT', false)).toBe('IN_INVESTIGATION');
    expect(reconcileProceduralStageWithSolved('IN_INVESTIGATION', true)).toBe('IN_INVESTIGATION');
    expect(reconcileProceduralStageWithSolved(null, true)).toBeNull();
    expect(reconcileProceduralStageWithSolved('WANTED', true)).toBe('WANTED');
  });

  describe('extractDamageFromText context and multipliers', () => {
    const uzs = (n: number) => ({ damageAmount: n, damageCurrency: 'UZS' });

    it('does not multiply an already grouped number followed by "минг" (typo)', () => {
      expect(extractDamageFromText('жами 4.779.000 минг сўм зарар')).toEqual(uzs(4_779_000));
      expect(extractDamageFromText('соат 20:57 да 500.000 сўм, жами 740 000 минг сўм')).toEqual(
        uzs(740_000),
      );
    });

    it('still multiplies small numbers before "минг"', () => {
      expect(extractDamageFromText('500 минг сўм ечиб олинган')).toEqual(uzs(500_000));
      expect(extractDamageFromText('16 млн 500 минг сўм ечиб олинган')).toEqual(uzs(16_500_000));
    });

    it('treats a grouped full number followed by "млн" as already complete and reads 3-part compounds', () => {
      expect(extractDamageFromText('картасидан 4.050.000 млн. сўм ечиб олган')).toEqual(
        uzs(4_050_000),
      );
      expect(extractDamageFromText('жами 16 млн. 495 минг 728 сўм ташлаб берган')).toEqual(
        uzs(16_495_728),
      );
      expect(extractDamageFromText('5 млн 452.600 минг сўм ўтказиб берган')).toEqual(
        uzs(5_452_600),
      );
    });

    it('does not take a promised "жами" credit amount over a real loss amount', () => {
      expect(
        extractDamageFromText(
          'жами 50 млн сўм кредит расмийлаштириб беришини айтди, 1 800 000 сўм ташлаб берган',
        ),
      ).toEqual(uzs(1_800_000));
    });

    it('reads three-level млрд/млн/минг amounts and ignores promised lottery prizes', () => {
      expect(extractDamageFromText('(32 млрд. 214 млн. 952 минг 100 сўм) крипто олиш')).toEqual(
        uzs(32_214_952_100),
      );
      expect(extractDamageFromText('1 млрд 200 млн сўм ечиб олинган')).toEqual(uzs(1_200_000_000));
      expect(extractDamageFromText('1 миллиард сўм ечиб олинган')).toEqual(uzs(1_000_000_000));
      expect(
        extractDamageFromText(
          '606.240.000 сўм ютуқ чиққанини айтиб, жами 3.000.000 сўм ташлаб берган',
        ),
      ).toEqual(uzs(3_000_000));
      expect(
        extractDamageFromText('лотерея ютуғи 606.240.000 сўм деди, 300.000 сўм пул ташлаб берган'),
      ).toEqual(uzs(300_000));
    });

    it('supports compound "N млн M [минг]" forms', () => {
      expect(extractDamageFromText('2 млн 288 000 сўм ечиб олинган')).toEqual(uzs(2_288_000));
      expect(extractDamageFromText('5 млн 740 800 сўм ўтказган')).toEqual(uzs(5_740_800));
    });

    it('prefers the "жами" total over promised/credit amounts', () => {
      expect(
        extractDamageFromText(
          '33.000.000 сўм кредит ваъда қилди, жами 1.690.000 сўм ўтказиб берди',
        ),
      ).toEqual(uzs(1_690_000));
      expect(
        extractDamageFromText(
          '11 фоиз устама билан 300 млн сўм ваъда, 330.000 сўм, жами 1.210.000 сўм',
        ),
      ).toEqual(uzs(1_210_000));
    });

    it('prefers amounts next to loss verbs over promised ones when no total is given', () => {
      expect(
        extractDamageFromText(
          'йиллик 18 фоиз устама билан 100 млн сўм берамиз деди, 600.000 сўм пул ташлаб бериб алданган',
        ),
      ).toEqual(uzs(600_000));
    });
  });
});

describe('detectCrimeMethodCodeFromText — zaxira qoidalar', () => {
  it.each([
    ['168-модда', 'номаълум шахс пулларини кўпайтириб беришини айтиб алдаган', '4'],
    ['168-модда', 'Германия давлатига ишга жўнатишини айтиб пул олган', '18'],
    ['168-модда', 'телиграм ижтимоий тармоғи орқали танишган шахс алдаган', '10'],
    ['168-модда', 'конпенсация пули чиқди деб 2 млн сўм ташлатиб олган', '25'],
    ['169-модда', '“Mikrokredit bank” картасидан номаълум шахслар пулларини ечиб кетган', '27'],
    ['168-модда', 'номаълум шахсга 800.000 сўм ўтказиб бериб алданган', null],
    ['167-модда', 'мансабдор шахс бюджет маблағини яширин равишда талон-торож қилган', null],
  ])('%s: %s -> %s', (article, text, code) => {
    expect(detectCrimeMethodCodeFromText(text, article)).toBe(code);
  });
});

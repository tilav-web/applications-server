import { parseInvestigatorRawLabel } from '../detected-crimes/investigators.service';
import {
  analyzeCriminalCaseFabula,
  deriveProceduralStageAndSolved,
  extractDamageFromText,
  normalizeDistrictKey,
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
});

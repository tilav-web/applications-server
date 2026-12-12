import {
  buildDualScriptLikeParam,
  isSameNameIgnoringOrder,
  normalizeForDualScriptSearch,
  pickNameBirthMatch,
  splitNormalizedNameTokens,
  sqlDualScriptEquals,
  sqlDualScriptLike,
  sqlDualScriptTokensLike,
} from './dual-script-search.util';

describe('dual-script-search.util', () => {
  it('builds order-insensitive AND token SQL so "Shahzod Kurbonov" matches "Курбонов Шахзод Тулкин угли"', () => {
    const q = sqlDualScriptTokensLike('c.full_name', 'nm', 'Shahzod Kurbonov');
    expect(q).not.toBeNull();
    expect(q!.sql).toBe(
      '(uz_search_norm(c.full_name) ILIKE :nm0 AND uz_search_norm(c.full_name) ILIKE :nm1)',
    );
    expect(q!.params).toEqual({ nm0: '%shaxzod%', nm1: '%kurbonov%' });
    // Bazadagi normalizatsiyalangan qiymat (kirill) har ikkala so'zni o'z ichiga oladi
    const dbNorm = normalizeForDualScriptSearch('Курбонов Шахзод Тулкин угли');
    for (const p of Object.values(q!.params)) {
      expect(dbNorm).toContain(p.replace(/%/g, ''));
    }
    // So'z tartibi teskari bo'lsa ham bir xil to'plam
    expect(sqlDualScriptTokensLike('c.full_name', 'nm', 'Kurbonov Shahzod')!.params).toEqual({
      nm0: '%kurbonov%',
      nm1: '%shaxzod%',
    });
  });

  it('limits tokens to 5, drops 1-char tokens and returns null for empty input', () => {
    expect(splitNormalizedNameTokens('a b ccc dd eee ff gg hh')).toEqual([
      'ccc',
      'dd',
      'eee',
      'ff',
      'gg',
    ]);
    expect(sqlDualScriptTokensLike('c.full_name', 'nm', '  ')).toBeNull();
    expect(sqlDualScriptTokensLike('c.full_name', 'nm', 'a')).toBeNull();
    expect(sqlDualScriptTokensLike('c.full_name', 'nm', '100%')!.params.nm0).toBe('%100\\%%');
  });

  it('ignores patronymic suffixes in comparison and token search', () => {
    expect(
      isSameNameIgnoringOrder("Kurbonov Shahzod Tulkin o'g'li", 'Курбонов Шахзод Тулкин угли'),
    ).toBe(true);
    expect(isSameNameIgnoringOrder('Kurbonov Shahzod Tulkin', 'Курбонов Шахзод Тулкин ўғли')).toBe(
      true,
    );
    expect(
      isSameNameIgnoringOrder('Safarova Shahlo Faxriddin qizi', 'Сафарова Шахло Фахриддин кизи'),
    ).toBe(true);
    expect(splitNormalizedNameTokens('Kurbonov Shahzod Tulkin ugli')).toEqual([
      'kurbonov',
      'shaxzod',
      'tulkin',
    ]);
  });

  it('picks the oldest identical name+birth candidate without identifier conflicts', () => {
    const base = { full_name: 'Kurbonov Shahzod Tulkin', birth_date: '1990-01-01' };
    const list = [
      { id: 'a', ...base, passport: 'AA1111111' },
      { id: 'b', ...base, passport: null },
      { id: 'c', ...base, passport: null },
    ];
    expect(pickNameBirthMatch(list, 'Shahzod Kurbonov Tulkin', { passport: 'AB2222222' })?.id).toBe(
      'b',
    );
    expect(pickNameBirthMatch(list, 'Shahzod Kurbonov Tulkin')?.id).toBe('a');
    expect(
      pickNameBirthMatch([{ ...base, birth_date: null }], 'Kurbonov Shahzod Tulkin'),
    ).toBeNull();
  });

  it('compares names ignoring word order and script', () => {
    expect(isSameNameIgnoringOrder('Shahzod Kurbonov Tulkin', 'Курбонов Шахзод Тулкин')).toBe(true);
    expect(isSameNameIgnoringOrder('Shahzod Kurbonov', 'Shahzod Kurbonov Tulkin')).toBe(false);
    expect(isSameNameIgnoringOrder('', '')).toBe(false);
  });

  it('normalizes Cyrillic and Latin Uzbek names identically including X<->H and apostrophes', () => {
    expect(normalizeForDualScriptSearch('Ҳасанов')).toBe('xasanov');
    expect(normalizeForDualScriptSearch('Хасанов')).toBe('xasanov');
    expect(normalizeForDualScriptSearch('Hasanov')).toBe('xasanov');
    expect(normalizeForDualScriptSearch('Xasanov')).toBe('xasanov');

    expect(normalizeForDualScriptSearch('Шаҳрисабз')).toBe('shaxrisabz');
    expect(normalizeForDualScriptSearch('Shahrisabz')).toBe('shaxrisabz');
    expect(normalizeForDualScriptSearch('Shaxrisabz')).toBe('shaxrisabz');

    expect(normalizeForDualScriptSearch('Шоҳруҳ')).toBe('shoxrux');
    expect(normalizeForDualScriptSearch('Shohruh')).toBe('shoxrux');
    expect(normalizeForDualScriptSearch('Шохрух')).toBe('shoxrux');

    expect(normalizeForDualScriptSearch('Қўзғатилган')).toBe('qozgatilgan');
    expect(normalizeForDualScriptSearch("Qo'zg'atilgan")).toBe('qozgatilgan');
    expect(normalizeForDualScriptSearch('Qo‘zg‘atilgan')).toBe('qozgatilgan');
    expect(normalizeForDualScriptSearch('Qozgatilgan')).toBe('qozgatilgan');

    expect(normalizeForDualScriptSearch('Ғузор тумани')).toBe('guzor tumani');
    expect(normalizeForDualScriptSearch("G'uzor tumani")).toBe('guzor tumani');

    expect(normalizeForDualScriptSearch('Чироқчи')).toBe('chiroqchi');
    expect(normalizeForDualScriptSearch('Chiroqchi')).toBe('chiroqchi');

    expect(normalizeForDualScriptSearch('Ешонқудуқ')).toBe('eshonquduq');
    expect(normalizeForDualScriptSearch('Yeshonquduq')).toBe('eshonquduq');
    expect(normalizeForDualScriptSearch('Eshonquduq')).toBe('eshonquduq');

    expect(normalizeForDualScriptSearch('104051/2026-266сй')).toBe('104051/2026-266sy');
    expect(normalizeForDualScriptSearch('104051/2026-266sy')).toBe('104051/2026-266sy');
  });

  it('builds escaped LIKE params and SQL helpers safely', () => {
    expect(buildDualScriptLikeParam('AJ_2026% Ҳасан')).toBe('%aj\\_2026\\% xasan%');
    expect(buildDualScriptLikeParam("'''")).toBe('__NO_DUAL_SCRIPT_MATCH__');
    expect(sqlDualScriptLike('citizen.full_name', 'q')).toBe(
      'uz_search_norm(citizen.full_name) ILIKE :q',
    );
    expect(sqlDualScriptEquals('citizen.full_name', 'normName')).toBe(
      'uz_search_norm(citizen.full_name) = :normName',
    );
  });
});

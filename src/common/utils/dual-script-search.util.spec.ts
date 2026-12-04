import {
  buildDualScriptLikeParam,
  normalizeForDualScriptSearch,
  sqlDualScriptEquals,
  sqlDualScriptLike,
} from './dual-script-search.util';

describe('dual-script-search.util', () => {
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

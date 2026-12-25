import { StaffDirectory } from '../../common/utils/staff-identity.util';
import { DisplayNames, formatAmount, formatMoment } from './audit-display.service';
import { blockTitle, type HistoryChange, mergeLogs } from './record-history.service';

const CARD = '11111111-1111-4111-8111-111111111111';
const GONE = '22222222-2222-4222-8222-222222222222';

describe('qiymatlarni ko‘rsatish', () => {
  const names = new DisplayNames(
    new StaffDirectory([
      { auth_id: 'a1', user_id: 'u1', username: 'ali', role: 'STAFF', name: 'Karimov Ali' },
    ]),
    new Map([['cards', new Map([[CARD, '8600 12** **** 1234']])]]),
    new Map([
      [
        'transfer',
        new Map([
          ['receiver_card_id', { kind: 'generic' as const, ref: 'cards' }],
          ['amount', { kind: 'decimal' as const, ref: null }],
        ]),
      ],
    ]),
  );
  const show = (entity_type: string, field: string, value: unknown) =>
    names.describe({
      entity_type,
      action: 'UPDATE',
      changes: { [field]: { old: null, new: value } },
      user_id: 'a1',
      username: 'ali',
      role: 'STAFF',
      source: 'HTTP',
      summary: null,
    }).fields[0].new;

  it('summa va sana', () => {
    expect(formatAmount('9997928.00')).toBe('9 997 928');
    expect(formatAmount('1500.50')).toBe('1 500.5');
    expect(formatMoment('2026-12-02')).toBe('02.12.2026');
    expect(formatMoment('2026-12-23T19:00:00.000Z')).toBe('24.12.2026');
    expect(formatMoment('2026-12-25T00:00:00.000Z')).toBe('25.12.2026');
    expect(formatMoment('2026-12-19T15:42:30.434Z')).toBe('19.12.2026 20:42');
  });

  it("ID o'rniga nom, o'chirilgani ham kodsiz", () => {
    expect(show('transfer', 'receiver_card_id', CARD)).toBe('8600 12** **** 1234');
    expect(show('transfer', 'receiver_card_id', GONE)).toBe('o‘chirilgan yozuv');
    expect(show('transfer', 'amount', '700.00')).toBe('700');
    expect(show('transfer', 'status', 'KUTILMOQDA')).toBe('Kutilmoqda');
  });

  it('ichki ro‘yxat o‘qiladigan matnga aylanadi, karta niqoblanadi', () => {
    const text = show('application', 'suspect_tree', [
      { id: 'row-1', field_key: 'card_number', field_label: 'Karta', value: '8600000000001234' },
      { id: 'row-2', field_label: 'Izoh', value: 'x', note: 'y' },
    ]);
    expect(text).toBe('Karta: 860000******1234\nIzoh: x, Izoh: y');
    expect(
      show('transfer', 'custom_fields', [{ label: 'Karta', type: 'CARD', card_id: CARD }]),
    ).toBe('Karta: 8600 12** **** 1234');
  });

  it('matn ichidagi har qanday UUID ekranga chiqmaydi', () => {
    for (const v of [`kod ${GONE}`, [{ foo_id: GONE }], `[{"id":"${GONE}"`]) {
      expect(show('application', 'custom_fields', v) ?? '').not.toContain(GONE);
    }
  });
});

describe('mergeLogs', () => {
  const row = (action: string, changes: object | null) =>
    ({ id: action, action, changes, created_at: new Date(), entity_type: 'transfer' }) as never;

  it('birinchi eski va oxirgi yangi qiymat', () => {
    const merged = mergeLogs([
      row('UPDATE', { amount: { old: 1, new: 2 } }),
      row('UPDATE', { amount: { old: 2, new: 3 }, status: { old: 'A', new: 'B' } }),
    ]);
    expect(merged?.changes).toEqual({
      amount: { old: 1, new: 3 },
      status: { old: 'A', new: 'B' },
    });
  });

  it('qaytgan qiymat yoki yaratilib o‘chirilgan yozuv ko‘rsatilmaydi', () => {
    expect(
      mergeLogs([
        row('UPDATE', { amount: { old: 1, new: 2 } }),
        row('UPDATE', { amount: { old: 2, new: 1 } }),
      ]),
    ).toBeNull();
    expect(mergeLogs([row('CREATE', {}), row('DELETE', {})])).toBeNull();
  });
});

describe('blockTitle', () => {
  const change = (entity: string, action: string, labels: string[] = []) =>
    ({
      entity,
      action,
      fields: labels.map((label) => ({ field: label, label, old: null, new: '1' })),
    }) as unknown as HistoryChange;

  it('yaratish va tahrir', () => {
    expect(blockTitle(change('Murojaat', 'CREATE', ['Summa']), [], 'application')).toBe(
      'Murojaat kiritildi',
    );
    expect(
      blockTitle(
        change('Murojaat', 'UPDATE', ['Jinoyat usuli']),
        [
          change('O‘tkazma', 'UPDATE', ['Summa']),
          change('Zarar', 'CREATE'),
          change('Zarar', 'CREATE'),
        ],
        'application',
      ),
    ).toBe('Jinoyat usuli, O‘tkazma: summa, Zarar qo‘shildi (2 ta)');
    expect(
      blockTitle(change('Murojaat', 'UPDATE', ['A', 'B', 'C', 'D', 'E', 'F']), [], 'application'),
    ).toBe('A, B, C, D va yana 2 ta');
  });
});

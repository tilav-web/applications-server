import { captureDirectWrite, diffChildItems, trackChildItems } from './audit-change.capture';

describe('diffChildItems', () => {
  it("o'zgarmagan ro'yxat uchun null (tartib va bo'sh qiymatlar ahamiyatsiz)", () => {
    expect(
      diffChildItems(
        'custom_fields',
        [
          { name: 'IMEI', value: '1', note: null },
          { name: 'IP', value: '2' },
        ],
        [
          { value: '2', name: 'IP', note: '' },
          { name: 'IMEI', value: '1' },
        ],
      ),
    ).toBeNull();
  });

  it("faqat olib tashlangan va qo'shilgan elementlarni qaytaradi", () => {
    expect(
      diffChildItems(
        'custom_fields',
        [
          { name: 'A', value: '1' },
          { name: 'B', value: '2' },
        ],
        [
          { name: 'A', value: '1' },
          { name: 'B', value: '3' },
        ],
      ),
    ).toEqual({
      custom_fields: { old: [{ name: 'B', value: '2' }], new: [{ name: 'B', value: '3' }] },
    });
  });

  it('bir xil elementlar soni hisobga olinadi', () => {
    expect(diffChildItems('f', [{ a: 1 }], [{ a: 1 }, { a: 1 }])).toEqual({
      f: { old: null, new: [{ a: 1 }] },
    });
  });

  it('karta/telefon raqami niqoblanadi, ID lar esa saqlanadi', () => {
    const id = '11111111-2222-4333-8444-555555555555';
    const diff = diffChildItems(
      'suspects',
      [],
      [{ phone: '+998 90 123 45 67', crime_id: id, year: 1990 }],
    );
    const [row] = diff?.suspects.new as Array<Record<string, unknown>>;
    expect(row.phone).not.toContain('123');
    expect(String(row.phone)).toMatch(/4567$/);
    expect(row.crime_id).toBe(id);
    expect(row.year).toBe(1990);
  });
});

describe('metadata bo‘lmagan (soxta) manager', () => {
  it('ishni baribir bajaradi', async () => {
    const work = jest.fn().mockResolvedValue('ok');
    await expect(captureDirectWrite({} as never, class {}, {}, work)).resolves.toBe('ok');
    const record = await trackChildItems(
      null,
      class {},
      {},
      { entity_type: 'application', entity_id: '1', field: 'x' },
      () => null,
    );
    await expect(record()).resolves.toBeUndefined();
    expect(work).toHaveBeenCalledTimes(1);
  });
});

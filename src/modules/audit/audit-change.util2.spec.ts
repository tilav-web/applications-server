import {
  type ColumnAccessor,
  columnKind,
  diffForUpdate,
  redactAndTruncate,
  sanitizeJsonValue,
  stripInvalidChars,
  valuesEqual,
} from './audit-change.util';

function col(name: string, type?: unknown): ColumnAccessor {
  return {
    propertyName: name,
    databaseName: name,
    type,
    getEntityValue: (e: unknown) => (e as Record<string, unknown>)[name],
  };
}

describe('audit-change.util: unicode safety', () => {
  it('truncates by code points so an emoji at the boundary is never split', () => {
    const text = `${'a'.repeat(1999)}😀tail`;
    const out = redactAndTruncate('note', text) as string;
    expect(out).toBe(`${'a'.repeat(1999)}😀…`);
    expect(Array.from(out).length).toBe(2001);
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(out)).toBe(false);
  });

  it('strips lone surrogates and NULs recursively from jsonb values', () => {
    expect(stripInvalidChars('a\uD83Db\uDE00c\u0000')).toBe('abc');
    expect(sanitizeJsonValue({ k: ['x\uD83D', { y: 'z\u0000' }], 'bad\uDE00key': 1 })).toEqual({
      k: ['x', { y: 'z' }],
      badkey: 1,
    });
    expect(stripInvalidChars('ok 😀')).toBe('ok 😀');
  });
});

describe('audit-change.util: value comparison', () => {
  it('logs 16-digit card numbers differing only in the last digit as changed', () => {
    const diff = diffForUpdate(
      [col('receiver_card_number')],
      { receiver_card_number: '8600123456781234' },
      { receiver_card_number: '8600123456781235' },
    );
    expect(Object.keys(diff)).toEqual(['receiver_card_number']);
  });

  it('treats "007" and "7" as different, but "100.00" and "100" as equal for decimal columns', () => {
    expect(Object.keys(diffForUpdate([col('code')], { code: '007' }, { code: '7' }))).toEqual([
      'code',
    ]);
    expect(valuesEqual('100.00', '100', 'decimal')).toBe(true);
    expect(valuesEqual('100.50', '100.5', 'decimal')).toBe(true);
    expect(valuesEqual('10.00', 10)).toBe(true); // bir tomoni haqiqiy number
    expect(valuesEqual('007', '7', 'decimal')).toBe(false);
    expect(columnKind('numeric')).toBe('decimal');
  });

  it('date-only string and Date normalise to the same YYYY-MM-DD (no phantom UPDATE)', () => {
    // 2026-03-04 00:00 Toshkent = 2026-03-03T19:00Z
    const d = new Date('2026-03-03T19:00:00.000Z');
    expect(valuesEqual('2026-03-04', d, 'date')).toBe(true);
    expect(valuesEqual(d, '2026-03-04')).toBe(true);
    expect(valuesEqual('2026-03-05', d, 'date')).toBe(false);
    expect(
      diffForUpdate([col('birth_date', 'date')], { birth_date: '2026-03-04' }, { birth_date: d }),
    ).toEqual({});
  });

  it('compares timestamps by epoch ms across Date and ISO string', () => {
    const iso = '2026-01-01T00:00:00.000Z';
    expect(valuesEqual(new Date(iso), iso, 'timestamp')).toBe(true);
    expect(valuesEqual(new Date(iso), '2026-01-01T00:00:01.000Z', 'timestamp')).toBe(false);
  });
});

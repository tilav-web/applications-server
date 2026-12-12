import {
  type ColumnAccessor,
  classifyUpdateAction,
  diffForUpdate,
  isIgnoredColumn,
  maskCardNumber,
  redactAndTruncate,
  snapshotForCreate,
} from './audit-change.util';

function cols(...names: string[]): ColumnAccessor[] {
  return names.map((n) => ({
    propertyName: n,
    databaseName: n,
    getEntityValue: (e: unknown) => (e as Record<string, unknown>)[n],
  }));
}

describe('audit-change.util', () => {
  describe('diffForUpdate', () => {
    const columns = cols('status_id', 'note', 'updated_at', 'fabula_search_latin', 'amount');

    it('records only changed columns and ignores noise columns', () => {
      const before = {
        status_id: 's1',
        note: 'a',
        updated_at: new Date(1),
        fabula_search_latin: 'x',
        amount: '10.00',
      };
      const after = {
        status_id: 's2',
        note: 'a',
        updated_at: new Date(2),
        fabula_search_latin: 'y',
        amount: 10,
      };
      const diff = diffForUpdate(columns, before, after);
      expect(Object.keys(diff)).toEqual(['status_id']);
      expect(diff.status_id).toEqual({ old: 's1', new: 's2' });
    });

    it('skips fields not present on the saved entity (undefined) and respects candidates', () => {
      const diff = diffForUpdate(columns, { status_id: 's1', note: 'a' }, { status_id: 's2' }, [
        { propertyName: 'note' },
      ]);
      expect(diff).toEqual({});
    });

    it('treats Date values and equal ISO strings as unchanged', () => {
      const c = cols('decision_date');
      const d = new Date('2026-01-01T00:00:00.000Z');
      expect(
        diffForUpdate(c, { decision_date: d }, { decision_date: '2026-01-01T00:00:00.000Z' }),
      ).toEqual({});
    });

    it('truncates large text to 2000 chars', () => {
      const c = cols('fabula');
      const diff = diffForUpdate(c, { fabula: 'a' }, { fabula: 'b'.repeat(5000) });
      expect((diff.fabula.new as string).length).toBe(2001);
      expect((diff.fabula.new as string).endsWith('…')).toBe(true);
    });
  });

  describe('redaction', () => {
    it('masks passport/pinfl keeping the last 3 chars', () => {
      expect(redactAndTruncate('passport', 'AB1234567')).toBe('******567');
      expect(redactAndTruncate('pinfl', '12345678901234')).toBe('***********234');
    });

    it('masks card numbers like 860012******1234', () => {
      expect(redactAndTruncate('card_number', '8600 1234 5678 1234')).toBe('860012******1234');
      expect(maskCardNumber('8600123456781234')).toBe('860012******1234');
    });

    it('redacts passwords and tokens fully, phones keep last 4', () => {
      expect(redactAndTruncate('password', '$2b$10$abc')).toBe('[REDACTED]');
      expect(redactAndTruncate('telegram_link_token', 'tok')).toBe('[REDACTED]');
      expect(redactAndTruncate('phone_number', '+998901234567')).toBe('*********4567');
    });

    it('redacts values inside change snapshots on create', () => {
      const snap = snapshotForCreate(cols('id', 'pinfl', 'full_name', 'empty'), {
        id: '1',
        pinfl: '12345678901234',
        full_name: 'Ali',
        empty: null,
      });
      expect(Object.keys(snap).sort()).toEqual(['full_name', 'pinfl']);
      expect(snap.pinfl.new).toBe('***********234');
      expect(snap.full_name).toEqual({ old: null, new: 'Ali' });
    });
  });

  it('classifies is_deleted flips as SOFT_DELETE / RESTORE', () => {
    expect(classifyUpdateAction({ is_deleted: { old: false, new: true } })).toBe('SOFT_DELETE');
    expect(classifyUpdateAction({ is_deleted: { old: true, new: false } })).toBe('RESTORE');
    expect(classifyUpdateAction({ note: { old: 'a', new: 'b' } })).toBe('UPDATE');
  });

  it('flags search/normalized columns as ignored', () => {
    expect(isIgnoredColumn('fabula_search_latin')).toBe(true);
    expect(isIgnoredColumn('normalized_value')).toBe(true);
    expect(isIgnoredColumn('hashed_refresh_token')).toBe(true);
    expect(isIgnoredColumn('status_id')).toBe(false);
  });
});

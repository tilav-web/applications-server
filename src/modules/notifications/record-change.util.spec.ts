import type { HistoryBlock, HistoryChange } from '../audit/record-history.service';
import { targetOf } from './record-change.interceptor';
import {
  type ChangeLine,
  excerptPair,
  renderChangeHtml,
  renderChangeText,
  selectLines,
} from './record-change.util';

const own = (fields: HistoryChange['fields'], action: HistoryChange['action'] = 'UPDATE') => ({
  entity_type: 'application',
  entity: 'Murojaat',
  action,
  record: null,
  fields,
});
const block = (...changes: HistoryChange[]) => ({ changes }) as unknown as HistoryBlock;
const f = (field: string, old: string | null, next: string | null) => ({
  field,
  label: field,
  old,
  new: next,
});
const footer = { actor: 'Ali', role: 'Inspektor', at: '26.12.2026 14:32', reason: 'Usul: APK' };

describe('change lines', () => {
  it('keeps only what the person follows', () => {
    const b = block(own([f('status_id', 'Yangi', 'Jarayonda'), f('fabula', 'a', 'b')]));
    expect(selectLines(b, 'application', (k) => k === 'status_id').map((l) => l.key)).toEqual([
      'status_id',
    ]);
    expect(selectLines(b, 'application', () => false)).toEqual([]);
  });

  it('puts the status first, whatever order it was saved in', () => {
    const b = block(own([f('sla_days', '10', '30'), f('status_id', 'a', 'b')]));
    expect(selectLines(b, 'application', () => true).map((l) => l.key)).toEqual([
      'status_id',
      'sla_days',
    ]);
  });

  it('names an added transfer and ignores its link columns', () => {
    const transfer = (action: HistoryChange['action'], fields: HistoryChange['fields']) => ({
      entity_type: 'transfer',
      entity: 'O‘tkazma',
      action,
      record: null,
      fields,
    });
    const added = selectLines(
      block(transfer('CREATE', [f('amount', null, '1 500 000'), f('currency', null, 'UZS')])),
      'application',
      () => true,
    );
    expect(added).toEqual([
      {
        key: 'transfer:add',
        op: 'add',
        label: 'O‘tkazma qo‘shildi',
        old: null,
        new: '1 500 000 UZS',
      },
    ]);
    expect(
      selectLines(
        block(transfer('UPDATE', [f('criminal_case_id', null, 'JI-1')])),
        'application',
        () => true,
      ),
    ).toEqual([]);
  });

  it('deletion is one line, not every field', () => {
    const lines = selectLines(
      block(own([f('x', '1', null)], 'SOFT_DELETE')),
      'application',
      () => true,
    );
    expect(lines.map((l) => l.key)).toEqual(['record:delete']);
  });

  it('long text is shown around the place that changed', () => {
    const same = 'a'.repeat(500);
    const [before, after] = excerptPair(`${same}ESKI`, `${same}YANGI`);
    expect(before).toMatch(/^…a+ESKI$/);
    expect(after).toMatch(/^…a+YANGI$/);
    expect(after.length).toBeLessThan(60);
  });

  it('text and Telegram stay within limits and escape values', () => {
    const lines: ChangeLine[] = Array.from({ length: 14 }, (_, i) => ({
      key: `k${i}`,
      op: 'edit',
      label: `Maydon ${i}`,
      old: '<'.repeat(200),
      new: 'y'.repeat(200),
    }));
    const text = renderChangeText(lines, footer);
    expect(text).toContain('yana 4 ta o‘zgarish');
    expect(text).toContain('Ali (Inspektor) · 26.12.2026 14:32');
    const html = renderChangeHtml('T', lines, footer, (s) => s.replace(/</g, '&lt;'));
    expect(html).not.toContain('<<');
    expect(html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').length).toBeLessThan(4096);
  });
});

describe('targetOf', () => {
  const id = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
  it.each([
    [`/api/applications/${id}`, 'APPLICATION'],
    [`/criminal-cases/${id}/link-applications?x=1`, 'CRIMINAL_CASE'],
    [`/detected-crimes/${id.toUpperCase()}`, 'DETECTED_CRIME'],
  ])('%s', (path, kind) => expect(targetOf(path)).toEqual({ kind, id }));
  it('is null for lists and other sections', () => {
    expect(targetOf('/applications/bulk-status')).toBeNull();
    expect(targetOf(`/transfers/${id}`)).toBeNull();
  });
});

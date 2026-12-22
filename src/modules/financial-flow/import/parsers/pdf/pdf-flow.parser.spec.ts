import type { FlowDraft } from '../../flow-import.types';
import { syntheticCard } from '../../test-helpers';
import type { OcrReader } from './flow-ocr.service';
import {
  assemblePdfDraft,
  type BlockData,
  classifyBadge,
  normalizePdfPhone,
  OCR_CONFIDENCE_WARN,
  parseCurrency,
  parsePdfDate,
  parsePdfFlow,
  pickByConfidence,
} from './pdf-flow.parser';

const ROOT = syntheticCard('560000000000021');
const A = syntheticCard('561400000000022');
const B = syntheticCard('986000000000023');

let idx = 0;
function blk(
  kind: BlockData['block']['kind'],
  depth: number,
  over: Partial<BlockData> = {},
): BlockData {
  idx += 1;
  return {
    block: { page: 0, x: 40 + depth * 96, y: idx * 200, w: 1900, h: 190, kind, depth },
    index: idx,
    card: null,
    cardRaw: null,
    title: null,
    badge: null,
    bank: null,
    at: null,
    atRaw: null,
    phone: null,
    pinfl: null,
    terminal: null,
    description: null,
    app: null,
    amount: null,
    amountRaw: null,
    currency: 'UZS',
    personName: null,
    cells: [],
    ...over,
  };
}

function emptyDraft(): FlowDraft {
  return {
    source: { kind: 'pdf', fileName: 'x.pdf', sha256: 'abc', size: 1 },
    roots: [],
    nodes: [],
    edges: [],
    owners: [],
    registry: [],
    issues: [],
    sheets: [],
    pdf: { pages: [{ index: 0, width: 2104, height: 3000 }], blocks: [] },
  };
}

const AT = '2026-11-10T13:59:00+05:00';

describe('pdf value helpers', () => {
  it('parses export dates with minute precision', () => {
    expect(parsePdfDate('10/11/2026, 13:59')).toBe('2026-11-10T13:59:00+05:00');
    expect(parsePdfDate('1/2/2026 9:05')).toBe('2026-02-01T09:05:00+05:00');
    expect(parsePdfDate('32/13/2026, 25:00')).toBeNull();
    expect(parsePdfDate('garbage')).toBeNull();
  });

  it('classifies operation badges (OCR may mix Р/P)', () => {
    expect(classifyBadge('P2P операция')).toBe('P2P');
    expect(classifyBadge('Р2Р операция')).toBe('P2P');
    expect(classifyBadge('Снятия с банкомата')).toBe('CASH');
    expect(classifyBadge('Платёж (E-Com)')).toBe('PAYMENT');
    expect(classifyBadge('???')).toBeNull();
  });

  it('keeps only valid Uzbek phone numbers', () => {
    expect(normalizePdfPhone('+998901234567')).toBe('998901234567');
    expect(normalizePdfPhone('901234567')).toBe('998901234567');
    expect(normalizePdfPhone('00')).toBeNull();
    expect(normalizePdfPhone('000123456789')).toBeNull();
  });

  it('defaults currency to UZS unless clearly another', () => {
    expect(parseCurrency('UZS (Сум)')).toBe('UZS');
    expect(parseCurrency('UZ$ (Cym)')).toBe('UZS');
    expect(parseCurrency('USD')).toBe('USD');
    expect(parseCurrency('')).toBe('UZS');
  });

  it('prefers the Latin reading unless Russian is clearly more confident', () => {
    const eng = { text: 'Payme', confidence: 90 };
    expect(pickByConfidence(eng, { text: 'Рауте', confidence: 92 }).text).toBe('Payme');
    expect(
      pickByConfidence({ text: 'AnokabaHk', confidence: 40 }, { text: 'Алокабанк', confidence: 90 })
        .text,
    ).toBe('Алокабанк');
  });
});

describe('assemblePdfDraft', () => {
  beforeEach(() => {
    idx = 0;
  });

  it('rebuilds the tree: parent card → block card, victim owner from the header', () => {
    const draft = emptyDraft();
    assemblePdfDraft(draft, [
      blk('header', -1, { personName: 'Aliyev Vali', phone: '998901112233' }),
      blk('root', 0, { card: ROOT, bank: 'Ўзмиллийбанк' }),
      blk('node', 1, {
        card: A,
        cardRaw: A,
        badge: 'P2P операция',
        amount: 150_000,
        at: AT,
        phone: '998903334455',
        pinfl: '31111222333444',
        terminal: '92902929',
        description: 'ALIF UZ U2U 075',
        app: 'Alif mobi',
      }),
      blk('leaf', 2, {
        title: 'Нету карты другая транзакция',
        badge: 'Снятия с банкомата',
        amount: 100_000,
        at: AT,
        description: 'KAPITALBANK ATB',
      }),
      blk('leaf', 1, { card: B, badge: 'P2P операция', amount: 50_000, at: AT }),
    ]);

    expect(draft.roots).toEqual([ROOT]);
    expect(
      draft.edges.map((e) => [e.id, e.depth, e.parentId, e.fromCard, e.targetKind, e.toCard]),
    ).toEqual([
      ['b3', 0, null, ROOT, 'CARD', A],
      ['b4', 1, 'b3', A, 'CASH', null],
      ['b5', 0, null, ROOT, 'CARD', B],
    ]);
    const first = draft.edges[0];
    expect(first).toMatchObject({
      amount: 150_000,
      atPrecision: 'minute',
      terminal: '92902929',
      provider: 'Alif mobi',
      providerGuessed: false,
      sourceRef: { sheet: 'PDF', row: 3 },
    });
    expect(draft.edges[1].targetLabel).toBe('Bankomat: KAPITALBANK ATB');
    expect(draft.owners.find((o) => o.card === ROOT)).toMatchObject({
      fullName: 'Aliyev Vali',
      phone: '998901112233',
    });
    expect(draft.owners.find((o) => o.card === A)).toMatchObject({
      pinfl: '31111222333444',
      phone: '998903334455',
    });
    expect(draft.pdf?.blocks.map((b) => [b.kind, b.edgeId])).toEqual([
      ['header', null],
      ['root', null],
      ['transfer', 'b3'],
      ['transfer', 'b4'],
      ['transfer', 'b5'],
    ]);
  });

  it('recognises crypto / payment targets without a card', () => {
    const draft = emptyDraft();
    assemblePdfDraft(draft, [
      blk('root', 0, { card: ROOT }),
      blk('leaf', 1, {
        title: 'Нету карты другая транзакция',
        badge: 'Платёж (E-Com)',
        description: 'UCOIN WALLET SP',
        amount: 1,
        at: AT,
      }),
      blk('leaf', 1, {
        title: 'Нету карты другая транзакция',
        badge: 'Платёж (E-Com)',
        description: 'DREX',
        amount: 2,
        at: AT,
      }),
    ]);
    expect(draft.edges.map((e) => [e.targetKind, e.targetLabel])).toEqual([
      ['CRYPTO', 'UCOIN WALLET SP'],
      ['PLATFORM', 'DREX'],
    ]);
  });

  it('merges a transfer the export shows twice (leaf + expanded node) and re-parents children', () => {
    const draft = emptyDraft();
    const same = { card: A, amount: 60_000, at: AT, badge: 'P2P операция' };
    assemblePdfDraft(draft, [
      blk('root', 0, { card: ROOT }),
      blk('leaf', 1, same),
      blk('node', 1, same),
      blk('leaf', 2, { card: B, amount: 10_000, at: AT }),
    ]);
    expect(draft.edges.map((e) => e.id)).toEqual(['b2', 'b4']);
    expect(draft.edges[1].parentId).toBe('b2');
    expect(
      draft.issues.some((i) => i.code === 'DUP_IN_FILE' && /3-blok 2-blokning/.test(i.message)),
    ).toBe(true);
  });

  it('flags low OCR confidence and conflicting PINFL for one card', () => {
    const draft = emptyDraft();
    assemblePdfDraft(draft, [
      blk('root', 0, { card: ROOT }),
      blk('node', 1, {
        card: A,
        amount: 1,
        at: AT,
        pinfl: '31111222333444',
        cells: [
          { field: 'terminal', cell: '#2', raw: '3566066Z', confidence: OCR_CONFIDENCE_WARN - 30 },
        ],
      }),
      blk('node', 1, {
        card: A,
        amount: 2,
        at: '2026-11-10T15:00:00+05:00',
        pinfl: '52222333444555',
      }),
    ]);
    expect(draft.issues.find((i) => i.code === 'OCR_LOW_CONFIDENCE')).toMatchObject({
      edgeId: 'b2',
      severity: 'warning',
    });
    expect(draft.issues.some((i) => i.code === 'OWNER_CONFLICT_IN_FILE' && i.card === A)).toBe(
      true,
    );
  });

  it('reports an unreadable victim card', () => {
    const draft = emptyDraft();
    assemblePdfDraft(draft, [blk('root', 0, {}), blk('leaf', 1, { card: A, amount: 1, at: AT })]);
    expect(draft.issues.some((i) => i.code === 'PDF_BLOCK_UNREAD' && i.severity === 'error')).toBe(
      true,
    );
  });
});

describe('parsePdfFlow', () => {
  const noOcr: OcrReader = { read: () => Promise.reject(new Error('should not be called')) };

  it('explains when the PDF has no tree image', async () => {
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF', 'latin1');
    const { draft } = await parsePdfFlow(pdf, 'matn.pdf', noOcr);
    expect(draft.source.kind).toBe('pdf');
    expect(draft.edges).toEqual([]);
    expect(draft.issues[0]).toMatchObject({ severity: 'error', code: 'NO_PDF_BLOCKS' });
  });
});

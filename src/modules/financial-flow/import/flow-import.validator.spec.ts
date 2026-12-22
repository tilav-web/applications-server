import type { FlowDraft, FlowEdgeDraft } from './flow-import.types';
import { applyUserInput, validateEdges } from './flow-import.validator';
import { syntheticCard } from './test-helpers';

const V = syntheticCard('560000000000001');
const A = syntheticCard('561400000000003');

function edge(partial: Partial<FlowEdgeDraft> & { id: string }): FlowEdgeDraft {
  return {
    depth: 0,
    parentId: null,
    fromCard: V,
    fromCardRaw: V,
    targetKind: 'CARD',
    toCard: A,
    targetLabel: null,
    targetRaw: A,
    amount: 1000,
    amountRaw: '1 000,00',
    currency: 'UZS',
    at: '2026-11-08T15:54:53+05:00',
    atRaw: '2026-11-08 15:54:53',
    atPrecision: 'second',
    terminal: null,
    merchantId: null,
    description: null,
    provider: null,
    providerGuessed: false,
    note: null,
    occurrences: 1,
    duplicateRows: [],
    sourceRef: { sheet: 'S', row: 3, cells: [{ field: 'amount', cell: 'C3', raw: '1 000,00' }] },
    ...partial,
  };
}

function draft(edges: FlowEdgeDraft[]): FlowDraft {
  return {
    source: { kind: 'xlsx', fileName: 'f.xlsx', sha256: 'x', size: 1 },
    roots: [V],
    nodes: [],
    edges,
    owners: [],
    registry: [],
    issues: [],
    sheets: [],
  };
}

describe('applyUserInput', () => {
  it("tahrir qo'llanadi, asl qiymat saqlanadi; chiqarilgan qator belgilanadi", () => {
    const d = draft([
      edge({ id: 'e1', amount: null, amountRaw: null }),
      edge({
        id: 'e2',
        depth: 1,
        parentId: 'e1',
        fromCard: A,
        toCard: syntheticCard('561400000000004'),
      }),
    ]);
    const res = applyUserInput(d, {
      edits: [{ edgeId: 'e1', field: 'amount', value: '2 758 000,00' }],
      excludedEdgeIds: ['e2'],
    });
    expect(res[0].amount).toBe(2_758_000);
    expect(res[0].edited).toEqual({ amount: null });
    expect(res[1].excluded).toBe(true);
    expect(res[1].rootCard).toBe(V);
    // draft o'zgarmaydi
    expect(d.edges[0].amount).toBeNull();
  });

  it("targetKind CARD dan boshqasiga o'tsa toCard tozalanadi", () => {
    const res = applyUserInput(draft([edge({ id: 'e1' })]), {
      edits: [{ edgeId: 'e1', field: 'targetKind', value: 'CASH' }],
    });
    expect(res[0]).toMatchObject({ targetKind: 'CASH', toCard: null });
  });
});

describe('validateEdges', () => {
  const codes = (edges: FlowEdgeDraft[], input = {}) =>
    validateEdges(applyUserInput(draft(edges), input), new Date('2026-12-01T00:00:00Z')).map(
      (i) => `${i.severity}:${i.code}`,
    );

  it("summa/sana yo'q va 16 raqamsiz karta — xato", () => {
    expect(codes([edge({ id: 'e1', amount: null, at: null, toCard: '1234' })])).toEqual(
      expect.arrayContaining(['error:AMOUNT_MISSING', 'error:DATE_MISSING', 'error:CARD_INVALID']),
    );
  });

  it("Luhn xatosi faqat ogohlantirish, o'ziga o'tkazma — xato", () => {
    const bad = `${A.slice(0, 15)}${(Number(A[15]) + 1) % 10}`;
    expect(codes([edge({ id: 'e1', toCard: bad })])).toContain('warning:CARD_LUHN');
    expect(codes([edge({ id: 'e1', toCard: V })])).toContain('error:SELF_TRANSFER');
  });

  it("PDF da Luhn xatosi bloklaydi (OCR adashgan bo'lishi mumkin), xabar blok bo'yicha", () => {
    const bad = `${A.slice(0, 15)}${(Number(A[15]) + 1) % 10}`;
    const pdfRef = { sheet: 'PDF', row: 7, cells: [] };
    const issues = validateEdges(
      applyUserInput(draft([edge({ id: 'b7', toCard: bad, amount: null, sourceRef: pdfRef })]), {}),
    );
    const luhn = issues.find((i) => i.code === 'CARD_LUHN');
    expect(luhn?.severity).toBe('error');
    expect(luhn?.message).toMatch(/OCR/);
    expect(issues.find((i) => i.code === 'AMOUNT_MISSING')?.message).toMatch(/^7-blok:/);
  });

  it('bola otadan oldin — ogohlantirish; kelajak sanasi — ogohlantirish', () => {
    const list = codes([
      edge({ id: 'e1' }),
      edge({
        id: 'e2',
        depth: 1,
        parentId: 'e1',
        fromCard: A,
        toCard: syntheticCard('561400000000004'),
        at: '2026-11-08T10:00:00+05:00',
      }),
      edge({ id: 'e3', at: '2027-01-01T00:00:00+05:00' }),
    ]);
    expect(list).toEqual(
      expect.arrayContaining(['warning:CHILD_BEFORE_PARENT', 'warning:DATE_FUTURE']),
    );
  });

  it('chiqarilgan qator tekshirilmaydi', () => {
    expect(codes([edge({ id: 'e1', amount: null })], { excludedEdgeIds: ['e1'] })).toEqual([]);
  });

  describe('kripto / xizmat qabul qiluvchi', () => {
    it("tranzit kripto qatori ma'lumot sifatida ko'rsatiladi, summasiz bo'lsa xato bo'lib qoladi", () => {
      const issues = validateEdges(
        applyUserInput(
          draft([
            edge({
              id: 'c1',
              depth: 1,
              targetKind: 'CRYPTO',
              toCard: null,
              targetRaw: null,
              targetLabel: 'UCOIN WALLET SP',
              amount: null,
              amountRaw: null,
            }),
          ]),
          {},
        ),
      );
      const codes = issues.map((i) => `${i.severity}:${i.code}`);
      expect(codes).toContain('info:TARGET_SERVICE_GUESSED');
      expect(codes).toContain('error:AMOUNT_MISSING');
      expect(codes).not.toContain('info:TARGET_CHANNEL_ONLY');
    });

    it("hodim turini CRYPTO ga o'zgartira oladi", () => {
      const [e] = applyUserInput(draft([edge({ id: 'c2' })]), {
        edits: [{ edgeId: 'c2', field: 'targetKind', value: 'CRYPTO' }],
      });
      expect(e.targetKind).toBe('CRYPTO');
      expect(e.toCard).toBeNull();
    });
  });
});

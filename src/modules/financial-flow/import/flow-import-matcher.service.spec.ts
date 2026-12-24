import type { DataSource, EntityManager } from 'typeorm';

import type { FlowDraft, FlowEdgeDraft } from './flow-import.types';
import { applyUserInput } from './flow-import.validator';
import { FlowImportMatcherService, isDateTypo } from './flow-import-matcher.service';
import { syntheticCard } from './test-helpers';

const V = syntheticCard('560000000000001');
const A = syntheticCard('561400000000003');
const B = syntheticCard('561400000000004');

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
    amount: 1_000_000,
    amountRaw: null,
    currency: 'UZS',
    at: '2026-11-08T15:54:53+05:00',
    atRaw: null,
    atPrecision: 'second',
    terminal: null,
    merchantId: null,
    description: null,
    provider: null,
    providerGuessed: false,
    note: null,
    occurrences: 1,
    duplicateRows: [],
    sourceRef: { sheet: 'S', row: 3, cells: [] },
    ...partial,
  };
}

type Row = Record<string, unknown>;

/** SQL matniga qarab javob beradigan soxta EntityManager */
function fakeManager(data: {
  transfers?: Row[];
  cards?: Row[];
  batches?: Row[];
  citizens?: Row[];
}) {
  const query = jest.fn((sql: string): Promise<Row[]> => {
    if (sql.includes('FROM cards c') && sql.includes('card_phones'))
      return Promise.resolve(data.cards ?? []);
    if (sql.includes('FROM transfers t') && sql.includes('JOIN cards sc'))
      return Promise.resolve(data.transfers ?? []);
    if (sql.includes('flow_import_batches')) return Promise.resolve(data.batches ?? []);
    if (sql.includes('FROM citizens')) return Promise.resolve(data.citizens ?? []);
    return Promise.resolve([]);
  });
  return {
    query,
    getRepository: () => ({
      findOne: () => Promise.resolve(null),
      find: () => Promise.resolve([]),
    }),
  } as unknown as EntityManager;
}

const existingCard = (n: string, extra: Row = {}) => ({
  id: `id-${n}`,
  card_number: n,
  full_name: null,
  citizen_id: null,
  citizen_name: null,
  citizen_pinfl: null,
  bank_name: null,
  transfer_count: 1,
  apps: [],
  phones: [],
  ...extra,
});

function run(edges: FlowEdgeDraft[], manager: EntityManager, draftPatch: Partial<FlowDraft> = {}) {
  const svc = new FlowImportMatcherService({ manager } as unknown as DataSource);
  const d: FlowDraft = {
    source: { kind: 'xlsx', fileName: 'f', sha256: 'abc', size: 1 },
    roots: [V],
    nodes: [],
    edges,
    owners: [],
    registry: [],
    issues: [],
    sheets: [],
    ...draftPatch,
  };
  return svc.match(d, applyUserInput(d, {}), manager);
}

describe('FlowImportMatcherService — dublikatlar', () => {
  const dbTransfer = (patch: Row = {}) => ({
    id: 't1',
    amount: 1_000_000,
    transfer_at: '2026-11-08T10:54:53.000Z',
    destination_type: 'CARD',
    destination_label: null,
    application_id: 'app1',
    application_number: '2026-00451',
    import_batch_id: null,
    sender: V,
    receiver: A,
    terminal: null,
    ...patch,
  });

  it("aynan nusxa (soniyagacha) — 'exact', yaratilmaydi", async () => {
    const res = await run(
      [edge({ id: 'e1' })],
      fakeManager({ cards: [existingCard(V)], transfers: [dbTransfer()] }),
    );
    expect(res.edges.e1.status).toBe('exact');
    expect(res.edges.e1.exact?.transferId).toBe('t1');
    expect(res.issues.some((i) => i.code === 'DUP_EXACT_DB')).toBe(true);
  });

  it("vaqt 90 s farq — 'similar', hodim qarori so'raladi", async () => {
    const res = await run(
      [edge({ id: 'e1' })],
      fakeManager({
        cards: [existingCard(V)],
        transfers: [dbTransfer({ application_id: null, transfer_at: '2026-11-08T10:56:23.000Z' })],
      }),
    );
    expect(res.edges.e1.status).toBe('similar');
    const iss = res.issues.find((i) => i.code === 'DUP_SIMILAR_DB')!;
    expect(iss.decision?.options.map((o) => o.value)).toEqual(['SAME:t1', 'SEPARATE']);
  });

  it("daqiqa aniqligidagi (PDF) qator aniq nusxa deb hisoblanmaydi — 'similar'", async () => {
    const res = await run(
      [edge({ id: 'e1', at: '2026-11-08T15:54:00+05:00', atPrecision: 'minute' })],
      fakeManager({
        cards: [existingCard(V)],
        transfers: [dbTransfer({ application_id: null, transfer_at: '2026-11-08T10:54:00.000Z' })],
      }),
    );
    expect(res.edges.e1.status).toBe('similar');
  });

  it("bitta bazaviy yozuv ikki qatorga 'exact' bo'lmaydi", async () => {
    const res = await run(
      [edge({ id: 'e1' }), edge({ id: 'e2', sourceRef: { sheet: 'S', row: 4, cells: [] } })],
      fakeManager({ cards: [existingCard(V)], transfers: [dbTransfer()] }),
    );
    expect(res.edges.e1.status).toBe('exact');
    expect(res.edges.e2.status).not.toBe('exact');
  });

  it("bazada qabul qiluvchi yo'q (arizada kiritilmagan) — 'similar', sababi to'g'ri yoziladi", async () => {
    const res = await run(
      [edge({ id: 'e1', at: '2026-11-08T15:54:00+05:00', atPrecision: 'minute' })],
      fakeManager({
        cards: [existingCard(V)],
        transfers: [
          dbTransfer({
            application_id: null,
            receiver: null,
            transfer_at: '2026-11-08T10:54:00.000Z',
          }),
        ],
      }),
    );
    expect(res.edges.e1.status).toBe('similar');
    expect(res.edges.e1.similar[0].reason).toBe(
      'summa va vaqt bir xil, bazada qabul qiluvchi ko‘rsatilmagan',
    );
  });

  it("sanasi xato kiritilgan (oy farq qiladi, soat bir xil) — 'similar', hodim qaror qiladi", async () => {
    const res = await run(
      [edge({ id: 'e1', at: '2026-12-22T22:11:00+05:00', atPrecision: 'minute' })],
      fakeManager({
        cards: [existingCard(V)],
        transfers: [dbTransfer({ receiver: null, transfer_at: '2026-11-22T17:11:00.000Z' })],
      }),
    );
    expect(res.edges.e1.status).toBe('similar');
    expect(res.edges.e1.similar[0].reason).toContain('22.11.2026 ↔ 22.12.2026');
  });

  it('summa bir xil, lekin soat ham, sana ham boshqa — yangi', async () => {
    const res = await run(
      [edge({ id: 'e1', at: '2026-12-22T22:11:00+05:00', atPrecision: 'minute' })],
      fakeManager({
        cards: [existingCard(V)],
        transfers: [dbTransfer({ receiver: null, transfer_at: '2026-11-22T12:00:00.000Z' })],
      }),
    );
    expect(res.edges.e1.status).toBe('new');
  });

  it("arizada hodim kiritgan o'tkazma (qabul qiluvchisiz) — tayanch, avtomatik bog'lanadi", async () => {
    const res = await run(
      [edge({ id: 'e1', at: '2026-11-08T15:54:37+05:00' })],
      fakeManager({
        cards: [existingCard(V)],
        transfers: [dbTransfer({ receiver: null, transfer_at: '2026-11-08T10:54:00.000Z' })],
      }),
    );
    expect(res.edges.e1.status).toBe('exact');
    expect(res.edges.e1.exact?.reason).toContain('arizadagi');
    const iss = res.issues.find((i) => i.code === 'DUP_EXACT_DB')!;
    expect(iss.message).toContain('2026-00451-arizadagi');
    expect(iss.message).toContain('qabul qiluvchi karta fayldan yoziladi');
  });

  it("tayanch faqat birinchi bosqich va qo'lda kiritilgan ariza o'tkazmasi uchun", async () => {
    const transit = await run(
      [
        edge({
          id: 'e1',
          depth: 1,
          parentId: null,
          at: '2026-11-08T15:54:00+05:00',
          atPrecision: 'minute',
        }),
      ],
      fakeManager({
        cards: [existingCard(V)],
        transfers: [dbTransfer({ receiver: null, transfer_at: '2026-11-08T10:54:00.000Z' })],
      }),
    );
    expect(transit.edges.e1.status).toBe('similar');
    const imported = await run(
      [edge({ id: 'e1', at: '2026-11-08T15:54:00+05:00', atPrecision: 'minute' })],
      fakeManager({
        cards: [existingCard(V)],
        transfers: [
          dbTransfer({
            receiver: null,
            import_batch_id: 'b1',
            transfer_at: '2026-11-08T10:54:00.000Z',
          }),
        ],
      }),
    );
    expect(imported.edges.e1.status).toBe('similar');
  });

  it("Excel reyestridagi vaqt arizadagi o'tkazmaga mos kelsa — tayanch", async () => {
    const res = await run(
      [edge({ id: 'e1', at: '2026-12-22T20:45:21+05:00' })],
      fakeManager({
        cards: [existingCard(V)],
        transfers: [dbTransfer({ receiver: null, transfer_at: '2026-12-22T16:55:00.000Z' })],
      }),
      {
        registry: [
          {
            index: 2,
            fromCard: V,
            amount: 1_000_000,
            at: '2026-12-22T21:55:00+05:00',
            bank: null,
            sourceRef: { sheet: 'S', row: 40, cells: [] },
            matchedEdgeId: 'e1',
          },
        ],
      },
    );
    expect(res.edges.e1.status).toBe('exact');
  });

  it('boshqa qabul qiluvchi, summa boshqa — yangi', async () => {
    const res = await run(
      [edge({ id: 'e1', toCard: B, amount: 5 })],
      fakeManager({ cards: [existingCard(V)], transfers: [dbTransfer()] }),
    );
    expect(res.edges.e1.status).toBe('new');
  });

  it('fayl avval yuklangan bo‘lsa — FILE_ALREADY_IMPORTED xatosi', async () => {
    const res = await run(
      [edge({ id: 'e1' })],
      fakeManager({
        batches: [
          {
            id: 'b1',
            created_at: '2026-12-20T10:00:00Z',
            stats: { created: 77 },
            who: 'Aliyev Vali',
          },
        ],
      }),
    );
    expect(res.fileImported?.batchId).toBe('b1');
    expect(res.issues.find((i) => i.code === 'FILE_ALREADY_IMPORTED')?.severity).toBe('error');
  });

  it('bazadagi karta egasi boshqa JSHSHIR bilan — ziddiyat, ustidan yozilmaydi', async () => {
    const res = await run(
      [edge({ id: 'e1' })],
      fakeManager({
        cards: [
          existingCard(A, { citizen_id: 'c1', citizen_name: 'X', citizen_pinfl: '11111111111111' }),
        ],
      }),
      {
        owners: [
          { card: A, fullName: 'Y', pinfl: '22222222222222', phone: null, bank: null, sources: [] },
        ],
      },
    );
    expect(res.owners[A].action).toBe('conflict');
    expect(res.issues.some((i) => i.code === 'OWNER_CONFLICT_DB')).toBe(true);
  });

  it("JSHSHIR bazada bor, karta egasiz — mavjud fuqaroga bog'lanadi", async () => {
    const res = await run(
      [edge({ id: 'e1' })],
      fakeManager({ citizens: [{ id: 'c9', full_name: 'Y', pinfl: '22222222222222' }] }),
      {
        owners: [
          { card: A, fullName: 'Y', pinfl: '22222222222222', phone: null, bank: null, sources: [] },
        ],
      },
    );
    expect(res.owners[A]).toMatchObject({ action: 'link-citizen', citizenId: 'c9' });
  });
});

describe('isDateTypo', () => {
  const at = (iso: string) => Date.parse(iso);
  it('bitta qism (kun / oy / yil) farq qilsa va soat bir xil bo‘lsa — true', () => {
    expect(isDateTypo(at('2026-11-22T22:11:00+05:00'), at('2026-12-22T22:11:00+05:00'))).toBe(true);
    expect(isDateTypo(at('2026-12-02T09:00:00+05:00'), at('2026-12-20T09:00:30+05:00'))).toBe(true);
    expect(isDateTypo(at('2025-12-22T09:00:00+05:00'), at('2026-12-22T09:00:00+05:00'))).toBe(true);
  });
  it('soat boshqa yoki ikki qism farq qilsa — false', () => {
    expect(isDateTypo(at('2026-11-22T22:11:00+05:00'), at('2026-12-22T21:11:00+05:00'))).toBe(
      false,
    );
    expect(isDateTypo(at('2026-11-21T22:11:00+05:00'), at('2026-12-22T22:11:00+05:00'))).toBe(
      false,
    );
  });
});

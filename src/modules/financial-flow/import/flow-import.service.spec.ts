import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import * as ExcelJS from 'exceljs';

import { Role } from '../../../common/enums/role.enum';
import type { JwtAccessPayload } from '../../../common/types/jwt-payload.interface';
import { FlowImportService } from './flow-import.service';
import type { FlowImportMatcherService, FlowMatchResult } from './flow-import-matcher.service';
import { syntheticCard } from './test-helpers';

const V = syntheticCard('560000000000011'); // jabrlanuvchi
const A = syntheticCard('561400000000012');
const NB = '\u00A0';

/** Eng sodda zanjir: V → A → bankomat */
async function buildChain(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Лист1');
  ws.getRow(2).values = [
    '',
    'Karta 1',
    'Summa',
    'Vaqt',
    'Terminal ID',
    'MerchandID',
    'Ilova',
    'Karta 2',
    'Summa',
    'Vaqt',
    'Terminal ID',
    'MerchandID',
    'Ilova',
    'Karta 3',
  ];
  ws.getCell('B3').value = V;
  ws.getCell('C3').value = `1${NB}000${NB}000,00`;
  ws.getCell('D3').value = '2026-11-08 15:54:53';
  ws.getCell('H3').value = A;
  ws.getCell('I3').value = `900${NB}000,00`;
  ws.getCell('J3').value = '2026-11-08 16:02:11';
  ws.getCell('K3').value = '99800001';
  ws.getCell('N3').value = '↑Выдача наличных через банкомат';
  return Buffer.from(await wb.xlsx.writeBuffer());
}

function emptyMatch(over: Partial<FlowMatchResult> = {}): FlowMatchResult {
  return {
    cards: {},
    banks: {},
    edges: {},
    owners: {},
    terminalsKnown: [],
    merchantsKnown: [],
    providersKnown: [],
    rootSuggestions: {},
    fileImported: null,
    issues: [],
    ...over,
  };
}

const similarCandidate = {
  transferId: 'db-transfer-1',
  amount: 1_000_000,
  at: '2026-11-08T15:55:30+05:00',
  sender: V,
  receiver: A,
  terminal: null,
  destinationType: 'CARD',
  destinationLabel: null,
  applicationId: null,
  applicationNumber: null,
  importBatchId: null,
  reason: 'Summa bir xil, vaqt 37 s farq',
};

function user(role: Role, sub = 'auth-1'): JwtAccessPayload {
  return { sub, role } as unknown as JwtAccessPayload;
}

function setup() {
  const store = new Map<string, string>();
  const redis = {
    set: jest.fn((k: string, v: string) => {
      store.set(k, v);
      return Promise.resolve('OK');
    }),
    get: jest.fn((k: string) => Promise.resolve(store.get(k) ?? null)),
    del: jest.fn((k: string) => Promise.resolve(store.delete(k) ? 1 : 0)),
  };
  const manager = {
    query: jest.fn((sql: string) => {
      if (sql.includes('FROM applications')) {
        return Promise.resolve([{ id: 'app-1', application_number: 'A-1', district_id: 'd-1' }]);
      }
      if (sql.includes('SELECT DISTINCT application_id')) {
        return Promise.resolve([{ application_id: 'app-1' }]);
      }
      if (sql.startsWith('DELETE')) return Promise.resolve([[{ id: 't1' }, { id: 't2' }], 2]);
      return Promise.resolve([]);
    }),
    update: jest.fn(() => Promise.resolve({})),
  };
  const dataSource = {
    manager,
    transaction: jest.fn((fn: (m: typeof manager) => Promise<unknown>) => fn(manager)),
  };
  const batchRepo = { findOne: jest.fn() };
  const userRepo = {
    findOne: jest.fn(() => Promise.resolve({ id: 'user-1', assigned_districts: [{ id: 'd-1' }] })),
  };
  const matcher = { match: jest.fn(() => Promise.resolve(emptyMatch())) };
  const minio = { uploadBuffer: jest.fn(() => Promise.resolve()) };
  const sync = { syncApplicationById: jest.fn(() => Promise.resolve()) };
  const stats = { invalidate: jest.fn(() => Promise.resolve()) };

  const service = new FlowImportService(
    dataSource as never,
    batchRepo as never,
    userRepo as never,
    matcher as unknown as FlowImportMatcherService,
    redis as never,
    minio as never,
    sync as never,
    stats as never,
    { read: jest.fn() } as never,
  );
  const writeImport = jest
    .spyOn(service as unknown as { writeImport: () => Promise<unknown> }, 'writeImport')
    .mockResolvedValue({
      batchId: 'batch-1',
      created: 2,
      linked: 0,
      excluded: 0,
      cardsCreated: 2,
      citizensCreated: 0,
      applicationIds: ['app-1'],
    });
  return {
    service,
    redis,
    manager,
    dataSource,
    batchRepo,
    userRepo,
    matcher,
    minio,
    sync,
    stats,
    writeImport,
  };
}

describe('FlowImportService', () => {
  let buffer: Buffer;
  beforeAll(async () => {
    buffer = await buildChain();
  });

  describe('preview', () => {
    it('rejects non-xlsx files', async () => {
      const { service } = setup();
      await expect(service.preview(buffer, 'oqim.pdf', {})).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('rejects unreadable Excel', async () => {
      const { service } = setup();
      await expect(
        service.preview(Buffer.from('not a zip'), 'oqim.xlsx', {}),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('parses, stores the file and caches the draft for revalidation', async () => {
      const { service, minio, redis } = setup();
      const res = await service.preview(buffer, 'oqim.xlsx', {}, user(Role.STAFF));

      expect(res.roots).toEqual([V]);
      expect(res.edges).toHaveLength(2);
      expect(res.edges.every((e) => e.status === 'new')).toBe(true);
      expect(res.edges[1]).toMatchObject({ fromCard: A, targetKind: 'CASH', isTransit: true });
      expect(res.canCommit).toBe(true);
      expect(res.summary).toMatchObject({ toCreate: 2, totalAmount: 1_000_000, newCards: 2 });
      expect(minio.uploadBuffer).toHaveBeenCalledWith(
        buffer,
        `flow-imports/${res.source.sha256}.xlsx`,
        expect.any(String),
        'oqim.xlsx',
      );
      expect(redis.set).toHaveBeenCalledWith(
        `uvd:flow_import_preview:${res.previewId}`,
        expect.any(String),
        3600,
      );
    });

    it('still works when MinIO is down', async () => {
      const { service, minio } = setup();
      minio.uploadBuffer.mockRejectedValueOnce(new Error('down'));
      const res = await service.preview(buffer, 'oqim.xlsx', {});
      expect(res.edges).toHaveLength(2);
    });

    it('falls back to memory cache when Redis is unavailable', async () => {
      const { service, redis } = setup();
      redis.set.mockRejectedValue(new Error('no redis'));
      redis.get.mockRejectedValue(new Error('no redis'));
      const res = await service.preview(buffer, 'oqim.xlsx', {});
      const again = await service.revalidate(res.previewId, { excludedEdgeIds: [res.edges[1].id] });
      expect(again.summary.excluded).toBe(1);
    });
  });

  describe('revalidate', () => {
    it('rejects an expired or unknown preview', async () => {
      const { service } = setup();
      await expect(
        service.revalidate('11111111-1111-4111-8111-111111111111', {}),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.revalidate('../etc', {})).rejects.toBeInstanceOf(BadRequestException);
    });

    it('does not let another employee use someone else’s preview', async () => {
      const { service } = setup();
      const res = await service.preview(buffer, 'oqim.xlsx', {}, user(Role.STAFF, 'auth-1'));
      await expect(
        service.revalidate(res.previewId, {}, user(Role.STAFF, 'auth-2')),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('applies edits, keeps the original value and excludes rows', async () => {
      const { service } = setup();
      const first = await service.preview(buffer, 'oqim.xlsx', {});
      const [root, child] = first.edges;
      const res = await service.revalidate(first.previewId, {
        edits: [{ edgeId: root.id, field: 'amount', value: '1 200 000' }],
        excludedEdgeIds: [child.id],
      });
      expect(res.edges[0].amount).toBe(1_200_000);
      expect(res.edges[0].edited).toHaveProperty('amount');
      expect(res.edges[1].status).toBe('excluded');
      expect(res.summary).toMatchObject({ toCreate: 1, excluded: 1, totalAmount: 1_200_000 });
    });

    it('blocks when the same file was already imported', async () => {
      const { service, matcher } = setup();
      matcher.match.mockResolvedValue(
        emptyMatch({
          fileImported: {
            batchId: 'b1',
            createdAt: '2026-12-20T10:00:00Z',
            createdBy: 'Karimov',
            transferCount: 2,
          },
        }),
      );
      const res = await service.preview(buffer, 'oqim.xlsx', {});
      expect(res.canCommit).toBe(false);
      expect(res.blockers).toContain('Bu fayl allaqachon yuklangan');
    });

    it('links exact DB duplicates instead of creating them', async () => {
      const { service, matcher } = setup();
      const first = await service.preview(buffer, 'oqim.xlsx', {});
      matcher.match.mockResolvedValue(
        emptyMatch({
          edges: {
            [first.edges[0].id]: { status: 'exact', exact: similarCandidate, similar: [] },
          },
        }),
      );
      const res = await service.revalidate(first.previewId, {});
      expect(res.edges[0]).toMatchObject({ status: 'exists', linkTransferId: 'db-transfer-1' });
      expect(res.summary).toMatchObject({ toCreate: 1, toLink: 1 });
      expect(res.canCommit).toBe(true);
    });

    it('requires a decision for similar transfers, then honours SAME / SEPARATE', async () => {
      const { service, matcher } = setup();
      const first = await service.preview(buffer, 'oqim.xlsx', {});
      const id = first.edges[0].id;
      matcher.match.mockResolvedValue(
        emptyMatch({
          edges: { [id]: { status: 'similar', exact: null, similar: [similarCandidate] } },
        }),
      );

      const pending = await service.revalidate(first.previewId, {});
      expect(pending.edges[0].status).toBe('similar');
      expect(pending.canCommit).toBe(false);

      const same = await service.revalidate(first.previewId, {
        decisions: { [id]: 'SAME:db-transfer-1' },
      });
      expect(same.edges[0]).toMatchObject({ status: 'exists', linkTransferId: 'db-transfer-1' });
      expect(same.canCommit).toBe(true);

      const forged = await service.revalidate(first.previewId, {
        decisions: { [id]: 'SAME:some-other-transfer' },
      });
      expect(forged.edges[0].status).toBe('similar');

      const separate = await service.revalidate(first.previewId, {
        decisions: { [id]: 'SEPARATE' },
      });
      expect(separate.edges[0].status).toBe('new');
    });

    it('marks the first transfer as the application damage and the rest as transit', async () => {
      const { service, matcher } = setup();
      matcher.match.mockResolvedValue(
        emptyMatch({
          rootSuggestions: {
            [V]: [
              {
                id: 'app-1',
                number: 'A-1',
                date: null,
                citizenName: null,
                districtId: 'd-1',
                districtName: null,
                matchedBy: 'victim-card',
              },
            ],
          },
        }),
      );
      const res = await service.preview(buffer, 'oqim.xlsx', { rootAssignments: { [V]: 'app-1' } });
      expect(res.rootApplications[V]).toEqual({ id: 'app-1', number: 'A-1', canEdit: true });
      expect(res.edges.map((e) => [e.applicationId, e.isTransit])).toEqual([
        ['app-1', false],
        ['app-1', true],
      ]);
      expect(res.issues.find((i) => i.code === 'ROOT_NOT_IN_APPLICATION')).toBeUndefined();
    });

    it('warns when the chosen application does not contain the victim card', async () => {
      const { service } = setup();
      const res = await service.preview(buffer, 'oqim.xlsx', { rootAssignments: { [V]: 'app-1' } });
      expect(res.issues.some((i) => i.code === 'ROOT_NOT_IN_APPLICATION')).toBe(true);
      expect(res.canCommit).toBe(true);
    });

    it('blocks a district officer from writing into another district’s application', async () => {
      const { service, userRepo } = setup();
      userRepo.findOne.mockResolvedValue({ id: 'user-1', assigned_districts: [{ id: 'd-2' }] });
      const res = await service.preview(
        buffer,
        'oqim.xlsx',
        { rootAssignments: { [V]: 'app-1' } },
        user(Role.DISTRICT_OFFICER),
      );
      expect(res.rootApplications[V]?.canEdit).toBe(false);
      expect(res.canCommit).toBe(false);
      expect(res.issues.some((i) => i.code === 'APPLICATION_FORBIDDEN')).toBe(true);
    });

    it('read-only roles cannot commit', async () => {
      const { service } = setup();
      const res = await service.preview(buffer, 'oqim.xlsx', {}, user(Role.BOSS));
      expect(res.canCommit).toBe(false);
    });
  });

  describe('commit', () => {
    it('re-checks inside a locked transaction, writes, resyncs and drops the preview', async () => {
      const { service, manager, writeImport, sync, stats, redis } = setup();
      const first = await service.preview(buffer, 'oqim.xlsx', {}, user(Role.STAFF));
      const res = await service.commit(first.previewId, {}, user(Role.STAFF));

      expect(res.batchId).toBe('batch-1');
      expect(manager.query.mock.calls[0][0]).toContain('pg_advisory_xact_lock');
      expect(writeImport).toHaveBeenCalledTimes(1);
      expect(sync.syncApplicationById).toHaveBeenCalledWith('app-1');
      expect(stats.invalidate).toHaveBeenCalled();
      expect(redis.del).toHaveBeenCalledWith(`uvd:flow_import_preview:${first.previewId}`);
      // Saqlangandan keyin shu preview qayta ishlatib bo'lmaydi
      await expect(service.commit(first.previewId, {}, user(Role.STAFF))).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('refuses with blockers when the database changed since preview (similar appeared)', async () => {
      const { service, matcher, writeImport } = setup();
      const first = await service.preview(buffer, 'oqim.xlsx', {});
      matcher.match.mockResolvedValue(
        emptyMatch({
          edges: {
            [first.edges[0].id]: { status: 'similar', exact: null, similar: [similarCandidate] },
          },
        }),
      );
      await expect(service.commit(first.previewId, {})).rejects.toBeInstanceOf(ConflictException);
      expect(writeImport).not.toHaveBeenCalled();
    });

    it('refuses read-only roles before opening a transaction', async () => {
      const { service, dataSource } = setup();
      const first = await service.preview(buffer, 'oqim.xlsx', {}, user(Role.BOSS));
      await expect(service.commit(first.previewId, {}, user(Role.BOSS))).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });
  });

  describe('pdf', () => {
    const textOnlyPdf = Buffer.from(
      '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF',
      'latin1',
    );

    it('accepts a PDF, stores it as PDF and explains when no tree image is inside', async () => {
      const { service, minio } = setup();
      const res = await service.preview(textOnlyPdf, 'oqim.pdf', {});
      expect(res.source.kind).toBe('pdf');
      expect(res.pdf).toMatchObject({ pages: [], blocks: [] });
      expect(res.canCommit).toBe(false);
      expect(res.blockers.join(' ')).toMatch(/rasm topilmadi/);
      expect(minio.uploadBuffer).toHaveBeenCalledWith(
        textOnlyPdf,
        `flow-imports/${res.source.sha256}.pdf`,
        'application/pdf',
        'oqim.pdf',
      );
    });

    it('rejects a file that is not really a PDF', async () => {
      const { service } = setup();
      await expect(service.preview(Buffer.from('hello'), 'oqim.pdf', {})).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('rejects other file types', async () => {
      const { service } = setup();
      await expect(service.preview(buffer, 'oqim.docx', {})).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('serves page images only for PDF previews of the same employee', async () => {
      const { service } = setup();
      const xlsx = await service.preview(buffer, 'oqim.xlsx', {}, user(Role.STAFF, 'auth-1'));
      await expect(
        service.getPreviewPage(xlsx.previewId, 0, user(Role.STAFF, 'auth-1')),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        service.getPreviewPage(xlsx.previewId, 0, user(Role.STAFF, 'auth-2')),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('rollback', () => {
    const batch = {
      id: 'batch-1',
      status: 'COMMITTED',
      created_by: 'user-1',
      stats: { created: 2 },
    };

    it('deletes the batch transfers, keeps master records and resyncs applications', async () => {
      const { service, batchRepo, manager, sync } = setup();
      batchRepo.findOne.mockResolvedValue({ ...batch });
      const res = await service.rollback('batch-1', user(Role.STAFF));

      expect(res).toEqual({ ok: true, applications: 1 });
      const sqls = manager.query.mock.calls.map((c) => c[0]);
      expect(sqls.some((s) => s.startsWith('UPDATE applications SET transfer_id = NULL'))).toBe(
        true,
      );
      expect(sqls.some((s) => s.startsWith('DELETE FROM transfers WHERE import_batch_id'))).toBe(
        true,
      );
      expect(sqls.some((s) => /DELETE FROM (cards|citizens|banks)/.test(s))).toBe(false);
      expect(manager.update).toHaveBeenCalledWith(
        expect.anything(),
        'batch-1',
        expect.objectContaining({ status: 'ROLLED_BACK', rolled_back_by: 'user-1' }),
      );
      expect(sync.syncApplicationById).toHaveBeenCalledWith('app-1');
    });

    it('clears fields it filled into linked transfers, only if still unchanged', async () => {
      const { service, batchRepo, manager } = setup();
      batchRepo.findOne.mockResolvedValue({
        ...batch,
        decisions: {
          backfilled: [{ transferId: 'old-1', fields: { receiver_card_id: 'card-9', bogus: 'x' } }],
        },
      });
      await service.rollback('batch-1', user(Role.STAFF));
      const calls = manager.query.mock.calls as unknown as Array<[string, unknown[]]>;
      const undo = calls.filter(([sql]) => sql.startsWith('UPDATE transfers SET'));
      expect(undo).toEqual([
        [
          'UPDATE transfers SET "receiver_card_id" = NULL WHERE id = $1 AND "receiver_card_id" = $2',
          ['old-1', 'card-9'],
        ],
      ]);
      // To'ldirishlar o'chirishdan oldin qaytariladi
      const idxUndo = calls.findIndex(([sql]) => sql.startsWith('UPDATE transfers SET'));
      const idxDel = calls.findIndex(([sql]) => sql.startsWith('DELETE FROM transfers'));
      expect(idxUndo).toBeLessThan(idxDel);
    });

    it('only the uploader or an admin may roll back', async () => {
      const { service, batchRepo, userRepo } = setup();
      batchRepo.findOne.mockResolvedValue({ ...batch });
      userRepo.findOne.mockResolvedValue({ id: 'user-2', assigned_districts: [] });
      await expect(service.rollback('batch-1', user(Role.STAFF, 'auth-2'))).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      await expect(service.rollback('batch-1', user(Role.ADMIN, 'auth-2'))).resolves.toMatchObject({
        ok: true,
      });
    });

    it('cannot roll back twice or a missing batch', async () => {
      const { service, batchRepo } = setup();
      batchRepo.findOne.mockResolvedValueOnce({ ...batch, status: 'ROLLED_BACK' });
      await expect(service.rollback('batch-1')).rejects.toBeInstanceOf(BadRequestException);
      batchRepo.findOne.mockResolvedValueOnce(null);
      await expect(service.rollback('nope')).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});

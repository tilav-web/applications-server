import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { createHash } from 'crypto';
import type { Request } from 'express';
import { Readable } from 'stream';

import { Role } from '../../common/enums/role.enum';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { signOnlyOfficeJwt } from '../applications/documents/utils/onlyoffice-security.util';
import type { AuditService } from '../audit/audit.service';
import type { MinioService } from '../minio/minio.service';
import { RegionalSummariesService, type SummaryAuditCtx } from './regional-summaries.service';
import { RegionalSummary } from './regional-summary.entity';
import { RegionalSummaryVersion } from './regional-summary-version.entity';

const mockFetch = jest.fn();
jest.mock('../applications/documents/utils/onlyoffice-security.util', () => {
  const actual = jest.requireActual('../applications/documents/utils/onlyoffice-security.util');
  return { ...actual, fetchSafeOnlyOfficeFile: (...a: unknown[]) => mockFetch(...a) };
});

const SECRET = 'uvd_onlyoffice_dev_secret_key_2026';
const SUMMARY_ID = '11111111-1111-4111-8111-111111111111';
const OWNER_DB = '22222222-2222-4222-8222-222222222222';
const OTHER_DB = '33333333-3333-4333-8333-333333333333';
const ADMIN_DB = '44444444-4444-4444-8444-444444444444';
const OWNER_AUTH = 'a0000000-0000-4000-8000-000000000001';
const OTHER_AUTH = 'a0000000-0000-4000-8000-000000000002';
const ADMIN_AUTH = 'a0000000-0000-4000-8000-000000000003';
const SUPER_AUTH = 'a0000000-0000-4000-8000-000000000004';
const BOSS_AUTH = 'a0000000-0000-4000-8000-000000000005';

const DB_USER_BY_AUTH: Record<string, string> = {
  [OWNER_AUTH]: OWNER_DB,
  [OTHER_AUTH]: OTHER_DB,
  [ADMIN_AUTH]: ADMIN_DB,
  [SUPER_AUTH]: '55555555-5555-4555-8555-555555555555',
  [BOSS_AUTH]: '66666666-6666-4666-8666-666666666666',
};

const actor = (sub: string, role: Role): JwtAccessPayload => ({ sub, username: `u_${sub}`, role });
const owner = actor(OWNER_AUTH, Role.STAFF);
const other = actor(OTHER_AUTH, Role.STAFF);
const boss = actor(BOSS_AUTH, Role.BOSS);
const admin = actor(ADMIN_AUTH, Role.ADMIN);
const superAdmin = actor(SUPER_AUTH, Role.SUPER_ADMIN);

const ctx: SummaryAuditCtx = { method: 'GET', path: '/regional-summaries/x', ip: '1.1.1.1' };

function docx(size = 100): Express.Multer.File {
  const buffer = Buffer.alloc(size, 1);
  buffer.set([0x50, 0x4b, 0x03, 0x04], 0);
  return {
    originalname: 'Svodka 14-dekabr.docx',
    mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    buffer,
    size,
  } as Express.Multer.File;
}

function makeSummary(over: Partial<RegionalSummary> = {}): RegionalSummary {
  return {
    id: SUMMARY_ID,
    title: 'Svodka',
    summary_date: '2026-12-14',
    current_version: 1,
    file_name: 'svodka.docx',
    size: 100,
    doc_key: 'rs_key1',
    created_by_id: OWNER_DB,
    created_at: new Date('2026-12-14T00:00:00Z'),
    updated_at: new Date('2026-12-14T00:00:00Z'),
    deleted_at: null,
    ...over,
  } as RegionalSummary;
}

function makeQb() {
  const qb: Record<string, jest.Mock> = {};
  for (const m of [
    'leftJoin',
    'innerJoin',
    'andWhere',
    'select',
    'addSelect',
    'orderBy',
    'addOrderBy',
    'offset',
    'limit',
  ]) {
    qb[m] = jest.fn().mockReturnValue(qb);
  }
  qb.clone = jest.fn().mockReturnValue(qb);
  qb.getCount = jest.fn().mockResolvedValue(0);
  qb.getRawMany = jest.fn().mockResolvedValue([]);
  return qb;
}

describe('RegionalSummariesService', () => {
  let service: RegionalSummariesService;
  let summaryRepo: {
    findOne: jest.Mock;
    save: jest.Mock;
    softRemove: jest.Mock;
    createQueryBuilder: jest.Mock;
    manager: { transaction: jest.Mock };
  };
  let versionRepo: { findOne: jest.Mock; find: jest.Mock };
  let usersRepo: { findOne: jest.Mock; find: jest.Mock };
  let minio: { uploadBuffer: jest.Mock; getFileStream: jest.Mock; deleteFile: jest.Mock };
  let audit: { log: jest.Mock };
  let em: { findOne: jest.Mock; create: jest.Mock; save: jest.Mock };
  let qb: ReturnType<typeof makeQb>;

  beforeEach(() => {
    mockFetch.mockReset();
    qb = makeQb();
    em = {
      findOne: jest.fn(),
      create: jest.fn((_cls: unknown, v: Record<string, unknown>) => ({ ...v })),
      save: jest.fn((v: unknown) => Promise.resolve(v)),
    };
    summaryRepo = {
      findOne: jest.fn(),
      save: jest.fn((v: unknown) => Promise.resolve(v)),
      softRemove: jest.fn((v: unknown) => Promise.resolve(v)),
      createQueryBuilder: jest.fn().mockReturnValue(qb),
      manager: { transaction: jest.fn((cb: (m: typeof em) => unknown) => cb(em)) },
    };
    versionRepo = { findOne: jest.fn(), find: jest.fn() };
    usersRepo = {
      findOne: jest.fn(({ where }: { where: { auth_id?: string; id?: string } }) => {
        if (where.auth_id) {
          const id = DB_USER_BY_AUTH[where.auth_id];
          return Promise.resolve(id ? { id } : null);
        }
        return Promise.resolve({ id: where.id, first_name: 'Ali', last_name: 'Valiyev' });
      }),
      find: jest.fn().mockResolvedValue([]),
    };
    minio = {
      uploadBuffer: jest.fn().mockResolvedValue({}),
      getFileStream: jest.fn().mockResolvedValue(Readable.from(['x'])),
      deleteFile: jest.fn().mockResolvedValue(undefined),
    };
    audit = { log: jest.fn().mockResolvedValue(undefined) };
    const config = {
      get: jest.fn((k: string) => (k === 'ONLYOFFICE_JWT_SECRET' ? SECRET : undefined)),
    };
    service = new RegionalSummariesService(
      summaryRepo as never,
      versionRepo as never,
      usersRepo as never,
      minio as unknown as MinioService,
      config as unknown as ConfigService,
      audit as unknown as AuditService,
    );
  });

  describe('RBAC: detail', () => {
    beforeEach(() => summaryRepo.findOne.mockResolvedValue(makeSummary()));

    it.each([
      ['owner', owner],
      ['ADMIN', admin],
      ['SUPER_ADMIN', superAdmin],
    ])('%s can read', async (_n, u) => {
      await expect(service.getOne(SUMMARY_ID, u)).resolves.toMatchObject({ id: SUMMARY_ID });
    });

    it.each([
      ['other staff', other],
      ['BOSS', boss],
    ])('%s gets 404', async (_n, u) => {
      await expect(service.getOne(SUMMARY_ID, u)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('missing summary gives 404', async () => {
      summaryRepo.findOne.mockResolvedValue(null);
      await expect(service.getOne(SUMMARY_ID, admin)).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('RBAC: list', () => {
    it('non-admin is always scoped to own created_by_id and cannot pick uploader', async () => {
      await service.list(other, { uploader_id: OWNER_DB });
      expect(qb.andWhere).toHaveBeenCalledWith('s.created_by_id = :me', { me: OTHER_DB });
      expect(qb.andWhere).not.toHaveBeenCalledWith(
        's.created_by_id = :uploader',
        expect.anything(),
      );
    });

    it('BOSS is scoped like any other staff', async () => {
      await service.list(boss, {});
      expect(qb.andWhere).toHaveBeenCalledWith('s.created_by_id = :me', {
        me: DB_USER_BY_AUTH[BOSS_AUTH],
      });
    });

    it.each([
      ['ADMIN', admin],
      ['SUPER_ADMIN', superAdmin],
    ])('%s sees all and may filter by uploader', async (_n, u) => {
      await service.list(u, { uploader_id: OWNER_DB });
      expect(qb.andWhere).not.toHaveBeenCalledWith('s.created_by_id = :me', expect.anything());
      expect(qb.andWhere).toHaveBeenCalledWith('s.created_by_id = :uploader', {
        uploader: OWNER_DB,
      });
    });

    it('admin without uploader filter applies no owner restriction', async () => {
      await service.list(admin, {});
      expect(qb.andWhere).not.toHaveBeenCalled();
    });

    it('non-admin without a users row sees nothing', async () => {
      const res = await service.list(actor('ffffffff-ffff-4fff-8fff-ffffffffffff', Role.STAFF), {});
      expect(res.data).toEqual([]);
      expect(summaryRepo.createQueryBuilder).toHaveBeenCalled();
      expect(qb.getRawMany).not.toHaveBeenCalled();
    });

    it('applies date range + escaped title search and maps rows (light, no versions)', async () => {
      qb.getCount.mockResolvedValue(1);
      qb.getRawMany.mockResolvedValue([
        {
          id: SUMMARY_ID,
          title: 'T',
          summary_date: '2026-12-14',
          current_version: '3',
          file_name: 'a.docx',
          size: '10',
          created_by_id: OWNER_DB,
          created_at: new Date(),
          updated_at: new Date(),
          first_name: 'Ali',
          last_name: 'Valiyev',
          uploader_district: 'Chilonzor',
        },
      ]);
      const res = await service.list(admin, {
        search: '50%_x',
        date_from: '2026-12-01',
        date_to: '2026-12-31',
        page: 1,
        limit: 20,
      });
      expect(qb.andWhere).toHaveBeenCalledWith("s.title ILIKE :q ESCAPE '\\'", {
        q: '%50\\%\\_x%',
      });
      expect(qb.andWhere).toHaveBeenCalledWith('s.summary_date >= :dateFrom', {
        dateFrom: '2026-12-01',
      });
      expect(qb.andWhere).toHaveBeenCalledWith('s.summary_date <= :dateTo', {
        dateTo: '2026-12-31',
      });
      expect(res.meta).toEqual({ total: 1, page: 1, limit: 20, total_pages: 1 });
      expect(res.data[0]).toMatchObject({
        current_version: 3,
        size: 10,
        uploader_name: 'Valiyev Ali',
        uploader_district: 'Chilonzor',
      });
      expect(res.data[0]).not.toHaveProperty('versions');
    });

    it('uploaders list is empty for non-admin', async () => {
      await expect(service.listUploaders(other)).resolves.toEqual([]);
      expect(summaryRepo.createQueryBuilder).not.toHaveBeenCalled();
    });
  });

  describe('RBAC: config / delete / versions', () => {
    beforeEach(() => summaryRepo.findOne.mockResolvedValue(makeSummary()));

    it('config: owner and admins get edit config + audit entry; others 404', async () => {
      const cfg = await service.getEditorConfig(SUMMARY_ID, owner, ctx);
      expect(cfg.editorConfig.mode).toBe('edit');
      expect(cfg.editorConfig.user.id).toBe(OWNER_DB);
      expect(cfg.document.url).toContain(`/regional-summaries/${SUMMARY_ID}/file?exp=`);
      expect(cfg.document.key).toBe('rs_key1');
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'REGIONAL_SUMMARY_OPEN_EDITOR',
          entity_type: 'regional_summary',
          entity_id: SUMMARY_ID,
          user_id: OWNER_AUTH,
        }),
      );
      await expect(service.getEditorConfig(SUMMARY_ID, admin, ctx)).resolves.toBeDefined();
      await expect(service.getEditorConfig(SUMMARY_ID, superAdmin, ctx)).resolves.toBeDefined();
      audit.log.mockClear();
      await expect(service.getEditorConfig(SUMMARY_ID, other, ctx)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      await expect(service.getEditorConfig(SUMMARY_ID, boss, ctx)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(audit.log).not.toHaveBeenCalled();
    });

    it('signed URL scope rsum cannot be swapped with doc scope', () => {
      const { createSignedFileAccessQuery } = jest.requireActual(
        '../applications/documents/utils/onlyoffice-security.util',
      );
      const docQuery = new URLSearchParams(createSignedFileAccessQuery('doc', SUMMARY_ID, SECRET));
      const rsumQuery = new URLSearchParams(
        createSignedFileAccessQuery('rsum', SUMMARY_ID, SECRET),
      );
      expect(
        service.verifySignedFileAccess(SUMMARY_ID, rsumQuery.get('exp')!, rsumQuery.get('sig')!),
      ).toBe(true);
      expect(
        service.verifySignedFileAccess(SUMMARY_ID, docQuery.get('exp')!, docQuery.get('sig')!),
      ).toBe(false);
    });

    it('delete: owner and admins soft delete; others 404 and nothing removed', async () => {
      await expect(service.remove(SUMMARY_ID, other)).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.remove(SUMMARY_ID, boss)).rejects.toBeInstanceOf(NotFoundException);
      expect(summaryRepo.softRemove).not.toHaveBeenCalled();
      await service.remove(SUMMARY_ID, owner);
      await service.remove(SUMMARY_ID, admin);
      await service.remove(SUMMARY_ID, superAdmin);
      expect(summaryRepo.softRemove).toHaveBeenCalledTimes(3);
      expect(minio.deleteFile).not.toHaveBeenCalled();
    });

    it('soft-deleted summary is not found (repository hides deleted_at rows)', async () => {
      summaryRepo.findOne.mockResolvedValue(null);
      await expect(service.remove(SUMMARY_ID, admin)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('versions list and version download: owner/admin ok, other 404', async () => {
      versionRepo.find.mockResolvedValue([
        { version: 2, size: 5, source: 'onlyoffice', edited_by_id: ADMIN_DB, edited_by: null },
        { version: 1, size: 4, source: 'upload', edited_by_id: OWNER_DB, edited_by: null },
      ]);
      versionRepo.findOne.mockResolvedValue({
        version: 1,
        file_key: 'regional-summaries/x/v1.docx',
      });
      summaryRepo.findOne.mockResolvedValue(makeSummary({ current_version: 2 }));

      const list = await service.listVersions(SUMMARY_ID, owner);
      expect(list.map((v) => [v.version, v.is_current])).toEqual([
        [2, true],
        [1, false],
      ]);
      await expect(service.listVersions(SUMMARY_ID, other)).rejects.toBeInstanceOf(
        NotFoundException,
      );

      const dl = await service.getVersionFileStream(SUMMARY_ID, 1, admin, ctx);
      expect(dl.fileName).toBe('svodka_v1.docx');
      expect(minio.getFileStream).toHaveBeenCalledWith('regional-summaries/x/v1.docx');
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'REGIONAL_SUMMARY_VERSION_DOWNLOAD' }),
      );
      await expect(service.getVersionFileStream(SUMMARY_ID, 1, other, ctx)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('update: other 404, owner can change title/date', async () => {
      await expect(service.update(SUMMARY_ID, { title: 'X' }, other)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      const res = await service.update(
        SUMMARY_ID,
        { title: ' Yangi ', summary_date: '2026-12-10' },
        owner,
      );
      expect(res).toMatchObject({ title: 'Yangi', summary_date: '2026-12-10' });
      await expect(
        service.update(SUMMARY_ID, { summary_date: '2026-02-30' }, owner),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('upload validation', () => {
    it('rejects wrong extension', async () => {
      const f = { ...docx(), originalname: 'a.doc' };
      await expect(service.create(f, {}, owner)).rejects.toThrow('.docx');
      expect(minio.uploadBuffer).not.toHaveBeenCalled();
    });

    it('rejects wrong mimetype', async () => {
      const f = { ...docx(), mimetype: 'text/html' };
      await expect(service.create(f, {}, owner)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects fake docx without PK magic', async () => {
      const f = { ...docx(), buffer: Buffer.from('not a zip file at all') } as Express.Multer.File;
      await expect(service.create(f, {}, owner)).rejects.toThrow('PK');
      expect(minio.uploadBuffer).not.toHaveBeenCalled();
    });

    it('rejects files over 25 MB and missing file', async () => {
      await expect(service.create(docx(25 * 1024 * 1024 + 1), {}, owner)).rejects.toThrow('25 MB');
      await expect(service.create(undefined, {}, owner)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('rejects invalid date', async () => {
      await expect(
        service.create(docx(), { summary_date: '2026-13-40' }, owner),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('creates v1 with default title (file name without extension) and default date', async () => {
      const res = await service.create(docx(), {}, owner);
      expect(res.title).toBe('Svodka 14-dekabr');
      expect(res.summary_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(res.created_by_id).toBe(OWNER_DB);
      const key = minio.uploadBuffer.mock.calls[0][1] as string;
      expect(key).toMatch(new RegExp(`^regional-summaries/${res.id}/v1-\\d+\\.docx$`));
      const versionRow = em.save.mock.calls[1][0] as Record<string, unknown>;
      expect(versionRow).toMatchObject({
        version: 1,
        source: 'upload',
        file_key: key,
        edited_by_id: OWNER_DB,
      });
      expect(em.create).toHaveBeenCalledWith(RegionalSummary, expect.any(Object));
      expect(em.create).toHaveBeenCalledWith(RegionalSummaryVersion, expect.any(Object));
    });

    it('uses given title and date', async () => {
      const res = await service.create(
        docx(),
        { title: ' Haftalik ', summary_date: '2026-12-01' },
        admin,
      );
      expect(res.title).toBe('Haftalik');
      expect(res.summary_date).toBe('2026-12-01');
    });
  });

  describe('OnlyOffice callback', () => {
    const editorAuth = {
      id: OTHER_DB,
      auth_id: OTHER_AUTH,
      first_name: 'Vali',
      last_name: 'Karimov',
      auth: { username: 'vali', role: Role.STAFF },
    };

    function callbackReq(payload: Record<string, unknown>): {
      req: Request;
      body: Record<string, unknown>;
    } {
      const token = signOnlyOfficeJwt(payload, SECRET);
      return {
        req: { headers: { authorization: `Bearer ${token}` } } as unknown as Request,
        body: payload,
      };
    }

    const goodPayload = (over: Record<string, unknown> = {}) => ({
      status: 2,
      key: 'rs_key1',
      url: 'http://onlyoffice/cache/files/x',
      users: [OTHER_DB],
      ...over,
    });

    beforeEach(() => {
      summaryRepo.findOne.mockResolvedValue(makeSummary());
      em.findOne.mockResolvedValue(makeSummary());
      const buf = Buffer.alloc(200, 2);
      buf.set([0x50, 0x4b, 0x03, 0x04], 0);
      mockFetch.mockResolvedValue(buf);
      usersRepo.find.mockResolvedValue([editorAuth]);
    });

    it('creates v2 as a new MinIO key, keeps v1, records edited_by and audits the editor', async () => {
      const { req, body } = callbackReq(goodPayload());
      const res = await service.handleCallback(SUMMARY_ID, body, req, {
        method: 'POST',
        path: `/regional-summaries/${SUMMARY_ID}/callback`,
      });
      expect(res).toEqual({ error: 0 });

      expect(minio.uploadBuffer).toHaveBeenCalledTimes(1);
      const newKey = minio.uploadBuffer.mock.calls[0][1] as string;
      expect(newKey).toMatch(new RegExp(`^regional-summaries/${SUMMARY_ID}/v2-\\d+\\.docx$`));
      expect(minio.deleteFile).not.toHaveBeenCalled();

      const versionRow = em.save.mock.calls[0][0] as Record<string, unknown>;
      expect(versionRow).toMatchObject({
        summary_id: SUMMARY_ID,
        version: 2,
        file_key: newKey,
        source: 'onlyoffice',
        edited_by_id: OTHER_DB,
      });
      const saved = em.save.mock.calls[1][0] as RegionalSummary;
      expect(saved.current_version).toBe(2);
      expect(saved.size).toBe(200);
      expect(saved.doc_key).not.toBe('rs_key1'); // status 2: kalit almashadi

      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'REGIONAL_SUMMARY_EDITED',
          entity_type: 'regional_summary',
          entity_id: SUMMARY_ID,
          user_id: OTHER_AUTH,
          username: 'vali',
          summary: expect.stringContaining('Svodka tahrirlandi (v2): Karimov Vali'),
        }),
      );
    });

    it('forcesave (status 6) keeps the doc key so the live session can keep saving', async () => {
      const { req, body } = callbackReq(goodPayload({ status: 6 }));
      await service.handleCallback(SUMMARY_ID, body, req, ctx);
      const saved = em.save.mock.calls[1][0] as RegionalSummary;
      expect(saved.current_version).toBe(2);
      expect(saved.doc_key).toBe('rs_key1');
    });

    it('skips a version when content equals the current one (forcesave then close)', async () => {
      const buf = Buffer.alloc(200, 2);
      buf.set([0x50, 0x4b, 0x03, 0x04], 0);
      const sha = createHash('sha256').update(buf).digest('hex');
      em.findOne
        .mockResolvedValueOnce(makeSummary())
        .mockResolvedValueOnce({ summary_id: SUMMARY_ID, version: 1, content_sha256: sha });

      const { req, body } = callbackReq(goodPayload({ status: 2 }));
      const res = await service.handleCallback(SUMMARY_ID, body, req, ctx);

      expect(res).toEqual({ error: 0 });
      expect(minio.uploadBuffer).not.toHaveBeenCalled();
      expect(em.save).toHaveBeenCalledTimes(1);
      const saved = em.save.mock.calls[0][0] as RegionalSummary;
      expect(saved.current_version).toBe(1);
      expect(saved.doc_key).not.toBe('rs_key1'); // closed: next session gets a fresh key
      expect(audit.log).not.toHaveBeenCalled();
    });

    it('stores the content hash on a new version', async () => {
      const { req, body } = callbackReq(goodPayload({ status: 6 }));
      await service.handleCallback(SUMMARY_ID, body, req, ctx);
      const versionRow = em.save.mock.calls[0][0] as Record<string, unknown>;
      expect(versionRow.content_sha256).toMatch(/^[0-9a-f]{64}$/);
    });

    it('rejects key mismatch without writing anything', async () => {
      const { req, body } = callbackReq(goodPayload({ key: 'stale-key' }));
      const res = await service.handleCallback(SUMMARY_ID, body, req, ctx);
      expect(res).toEqual({ error: 1 });
      expect(minio.uploadBuffer).not.toHaveBeenCalled();
      expect(em.save).not.toHaveBeenCalled();
      expect(audit.log).not.toHaveBeenCalled();
    });

    it('ignores other statuses', async () => {
      const { req, body } = callbackReq(goodPayload({ status: 1 }));
      await expect(service.handleCallback(SUMMARY_ID, body, req, ctx)).resolves.toEqual({
        error: 0,
      });
      expect(mockFetch).not.toHaveBeenCalled();
      expect(minio.uploadBuffer).not.toHaveBeenCalled();
    });

    it('rejects a callback without a valid OnlyOffice JWT', async () => {
      const req = { headers: {} } as unknown as Request;
      await expect(service.handleCallback(SUMMARY_ID, goodPayload(), req, ctx)).rejects.toThrow();
      expect(minio.uploadBuffer).not.toHaveBeenCalled();
    });

    it('rejects downloaded content that is not a ZIP', async () => {
      mockFetch.mockResolvedValue(Buffer.from('<html>oops</html>'));
      const { req, body } = callbackReq(goodPayload());
      await expect(service.handleCallback(SUMMARY_ID, body, req, ctx)).resolves.toEqual({
        error: 1,
      });
      expect(minio.uploadBuffer).not.toHaveBeenCalled();
    });

    it('is a no-op for a soft-deleted summary', async () => {
      summaryRepo.findOne.mockResolvedValue(null);
      const { req, body } = callbackReq(goodPayload());
      await expect(service.handleCallback(SUMMARY_ID, body, req, ctx)).resolves.toEqual({
        error: 0,
      });
      expect(minio.uploadBuffer).not.toHaveBeenCalled();
    });

    it('records an audit entry even when the editor cannot be resolved', async () => {
      usersRepo.find.mockResolvedValue([]);
      const { req, body } = callbackReq(goodPayload({ users: ['unknown'] }));
      await service.handleCallback(SUMMARY_ID, body, req, ctx);
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'REGIONAL_SUMMARY_EDITED',
          user_id: null,
          summary: expect.stringContaining('muharrir aniqlanmadi'),
        }),
      );
      const versionRow = em.save.mock.calls[0][0] as Record<string, unknown>;
      expect(versionRow.edited_by_id).toBeNull();
    });
  });

  describe('current file', () => {
    it('signed access (no actor) streams current version; user download is audited', async () => {
      summaryRepo.findOne.mockResolvedValue(makeSummary({ current_version: 2 }));
      versionRepo.findOne.mockResolvedValue({ version: 2, file_key: 'k2' });
      await service.getCurrentFileStream(SUMMARY_ID, null);
      expect(audit.log).not.toHaveBeenCalled();
      await service.getCurrentFileStream(SUMMARY_ID, owner, ctx);
      expect(minio.getFileStream).toHaveBeenLastCalledWith('k2');
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'REGIONAL_SUMMARY_DOWNLOAD' }),
      );
      await expect(service.getCurrentFileStream(SUMMARY_ID, other, ctx)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });
});

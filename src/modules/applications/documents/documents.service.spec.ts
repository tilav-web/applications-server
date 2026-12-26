import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { Readable } from 'stream';
import type { Repository } from 'typeorm';

import { Role } from '../../../common/enums/role.enum';
import { TemplateScope } from '../../../common/enums/template-scope.enum';
import type { DetectedCrime } from '../../detected-crimes/entities/detected-crime.entity';
import type { MinioService } from '../../minio/minio.service';
import type { User } from '../../users/user.entity';
import type { Application } from '../application.entity';
import type { Transfer } from '../transfers/transfer.entity';
import type { ApplicationDocument } from './application-document.entity';
import { DocumentActor, DocumentsService } from './documents.service';
import type { DocumentTemplate } from './templates/document-template.entity';
import type { DocxEngineService } from './templates/docx-engine.service';
import { signOnlyOfficeJwt } from './utils/onlyoffice-security.util';

const SECRET = 'uvd_onlyoffice_dev_secret_key_2026';

function createMockBulkQb(matchedItems: Array<{ id: string }> = []) {
  const qb = {
    leftJoin: jest.fn(),
    innerJoin: jest.fn(),
    select: jest.fn(),
    where: jest.fn(),
    andWhere: jest.fn(),
    orderBy: jest.fn(),
    addOrderBy: jest.fn(),
    take: jest.fn(),
    getMany: jest.fn().mockResolvedValue(matchedItems),
  };
  qb.leftJoin.mockReturnValue(qb);
  qb.innerJoin.mockReturnValue(qb);
  qb.select.mockReturnValue(qb);
  qb.where.mockReturnValue(qb);
  qb.andWhere.mockReturnValue(qb);
  qb.orderBy.mockReturnValue(qb);
  qb.addOrderBy.mockReturnValue(qb);
  qb.take.mockReturnValue(qb);
  return qb;
}

describe('DocumentsService', () => {
  let service: DocumentsService;
  let documentsRepo: {
    findOne: jest.Mock;
    find: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    remove: jest.Mock;
  };
  let applicationsRepo: {
    findOne: jest.Mock;
    find: jest.Mock;
    createQueryBuilder: jest.Mock;
  };
  let detectedCrimeRepo: {
    findOne: jest.Mock;
    find: jest.Mock;
    createQueryBuilder: jest.Mock;
  };
  let usersRepo: { findOne: jest.Mock };
  let templateRepo: { find: jest.Mock; findOne: jest.Mock };
  let transferRepo: { find: jest.Mock };
  let minioService: {
    uploadBuffer: jest.Mock;
    getFileStream: jest.Mock;
    deleteFile: jest.Mock;
  };
  let configService: { get: jest.Mock };
  let docxEngine: { renderTemplate: jest.Mock };

  beforeEach(() => {
    documentsRepo = {
      findOne: jest.fn(),
      find: jest.fn(),
      create: jest.fn((v: Record<string, unknown>) => ({ id: 'doc-1', ...v })),
      save: jest.fn((v: Record<string, unknown>) => Promise.resolve(v)),
      remove: jest.fn((v: unknown) => Promise.resolve(v)),
    };
    applicationsRepo = {
      findOne: jest.fn(),
      find: jest.fn(),
      createQueryBuilder: jest.fn(() => createMockBulkQb()),
    };
    detectedCrimeRepo = {
      findOne: jest.fn(),
      find: jest.fn(),
      createQueryBuilder: jest.fn(() => createMockBulkQb()),
    };
    usersRepo = { findOne: jest.fn() };
    templateRepo = { find: jest.fn(), findOne: jest.fn() };
    transferRepo = { find: jest.fn().mockResolvedValue([]) };
    minioService = {
      uploadBuffer: jest.fn((_buf: Buffer, key: string) =>
        Promise.resolve({
          key,
          url: `http://minio/${key}`,
        }),
      ),
      getFileStream: jest.fn(() => Promise.resolve(Readable.from([Buffer.from('tpl-bytes')]))),
      deleteFile: jest.fn().mockResolvedValue(undefined),
    };
    configService = {
      get: jest.fn((key: string) => {
        if (key === 'ONLYOFFICE_JWT_SECRET') return SECRET;
        if (key === 'ONLYOFFICE_INTERNAL_URL') return 'http://uvd_app_onlyoffice';
        return undefined;
      }),
    };
    docxEngine = {
      renderTemplate: jest.fn(() => Buffer.from('rendered-docx')),
    };

    service = new DocumentsService(
      documentsRepo as unknown as Repository<ApplicationDocument>,
      applicationsRepo as unknown as Repository<Application>,
      detectedCrimeRepo as unknown as Repository<DetectedCrime>,
      usersRepo as unknown as Repository<User>,
      templateRepo as unknown as Repository<DocumentTemplate>,
      transferRepo as unknown as Repository<Transfer>,
      minioService as unknown as MinioService,
      configService as unknown as ConfigService,
      docxEngine as unknown as DocxEngineService,
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('RBAC & district isolation', () => {
    const officer: DocumentActor = {
      sub: 'auth-officer-1',
      role: Role.DISTRICT_OFFICER,
      username: 'officer1',
    };

    it('blocks DISTRICT_OFFICER from reading documents of another district application', async () => {
      applicationsRepo.findOne.mockResolvedValue({ id: 'app-2', district_id: 'dist-B' });
      usersRepo.findOne.mockResolvedValue({
        id: 'user-db-1',
        auth_id: 'auth-officer-1',
        district_id: 'dist-A',
        assigned_districts: [],
      });

      await expect(service.getDocumentsByApplication('app-2', officer)).rejects.toThrow(
        ForbiddenException,
      );
      expect(documentsRepo.find).not.toHaveBeenCalled();
    });

    it('blocks DISTRICT_OFFICER from generating a dynamic template document on another district application', async () => {
      templateRepo.findOne.mockResolvedValue({
        id: 'tpl-1',
        title: 'Bayonnoma',
        template_scope: TemplateScope.APPLICATION_SINGLE,
        file_key: 'templates/tpl-1.docx',
      });
      applicationsRepo.findOne.mockResolvedValue({
        id: 'app-other',
        district_id: 'dist-B',
        application_number: 'AR-2026-009',
      });
      usersRepo.findOne.mockResolvedValue({
        id: 'user-db-1',
        auth_id: 'auth-officer-1',
        district_id: 'dist-A',
        assigned_districts: [],
      });

      await expect(
        service.createFromTemplate('app-other', { templateId: 'tpl-1', script: 'lotin' }, officer),
      ).rejects.toThrow(ForbiddenException);
      expect(minioService.getFileStream).not.toHaveBeenCalled();
      expect(documentsRepo.save).not.toHaveBeenCalled();
    });

    it('enforces is_deleted: false when loading application for template preview and dynamic generation', async () => {
      applicationsRepo.findOne.mockResolvedValue(null);

      await expect(service.getTemplatePreview('deleted-app', 'blank', 'lotin')).rejects.toThrow(
        NotFoundException,
      );
      expect(applicationsRepo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'deleted-app', is_deleted: false },
        }),
      );
    });

    it('sets ONLYOFFICE editor to read-only view mode without callbackUrl for BOSS role', async () => {
      documentsRepo.findOne.mockResolvedValue({
        id: 'doc-1',
        application_id: 'app-1',
        title: 'Hisobot',
        file_name: 'hisobot.docx',
        file_type: 'docx',
        doc_key: 'doc_key_1',
        updated_at: new Date('2026-04-01T10:00:00Z'),
      });
      usersRepo.findOne.mockResolvedValue({
        id: 'boss-db-1',
        first_name: 'Akmal',
        last_name: 'Karimov',
      });

      const cfg = await service.getDocumentEditorConfig('doc-1', {
        sub: 'auth-boss',
        role: Role.BOSS,
        username: 'boss',
      });

      expect(cfg.editorConfig.mode).toBe('view');
      expect('callbackUrl' in cfg.editorConfig).toBe(false);
      expect(cfg.document.permissions.edit).toBe(false);
      expect(cfg.document.permissions.download).toBe(true);
      expect(cfg.token).toBeTruthy();
    });

    it('rejects getDocumentById with NotFoundException when parent application or detected crime is soft-deleted', async () => {
      documentsRepo.findOne.mockResolvedValueOnce({
        id: 'doc-del-app',
        application_id: 'app-del',
        application: { id: 'app-del', district_id: 'dist-1', is_deleted: true },
      });
      await expect(service.getDocumentById('doc-del-app')).rejects.toThrow(NotFoundException);

      documentsRepo.findOne.mockResolvedValueOnce({
        id: 'doc-del-dc',
        detected_crime_id: 'dc-del',
        detected_crime: { id: 'dc-del', district_id: 'dist-1', is_deleted: true },
      });
      await expect(service.getDocumentById('doc-del-dc')).rejects.toThrow(NotFoundException);
    });
  });

  describe('getAvailableTemplates & Single Generation (Application + DetectedCrime)', () => {
    it('returns non-duplicated templates filtered by target and mode (blank included only in single mode)', async () => {
      templateRepo.find.mockResolvedValueOnce([
        {
          id: 'tpl-app-1',
          title: 'Sanksiya',
          title_krill: 'Санкция',
          template_scope: TemplateScope.APPLICATION_SINGLE,
        },
        {
          id: 'tpl-univ-1',
          title: 'Bildirgi',
          title_krill: 'Билдирги',
          template_scope: TemplateScope.UNIVERSAL_SINGLE,
        },
      ]);

      const singleList = await service.getAvailableTemplates('krill', 'application', 'single');
      expect(singleList.map((i) => i.id)).toEqual(['blank', 'tpl-app-1', 'tpl-univ-1']);
      expect(singleList[1].title).toBe('Санкция');

      templateRepo.find.mockResolvedValueOnce([
        {
          id: 'tpl-bulk-1',
          title: 'Murojaatlar tahlili',
          title_krill: 'Мурожаатлар таҳлили',
          template_scope: TemplateScope.APPLICATION_BULK,
        },
      ]);

      const bulkList = await service.getAvailableTemplates('krill', 'application', 'bulk');
      expect(bulkList.map((i) => i.id)).toEqual(['tpl-bulk-1']);
    });

    it('loads Cyrillic file_key_krill when script=krill and stores resolved DB user id in created_by_id', async () => {
      templateRepo.findOne.mockResolvedValue({
        id: 'tpl-1',
        title: 'Sanksiya',
        title_krill: 'Санкция',
        template_scope: TemplateScope.APPLICATION_SINGLE,
        file_key: 'templates/lotin.docx',
        file_key_krill: 'templates/krill.docx',
      });
      applicationsRepo.findOne.mockResolvedValue({
        id: 'app-1',
        application_number: 'AR-2026-015',
        district_id: 'dist-1',
        citizen: { full_name: 'Aliyev Vali' },
      });
      usersRepo.findOne.mockResolvedValue({
        id: 'db-user-uuid-99',
        auth_id: 'auth-sub-11',
        first_name: 'Jasur',
        last_name: 'Raximov',
      });

      const saved = await service.createFromTemplate(
        'app-1',
        { templateId: 'tpl-1', script: 'krill' },
        { sub: 'auth-sub-11', role: Role.STAFF },
      );

      expect(minioService.getFileStream).toHaveBeenCalledWith('templates/krill.docx');
      expect(docxEngine.renderTemplate).toHaveBeenCalled();
      expect(saved.created_by_id).toBe('db-user-uuid-99');
      expect(saved.title).toBe('Санкция');
    });

    it('creates document for DetectedCrime when scope is DETECTED_CRIME_SINGLE or UNIVERSAL_SINGLE, and rejects APPLICATION_SINGLE scope', async () => {
      // Wrong scope -> BadRequestException
      templateRepo.findOne.mockResolvedValueOnce({
        id: 'tpl-app-only',
        title: 'Ariza shabloni',
        template_scope: TemplateScope.APPLICATION_SINGLE,
        file_key: 'templates/app.docx',
      });

      await expect(
        service.createFromTemplateForDetectedCrime('dc-1', {
          templateId: 'tpl-app-only',
          script: 'lotin',
        }),
      ).rejects.toThrow(BadRequestException);

      // Valid DETECTED_CRIME_SINGLE scope
      templateRepo.findOne.mockResolvedValueOnce({
        id: 'tpl-dc-1',
        title: 'Jinoyat ishi ma’lumotnomasi',
        template_scope: TemplateScope.DETECTED_CRIME_SINGLE,
        file_key: 'templates/dc.docx',
      });
      detectedCrimeRepo.findOne.mockResolvedValueOnce({
        id: 'dc-1',
        case_number: '240099',
        district_id: 'dist-1',
        title: 'Kiber o‘g‘irlik',
      });

      const savedDcDoc = await service.createFromTemplateForDetectedCrime(
        'dc-1',
        { templateId: 'tpl-dc-1', script: 'lotin' },
        { sub: 'auth-admin', role: Role.ADMIN },
      );

      expect(savedDcDoc.detected_crime_id).toBe('dc-1');
      expect(savedDcDoc.application_id).toBeNull();
      expect(minioService.uploadBuffer).toHaveBeenCalledWith(
        expect.any(Buffer),
        expect.stringContaining('documents/detected-crimes/dc-1/'),
        expect.any(String),
        expect.stringContaining('240099'),
      );
    });

    it('rejects unknown non-dynamic templateId with BadRequestException', async () => {
      templateRepo.findOne.mockRejectedValue(new Error('invalid input syntax for type uuid'));

      await expect(
        service.createFromTemplate('app-1', { templateId: 'non-existent-tpl', script: 'lotin' }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('Bulk .docx Generation (bulkGenerateApplicationsDocx & bulkGenerateDetectedCrimesDocx)', () => {
    it('limits a filter-mode report to the caller’s own records when mine=1', async () => {
      const qb: Record<string, jest.Mock> = {};
      for (const m of [
        'leftJoin',
        'innerJoin',
        'select',
        'where',
        'andWhere',
        'orderBy',
        'addOrderBy',
        'take',
      ])
        qb[m] = jest.fn(() => qb);
      qb.getMany = jest.fn().mockResolvedValue([]);
      const match = { applyMineFilter: jest.fn().mockResolvedValue(undefined) };
      Object.assign(service, { responsibilityMatch: match });
      Object.assign(applicationsRepo, { createQueryBuilder: () => qb });
      Object.assign(detectedCrimeRepo, { createQueryBuilder: () => qb });
      jest
        .spyOn(templateRepo as unknown as Repository<DocumentTemplate>, 'findOne')
        .mockImplementation(() =>
          Promise.resolve({
            id: 't',
            is_active: true,
            template_scope: scope,
          } as unknown as DocumentTemplate),
        );
      const actor = { sub: 'auth-1', role: Role.SUPER_ADMIN } as never;
      const dto = { templateId: 't', script: 'lotin' as const, selectionMode: 'filter' as const };

      let scope = TemplateScope.APPLICATION_BULK;
      await expect(
        service.bulkGenerateApplicationsDocx({ ...dto, filters: { mine: '1' } }, actor),
      ).rejects.toThrow('topilmadi');
      expect(match.applyMineFilter).toHaveBeenLastCalledWith(qb, 'APPLICATION', 'app', 'auth-1');

      scope = TemplateScope.DETECTED_CRIME_BULK;
      await expect(
        service.bulkGenerateDetectedCrimesDocx({ ...dto, filters: { mine: '1' } }, actor),
      ).rejects.toThrow('topilmadi');
      expect(match.applyMineFilter).toHaveBeenLastCalledWith(qb, 'DETECTED_CRIME', 'dc', 'auth-1');

      await expect(
        service.bulkGenerateDetectedCrimesDocx({ ...dto, filters: {} }, actor),
      ).rejects.toThrow('topilmadi');
      expect(match.applyMineFilter).toHaveBeenCalledTimes(2);
    });

    it('generates combined .docx for 40 selected applications in ids mode and preserves selection order', async () => {
      templateRepo.findOne.mockResolvedValue({
        id: 'tpl-app-bulk',
        title: 'Murojaatlar tahlili',
        title_krill: 'Мурожаатлар',
        template_scope: TemplateScope.APPLICATION_BULK,
        file_key: 'templates/app_bulk_l.docx',
        file_key_krill: 'templates/app_bulk_k.docx',
      });

      const ids = Array.from({ length: 40 }, (_, idx) => `app-${idx + 1}`);
      const mockApps = ids.map((id, idx) => ({
        id,
        application_number: `M-${idx + 1}`,
        district_id: 'dist-1',
        district: { name: 'Qarshi shahri' },
        crime: { article: '168-modda' },
        damages: [],
      }));
      applicationsRepo.find.mockResolvedValue([...mockApps].reverse());

      const result = await service.bulkGenerateApplicationsDocx(
        {
          templateId: 'tpl-app-bulk',
          script: 'krill',
          selectionMode: 'ids',
          ids,
          reportDate: '2026-11-28',
        },
        { sub: 'admin-1', role: Role.ADMIN },
      );

      expect(result.count).toBe(40);
      expect(result.fileName).toContain('28.11.2026');
      expect(result.fileName.endsWith('.docx')).toBe(true);
      expect(docxEngine.renderTemplate).toHaveBeenCalledWith(
        expect.any(Buffer),
        expect.objectContaining({ total_count: 40 }),
        expect.objectContaining({ sourceScript: 'krill', targetScript: 'krill' }),
      );
      expect(documentsRepo.save).not.toHaveBeenCalled(); // Bulk downloads directly without polluting application_documents
    });

    it('rejects > 500 IDs, wrong template scope, and enforces DISTRICT_OFFICER district isolation on bulk endpoints', async () => {
      templateRepo.findOne.mockResolvedValue({
        id: 'tpl-app-bulk',
        title: 'Murojaatlar tahlili',
        template_scope: TemplateScope.APPLICATION_BULK,
        file_key: 'templates/app_bulk_l.docx',
      });

      // > 500 limit rejection
      const hugeIds = Array.from({ length: 501 }, (_, i) => `app-${i}`);
      await expect(
        service.bulkGenerateApplicationsDocx({
          templateId: 'tpl-app-bulk',
          script: 'lotin',
          selectionMode: 'ids',
          ids: hugeIds,
        }),
      ).rejects.toThrow(BadRequestException);

      // DISTRICT_OFFICER cross-district isolation in ids mode
      usersRepo.findOne.mockResolvedValue({
        id: 'off-1',
        auth_id: 'auth-off',
        district_id: 'dist-A',
        assigned_districts: [],
      });
      applicationsRepo.find.mockResolvedValue([
        { id: 'app-1', district_id: 'dist-A' },
        { id: 'app-2', district_id: 'dist-FORBIDDEN' },
      ]);
      await expect(
        service.bulkGenerateApplicationsDocx(
          {
            templateId: 'tpl-app-bulk',
            script: 'lotin',
            selectionMode: 'ids',
            ids: ['app-1', 'app-2'],
          },
          { sub: 'auth-off', role: Role.DISTRICT_OFFICER },
        ),
      ).rejects.toThrow(ForbiddenException);

      // Wrong scope passed to bulkGenerateDetectedCrimesDocx
      templateRepo.findOne.mockResolvedValueOnce({
        id: 'tpl-wrong',
        title: 'Single',
        template_scope: TemplateScope.DETECTED_CRIME_SINGLE,
        file_key: 'templates/single.docx',
      });
      await expect(
        service.bulkGenerateDetectedCrimesDocx({
          templateId: 'tpl-wrong',
          script: 'krill',
          selectionMode: 'ids',
          ids: ['dc-1'],
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('generates combined .docx for DetectedCrimes in filter mode', async () => {
      templateRepo.findOne.mockResolvedValue({
        id: 'tpl-dc-bulk',
        title: 'Jinoyat tahlili',
        title_krill: 'Жиноят таҳлили',
        template_scope: TemplateScope.DETECTED_CRIME_BULK,
        file_key: 'templates/dc_bulk.docx',
        file_key_krill: 'templates/dc_bulk_k.docx',
      });

      const qb = createMockBulkQb([{ id: 'dc-10' }, { id: 'dc-20' }]);
      detectedCrimeRepo.createQueryBuilder.mockReturnValue(qb);
      detectedCrimeRepo.find.mockResolvedValue([
        {
          id: 'dc-10',
          case_number: '24010',
          district_id: 'dist-1',
          district: { name: 'Qarshi shahri' },
          crime: { article: '169-modda' },
          detected_at: new Date('2026-12-02T10:00:00Z'),
        },
        {
          id: 'dc-20',
          case_number: '24020',
          district_id: 'dist-1',
          district: { name: 'Qarshi shahri' },
          crime: { article: '168-modda' },
          detected_at: new Date('2026-12-02T11:00:00Z'),
        },
      ]);

      const res = await service.bulkGenerateDetectedCrimesDocx(
        {
          templateId: 'tpl-dc-bulk',
          script: 'krill',
          selectionMode: 'filter',
          filters: { district_id: 'dist-1' },
          reportDate: '2026-12-02',
        },
        { sub: 'admin-1', role: Role.ADMIN },
      );

      expect(qb.andWhere).toHaveBeenCalledWith('cc.district_id = :district_id', {
        district_id: 'dist-1',
      });
      expect(res.count).toBe(2);
      expect(res.fileName).toContain('02.12.2026');
    });
  });

  describe('handleCallback (ONLYOFFICE save lifecycle)', () => {
    it('rejects callback with mismatched doc_key to prevent stale session overwrites', async () => {
      const token = signOnlyOfficeJwt(
        { status: 2, key: 'stale_key', url: 'http://uvd_app_onlyoffice/cache/file.docx' },
        SECRET,
      );
      const req = { headers: { authorization: `Bearer ${token}` } } as unknown as Request;
      documentsRepo.findOne.mockResolvedValue({
        id: 'doc-1',
        doc_key: 'current_key',
        file_key: 'documents/app-1/f.docx',
        file_name: 'f.docx',
        version: 1,
      });

      const res = await service.handleCallback('doc-1', {}, req);

      expect(res).toEqual({ error: 1 });
      expect(minioService.uploadBuffer).not.toHaveBeenCalled();
      expect(documentsRepo.save).not.toHaveBeenCalled();
    });

    it('downloads updated file safely, increments version, and rotates doc_key on status 2', async () => {
      const token = signOnlyOfficeJwt(
        { status: 2, key: 'current_key', url: 'http://evil-host/cache/files/updated.docx' },
        SECRET,
      );
      const req = { headers: { authorization: `Bearer ${token}` } } as unknown as Request;
      const docRecord = {
        id: 'doc-1',
        doc_key: 'current_key',
        file_key: 'documents/app-1/f.docx',
        file_name: 'f.docx',
        version: 2,
        size: 100,
      };
      documentsRepo.findOne.mockResolvedValue(docRecord);

      const newBytes = Buffer.from('updated-docx-bytes');
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-length': String(newBytes.length) }),
        body: null,
        arrayBuffer: () =>
          Promise.resolve(
            newBytes.buffer.slice(newBytes.byteOffset, newBytes.byteOffset + newBytes.byteLength),
          ),
      } as unknown as Response);

      const res = await service.handleCallback('doc-1', {}, req);

      expect(res).toEqual({ error: 0 });
      expect(fetchSpy).toHaveBeenCalledWith(
        'http://uvd_app_onlyoffice/cache/files/updated.docx',
        expect.anything(),
      );
      expect(minioService.uploadBuffer).toHaveBeenCalledWith(
        newBytes,
        'documents/app-1/f.docx',
        expect.any(String),
        'f.docx',
      );
      expect(docRecord.version).toBe(3);
      expect(docRecord.size).toBe(newBytes.length);
      expect(docRecord.doc_key).not.toBe('current_key');
      expect(documentsRepo.save).toHaveBeenCalledWith(docRecord);
    });
  });

  describe('deleteDocument', () => {
    it('removes DB record even if MinIO deletion warns/fails', async () => {
      const docRecord = { id: 'doc-1', file_key: 'documents/app-1/f.docx' };
      documentsRepo.findOne.mockResolvedValue(docRecord);
      minioService.deleteFile.mockRejectedValue(new Error('NoSuchKey'));

      const result = await service.deleteDocument('doc-1', { sub: 'admin', role: Role.ADMIN });

      expect(result).toBe(true);
      expect(documentsRepo.remove).toHaveBeenCalledWith(docRecord);
    });
  });
});

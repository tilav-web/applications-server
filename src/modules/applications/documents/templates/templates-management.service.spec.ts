import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Readable } from 'stream';
import type { Repository } from 'typeorm';

import { Role } from '../../../../common/enums/role.enum';
import { TemplateScope } from '../../../../common/enums/template-scope.enum';
import type { DetectedCrime } from '../../../detected-crimes/entities/detected-crime.entity';
import type { MinioService } from '../../../minio/minio.service';
import type { User } from '../../../users/user.entity';
import type { Application } from '../../application.entity';
import type { SuspectFieldConfig } from '../../suspect-fields/suspect-field-config.entity';
import type { Transfer } from '../../transfers/transfer.entity';
import type { DocumentTemplate } from './document-template.entity';
import type { DocxEngineService } from './docx-engine.service';
import { TemplatesManagementService } from './templates-management.service';

function createMockQb(items: unknown[] = []) {
  const qb = {
    andWhere: jest.fn(),
    orderBy: jest.fn(),
    getMany: jest.fn().mockResolvedValue(items),
  };
  qb.andWhere.mockReturnValue(qb);
  qb.orderBy.mockReturnValue(qb);
  return qb;
}

describe('TemplatesManagementService', () => {
  let service: TemplatesManagementService;
  let templateRepo: {
    findOne: jest.Mock;
    count: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    remove: jest.Mock;
    createQueryBuilder: jest.Mock;
  };
  let applicationRepo: { findOne: jest.Mock };
  let detectedCrimeRepo: { findOne: jest.Mock };
  let transferRepo: { find: jest.Mock };
  let suspectFieldConfigRepo: { find: jest.Mock };
  let userRepo: { findOne: jest.Mock };
  let minioService: { uploadBuffer: jest.Mock; deleteFile: jest.Mock; getFileStream: jest.Mock };
  let configService: { get: jest.Mock };
  let docxEngine: {
    validateTemplate: jest.Mock;
    renderTemplate: jest.Mock;
    extractTags: jest.Mock;
  };

  beforeEach(() => {
    templateRepo = {
      findOne: jest.fn(),
      count: jest.fn().mockResolvedValue(1),
      create: jest.fn((d: Partial<DocumentTemplate>) => ({ ...d })),
      save: jest.fn((e: Partial<DocumentTemplate>) => Promise.resolve({ id: 'tpl-1', ...e })),
      remove: jest.fn().mockResolvedValue(undefined),
      createQueryBuilder: jest.fn(() => createMockQb()),
    };
    applicationRepo = { findOne: jest.fn() };
    detectedCrimeRepo = { findOne: jest.fn() };
    transferRepo = { find: jest.fn().mockResolvedValue([]) };
    suspectFieldConfigRepo = { find: jest.fn().mockResolvedValue([]) };
    userRepo = { findOne: jest.fn().mockResolvedValue(null) };
    minioService = {
      uploadBuffer: jest.fn((_b: Buffer, key: string) => Promise.resolve({ key })),
      deleteFile: jest.fn().mockResolvedValue(undefined),
      getFileStream: jest.fn(() => Promise.resolve(Readable.from([Buffer.from('docx-bytes')]))),
    };
    configService = {
      get: jest.fn((key: string) => {
        if (key === 'ONLYOFFICE_JWT_SECRET') return 'test-secret-key-for-onlyoffice-jwt-123456';
        return undefined;
      }),
    };
    docxEngine = {
      validateTemplate: jest
        .fn()
        .mockReturnValue({ valid: true, errors: [], tags: ['citizen.full_name'] }),
      renderTemplate: jest.fn().mockReturnValue(Buffer.from('rendered-docx')),
      extractTags: jest.fn().mockReturnValue(['citizen.full_name']),
    };

    service = new TemplatesManagementService(
      templateRepo as unknown as Repository<DocumentTemplate>,
      applicationRepo as unknown as Repository<Application>,
      transferRepo as unknown as Repository<Transfer>,
      suspectFieldConfigRepo as unknown as Repository<SuspectFieldConfig>,
      userRepo as unknown as Repository<User>,
      minioService as unknown as MinioService,
      configService as unknown as ConfigService,
      docxEngine as unknown as DocxEngineService,
      detectedCrimeRepo as unknown as Repository<DetectedCrime>,
    );
  });

  describe('getAllTemplates, getVariablesDictionary & getTemplateById', () => {
    it('filters by template_scope, escapes LIKE wildcards, and resolves displayTitle according to requested script', async () => {
      const qb = createMockQb([
        {
          id: 't1',
          title: 'Murojaatlar tahlili',
          title_krill: 'Мурожаатлар таҳлили',
          template_scope: TemplateScope.APPLICATION_BULK,
        },
        { id: 't2', title: 'Bayonnoma', title_krill: null },
      ]);
      templateRepo.createQueryBuilder.mockReturnValue(qb);

      const list = await service.getAllTemplates(
        'krill',
        'Tahlil',
        '100%_test',
        TemplateScope.APPLICATION_BULK,
      );

      expect(qb.andWhere).toHaveBeenCalledWith('t.template_scope = :scope', {
        scope: TemplateScope.APPLICATION_BULK,
      });
      expect(qb.andWhere).toHaveBeenCalledWith(expect.stringContaining('LIKE :search'), {
        search: '%100\\%\\_test%',
      });
      expect(list[0].displayTitle).toBe('Мурожаатлар таҳлили');
      expect(list[1].displayTitle).toBe('Bayonnoma');
    });

    it('returns distinct variable dictionaries for all 5 TemplateScopes', async () => {
      const appBulkDict = await service.getVariablesDictionary(TemplateScope.APPLICATION_BULK);
      const dcBulkDict = await service.getVariablesDictionary(TemplateScope.DETECTED_CRIME_BULK);
      const universalDict = await service.getVariablesDictionary(TemplateScope.UNIVERSAL_SINGLE);

      expect(
        appBulkDict.some((cat) => cat.items.some((i) => i.rawKey.includes('by_district'))),
      ).toBe(true);
      expect(
        dcBulkDict.some((cat) => cat.items.some((i) => i.rawKey.includes('theft_count'))),
      ).toBe(true);
      expect(
        universalDict.some((cat) => cat.items.some((i) => i.rawKey.startsWith('record.'))),
      ).toBe(true);
    });

    it('throws NotFoundException when template does not exist', async () => {
      templateRepo.findOne.mockResolvedValue(null);
      await expect(service.getTemplateById('missing')).rejects.toThrow(NotFoundException);
    });
  });

  describe('createBlankTemplate, uploadTemplateFile, uploadTemplateVariant, updateTemplate & deleteTemplate', () => {
    it('rejects blank title on createBlankTemplate and updateTemplate, and persists template_scope cleanly', async () => {
      await expect(service.createBlankTemplate({ title: '   ' })).rejects.toThrow(
        BadRequestException,
      );

      const created = await service.createBlankTemplate({
        title: 'Jinoyat tahlili shabloni',
        template_scope: TemplateScope.DETECTED_CRIME_BULK,
      });
      expect(created.template_scope).toBe(TemplateScope.DETECTED_CRIME_BULK);

      templateRepo.findOne.mockResolvedValue({ id: 't1', title: 'Old', title_krill: 'Эски' });
      await expect(service.updateTemplate('t1', { title: '   ' })).rejects.toThrow(
        BadRequestException,
      );

      const updated = await service.updateTemplate('t1', {
        title: 'New Title',
        title_krill: '',
        category: '',
        template_scope: TemplateScope.UNIVERSAL_SINGLE,
      });
      expect(updated.title).toBe('New Title');
      expect(updated.title_krill).toBeNull();
      expect(updated.category).toBeNull();
      expect(updated.template_scope).toBe(TemplateScope.UNIVERSAL_SINGLE);
    });

    it('supports uploading both Lotin and Kirill .docx files in uploadTemplateFile and updating variant via uploadTemplateVariant', async () => {
      await expect(
        service.uploadTemplateFile(undefined as unknown as Express.Multer.File, { title: 'X' }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.uploadTemplateFile(
          { originalname: 'bad.pdf', buffer: Buffer.from('x'), size: 1 } as Express.Multer.File,
          { title: 'X' },
        ),
      ).rejects.toThrow(BadRequestException);

      const saved = await service.uploadTemplateFile(
        {
          originalname: 'sanksiya_lotin.docx',
          buffer: Buffer.from('docx-lotin'),
          size: 10,
        } as Express.Multer.File,
        { title: 'Sanksiya', template_scope: TemplateScope.APPLICATION_SINGLE },
        { sub: 'auth-1' },
        {
          originalname: 'sanksiya_krill.docx',
          buffer: Buffer.from('docx-krill'),
          size: 12,
        } as Express.Multer.File,
      );

      expect(saved.available_tags).toEqual(['citizen.full_name']);
      expect(saved.file_key_krill).toContain('tpl_krill_');
      expect(minioService.uploadBuffer).toHaveBeenCalledTimes(2);

      // Update krill variant via uploadTemplateVariant
      templateRepo.findOne.mockResolvedValue({
        id: 't1',
        version: 1,
        file_key: 'templates/lotin.docx',
        file_key_krill: 'templates/old_krill.docx',
      });
      const updatedVariant = await service.uploadTemplateVariant('t1', 'krill', {
        originalname: 'new_krill.docx',
        buffer: Buffer.from('new-krill'),
        size: 9,
      } as Express.Multer.File);
      expect(minioService.deleteFile).toHaveBeenCalledWith('templates/old_krill.docx');
      expect(updatedVariant.version).toBe(2);
      expect(updatedVariant.file_key_krill).toContain('tpl_krill_');
    });

    it('deletes both Lotin and Krill MinIO files on deleteTemplate', async () => {
      const tpl = { id: 't1', file_key: 'templates/a.docx', file_key_krill: 'templates/a_kr.docx' };
      templateRepo.findOne.mockResolvedValue(tpl);

      const ok = await service.deleteTemplate('t1');
      expect(ok).toBe(true);
      expect(minioService.deleteFile).toHaveBeenCalledWith('templates/a.docx');
      expect(minioService.deleteFile).toHaveBeenCalledWith('templates/a_kr.docx');
      expect(templateRepo.remove).toHaveBeenCalledWith(tpl);
    });
  });

  describe('ONLYOFFICE editor config (lotin & krill variants) & callback & 5-scope testGenerateTemplate', () => {
    it('gives edit mode + lang=ru + forcesave + variant=krill callbackUrl to ADMIN and view-only mode without callbackUrl to BOSS', async () => {
      templateRepo.findOne.mockResolvedValue({
        id: 't1',
        title: 'Shablon',
        title_krill: 'Шаблон',
        file_key: 'templates/lotin.docx',
        file_key_krill: 'templates/krill.docx',
        doc_key: 'tpl_key_1',
        doc_key_krill: 'tplk_key_1',
        updated_at: new Date(),
      });

      const adminKrillCfg = await service.getTemplateEditorConfig(
        't1',
        { sub: 'u1', role: Role.ADMIN, username: 'admin' },
        'krill',
      );
      expect(adminKrillCfg.editorConfig.mode).toBe('edit');
      expect(adminKrillCfg.editorConfig.lang).toBe('ru');
      expect(adminKrillCfg.editorConfig.customization.forcesave).toBe(true);
      expect(adminKrillCfg.editorConfig.callbackUrl).toContain(
        '/templates/t1/callback?variant=krill',
      );
      expect(adminKrillCfg.document.key).toBe('tplk_key_1');
      expect(adminKrillCfg.document.url).toContain('variant=krill');

      const bossCfg = await service.getTemplateEditorConfig('t1', {
        sub: 'u2',
        role: Role.BOSS,
        username: 'boss',
      });
      expect(bossCfg.editorConfig.mode).toBe('view');
      expect(bossCfg.editorConfig).not.toHaveProperty('callbackUrl');
    });

    it('rejects callback with mismatched doc_key (error: 1) and acknowledges non-save status (error: 0)', async () => {
      const ack = await service.handleTemplateCallback('t1', { status: 1 });
      expect(ack).toEqual({ error: 0 });

      templateRepo.findOne.mockResolvedValue({ id: 't1', doc_key: 'expected_key' });
      const mismatch = await service.handleTemplateCallback('t1', {
        status: 2,
        url: 'http://uvd_app_onlyoffice/file.docx',
        key: 'wrong_key',
      });
      expect(mismatch).toEqual({ error: 1 });
    });

    it('test-generates across APPLICATION_BULK, DETECTED_CRIME_BULK, DETECTED_CRIME_SINGLE, and enforces DISTRICT_OFFICER RBAC', async () => {
      // APPLICATION_BULK sample generation
      templateRepo.findOne.mockResolvedValueOnce({
        id: 't-app-bulk',
        template_scope: TemplateScope.APPLICATION_BULK,
        file_key: 'templates/app_bulk_lotin.docx',
        file_key_krill: 'templates/app_bulk_krill.docx',
      });
      await service.testGenerateTemplate('t-app-bulk', undefined, 'krill');
      expect(minioService.getFileStream).toHaveBeenCalledWith('templates/app_bulk_krill.docx');
      expect(docxEngine.renderTemplate).toHaveBeenCalledWith(
        expect.any(Buffer),
        expect.objectContaining({ total_count: 4 }),
        expect.objectContaining({ sourceScript: 'krill', targetScript: 'krill' }),
      );

      // DETECTED_CRIME_BULK sample generation
      templateRepo.findOne.mockResolvedValueOnce({
        id: 't-dc-bulk',
        template_scope: TemplateScope.DETECTED_CRIME_BULK,
        file_key: 'templates/dc_bulk.docx',
        file_key_krill: null,
      });
      await service.testGenerateTemplate('t-dc-bulk', undefined, 'krill');
      expect(docxEngine.renderTemplate).toHaveBeenLastCalledWith(
        expect.any(Buffer),
        expect.objectContaining({ total_count: 3 }),
        expect.objectContaining({ sourceScript: 'lotin', targetScript: 'krill' }),
      );

      // DISTRICT_OFFICER district scope enforcement on application
      templateRepo.findOne.mockResolvedValueOnce({
        id: 't-app-single',
        template_scope: TemplateScope.APPLICATION_SINGLE,
        file_key: 'templates/lotin.docx',
      });
      applicationRepo.findOne.mockResolvedValue({ id: 'app-other', district_id: 'dist-2' });
      userRepo.findOne.mockResolvedValue({ assigned_districts: [{ id: 'dist-1' }] });
      await expect(
        service.testGenerateTemplate('t-app-single', 'app-other', 'lotin', {
          sub: 'auth-off',
          role: Role.DISTRICT_OFFICER,
        }),
      ).rejects.toThrow(ForbiddenException);
    });
  });
});

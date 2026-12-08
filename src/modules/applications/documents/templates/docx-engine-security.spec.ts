import { BadRequestException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { Readable } from 'stream';
import type { Repository } from 'typeorm';

import type { DetectedCrime } from '../../../detected-crimes/entities/detected-crime.entity';
import { MinioController } from '../../../minio/minio.controller';
import type { MinioService } from '../../../minio/minio.service';
import type { User } from '../../../users/user.entity';
import type { Application } from '../../application.entity';
import type { SuspectFieldConfig } from '../../suspect-fields/suspect-field-config.entity';
import type { Transfer } from '../../transfers/transfer.entity';
import type { ApplicationDocument } from '../application-document.entity';
import { DocumentsService } from '../documents.service';
import type { DocumentTemplate } from './document-template.entity';
import { DocxEngineService } from './docx-engine.service';
import { TemplatesManagementService } from './templates-management.service';

describe('Bo‘lim 3 — ZIP-bomb pre-check, Template/Doc upload validation & MinIO MIME hardening', () => {
  it('blocks ZIP bombs using declared uncompressedSize header BEFORE decompressing entry bytes', () => {
    const engine = new DocxEngineService();
    const asUint8Array = jest.fn(() => {
      throw new Error('Should NOT decompress ZIP bomb entry!');
    });
    const fakeZip = {
      files: {
        'word/document.xml': {
          dir: false,
          _data: { uncompressedSize: 51 * 1024 * 1024 }, // 51 MB > 50 MB limit
          asUint8Array,
        },
      },
    };

    expect(() =>
      (engine as unknown as { assertSafeZip: (z: unknown) => void }).assertSafeZip(fakeZip),
    ).toThrow(/limitdan oshib ketdi/);
    expect(asUint8Array).not.toHaveBeenCalled();
  });

  it('rejects invalid .docx templates on uploadTemplateFile instead of only logging a warning', async () => {
    const minioService = { uploadBuffer: jest.fn() };
    const docxEngine = {
      validateTemplate: jest.fn().mockReturnValue({
        valid: false,
        errors: ['Yaroqsiz ZIP/DOCX tuzilmasi'],
        tags: [],
      }),
    };

    const service = new TemplatesManagementService(
      {} as unknown as Repository<DocumentTemplate>,
      {} as unknown as Repository<Application>,
      {} as unknown as Repository<Transfer>,
      {} as unknown as Repository<SuspectFieldConfig>,
      {} as unknown as Repository<User>,
      minioService as unknown as MinioService,
      { get: jest.fn() } as unknown as ConfigService,
      docxEngine as unknown as DocxEngineService,
    );

    await expect(
      service.uploadTemplateFile(
        {
          originalname: 'broken.docx',
          buffer: Buffer.from('not-a-zip'),
          size: 9,
        } as Express.Multer.File,
        { title: 'Broken' },
      ),
    ).rejects.toThrow(BadRequestException);
    expect(minioService.uploadBuffer).not.toHaveBeenCalled();
  });

  it('rejects .docx upload in DocumentsService when PK magic bytes are missing', async () => {
    const minioService = { uploadBuffer: jest.fn() };
    const service = new DocumentsService(
      {} as unknown as Repository<ApplicationDocument>,
      {
        findOne: jest.fn().mockResolvedValue({
          id: 'app-1',
          district_id: 'dist-1',
          application_number: 'AR-1',
        }),
      } as unknown as Repository<Application>,
      {} as unknown as Repository<DetectedCrime>,
      {} as unknown as Repository<User>,
      {} as unknown as Repository<DocumentTemplate>,
      {} as unknown as Repository<Transfer>,
      minioService as unknown as MinioService,
      { get: jest.fn() } as unknown as ConfigService,
      {} as unknown as DocxEngineService,
    );

    await expect(
      service.uploadDocument('app-1', {
        originalname: 'spoofed.docx',
        mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        buffer: Buffer.from('<script>alert(1)</script>'),
        size: 25,
      } as Express.Multer.File),
    ).rejects.toThrow(BadRequestException);
    expect(minioService.uploadBuffer).not.toHaveBeenCalled();
  });

  it('derives inline Content-Type from file extension (not client mimetype) and caps uploadMultiple at 100 MB', async () => {
    const uploadMultipleFiles = jest.fn();
    const minioService = {
      uploadMultipleFiles,
      getStat: jest.fn().mockResolvedValue({
        size: 12,
        metaData: { 'content-type': 'application/pdf' }, // spoofed client header on .txt file
      }),
      getFileStream: jest.fn().mockResolvedValue(Readable.from([Buffer.from('plain-secret')])),
    } as unknown as MinioService;

    const controller = new MinioController(minioService);
    const setHeader = jest.fn();
    const res = {
      setHeader,
      status: jest.fn().mockReturnThis(),
      end: jest.fn(),
      on: jest.fn(),
      once: jest.fn(),
      emit: jest.fn(),
      write: jest.fn(),
    } as unknown as Response;

    await controller.viewFile('attachments/spoofed.txt', res);
    expect(setHeader).toHaveBeenCalledWith('Content-Type', 'application/octet-stream');
    expect(setHeader).toHaveBeenCalledWith(
      'Content-Disposition',
      expect.stringContaining('attachment;'),
    );

    // 5 files × 25 MB = 125 MB > 100 MB cap -> rejected
    const bigFiles = Array.from({ length: 5 }, (_, i) => ({
      originalname: `f${i}.txt`,
      size: 25 * 1024 * 1024,
      buffer: Buffer.from('hello'),
    })) as Express.Multer.File[];

    await expect(
      controller.uploadMultiple(bigFiles, { query: {} } as unknown as Request),
    ).rejects.toThrow(BadRequestException);
    expect(uploadMultipleFiles).not.toHaveBeenCalled();
  });
});

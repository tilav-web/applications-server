import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';

import { MinioController } from './minio.controller';
import { MinioService } from './minio.service';

describe('MinioController & MinioService security', () => {
  it('blocks uploading files into reserved folders (documents, templates, audit-archives) and blocks direct view of documents/*', async () => {
    const uploadFile = jest.fn();
    const controller = new MinioController({ uploadFile } as unknown as MinioService);

    const pngFile = {
      originalname: 'evidence.png',
      mimetype: 'image/png',
      size: 16,
      buffer: Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'),
    } as Express.Multer.File;

    await expect(
      controller.uploadSingle(pngFile, { query: { folder: 'templates' } } as unknown as Request),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.uploadSingle(pngFile, {
        query: { folder: 'documents/app-1' },
      } as unknown as Request),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.uploadSingle(pngFile, {
        query: { folder: 'audit-archives' },
      } as unknown as Request),
    ).rejects.toThrow(ForbiddenException);

    expect(uploadFile).not.toHaveBeenCalled();

    await expect(
      controller.viewFile('documents/app-1/secret.docx', {} as Response),
    ).rejects.toThrow(ForbiddenException);

    await expect(controller.viewFile('../etc/passwd', {} as Response)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('MinioService.uploadFile returns relative /files/view?key=... URL without leaking internal MinIO host or port', async () => {
    const configService = {
      get: jest.fn((key: string, def?: unknown) => {
        if (key === 'MINIO_BUCKET_NAME') return 'uvd-attachments';
        if (key === 'MINIO_ENDPOINT') return 'internal-minio-host';
        if (key === 'MINIO_PORT') return 9200;
        return def;
      }),
    } as unknown as ConfigService;

    const minioService = new MinioService(configService);
    (minioService as unknown as { minioClient: { putObject: jest.Mock } }).minioClient = {
      putObject: jest.fn().mockResolvedValue(undefined),
    };

    const res = await minioService.uploadFile(
      {
        originalname: 'screenshot.png',
        mimetype: 'image/png',
        size: 10,
        buffer: Buffer.from('89504e470d0a1a0a0000', 'hex'),
      } as Express.Multer.File,
      'evidence',
    );

    expect(res.url).toMatch(/^\/files\/view\?key=evidence%2F/);
    expect(res.url).not.toContain('internal-minio-host');
    expect(res.url).not.toContain('9200');
  });
});

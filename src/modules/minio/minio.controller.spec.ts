import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { Readable } from 'stream';
import type { Repository } from 'typeorm';

import { Role } from '../../common/enums/role.enum';
import type { User } from '../users/user.entity';
import { MinioController } from './minio.controller';
import { MinioService } from './minio.service';
import type { UploadedFile } from './uploaded-file.entity';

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

  it('enforces district scope on /files/view and /files/download and records uploaded_files ownership', async () => {
    const minioService = {
      uploadFile: jest.fn().mockResolvedValue({
        url: '/files/view?key=attachments%2F1_proof.png',
        key: 'attachments/1_proof.png',
        filename: 'attachments/1_proof.png',
        original_name: 'proof.png',
        size: 16,
        mimetype: 'image/png',
      }),
      getStat: jest.fn().mockResolvedValue({
        size: 4,
        metaData: { 'content-type': 'image/png', 'original-name': 'proof.png' },
      }),
      getFileStream: jest
        .fn()
        .mockImplementation(() => Promise.resolve(Readable.from([Buffer.from('test')]))),
    } as unknown as MinioService;

    const uploadedFileRepo = {
      create: jest.fn((v: unknown) => v),
      save: jest.fn().mockResolvedValue([]),
      findOne: jest.fn(),
      manager: { query: jest.fn().mockResolvedValue([{ allowed: false }]) },
    };
    const userRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: 'user-op-1',
        assigned_districts: [{ id: '11111111-1111-4111-8111-111111111111' }],
      }),
    };

    const controller = new MinioController(
      minioService,
      uploadedFileRepo as unknown as Repository<UploadedFile>,
      userRepo as unknown as Repository<User>,
    );

    const operatorReq = {
      query: { folder: 'attachments' },
      user: { sub: 'auth-op-1', username: 'op1', role: Role.OPERATOR },
    } as unknown as Request;

    const pngFile = {
      originalname: 'proof.png',
      mimetype: 'image/png',
      size: 16,
      buffer: Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'),
    } as Express.Multer.File;

    // 1. Upload records district_id & uploaded_by_auth_id
    await controller.uploadSingle(pngFile, operatorReq);
    expect(uploadedFileRepo.save).toHaveBeenCalledWith([
      expect.objectContaining({
        file_key: 'attachments/1_proof.png',
        uploaded_by_user_id: 'user-op-1',
        uploaded_by_auth_id: 'auth-op-1',
        district_id: '11111111-1111-4111-8111-111111111111',
      }),
    ]);

    // 2. Blocks uploading with another district_id
    await expect(
      controller.uploadSingle(pngFile, {
        query: {
          folder: 'attachments',
          district_id: '22222222-2222-4222-8222-222222222222',
        },
        user: { sub: 'auth-op-1', username: 'op1', role: Role.OPERATOR },
      } as unknown as Request),
    ).rejects.toThrow(ForbiddenException);

    // 3. Blocks viewing/downloading another district's attachment
    uploadedFileRepo.findOne.mockResolvedValueOnce({
      file_key: 'attachments/other.png',
      uploaded_by_auth_id: 'auth-other',
      district_id: '22222222-2222-4222-8222-222222222222',
    });
    await expect(
      controller.viewFile('attachments/other.png', {} as Response, operatorReq),
    ).rejects.toThrow(ForbiddenException);

    uploadedFileRepo.findOne.mockResolvedValueOnce({
      file_key: 'attachments/other.png',
      uploaded_by_auth_id: 'auth-other',
      district_id: '22222222-2222-4222-8222-222222222222',
    });
    await expect(
      controller.downloadFile('attachments/other.png', {} as Response, operatorReq),
    ).rejects.toThrow(ForbiddenException);

    // 4. Allows viewing an attachment belonging to the operator's assigned district
    uploadedFileRepo.findOne.mockResolvedValueOnce({
      file_key: 'attachments/1_proof.png',
      uploaded_by_auth_id: 'auth-colleague',
      district_id: '11111111-1111-4111-8111-111111111111',
    });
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
    await controller.viewFile('attachments/1_proof.png', res, operatorReq);
    expect(setHeader).toHaveBeenCalledWith('Content-Type', 'image/png');

    // 5. Legacy attachment (no uploaded_files row) is allowed ONLY if referenced in allowed district
    uploadedFileRepo.findOne.mockResolvedValueOnce(null);
    uploadedFileRepo.manager.query.mockResolvedValueOnce([{ allowed: true }]);
    await controller.viewFile('attachments/legacy_ok.png', res, operatorReq);
    expect(uploadedFileRepo.manager.query).toHaveBeenCalled();

    uploadedFileRepo.findOne.mockResolvedValueOnce(null);
    uploadedFileRepo.manager.query.mockResolvedValueOnce([{ allowed: false }]);
    await expect(
      controller.viewFile('attachments/legacy_foreign.png', res, operatorReq),
    ).rejects.toThrow(ForbiddenException);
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

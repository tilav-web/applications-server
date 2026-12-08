import { Readable } from 'node:stream';

import type { ConfigService } from '@nestjs/config';

import { MinioService } from './minio.service';

describe('MinioService', () => {
  let service: MinioService;
  let configValues: Record<string, string | number>;
  let mockClient: {
    putObject: jest.Mock;
    getObject: jest.Mock;
    statObject: jest.Mock;
    removeObject: jest.Mock;
    bucketExists: jest.Mock;
    makeBucket: jest.Mock;
  };

  beforeEach(() => {
    configValues = {
      NODE_ENV: 'development',
      MINIO_BUCKET_NAME: 'test-bucket',
      MINIO_ENDPOINT: '127.0.0.1',
      MINIO_PORT: 9000,
      MINIO_ROOT_USER: 'minioadmin',
      MINIO_ROOT_PASSWORD: 'StrongMinioPassword#2026',
    };

    const configService = {
      get: jest.fn((key: string, fallback?: string | number) => configValues[key] ?? fallback),
    } as unknown as ConfigService;

    service = new MinioService(configService);
    mockClient = {
      putObject: jest.fn().mockResolvedValue({ etag: 'etag-1' }),
      getObject: jest.fn().mockResolvedValue(Readable.from(Buffer.from('hello'))),
      statObject: jest.fn().mockResolvedValue({ size: 5, metaData: {} }),
      removeObject: jest.fn().mockResolvedValue(undefined),
      bucketExists: jest.fn().mockResolvedValue(true),
      makeBucket: jest.fn().mockResolvedValue(undefined),
    };
    (service as unknown as { minioClient: unknown }).minioClient = mockClient;
  });

  it('refuses default weak MINIO_ROOT_PASSWORD in production onModuleInit', async () => {
    configValues.NODE_ENV = 'production';
    configValues.MINIO_ROOT_PASSWORD = 'minioadmin123';

    await expect(service.onModuleInit()).rejects.toThrow(/MINIO_ROOT_PASSWORD/);
  });

  it('sanitizes folder traversal in uploadFile and returns proxy URL', async () => {
    const file = {
      originalname: 'Ariza 2026 (final).pdf',
      mimetype: 'application/pdf',
      size: 128,
      buffer: Buffer.from('%PDF-1.7'),
    } as Express.Multer.File;

    const uploaded = await service.uploadFile(file, '../../etc/evidence!');
    expect(uploaded.key).toMatch(/^etc\/evidence\/\d+_Ariza_2026__final__[a-f0-9-]+\.pdf$/);
    expect(uploaded.key).not.toContain('..');
    expect(uploaded.url).toBe(`/files/view?key=${encodeURIComponent(uploaded.key)}`);
    expect(mockClient.putObject).toHaveBeenCalledWith(
      'test-bucket',
      uploaded.key,
      file.buffer,
      128,
      expect.objectContaining({ 'Content-Type': 'application/pdf' }),
    );
  });

  it('uploads raw buffers, reads streams/stats, deletes objects, and propagates MinIO errors', async () => {
    const buf = Buffer.from('PK\x03\x04docx');
    const res = await service.uploadBuffer(buf, 'documents/doc-1.docx');
    expect(res.key).toBe('documents/doc-1.docx');
    expect(res.size).toBe(buf.length);
    expect(mockClient.putObject).toHaveBeenCalledWith(
      'test-bucket',
      'documents/doc-1.docx',
      buf,
      buf.length,
      expect.objectContaining({
        'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      }),
    );

    const stream = await service.getFileStream('documents/doc-1.docx');
    expect(stream).toBeDefined();
    expect(mockClient.getObject).toHaveBeenCalledWith('test-bucket', 'documents/doc-1.docx');

    const stat = await service.getStat('documents/doc-1.docx');
    expect(stat.size).toBe(5);

    await service.deleteFile('documents/doc-1.docx');
    expect(mockClient.removeObject).toHaveBeenCalledWith('test-bucket', 'documents/doc-1.docx');

    mockClient.statObject.mockRejectedValueOnce(new Error('NoSuchKey'));
    await expect(service.getStat('missing.pdf')).rejects.toThrow('NoSuchKey');
  });
});

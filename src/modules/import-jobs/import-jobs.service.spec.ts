import { BadRequestException, ForbiddenException } from '@nestjs/common';

import { Role } from '../../common/enums/role.enum';
import { ImportJobsService } from './import-jobs.service';

describe('ImportJobsService', () => {
  it('enqueues an Excel import job, tracks live progress deterministically, and sends completion notification', async () => {
    const redisStore = new Map<string, unknown>();
    const redisService = {
      get: jest.fn((k: string) => Promise.resolve(redisStore.get(k) ?? null)),
      set: jest.fn((k: string, v: unknown) => {
        redisStore.set(k, v);
        return Promise.resolve();
      }),
    };

    let resolveNotified!: () => void;
    const notifiedPromise = new Promise<void>((resolve) => {
      resolveNotified = resolve;
    });
    const notified: Array<Record<string, unknown>> = [];
    const notificationsService = {
      notifyUser: jest.fn((user: unknown, payload: Record<string, unknown>) => {
        notified.push({ user, payload });
        resolveNotified();
        return Promise.resolve({});
      }),
    };

    const criminalCasesImportService = {
      importExcel: jest.fn((_buf: Buffer, _user: unknown, onProgress?: (u: unknown) => void) => {
        onProgress?.({
          phaseLabel: 'Bazaga yozilmoqda: 2 / 2 qator',
          totalRows: 2,
          processedRows: 2,
          createdCount: 2,
          updatedCount: 0,
          skippedCount: 0,
          errorCount: 0,
          caseNumberChangedCount: 0,
        });
        return Promise.resolve({
          detectedHeaderRow: 5,
          totalRows: 2,
          createdCount: 2,
          updatedCount: 0,
          caseNumberChangedCount: 0,
          skippedCount: 0,
          errorCount: 0,
          changedCases: [],
          errors: [],
        });
      }),
    };

    const userRepo = {
      findOne: jest.fn(() => Promise.resolve({ id: 'u-1', auth_id: 'auth-1' })),
    };

    const service = new ImportJobsService(
      { get: jest.fn(() => '') } as never,
      redisService as never,
      notificationsService as never,
      criminalCasesImportService as never,
      {} as never,
      {} as never,
      userRepo as never,
    );

    const job = await service.enqueueImport({
      entityType: 'CRIMINAL_CASES',
      buffer: Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]),
      fileName: 'tahliliy_hisobot.xlsx',
      currentUser: { sub: 'auth-1', role: Role.ADMIN } as never,
    });

    expect(job.status).toBe('QUEUED');

    // Deterministic wait — no flaky setTimeout!
    await notifiedPromise;
    await (service as unknown as { fallbackChain: Promise<void> }).fallbackChain;

    const completed = await service.getJobById(job.jobId, {
      sub: 'auth-1',
      role: Role.ADMIN,
    } as never);
    expect(completed.status).toBe('COMPLETED');
    expect(completed.percent).toBe(100);
    expect(completed.createdCount).toBe(2);
    expect(notified).toHaveLength(1);
    expect((notified[0].payload as { title: string }).title).toContain('Excel import yakunlandi');
  });

  it('transitions failed import jobs to FAILED and sends error notification deterministically', async () => {
    const redisStore = new Map<string, string>();
    const redisService = {
      get: jest.fn((k: string) => Promise.resolve(redisStore.get(k) ?? null)),
      set: jest.fn((k: string, v: string) => {
        redisStore.set(k, v);
        return Promise.resolve();
      }),
    };

    let resolveNotified!: () => void;
    const notifiedPromise = new Promise<void>((resolve) => {
      resolveNotified = resolve;
    });
    const notificationsService = {
      notifyUser: jest.fn(() => {
        resolveNotified();
        return Promise.resolve({});
      }),
    };

    const service = new ImportJobsService(
      { get: jest.fn(() => '') } as never,
      redisService as never,
      notificationsService as never,
      { importExcel: jest.fn().mockRejectedValue(new Error('Buzilgan Excel sarlavhasi')) } as never,
      {} as never,
      {} as never,
      { findOne: jest.fn(() => Promise.resolve({ id: 'u-1', auth_id: 'auth-1' })) } as never,
    );

    const job = await service.enqueueImport({
      entityType: 'CRIMINAL_CASES',
      buffer: Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      fileName: 'broken.xlsx',
      currentUser: { sub: 'auth-1', role: Role.ADMIN } as never,
    });

    await notifiedPromise;
    await (service as unknown as { fallbackChain: Promise<void> }).fallbackChain;

    const failed = await service.getJobById(job.jobId, {
      sub: 'auth-1',
      role: Role.ADMIN,
    } as never);
    expect(failed.status).toBe('FAILED');
    expect(failed.errorMessage).toContain('Buzilgan Excel sarlavhasi');
    expect(notificationsService.notifyUser).toHaveBeenCalledTimes(1);
  });

  it('blocks read-only BOSS role and invalid entityType on enqueueImport', async () => {
    const service = new ImportJobsService(
      { get: jest.fn(() => '') } as never,
      { get: jest.fn(), set: jest.fn() } as never,
      { notifyUser: jest.fn() } as never,
      {} as never,
      {} as never,
      {} as never,
      { findOne: jest.fn() } as never,
    );

    await expect(
      service.enqueueImport({
        entityType: 'APPLICATIONS',
        buffer: Buffer.from('x'),
        fileName: 'a.xlsx',
        currentUser: { sub: 'boss-1', role: Role.BOSS } as never,
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      service.enqueueImport({
        entityType: 'INVALID_ENTITY' as never,
        buffer: Buffer.from('x'),
        fileName: 'a.xlsx',
        currentUser: { sub: 'admin-1', role: Role.ADMIN } as never,
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('enforces cross-user IDOR on getJobById while allowing owner & SUPER_ADMIN and reading fresh Redis state', async () => {
    const redisStore = new Map<string, string>();
    const redisService = {
      get: jest.fn((k: string) => Promise.resolve(redisStore.get(k) ?? null)),
      set: jest.fn((k: string, v: string) => {
        redisStore.set(k, v);
        return Promise.resolve();
      }),
    };
    const service = new ImportJobsService(
      { get: jest.fn(() => '') } as never,
      redisService as never,
      { notifyUser: jest.fn() } as never,
      {} as never,
      {} as never,
      {} as never,
      { findOne: jest.fn(() => Promise.resolve({ id: 'u-1', auth_id: 'auth-1' })) } as never,
    );

    await expect(service.getJobById('job-1', undefined)).rejects.toThrow(ForbiddenException);

    redisStore.set(
      'uvd:import_job:job-multi',
      JSON.stringify({
        jobId: 'job-multi',
        entityType: 'APPLICATIONS',
        fileName: 'a.xlsx',
        fileSize: 10,
        userId: 'u-1',
        authSub: 'auth-1',
        status: 'COMPLETED',
        phaseLabel: 'Done',
        totalRows: 5,
        processedRows: 5,
        percent: 100,
        createdCount: 5,
        updatedCount: 0,
        skippedCount: 0,
        errorCount: 0,
        caseNumberChangedCount: 0,
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        elapsedMs: 100,
        estimatedRemainingSec: 0,
        errorMessage: null,
        linkUrl: '/applications',
      }),
    );

    // Different non-admin user -> ForbiddenException (IDOR protection)
    await expect(
      service.getJobById('job-multi', { sub: 'auth-other', role: Role.STAFF } as never),
    ).rejects.toThrow(ForbiddenException);

    // Owner -> allowed
    const ownerView = await service.getJobById('job-multi', {
      sub: 'auth-1',
      role: Role.STAFF,
    } as never);
    expect(ownerView.status).toBe('COMPLETED');
    expect(ownerView.createdCount).toBe(5);

    // SUPER_ADMIN -> allowed
    const adminView = await service.getJobById('job-multi', {
      sub: 'auth-super',
      role: Role.SUPER_ADMIN,
    } as never);
    expect(adminView.jobId).toBe('job-multi');
  });
});

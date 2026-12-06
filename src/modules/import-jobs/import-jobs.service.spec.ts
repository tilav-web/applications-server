import { ForbiddenException } from '@nestjs/common';

import { Role } from '../../common/enums/role.enum';
import { ImportJobsService } from './import-jobs.service';

describe('ImportJobsService', () => {
  it('enqueues an Excel import job, tracks live progress, and sends completion notification', async () => {
    const redisStore = new Map<string, unknown>();
    const redisService = {
      get: jest.fn((k: string) => Promise.resolve(redisStore.get(k) ?? null)),
      set: jest.fn((k: string, v: unknown) => {
        redisStore.set(k, v);
        return Promise.resolve();
      }),
    };

    const notified: Array<Record<string, unknown>> = [];
    const notificationsService = {
      notifyUser: jest.fn((user: unknown, payload: Record<string, unknown>) => {
        notified.push({ user, payload });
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

    const configService = { get: jest.fn(() => '') };

    const service = new ImportJobsService(
      configService as never,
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

    // Wait for local fallback FIFO queue to complete
    await new Promise((r) => setTimeout(r, 80));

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

  it('rejects unauthenticated getJobById and prefers fresh Redis state over stale memory cache', async () => {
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

    // Seed Redis with updated state from another worker pod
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

    const state = await service.getJobById('job-multi', {
      sub: 'auth-1',
      role: Role.STAFF,
    } as never);
    expect(state.status).toBe('COMPLETED');
    expect(state.createdCount).toBe(5);
  });
});

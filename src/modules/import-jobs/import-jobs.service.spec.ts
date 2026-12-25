import { BadRequestException, ForbiddenException } from '@nestjs/common';

import { Role } from '../../common/enums/role.enum';
import { getAuditContext } from '../audit/audit-context';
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

  it('marks a job interrupted by a server restart as FAILED once, leaving finished jobs alone', async () => {
    const store = new Map<string, string>();
    const put = (jobId: string, status: string) =>
      store.set(
        `uvd:import_job:${jobId}`,
        JSON.stringify({ jobId, status, percent: 3, entityType: 'CRIMINAL_CASES', userId: 'u-1' }),
      );
    put('stuck', 'PARSING');
    put('done', 'COMPLETED');
    const notifyUser = jest.fn(() => Promise.resolve({}));
    const service = new ImportJobsService(
      { get: jest.fn(() => '') } as never,
      {
        get: jest.fn((k: string) => Promise.resolve(store.get(k) ?? null)),
        set: jest.fn((k: string, v: string) => {
          store.set(k, v);
          return Promise.resolve();
        }),
      } as never,
      { notifyUser } as never,
      {} as never,
      {} as never,
      {} as never,
      { findOne: jest.fn(() => Promise.resolve({ id: 'u-1' })) } as never,
    );
    const internals = service as unknown as {
      queue: unknown;
      reconcileInterruptedJobs(): Promise<void>;
    };
    internals.queue = {
      getFailed: jest.fn(() =>
        Promise.resolve([{ data: { jobId: 'stuck' } }, { data: { jobId: 'done' } }]),
      ),
    };

    await internals.reconcileInterruptedJobs();
    await internals.reconcileInterruptedJobs();

    const read = (id: string) =>
      JSON.parse(store.get(`uvd:import_job:${id}`) as string) as Record<string, unknown>;
    expect(read('stuck').status).toBe('FAILED');
    expect(read('stuck').errorMessage).toContain('qayta yuklang');
    expect(read('done').status).toBe('COMPLETED');
    expect(notifyUser).toHaveBeenCalledTimes(1);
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

  it('invalidates detected_crimes too when a criminal-cases import only created/updated detected rows', async () => {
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
    const statsCache = { invalidate: jest.fn(() => Promise.resolve()) };

    const service = new ImportJobsService(
      { get: jest.fn(() => '') } as never,
      redisService as never,
      notificationsService as never,
      {
        importExcel: jest.fn(() =>
          Promise.resolve({
            detectedHeaderRow: 5,
            totalRows: 1,
            createdCount: 0,
            updatedCount: 0,
            detectedCreatedCount: 1,
            detectedUpdatedCount: 0,
            caseNumberChangedCount: 0,
            skippedCount: 0,
            errorCount: 0,
            changedCases: [],
            errors: [],
          }),
        ),
      } as never,
      {} as never,
      {} as never,
      { findOne: jest.fn(() => Promise.resolve({ id: 'u-1', auth_id: 'auth-1' })) } as never,
      undefined,
      statsCache as never,
    );

    await service.enqueueImport({
      entityType: 'CRIMINAL_CASES',
      buffer: Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      fileName: 'detected-only.xlsx',
      currentUser: { sub: 'auth-1', role: Role.ADMIN } as never,
    });
    await notifiedPromise;
    await (service as unknown as { fallbackChain: Promise<void> }).fallbackChain;

    expect(statsCache.invalidate).toHaveBeenCalledWith(
      expect.arrayContaining(['criminal_cases', 'applications', 'detected_crimes']),
      expect.objectContaining({ reason: 'excel_import' }),
    );
  });

  describe('stats invalidation ordering for detected-crimes imports', () => {
    function build(detectedCommit: () => Promise<unknown>) {
      const events: string[] = [];
      const redisService = {
        get: jest.fn(() => Promise.resolve(null)),
        set: jest.fn((_k: string, v: string) => {
          const status = (JSON.parse(v) as { status?: string }).status;
          if (status === 'COMPLETED' || status === 'FAILED') events.push(`save:${status}`);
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
      const statsCache = {
        invalidate: jest.fn(() => {
          events.push('invalidate');
          return Promise.resolve();
        }),
      };
      const service = new ImportJobsService(
        { get: jest.fn(() => '') } as never,
        redisService as never,
        notificationsService as never,
        {} as never,
        {} as never,
        { commit: jest.fn(detectedCommit) } as never,
        { findOne: jest.fn(() => Promise.resolve({ id: 'u-1', auth_id: 'auth-1' })) } as never,
        undefined,
        statsCache as never,
      );
      return { service, events, statsCache, notifiedPromise };
    }

    const commitOk = () =>
      Promise.resolve({
        totalRows: 1,
        createdCount: 1,
        updatedJiCount: 0,
        updatedMetaCount: 0,
        unchangedCount: 0,
        failedCount: 0,
        jiUpdates: [],
        errors: [],
      });

    it('invalidates stats BEFORE the job is saved as COMPLETED', async () => {
      const { service, events, statsCache, notifiedPromise } = build(commitOk);
      await service.enqueueImport({
        entityType: 'DETECTED_CRIMES',
        buffer: Buffer.from([0x50, 0x4b, 0x03, 0x04]),
        fileName: 'dc.xlsx',
        currentUser: { sub: 'auth-1', role: Role.ADMIN } as never,
      });
      await notifiedPromise;
      await (service as unknown as { fallbackChain: Promise<void> }).fallbackChain;

      expect(statsCache.invalidate).toHaveBeenCalledWith(
        ['detected_crimes'],
        expect.objectContaining({ reason: 'excel_import' }),
      );
      expect(events.indexOf('invalidate')).toBeGreaterThanOrEqual(0);
      expect(events.indexOf('invalidate')).toBeLessThan(events.indexOf('save:COMPLETED'));
    });

    it('invalidates stats BEFORE saving FAILED when a detected-crimes import fails after partial commit', async () => {
      const { service, events, statsCache, notifiedPromise } = build(() =>
        Promise.reject(new Error('connection lost mid-import')),
      );
      await service.enqueueImport({
        entityType: 'DETECTED_CRIMES',
        buffer: Buffer.from([0x50, 0x4b, 0x03, 0x04]),
        fileName: 'dc.xlsx',
        currentUser: { sub: 'auth-1', role: Role.ADMIN } as never,
      });
      await notifiedPromise;
      await (service as unknown as { fallbackChain: Promise<void> }).fallbackChain;

      expect(statsCache.invalidate).toHaveBeenCalledTimes(1);
      expect(events.indexOf('invalidate')).toBeLessThan(events.indexOf('save:FAILED'));
    });
  });

  it('runs the import inside an IMPORT audit context (user + job id) and writes one summary audit row', async () => {
    const redisStore = new Map<string, string>();
    const redisService = {
      get: jest.fn((k: string) => Promise.resolve(redisStore.get(k) ?? null)),
      set: jest.fn((k: string, v: string) => {
        redisStore.set(k, v);
        return Promise.resolve();
      }),
    };
    let resolveNotified!: () => void;
    const notified = new Promise<void>((r) => {
      resolveNotified = r;
    });
    const notificationsService = {
      notifyUser: jest.fn(() => {
        resolveNotified();
        return Promise.resolve({});
      }),
    };
    let seen: ReturnType<typeof getAuditContext>;
    const criminalCasesImportService = {
      importExcel: jest.fn(async () => {
        await Promise.resolve(); // asinxron chegaradan keyin ham kontekst saqlanishi kerak
        seen = getAuditContext();
        return {
          detectedHeaderRow: 1,
          totalRows: 3,
          createdCount: 2,
          updatedCount: 1,
          caseNumberChangedCount: 0,
          skippedCount: 0,
          errorCount: 0,
          changedCases: [],
          errors: [],
        };
      }),
    };
    const auditService = { logJobSummary: jest.fn().mockResolvedValue(undefined) };

    const service = new ImportJobsService(
      { get: jest.fn(() => '') } as never,
      redisService as never,
      notificationsService as never,
      criminalCasesImportService as never,
      {} as never,
      {} as never,
      { findOne: jest.fn(() => Promise.resolve({ id: 'u-1', auth_id: 'auth-1' })) } as never,
      undefined,
      undefined,
      undefined,
      auditService as never,
    );

    const job = await service.enqueueImport({
      entityType: 'CRIMINAL_CASES',
      buffer: Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]),
      fileName: 'x.xlsx',
      currentUser: { sub: 'auth-1', username: 'ali', role: Role.ADMIN },
    });
    await notified;
    await (service as unknown as { fallbackChain: Promise<void> }).fallbackChain;

    expect(seen!).toMatchObject({
      source: 'IMPORT',
      user_id: 'auth-1',
      username: 'ali',
      request_id: job.jobId,
    });
    expect(getAuditContext()).toBeUndefined(); // kontekst tashqariga sizmaydi
    expect(auditService.logJobSummary).toHaveBeenCalledTimes(1);
    expect(auditService.logJobSummary).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'IMPORT',
        status: 'COMPLETED',
        job_id: job.jobId,
        counts: expect.objectContaining({ created: 2, updated: 1, total: 3 }),
      }),
    );
  });
});

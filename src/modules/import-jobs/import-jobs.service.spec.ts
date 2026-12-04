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
});

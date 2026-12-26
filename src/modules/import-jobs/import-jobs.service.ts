import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { type Job, Queue, Worker } from 'bullmq';
import IORedis from 'ioredis';
import { Repository } from 'typeorm';

import { Role } from '../../common/enums/role.enum';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { ApplicationsImportService } from '../applications/import/applications-import.service';
import { AuditService } from '../audit/audit.service';
import { runAsJob } from '../audit/audit-context';
import { CriminalCasesImportService } from '../criminal-cases/criminal-cases-import.service';
import { DetectedCrimesImportService } from '../detected-crimes/detected-crimes-import.service';
import { MinioService } from '../minio/minio.service';
import { NotificationsService } from '../notifications/notifications.service';
import { RecordChangeNotifier } from '../notifications/record-change-notifier.service';
import { ServerErrorAlertService } from '../notifications/server-error-alert.service';
import { RedisService } from '../redis/redis.service';
import { StatisticsCacheService, type StatsDomain } from '../redis/statistics-cache.service';
import { User } from '../users/user.entity';
import type { ImportJobEntityType, ImportJobState, ImportProgressUpdate } from './import-job.types';

const EXCEL_IMPORT_QUEUE_NAME = 'excel-import-queue';
const JOB_REDIS_PREFIX = 'uvd:import_job:';
const USER_JOBS_REDIS_PREFIX = 'uvd:import_jobs_user:';
const JOB_TTL_SECONDS = 24 * 60 * 60; // 24 soat
const MAX_JOBS_PER_USER = 15;

interface ExcelImportQueuePayload {
  jobId: string;
  entityType: ImportJobEntityType;
  filePath?: string;
  minioKey?: string;
  fileName: string;
  skipErrors: boolean;
  /** Faqat CRIMINAL_CASES: «Aniqlangan jinoyatlar»ga yoziladigan moddalar */
  detectedArticles?: string[];
  currentUser?: JwtAccessPayload;
}

const ENTITY_META: Record<ImportJobEntityType, { label: string; linkUrl: string }> = {
  CRIMINAL_CASES: {
    label: "Qo'zg'atilgan Jinoyatlar",
    linkUrl: '/criminal-cases',
  },
  APPLICATIONS: {
    label: 'Arizalar & Murojaatlar',
    linkUrl: '/applications',
  },
  DETECTED_CRIMES: {
    label: 'Aniqlangan Jinoyatlar',
    linkUrl: '/detected-crimes',
  },
};

@Injectable()
export class ImportJobsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ImportJobsService.name);
  private readonly tempDir = path.join(os.tmpdir(), 'uvd-excel-imports');

  private queueConnection: IORedis | null = null;
  private workerConnection: IORedis | null = null;
  private queue: Queue<ExcelImportQueuePayload> | null = null;
  private worker: Worker<ExcelImportQueuePayload> | null = null;
  private queueReady = false;
  private workerReady = false;

  /** In-memory tezkor kesh (Redis bilan sinxronlanadi, Redis bo'lmasa ham ishlaydi) */
  private readonly jobsMap = new Map<string, ImportJobState>();
  private readonly userJobIdsMap = new Map<string, string[]>();
  private readonly lastPersistAt = new Map<string, number>();
  private readonly saveChains = new Map<string, Promise<void>>();
  private readonly maxInMemoryJobs = 100;

  /** Redis/BullMQ o'chiq bo'lsa lokal ketma-ket navbat zanjiri */
  private fallbackChain: Promise<void> = Promise.resolve();

  private get isBullReady(): boolean {
    return this.queueReady && this.workerReady && Boolean(this.queue);
  }

  constructor(
    private readonly configService: ConfigService,
    private readonly redisService: RedisService,
    private readonly notificationsService: NotificationsService,
    private readonly criminalCasesImportService: CriminalCasesImportService,
    private readonly applicationsImportService: ApplicationsImportService,
    private readonly detectedCrimesImportService: DetectedCrimesImportService,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    @Optional()
    private readonly minioService?: MinioService,
    @Optional()
    private readonly statsCache?: StatisticsCacheService,
    @Optional()
    private readonly serverErrorAlert?: ServerErrorAlertService,
    @Optional()
    private readonly auditService?: AuditService,
    @Optional()
    private readonly changeNotifier?: RecordChangeNotifier,
  ) {}

  private getStatsDomainsForEntity(entityType: ImportJobEntityType): StatsDomain[] {
    if (entityType === 'CRIMINAL_CASES') {
      // Import tanlangan moddalarni «Aniqlangan jinoyatlar»ga ham yo'naltirishi mumkin
      return ['criminal_cases', 'applications', 'detected_crimes'];
    }
    if (entityType === 'APPLICATIONS') {
      return ['applications'];
    }
    return ['detected_crimes'];
  }

  private async invalidateStatsSafely(entityType: ImportJobEntityType): Promise<void> {
    if (!this.statsCache) return;
    try {
      await this.statsCache.invalidate(this.getStatsDomainsForEntity(entityType), {
        reason: 'excel_import',
      });
    } catch (err) {
      this.logger.warn(
        `Import stats invalidation failed (${entityType}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async streamToBuffer(stream: AsyncIterable<Uint8Array | Buffer>): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }

  async onModuleInit(): Promise<void> {
    await fs.mkdir(this.tempDir, { recursive: true }).catch(() => undefined);
    // Cleanup orphaned temp .xlsx files older than 2 hours from prior crashes/restarts
    await this.cleanupStaleTempFiles();

    if (process.env.DISABLE_BACKGROUND_JOBS === 'true') {
      return;
    }

    try {
      const host = this.configService.get<string>('REDIS_HOST', 'localhost');
      const port = parseInt(this.configService.get<string>('REDIS_PORT', '6379'), 10);
      const password = this.configService.get<string>('REDIS_PASSWORD', '') || undefined;

      const baseOpts = {
        host,
        port,
        password,
        maxRetriesPerRequest: null,
        enableReadyCheck: false,
        lazyConnect: true,
        retryStrategy: (times: number) =>
          Math.min(250 * Math.pow(2, Math.min(times - 1, 6)), 10_000),
      };

      this.queueConnection = new IORedis(baseOpts);
      this.workerConnection = new IORedis(baseOpts);

      this.queueConnection.on('ready', () => {
        this.queueReady = true;
      });
      this.queueConnection.on('close', () => {
        this.queueReady = false;
      });
      this.queueConnection.on('error', (err) => {
        this.queueReady = false;
        this.logger.warn(`BullMQ Excel Queue Redis xatosi: ${err.message}`);
      });

      this.workerConnection.on('ready', () => {
        this.workerReady = true;
      });
      this.workerConnection.on('close', () => {
        this.workerReady = false;
      });
      this.workerConnection.on('error', (err) => {
        this.workerReady = false;
        this.logger.warn(`BullMQ Excel Worker Redis xatosi: ${err.message}`);
      });

      await Promise.all([this.queueConnection.connect(), this.workerConnection.connect()]);

      this.queue = new Queue<ExcelImportQueuePayload>(EXCEL_IMPORT_QUEUE_NAME, {
        connection: this.queueConnection,
        defaultJobOptions: {
          attempts: 1,
          removeOnComplete: { age: 3600, count: 100 },
          removeOnFail: { age: 86400, count: 100 },
        },
      });

      this.worker = new Worker<ExcelImportQueuePayload>(
        EXCEL_IMPORT_QUEUE_NAME,
        async (job: Job<ExcelImportQueuePayload>) => {
          await this.processImportJob(job.data);
        },
        {
          connection: this.workerConnection,
          concurrency: 1,
          lockDuration: 600_000, // 10 daqiqa (katta fayllar uchun)
          // Import vaqtida server yiqilgan bo'lsa, ish avtomatik qayta boshlanmaydi: og'ir fayl
          // serverni takror yiqitmasligi uchun hodim faylni o'zi qayta yuklaydi.
          maxStalledCount: 0,
        },
      );

      this.worker.on('error', (err) => {
        this.logger.error(`Excel Import Worker xatosi: ${err.message}`);
      });
      this.worker.on('failed', (job) => {
        if (job) void this.markInterruptedJobFailed(job.data);
      });
      await this.reconcileInterruptedJobs();

      this.logger.log(`BullMQ Excel Import navbati ishga tushdi (${host}:${port})`);
    } catch (err) {
      this.logger.warn(
        `BullMQ Excel Import navbatini ulashda ogohlantirish (lokal FIFO navbat ishlaydi): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /** Server o'chiq paytda FAILED bo'lgan ishlar holati «3%» da qotib qolmasligi uchun */
  private async reconcileInterruptedJobs(): Promise<void> {
    try {
      const failed = (await this.queue?.getFailed(0, 99)) ?? [];
      for (const job of failed) {
        if (job) await this.markInterruptedJobFailed(job.data);
      }
    } catch (err) {
      this.logger.warn(
        `Uzilgan importlarni tekshirib bo'lmadi: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * `processImportJob` o'z xatolarini o'zi FAILED qiladi. Bu yerga faqat jarayon uzilib (server
   * qayta ishga tushib) BullMQ to'xtatgan ishlar yakunlanmagan holatda yetib keladi.
   */
  private async markInterruptedJobFailed(payload: ExcelImportQueuePayload): Promise<void> {
    try {
      const state = await this.loadState(payload.jobId);
      if (!state || state.status === 'COMPLETED' || state.status === 'FAILED') return;

      state.status = 'FAILED';
      state.phaseLabel = 'Import uzilib qoldi';
      state.errorMessage =
        'Import paytida server qayta ishga tushdi. Faylni qayta yuklang — yozilgan qatorlar takrorlanmaydi.';
      state.finishedAt = new Date().toISOString();
      state.estimatedRemainingSec = null;

      // Uzilishgacha yozilgan qatorlar bo'lishi mumkin
      await this.invalidateStatsSafely(state.entityType);
      await this.saveState(state, true);
      await this.logJobAudit(state, payload);
      await this.sendCompletionNotification(state);
    } catch (err) {
      this.logger.warn(
        `Uzilgan import holatini yangilab bo'lmadi (${payload.jobId}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close().catch(() => undefined);
    await this.queue?.close().catch(() => undefined);
    await this.workerConnection?.quit().catch(() => undefined);
    await this.queueConnection?.quit().catch(() => undefined);
  }

  async enqueueImport(params: {
    entityType: ImportJobEntityType;
    buffer: Buffer;
    fileName: string;
    skipErrors?: boolean;
    detectedArticles?: string[];
    currentUser?: JwtAccessPayload;
  }): Promise<ImportJobState> {
    if (!params.currentUser) {
      throw new ForbiddenException('Foydalanuvchi aniqlanmadi');
    }
    if (params.currentUser.role === Role.BOSS) {
      throw new ForbiddenException(
        "Rahbar (Boss) hisobi faqat ma'lumotlarni ko'rish (read-only) rejimida ishlaydi",
      );
    }
    if (!ENTITY_META[params.entityType]) {
      throw new BadRequestException("Noto'g'ri import turi ko'rsatildi");
    }

    const jobId = crypto.randomUUID();
    let filePath: string | undefined;
    let minioKey: string | undefined;

    // Multi-instance xavfsizligi: birinchi navbatda MinIO ga vaqtinchalik saqlaymiz, aks holda os.tmpdir()
    if (this.minioService && typeof this.minioService.uploadBuffer === 'function') {
      try {
        const key = `imports-tmp/${jobId}.xlsx`;
        await this.minioService.uploadBuffer(
          params.buffer,
          key,
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          params.fileName || `${jobId}.xlsx`,
        );
        minioKey = key;
      } catch (err) {
        this.logger.warn(
          `Import faylini MinIO ga yuklab bo'lmadi, lokal tmpdir ishlatiladi: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    if (!minioKey) {
      await fs.mkdir(this.tempDir, { recursive: true });
      filePath = path.join(this.tempDir, `${jobId}.xlsx`);
      await fs.writeFile(filePath, params.buffer);
    }

    const user = await this.userRepo.findOne({ where: { auth_id: params.currentUser.sub } });
    const meta = ENTITY_META[params.entityType];
    const nowIso = new Date().toISOString();

    const initialState: ImportJobState = {
      jobId,
      entityType: params.entityType,
      fileName: params.fileName || 'import.xlsx',
      fileSize: params.buffer.length,
      userId: user?.id || null,
      authSub: params.currentUser.sub,
      status: 'QUEUED',
      phaseLabel: 'Navbatga qo‘yildi, boshlanishi kutilmoqda...',
      totalRows: 0,
      processedRows: 0,
      percent: 0,
      createdCount: 0,
      updatedCount: 0,
      skippedCount: 0,
      errorCount: 0,
      caseNumberChangedCount: 0,
      startedAt: nowIso,
      finishedAt: null,
      elapsedMs: 0,
      estimatedRemainingSec: null,
      errorMessage: null,
      linkUrl: meta.linkUrl,
    };

    await this.saveState(initialState, true);
    await this.registerUserJob(params.currentUser.sub, jobId);

    const payload: ExcelImportQueuePayload = {
      jobId,
      entityType: params.entityType,
      filePath,
      minioKey,
      fileName: initialState.fileName,
      skipErrors: params.skipErrors !== false,
      detectedArticles: params.detectedArticles,
      currentUser: params.currentUser,
    };

    if (this.isBullReady && this.queue) {
      try {
        await this.queue.add(params.entityType, payload, { jobId });
      } catch (err) {
        if (minioKey && this.minioService) {
          await this.minioService.deleteFile(minioKey).catch(() => undefined);
        }
        if (filePath) {
          await fs.unlink(filePath).catch(() => undefined);
        }
        initialState.status = 'FAILED';
        initialState.phaseLabel = 'Navbatga qo‘yishda xatolik yuz berdi';
        initialState.errorMessage =
          err instanceof Error ? err.message : 'Import navbatiga ulanib bo‘lmadi';
        initialState.finishedAt = new Date().toISOString();
        await this.saveState(initialState, true);
        throw err;
      }
    } else {
      // Redis ulanmagan holatda ham ketma-ket (FIFO) fonda ishlaydi
      this.fallbackChain = this.fallbackChain
        .then(() => this.processImportJob(payload))
        .catch((err) => {
          this.logger.error(`Fallback import xatosi (${jobId}):`, err);
        });
    }

    return initialState;
  }

  async getMyJobs(currentUser?: JwtAccessPayload): Promise<ImportJobState[]> {
    if (!currentUser) return [];

    let ids = this.userJobIdsMap.get(currentUser.sub) || [];
    const redisIdsRaw = await this.redisService.get(`${USER_JOBS_REDIS_PREFIX}${currentUser.sub}`);
    if (redisIdsRaw) {
      try {
        const parsed = JSON.parse(redisIdsRaw) as unknown;
        if (Array.isArray(parsed) && parsed.length > 0) {
          ids = Array.from(
            new Set([...ids, ...parsed.filter((x): x is string => typeof x === 'string')]),
          ).slice(0, MAX_JOBS_PER_USER);
          this.userJobIdsMap.set(currentUser.sub, ids);
        }
      } catch {
        // ignore invalid json
      }
    }

    const states: ImportJobState[] = [];
    for (const id of ids) {
      const state = await this.loadState(id);
      if (state) states.push(state);
    }

    states.sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime());
    return states.slice(0, MAX_JOBS_PER_USER);
  }

  async getJobById(jobId: string, currentUser?: JwtAccessPayload): Promise<ImportJobState> {
    if (!currentUser) {
      throw new ForbiddenException('Foydalanuvchi aniqlanmadi');
    }
    const state = await this.loadState(jobId);
    if (!state) {
      throw new NotFoundException('Import jarayoni topilmadi yoki muddati tugagan');
    }

    const isPrivileged = currentUser.role === Role.SUPER_ADMIN || currentUser.role === Role.ADMIN;
    if (!isPrivileged && state.authSub !== currentUser.sub) {
      throw new ForbiddenException('Ushbu import jarayonini ko‘rishga ruxsat yo‘q');
    }

    return state;
  }

  /**
   * Import ishini boshlagan foydalanuvchi nomidan, source=IMPORT va request_id=jobId bilan ishga tushiradi:
   * qator darajasidagi barcha o'zgarishlar (subscriber) shu kontekst bilan entity_change_logs ga tushadi.
   */
  private async processImportJob(payload: ExcelImportQueuePayload): Promise<void> {
    const since = new Date();
    await runAsJob('IMPORT', payload.currentUser, payload.jobId, () =>
      this.processImportJobInContext(payload),
    );
    // Import mavjud yozuvlarni ham yangilaydi — mas'ul hodimlarga umumiy xabar
    void this.changeNotifier?.notifyRequest({
      request_id: payload.jobId,
      source: 'IMPORT',
      user_id: payload.currentUser?.sub ?? null,
      since,
    });
  }

  private async logJobAudit(
    state: ImportJobState,
    payload: ExcelImportQueuePayload,
  ): Promise<void> {
    if (!this.auditService) return;
    try {
      await this.auditService.logJobSummary({
        job_type: `excel_import:${state.entityType}`,
        job_id: state.jobId,
        source: 'IMPORT',
        status: state.status === 'COMPLETED' ? 'COMPLETED' : 'FAILED',
        user: payload.currentUser,
        file_name: state.fileName,
        error: state.errorMessage ?? null,
        duration_ms: state.elapsedMs,
        counts: {
          total: state.totalRows,
          created: state.createdCount + (state.details?.detectedCrimes?.created ?? 0),
          updated: state.updatedCount + (state.details?.detectedCrimes?.updated ?? 0),
          skipped: state.skippedCount,
          failed: state.errorCount,
        },
      });
    } catch (err) {
      this.logger.warn(
        `Import audit yozuvi xatosi: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async processImportJobInContext(payload: ExcelImportQueuePayload): Promise<void> {
    const { jobId, entityType, filePath, skipErrors, currentUser } = payload;
    const startMs = Date.now();
    const state = (await this.loadState(jobId)) || null;
    if (!state) {
      if (payload.minioKey && this.minioService) {
        await this.minioService.deleteFile(payload.minioKey).catch(() => undefined);
      }
      if (filePath) {
        await fs.unlink(filePath).catch(() => undefined);
      }
      return;
    }

    const updateProgress = (u: ImportProgressUpdate, force = false) => {
      const nowMs = Date.now();
      const elapsedMs = Math.max(0, nowMs - startMs);
      const percent =
        u.totalRows > 0 ? Math.min(99, Math.round((u.processedRows / u.totalRows) * 100)) : 5;

      let estimatedRemainingSec: number | null = null;
      if (u.processedRows >= 5 && u.totalRows > u.processedRows && elapsedMs > 500) {
        const msPerRow = elapsedMs / u.processedRows;
        const remainingMs = msPerRow * (u.totalRows - u.processedRows);
        estimatedRemainingSec = Math.max(1, Math.round(remainingMs / 1000));
      }

      state.status = u.totalRows > 0 ? 'PROCESSING' : 'PARSING';
      state.phaseLabel =
        u.phaseLabel ||
        (u.totalRows > 0
          ? `Bazaga yozilmoqda: ${u.processedRows} / ${u.totalRows} qator`
          : 'Excel fayli tahlil qilinmoqda...');
      state.totalRows = u.totalRows;
      state.processedRows = u.processedRows;
      state.percent = percent;
      state.createdCount = u.createdCount;
      state.updatedCount = u.updatedCount;
      state.skippedCount = u.skippedCount;
      state.errorCount = u.errorCount;
      state.caseNumberChangedCount = u.caseNumberChangedCount ?? state.caseNumberChangedCount;
      state.elapsedMs = elapsedMs;
      state.estimatedRemainingSec = estimatedRemainingSec;

      void this.saveState(state, force);
    };

    // Jinoyat ishlari importi aniqlangan jinoyatlar qatorlarini yaratgan/yangilagan bo'lsa (createdCount
    // ga kirmaydi) kesh baribir yangilanishi kerak.
    let detectedRowsTouched = false;

    try {
      state.status = 'PARSING';
      state.phaseLabel = 'Excel fayli o‘qilmoqda va tahlil qilinmoqda...';
      state.percent = 3;
      await this.saveState(state, true);

      let buffer: Buffer;
      if (payload.minioKey && this.minioService) {
        const stream = await this.minioService.getFileStream(payload.minioKey);
        buffer = await this.streamToBuffer(stream as AsyncIterable<Uint8Array | Buffer>);
      } else if (filePath) {
        buffer = await fs.readFile(filePath);
      } else {
        throw new Error('Import fayli topilmadi');
      }

      if (entityType === 'CRIMINAL_CASES') {
        const res = await this.criminalCasesImportService.importExcel(
          buffer,
          currentUser,
          (progress) => updateProgress(progress),
          { detectedArticles: payload.detectedArticles },
        );
        state.totalRows = res.totalRows;
        state.processedRows = res.totalRows;
        state.createdCount = res.createdCount;
        state.updatedCount = res.updatedCount;
        state.skippedCount = res.skippedCount;
        state.errorCount = res.errorCount;
        state.caseNumberChangedCount = res.caseNumberChangedCount;
        detectedRowsTouched =
          (res.detectedCreatedCount ?? 0) > 0 || (res.detectedUpdatedCount ?? 0) > 0;
        state.details = {
          detectedHeaderRow: res.detectedHeaderRow,
          detectedCrimes: {
            created: res.detectedCreatedCount ?? 0,
            updated: res.detectedUpdatedCount ?? 0,
          },
          crossTableConflicts: res.crossTableConflictCount ?? 0,
          changedCases: res.changedCases.slice(0, 100),
          errors: res.errors.slice(0, 100).map((e) => ({
            rowNumber: e.rowNumber,
            ref: e.external_stat_id,
            message: e.message,
          })),
        };
      } else if (entityType === 'APPLICATIONS') {
        const res = await this.applicationsImportService.commit(
          buffer,
          { skipErrors },
          currentUser,
          (progress) => updateProgress(progress),
        );
        state.totalRows = res.totalRows;
        state.processedRows = res.totalRows;
        state.createdCount = res.createdCount;
        state.updatedCount = 0;
        state.skippedCount = res.skippedDuplicateCount;
        state.errorCount = res.failedCount;
        state.details = {
          errors: res.failedRows.slice(0, 100).map((r) => ({
            rowNumber: r.rowNumber,
            ref: r.application_number,
            message: r.errors.join('; '),
          })),
          errorReportBase64: res.errorReportBase64 || null,
          errorReportFileName: res.errorReportFileName || null,
        };
      } else {
        const res = await this.detectedCrimesImportService.commit(buffer, currentUser, (progress) =>
          updateProgress(progress),
        );
        state.totalRows = res.totalRows;
        state.processedRows = res.totalRows;
        state.createdCount = res.createdCount;
        state.updatedCount = res.updatedJiCount + res.updatedMetaCount;
        state.caseNumberChangedCount = res.updatedJiCount;
        state.skippedCount = res.unchangedCount;
        state.errorCount = res.failedCount;
        state.details = {
          changedCases: res.jiUpdates.slice(0, 100).map((u) => ({
            id: u.id,
            old_case_number: u.old_ji_number,
            new_case_number: u.new_ji_number,
          })),
          errors: res.errors.slice(0, 100).map((e) => ({
            rowNumber: e.rowNumber,
            ref: e.jiNumber,
            message: e.messages.join('; '),
          })),
        };
      }

      // Kesh COMPLETED holati ko'rinishidan OLDIN yangilanadi: mijoz job tugaganini ko'rib statistikani
      // so'raganda eski keshni olmasligi uchun.
      if (
        state.createdCount > 0 ||
        state.updatedCount > 0 ||
        state.caseNumberChangedCount > 0 ||
        detectedRowsTouched
      ) {
        await this.invalidateStatsSafely(entityType);
      }

      state.status = 'COMPLETED';
      state.percent = 100;
      state.phaseLabel = 'Import muvaffaqiyatli yakunlandi';
      state.finishedAt = new Date().toISOString();
      state.elapsedMs = Math.max(0, Date.now() - startMs);
      state.estimatedRemainingSec = 0;
      await this.saveState(state, true);

      await this.logJobAudit(state, payload);
      await this.sendCompletionNotification(state);
    } catch (err) {
      const errMsg =
        err instanceof Error ? err.message : 'Excel faylini import qilishda kutilmagan xatolik';
      this.logger.error(`Import job ${jobId} (${entityType}) failed: ${errMsg}`);

      this.serverErrorAlert?.notifyBackgroundError({
        source: `ImportJobsService (${entityType})`,
        error: err,
        context: {
          jobId,
          fileName: state.fileName,
          processedRows: state.processedRows,
          totalRows: state.totalRows,
        },
      });

      // Qisman commit qilingan qatorlar bo'lishi mumkin (qatorlar alohida saqlanadi): kesh FAILED
      // saqlanishidan oldin yangilanadi. Aniqlangan jinoyatlar importida natija qaytmagani uchun
      // xatoda doim yangilanadi.
      if (
        state.createdCount > 0 ||
        state.updatedCount > 0 ||
        state.caseNumberChangedCount > 0 ||
        detectedRowsTouched ||
        entityType === 'CRIMINAL_CASES' ||
        entityType === 'DETECTED_CRIMES'
      ) {
        await this.invalidateStatsSafely(entityType);
      }

      state.status = 'FAILED';
      state.phaseLabel = 'Import xatolik bilan to‘xtadi';
      state.errorMessage = errMsg;
      state.finishedAt = new Date().toISOString();
      state.elapsedMs = Math.max(0, Date.now() - startMs);
      state.estimatedRemainingSec = null;
      await this.saveState(state, true);

      await this.logJobAudit(state, payload);
      await this.sendCompletionNotification(state);
    } finally {
      if (payload.minioKey && this.minioService) {
        await this.minioService.deleteFile(payload.minioKey).catch(() => undefined);
      }
      if (filePath) {
        await fs.unlink(filePath).catch(() => undefined);
      }
    }
  }

  private async sendCompletionNotification(state: ImportJobState): Promise<void> {
    if (!state.userId) return;
    try {
      const user = await this.userRepo.findOne({ where: { id: state.userId } });
      if (!user) return;

      const meta = ENTITY_META[state.entityType];

      if (state.status === 'FAILED') {
        await this.notificationsService.notifyUser(user, {
          type: 'SYSTEM',
          priority: 'WARNING',
          title: `${meta.label}: Excel import xatosi`,
          message: `«${state.fileName}» faylini yuklashda xatolik yuz berdi: ${state.errorMessage || 'Noma’lum xatolik'}`,
          link_url: meta.linkUrl,
          metadata: {
            importJobId: state.jobId,
            entityType: state.entityType,
            status: 'FAILED',
          },
        });
        return;
      }

      const summaryParts: string[] = [`Jami ${state.totalRows} qator`];
      if (state.createdCount > 0) summaryParts.push(`${state.createdCount} ta yangi`);
      if (state.updatedCount > 0) summaryParts.push(`${state.updatedCount} ta yangilandi`);
      const detected = state.details?.detectedCrimes;
      if (detected && detected.created + detected.updated > 0)
        summaryParts.push(
          `«Aniqlangan jinoyatlar»ga ${detected.created} ta yangi, ${detected.updated} ta yangilandi`,
        );
      if (state.caseNumberChangedCount > 0)
        summaryParts.push(`${state.caseNumberChangedCount} ta ЖИ raqami o‘zgardi`);
      if (state.skippedCount > 0) summaryParts.push(`${state.skippedCount} ta o‘tkazildi`);
      if (state.errorCount > 0) summaryParts.push(`${state.errorCount} ta xato`);

      await this.notificationsService.notifyUser(user, {
        type: 'SYSTEM',
        priority: state.errorCount > 0 ? 'WARNING' : 'INFO',
        title: `${meta.label}: Excel import yakunlandi`,
        message: `«${state.fileName}» — ${summaryParts.join(', ')}.`,
        link_url: meta.linkUrl,
        metadata: {
          importJobId: state.jobId,
          entityType: state.entityType,
          totalRows: state.totalRows,
          createdCount: state.createdCount,
          updatedCount: state.updatedCount,
          caseNumberChangedCount: state.caseNumberChangedCount,
          skippedCount: state.skippedCount,
          errorCount: state.errorCount,
        },
      });
    } catch (err) {
      this.logger.warn(
        `Import notification yuborilmadi (${state.jobId}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async cleanupStaleTempFiles(): Promise<void> {
    try {
      const files = await fs.readdir(this.tempDir);
      const cutoff = Date.now() - 2 * 60 * 60 * 1000;
      for (const name of files) {
        if (!name.endsWith('.xlsx')) continue;
        const full = path.join(this.tempDir, name);
        const stat = await fs.stat(full).catch(() => null);
        if (stat && stat.mtimeMs < cutoff) {
          await fs.unlink(full).catch(() => undefined);
        }
      }
    } catch {
      // ignore temp cleanup errors
    }
  }

  private sanitizeStateForStorage(state: ImportJobState): ImportJobState {
    const copy: ImportJobState = { ...state };
    if (
      copy.details?.errorReportBase64 &&
      copy.details.errorReportBase64.length > 4 * 1024 * 1024
    ) {
      copy.details = {
        ...copy.details,
        errorReportBase64: null,
      };
    }
    return copy;
  }

  private setInMemoryState(state: ImportJobState): void {
    // Refresh insertion order for LRU eviction
    this.jobsMap.delete(state.jobId);
    this.jobsMap.set(state.jobId, state);
    if (this.jobsMap.size > this.maxInMemoryJobs) {
      const oldestKey = this.jobsMap.keys().next().value;
      if (oldestKey) {
        this.jobsMap.delete(oldestKey);
        this.lastPersistAt.delete(oldestKey);
        this.saveChains.delete(oldestKey);
      }
    }
  }

  private async saveState(state: ImportJobState, forceRedis = false): Promise<void> {
    const sanitized = this.sanitizeStateForStorage(state);
    this.setInMemoryState(sanitized);

    const now = Date.now();
    const last = this.lastPersistAt.get(state.jobId) || 0;
    if (!forceRedis && now - last < 400) {
      return;
    }
    this.lastPersistAt.set(state.jobId, now);

    // Per-job serialized write chain prevents stale progress writes from overwriting COMPLETED/FAILED
    const prev = this.saveChains.get(state.jobId) || Promise.resolve();
    const next = prev
      .catch(() => undefined)
      .then(async () => {
        await this.redisService.set(
          `${JOB_REDIS_PREFIX}${sanitized.jobId}`,
          JSON.stringify(sanitized),
          JOB_TTL_SECONDS,
        );
      });
    this.saveChains.set(state.jobId, next);
    await next;
  }

  private async loadState(jobId: string): Promise<ImportJobState | null> {
    // Prefer Redis for multi-instance consistency; fallback to in-memory cache when Redis is offline
    const fromRedisRaw = await this.redisService.get(`${JOB_REDIS_PREFIX}${jobId}`);
    if (fromRedisRaw) {
      try {
        const parsed = JSON.parse(fromRedisRaw) as ImportJobState;
        this.setInMemoryState(parsed);
        return parsed;
      } catch {
        // fallback to memory if corrupt
      }
    }

    return this.jobsMap.get(jobId) ?? null;
  }

  private async registerUserJob(authSub: string, jobId: string): Promise<void> {
    let existing = this.userJobIdsMap.get(authSub) || [];
    const raw = await this.redisService.get(`${USER_JOBS_REDIS_PREFIX}${authSub}`);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) {
          existing = parsed.filter((x): x is string => typeof x === 'string');
        }
      } catch {
        // ignore
      }
    }
    const next = [jobId, ...existing.filter((id) => id !== jobId)].slice(0, MAX_JOBS_PER_USER);
    this.userJobIdsMap.set(authSub, next);
    await this.redisService.set(
      `${USER_JOBS_REDIS_PREFIX}${authSub}`,
      JSON.stringify(next),
      JOB_TTL_SECONDS,
    );
  }
}

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { createWorker, PSM, type Worker } from 'tesseract.js';

export type OcrLang = 'eng' | 'rus';

export interface OcrOptions {
  /** Faqat shu belgilar (masalan raqamlar) */
  whitelist?: string;
  /** Bitta qator (standart) yoki blok */
  mode?: 'line' | 'block';
}

export interface OcrResult {
  text: string;
  /** 0–100 */
  confidence: number;
}

/** PDF parseri OCR'ga shu interfeys orqali murojaat qiladi (testda soxta o'quvchi beriladi) */
export interface OcrReader {
  read(image: Buffer, lang: OcrLang, options?: OcrOptions): Promise<OcrResult>;
}

const IDLE_MS = 5 * 60_000;

/** Til fayllari npm paketlaridan bitta papkaga yig'iladi (tesseract.js bitta `langPath` kutadi) */
function prepareLangDir(): string {
  const dir = path.join(os.tmpdir(), 'uvd-tessdata');
  fs.mkdirSync(dir, { recursive: true });
  for (const lang of ['eng', 'rus']) {
    const target = path.join(dir, `${lang}.traineddata.gz`);
    if (fs.existsSync(target)) continue;
    const pkg = path.dirname(require.resolve(`@tesseract.js-data/${lang}/package.json`));
    fs.copyFileSync(path.join(pkg, '4.0.0_best_int', `${lang}.traineddata.gz`), target);
  }
  return dir;
}

/**
 * Lokal OCR (tesseract.js, WebAssembly): rasm hech qayerga yuborilmaydi.
 * Har til uchun bitta worker, so'rovlar navbat bilan; 5 daqiqa ishlatilmasa xotira bo'shatiladi.
 */
@Injectable()
export class FlowOcrService implements OcrReader, OnModuleDestroy {
  private readonly logger = new Logger(FlowOcrService.name);
  private readonly workers = new Map<OcrLang, Promise<Worker>>();
  private readonly queues = new Map<OcrLang, Promise<unknown>>();
  private idleTimer: NodeJS.Timeout | null = null;

  private worker(lang: OcrLang): Promise<Worker> {
    let w = this.workers.get(lang);
    if (!w) {
      const langPath = prepareLangDir();
      w = createWorker(lang, 1, { langPath, cachePath: langPath, gzip: true }).catch(
        (err: Error) => {
          this.workers.delete(lang);
          throw err;
        },
      );
      this.workers.set(lang, w);
    }
    return w;
  }

  private touch() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => void this.shutdown(), IDLE_MS);
    this.idleTimer.unref?.();
  }

  read(image: Buffer, lang: OcrLang, options: OcrOptions = {}): Promise<OcrResult> {
    this.touch();
    const prev = this.queues.get(lang) ?? Promise.resolve();
    const job = prev
      .catch(() => undefined)
      .then(async () => {
        const worker = await this.worker(lang);
        await worker.setParameters({
          tessedit_pageseg_mode: options.mode === 'block' ? PSM.SINGLE_BLOCK : PSM.SINGLE_LINE,
          tessedit_char_whitelist: options.whitelist ?? '',
          preserve_interword_spaces: '1',
        });
        const res = await worker.recognize(image);
        return {
          text: res.data.text.replace(/\s+\n/g, '\n').trim(),
          confidence: res.data.confidence,
        };
      });
    this.queues.set(lang, job);
    return job;
  }

  async shutdown(): Promise<void> {
    const all = [...this.workers.values()];
    this.workers.clear();
    this.queues.clear();
    await Promise.all(
      all.map((p) =>
        p.then((w) => w.terminate()).catch((err: Error) => this.logger.warn(err.message)),
      ),
    );
  }

  async onModuleDestroy(): Promise<void> {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    await this.shutdown();
  }
}

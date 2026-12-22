import * as path from 'node:path';

import { BadRequestException } from '@nestjs/common';
import { memoryStorage } from 'multer';

/** `.xlsx` yuklash uchun multer sozlamalari (xotirada, bitta fayl, hajm cheklovi bilan) */
export function xlsxUploadOptions(
  maxBytes = 25 * 1024 * 1024,
  extensions: string[] = ['.xlsx'],
  rejectMessage = 'Faqat .xlsx (Excel) formatidagi fayllarni yuklash mumkin',
) {
  return {
    storage: memoryStorage(),
    limits: { fileSize: maxBytes, files: 1 },
    fileFilter: (
      _req: unknown,
      file: Express.Multer.File,
      cb: (error: Error | null, acceptFile: boolean) => void,
    ) => {
      const ext = path.extname(file.originalname || '').toLowerCase();
      if (!extensions.includes(ext)) {
        cb(new BadRequestException(rejectMessage), false);
        return;
      }
      cb(null, true);
    },
  };
}

/** XLSX — ZIP arxiv: birinchi 4 bayti `PK\x03\x04` bo'lishi shart */
export function assertValidXlsxBuffer(file?: Express.Multer.File): Buffer {
  if (!file || !file.buffer || file.buffer.length < 4) {
    throw new BadRequestException('Excel fayli yuklanmadi yoki fayl bo‘sh');
  }
  const b = file.buffer;
  if (!(b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04)) {
    throw new BadRequestException(
      'Fayl tarkibi haqiqiy .xlsx (Excel) formatiga mos kelmadi. Iltimos, faylni qayta saqlab yuklang.',
    );
  }
  return b;
}

/** Multer `originalname` ni latin1 → utf8 ga tiklash (kirill nomli fayllar uchun) */
export function decodeUploadName(name?: string): string {
  if (!name) return 'fayl.xlsx';
  try {
    const decoded = Buffer.from(name, 'latin1').toString('utf8');
    return decoded.includes('\uFFFD') ? name : decoded;
  } catch {
    return name;
  }
}

/** PDF: birinchi baytlar `%PDF-` bo'lishi shart */
export function assertValidPdfBuffer(file?: Express.Multer.File): Buffer {
  if (!file || !file.buffer || file.buffer.length < 5) {
    throw new BadRequestException('PDF fayli yuklanmadi yoki fayl bo‘sh');
  }
  if (file.buffer.subarray(0, 5).toString('latin1') !== '%PDF-') {
    throw new BadRequestException('Fayl tarkibi haqiqiy PDF formatiga mos kelmadi');
  }
  return file.buffer;
}

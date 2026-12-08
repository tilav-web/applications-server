import type * as ExcelJS from 'exceljs';

/**
 * Excel Formula Injection (CSV/XLSX injection) himoyasi:
 * `=`, `+`, `-`, `@`, `\t`, `\r` bilan boshlanuvchi foydalanuvchi satrlarini
 * apostrof (`'`) bilan zararsizlantiradi.
 */
export function sanitizeExcelValue<T>(val: T): T {
  if (typeof val !== 'string') return val;
  if (val.length === 0) return val;
  const trimmedLeading = val.replace(/^[\t\r\n ]+/, '');
  if (/^[=+\-@\t\r]/.test(val) || (trimmedLeading.length > 0 && /^[=+\-@]/.test(trimmedLeading))) {
    return `'${val}` as unknown as T;
  }
  return val;
}

/**
 * Obyekt yoki massivdagi barcha satr qiymatlarini Excel formula in'yeksiyasidan tozalaydi
 * (ExcelJS `{ formula: '...' }` obyektlarini o'zgartirmaydi).
 */
export function sanitizeExcelRow<T extends Record<string, unknown>>(row: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] = typeof v === 'string' ? sanitizeExcelValue(v) : v;
  }
  return out as T;
}

/**
 * Excel COUNTIF/SUMIF kriteria matnida wildcard (*, ?, ~) va qo'shtirnoqlarni xavfsiz escape qiladi.
 */
export function escapeExcelCriteriaLiteral(raw: string): string {
  return raw.replace(/~/g, '~~').replace(/\*/g, '~*').replace(/\?/g, '~?').replace(/"/g, '""');
}

/**
 * Barcha Excel eksportlari uchun yagona rasmiy monoxrom (oq-qora audit) stil va formatlash helperlari.
 */
export function styleExcelHeaderRow(row: ExcelJS.Row): void {
  row.height = 28;
  row.eachCell((cell) => {
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: '000000' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'F1F5F9' } };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = {
      top: { style: 'thin', color: { argb: '94A3B8' } },
      left: { style: 'thin', color: { argb: 'CBD5E1' } },
      bottom: { style: 'medium', color: { argb: '000000' } },
      right: { style: 'thin', color: { argb: 'CBD5E1' } },
    };
  });
}

export function styleExcelDataRow(row: ExcelJS.Row, wrapKeys?: string[]): void {
  row.height = 22;
  row.eachCell({ includeEmpty: true }, (cell) => {
    cell.font = { name: 'Calibri', size: 9.5, color: { argb: '000000' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF' } };
    cell.alignment = { vertical: 'middle', horizontal: 'left' };
    cell.border = {
      top: { style: 'thin', color: { argb: 'E2E8F0' } },
      left: { style: 'thin', color: { argb: 'E2E8F0' } },
      bottom: { style: 'thin', color: { argb: 'E2E8F0' } },
      right: { style: 'thin', color: { argb: 'E2E8F0' } },
    };
  });

  if (wrapKeys && wrapKeys.length > 0) {
    let maxLines = 1;
    for (const key of wrapKeys) {
      const cell = row.getCell(key);
      cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
      const text = typeof cell.value === 'string' ? cell.value : '';
      if (text.length > 0) {
        const lineCount = text
          .split('\n')
          .reduce((sum, part) => sum + Math.max(1, Math.ceil(part.length / 45)), 0);
        const estimated = Math.min(8, lineCount);
        if (estimated > maxLines) maxLines = estimated;
      }
    }
    if (maxLines > 1) {
      row.height = Math.min(130, 16 + maxLines * 14);
    }
  }
}

export function styleExcelTotalRow(row: ExcelJS.Row): void {
  row.height = 25;
  row.eachCell({ includeEmpty: true }, (cell) => {
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: '000000' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'F8FAFC' } };
    cell.border = {
      top: { style: 'thin', color: { argb: '000000' } },
      bottom: { style: 'double', color: { argb: '000000' } },
      left: { style: 'thin', color: { argb: 'CBD5E1' } },
      right: { style: 'thin', color: { argb: 'CBD5E1' } },
    };
  });
}

export function styleExcelSubTotalRow(row: ExcelJS.Row): void {
  row.height = 23;
  row.eachCell({ includeEmpty: true }, (cell) => {
    cell.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: '000000' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF' } };
    cell.border = {
      top: { style: 'thin', color: { argb: 'E2E8F0' } },
      bottom: { style: 'thin', color: { argb: 'E2E8F0' } },
      left: { style: 'thin', color: { argb: 'E2E8F0' } },
      right: { style: 'thin', color: { argb: 'E2E8F0' } },
    };
  });
}

export function applyExcelAutoFilter(ws: ExcelJS.Worksheet, headerRowNum = 1): void {
  const colCount = ws.columnCount;
  if (colCount < 1) return;
  const lastColLetter = ws.getColumn(colCount).letter;
  ws.autoFilter = {
    from: `A${headerRowNum}`,
    to: `${lastColLetter}${headerRowNum}`,
  };
}

const TASHKENT_OFFSET_MS = 5 * 60 * 60 * 1000;

/**
 * Sanani O'zbekiston standarti bo'yicha `Kun.Oy.Yil` (`DD.MM.YYYY`) formatiga keltiradi.
 */
export function formatExcelDate(value?: string | Date | null): string {
  if (!value) return '—';
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return '—';
    if (/^\d{2}\.\d{2}\.\d{4}$/.test(trimmed)) return trimmed;
    const ymdMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
    if (ymdMatch) {
      return `${ymdMatch[3]}.${ymdMatch[2]}.${ymdMatch[1]}`;
    }
  }

  const parsed = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return typeof value === 'string' ? value.trim() || '—' : '—';
  }

  const shifted = new Date(parsed.getTime() + TASHKENT_OFFSET_MS);
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = shifted.getUTCFullYear();
  return `${dd}.${mm}.${yyyy}`;
}

export function formatTransferDateTime(
  transferDate?: string | Date | null,
  transferTime?: string | null,
  fallbackCreatedAt?: string | Date | null,
): string {
  if (transferDate) {
    const datePart = formatExcelDate(transferDate);
    const timePart = transferTime ? transferTime.trim().slice(0, 5) : '';
    return timePart ? `${datePart} ${timePart}` : datePart;
  }
  if (fallbackCreatedAt) {
    const parsed =
      fallbackCreatedAt instanceof Date ? fallbackCreatedAt : new Date(fallbackCreatedAt);
    if (!Number.isNaN(parsed.getTime())) {
      const shifted = new Date(parsed.getTime() + TASHKENT_OFFSET_MS);
      const dd = String(shifted.getUTCDate()).padStart(2, '0');
      const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
      const yyyy = shifted.getUTCFullYear();
      const hh = String(shifted.getUTCHours()).padStart(2, '0');
      const min = String(shifted.getUTCMinutes()).padStart(2, '0');
      return `${dd}.${mm}.${yyyy} ${hh}:${min}`;
    }
  }
  return '—';
}

export const TRANSFER_STATUS_LABELS: Record<string, string> = {
  KUTILMOQDA: 'Kutilmoqda',
  MUVAFFAQIYATLI: 'Muvaffaqiyatli',
  BEKOR_QILINDI: 'Bekor qilindi',
  BEKOR_QILINGAN: 'Bekor qilingan',
  MUZLATILGAN: 'Muzlatilgan',
  QAYTARILGAN: 'Qaytarilgan',
};

export const DESTINATION_TYPE_LABELS: Record<string, string> = {
  CARD: 'Plastik karta',
  BANK_ACCOUNT: 'Bank hisob raqami',
  CRYPTO: 'Kripto-hamyon / Birja',
  PLATFORM: 'Onlayn platforma',
  PHONE: 'Telefon / E-hamyon',
  CASH: 'Naqd / Bankomat',
  MERCHANT: 'Savdo nuqtasi / Merchant',
  OTHER: 'Boshqa kanal',
};

export function formatTransferStatus(status?: string | null): string {
  if (!status) return 'Tugallangan';
  return TRANSFER_STATUS_LABELS[status.toUpperCase()] || status;
}

export function formatDestinationType(destType?: string | null): string {
  if (!destType) return 'Plastik karta';
  return DESTINATION_TYPE_LABELS[destType.toUpperCase()] || destType;
}

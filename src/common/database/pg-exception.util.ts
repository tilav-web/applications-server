import { BadRequestException, ConflictException, HttpException } from '@nestjs/common';
import { QueryFailedError } from 'typeorm';

export interface PgDriverErrorLike {
  code?: string;
  constraint?: string;
  table?: string;
  column?: string;
  detail?: string;
}

const TABLE_LABELS_UZ: Record<string, string> = {
  applications: 'ariza',
  transfers: 'pul o‘tkazmasi',
  citizens: 'fuqaro',
  cards: 'plastik karta',
  phones: 'telefon raqami',
  digital_identifiers: 'raqamli identifikator',
  banks: 'bank',
  payment_providers: 'to‘lov provayderi',
  districts: 'tuman',
  regions: 'viloyat',
  neighborhoods: 'mahalla',
  mahallas: 'mahalla',
  crimes: 'jinoyat moddasi',
  crime_methods: 'jinoyat usuli',
  crime_method_fields: 'jinoyat usuli maydoni',
  application_statuses: 'ariza statusi',
  awareness_statuses: 'targ‘ibot holati',
  external_systems: 'tashqi tizim',
  sources: 'murojaat manbasi',
  rejection_reasons: 'rad etish sababi',
  application_row_colors: 'qator rangi',
  occupations: 'kasb/lavozim',
  occupation_categories: 'faoliyat sohasi',
  workplaces: 'ish joyi/tashkilot',
  suspect_field_configs: 'gumonlanuvchi maydoni',
  transfer_channels: 'o‘tkazma kanali',
  document_templates: 'hujjat shabloni',
  criminal_cases: 'jinoyat ishi',
  detected_crimes: 'aniqlangan jinoyat',
  detection_sources: 'aniqlash manbasi',
  detected_crime_statuses: 'aniqlangan jinoyat holati',
  investigating_organs: 'tergov organi',
  investigators: 'tergovchi',
  auth: 'foydalanuvchi hisobi',
  users: 'foydalanuvchi',
  uploaded_files: 'yuklangan fayl',
};

export function extractPgDriverError(exception: unknown): PgDriverErrorLike | null {
  if (!exception || typeof exception !== 'object' || exception instanceof HttpException) {
    return null;
  }

  const record = exception as {
    driverError?: PgDriverErrorLike;
    code?: unknown;
    constraint?: unknown;
    table?: unknown;
    column?: unknown;
    detail?: unknown;
  };

  if (exception instanceof QueryFailedError) {
    const raw = (record.driverError ?? record) as PgDriverErrorLike;
    return typeof raw.code === 'string' ? raw : null;
  }

  if (record.driverError && typeof record.driverError.code === 'string') {
    return record.driverError;
  }

  return null;
}

/**
 * PostgreSQL `detail` satridan faqat ustun nom(lar)ini ajratib oladi.
 * Masalan: `Key (transaction_id)=(92800892) already exists.` -> `['transaction_id']`
 * PII xavfsizligi uchun qiymat qismi (`=(...)`) HECH QACHON qaytarmaydi.
 */
function extractColumnsFromDetail(detail?: string): string[] {
  if (!detail) return [];
  const match = /^Key \(([^)]+)\)=/i.exec(detail.trim());
  if (!match) return [];
  return match[1]
    .split(',')
    .map((part) => part.replace(/["\s]/g, '').toLowerCase())
    .filter(Boolean);
}

function resolveUniqueViolationMessage(pg: PgDriverErrorLike): string {
  const table = (pg.table || '').toLowerCase();
  const constraint = (pg.constraint || '').toLowerCase();
  const columns = extractColumnsFromDetail(pg.detail);
  const hasCol = (col: string) => columns.includes(col) || constraint.includes(col);

  if (table === 'transfers' && hasCol('transaction_id')) {
    return 'Ushbu tranzaksiya ID (transaction_id) bilan o‘tkazma bazada allaqachon mavjud. Iltimos, tranzaksiya ID ni tekshiring yoki bo‘sh qoldiring.';
  }
  if (table === 'applications' && (hasCol('application_number') || constraint.includes('active_number'))) {
    return 'Ushbu raqamli ariza bazada allaqachon mavjud. Iltimos, ariza raqamini tekshiring.';
  }
  if (table === 'citizens') {
    if (hasCol('passport')) return 'Ushbu pasport raqami bilan fuqaro bazada allaqachon mavjud.';
    if (hasCol('pinfl')) return 'Ushbu JSHSHIR (PINFL) bilan fuqaro bazada allaqachon mavjud.';
  }
  if (table === 'cards' && hasCol('card_number')) {
    return 'Ushbu plastik karta raqami bazada allaqachon mavjud.';
  }
  if (table === 'phones' && hasCol('phone_number')) {
    return 'Ushbu telefon raqami bazada allaqachon mavjud.';
  }
  if (table === 'digital_identifiers') {
    return 'Ushbu raqamli identifikator bazada allaqachon mavjud.';
  }
  if (table === 'criminal_cases' && hasCol('external_stat_id')) {
    return 'Ushbu hisob ID bilan jinoyat ishi bazada allaqachon mavjud.';
  }
  if (table === 'detected_crimes') {
    if (hasCol('case_number')) {
      return 'Ushbu ish raqami bilan aniqlangan jinoyat bazada allaqachon mavjud.';
    }
    if (hasCol('external_stat_id')) {
      return 'Ushbu hisob ID bilan aniqlangan jinoyat bazada allaqachon mavjud.';
    }
  }
  if (table === 'auth' && hasCol('username')) {
    return 'Ushbu login (username) allaqachon band.';
  }
  if (table === 'users' && hasCol('telegram_chat_id')) {
    return 'Ushbu Telegram hisobi boshqa foydalanuvchiga biriktirilgan.';
  }

  const entityLabel = TABLE_LABELS_UZ[table];
  if (entityLabel) {
    return `Ushbu ma’lumot bilan ${entityLabel} bazada allaqachon mavjud.`;
  }

  return 'Kiritilgan ma’lumot bazada allaqachon mavjud (dublikat cheklovi).';
}

/**
 * Servis darajasida ushlanmay qolgan, mijoz ma’lumotlari bilan bog‘liq PostgreSQL
 * xatolarini mos HTTP 4xx (`ConflictException` / `BadRequestException`) ga aylantiradi.
 *
 * Haqiqiy server/sxema nosozliklari (`23502`, `25P02`, `42P01`, `42703`, `40P01`, `57P01` va b.)
 * ataylab `null` qaytariladi — ular HTTP 500 bo‘lib qoladi va Telegram alert yuboradi.
 */
export function mapPgExceptionToHttp(
  exception: unknown,
  httpMethod?: string,
): HttpException | null {
  const pg = extractPgDriverError(exception);
  if (!pg?.code) return null;

  switch (pg.code) {
    case '23505':
      return new ConflictException(resolveUniqueViolationMessage(pg));

    case '22P02':
      return new BadRequestException('Kiritilgan ma’lumot yoki identifikator formati noto‘g‘ri.');

    case '22001':
      return new BadRequestException(
        'Kiritilgan matn ruxsat etilgan maksimal uzunlikdan oshib ketdi. Iltimos, qisqartirib qayta urinib ko‘ring.',
      );

    case '22003':
      return new BadRequestException(
        'Kiritilgan sonli qiymat ruxsat etilgan chegaradan tashqarida.',
      );

    case '22007':
    case '22008':
      return new BadRequestException('Kiritilgan sana yoki vaqt formati noto‘g‘ri.');

    case '23503': {
      const detail = (pg.detail || '').toLowerCase();
      const isDeleteConflict =
        httpMethod?.toUpperCase() === 'DELETE' || detail.includes('still referenced');
      if (isDeleteConflict) {
        return new ConflictException(
          'Ushbu yozuv boshqa ma’lumotlarga bog‘langanligi sababli o‘chirib bo‘lmaydi.',
        );
      }
      return new BadRequestException('Tanlangan bog‘liq yozuv bazada topilmadi.');
    }

    default:
      return null;
  }
}

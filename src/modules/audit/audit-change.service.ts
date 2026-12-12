import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import ExcelJS from 'exceljs';
import type { Stream } from 'stream';
import type { Response } from 'express';
import { DataSource, type EntityManager, Repository } from 'typeorm';

import { Role } from '../../common/enums/role.enum';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { getAllowedDistrictIds } from '../../common/utils/district-scope.util';
import {
  sanitizeExcelRow,
  styleExcelHeaderRow,
} from '../../common/utils/excel-style.util';
import { escapeLikePattern } from '../../common/utils/normalization.util';
import { normalizePagination } from '../../common/utils/pagination.util';
import { toTashkentYmd } from '../../common/utils/tashkent-date.util';
import { RedisService } from '../redis/redis.service';
import { User } from '../users/user.entity';
import { type RecordChangeInput, recordEntityChange } from './audit-change.helper';
import { EntityChangeLog } from './entity-change-log.entity';

export interface EntityChangeQuery {
  page?: number | string;
  limit?: number | string;
  entity_type?: string;
  entity_id?: string;
  user_id?: string;
  username?: string;
  action?: string;
  request_id?: string;
  source?: string;
  date_from?: string;
  date_to?: string;
}

/** Yozuv sahifasidagi «Tarix» ko'ra oladigan entity turlari va ularning tuman ustunlari. */
const HISTORY_SCOPE: Record<string, { table: string; districtCols: string[] }> = {
  application: { table: 'applications', districtCols: ['district_id'] },
  criminal_case: { table: 'criminal_cases', districtCols: ['district_id', 'cyber_district_id'] },
  detected_crime: { table: 'detected_crimes', districtCols: ['district_id', 'cyber_district_id'] },
  citizen: { table: 'citizens', districtCols: ['district_id'] },
};

/** Excel eksport chegarasi (maydon qatorlari soni) */
export const CHANGES_EXPORT_MAX_ROWS = 50_000;
const EXPORT_PAGE = 2000;
const EXPORT_LOCK_TTL_SECONDS = 300;
/** ms aniqligidagi created_at (JS Date bilan keyset solishtirish uchun) */
const CREATED_MS_EXPR = "date_trunc('milliseconds', c.created_at)";

/** entity_type -> o'zbekcha bo'lim nomi (Excel va hisobotlar uchun) */
export const ENTITY_TYPE_LABELS_UZ: Record<string, string> = {
  application: 'Ariza',
  citizen: 'Fuqaro',
  criminal_case: 'Jinoyat ishi',
  detected_crime: 'Aniqlangan jinoyat',
  card: 'Plastik karta',
  transfer: 'O‘tkazma',
  application_damage: 'Zarar',
  user: 'Hodim',
  auth: 'Hisob (login/rol)',
  application_status: 'Ariza statusi',
  awareness_status: 'Xabardorlik statusi',
  rejection_reason: 'Rad etish sababi',
  application_source: 'Ariza manbasi',
  application_row_color: 'Qator rangi',
  crime: 'Jinoyat moddasi',
  crime_method: 'Jinoyat usuli',
  district: 'Tuman',
  region: 'Viloyat',
  neighborhood: 'Mahalla',
  occupation_category: 'Kasb toifasi',
  occupation: 'Kasb',
  workplace: 'Ish joyi',
  bank: 'Bank',
  payment_provider: 'To‘lov provayderi',
  merchant: 'Savdo nuqtasi',
  payment_terminal: 'To‘lov terminali',
  transfer_channel: 'O‘tkazma kanali',
  external_system: 'Tashqi tizim',
  detected_crime_status: 'Aniqlangan jinoyat statusi',
  detection_source: 'Aniqlash manbasi',
  investigating_organ: 'Tergov organi',
  investigator: 'Tergovchi',
  extension: 'Kengaytma',
  document_template: 'Hujjat shabloni',
};

export function formatTashkentDateTime(d: Date | string | null | undefined): string {
  if (!d) return '—';
  const date = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(date.getTime())) return '—';
  const shifted = new Date(date.getTime() + 5 * 3600_000);
  const [y, m, day] = toTashkentYmd(date).split('-');
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0');
  return `${day}.${m}.${y} ${hh}:${mm}`;
}

function cellValue(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  try {
    return JSON.stringify(v);
  } catch {
    return '';
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class AuditChangeService {
  constructor(
    @InjectRepository(EntityChangeLog)
    private readonly changeRepo: Repository<EntityChangeLog>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @Optional()
    private readonly redisService?: RedisService,
  ) {}

  /** Qo'lda (QueryBuilder/raw yo'llar uchun) o'zgarish yozish — `manager` biznes tranzaksiyasi. */
  record(manager: EntityManager, input: RecordChangeInput | RecordChangeInput[]): Promise<void> {
    return recordEntityChange(manager, input);
  }

  private buildQuery(q: EntityChangeQuery) {
    const qb = this.changeRepo.createQueryBuilder('c').orderBy('c.created_at', 'DESC');
    if (q.entity_type?.trim()) {
      qb.andWhere('c.entity_type = :entityType', { entityType: q.entity_type.trim() });
    }
    if (q.entity_id?.trim()) {
      qb.andWhere('c.entity_id = :entityId', { entityId: q.entity_id.trim() });
    }
    if (q.user_id?.trim()) {
      qb.andWhere('c.user_id = :userId', { userId: q.user_id.trim() });
    }
    if (q.username?.trim()) {
      qb.andWhere('c.username ILIKE :username', {
        username: `%${escapeLikePattern(q.username.trim())}%`,
      });
    }
    if (q.action?.trim()) {
      qb.andWhere('c.action = :action', { action: q.action.trim().toUpperCase() });
    }
    if (q.request_id?.trim()) {
      qb.andWhere('c.request_id = :requestId', { requestId: q.request_id.trim() });
    }
    if (q.source?.trim()) {
      qb.andWhere('c.source = :source', { source: q.source.trim().toUpperCase() });
    }
    if (q.date_from?.trim()) {
      const d = new Date(q.date_from.trim());
      if (!Number.isNaN(d.getTime())) qb.andWhere('c.created_at >= :dateFrom', { dateFrom: d });
    }
    if (q.date_to?.trim()) {
      const d = new Date(q.date_to.trim());
      if (!Number.isNaN(d.getTime())) qb.andWhere('c.created_at <= :dateTo', { dateTo: d });
    }
    return qb;
  }

  private async paged(q: EntityChangeQuery, defaultLimit: number) {
    const { page, limit } = normalizePagination(q.page, q.limit, defaultLimit, 100);
    const qb = this.buildQuery(q).skip((page - 1) * limit).take(limit);
    const [items, total] = await qb.getManyAndCount();
    const totalPages = Math.ceil(total / limit) || 1;
    return {
      items,
      meta: {
        total,
        page,
        limit,
        totalPages,
        hasNextPage: page < totalPages,
        hasPreviousPage: page > 1,
      },
    };
  }

  /**
   * GET /audit/changes
   * - entity_type + entity_id berilsa: yozuv tarixi — foydalanuvchining shu yozuvga kirish huquqi tekshiriladi
   *   (tuman doirasidagi rollar faqat o'z tumanlaridagi yozuvlar tarixini ko'radi);
   * - aks holda global ro'yxat — faqat SUPER_ADMIN.
   */
  async getChanges(q: EntityChangeQuery, currentUser: JwtAccessPayload) {
    const entityType = q.entity_type?.trim();
    const entityId = q.entity_id?.trim();

    if (entityType && entityId) {
      await this.assertCanViewHistory(entityType, entityId, currentUser);
      // Yozuv tarixida boshqa filtrlar kerak emas (xavfsizlik uchun faqat shu yozuv)
      return this.paged(
        { page: q.page, limit: q.limit, entity_type: entityType, entity_id: entityId },
        20,
      );
    }

    this.assertGlobalAccess(currentUser);
    return this.paged(q, 25);
  }

  /**
   * Global ro'yxat va eksport: SUPER_ADMIN va ADMIN. ADMIN tuman bilan cheklanmagan rol
   * (isDistrictScopedRole = false), shuning uchun u ham hamma yozuvlarni ko'radi.
   */
  private assertGlobalAccess(currentUser: JwtAccessPayload): void {
    if (currentUser.role !== Role.SUPER_ADMIN && currentUser.role !== Role.ADMIN) {
      throw new ForbiddenException(
        'Barcha o‘zgarishlar ro‘yxatini faqat Super Admin yoki Admin ko‘ra oladi (entity_type va entity_id kerak)',
      );
    }
  }

  /**
   * O'zgarishlarni Excel ga eksport qiladi (maydon bo'yicha 1 qator, ~50k qator chegarasi).
   * Oqim (stream) rejimida to'g'ridan-to'g'ri javobga yoziladi; sahifalash keyset (created_at, id) bilan;
   * foydalanuvchiga bir vaqtda 1 ta eksport (Redis setNx qulf, ~5 daqiqa TTL).
   * Sarlavhalar oqim boshlanishidan oldin ketadi, shuning uchun qisqartirish COUNT bilan oldindan aniqlanadi.
   */
  async exportChangesToExcel(
    q: EntityChangeQuery,
    currentUser: JwtAccessPayload,
    res: Response,
  ): Promise<void> {
    this.assertGlobalAccess(currentUser);

    const lockKey = `audit:changes_export:${currentUser.sub}`;
    const useLock = Boolean(this.redisService?.getClient?.());
    if (useLock) {
      const acquired = await this.redisService!.setNx(lockKey, '1', EXPORT_LOCK_TTL_SECONDS);
      if (!acquired) {
        throw new HttpException(
          'Sizning avvalgi eksportingiz hali tugamagan. Iltimos, bir oz kutib qayta urinib ko‘ring.',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }

    try {
      // Maydon qatorlari soni: har bir yozuv uchun kamida 1 qator
      const countRow = (await this.buildQuery(q)
        .orderBy()
        .select(
          "COALESCE(SUM(GREATEST((SELECT COUNT(*) FROM jsonb_object_keys(COALESCE(c.changes, '{}'::jsonb))), 1)), 0)",
          'total',
        )
        .getRawOne()) as { total?: string | number } | undefined;
      const totalRows = Number(countRow?.total ?? 0);
      const truncated = totalRows > CHANGES_EXPORT_MAX_ROWS;
      const expected = Math.min(totalRows, CHANGES_EXPORT_MAX_ROWS);

      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="ozgarishlar_${toTashkentYmd(new Date())}.xlsx"`,
      );
      res.setHeader('X-Export-Truncated', truncated ? 'true' : 'false');
      res.setHeader('X-Export-Rows', String(expected));
      res.setHeader(
        'Access-Control-Expose-Headers',
        'X-Export-Truncated, X-Export-Rows, Content-Disposition',
      );

      const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
        stream: res as unknown as Stream,
        useStyles: true,
        useSharedStrings: false,
      });
      workbook.creator = 'E-cyber';
      const sheet = workbook.addWorksheet('O‘zgarishlar', {
        views: [{ state: 'frozen', ySplit: 1 }],
      });
      const columns = [
        { header: 'Sana', key: 'date', width: 18 },
        { header: 'Xodim', key: 'user', width: 18 },
        { header: 'Rol', key: 'role', width: 14 },
        { header: 'Bo‘lim', key: 'section', width: 20 },
        { header: 'Yozuv', key: 'record', width: 26 },
        { header: 'Harakat', key: 'action', width: 14 },
        { header: 'Maydon', key: 'field', width: 24 },
        { header: 'Eski qiymat', key: 'old', width: 32 },
        { header: 'Yangi qiymat', key: 'new', width: 32 },
        { header: 'Manba', key: 'source', width: 12 },
        { header: 'So‘rov ID', key: 'request_id', width: 38 },
      ];
      sheet.columns = columns.map(({ key, width }) => ({ key, width }));
      const headerRow = sheet.addRow(columns.map((c) => c.header));
      styleExcelHeaderRow(headerRow);
      headerRow.commit();

      let written = 0;
      let cursor: { ts: Date; id: string } | null = null;
      outer: for (;;) {
        const qb = this.buildQuery(q)
          .orderBy(CREATED_MS_EXPR, 'DESC')
          .addOrderBy('c.id', 'DESC')
          .limit(EXPORT_PAGE);
        if (cursor) {
          qb.andWhere(`(${CREATED_MS_EXPR}, c.id) < (:curTs, :curId)`, {
            curTs: cursor.ts,
            curId: cursor.id,
          });
        }
        const batch = await qb.getMany();
        if (batch.length === 0) break;
        const last = batch[batch.length - 1];
        cursor = { ts: new Date(last.created_at), id: last.id };
        for (const c of batch) {
          const base = {
            date: formatTashkentDateTime(c.created_at),
            user: c.username || 'Tizim',
            role: c.role || '',
            section: ENTITY_TYPE_LABELS_UZ[c.entity_type] ?? c.entity_type,
            record: c.summary || c.entity_id,
            action: c.action,
            source: c.source,
            request_id: c.request_id || '',
          };
          const fields = c.changes ? Object.entries(c.changes) : [];
          const lines =
            fields.length > 0
              ? fields.map(([f, v]) => ({ field: f, old: cellValue(v.old), new: cellValue(v.new) }))
              : [{ field: '', old: '', new: '' }];
          for (const l of lines) {
            if (written >= CHANGES_EXPORT_MAX_ROWS) break outer;
            sheet.addRow(sanitizeExcelRow({ ...base, ...l })).commit();
            written++;
          }
        }
        if (batch.length < EXPORT_PAGE) break;
      }

      sheet.commit();
      await workbook.commit();
    } finally {
      if (useLock) {
        await this.redisService!.del(lockKey).catch(() => undefined);
      }
    }
  }

  private async assertCanViewHistory(
    entityType: string,
    entityId: string,
    currentUser: JwtAccessPayload,
  ): Promise<void> {
    if (currentUser.role === Role.SUPER_ADMIN) return;

    const scope = HISTORY_SCOPE[entityType];
    if (!scope) {
      throw new ForbiddenException('Ushbu turdagi yozuv tarixini ko‘rishga ruxsat yo‘q');
    }
    if (!UUID_RE.test(entityId)) {
      throw new BadRequestException('entity_id noto‘g‘ri formatda');
    }

    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    if (allowedDistrictIds === null) return; // cheklanmagan rollar yozuvni ko'ra oladi

    const cols = scope.districtCols.map((c) => `"${c}"`).join(', ');
    const rows = (await this.dataSource.query(
      `SELECT ${cols} FROM "${scope.table}" WHERE id = $1 LIMIT 1`,
      [entityId],
    )) as Array<Record<string, string | null>>;
    if (!rows || rows.length === 0) {
      throw new NotFoundException('Yozuv topilmadi');
    }
    const row = rows[0];
    let hasAccess = scope.districtCols.some((c) => {
      const v = row[c];
      return Boolean(v) && allowedDistrictIds.includes(v as string);
    });

    if (!hasAccess && entityType === 'citizen' && allowedDistrictIds.length > 0) {
      const apps = (await this.dataSource.query(
        `SELECT 1 FROM "applications" WHERE citizen_id = $1 AND is_deleted = false AND district_id = ANY($2::uuid[]) LIMIT 1`,
        [entityId, allowedDistrictIds],
      )) as unknown[];
      hasAccess = Array.isArray(apps) && apps.length > 0;
    }

    if (!hasAccess) {
      // «topilmadi» va «tumaningiz emas» bir xil javob (mavjudlikni oshkor qilmaslik)
      throw new NotFoundException('Yozuv topilmadi');
    }
  }
}

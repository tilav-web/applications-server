import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash, randomUUID } from 'crypto';
import type { Request } from 'express';
import { type EntityManager, In, Repository } from 'typeorm';

import { Role } from '../../common/enums/role.enum';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { escapeLikePattern } from '../../common/utils/normalization.util';
import { toTashkentYmd } from '../../common/utils/tashkent-date.util';
import {
  createSignedFileAccessQuery,
  fetchSafeOnlyOfficeFile,
  getOnlyOfficeJwtSecret,
  signOnlyOfficeJwt,
  verifyOnlyOfficeCallbackRequest,
  verifySignedFileAccessQuery,
} from '../applications/documents/utils/onlyoffice-security.util';
import { AuditService } from '../audit/audit.service';
import { MinioService } from '../minio/minio.service';
import { User } from '../users/user.entity';
import {
  CreateRegionalSummaryDto,
  ListRegionalSummariesQueryDto,
  UpdateRegionalSummaryDto,
} from './dto/regional-summary.dto';
import { RegionalSummary } from './regional-summary.entity';
import { RegionalSummaryVersion } from './regional-summary-version.entity';

export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const MAX_SUMMARY_FILE_BYTES = 25 * 1024 * 1024;

const ALLOWED_UPLOAD_MIMES = new Set([
  DOCX_MIME,
  'application/octet-stream',
  'application/zip',
  'application/x-zip-compressed',
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Audit yozuvi uchun so'rov konteksti (controllerdan uzatiladi) */
export interface SummaryAuditCtx {
  method: string;
  path: string;
  ip?: string | null;
  user_agent?: string | null;
}

export interface RegionalSummaryListItem {
  id: string;
  title: string;
  summary_date: string;
  current_version: number;
  file_name: string;
  size: number;
  created_by_id: string | null;
  uploader_name: string | null;
  uploader_district: string | null;
  created_at: Date;
  updated_at: Date;
}

interface ActorInfo {
  /** `users.id` (null bo'lishi mumkin: users qatori yo'q akkaunt) */
  userId: string | null;
  isAdmin: boolean;
  payload: JwtAccessPayload;
}

export function isRegionalSummaryAdmin(role: Role | string | undefined | null): boolean {
  return role === Role.SUPER_ADMIN || role === Role.ADMIN;
}

function sha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function isValidYmd(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = Date.parse(`${s}T00:00:00.000Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === s;
}

/** multer fayl nomini latin1 deb o'qiydi: UTF-8 nomni tiklaymiz */
function decodeUploadName(name: string): string {
  let hasHigh = false;
  for (let i = 0; i < name.length; i++) {
    const c = name.charCodeAt(i);
    if (c > 0xff) return name; // allaqachon to'g'ri Unicode
    if (c >= 0xc0) hasHigh = true;
  }
  if (!hasHigh) return name;
  const fixed = Buffer.from(name, 'latin1').toString('utf8');
  return fixed.includes(String.fromCharCode(0xfffd)) ? name : fixed;
}

function userDisplayName(u: Pick<User, 'first_name' | 'last_name'> | null | undefined): string {
  return `${u?.last_name || ''} ${u?.first_name || ''}`.trim();
}

@Injectable()
export class RegionalSummariesService {
  private readonly logger = new Logger(RegionalSummariesService.name);

  constructor(
    @InjectRepository(RegionalSummary)
    private readonly summaryRepo: Repository<RegionalSummary>,
    @InjectRepository(RegionalSummaryVersion)
    private readonly versionRepo: Repository<RegionalSummaryVersion>,
    @InjectRepository(User)
    private readonly usersRepo: Repository<User>,
    private readonly minioService: MinioService,
    private readonly configService: ConfigService,
    private readonly auditService: AuditService,
  ) {}

  // ───────────────────────── yordamchilar ─────────────────────────

  private async resolveActor(user: JwtAccessPayload): Promise<ActorInfo> {
    const dbUser = user.sub
      ? await this.usersRepo.findOne({ where: { auth_id: user.sub }, select: { id: true } })
      : null;
    return {
      userId: dbUser?.id ?? null,
      isAdmin: isRegionalSummaryAdmin(user.role),
      payload: user,
    };
  }

  /** Egasi yoki admin bo'lmasa 404 (ID bilinmasligi uchun 403 emas) */
  private async loadAccessible(
    id: string,
    user: JwtAccessPayload,
  ): Promise<{ summary: RegionalSummary; actor: ActorInfo }> {
    const actor = await this.resolveActor(user);
    const summary = await this.summaryRepo.findOne({ where: { id } });
    if (!summary) throw new NotFoundException('Svodka topilmadi');
    if (!actor.isAdmin && (!actor.userId || summary.created_by_id !== actor.userId)) {
      throw new NotFoundException('Svodka topilmadi');
    }
    return { summary, actor };
  }

  private audit(
    user: JwtAccessPayload | null,
    ctx: SummaryAuditCtx,
    entry: {
      action: string;
      entity_id: string;
      summary: string;
      details?: Record<string, unknown> | null;
      username?: string | null;
      role?: string | null;
      user_id?: string | null;
    },
  ): Promise<void> {
    return this.auditService.log({
      user_id: entry.user_id !== undefined ? entry.user_id : (user?.sub ?? null),
      username: entry.username !== undefined ? entry.username : (user?.username ?? null),
      role: entry.role !== undefined ? entry.role : (user?.role ?? null),
      action: entry.action,
      entity_type: 'regional_summary',
      entity_id: entry.entity_id,
      summary: entry.summary,
      details: entry.details ?? null,
      method: ctx.method,
      path: ctx.path,
      ip: ctx.ip ?? null,
      user_agent: ctx.user_agent ?? null,
      status_code: 200,
      is_success: true,
      severity: 'INFO',
      duration_ms: 0,
    });
  }

  private assertValidDocx(
    file: Express.Multer.File | undefined,
  ): asserts file is Express.Multer.File {
    if (!file) throw new BadRequestException('Word fayli tanlanmadi');
    const name = decodeUploadName(file.originalname || '');
    if (!name.toLowerCase().endsWith('.docx')) {
      throw new BadRequestException('Faqat .docx formatidagi Word fayllari ruxsat etiladi');
    }
    if (file.mimetype && !ALLOWED_UPLOAD_MIMES.has(file.mimetype.toLowerCase())) {
      throw new BadRequestException('Fayl turi (MIME) .docx ga mos kelmaydi');
    }
    const buf = file.buffer;
    if (!buf || buf.length < 4) {
      throw new BadRequestException('Yuklangan fayl bo‘sh yoki yaroqsiz');
    }
    if (buf.length > MAX_SUMMARY_FILE_BYTES) {
      throw new BadRequestException('Fayl hajmi 25 MB dan oshmasligi kerak');
    }
    if (!(buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04)) {
      throw new BadRequestException('.docx fayl tuzilmasi (ZIP/PK imzosi) yaroqsiz');
    }
  }

  private buildKey(summaryId: string, version: number): string {
    return `regional-summaries/${summaryId}/v${version}-${Date.now()}.docx`;
  }

  private newDocKey(): string {
    return `rs_${randomUUID().slice(0, 8)}_${Date.now()}`;
  }

  // ───────────────────────── ro'yxat / detal ─────────────────────────

  async list(
    user: JwtAccessPayload,
    query: ListRegionalSummariesQueryDto,
  ): Promise<{
    data: RegionalSummaryListItem[];
    meta: { total: number; page: number; limit: number; total_pages: number };
  }> {
    const actor = await this.resolveActor(user);
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));

    const qb = this.summaryRepo.createQueryBuilder('s').leftJoin('s.created_by', 'u');

    if (!actor.isAdmin) {
      if (!actor.userId) {
        return { data: [], meta: { total: 0, page, limit, total_pages: 1 } };
      }
      qb.andWhere('s.created_by_id = :me', { me: actor.userId });
    } else if (query.uploader_id) {
      qb.andWhere('s.created_by_id = :uploader', { uploader: query.uploader_id });
    }

    const search = query.search?.trim();
    if (search) {
      qb.andWhere("s.title ILIKE :q ESCAPE '\\'", { q: `%${escapeLikePattern(search)}%` });
    }
    if (query.date_from && isValidYmd(query.date_from)) {
      qb.andWhere('s.summary_date >= :dateFrom', { dateFrom: query.date_from });
    }
    if (query.date_to && isValidYmd(query.date_to)) {
      qb.andWhere('s.summary_date <= :dateTo', { dateTo: query.date_to });
    }

    const total = await qb.clone().getCount();

    const rows = await qb
      .select([
        's.id AS id',
        's.title AS title',
        's.summary_date AS summary_date',
        's.current_version AS current_version',
        's.file_name AS file_name',
        's.size AS size',
        's.created_by_id AS created_by_id',
        's.created_at AS created_at',
        's.updated_at AS updated_at',
        'u.first_name AS first_name',
        'u.last_name AS last_name',
      ])
      .addSelect(
        `(SELECT string_agg(d.name, ', ' ORDER BY d.name)
            FROM user_assigned_districts uad
            JOIN districts d ON d.id = uad.district_id
           WHERE uad.user_id = u.id)`,
        'uploader_district',
      )
      .orderBy('s.summary_date', 'DESC')
      .addOrderBy('s.created_at', 'DESC')
      .offset((page - 1) * limit)
      .limit(limit)
      .getRawMany<{
        id: string;
        title: string;
        summary_date: string;
        current_version: number | string;
        file_name: string;
        size: number | string;
        created_by_id: string | null;
        created_at: Date;
        updated_at: Date;
        first_name: string | null;
        last_name: string | null;
        uploader_district: string | null;
      }>();

    const data: RegionalSummaryListItem[] = rows.map((r) => ({
      id: r.id,
      title: r.title,
      summary_date: String(r.summary_date).slice(0, 10),
      current_version: Number(r.current_version),
      file_name: r.file_name,
      size: Number(r.size),
      created_by_id: r.created_by_id,
      uploader_name: userDisplayName(r) || null,
      uploader_district: r.uploader_district || null,
      created_at: r.created_at,
      updated_at: r.updated_at,
    }));

    return {
      data,
      meta: { total, page, limit, total_pages: Math.max(1, Math.ceil(total / limit)) },
    };
  }

  /** Admin filtri uchun: kamida bitta svodka yuklagan xodimlar */
  async listUploaders(user: JwtAccessPayload): Promise<Array<{ id: string; name: string }>> {
    if (!isRegionalSummaryAdmin(user.role)) return [];
    const rows = await this.summaryRepo
      .createQueryBuilder('s')
      .innerJoin('s.created_by', 'u')
      // `.distinct(true)`, not 'DISTINCT u.id': TypeORM reorders selections, which put DISTINCT
      // mid-list and produced invalid SQL in production.
      .select('u.id', 'id')
      .addSelect('u.first_name', 'first_name')
      .addSelect('u.last_name', 'last_name')
      .distinct(true)
      .getRawMany<{ id: string; first_name: string | null; last_name: string | null }>();
    return rows
      .map((r) => ({ id: r.id, name: userDisplayName(r) || 'Noma’lum xodim' }))
      .sort((a, b) => a.name.localeCompare(b.name, 'uz'));
  }

  async getOne(id: string, user: JwtAccessPayload) {
    const { summary } = await this.loadAccessible(id, user);
    const creator = summary.created_by_id
      ? await this.usersRepo.findOne({
          where: { id: summary.created_by_id },
          select: { id: true, first_name: true, last_name: true },
        })
      : null;
    return {
      id: summary.id,
      title: summary.title,
      summary_date: summary.summary_date,
      current_version: summary.current_version,
      file_name: summary.file_name,
      size: summary.size,
      created_by_id: summary.created_by_id,
      uploader_name: userDisplayName(creator) || null,
      created_at: summary.created_at,
      updated_at: summary.updated_at,
    };
  }

  // ───────────────────────── yaratish / tahrirlash / o'chirish ─────────────────────────

  async create(
    file: Express.Multer.File | undefined,
    dto: CreateRegionalSummaryDto,
    user: JwtAccessPayload,
  ) {
    this.assertValidDocx(file);
    const actor = await this.resolveActor(user);
    if (!actor.userId && !actor.isAdmin) {
      throw new ForbiddenException('Foydalanuvchi profili topilmadi');
    }

    const originalName = decodeUploadName(file.originalname)
      .replace(/[\r\n\\/]/g, '_')
      .trim();
    const baseName = originalName.replace(/\.docx$/i, '') || 'svodka';
    const title = dto.title?.trim() || baseName.slice(0, 255);
    if (title.length > 255) throw new BadRequestException('Sarlavha 255 belgidan oshmasligi kerak');

    const summaryDate = dto.summary_date?.trim() || toTashkentYmd(new Date());
    if (!isValidYmd(summaryDate)) {
      throw new BadRequestException('Svodka sanasi noto‘g‘ri');
    }

    const id = randomUUID();
    const fileKey = this.buildKey(id, 1);
    await this.minioService.uploadBuffer(file.buffer, fileKey, DOCX_MIME, originalName);

    try {
      return await this.summaryRepo.manager.transaction(async (em: EntityManager) => {
        const summary = em.create(RegionalSummary, {
          id,
          title,
          summary_date: summaryDate,
          current_version: 1,
          file_name: originalName.slice(0, 255),
          size: file.buffer.length,
          doc_key: this.newDocKey(),
          created_by_id: actor.userId,
        });
        await em.save(summary);
        await em.save(
          em.create(RegionalSummaryVersion, {
            summary_id: id,
            version: 1,
            file_key: fileKey,
            size: file.buffer.length,
            content_sha256: sha256Hex(file.buffer),
            source: 'upload',
            edited_by_id: actor.userId,
          }),
        );
        return summary;
      });
    } catch (err) {
      // DB yozilmadi: yetim faylni tozalaymiz (hech qanday yozuv unga havola qilmaydi)
      await this.minioService.deleteFile(fileKey).catch(() => undefined);
      throw err;
    }
  }

  async update(id: string, dto: UpdateRegionalSummaryDto, user: JwtAccessPayload) {
    const { summary } = await this.loadAccessible(id, user);

    if (dto.title !== undefined) {
      const title = dto.title.trim();
      if (!title) throw new BadRequestException('Sarlavha bo‘sh bo‘lishi mumkin emas');
      summary.title = title;
    }
    if (dto.summary_date !== undefined) {
      if (!isValidYmd(dto.summary_date)) throw new BadRequestException('Svodka sanasi noto‘g‘ri');
      summary.summary_date = dto.summary_date;
    }
    return this.summaryRepo.save(summary);
  }

  /** Soft delete: MinIO fayllari saqlanadi */
  async remove(id: string, user: JwtAccessPayload): Promise<{ success: true }> {
    const { summary } = await this.loadAccessible(id, user);
    await this.summaryRepo.softRemove(summary);
    return { success: true };
  }

  // ───────────────────────── ONLYOFFICE ─────────────────────────

  async getEditorConfig(id: string, user: JwtAccessPayload, ctx: SummaryAuditCtx) {
    const { summary, actor } = await this.loadAccessible(id, user);

    const internalHost =
      this.configService.get<string>('ONLYOFFICE_SERVER_INTERNAL_HOST') || 'uvd_app_server:3000';
    const secret = getOnlyOfficeJwtSecret(this.configService);
    const signedQuery = createSignedFileAccessQuery('rsum', summary.id, secret, 3600);

    const fileUrl = `http://${internalHost}/regional-summaries/${summary.id}/file?${signedQuery}`;
    const callbackUrl = `http://${internalHost}/regional-summaries/${summary.id}/callback`;

    const dbUser = actor.userId
      ? await this.usersRepo.findOne({
          where: { id: actor.userId },
          select: { id: true, first_name: true, last_name: true },
        })
      : null;
    const userName = userDisplayName(dbUser) || user.username || 'Xodim';

    const docKey =
      summary.doc_key || `rs_${summary.id.slice(0, 8)}_${summary.updated_at.getTime()}`;
    const fileName = summary.file_name.toLowerCase().endsWith('.docx')
      ? summary.file_name
      : `${summary.title}.docx`;

    // Egasi yoki admin bo'lgan har kim tahrirlashi mumkin (loadAccessible ruxsatni tekshirgan)
    const payload = {
      documentType: 'word',
      document: {
        fileType: 'docx',
        key: docKey,
        title: fileName,
        url: fileUrl,
        permissions: {
          comment: true,
          copy: true,
          download: true,
          edit: true,
          fillForms: true,
          modifyContentControl: true,
          modifyFilter: true,
          print: true,
          review: true,
          chat: false,
        },
      },
      editorConfig: {
        callbackUrl,
        // callbackda `users[]` shu id bilan keladi
        user: { id: String(actor.userId || user.sub), name: userName },
        mode: 'edit',
        lang: 'ru',
        coEditing: { mode: 'fast', change: true },
        customization: {
          uiTheme: 'theme-classic-light',
          autosave: true,
          forcesave: true,
          chat: false,
          comments: true,
          help: false,
          toolbarNoTabs: false,
          compactHeader: false,
          feedback: false,
        },
      },
    };

    const token = signOnlyOfficeJwt(payload, secret);

    await this.audit(user, ctx, {
      action: 'REGIONAL_SUMMARY_OPEN_EDITOR',
      entity_id: summary.id,
      summary: `Viloyat svodkasini tahrirlovchida ochdi: ${summary.title} (v${summary.current_version})`,
      details: { version: summary.current_version },
    });

    return { ...payload, token, summaryId: summary.id, title: summary.title };
  }

  verifySignedFileAccess(id: string, exp?: string, sig?: string): boolean {
    const secret = getOnlyOfficeJwtSecret(this.configService);
    return verifySignedFileAccessQuery('rsum', id, exp, sig, secret);
  }

  /** `users` / `actions[].userid` ichidagi id larni xodimlarga aylantiradi */
  private async resolveEditors(ids: string[]): Promise<User[]> {
    const unique = [...new Set(ids.filter((v) => UUID_RE.test(v)))];
    if (unique.length === 0) return [];
    const found = await this.usersRepo.find({
      where: [{ id: In(unique) }, { auth_id: In(unique) }],
      relations: { auth: true },
    });
    // Tartibni OnlyOffice yuborgan tartibda saqlaymiz
    const rank = (u: User): number => {
      const i = unique.indexOf(u.id);
      return i >= 0 ? i : unique.indexOf(u.auth_id);
    };
    return [...found].sort((a, b) => rank(a) - rank(b));
  }

  async handleCallback(
    id: string,
    body: Record<string, unknown>,
    req: Request,
    ctx: SummaryAuditCtx,
  ): Promise<{ error: number }> {
    const secret = getOnlyOfficeJwtSecret(this.configService);
    const payload = verifyOnlyOfficeCallbackRequest(req, body, secret);

    const status = payload?.status;
    if (status !== 2 && status !== 6) return { error: 0 };

    const downloadUrl = typeof payload.url === 'string' ? payload.url : '';
    const callbackKey = typeof payload.key === 'string' ? payload.key : '';
    if (!downloadUrl) {
      this.logger.warn(`Svodka callback (${id}): status ${String(status)}, URL yo'q`);
      return { error: 0 };
    }

    try {
      const summary = await this.summaryRepo.findOne({ where: { id } });
      if (!summary) {
        this.logger.warn(`Svodka callback: ${id} topilmadi yoki o'chirilgan`);
        return { error: 0 };
      }
      if (!summary.doc_key || callbackKey !== summary.doc_key) {
        this.logger.warn(`Svodka callback key mos kelmadi (${id})`);
        return { error: 1 };
      }

      const internalBaseUrl =
        this.configService.get<string>('ONLYOFFICE_INTERNAL_URL') || 'http://uvd_app_onlyoffice';
      const buffer = await fetchSafeOnlyOfficeFile(downloadUrl, internalBaseUrl);
      if (buffer.length < 4 || !(buffer[0] === 0x50 && buffer[1] === 0x4b)) {
        this.logger.warn(`Svodka callback (${id}): olingan fayl yaroqsiz (ZIP emas)`);
        return { error: 1 };
      }

      // Tahrirlovchi(lar): OnlyOffice `users` (oxirgisi — oxirgi tahrir qilgan) va `actions`
      const rawUsers = Array.isArray(payload.users) ? (payload.users as unknown[]) : [];
      const rawActions = Array.isArray(payload.actions) ? (payload.actions as unknown[]) : [];
      const ids = [
        ...rawUsers.filter((v): v is string => typeof v === 'string'),
        ...rawActions
          .map((a) => (a && typeof a === 'object' ? (a as { userid?: unknown }).userid : null))
          .filter((v): v is string => typeof v === 'string'),
      ];
      const editors = await this.resolveEditors(ids);
      const lastUserId = [...rawUsers].reverse().find((v): v is string => typeof v === 'string');
      const lastEditor =
        editors.find((e) => e.id === lastUserId || e.auth_id === lastUserId) ??
        editors[editors.length - 1] ??
        null;

      const saved = await this.summaryRepo.manager.transaction(async (em: EntityManager) => {
        const locked = await em.findOne(RegionalSummary, {
          where: { id },
          lock: { mode: 'pessimistic_write' },
        });
        if (!locked) return null;
        if (!locked.doc_key || locked.doc_key !== callbackKey) return 'mismatch' as const;

        // Forcesave (Ctrl+S) followed by close sends the same content twice: keep one version.
        const contentSha = sha256Hex(buffer);
        const latest = await em.findOne(RegionalSummaryVersion, {
          where: { summary_id: id, version: locked.current_version },
        });
        if (latest?.content_sha256 === contentSha) {
          if (status === 2) {
            locked.doc_key = this.newDocKey();
            await em.save(locked);
          }
          return 'unchanged' as const;
        }

        const nextVersion = locked.current_version + 1;
        const fileKey = this.buildKey(id, nextVersion);
        await this.minioService.uploadBuffer(buffer, fileKey, DOCX_MIME, locked.file_name);

        await em.save(
          em.create(RegionalSummaryVersion, {
            summary_id: id,
            version: nextVersion,
            file_key: fileKey,
            size: buffer.length,
            content_sha256: contentSha,
            source: 'onlyoffice',
            edited_by_id: lastEditor?.id ?? null,
          }),
        );
        locked.current_version = nextVersion;
        locked.size = buffer.length;
        // status 6 (forcesave): tahrir sessiyasi davom etadi, kalit o'zgarmaydi;
        // status 2 (hujjat yopildi): keyingi sessiya uchun yangi kalit
        if (status === 2) locked.doc_key = this.newDocKey();
        await em.save(locked);
        return locked;
      });

      if (saved === 'mismatch') return { error: 1 };
      if (!saved || saved === 'unchanged') return { error: 0 };

      const names = editors.map((e) => userDisplayName(e) || e.auth?.username || e.id);
      await this.audit(null, ctx, {
        action: 'REGIONAL_SUMMARY_EDITED',
        entity_id: id,
        summary: `Svodka tahrirlandi (v${saved.current_version})${
          names.length ? `: ${names.join(', ')}` : ' (muharrir aniqlanmadi)'
        }`,
        details: {
          version: saved.current_version,
          size: saved.size,
          onlyoffice_status: status,
          editor_ids: editors.map((e) => e.id),
        },
        user_id: lastEditor?.auth_id ?? null,
        username: lastEditor?.auth?.username ?? null,
        role: lastEditor?.auth?.role ?? null,
      });
      this.logger.log(`Svodka ${id} saqlandi (v${saved.current_version}, ${saved.size} bayt)`);
    } catch (err) {
      this.logger.error(`Svodka callbackda xatolik (${id}):`, err);
      return { error: 1 };
    }

    return { error: 0 };
  }

  // ───────────────────────── fayllar / versiyalar ─────────────────────────

  /**
   * Joriy versiya fayli. `actor` = null bo'lsa chaqiruvchi imzolangan URL (ONLYOFFICE) orqali
   * kelgan: ruxsat imzo bilan tasdiqlangan.
   */
  async getCurrentFileStream(id: string, actor: JwtAccessPayload | null, ctx?: SummaryAuditCtx) {
    let summary: RegionalSummary | null;
    if (actor) {
      summary = (await this.loadAccessible(id, actor)).summary;
    } else {
      summary = await this.summaryRepo.findOne({ where: { id } });
      if (!summary) throw new NotFoundException('Svodka topilmadi');
    }
    const version = await this.versionRepo.findOne({
      where: { summary_id: id, version: summary.current_version },
    });
    if (!version) throw new NotFoundException('Svodka fayli topilmadi');
    const stream = await this.minioService.getFileStream(version.file_key);

    if (actor && ctx) {
      await this.audit(actor, ctx, {
        action: 'REGIONAL_SUMMARY_DOWNLOAD',
        entity_id: id,
        summary: `Viloyat svodkasini yuklab oldi: ${summary.title} (v${version.version})`,
        details: { version: version.version },
      });
    }
    return { stream, fileName: summary.file_name };
  }

  /** Shu sanadagi (foydalanuvchiga ko'rinadigan) eng so'nggi yangilangan svodka ID'si */
  async findLatestIdByDate(date: string, user: JwtAccessPayload): Promise<string | null> {
    if (!isValidYmd(date))
      throw new BadRequestException('Sana YYYY-MM-DD formatida bo‘lishi kerak');
    const actor = await this.resolveActor(user);
    if (!actor.isAdmin && !actor.userId) return null;
    const qb = this.summaryRepo
      .createQueryBuilder('s')
      .select('s.id', 'id')
      .where('s.summary_date = :date', { date })
      .orderBy('s.updated_at', 'DESC')
      .limit(1);
    if (!actor.isAdmin) qb.andWhere('s.created_by_id = :me', { me: actor.userId });
    const row = await qb.getRawOne<{ id: string }>();
    return row?.id ?? null;
  }

  /** Kengaytirish uchun: ruxsat tekshiriladi, joriy versiya fayli xotiraga o'qiladi */
  async loadCurrentFileBuffer(
    id: string,
    user: JwtAccessPayload,
  ): Promise<{ summary: RegionalSummary; buffer: Buffer }> {
    const { summary } = await this.loadAccessible(id, user);
    const version = await this.versionRepo.findOne({
      where: { summary_id: id, version: summary.current_version },
    });
    if (!version) throw new NotFoundException('Svodka fayli topilmadi');
    const stream = await this.minioService.getFileStream(version.file_key);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk as Buffer));
    return { summary, buffer: Buffer.concat(chunks) };
  }

  /** Kengaytirilgan svodka yuklab olinganini audit jurnaliga yozadi */
  logEnrichedDownload(
    user: JwtAccessPayload,
    ctx: SummaryAuditCtx,
    summary: RegionalSummary,
    details: Record<string, unknown>,
  ): Promise<void> {
    return this.audit(user, ctx, {
      action: 'REGIONAL_SUMMARY_ENRICHED_DOWNLOAD',
      entity_id: summary.id,
      summary: `Kengaytirilgan viloyat svodkasini yuklab oldi: ${summary.title}`,
      details,
    });
  }

  async listVersions(id: string, user: JwtAccessPayload) {
    const { summary } = await this.loadAccessible(id, user);
    const versions = await this.versionRepo.find({
      where: { summary_id: id },
      relations: { edited_by: true },
      select: {
        id: true,
        version: true,
        size: true,
        source: true,
        edited_by_id: true,
        created_at: true,
        edited_by: { id: true, first_name: true, last_name: true },
      },
      order: { version: 'DESC' },
    });
    return versions.map((v) => ({
      version: v.version,
      size: v.size,
      source: v.source,
      edited_by_id: v.edited_by_id,
      edited_by_name: userDisplayName(v.edited_by) || null,
      created_at: v.created_at,
      is_current: v.version === summary.current_version,
    }));
  }

  async getVersionFileStream(
    id: string,
    versionNo: number,
    user: JwtAccessPayload,
    ctx: SummaryAuditCtx,
  ) {
    const { summary } = await this.loadAccessible(id, user);
    const version = await this.versionRepo.findOne({
      where: { summary_id: id, version: versionNo },
    });
    if (!version) throw new NotFoundException('Versiya topilmadi');
    const stream = await this.minioService.getFileStream(version.file_key);

    await this.audit(user, ctx, {
      action: 'REGIONAL_SUMMARY_VERSION_DOWNLOAD',
      entity_id: id,
      summary: `Viloyat svodkasi versiyasini yuklab oldi: ${summary.title} (v${version.version})`,
      details: { version: version.version },
    });

    const base = summary.file_name.replace(/\.docx$/i, '');
    return { stream, fileName: `${base}_v${version.version}.docx` };
  }
}

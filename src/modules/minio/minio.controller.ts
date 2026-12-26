import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Optional,
  Post,
  Query,
  Req,
  Res,
  UploadedFile,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import { InjectRepository } from '@nestjs/typeorm';
import { isUUID } from 'class-validator';
import type { Request, Response } from 'express';
import { extname } from 'path';
import type { Repository } from 'typeorm';

import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/enums/role.enum';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import {
  assertDistrictAccess,
  getAllowedDistrictIds,
  isDistrictScopedRole,
} from '../../common/utils/district-scope.util';
import { escapeLikePattern } from '../../common/utils/normalization.util';
import { User } from '../users/user.entity';
import { MinioService, type UploadedFileResponse } from './minio.service';
import { UploadedFile as UploadedFileEntity } from './uploaded-file.entity';

const FILE_UPLOAD_ROLES = [
  Role.SUPER_ADMIN,
  Role.ADMIN,
  Role.STAFF,
  Role.DISTRICT_OFFICER,
  Role.INSPECTOR,
  Role.OPERATOR,
];

const RESTRICTED_DIRECT_PREFIXES = [
  'documents/',
  'templates/',
  'audit-archives/',
  'regional-summaries/',
];

function assertValidMagicBytes(file: Express.Multer.File): void {
  const buf = file.buffer;
  if (!buf || buf.length < 4) return;
  const ext = extname(file.originalname || '').toLowerCase();
  const hex4 = buf.subarray(0, 4).toString('hex');
  const asciiStart = buf.subarray(0, 12).toString('ascii');

  if (ext === '.png' && hex4 !== '89504e47') {
    throw new BadRequestException('PNG fayl formati yaroqsiz');
  }
  if (
    (ext === '.jpg' || ext === '.jpeg') &&
    !(buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff)
  ) {
    throw new BadRequestException('JPEG fayl formati yaroqsiz');
  }
  if (ext === '.gif' && !asciiStart.startsWith('GIF8')) {
    throw new BadRequestException('GIF fayl formati yaroqsiz');
  }
  if (ext === '.webp' && !(asciiStart.startsWith('RIFF') && asciiStart.slice(8, 12) === 'WEBP')) {
    throw new BadRequestException('WEBP fayl formati yaroqsiz');
  }
  if (ext === '.pdf' && !asciiStart.startsWith('%PDF')) {
    throw new BadRequestException('PDF fayl formati yaroqsiz');
  }
  if (
    (ext === '.docx' || ext === '.xlsx' || ext === '.zip') &&
    !(buf[0] === 0x50 && buf[1] === 0x4b)
  ) {
    throw new BadRequestException(`${ext} fayl tuzilmasi yaroqsiz`);
  }
  if ((ext === '.doc' || ext === '.xls') && hex4 !== 'd0cf11e0') {
    throw new BadRequestException(`${ext} fayl tuzilmasi yaroqsiz`);
  }
}

function assertSafeObjectKey(key: string): string {
  const normalized = (key || '').trim();
  if (
    !normalized ||
    normalized.includes('..') ||
    normalized.includes('\0') ||
    normalized.startsWith('/') ||
    normalized.includes('\\')
  ) {
    throw new BadRequestException('Fayl kaliti (key) noto‘g‘ri');
  }
  const lower = normalized.toLowerCase();
  if (RESTRICTED_DIRECT_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
    throw new ForbiddenException(
      'Rasmiy hujjatlar va shablonlarni faqat maxsus himoyalangan endpoint orqali olish mumkin',
    );
  }
  return normalized;
}

function assertAllowedUploadFolder(rawFolder: string): string {
  const cleaned = (rawFolder || 'attachments')
    .split('/')
    .map((p) => p.replace(/[^a-zA-Z0-9_-]/g, ''))
    .filter(Boolean)
    .join('/');
  const safe = cleaned || 'attachments';
  const lowerWithSlash = `${safe.toLowerCase()}/`;
  if (RESTRICTED_DIRECT_PREFIXES.some((prefix) => lowerWithSlash.startsWith(prefix))) {
    throw new ForbiddenException(
      'Himoyalangan tizim papkalariga (documents, templates, audit-archives) to‘g‘ridan-to‘g‘ri fayl yuklash taqiqlangan',
    );
  }
  return safe;
}

const MAX_UPLOAD_SIZE_BYTES = 25 * 1024 * 1024; // 25 MB
const MAX_TOTAL_MULTI_UPLOAD_BYTES = 100 * 1024 * 1024; // 100 MB (per-request RAM cap)

const ALLOWED_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.pdf',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.txt',
  '.csv',
  '.zip',
  '.rar',
  '.mp3',
  '.mp4',
  '.ogg',
  '.wav',
]);

// Brauzerda xavfsiz (XSS keltirib chiqarmaydigan) inline ko'rsatish mumkin bo'lgan kengaytma -> MIME xaritasi
// Mijoz yuborgan Content-Type ga ishonilmaydi — faqat tasdiqlangan kengaytma bo'yicha aniqlanadi
const SAFE_INLINE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.pdf': 'application/pdf',
};

const uploadMulterOptions = {
  limits: {
    fileSize: MAX_UPLOAD_SIZE_BYTES,
  },
  fileFilter: (
    _req: Request,
    file: Express.Multer.File,
    cb: (error: Error | null, acceptFile: boolean) => void,
  ) => {
    const ext = extname(file.originalname || '').toLowerCase();
    if (!ext || !ALLOWED_EXTENSIONS.has(ext)) {
      cb(
        new BadRequestException(
          `Ushbu fayl turi (${ext || 'noma’lum'}) xavfsizlik sababli yuklashga ruxsat etilmaydi`,
        ),
        false,
      );
      return;
    }
    cb(null, true);
  },
};

function sanitizeDownloadFilename(name: string): string {
  return (
    name
      .replace(/[\r\n"\\]/g, '_')
      .replace(/[^\x20-\x7E\u0400-\u04FF]/g, '_')
      .trim() || 'file'
  );
}

@Controller('files')
@UseGuards(JwtAuthGuard, RolesGuard)
export class MinioController {
  constructor(
    private readonly minioService: MinioService,
    @Optional()
    @InjectRepository(UploadedFileEntity)
    private readonly uploadedFileRepo?: Repository<UploadedFileEntity>,
    @Optional()
    @InjectRepository(User)
    private readonly userRepo?: Repository<User>,
  ) {}

  private getCurrentUser(req?: Request): JwtAccessPayload | undefined {
    return (req as { user?: JwtAccessPayload } | undefined)?.user;
  }

  private async resolveUploadMetadata(req: Request): Promise<{
    userId: string | null;
    authId: string | null;
    districtId: string | null;
  }> {
    const currentUser = this.getCurrentUser(req);
    const rawDistrictId =
      typeof req.query?.district_id === 'string' && isUUID(req.query.district_id.trim())
        ? req.query.district_id.trim()
        : null;

    if (!currentUser) {
      return { userId: null, authId: null, districtId: rawDistrictId };
    }

    let user: User | null = null;
    if (this.userRepo) {
      user = await this.userRepo.findOne({
        where: { auth_id: currentUser.sub },
        relations: { assigned_districts: true },
      });
    }

    let districtId = rawDistrictId;
    if (isDistrictScopedRole(currentUser.role)) {
      const assignedDistrictIds = user?.assigned_districts?.map((d) => d.id) ?? [];
      if (districtId) {
        assertDistrictAccess(
          assignedDistrictIds,
          districtId,
          "Siz faqat o'zingizga biriktirilgan tuman(lar) uchun fayl yuklay olasiz",
        );
      } else {
        districtId = assignedDistrictIds[0] ?? null;
      }
    }

    return {
      userId: user?.id ?? null,
      authId: currentUser.sub ?? null,
      districtId,
    };
  }

  private async recordUploadedFiles(
    items: UploadedFileResponse[],
    folder: string,
    meta: { userId: string | null; authId: string | null; districtId: string | null },
  ): Promise<void> {
    if (!this.uploadedFileRepo || items.length === 0) return;
    const entities = items.map((item) =>
      this.uploadedFileRepo!.create({
        file_key: item.key,
        folder,
        original_name: item.original_name || null,
        mime_type: item.mimetype || null,
        size_bytes: Number.isFinite(item.size) ? String(item.size) : null,
        uploaded_by_user_id: meta.userId,
        uploaded_by_auth_id: meta.authId,
        district_id: meta.districtId,
      }),
    );
    await this.uploadedFileRepo.save(entities);
  }

  private async isFileReferencedInAllowedDistricts(
    safeKey: string,
    allowedDistrictIds: string[],
  ): Promise<boolean> {
    if (!this.uploadedFileRepo?.manager?.query || allowedDistrictIds.length === 0) {
      return false;
    }
    const rawPattern = `%${escapeLikePattern(safeKey)}%`;
    const encodedPattern = `%${escapeLikePattern(encodeURIComponent(safeKey))}%`;
    const rows: Array<{ allowed: boolean }> = await this.uploadedFileRepo.manager.query(
      `SELECT (
        EXISTS (
          SELECT 1 FROM application_custom_fields acf
          INNER JOIN applications a ON a.id = acf.application_id
          WHERE a.is_deleted = false
            AND a.district_id = ANY($1::uuid[])
            AND (CAST(acf.value AS text) ILIKE $2 OR CAST(acf.value AS text) ILIKE $3)
        )
        OR EXISTS (
          SELECT 1 FROM transfer_custom_fields tcf
          INNER JOIN transfers t ON t.id = tcf.transfer_id
          INNER JOIN applications a ON (a.id = t.application_id OR a.transfer_id = t.id)
          WHERE a.is_deleted = false
            AND a.district_id = ANY($1::uuid[])
            AND (CAST(tcf.value AS text) ILIKE $2 OR CAST(tcf.value AS text) ILIKE $3)
        )
        OR EXISTS (
          SELECT 1 FROM applications a
          WHERE a.is_deleted = false
            AND a.district_id = ANY($1::uuid[])
            AND (CAST(a.suspect_tree AS text) ILIKE $2 OR CAST(a.suspect_tree AS text) ILIKE $3)
        )
        OR EXISTS (
          SELECT 1 FROM criminal_cases dc
          WHERE dc.is_deleted = false
            AND (dc.district_id = ANY($1::uuid[]) OR dc.cyber_district_id = ANY($1::uuid[]))
            AND (CAST(dc.suspect_tree AS text) ILIKE $2 OR CAST(dc.suspect_tree AS text) ILIKE $3)
        )
      ) AS allowed`,
      [allowedDistrictIds, rawPattern, encodedPattern],
    );
    return Boolean(rows?.[0]?.allowed);
  }

  private async assertFileAccess(safeKey: string, req?: Request): Promise<void> {
    const currentUser = this.getCurrentUser(req);
    if (!currentUser || !isDistrictScopedRole(currentUser.role)) {
      return;
    }

    if (!this.userRepo || !this.uploadedFileRepo) {
      throw new ForbiddenException(
        "Siz faqat o'zingizga biriktirilgan tuman(lar) fayllarini ko'rishingiz mumkin",
      );
    }

    const allowedDistrictIds = (await getAllowedDistrictIds(this.userRepo, currentUser)) ?? [];
    const record = await this.uploadedFileRepo.findOne({ where: { file_key: safeKey } });

    if (record) {
      if (record.uploaded_by_auth_id && record.uploaded_by_auth_id === currentUser.sub) {
        return;
      }
      if (record.district_id && allowedDistrictIds.includes(record.district_id)) {
        return;
      }
    }

    const referencedInAllowed = await this.isFileReferencedInAllowedDistricts(
      safeKey,
      allowedDistrictIds,
    );
    if (referencedInAllowed) {
      return;
    }

    throw new ForbiddenException(
      "Siz faqat o'zingizga biriktirilgan tuman(lar) fayllarini ko'rishingiz mumkin",
    );
  }

  @Post('upload')
  @Roles(...FILE_UPLOAD_ROLES)
  @UseInterceptors(FileInterceptor('file', uploadMulterOptions))
  async uploadSingle(@UploadedFile() file: Express.Multer.File, @Req() req: Request) {
    if (!file) {
      throw new BadRequestException('Fayl yuborilmadi');
    }
    assertValidMagicBytes(file);
    const folder = assertAllowedUploadFolder((req.query.folder as string) || 'attachments');
    const uploadMeta = await this.resolveUploadMetadata(req);
    const uploaded = await this.minioService.uploadFile(file, folder);
    await this.recordUploadedFiles([uploaded], folder, uploadMeta);

    const proxyUrl = `/files/view?key=${encodeURIComponent(uploaded.key)}`;

    return {
      ...uploaded,
      proxy_url: proxyUrl,
    };
  }

  @Post('upload-multiple')
  @Roles(...FILE_UPLOAD_ROLES)
  @UseInterceptors(FilesInterceptor('files', 15, uploadMulterOptions))
  async uploadMultiple(@UploadedFiles() files: Express.Multer.File[], @Req() req: Request) {
    if (!files || files.length === 0) {
      throw new BadRequestException('Fayllar yuborilmadi');
    }
    const totalBytes = files.reduce((sum, f) => sum + (f.size || f.buffer?.length || 0), 0);
    if (totalBytes > MAX_TOTAL_MULTI_UPLOAD_BYTES) {
      throw new BadRequestException(
        'Yuklanayotgan fayllarning umumiy hajmi 100 MB dan oshmasligi kerak',
      );
    }
    for (const f of files) {
      assertValidMagicBytes(f);
    }
    const folder = assertAllowedUploadFolder((req.query.folder as string) || 'attachments');
    const uploadMeta = await this.resolveUploadMetadata(req);
    const uploadedList = await this.minioService.uploadMultipleFiles(files, folder);
    await this.recordUploadedFiles(uploadedList, folder, uploadMeta);

    return uploadedList.map((item) => ({
      ...item,
      proxy_url: `/files/view?key=${encodeURIComponent(item.key)}`,
    }));
  }

  @Get('view')
  async viewFile(@Query('key') key: string, @Res() res: Response, @Req() req?: Request) {
    const safeKey = assertSafeObjectKey(key);
    await this.assertFileAccess(safeKey, req);
    try {
      const stat = await this.minioService.getStat(safeKey);
      const stream = await this.minioService.getFileStream(safeKey);

      const ext = extname(safeKey).toLowerCase();
      const safeInlineMime = SAFE_INLINE_MIME_BY_EXT[ext];

      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      res.setHeader('Cache-Control', 'private, max-age=3600');

      if (safeInlineMime) {
        res.setHeader('Content-Type', safeInlineMime);
      } else {
        // XSS oldini olish uchun HTML/SVG va boshqa xavfli turlarni inline ochmaymiz
        const fallbackName = sanitizeDownloadFilename(safeKey.split('/').pop() || 'file');
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${fallbackName}"; filename*=UTF-8''${encodeURIComponent(fallbackName)}`,
        );
      }

      res.setHeader('Content-Length', stat.size);
      stream.on('error', () => {
        if (!res.headersSent) res.status(404).end();
        else res.end();
      });
      stream.pipe(res);
    } catch (err) {
      if (err instanceof ForbiddenException || err instanceof BadRequestException) throw err;
      throw new NotFoundException('Fayl topilmadi');
    }
  }

  @Get('download')
  async downloadFile(@Query('key') key: string, @Res() res: Response, @Req() req?: Request) {
    const safeKey = assertSafeObjectKey(key);
    await this.assertFileAccess(safeKey, req);
    try {
      const stat = await this.minioService.getStat(safeKey);
      const stream = await this.minioService.getFileStream(safeKey);

      const meta = stat.metaData as Record<string, unknown> | undefined;
      const rawName = meta ? meta['original-name'] : undefined;
      let decodedName = safeKey.split('/').pop() || 'file';
      if (typeof rawName === 'string') {
        try {
          decodedName = decodeURIComponent(rawName);
        } catch {
          decodedName = rawName;
        }
      }

      const safeAsciiName = sanitizeDownloadFilename(decodedName).replace(/[^\x20-\x7E]/g, '_');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${safeAsciiName}"; filename*=UTF-8''${encodeURIComponent(decodedName)}`,
      );
      res.setHeader('Content-Length', stat.size);
      stream.on('error', () => {
        if (!res.headersSent) res.status(404).end();
        else res.end();
      });
      stream.pipe(res);
    } catch (err) {
      if (err instanceof ForbiddenException || err instanceof BadRequestException) throw err;
      throw new NotFoundException('Fayl topilmadi');
    }
  }
}

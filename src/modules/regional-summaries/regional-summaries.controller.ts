import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import type { Readable } from 'stream';

import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import type {
  AuthenticatedRequest,
  JwtAccessPayload,
} from '../../common/types/jwt-payload.interface';
import { AuthService } from '../auth/auth.service';
import {
  CreateRegionalSummaryDto,
  ListRegionalSummariesQueryDto,
  UpdateRegionalSummaryDto,
} from './dto/regional-summary.dto';
import {
  DOCX_MIME,
  MAX_SUMMARY_FILE_BYTES,
  RegionalSummariesService,
  type SummaryAuditCtx,
} from './regional-summaries.service';
import { type EnrichedFile, SvodkaEnrichService } from './svodka-enrich.service';

const SUMMARY_UPLOAD_OPTIONS = {
  limits: { fileSize: MAX_SUMMARY_FILE_BYTES, files: 1 },
};

function auditCtx(req: Request): SummaryAuditCtx {
  const ua = req.headers?.['user-agent'];
  return {
    method: (req.method || 'GET').toUpperCase(),
    path: (req.path || req.originalUrl?.split('?')[0] || '/').slice(0, 512),
    ip: (req.ip || req.socket?.remoteAddress || '').replace(/^::ffff:/, '') || null,
    user_agent: typeof ua === 'string' ? ua : null,
  };
}

function requireUser(req: AuthenticatedRequest): JwtAccessPayload {
  if (!req.user) throw new UnauthorizedException('Tizimga kirish talab qilinadi');
  return req.user;
}

function sendDocx(res: Response, stream: Readable, fileName: string): void {
  const safeAscii =
    fileName
      .replace(/[\r\n"\\]/g, '_')
      .replace(/[^\x20-\x7E]/g, '_')
      .trim() || 'svodka.docx';
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Type', DOCX_MIME);
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${safeAscii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
  );
  stream.on('error', () => {
    if (!res.headersSent) res.status(404).end();
    else res.end();
  });
  stream.pipe(res);
}

function sendEnriched(res: Response, file: EnrichedFile): void {
  const safeAscii = file.fileName.replace(/[\r\n"\\]/g, '_').replace(/[^\x20-\x7E]/g, '_');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Type', DOCX_MIME);
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${safeAscii}"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
  );
  res.setHeader('X-Enrich-Stats', JSON.stringify(file.stats));
  res.setHeader('Access-Control-Expose-Headers', 'X-Enrich-Stats, Content-Disposition');
  res.send(file.buffer);
}

@Controller('regional-summaries')
export class RegionalSummariesController {
  constructor(
    private readonly service: RegionalSummariesService,
    private readonly authService: AuthService,
    private readonly enrichService: SvodkaEnrichService,
  ) {}

  @Get()
  @UseGuards(JwtAuthGuard)
  list(@Query() query: ListRegionalSummariesQueryDto, @Req() req: AuthenticatedRequest) {
    return this.service.list(requireUser(req), query);
  }

  /** Admin filtri uchun yuklovchilar ro'yxati (admin bo'lmasa bo'sh) */
  @Get('uploaders')
  @UseGuards(JwtAuthGuard)
  uploaders(@Req() req: AuthenticatedRequest) {
    return this.service.listUploaders(requireUser(req));
  }

  /**
   * "Мурожаатлар" hujjati: shu sanadagi svodkadan IT murojaatlari bo'limi, tizim
   * ma'lumotlari bilan. ?date=YYYY-MM-DD&script=krill|lotin. (':id' route'laridan oldin)
   */
  @Get('appeals')
  @UseGuards(JwtAuthGuard)
  async downloadAppeals(
    @Query('date') date: string | undefined,
    @Query('script') script: string | undefined,
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
  ) {
    sendEnriched(
      res,
      await this.enrichService.buildAppealsFile(
        date,
        script,
        requireUser(req),
        auditCtx(req as unknown as Request),
      ),
    );
  }

  @Post()
  @UseGuards(JwtAuthGuard)
  @UseInterceptors(FileInterceptor('file', SUMMARY_UPLOAD_OPTIONS))
  create(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() dto: CreateRegionalSummaryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    if (!file) throw new BadRequestException('Word fayli tanlanmadi');
    return this.service.create(file, dto, requireUser(req));
  }

  @Get(':id')
  @UseGuards(JwtAuthGuard)
  getOne(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthenticatedRequest) {
    return this.service.getOne(id, requireUser(req));
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard)
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateRegionalSummaryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    await this.service.update(id, dto, requireUser(req));
    return this.service.getOne(id, requireUser(req));
  }

  @Delete(':id')
  @UseGuards(JwtAuthGuard)
  remove(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthenticatedRequest) {
    return this.service.remove(id, requireUser(req));
  }

  @Get(':id/config')
  @UseGuards(JwtAuthGuard)
  getConfig(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthenticatedRequest) {
    return this.service.getEditorConfig(id, requireUser(req), auditCtx(req as unknown as Request));
  }

  /**
   * Joriy versiya fayli. JWT'siz: ONLYOFFICE uchun imzolangan ('rsum' scope) URL yoki faol sessiya.
   */
  @Get(':id/file')
  async downloadFile(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('exp') exp: string | undefined,
    @Query('sig') sig: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const isSigned = this.service.verifySignedFileAccess(id, exp, sig);
    let actor: JwtAccessPayload | null = null;
    if (!isSigned) {
      actor = await this.authService.verifyActiveAccessRequest(req);
      if (!actor) {
        throw new UnauthorizedException(
          'Svodkani yuklab olish uchun faol tizim sessiyasi talab qilinadi',
        );
      }
    }
    const { stream, fileName } = await this.service.getCurrentFileStream(id, actor, auditCtx(req));
    sendDocx(res, stream, fileName);
  }

  /** ONLYOFFICE callback (JWT yo'q: ONLYOFFICE imzosi service ichida tekshiriladi) */
  @Post(':id/callback')
  @HttpCode(HttpStatus.OK)
  handleCallback(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: Record<string, unknown>,
    @Req() req: Request,
  ) {
    return this.service.handleCallback(id, body, req, auditCtx(req));
  }

  /**
   * Kengaytirilgan svodka: IT murojaatlari bo'limidagi har bir ariza ostiga tizimdagi
   * maydonlar qo'shiladi. ?script=krill|lotin&part=appeals (faqat shu bo'lim) | full
   */
  @Get(':id/enriched')
  @UseGuards(JwtAuthGuard)
  async downloadEnriched(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('script') script: string | undefined,
    @Query('part') part: string | undefined,
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
  ) {
    sendEnriched(
      res,
      await this.enrichService.buildEnrichedFile(
        id,
        script,
        part,
        requireUser(req),
        auditCtx(req as unknown as Request),
      ),
    );
  }

  @Get(':id/versions')
  @UseGuards(JwtAuthGuard)
  listVersions(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthenticatedRequest) {
    return this.service.listVersions(id, requireUser(req));
  }

  @Get(':id/versions/:version/file')
  @UseGuards(JwtAuthGuard)
  async downloadVersion(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('version', ParseIntPipe) version: number,
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
  ) {
    const { stream, fileName } = await this.service.getVersionFileStream(
      id,
      version,
      requireUser(req),
      auditCtx(req as unknown as Request),
    );
    sendDocx(res, stream, fileName);
  }
}

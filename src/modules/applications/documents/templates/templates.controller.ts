import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  Res,
  UnauthorizedException,
  UploadedFile,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileFieldsInterceptor, FileInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import { extname } from 'path';

import { Roles } from '../../../../common/decorators/roles.decorator';
import { Role } from '../../../../common/enums/role.enum';
import { TemplateScope } from '../../../../common/enums/template-scope.enum';
import { JwtAuthGuard } from '../../../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../../../common/guards/roles.guard';
import type { AuthenticatedRequest } from '../../../../common/types/jwt-payload.interface';
import { AuthService } from '../../../auth/auth.service';
import { CreateTemplateDto, UpdateTemplateDto } from './dto/template.dto';
import { TemplatesManagementService } from './templates-management.service';

const TEMPLATE_UPLOAD_OPTIONS = {
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: (
    _req: Request,
    file: Express.Multer.File,
    cb: (error: Error | null, acceptFile: boolean) => void,
  ) => {
    const ext = extname(file.originalname || '').toLowerCase();
    if (ext !== '.docx') {
      cb(new BadRequestException('Faqat .docx shablon fayllarini yuklash mumkin'), false);
      return;
    }
    cb(null, true);
  },
};

const TEMPLATE_WRITE_ROLES = [Role.SUPER_ADMIN, Role.ADMIN, Role.STAFF, Role.INSPECTOR];

@Controller('templates')
export class TemplatesController {
  constructor(
    private readonly templatesService: TemplatesManagementService,
    private readonly authService: AuthService,
  ) {}

  @Get()
  @UseGuards(JwtAuthGuard)
  async getTemplates(
    @Query('script') script?: 'lotin' | 'krill',
    @Query('category') category?: string,
    @Query('search') search?: string,
    @Query('scope') scope?: TemplateScope | 'all',
  ) {
    return this.templatesService.getAllTemplates(script || 'lotin', category, search, scope);
  }

  @Get('variables')
  @UseGuards(JwtAuthGuard)
  getVariablesDictionary(@Query('scope') scope?: TemplateScope) {
    return this.templatesService.getVariablesDictionary(scope);
  }

  @Get(':id')
  @UseGuards(JwtAuthGuard)
  async getTemplate(@Param('id', ParseUUIDPipe) id: string) {
    return this.templatesService.getTemplateById(id);
  }

  @Post('blank')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...TEMPLATE_WRITE_ROLES)
  async createBlankTemplate(@Body() dto: CreateTemplateDto, @Req() req: AuthenticatedRequest) {
    return this.templatesService.createBlankTemplate(dto, req.user);
  }

  @Post('upload')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...TEMPLATE_WRITE_ROLES)
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'file', maxCount: 1 },
        { name: 'file_krill', maxCount: 1 },
      ],
      TEMPLATE_UPLOAD_OPTIONS,
    ),
  )
  async uploadTemplate(
    @UploadedFiles()
    files: { file?: Express.Multer.File[]; file_krill?: Express.Multer.File[] },
    @Body() dto: CreateTemplateDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const lotinFile = files?.file?.[0];
    if (!lotinFile) {
      throw new BadRequestException('Word (.docx) fayli tanlanmadi');
    }
    const krillFile = files?.file_krill?.[0] || null;
    return this.templatesService.uploadTemplateFile(lotinFile, dto, req.user, krillFile);
  }

  @Post(':id/upload-variant')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...TEMPLATE_WRITE_ROLES)
  @UseInterceptors(FileInterceptor('file', TEMPLATE_UPLOAD_OPTIONS))
  async uploadTemplateVariant(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('variant') variant: 'lotin' | 'krill' = 'lotin',
    @UploadedFile() file: Express.Multer.File,
  ) {
    const safeVariant = variant === 'krill' ? 'krill' : 'lotin';
    return this.templatesService.uploadTemplateVariant(id, safeVariant, file);
  }

  @Put(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...TEMPLATE_WRITE_ROLES)
  async updateTemplate(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateTemplateDto) {
    return this.templatesService.updateTemplate(id, dto);
  }

  @Delete(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  async deleteTemplate(@Param('id', ParseUUIDPipe) id: string) {
    return this.templatesService.deleteTemplate(id);
  }

  @Get(':id/config')
  @UseGuards(JwtAuthGuard)
  async getTemplateEditorConfig(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('variant') variant: 'lotin' | 'krill' = 'lotin',
    @Req() req: AuthenticatedRequest,
  ) {
    const safeVariant = variant === 'krill' ? 'krill' : 'lotin';
    return this.templatesService.getTemplateEditorConfig(id, req.user, safeVariant);
  }

  @Get(':id/file')
  async downloadTemplateFile(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('variant') variant: 'lotin' | 'krill' | undefined,
    @Query('exp') exp: string | undefined,
    @Query('sig') sig: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const safeVariant = variant === 'krill' ? 'krill' : 'lotin';
    const isSignedOnlyOffice = this.templatesService.verifySignedTemplateFileAccess(
      id,
      exp,
      sig,
      safeVariant,
    );
    if (!isSignedOnlyOffice) {
      const actor = await this.authService.verifyActiveAccessRequest(req);
      if (!actor) {
        throw new UnauthorizedException(
          'Shablonni yuklab olish uchun faol tizim sessiyasi talab qilinadi',
        );
      }
    }

    const { stream, fileName } = await this.templatesService.getTemplateFileStream(id, safeVariant);

    const safeAsciiName =
      fileName
        .replace(/[\r\n"\\]/g, '_')
        .replace(/[^\x20-\x7E]/g, '_')
        .trim() || 'template.docx';

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${safeAsciiName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    );

    stream.on('error', () => {
      if (!res.headersSent) {
        res.status(404).end();
      } else {
        res.end();
      }
    });
    stream.pipe(res);
  }

  @Post(':id/callback')
  @HttpCode(HttpStatus.OK)
  async handleCallback(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('variant') variant: 'lotin' | 'krill' | undefined,
    @Body() body: Record<string, unknown>,
    @Req() req: Request,
  ) {
    const safeVariant = variant === 'krill' ? 'krill' : 'lotin';
    return this.templatesService.handleTemplateCallback(id, body, req, safeVariant);
  }

  @Post(':id/test-generate')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(
    Role.SUPER_ADMIN,
    Role.ADMIN,
    Role.STAFF,
    Role.INSPECTOR,
    Role.DISTRICT_OFFICER,
    Role.OPERATOR,
  )
  async testGenerate(
    @Param('id', ParseUUIDPipe) id: string,
    @Body('applicationId') applicationId?: string,
    @Body('detectedCrimeId') detectedCrimeId?: string,
    @Body('script') script: 'lotin' | 'krill' = 'lotin',
    @Req() req?: AuthenticatedRequest,
    @Res() res?: Response,
  ) {
    const buffer = await this.templatesService.testGenerateTemplate(
      id,
      applicationId,
      script,
      req?.user,
      detectedCrimeId,
    );

    if (res) {
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      );
      res.setHeader('Content-Disposition', `attachment; filename="test_output_${Date.now()}.docx"`);
      res.send(buffer);
    } else {
      return buffer;
    }
  }
}

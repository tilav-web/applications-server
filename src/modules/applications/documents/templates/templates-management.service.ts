import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { Document, Packer, Paragraph } from 'docx';
import type { Request } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { IsNull, Repository } from 'typeorm';

import { Role } from '../../../../common/enums/role.enum';
import { TemplateScope } from '../../../../common/enums/template-scope.enum';
import type { JwtAccessPayload } from '../../../../common/types/jwt-payload.interface';
import {
  assertDistrictAccess,
  getAllowedDistrictIds,
  isDistrictScopedRole,
} from '../../../../common/utils/district-scope.util';
import { escapeLikePattern } from '../../../../common/utils/normalization.util';
import { DetectedCrime } from '../../../detected-crimes/entities/detected-crime.entity';
import { MinioService } from '../../../minio/minio.service';
import { User } from '../../../users/user.entity';
import { Application } from '../../application.entity';
import { SuspectFieldConfig } from '../../suspect-fields/suspect-field-config.entity';
import { Transfer } from '../../transfers/transfer.entity';
import {
  createSignedFileAccessQuery,
  fetchSafeOnlyOfficeFile,
  getOnlyOfficeJwtSecret,
  signOnlyOfficeJwt,
  verifyOnlyOfficeCallbackRequest,
  verifySignedFileAccessQuery,
} from '../utils/onlyoffice-security.util';
import {
  buildApplicationsBulkTemplateContext,
  buildDetectedCrimesBulkTemplateContext,
} from './bulk-template-data.builder';
import { buildDetectedCrimeTemplateContext } from './detected-crime-template-data.builder';
import { DocumentTemplate } from './document-template.entity';
import { DocxEngineService } from './docx-engine.service';
import { CreateTemplateDto, UpdateTemplateDto } from './dto/template.dto';
import { buildTemplateContext, TemplateOfficerUser } from './template-data.builder';
import {
  getVariablesDictionaryForScope,
  TemplateCategoryConfig,
  TemplateVariableItem,
} from './template-variables.dictionary';
import { buildOfficialSeedTemplates } from './templates-seed.builder';

export type TemplateActor = Partial<JwtAccessPayload> & TemplateOfficerUser;
export type DocumentTemplateWithDisplayTitle = DocumentTemplate & { displayTitle?: string };

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const LEGACY_BROKEN_SEED_TITLES = new Set([
  'Tushuntirish xati (Telegram orqali firibgarlik)',
  'Tushuntirish xati (Zararli APK ilova)',
  'Murojaat bayonnomasi (1-betlik)',
  'Sanksiya iltimosnomasi (O‘g‘rilik)',
  'Sanksiya iltimosnomasi (Firibgarlik)',
]);

@Injectable()
export class TemplatesManagementService implements OnApplicationBootstrap {
  private readonly logger = new Logger(TemplatesManagementService.name);

  async onApplicationBootstrap() {
    await this.seedDefaultTemplatesIfEmpty();
  }

  constructor(
    @InjectRepository(DocumentTemplate)
    private readonly templateRepo: Repository<DocumentTemplate>,
    @InjectRepository(Application)
    private readonly applicationRepo: Repository<Application>,
    @InjectRepository(Transfer)
    private readonly transferRepo: Repository<Transfer>,
    @InjectRepository(SuspectFieldConfig)
    private readonly suspectFieldConfigRepo: Repository<SuspectFieldConfig>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly minioService: MinioService,
    private readonly configService: ConfigService,
    private readonly docxEngine: DocxEngineService,
    @Optional()
    @InjectRepository(DetectedCrime)
    private readonly detectedCrimeRepo?: Repository<DetectedCrime>,
  ) {}

  private async streamToBuffer(stream: AsyncIterable<Uint8Array | Buffer>): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }

  /**
   * Barcha shablonlar ro'yxatini olish (script, scope, category, search bo'yicha)
   */
  async getAllTemplates(
    script: 'lotin' | 'krill' = 'lotin',
    category?: string,
    search?: string,
    scope?: TemplateScope | 'all',
  ): Promise<DocumentTemplateWithDisplayTitle[]> {
    const qb = this.templateRepo.createQueryBuilder('t');

    if (scope && scope !== 'all') {
      qb.andWhere('t.template_scope = :scope', { scope });
    }

    if (category && category !== 'all') {
      qb.andWhere('t.category = :category', { category });
    }

    if (search && search.trim()) {
      qb.andWhere(
        "(LOWER(t.title) LIKE :search OR LOWER(COALESCE(t.title_krill, '')) LIKE :search OR LOWER(COALESCE(t.description, '')) LIKE :search OR LOWER(COALESCE(t.category, '')) LIKE :search)",
        { search: `%${escapeLikePattern(search.toLowerCase().trim())}%` },
      );
    }

    qb.orderBy('t.created_at', 'ASC');
    const templates = await qb.getMany();

    return templates.map((tpl) => {
      const withTitle: DocumentTemplateWithDisplayTitle = tpl;
      withTitle.displayTitle = script === 'krill' && tpl.title_krill ? tpl.title_krill : tpl.title;
      return withTitle;
    });
  }

  /**
   * Bitta shablonni olish
   */
  async getTemplateById(id: string): Promise<DocumentTemplate> {
    const tpl = await this.templateRepo.findOne({ where: { id } });
    if (!tpl) {
      throw new NotFoundException(`Shablon (ID: ${id}) topilmadi`);
    }
    return tpl;
  }

  /**
   * Shablon doirasiga (TemplateScope) mos o'zgaruvchilar lug'atini olish
   */
  async getVariablesDictionary(
    scope?: TemplateScope | string | null,
  ): Promise<TemplateCategoryConfig[]> {
    let customSuspectItems: TemplateVariableItem[] = [];
    try {
      const activeConfigs = await this.suspectFieldConfigRepo.find({
        where: { is_active: true },
        order: { sort_order: 'ASC', created_at: 'ASC' },
      });

      if (activeConfigs.length > 0) {
        customSuspectItems = [
          {
            tag: '{{suspect.details}}',
            rawKey: 'suspect.details',
            label: 'To‘liq ro‘yxat matni (details)',
            modelName: 'Suspect',
            description:
              'Barcha kiritilgan parametrlar matni (masalan: Telegram Username: @tilav_web; Telefon: +998...)',
            sampleValue: 'Telegram Username: @tilav_web; Telegram ID: 12345678',
          },
          {
            tag: '{{#suspect_list}} • {{label}}: {{value}} {{#note}}({{note}}){{/note}}\n{{/suspect_list}}',
            rawKey: 'suspect_list',
            label: 'Parametrlar ro‘yxati sikli (suspect_list)',
            modelName: 'Suspect',
            description: 'Har bir parametrni alohida qatorda chiqarish uchun docx sikli (loop)',
            sampleValue: '• Telegram Username: @tilav_web (Asosiy aloqa)\n• Telegram ID: 12345678',
          },
        ];

        for (const cfg of activeConfigs) {
          customSuspectItems.push({
            tag: `{{suspect.${cfg.key}}}`,
            rawKey: `suspect.${cfg.key}`,
            label: `${cfg.label} (${cfg.key})`,
            modelName: 'Suspect',
            description: cfg.description || `${cfg.label} qiymati`,
            sampleValue: cfg.sample_value || '@username',
          });
          customSuspectItems.push({
            tag: `{{suspect.${cfg.key}_note}}`,
            rawKey: `suspect.${cfg.key}_note`,
            label: `${cfg.label} izohi (${cfg.key}_note)`,
            modelName: 'Suspect',
            description: `${cfg.label} uchun kiritilgan izoh`,
            sampleValue: 'Asosiy kanal',
          });
        }
      }
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      this.logger.warn(`getVariablesDictionary suspect_field_configs olishda xatolik: ${msg}`);
    }

    return getVariablesDictionaryForScope(scope, customSuspectItems);
  }

  /**
   * Noldan bo'sh Word shablonini yaratish
   */
  async createBlankTemplate(
    dto: CreateTemplateDto,
    user?: TemplateActor | null,
  ): Promise<DocumentTemplate> {
    const cleanTitle = (dto.title || '').trim();
    if (!cleanTitle) {
      throw new BadRequestException('Shablon nomi kiritilishi shart');
    }

    const doc = new Document({
      sections: [
        {
          properties: {
            page: {
              margin: { top: 1440, bottom: 1440, left: 1440, right: 1440 },
            },
          },
          children: [new Paragraph({ children: [] })],
        },
      ],
    });

    const buffer = await Packer.toBuffer(doc);
    const cleanFileName = `shablon_${Date.now()}.docx`;
    const fileKey = `templates/${cleanFileName}`;

    const uploaded = await this.minioService.uploadBuffer(
      buffer,
      fileKey,
      DOCX_MIME,
      cleanFileName,
    );

    const docKey = `tpl_${randomUUID().slice(0, 8)}_${Date.now()}`;

    const newTemplate = this.templateRepo.create({
      title: cleanTitle,
      title_krill: dto.title_krill?.trim() || null,
      description: dto.description?.trim() || null,
      category: dto.category?.trim() || null,
      template_scope: dto.template_scope || TemplateScope.APPLICATION_SINGLE,
      file_key: uploaded.key,
      file_name: cleanFileName,
      file_size: buffer.length,
      version: 1,
      doc_key: docKey,
      is_active: true,
      available_tags: [],
      available_tags_krill: [],
      editable_fields: [],
      created_by_id: user?.sub || user?.id || null,
    });

    return this.templateRepo.save(newTemplate);
  }

  /**
   * Kompyuterdan .docx shablon faylini (va ixtiyoriy Kirill faylini) yuklash
   */
  async uploadTemplateFile(
    file: Express.Multer.File,
    dto: CreateTemplateDto,
    user?: TemplateActor | null,
    krillFile?: Express.Multer.File | null,
  ): Promise<DocumentTemplate> {
    if (!file) {
      throw new BadRequestException('Fayl tanlanmadi');
    }

    const ext = file.originalname.split('.').pop()?.toLowerCase();
    if (ext !== 'docx') {
      throw new BadRequestException('Faqat .docx formatidagi fayllar qabul qilinadi');
    }

    const validation = this.docxEngine.validateTemplate(file.buffer);
    if (!validation.valid) {
      throw new BadRequestException(
        `Yuklangan .docx shabloni yaroqsiz: ${validation.errors.join('; ') || 'tuzilma xatosi'}`,
      );
    }

    const cleanFileName = `tpl_${Date.now()}_${file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    const fileKey = `templates/${cleanFileName}`;

    const uploaded = await this.minioService.uploadBuffer(
      file.buffer,
      fileKey,
      DOCX_MIME,
      cleanFileName,
    );

    let krillUploadedKey: string | null = null;
    let krillFileName: string | null = null;
    let krillFileSize = 0;
    let krillDocKey: string | null = null;
    let krillTags: string[] = [];

    if (krillFile) {
      const kExt = krillFile.originalname.split('.').pop()?.toLowerCase();
      if (kExt !== 'docx') {
        throw new BadRequestException('Kirill shabloni ham .docx formatida bo‘lishi shart');
      }
      const kVal = this.docxEngine.validateTemplate(krillFile.buffer);
      if (!kVal.valid) {
        throw new BadRequestException(
          `Yuklangan kirill .docx shabloni yaroqsiz: ${kVal.errors.join('; ') || 'tuzilma xatosi'}`,
        );
      }
      krillTags = kVal.tags;
      krillFileName = `tpl_krill_${Date.now()}_${krillFile.originalname.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
      const kUploaded = await this.minioService.uploadBuffer(
        krillFile.buffer,
        `templates/${krillFileName}`,
        DOCX_MIME,
        krillFileName,
      );
      krillUploadedKey = kUploaded.key;
      krillFileSize = krillFile.size;
      krillDocKey = `tplk_${randomUUID().slice(0, 8)}_${Date.now()}`;
    }

    const docKey = `tpl_${randomUUID().slice(0, 8)}_${Date.now()}`;

    const newTemplate = this.templateRepo.create({
      title: dto.title?.trim() || file.originalname.replace(/\.docx$/i, ''),
      title_krill: dto.title_krill?.trim() || null,
      description: dto.description?.trim() || null,
      category: dto.category?.trim() || null,
      template_scope: dto.template_scope || TemplateScope.APPLICATION_SINGLE,
      file_key: uploaded.key,
      file_name: cleanFileName,
      file_size: file.size,
      file_key_krill: krillUploadedKey,
      file_name_krill: krillFileName,
      file_size_krill: krillFileSize,
      version: 1,
      doc_key: docKey,
      doc_key_krill: krillDocKey,
      is_active: true,
      available_tags: validation.tags,
      available_tags_krill: krillTags,
      editable_fields: [],
      created_by_id: user?.sub || user?.id || null,
    });

    return this.templateRepo.save(newTemplate);
  }

  /**
   * Mavjud shablonning Lotin yoki Kirill .docx fayl variantini yangilash / yuklash
   */
  async uploadTemplateVariant(
    id: string,
    variant: 'lotin' | 'krill',
    file: Express.Multer.File,
  ): Promise<DocumentTemplate> {
    if (!file) {
      throw new BadRequestException('Word (.docx) fayli tanlanmadi');
    }
    const ext = file.originalname.split('.').pop()?.toLowerCase();
    if (ext !== 'docx') {
      throw new BadRequestException('Faqat .docx formatidagi fayllar qabul qilinadi');
    }

    const tpl = await this.getTemplateById(id);
    const validation = this.docxEngine.validateTemplate(file.buffer);
    if (!validation.valid) {
      throw new BadRequestException(
        `Yuklangan .docx shabloni yaroqsiz: ${validation.errors.join('; ') || 'tuzilma xatosi'}`,
      );
    }
    const cleanFileName = `tpl_${variant}_${Date.now()}_${file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    const fileKey = `templates/${cleanFileName}`;

    const uploaded = await this.minioService.uploadBuffer(
      file.buffer,
      fileKey,
      DOCX_MIME,
      cleanFileName,
    );

    if (variant === 'krill') {
      if (tpl.file_key_krill && tpl.file_key_krill !== uploaded.key) {
        await this.minioService.deleteFile(tpl.file_key_krill).catch(() => undefined);
      }
      tpl.file_key_krill = uploaded.key;
      tpl.file_name_krill = cleanFileName;
      tpl.file_size_krill = file.size;
      tpl.available_tags_krill = validation.tags;
      tpl.doc_key_krill = `tplk_${randomUUID().slice(0, 8)}_${Date.now()}`;
    } else {
      if (tpl.file_key && tpl.file_key !== uploaded.key) {
        await this.minioService.deleteFile(tpl.file_key).catch(() => undefined);
      }
      tpl.file_key = uploaded.key;
      tpl.file_name = cleanFileName;
      tpl.file_size = file.size;
      tpl.available_tags = validation.tags;
      tpl.doc_key = `tpl_${randomUUID().slice(0, 8)}_${Date.now()}`;
    }

    tpl.version += 1;
    return this.templateRepo.save(tpl);
  }

  /**
   * Shablon ma'lumotlarini yangilash
   */
  async updateTemplate(id: string, dto: UpdateTemplateDto): Promise<DocumentTemplate> {
    const tpl = await this.getTemplateById(id);

    if (dto.title !== undefined) {
      const nextTitle = dto.title.trim();
      if (!nextTitle) {
        throw new BadRequestException("Shablon nomi bo'sh bo'lishi mumkin emas");
      }
      tpl.title = nextTitle;
    }
    if (dto.title_krill !== undefined) tpl.title_krill = dto.title_krill?.trim() || null;
    if (dto.description !== undefined) tpl.description = dto.description?.trim() || null;
    if (dto.category !== undefined) tpl.category = dto.category?.trim() || null;
    if (dto.template_scope !== undefined) tpl.template_scope = dto.template_scope;
    if (dto.is_active !== undefined) tpl.is_active = dto.is_active;

    return this.templateRepo.save(tpl);
  }

  /**
   * Shablonni o'chirish
   */
  async deleteTemplate(id: string): Promise<boolean> {
    const tpl = await this.getTemplateById(id);
    try {
      await this.minioService.deleteFile(tpl.file_key);
      if (tpl.file_key_krill) {
        await this.minioService.deleteFile(tpl.file_key_krill);
      }
    } catch (e) {
      this.logger.warn(`MinIO faylini o'chirishda ogohlantirish: ${e}`);
    }

    await this.templateRepo.remove(tpl);
    return true;
  }

  /**
   * Agar foydalanuvchi Kirill variantini ONLYOFFICE da tahrirlamoqchi bo'lsa-yu,
   * u hali alohida yaratilmagan bo'lsa, Lotin faylidan boshlang'ich nusxa hosil qiladi.
   */
  private async ensureKrillVariantInitialized(tpl: DocumentTemplate): Promise<DocumentTemplate> {
    if (tpl.file_key_krill) return tpl;

    const lotinStream = await this.minioService.getFileStream(tpl.file_key);
    const lotinBuf = await this.streamToBuffer(lotinStream);

    const krillName = `krill_${Date.now()}_${tpl.file_name}`;
    const krillKey = `templates/${krillName}`;
    const uploaded = await this.minioService.uploadBuffer(lotinBuf, krillKey, DOCX_MIME, krillName);

    tpl.file_key_krill = uploaded.key;
    tpl.file_name_krill = krillName;
    tpl.file_size_krill = lotinBuf.length;
    tpl.doc_key_krill = `tplk_${randomUUID().slice(0, 8)}_${Date.now()}`;
    tpl.available_tags_krill = tpl.available_tags || [];
    return this.templateRepo.save(tpl);
  }

  /**
   * ONLYOFFICE uchun shablonni tahrirlash konfiguratsiyasi (lotin yoki krill varianti)
   */
  async getTemplateEditorConfig(
    id: string,
    user?: TemplateActor | null,
    variant: 'lotin' | 'krill' = 'lotin',
  ) {
    let tpl = await this.getTemplateById(id);

    const canEditTemplate = Boolean(
      user?.role && [Role.SUPER_ADMIN, Role.ADMIN, Role.STAFF, Role.INSPECTOR].includes(user.role),
    );

    if (variant === 'krill' && !tpl.file_key_krill && canEditTemplate) {
      tpl = await this.ensureKrillVariantInitialized(tpl);
    }

    const useKrill = variant === 'krill' && Boolean(tpl.file_key_krill);
    const resourceType = useKrill ? 'tpl_krill' : 'tpl';

    const internalServerHost =
      this.configService.get<string>('ONLYOFFICE_SERVER_INTERNAL_HOST') || 'uvd_app_server:3000';
    const onlyOfficeSecret = getOnlyOfficeJwtSecret(this.configService);
    const signedQuery = createSignedFileAccessQuery(resourceType, tpl.id, onlyOfficeSecret, 3600);

    const variantParam = useKrill ? 'variant=krill&' : '';
    const fileUrl = `http://${internalServerHost}/templates/${tpl.id}/file?${variantParam}${signedQuery}`;
    const callbackUrl = useKrill
      ? `http://${internalServerHost}/templates/${tpl.id}/callback?variant=krill`
      : `http://${internalServerHost}/templates/${tpl.id}/callback`;

    const actorUser = user?.sub
      ? await this.userRepo.findOne({ where: { auth_id: user.sub } })
      : null;

    const userName = actorUser
      ? `${actorUser.first_name || ''} ${actorUser.last_name || ''}`.trim() ||
        user?.username ||
        'Admin'
      : user
        ? `${user.first_name || ''} ${user.last_name || ''}`.trim() || user.username || 'Admin'
        : 'Admin';

    const docKey = useKrill
      ? tpl.doc_key_krill || `tplk_${tpl.id}_${new Date(tpl.updated_at).getTime()}`
      : tpl.doc_key || `tpl_${tpl.id}_${new Date(tpl.updated_at).getTime()}`;

    const displayTitle = useKrill && tpl.title_krill ? tpl.title_krill : tpl.title;

    const editorPayload = {
      documentType: 'word',
      document: {
        fileType: 'docx',
        key: docKey,
        title: `${displayTitle}.docx`,
        url: fileUrl,
        permissions: {
          comment: canEditTemplate,
          copy: true,
          download: true,
          edit: canEditTemplate,
          fillForms: canEditTemplate,
          modifyContentControl: canEditTemplate,
          modifyFilter: canEditTemplate,
          print: true,
          review: canEditTemplate,
        },
      },
      editorConfig: {
        mode: canEditTemplate ? 'edit' : 'view',
        lang: 'ru', // ONLYOFFICE da 'uz' mavjud emasligi sababli 404 oldini olish
        user: {
          id: String(actorUser?.id || user?.sub || 'viewer'),
          name: userName,
        },
        ...(canEditTemplate ? { callbackUrl } : {}),
        customization: {
          autosave: canEditTemplate,
          forcesave: canEditTemplate,
          chat: false,
          comments: canEditTemplate,
          compactHeader: false,
          toolbarNoTabs: false,
          zoom: 100,
        },
      },
    };

    const token = signOnlyOfficeJwt(editorPayload, onlyOfficeSecret);

    return {
      ...editorPayload,
      token,
      templateId: tpl.id,
      templateScope: tpl.template_scope || TemplateScope.APPLICATION_SINGLE,
      variant: useKrill ? 'krill' : 'lotin',
      hasKrillVariant: Boolean(tpl.file_key_krill),
      title: displayTitle,
    };
  }

  verifySignedTemplateFileAccess(
    id: string,
    exp?: string,
    sig?: string,
    variant: 'lotin' | 'krill' = 'lotin',
  ): boolean {
    const onlyOfficeSecret = getOnlyOfficeJwtSecret(this.configService);
    const resourceType = variant === 'krill' ? 'tpl_krill' : 'tpl';
    return verifySignedFileAccessQuery(resourceType, id, exp, sig, onlyOfficeSecret);
  }

  /**
   * Shablon fayli oqimi (OnlyOffice yoki yuklab olish uchun)
   */
  async getTemplateFileStream(id: string, variant: 'lotin' | 'krill' = 'lotin') {
    const tpl = await this.getTemplateById(id);
    const useKrill = variant === 'krill' && Boolean(tpl.file_key_krill);
    const targetKey = useKrill && tpl.file_key_krill ? tpl.file_key_krill : tpl.file_key;
    const stream = await this.minioService.getFileStream(targetKey);
    return {
      stream,
      template: tpl,
      fileName: useKrill && tpl.file_name_krill ? tpl.file_name_krill : tpl.file_name,
    };
  }

  /**
   * ONLYOFFICE dan shablon saqlanganda keladigan callback handler
   */
  async handleTemplateCallback(
    id: string,
    body: Record<string, unknown>,
    req?: Request,
    variant: 'lotin' | 'krill' = 'lotin',
  ): Promise<{ error: number }> {
    const onlyOfficeSecret = getOnlyOfficeJwtSecret(this.configService);
    const verifiedPayload = req
      ? verifyOnlyOfficeCallbackRequest(req, body, onlyOfficeSecret)
      : body;

    const status = verifiedPayload?.status;
    this.logger.log(
      `ONLYOFFICE template callback keldi (Template ID: ${id}, Variant: ${variant}, Status: ${String(status)})`,
    );

    if (status === 2 || status === 6) {
      const downloadUrl = typeof verifiedPayload?.url === 'string' ? verifiedPayload.url : '';
      const callbackKey = typeof verifiedPayload?.key === 'string' ? verifiedPayload.key : '';
      if (!downloadUrl) {
        return { error: 0 };
      }

      try {
        const tpl = await this.getTemplateById(id);
        const isKrill = variant === 'krill' && Boolean(tpl.file_key_krill);
        const expectedKey = isKrill ? tpl.doc_key_krill : tpl.doc_key;

        if (expectedKey && callbackKey !== expectedKey) {
          this.logger.warn(`ONLYOFFICE template callback key mos kelmadi (Template ID: ${id})`);
          return { error: 1 };
        }

        const internalBaseUrl =
          this.configService.get<string>('ONLYOFFICE_INTERNAL_URL') || 'http://uvd_app_onlyoffice';
        const buffer = await fetchSafeOnlyOfficeFile(downloadUrl, internalBaseUrl);

        const targetFileKey = isKrill && tpl.file_key_krill ? tpl.file_key_krill : tpl.file_key;
        const targetFileName = isKrill && tpl.file_name_krill ? tpl.file_name_krill : tpl.file_name;

        await this.minioService.uploadBuffer(buffer, targetFileKey, DOCX_MIME, targetFileName);

        const tags = this.docxEngine.extractTags(buffer);

        tpl.version += 1;
        if (isKrill) {
          tpl.file_size_krill = buffer.length;
          tpl.available_tags_krill = tags;
          tpl.doc_key_krill = `tplk_${randomUUID().slice(0, 8)}_${Date.now()}`;
        } else {
          tpl.file_size = buffer.length;
          tpl.available_tags = tags;
          tpl.doc_key = `tpl_${randomUUID().slice(0, 8)}_${Date.now()}`;
        }
        await this.templateRepo.save(tpl);

        this.logger.log(
          `Shablon (ID: ${id}, ${isKrill ? 'krill' : 'lotin'}) saqlandi (v${tpl.version}, teglar: ${tags.length})`,
        );
      } catch (err) {
        this.logger.error(`ONLYOFFICE shablonini saqlashda xatolik:`, err);
        return { error: 1 };
      }
    }

    return { error: 0 };
  }

  private buildSampleApplication(idx = 1): Application {
    return {
      id: `sample-app-${idx}`,
      application_number: `2026-TEST-00${idx}`,
      description:
        idx % 2 === 1
          ? 'Fuqaro Telegram messenjeri orqali pul ko‘paytirish kanaliga 2 500 000 so‘m o‘tkazib berib aldanganligini bildirgan.'
          : 'Fuqaro Instagram tarmog‘ida onlayn do‘kondan kiyim-kechak buyurtma qilib 1 200 000 so‘m o‘tkazgan va mahsulot kelmagan.',
      officer_notes: 'Telegram-bot orqali qurilma tekshirildi, APK qo‘riqchi o‘rnatildi.',
      date: new Date(),
      citizen: {
        full_name:
          idx % 2 === 1 ? 'Ergashev Sanjar To‘g‘aymurodovich' : 'Karimova Malika Rustam qizi',
        passport: `AA 123456${idx}`,
        pinfl: `3090678123001${idx}`,
        phone_number: `+99890123456${idx}`,
        birth_date: '1988-06-15',
        gender: idx % 2 === 1 ? 'male' : 'female',
        address: 'Mustaqillik ko‘chasi, 12-uy',
        district: { name: idx <= 2 ? 'Qarshi shahri' : 'Koson tumani' },
        neighborhood: { name: 'Mustaqillik MFY' },
        occupation: { name: idx % 2 === 1 ? 'O‘qituvchi' : 'Talaba (OTM)' },
        workplace: {
          name: idx % 2 === 1 ? '3-son umumta’lim maktabi' : 'Qarshi davlat universiteti',
        },
      },
      crime: {
        article: idx % 3 === 0 ? '169-modda' : '168-modda',
        title: idx % 3 === 0 ? 'O‘g‘rilik' : 'Firibgarlik',
        category: 'Mulkka qarshi jinoyatlar',
      },
      crime_method: {
        name: idx % 2 === 1 ? 'Pul ko‘paytirish' : 'Onlayn savdo',
        group_name: 'Ijtimoiy muhandislik',
      },
      awareness_status: {
        name: 'IIB targ‘ibot qilgan, bilmasdan bosgan yoki tashlab bergan',
      },
      application_status: {
        name: 'Jarayonda',
        code: 'PROCESSING',
      },
      district_id: idx <= 2 ? 'dist-qarshi-sh' : 'dist-koson',
      district: { name: idx <= 2 ? 'Qarshi shahri' : 'Koson tumani' },
      card: {
        card_number: '8600123456789012',
        full_name: 'SANJAR ERGASHEV',
        bank: { name: 'O‘zmilliybank' },
      },
      transfer: {
        id: `tr-sample-${idx}`,
        amount: idx % 2 === 1 ? 2500000 : 1200000,
        currency: 'UZS',
        is_transit: false,
        receiver_card: {
          card_number: '9860998877665544',
          full_name: 'ALIEV VALI',
          bank: { name: 'Anorbank' },
        },
        payment_provider: { name: 'Payme' },
      },
      custom_fields: [],
      damages: [],
    } as unknown as Application;
  }

  private buildSampleDetectedCrime(idx = 1): DetectedCrime {
    const isTheft = idx === 1;
    return {
      id: `sample-dc-${idx}`,
      case_number: `2026-JK-00${idx}`,
      kusp_number: `KUSP-10${idx}`,
      title: isTheft
        ? 'Zararli APK orqali bank kartasidan o‘g‘rilik'
        : 'Telegram orqali onlayn savdo firibgarligi',
      description: isTheft
        ? 'Qarshi shahri “Mustaqillik” MFYda yashovchi fuqaro R.Omonovning 9860 0825 **** 0348 raqamli plastik kartasidan zararli APK ilova orqali 1 699 000 so‘m yashirin ravishda yechib olingan.'
        : 'Koson tumani “Gulobod” MFYda yashovchi fuqaro H.Yarashova Instagram orqali kiyim-kechak buyurtma qilib 9860 1266 **** 0258 raqamli kartaga 850 000 so‘m o‘tkazib aldangan.',
      detected_at: new Date(),
      qualification_type: 'CRIMINAL',
      crime: {
        article: isTheft ? '169-modda' : '168-modda',
        title: isTheft ? 'O‘g‘rilik' : 'Firibgarlik',
      },
      crime_part: '3-qismi',
      crime_band: isTheft ? 'b' : 'v',
      crime_method: {
        name: isTheft ? 'Krospay' : 'Onlayn savdo',
      },
      district_id: isTheft ? 'dist-1' : 'dist-2',
      district: { name: isTheft ? 'Qarshi shahri' : 'Koson tumani' },
      neighborhood: { name: isTheft ? 'Mustaqillik MFY' : 'Gulobod MFY' },
      detection_source: { name: 'Tezkor monitoring' },
      investigating_organ: { name: 'Qarshi shahar IIO FMB TB', short_name: 'TB' },
      investigator: { full_name: 'S.Po‘latov', position: 'Katta tergovchi', rank: 'mayor' },
      platform: isTheft ? 'Telegram APK' : 'Instagram',
      estimated_damage: isTheft ? 1699000 : 850000,
      is_solved: !isTheft,
      suspects: isTheft
        ? []
        : [
            {
              role_in_crime: 'KARTA_EGASI',
              detention_status: 'TILXATDA',
              is_repeat_offender: false,
              citizen: {
                full_name: 'Tolipov Ziyodbek Akram o‘g‘li',
                birth_date: '2003-04-17',
                district: { name: 'Qamashi tumani' },
                neighborhood: { name: 'Navoiy MFY' },
              },
            },
          ],
      evidences: [
        {
          evidence_type: 'BANK_CARD',
          title: 'Humo plastik kartasi ko‘chirmasi',
          identifier_value: '9860 1266 **** 0258',
        },
      ],
      measures: [],
    } as unknown as DetectedCrime;
  }

  /**
   * Shablonni sinab ko'rish (Test generatsiya — barcha 5 ta TemplateScope uchun)
   */
  async testGenerateTemplate(
    templateId: string,
    applicationId?: string,
    script: 'lotin' | 'krill' = 'lotin',
    user?: TemplateActor | null,
    detectedCrimeId?: string,
  ): Promise<Buffer> {
    const tpl = await this.getTemplateById(templateId);
    const scope = tpl.template_scope || TemplateScope.APPLICATION_SINGLE;

    const hasDedicatedKrill = Boolean(tpl.file_key_krill);
    const targetFileKey =
      script === 'krill' && tpl.file_key_krill ? tpl.file_key_krill : tpl.file_key;
    const sourceScript: 'lotin' | 'krill' =
      script === 'krill' && hasDedicatedKrill ? 'krill' : 'lotin';

    const stream = await this.minioService.getFileStream(targetFileKey);
    const templateBuffer = await this.streamToBuffer(stream);

    // 1. APPLICATION_BULK
    if (scope === TemplateScope.APPLICATION_BULK) {
      const sampleApps = [1, 2, 3, 4].map((n) => this.buildSampleApplication(n));
      const trMap = new Map<string, Transfer[]>();
      for (const a of sampleApps) {
        if (a.transfer) trMap.set(a.id, [a.transfer]);
      }
      const bulkCtx = buildApplicationsBulkTemplateContext(sampleApps, trMap, user, script);
      return this.docxEngine.renderTemplate(templateBuffer, bulkCtx, {
        sourceScript,
        targetScript: script,
      });
    }

    // 2. DETECTED_CRIME_BULK
    if (scope === TemplateScope.DETECTED_CRIME_BULK) {
      const sampleCrimes = [1, 2, 3].map((n) => this.buildSampleDetectedCrime(n));
      const bulkCtx = buildDetectedCrimesBulkTemplateContext(sampleCrimes, user, script);
      return this.docxEngine.renderTemplate(templateBuffer, bulkCtx, {
        sourceScript,
        targetScript: script,
      });
    }

    // 3. DETECTED_CRIME_SINGLE (yoki UNIVERSAL_SINGLE ga detectedCrimeId uzatilgan bo'lsa)
    if (
      scope === TemplateScope.DETECTED_CRIME_SINGLE ||
      (scope === TemplateScope.UNIVERSAL_SINGLE && detectedCrimeId)
    ) {
      let crimeEntity: DetectedCrime | null = null;
      if (detectedCrimeId && this.detectedCrimeRepo) {
        crimeEntity = await this.detectedCrimeRepo.findOne({
          where: { id: detectedCrimeId, is_deleted: false },
          relations: {
            criminal_case: {
              crime: true,
              crime_method: true,
              district: true,
              cyber_district: true,
              neighborhood: true,
              investigating_organ: true,
              investigator: true,
            },
            detection_source: true,
            crime_status: true,
            suspects: { citizen: { district: true, neighborhood: true } },
            evidences: { seized_from_citizen: true },
          },
        });

        if (crimeEntity && isDistrictScopedRole(user?.role) && user?.sub) {
          const allowedDistrictIds = await getAllowedDistrictIds(
            this.userRepo,
            user as JwtAccessPayload,
          );
          assertDistrictAccess(
            allowedDistrictIds,
            [crimeEntity.cyber_district_id, crimeEntity.district_id].find(
              (d) => !!d && allowedDistrictIds?.includes(d),
            ) ?? crimeEntity.district_id,
            "Siz faqat o'zingizga biriktirilgan tuman jinoyatidan shablon sinay olasiz",
          );
        }
      }

      if (!crimeEntity) {
        crimeEntity = this.buildSampleDetectedCrime(1);
      }

      const crimeCtx = buildDetectedCrimeTemplateContext(crimeEntity, user, script, {});
      return this.docxEngine.renderTemplate(templateBuffer, crimeCtx, {
        sourceScript,
        targetScript: script,
      });
    }

    // 4. APPLICATION_SINGLE va UNIVERSAL_SINGLE (default)
    let application: Application | null = null;
    let transfers: Transfer[] = [];

    if (applicationId) {
      application = await this.applicationRepo.findOne({
        where: { id: applicationId, is_deleted: false },
        relations: {
          citizen: {
            district: true,
            neighborhood: true,
            occupation: true,
            occupation_category: true,
            workplace: true,
          },
          crime: true,
          crime_method: true,
          district: true,
          card: { bank: true },
          transfer: {
            sender_card: { bank: true },
            receiver_card: { bank: true },
            payment_provider: true,
          },
          application_status: true,
          awareness_status: true,
          source: true,
          rejection_reason: true,
          workplace: true,
          parent_application: true,
          root_application: true,
          damages: true,
          custom_fields: {
            citizen: { district: true, neighborhood: true },
            card: { bank: true },
            crime: true,
            district: true,
            transfer: { payment_provider: true },
          },
        },
      });

      if (application && isDistrictScopedRole(user?.role) && user?.sub) {
        const allowedDistrictIds = await getAllowedDistrictIds(
          this.userRepo,
          user as JwtAccessPayload,
        );
        assertDistrictAccess(
          allowedDistrictIds,
          application.district_id,
          "Siz faqat o'zingizga biriktirilgan tuman arizasidan shablon sinay olasiz",
        );
      }

      transfers = await this.transferRepo.find({
        where: { application_id: applicationId },
        relations: {
          sender_card: { bank: true },
          receiver_card: { bank: true },
          payment_provider: true,
        },
      });
    }

    if (!application) {
      application = this.buildSampleApplication(1);
      transfers = application.transfer ? [application.transfer] : [];
    }

    const context = buildTemplateContext(application, transfers, user, script, {});
    return this.docxEngine.renderTemplate(templateBuffer, context, {
      sourceScript,
      targetScript: script,
    });
  }

  /**
   * Boshlang'ich va yangi rasmiy shablonlarni idempotent sinxronlash (Seeder & Upgrader)
   */
  async seedDefaultTemplatesIfEmpty(): Promise<void> {
    try {
      const possibleDirs = [
        path.resolve(process.cwd(), 'templates'),
        path.resolve(process.cwd(), 'server/templates'),
        path.resolve(process.cwd(), 'docx_templates'),
        path.resolve(process.cwd(), '../templates'),
        path.resolve(__dirname, '../../../../../../templates'),
        path.resolve(__dirname, '../../../../../templates'),
      ];

      let baseTemplatesDir = '';
      for (const d of possibleDirs) {
        if (fs.existsSync(d)) {
          baseTemplatesDir = d;
          break;
        }
      }

      const officialArtifacts = await buildOfficialSeedTemplates(baseTemplatesDir || undefined);

      for (const item of officialArtifacts) {
        // 1. template_code bo'yicha allaqachon mavjudligini tekshiramiz
        let existing = await this.templateRepo.findOne({
          where: { template_code: item.template_code },
        });
        if (existing) {
          continue;
        }

        // 2. Eski (template_code = null, version = 1) chala seed qilingan yozuv bo'lsa, uni joyida yangilaymiz
        const legacyUnmodified = await this.templateRepo.findOne({
          where: {
            title: item.title,
            template_code: IsNull(),
            version: 1,
          },
        });
        if (!legacyUnmodified && item.template_scope === TemplateScope.APPLICATION_SINGLE) {
          // Eski seederdagi "Sanksiya iltimosnomasi..." nomlarini ham tekshiramiz
          const candidates = await this.templateRepo.find({
            where: { template_code: IsNull(), version: 1, created_by_id: IsNull() },
          });
          existing =
            candidates.find(
              (c) => c.file_name === item.lotinFileName && LEGACY_BROKEN_SEED_TITLES.has(c.title),
            ) || null;
        } else {
          existing = legacyUnmodified;
        }

        const lotinKey = `templates/official_${item.template_code}_lotin.docx`;
        const krillKey = `templates/official_${item.template_code}_krill.docx`;

        await this.minioService.uploadBuffer(
          item.lotinBuffer,
          lotinKey,
          DOCX_MIME,
          item.lotinFileName,
        );
        await this.minioService.uploadBuffer(
          item.krillBuffer,
          krillKey,
          DOCX_MIME,
          item.krillFileName,
        );

        const lotinTags = this.docxEngine.extractTags(item.lotinBuffer);
        const krillTags = this.docxEngine.extractTags(item.krillBuffer);
        const docKey = `tpl_${randomUUID().slice(0, 8)}_${Date.now()}`;
        const docKeyKrill = `tplk_${randomUUID().slice(0, 8)}_${Date.now()}`;

        if (existing) {
          existing.template_code = item.template_code;
          existing.template_scope = item.template_scope;
          existing.title = item.title;
          existing.title_krill = item.title_krill;
          existing.category = item.category;
          existing.description = item.description;
          existing.file_key = lotinKey;
          existing.file_name = item.lotinFileName;
          existing.file_size = item.lotinBuffer.length;
          existing.doc_key = docKey;
          existing.available_tags = lotinTags;
          existing.file_key_krill = krillKey;
          existing.file_name_krill = item.krillFileName;
          existing.file_size_krill = item.krillBuffer.length;
          existing.doc_key_krill = docKeyKrill;
          existing.available_tags_krill = krillTags;
          existing.editable_fields = item.editable_fields;
          await this.templateRepo.save(existing);
          this.logger.log(`Eski shablon toza teglarga yangilandi: ${existing.title}`);
        } else {
          const created = this.templateRepo.create({
            template_code: item.template_code,
            template_scope: item.template_scope,
            title: item.title,
            title_krill: item.title_krill,
            description: item.description,
            category: item.category,
            file_key: lotinKey,
            file_name: item.lotinFileName,
            file_size: item.lotinBuffer.length,
            doc_key: docKey,
            available_tags: lotinTags,
            file_key_krill: krillKey,
            file_name_krill: item.krillFileName,
            file_size_krill: item.krillBuffer.length,
            doc_key_krill: docKeyKrill,
            available_tags_krill: krillTags,
            editable_fields: item.editable_fields,
            version: 1,
            is_active: true,
          });
          await this.templateRepo.save(created);
          this.logger.log(
            `Rasmiy shablon bazaga kiritildi: ${created.title} [${created.template_scope}]`,
          );
        }
      }
    } catch (e: unknown) {
      this.logger.error(`Shablonlarni seeder qilishda xatolik:`, e);
    }
  }
}

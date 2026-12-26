import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { isUUID } from 'class-validator';
import { randomUUID } from 'crypto';
import { Document, Packer, Paragraph } from 'docx';
import type { Request } from 'express';
import { FindOptionsRelations, In, Repository } from 'typeorm';

import { Role } from '../../../common/enums/role.enum';
import { TemplateScope } from '../../../common/enums/template-scope.enum';
import type { JwtAccessPayload } from '../../../common/types/jwt-payload.interface';
import {
  assertDistrictAccess,
  getAllowedDistrictIds,
  isDistrictScopedRole,
} from '../../../common/utils/district-scope.util';
import { escapeLikePattern } from '../../../common/utils/normalization.util';
import { parseUuidFilterList } from '../../../common/utils/report-filter.util';
import { tashkentDayEnd, tashkentDayStart } from '../../../common/utils/tashkent-date.util';
import { recordEntityChange } from '../../audit/audit-change.helper';
import { getAuditContext, runWithAuditContext } from '../../audit/audit-context';
import { DetectedCrime } from '../../detected-crimes/entities/detected-crime.entity';
import { MinioService } from '../../minio/minio.service';
import { ResponsibilityMatchService } from '../../responsibilities/responsibility-match.service';
import { isMineFlag } from '../../responsibilities/responsibility-match.util';
import { User } from '../../users/user.entity';
import { Application } from '../application.entity';
import { Transfer } from '../transfers/transfer.entity';
import { ApplicationDocument } from './application-document.entity';
import { BulkGenerateDocxDto, MAX_BULK_DOCX_RECORDS } from './dto/bulk-generate-docx.dto';
import { GenerateFromTemplateDto } from './dto/generate-from-template.dto';
import {
  buildApplicationsBulkTemplateContext,
  buildDetectedCrimesBulkTemplateContext,
} from './templates/bulk-template-data.builder';
import { buildDetectedCrimeTemplateContext } from './templates/detected-crime-template-data.builder';
import { DocumentTemplate, type TemplateEditableField } from './templates/document-template.entity';
import { DocxEngineService } from './templates/docx-engine.service';
import {
  buildTemplateContext,
  formatShortDateDots,
  TemplateOfficerUser,
} from './templates/template-data.builder';
import {
  createSignedFileAccessQuery,
  fetchSafeOnlyOfficeFile,
  getOnlyOfficeJwtSecret,
  signOnlyOfficeJwt,
  verifyOnlyOfficeCallbackRequest,
  verifySignedFileAccessQuery,
} from './utils/onlyoffice-security.util';
import { adaptToScript } from './utils/transliterate.util';

export type DocumentActor = Partial<JwtAccessPayload> & TemplateOfficerUser;

export interface AvailableTemplateItem {
  id: string;
  title: string;
  defaultDocTitle: string;
  description: string;
  category: string;
  templateScope: TemplateScope | 'BLANK';
  pageCount: number;
  isDynamic: boolean;
  hasKrillVariant?: boolean;
  availableTags?: string[];
  fields: TemplateEditableField[];
}

const FULL_APPLICATION_RELATIONS: FindOptionsRelations<Application> = {
  citizen: {
    district: true,
    neighborhood: true,
    occupation: true,
    occupation_category: true,
    workplace: true,
  },
  district: true,
  crime: true,
  crime_method: true,
  card: { bank: true, citizen: true },
  transfer: {
    payment_provider: true,
    sender_card: { bank: true },
    receiver_card: { bank: true },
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
};

const FULL_DETECTED_CRIME_RELATIONS: FindOptionsRelations<DetectedCrime> = {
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
  application_status: true,
  suspects: { citizen: { district: true, neighborhood: true } },
  evidences: { seized_from_citizen: true },
};

@Injectable()
export class DocumentsService {
  private readonly logger = new Logger(DocumentsService.name);

  constructor(
    @InjectRepository(ApplicationDocument)
    private readonly documentsRepository: Repository<ApplicationDocument>,
    @InjectRepository(Application)
    private readonly applicationsRepository: Repository<Application>,
    @InjectRepository(DetectedCrime)
    private readonly detectedCrimeRepo: Repository<DetectedCrime>,
    @InjectRepository(User)
    private readonly usersRepository: Repository<User>,
    @InjectRepository(DocumentTemplate)
    private readonly templateRepo: Repository<DocumentTemplate>,
    @InjectRepository(Transfer)
    private readonly transferRepo: Repository<Transfer>,
    private readonly minioService: MinioService,
    private readonly configService: ConfigService,
    private readonly docxEngine: DocxEngineService,
    private readonly responsibilityMatch?: ResponsibilityMatchService,
  ) {}

  private async saveNewDocument(doc: ApplicationDocument): Promise<ApplicationDocument> {
    const saved = await this.documentsRepository.save(doc);
    await this.recordDocumentChange(saved, { old: null, new: saved.title });
    return saved;
  }

  /** Hujjat egasining (murojaat / aniqlangan jinoyat) tarixiga yoziladi */
  private async recordDocumentChange(
    doc: Pick<ApplicationDocument, 'application_id' | 'detected_crime_id'>,
    change: { old: string | null; new: string | null },
    field: 'documents' | 'document_text' = 'documents',
  ): Promise<void> {
    const entityId = doc.application_id ?? doc.detected_crime_id;
    if (!entityId) return;
    await recordEntityChange(this.documentsRepository.manager, {
      entity_type: doc.application_id ? 'application' : 'detected_crime',
      entity_id: entityId,
      action: 'UPDATE',
      changes: { [field]: change },
    });
  }

  /**
   * Word ichidagi tahrir. Callback'ni ONLYOFFICE yuboradi, hodim sessiyasi yo'q: kim tahrirlagani
   * `users` da keladi (muharrir ochilganda berilgan `users.id`).
   */
  private async recordDocumentEdit(
    doc: ApplicationDocument,
    previousVersion: number,
    editors: unknown,
  ): Promise<void> {
    const editorId = Array.isArray(editors)
      ? editors.find((x): x is string => typeof x === 'string' && isUUID(x))
      : undefined;
    const editor = editorId
      ? await this.usersRepository.findOne({
          where: [{ id: editorId }, { auth_id: editorId }],
          relations: { auth: true },
        })
      : null;
    await runWithAuditContext(
      {
        ...getAuditContext(),
        user_id: editor?.auth_id ?? null,
        username: editor?.auth?.username ?? null,
        role: editor?.auth?.role ?? null,
      },
      () =>
        this.recordDocumentChange(
          doc,
          { old: `${doc.title} (v${previousVersion})`, new: `${doc.title} (v${doc.version})` },
          'document_text',
        ),
    );
  }

  private async resolveActorUser(user?: DocumentActor | null): Promise<User | null> {
    if (!user) return null;
    const authId = user.sub || user.id;
    if (!authId) return null;
    try {
      return await this.usersRepository.findOne({ where: { auth_id: authId } });
    } catch {
      return null;
    }
  }

  private async resolveActorUserId(user?: DocumentActor | null): Promise<string | null> {
    if (!user) return null;
    if (user.sub) {
      const dbUser = await this.usersRepository.findOne({ where: { auth_id: user.sub } });
      if (dbUser) return dbUser.id;
    }
    return user.id || null;
  }

  private async assertActorDistrictAccess(
    target: string | null | undefined | Array<string | null>,
    user?: DocumentActor | null,
  ): Promise<void> {
    if (!user?.sub || !isDistrictScopedRole(user.role)) return;
    const allowed = await getAllowedDistrictIds(this.usersRepository, user as JwtAccessPayload);
    // Jinoyat ishida ikki tuman bo'lishi mumkin: biri biriktirilgan bo'lsa yetarli
    const ids = Array.isArray(target) ? target : [target];
    assertDistrictAccess(
      allowed,
      ids.find((d) => !!d && allowed?.includes(d)) ?? ids[0],
      "Siz faqat o'zingizga biriktirilgan tuman(lar) hujjatlariga kira olasiz",
    );
  }

  private async readTemplateBufferAndScript(
    dbTemplate: DocumentTemplate,
    requestedScript: 'lotin' | 'krill',
  ): Promise<{ buffer: Buffer; sourceScript: 'lotin' | 'krill' }> {
    const useKrillFile = requestedScript === 'krill' && Boolean(dbTemplate.file_key_krill);
    const fileKey =
      useKrillFile && dbTemplate.file_key_krill ? dbTemplate.file_key_krill : dbTemplate.file_key;
    const sourceScript: 'lotin' | 'krill' = useKrillFile ? 'krill' : 'lotin';

    const stream = await this.minioService.getFileStream(fileKey);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
    }
    return {
      buffer: Buffer.concat(chunks),
      sourceScript,
    };
  }

  private localizeEditableFields(
    fields: TemplateEditableField[] | null | undefined,
    script: 'lotin' | 'krill',
  ): TemplateEditableField[] {
    if (!Array.isArray(fields) || fields.length === 0) return [];
    return fields.map((f) => ({
      ...f,
      label: script === 'krill' ? f.label_krill || adaptToScript(f.label, 'krill') : f.label,
      placeholder:
        script === 'krill'
          ? f.placeholder_krill || (f.placeholder ? adaptToScript(f.placeholder, 'krill') : '')
          : f.placeholder,
      defaultValue:
        script === 'krill'
          ? f.defaultValueKrill || (f.defaultValue ? adaptToScript(f.defaultValue, 'krill') : '')
          : f.defaultValue,
    }));
  }

  /**
   * Ariza uchun yangi bo'sh rasmiy Word blank yaratish
   */
  async createBlankDocument(
    applicationId: string,
    user?: DocumentActor | null,
    title?: string,
  ): Promise<ApplicationDocument> {
    const application = await this.applicationsRepository.findOne({
      where: { id: applicationId, is_deleted: false },
      relations: {
        citizen: true,
        district: true,
        crime: true,
      },
    });

    if (!application) {
      throw new NotFoundException(`Ariza (ID: ${applicationId}) topilmadi`);
    }

    await this.assertActorDistrictAccess(application.district_id, user);
    const createdById = await this.resolveActorUserId(user);

    const appNumber = application.application_number || 'AR-YANGI';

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
    const cleanDocTitle = title?.trim() || `Rasmiy hujjat - ${appNumber}`;
    const cleanFileName = `${appNumber}_hujjat_${Date.now()}.docx`.replace(/[^a-zA-Z0-9._-]/g, '_');
    const folder = `documents/${applicationId}`;
    const fileKey = `${folder}/${cleanFileName}`;

    const uploaded = await this.minioService.uploadBuffer(
      buffer,
      fileKey,
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      cleanFileName,
    );

    const docKey = `doc_${randomUUID().slice(0, 8)}_${Date.now()}`;

    const appDoc = this.documentsRepository.create({
      application_id: applicationId,
      title: cleanDocTitle,
      file_name: cleanFileName,
      file_key: uploaded.key,
      file_url: uploaded.url,
      file_type: 'docx',
      size: buffer.length,
      version: 1,
      doc_key: docKey,
      created_by_id: createdById,
    });

    return this.saveNewDocument(appDoc);
  }

  private assertValidWordDocumentBuffer(file: Express.Multer.File, ext: string): string {
    if (ext !== 'docx' && ext !== 'doc') {
      throw new BadRequestException(
        'Faqat .docx yoki .doc formatidagi Word hujjatlari ruxsat etiladi',
      );
    }
    const buf = file.buffer;
    if (!buf || buf.length < 4) {
      throw new BadRequestException('Yuklangan hujjat fayli bo‘sh yoki yaroqsiz');
    }
    if (ext === 'docx' && !(buf[0] === 0x50 && buf[1] === 0x4b)) {
      throw new BadRequestException('.docx fayl tuzilmasi (ZIP/PK imzosi) yaroqsiz');
    }
    if (ext === 'doc' && buf.subarray(0, 4).toString('hex') !== 'd0cf11e0') {
      throw new BadRequestException('.doc fayl tuzilmasi (OLE2 imzosi) yaroqsiz');
    }
    return ext === 'doc'
      ? 'application/msword'
      : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  }

  /**
   * Kompyuterdan mavjud Word (.docx / .doc) faylini yuklash va arizaga biriktirish
   */
  async uploadDocument(
    applicationId: string,
    file: Express.Multer.File,
    user?: DocumentActor | null,
    title?: string,
  ): Promise<ApplicationDocument> {
    const application = await this.applicationsRepository.findOne({
      where: { id: applicationId, is_deleted: false },
    });

    if (!application) {
      throw new NotFoundException(`Ariza (ID: ${applicationId}) topilmadi`);
    }

    await this.assertActorDistrictAccess(application.district_id, user);
    const createdById = await this.resolveActorUserId(user);

    if (!file) {
      throw new BadRequestException('Fayl yuborilmadi');
    }

    const appNumber = application.application_number || 'AR-YANGI';
    const ext = file.originalname.split('.').pop()?.toLowerCase() || '';
    const safeMime = this.assertValidWordDocumentBuffer(file, ext);
    const originalNameWithoutExt =
      file.originalname.substring(0, file.originalname.lastIndexOf('.')) || file.originalname;

    const cleanDocTitle = title?.trim() || originalNameWithoutExt;
    const cleanFileName = `${appNumber}_${Date.now()}_${file.originalname}`.replace(
      /[^a-zA-Z0-9._-]/g,
      '_',
    );
    const folder = `documents/${applicationId}`;
    const fileKey = `${folder}/${cleanFileName}`;

    const uploaded = await this.minioService.uploadBuffer(
      file.buffer,
      fileKey,
      safeMime,
      cleanFileName,
    );

    const docKey = `doc_${randomUUID().slice(0, 8)}_${Date.now()}`;

    const appDoc = this.documentsRepository.create({
      application_id: applicationId,
      title: cleanDocTitle,
      file_name: cleanFileName,
      file_key: uploaded.key,
      file_url: uploaded.url,
      file_type: ext,
      size: file.size,
      version: 1,
      doc_key: docKey,
      created_by_id: createdById,
    });

    return this.saveNewDocument(appDoc);
  }

  /**
   * Arizaga tegishli hujjatlar ro'yxati
   */
  async getDocumentsByApplication(
    applicationId: string,
    user?: DocumentActor | null,
  ): Promise<ApplicationDocument[]> {
    if (isDistrictScopedRole(user?.role)) {
      const app = await this.applicationsRepository.findOne({
        where: { id: applicationId, is_deleted: false },
        select: { id: true, district_id: true },
      });
      if (!app) {
        throw new NotFoundException(`Ariza (ID: ${applicationId}) topilmadi`);
      }
      await this.assertActorDistrictAccess(app.district_id, user);
    }

    return this.documentsRepository.find({
      where: { application_id: applicationId },
      order: { created_at: 'DESC' },
    });
  }

  /**
   * Aniqlangan jinoyat uchun bo'sh Word (.docx) hujjat yaratish
   */
  async createBlankForDetectedCrime(
    detectedCrimeId: string,
    user?: DocumentActor | null,
    title?: string,
  ): Promise<ApplicationDocument> {
    const crime = await this.detectedCrimeRepo.findOne({
      where: { id: detectedCrimeId, is_deleted: false },
      relations: { criminal_case: true },
    });
    if (!crime) {
      throw new NotFoundException(`Aniqlangan jinoyat (ID: ${detectedCrimeId}) topilmadi`);
    }
    await this.assertActorDistrictAccess([crime.district_id, crime.cyber_district_id], user);
    const createdById = await this.resolveActorUserId(user);

    const code = crime.case_number || 'AJ-YANGI';
    const doc = new Document({
      sections: [
        {
          properties: {
            page: { margin: { top: 1440, bottom: 1440, left: 1440, right: 1440 } },
          },
          children: [new Paragraph({ children: [] })],
        },
      ],
    });

    const buffer = await Packer.toBuffer(doc);
    const cleanDocTitle = title?.trim() || `Rasmiy hujjat - ${code}`;
    const cleanFileName = `${code}_hujjat_${Date.now()}.docx`.replace(/[^a-zA-Z0-9._-]/g, '_');
    const fileKey = `documents/detected-crimes/${detectedCrimeId}/${cleanFileName}`;

    const uploaded = await this.minioService.uploadBuffer(
      buffer,
      fileKey,
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      cleanFileName,
    );

    const docKey = `doc_${randomUUID().slice(0, 8)}_${Date.now()}`;
    const entity = this.documentsRepository.create({
      application_id: null,
      detected_crime_id: detectedCrimeId,
      title: cleanDocTitle,
      file_name: cleanFileName,
      file_key: uploaded.key,
      file_url: uploaded.url,
      file_type: 'docx',
      size: buffer.length,
      version: 1,
      doc_key: docKey,
      created_by_id: createdById,
    });

    return this.saveNewDocument(entity);
  }

  /**
   * Aniqlangan jinoyatga kompyuterdan Word (.docx / .doc) fayl yuklash
   */
  async uploadForDetectedCrime(
    detectedCrimeId: string,
    file: Express.Multer.File,
    user?: DocumentActor | null,
    title?: string,
  ): Promise<ApplicationDocument> {
    const crime = await this.detectedCrimeRepo.findOne({
      where: { id: detectedCrimeId, is_deleted: false },
      relations: { criminal_case: true },
    });
    if (!crime) {
      throw new NotFoundException(`Aniqlangan jinoyat (ID: ${detectedCrimeId}) topilmadi`);
    }
    await this.assertActorDistrictAccess([crime.district_id, crime.cyber_district_id], user);
    const createdById = await this.resolveActorUserId(user);
    if (!file) {
      throw new BadRequestException('Fayl yuborilmadi');
    }

    const code = crime.case_number || 'AJ-YANGI';
    const ext = file.originalname.split('.').pop()?.toLowerCase() || '';
    const safeMime = this.assertValidWordDocumentBuffer(file, ext);
    const originalNameWithoutExt =
      file.originalname.substring(0, file.originalname.lastIndexOf('.')) || file.originalname;

    const cleanDocTitle = title?.trim() || originalNameWithoutExt;
    const cleanFileName = `${code}_${Date.now()}_${file.originalname}`.replace(
      /[^a-zA-Z0-9._-]/g,
      '_',
    );
    const fileKey = `documents/detected-crimes/${detectedCrimeId}/${cleanFileName}`;

    const uploaded = await this.minioService.uploadBuffer(
      file.buffer,
      fileKey,
      safeMime,
      cleanFileName,
    );

    const docKey = `doc_${randomUUID().slice(0, 8)}_${Date.now()}`;
    const entity = this.documentsRepository.create({
      application_id: null,
      detected_crime_id: detectedCrimeId,
      title: cleanDocTitle,
      file_name: cleanFileName,
      file_key: uploaded.key,
      file_url: uploaded.url,
      file_type: ext,
      size: file.size,
      version: 1,
      doc_key: docKey,
      created_by_id: createdById,
    });

    return this.saveNewDocument(entity);
  }

  /**
   * Aniqlangan jinoyatga tegishli Word hujjatlar ro'yxati
   */
  async getDocumentsByDetectedCrime(
    detectedCrimeId: string,
    user?: DocumentActor | null,
  ): Promise<ApplicationDocument[]> {
    if (isDistrictScopedRole(user?.role)) {
      const crime = await this.detectedCrimeRepo.findOne({
        where: { id: detectedCrimeId, is_deleted: false },
        relations: { criminal_case: true },
      });
      if (!crime) {
        throw new NotFoundException(`Aniqlangan jinoyat (ID: ${detectedCrimeId}) topilmadi`);
      }
      await this.assertActorDistrictAccess([crime.district_id, crime.cyber_district_id], user);
    }

    return this.documentsRepository.find({
      where: { detected_crime_id: detectedCrimeId },
      order: { created_at: 'DESC' },
    });
  }

  /**
   * Bitta hujjatni ID bo'yicha olish
   */
  async getDocumentById(id: string, user?: DocumentActor | null): Promise<ApplicationDocument> {
    const doc = await this.documentsRepository.findOne({
      where: { id },
      relations: {
        application: true,
        detected_crime: true,
      },
    });

    if (!doc || doc.application?.is_deleted || doc.detected_crime?.is_deleted) {
      throw new NotFoundException(`Hujjat (ID: ${id}) topilmadi`);
    }

    if (isDistrictScopedRole(user?.role)) {
      const targetDistrictId = doc.application?.district_id ?? doc.detected_crime?.district_id;
      await this.assertActorDistrictAccess(targetDistrictId, user);
    }

    return doc;
  }

  /**
   * ONLYOFFICE uchun tahrirlash/ko'rish konfiguratsiyasini shakllantirish
   */
  async getDocumentEditorConfig(id: string, user?: DocumentActor | null) {
    const doc = await this.getDocumentById(id, user);

    const internalServerHost =
      this.configService.get<string>('ONLYOFFICE_SERVER_INTERNAL_HOST') || 'uvd_app_server:3000';
    const onlyOfficeSecret = getOnlyOfficeJwtSecret(this.configService);
    const signedQuery = createSignedFileAccessQuery('doc', doc.id, onlyOfficeSecret, 3600);

    const fileUrl = `http://${internalServerHost}/documents/${doc.id}/file?${signedQuery}`;
    const callbackUrl = `http://${internalServerHost}/documents/${doc.id}/callback`;

    const actorUser = user?.sub
      ? await this.usersRepository.findOne({ where: { auth_id: user.sub } })
      : null;

    const userName = actorUser
      ? `${actorUser.first_name || ''} ${actorUser.last_name || ''}`.trim() ||
        user?.username ||
        'Xodim'
      : user
        ? `${user.first_name || ''} ${user.last_name || ''}`.trim() || user.username || 'Xodim'
        : 'Xodim';

    const canEdit = Boolean(
      user?.role &&
      [
        Role.SUPER_ADMIN,
        Role.ADMIN,
        Role.STAFF,
        Role.DISTRICT_OFFICER,
        Role.INSPECTOR,
        Role.OPERATOR,
      ].includes(user.role),
    );

    const docKey = doc.doc_key || `doc_${doc.id}_${new Date(doc.updated_at).getTime()}`;

    const editorPayload = {
      documentType: 'word',
      document: {
        fileType: doc.file_type || 'docx',
        key: docKey,
        title:
          doc.file_name.endsWith('.docx') || doc.file_name.endsWith('.doc')
            ? doc.file_name
            : `${doc.title}.${doc.file_type || 'docx'}`,
        url: fileUrl,
        permissions: {
          comment: canEdit,
          copy: true,
          download: true,
          edit: canEdit,
          fillForms: canEdit,
          modifyContentControl: canEdit,
          modifyFilter: canEdit,
          print: true,
          review: canEdit,
          chat: false,
        },
      },
      editorConfig: {
        ...(canEdit ? { callbackUrl } : {}),
        user: {
          id: String(actorUser?.id || user?.sub || `user_${doc.id.slice(0, 8)}`),
          name: userName,
        },
        mode: canEdit ? 'edit' : 'view',
        lang: 'ru',
        coEditing: {
          mode: 'fast',
          change: canEdit,
        },
        customization: {
          uiTheme: 'theme-classic-light',
          autosave: canEdit,
          forcesave: canEdit,
          chat: false,
          comments: canEdit,
          help: false,
          toolbarNoTabs: false,
          compactHeader: false,
          feedback: false,
        },
      },
    };

    const token = signOnlyOfficeJwt(editorPayload, onlyOfficeSecret);

    return {
      ...editorPayload,
      token,
      documentId: doc.id,
      applicationId: doc.application_id,
      detectedCrimeId: doc.detected_crime_id,
      title: doc.title,
    };
  }

  verifySignedFileAccess(id: string, exp?: string, sig?: string): boolean {
    const onlyOfficeSecret = getOnlyOfficeJwtSecret(this.configService);
    return verifySignedFileAccessQuery('doc', id, exp, sig, onlyOfficeSecret);
  }

  /**
   * ONLYOFFICE dan hujjat saqlanganda keladigan callback handler
   */
  async handleCallback(
    id: string,
    body: Record<string, unknown>,
    req?: Request,
  ): Promise<{ error: number }> {
    const onlyOfficeSecret = getOnlyOfficeJwtSecret(this.configService);
    const verifiedPayload = req
      ? verifyOnlyOfficeCallbackRequest(req, body, onlyOfficeSecret)
      : body;

    const status = verifiedPayload?.status;
    this.logger.log(`ONLYOFFICE callback keldi (Doc ID: ${id}, Status: ${String(status)})`);

    if (status === 2 || status === 6) {
      const downloadUrl = typeof verifiedPayload?.url === 'string' ? verifiedPayload.url : '';
      const callbackKey = typeof verifiedPayload?.key === 'string' ? verifiedPayload.key : '';
      if (!downloadUrl) {
        this.logger.warn(`Callbackda status ${status} bo'lsa-da yuklab olish URL si yo'q`);
        return { error: 0 };
      }

      try {
        const doc = await this.getDocumentById(id);
        if (doc.doc_key && callbackKey !== doc.doc_key) {
          this.logger.warn(`ONLYOFFICE callback key mos kelmadi (Doc ID: ${id})`);
          return { error: 1 };
        }

        const internalBaseUrl =
          this.configService.get<string>('ONLYOFFICE_INTERNAL_URL') || 'http://uvd_app_onlyoffice';
        const buffer = await fetchSafeOnlyOfficeFile(downloadUrl, internalBaseUrl);

        await this.minioService.uploadBuffer(
          buffer,
          doc.file_key,
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          doc.file_name,
        );

        const previousVersion = doc.version;
        doc.version += 1;
        doc.size = buffer.length;
        doc.doc_key = `doc_${randomUUID().slice(0, 8)}_${Date.now()}`;
        await this.documentsRepository.save(doc);
        await this.recordDocumentEdit(doc, previousVersion, verifiedPayload?.users);

        this.logger.log(
          `Hujjat (ID: ${id}) muvaffaqiyatli saqlandi va yangilandi (v${doc.version}, hajmi: ${doc.size} bayt)`,
        );
      } catch (err) {
        this.logger.error(`ONLYOFFICE hujjatini saqlashda xatolik yuz berdi:`, err);
        return { error: 1 };
      }
    }

    return { error: 0 };
  }

  /**
   * Hujjat faylini oqim (stream) sifatida berish
   */
  async getFileStream(id: string, user?: DocumentActor | null) {
    const doc = await this.getDocumentById(id, user);
    const stream = await this.minioService.getFileStream(doc.file_key);
    return {
      stream,
      document: doc,
    };
  }

  /**
   * Hujjatni o'chirish
   */
  async deleteDocument(id: string, user?: DocumentActor | null): Promise<boolean> {
    const doc = await this.getDocumentById(id, user);
    try {
      await this.minioService.deleteFile(doc.file_key);
    } catch (e) {
      this.logger.warn(`MinIO dan faylni o'chirishda ogohlantirish: ${e}`);
    }

    const { title } = doc;
    await this.documentsRepository.remove(doc);
    await this.recordDocumentChange(doc, { old: title, new: null });
    return true;
  }

  /**
   * Tizimdagi mavjud shablonlar ro'yxatini (maqsad va rejimga qarab filtrlangan holda) olish
   */
  async getAvailableTemplates(
    script: 'lotin' | 'krill' = 'lotin',
    target: 'application' | 'detected_crime' = 'application',
    mode: 'single' | 'bulk' = 'single',
  ): Promise<AvailableTemplateItem[]> {
    const allowedScopes: TemplateScope[] =
      mode === 'bulk'
        ? target === 'detected_crime'
          ? [TemplateScope.DETECTED_CRIME_BULK]
          : [TemplateScope.APPLICATION_BULK]
        : target === 'detected_crime'
          ? [TemplateScope.DETECTED_CRIME_SINGLE, TemplateScope.UNIVERSAL_SINGLE]
          : [TemplateScope.APPLICATION_SINGLE, TemplateScope.UNIVERSAL_SINGLE];

    let dynamicTemplates: AvailableTemplateItem[] = [];
    try {
      const dbTemplates = await this.templateRepo.find({
        where: {
          is_active: true,
          template_scope: In(allowedScopes),
        },
        order: { created_at: 'ASC' },
      });

      dynamicTemplates = dbTemplates.map((t) => {
        const localizedTitle = script === 'krill' && t.title_krill ? t.title_krill : t.title;
        const shortDefaultTitle = localizedTitle.split('(')[0].trim() || localizedTitle;
        const tags =
          script === 'krill' &&
          Array.isArray(t.available_tags_krill) &&
          t.available_tags_krill.length > 0
            ? t.available_tags_krill
            : t.available_tags || [];

        return {
          id: t.id,
          title: localizedTitle,
          defaultDocTitle: shortDefaultTitle,
          description: t.description || '',
          category: t.category || 'Shablon',
          templateScope: t.template_scope || TemplateScope.APPLICATION_SINGLE,
          pageCount: 1,
          isDynamic: true,
          hasKrillVariant: Boolean(t.file_key_krill),
          availableTags: tags,
          fields: this.localizeEditableFields(t.editable_fields, script),
        };
      });
    } catch (e) {
      this.logger.warn(`Baza shablonlarini yuklashda ogohlantirish: ${e}`);
    }

    if (mode === 'bulk') {
      return dynamicTemplates;
    }

    const blank: AvailableTemplateItem = {
      id: 'blank',
      title: script === 'krill' ? 'Бўш Word ҳужжат (шаблонсиз)' : 'Bo‘sh Word hujjat (shablonsiz)',
      defaultDocTitle: script === 'krill' ? 'Янги ҳужжат' : 'Yangi hujjat',
      description:
        script === 'krill'
          ? 'Ҳеч қандай ёзувсиз бўм-бўш тоза Word blank яратиш ва ONLYOFFICE да эркин ёзиш'
          : 'Hech qanday yozuvsiz bo‘m-bo‘sh toza Word blank yaratish va ONLYOFFICE da erkin yozish',
      category: 'Bo‘sh blank',
      templateScope: 'BLANK',
      pageCount: 1,
      isDynamic: false,
      fields: [],
    };

    return [blank, ...dynamicTemplates];
  }

  private async resolveDbTemplateOrThrow(
    templateId: string,
    allowedScopes: TemplateScope[],
  ): Promise<DocumentTemplate> {
    let dbTemplate: DocumentTemplate | null = null;
    try {
      dbTemplate = await this.templateRepo.findOne({ where: { id: templateId } });
    } catch {
      dbTemplate = null;
    }

    if (!dbTemplate) {
      throw new BadRequestException(`Shablon topilmadi: ${templateId}`);
    }

    const actualScope = dbTemplate.template_scope || TemplateScope.APPLICATION_SINGLE;
    if (!allowedScopes.includes(actualScope)) {
      throw new BadRequestException(
        `Tanlangan shablon turi (${actualScope}) ushbu amal uchun mos emas`,
      );
    }

    return dbTemplate;
  }

  /**
   * Tanlangan shablon uchun ariza ma'lumotlarini avtomatik to'ldirib berish (Preview)
   */
  async getTemplatePreview(
    applicationId: string,
    templateId: string,
    script: 'lotin' | 'krill' = 'lotin',
    user?: DocumentActor | null,
  ) {
    const application = await this.applicationsRepository.findOne({
      where: { id: applicationId, is_deleted: false },
      relations: FULL_APPLICATION_RELATIONS,
    });

    if (!application) {
      throw new NotFoundException(`Ariza (ID: ${applicationId}) topilmadi`);
    }

    await this.assertActorDistrictAccess(application.district_id, user);

    if (templateId === 'blank') {
      return {
        template: {
          id: 'blank',
          title:
            script === 'krill' ? 'Бўш Word ҳужжат (шаблонсиз)' : 'Bo‘sh Word hujjat (shablonsiz)',
          defaultDocTitle: script === 'krill' ? 'Янги ҳужжат' : 'Yangi hujjat',
          description:
            script === 'krill'
              ? 'Ҳеч қандай ёзувсиз бўм-бўш тоза Word blank яратиш ва ONLYOFFICE да эркин ёзиш'
              : 'Hech qanday yozuvsiz bo‘m-bo‘sh toza Word blank yaratish va ONLYOFFICE da erkin yozish',
          category: 'Bo‘sh blank',
          templateScope: 'BLANK',
          pageCount: 1,
          isDynamic: false,
          fields: [],
        },
        prefilledData: {},
        script,
        applicationNumber: application.application_number,
      };
    }

    const dbTemplate = await this.resolveDbTemplateOrThrow(templateId, [
      TemplateScope.APPLICATION_SINGLE,
      TemplateScope.UNIVERSAL_SINGLE,
    ]);

    const transfers = await this.transferRepo.find({
      where: { application_id: applicationId },
      relations: {
        sender_card: { bank: true },
        receiver_card: { bank: true },
        payment_provider: true,
      },
    });

    const officerUser = await this.resolveActorUser(user);
    const context = buildTemplateContext(application, transfers, officerUser || user, script);

    const localizedFields = this.localizeEditableFields(dbTemplate.editable_fields, script);
    const prefilledData: Record<string, string> = {};
    for (const f of localizedFields) {
      const fromCtx = context[f.key];
      prefilledData[f.key] =
        typeof fromCtx === 'string' && fromCtx.trim() ? fromCtx : f.defaultValue || '';
    }

    const localizedTitle =
      script === 'krill' && dbTemplate.title_krill ? dbTemplate.title_krill : dbTemplate.title;

    return {
      template: {
        id: dbTemplate.id,
        title: localizedTitle,
        defaultDocTitle: localizedTitle.split('(')[0].trim() || localizedTitle,
        description: dbTemplate.description || '',
        category: dbTemplate.category || 'Shablon',
        templateScope: dbTemplate.template_scope || TemplateScope.APPLICATION_SINGLE,
        pageCount: 1,
        isDynamic: true,
        hasKrillVariant: Boolean(dbTemplate.file_key_krill),
        availableTags: dbTemplate.available_tags || [],
        fields: localizedFields,
      },
      prefilledData,
      script,
      applicationNumber: application.application_number,
    };
  }

  /**
   * Shablon asosida Ariza uchun avtomatik to'ldirilgan Word (.docx) hujjati yaratish
   */
  async createFromTemplate(
    applicationId: string,
    dto: GenerateFromTemplateDto,
    user?: DocumentActor | null,
  ): Promise<ApplicationDocument> {
    const script = dto.script || 'lotin';

    if (dto.templateId === 'blank') {
      const cleanTitle = dto.title?.trim() || (script === 'krill' ? 'Янги ҳужжат' : 'Yangi hujjat');
      return this.createBlankDocument(applicationId, user, cleanTitle);
    }

    const dbTemplate = await this.resolveDbTemplateOrThrow(dto.templateId, [
      TemplateScope.APPLICATION_SINGLE,
      TemplateScope.UNIVERSAL_SINGLE,
    ]);

    const application = await this.applicationsRepository.findOne({
      where: { id: applicationId, is_deleted: false },
      relations: FULL_APPLICATION_RELATIONS,
    });

    if (!application) {
      throw new NotFoundException(`Ariza (ID: ${applicationId}) topilmadi`);
    }

    await this.assertActorDistrictAccess(application.district_id, user);

    const transfers = await this.transferRepo.find({
      where: { application_id: applicationId },
      relations: {
        sender_card: { bank: true },
        receiver_card: { bank: true },
        payment_provider: true,
      },
    });

    const officerUser = await this.resolveActorUser(user);

    // Editable maydonlarning default qiymatlarini birlashtiramiz
    const mergedCustomData: Record<string, string> = {};
    for (const f of this.localizeEditableFields(dbTemplate.editable_fields, script)) {
      if (f.defaultValue) {
        mergedCustomData[f.key] = f.defaultValue;
      }
    }
    if (dto.customData) {
      for (const [k, v] of Object.entries(dto.customData)) {
        if (typeof v === 'string') {
          mergedCustomData[k] = v;
        }
      }
    }

    const context = buildTemplateContext(
      application,
      transfers,
      officerUser || user,
      script,
      mergedCustomData,
    );

    const { buffer: templateBuffer, sourceScript } = await this.readTemplateBufferAndScript(
      dbTemplate,
      script,
    );

    const generatedBuffer = this.docxEngine.renderTemplate(templateBuffer, context, {
      sourceScript,
      targetScript: script,
    });

    const defaultDocTitle =
      dto.title?.trim() ||
      (script === 'krill' && dbTemplate.title_krill ? dbTemplate.title_krill : dbTemplate.title);

    const appNumber = application.application_number || 'YANGI';
    const safeTitlePart = defaultDocTitle
      .replace(/[^a-zA-Z0-9а-яА-ЯўқғҳЎҚҒҲ._-]/g, '_')
      .replace(/_+/g, '_')
      .slice(0, 40);
    const cleanFileName = `${appNumber}_${safeTitlePart}_${Date.now()}.docx`;
    const uploadFileKey = `documents/${applicationId}/${cleanFileName}`;

    const uploaded = await this.minioService.uploadBuffer(
      generatedBuffer,
      uploadFileKey,
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      cleanFileName,
    );

    const docKey = `doc_${randomUUID().slice(0, 8)}_${Date.now()}`;
    const createdById = officerUser?.id ?? (await this.resolveActorUserId(user));

    const appDoc = this.documentsRepository.create({
      application_id: applicationId,
      title: defaultDocTitle,
      file_name: cleanFileName,
      file_key: uploaded.key,
      file_url: uploaded.url,
      file_type: 'docx',
      size: generatedBuffer.length,
      version: 1,
      doc_key: docKey,
      created_by_id: createdById,
    });

    const saved = await this.saveNewDocument(appDoc);
    this.logger.log(`Shablondan ariza hujjati yaratildi: ${saved.title} (ID: ${saved.id})`);
    return saved;
  }

  /**
   * Aniqlangan jinoyat uchun shablon preview
   */
  async getDetectedCrimeTemplatePreview(
    detectedCrimeId: string,
    templateId: string,
    script: 'lotin' | 'krill' = 'lotin',
    user?: DocumentActor | null,
  ) {
    const crime = await this.detectedCrimeRepo.findOne({
      where: { id: detectedCrimeId, is_deleted: false },
      relations: FULL_DETECTED_CRIME_RELATIONS,
    });

    if (!crime) {
      throw new NotFoundException(`Aniqlangan jinoyat (ID: ${detectedCrimeId}) topilmadi`);
    }

    await this.assertActorDistrictAccess([crime.district_id, crime.cyber_district_id], user);

    if (templateId === 'blank') {
      return {
        template: {
          id: 'blank',
          title:
            script === 'krill' ? 'Бўш Word ҳужжат (шаблонсиз)' : 'Bo‘sh Word hujjat (shablonsiz)',
          defaultDocTitle: script === 'krill' ? 'Янги ҳужжат' : 'Yangi hujjat',
          description: '',
          category: 'Bo‘sh blank',
          templateScope: 'BLANK',
          pageCount: 1,
          isDynamic: false,
          fields: [],
        },
        prefilledData: {},
        script,
        caseNumber: crime.case_number,
      };
    }

    const dbTemplate = await this.resolveDbTemplateOrThrow(templateId, [
      TemplateScope.DETECTED_CRIME_SINGLE,
      TemplateScope.UNIVERSAL_SINGLE,
    ]);

    const officerUser = await this.resolveActorUser(user);
    const context = buildDetectedCrimeTemplateContext(crime, officerUser || user, script);

    const localizedFields = this.localizeEditableFields(dbTemplate.editable_fields, script);
    const prefilledData: Record<string, string> = {};
    for (const f of localizedFields) {
      const fromCtx = context[f.key];
      prefilledData[f.key] =
        typeof fromCtx === 'string' && fromCtx.trim() ? fromCtx : f.defaultValue || '';
    }

    const localizedTitle =
      script === 'krill' && dbTemplate.title_krill ? dbTemplate.title_krill : dbTemplate.title;

    return {
      template: {
        id: dbTemplate.id,
        title: localizedTitle,
        defaultDocTitle: localizedTitle.split('(')[0].trim() || localizedTitle,
        description: dbTemplate.description || '',
        category: dbTemplate.category || 'Shablon',
        templateScope: dbTemplate.template_scope || TemplateScope.DETECTED_CRIME_SINGLE,
        pageCount: 1,
        isDynamic: true,
        hasKrillVariant: Boolean(dbTemplate.file_key_krill),
        availableTags: dbTemplate.available_tags || [],
        fields: localizedFields,
      },
      prefilledData,
      script,
      caseNumber: crime.case_number,
    };
  }

  /**
   * Shablon asosida Aniqlangan jinoyat uchun Word (.docx) hujjati yaratish
   */
  async createFromTemplateForDetectedCrime(
    detectedCrimeId: string,
    dto: GenerateFromTemplateDto,
    user?: DocumentActor | null,
  ): Promise<ApplicationDocument> {
    const script = dto.script || 'lotin';

    if (dto.templateId === 'blank') {
      const cleanTitle = dto.title?.trim() || (script === 'krill' ? 'Янги ҳужжат' : 'Yangi hujjat');
      return this.createBlankForDetectedCrime(detectedCrimeId, user, cleanTitle);
    }

    const dbTemplate = await this.resolveDbTemplateOrThrow(dto.templateId, [
      TemplateScope.DETECTED_CRIME_SINGLE,
      TemplateScope.UNIVERSAL_SINGLE,
    ]);

    const crime = await this.detectedCrimeRepo.findOne({
      where: { id: detectedCrimeId, is_deleted: false },
      relations: FULL_DETECTED_CRIME_RELATIONS,
    });

    if (!crime) {
      throw new NotFoundException(`Aniqlangan jinoyat (ID: ${detectedCrimeId}) topilmadi`);
    }

    await this.assertActorDistrictAccess([crime.district_id, crime.cyber_district_id], user);

    const officerUser = await this.resolveActorUser(user);
    const mergedCustomData: Record<string, string> = {};
    for (const f of this.localizeEditableFields(dbTemplate.editable_fields, script)) {
      if (f.defaultValue) {
        mergedCustomData[f.key] = f.defaultValue;
      }
    }
    if (dto.customData) {
      for (const [k, v] of Object.entries(dto.customData)) {
        if (typeof v === 'string') {
          mergedCustomData[k] = v;
        }
      }
    }

    const context = buildDetectedCrimeTemplateContext(
      crime,
      officerUser || user,
      script,
      mergedCustomData,
    );

    const { buffer: templateBuffer, sourceScript } = await this.readTemplateBufferAndScript(
      dbTemplate,
      script,
    );

    const generatedBuffer = this.docxEngine.renderTemplate(templateBuffer, context, {
      sourceScript,
      targetScript: script,
    });

    const defaultDocTitle =
      dto.title?.trim() ||
      (script === 'krill' && dbTemplate.title_krill ? dbTemplate.title_krill : dbTemplate.title);

    const code = crime.case_number || crime.kusp_number || 'AJ';
    const safeTitlePart = defaultDocTitle
      .replace(/[^a-zA-Z0-9а-яА-ЯўқғҳЎҚҒҲ._-]/g, '_')
      .replace(/_+/g, '_')
      .slice(0, 40);
    const cleanFileName = `${code}_${safeTitlePart}_${Date.now()}.docx`.replace(
      /[^a-zA-Z0-9а-яА-ЯўқғҳЎҚҒҲ._-]/g,
      '_',
    );
    const uploadFileKey = `documents/detected-crimes/${detectedCrimeId}/${cleanFileName}`;

    const uploaded = await this.minioService.uploadBuffer(
      generatedBuffer,
      uploadFileKey,
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      cleanFileName,
    );

    const docKey = `doc_${randomUUID().slice(0, 8)}_${Date.now()}`;
    const createdById = officerUser?.id ?? (await this.resolveActorUserId(user));

    const entity = this.documentsRepository.create({
      application_id: null,
      detected_crime_id: detectedCrimeId,
      title: defaultDocTitle,
      file_name: cleanFileName,
      file_key: uploaded.key,
      file_url: uploaded.url,
      file_type: 'docx',
      size: generatedBuffer.length,
      version: 1,
      doc_key: docKey,
      created_by_id: createdById,
    });

    const saved = await this.saveNewDocument(entity);
    this.logger.log(
      `Shablondan aniqlangan jinoyat hujjati yaratildi: ${saved.title} (ID: ${saved.id})`,
    );
    return saved;
  }

  /**
   * Bir nechta Arizalar (10–500 ta) uchun yig'ma .docx hisobot yaratish
   */
  async bulkGenerateApplicationsDocx(
    dto: BulkGenerateDocxDto,
    user?: DocumentActor | null,
  ): Promise<{ buffer: Buffer; fileName: string; count: number }> {
    const script = dto.script || 'lotin';
    const dbTemplate = await this.resolveDbTemplateOrThrow(dto.templateId, [
      TemplateScope.APPLICATION_BULK,
    ]);

    const isDistrictOfficer = Boolean(user?.sub && isDistrictScopedRole(user.role));
    const allowedDistrictIds = isDistrictOfficer
      ? await getAllowedDistrictIds(this.usersRepository, user as JwtAccessPayload)
      : null;

    const mode = dto.selectionMode || (dto.ids && dto.ids.length > 0 ? 'ids' : 'filter');
    let targetIds: string[] = [];

    if (mode === 'ids') {
      const rawIds = Array.isArray(dto.ids) ? Array.from(new Set(dto.ids)) : [];
      if (rawIds.length === 0) {
        throw new BadRequestException('Kamida bitta ariza tanlanishi shart');
      }
      if (rawIds.length > MAX_BULK_DOCX_RECORDS) {
        throw new BadRequestException(
          `Bir martada ko‘pi bilan ${MAX_BULK_DOCX_RECORDS} ta ariza tanlash mumkin`,
        );
      }
      targetIds = rawIds;
    } else {
      const filters = dto.filters || {};
      const qb = this.applicationsRepository
        .createQueryBuilder('app')
        .leftJoin('app.citizen', 'citizen')
        .leftJoin('app.card', 'card')
        .leftJoin('app.application_status', 'app_status')
        .select(['app.id', 'app.date', 'app.created_at'])
        .where('app.is_deleted = false');

      if (allowedDistrictIds !== null) {
        if (allowedDistrictIds.length === 0) {
          throw new BadRequestException('Sizga biriktirilgan tuman topilmadi');
        }
        qb.andWhere('app.district_id IN (:...allowedDistrictIds)', { allowedDistrictIds });
      }

      if (typeof filters.district_id === 'string' && filters.district_id.trim()) {
        qb.andWhere('app.district_id = :district_id', { district_id: filters.district_id.trim() });
      }
      if (typeof filters.crime_id === 'string' && filters.crime_id.trim()) {
        const crimeIds = parseUuidFilterList(filters.crime_id);
        if (crimeIds.length === 1) {
          qb.andWhere('app.crime_id = :crime_id', { crime_id: crimeIds[0] });
        } else if (crimeIds.length > 1) {
          qb.andWhere('app.crime_id IN (:...crime_ids)', { crime_ids: crimeIds });
        } else {
          qb.andWhere('app.crime_id = :crime_id', { crime_id: filters.crime_id.trim() });
        }
      }
      if (typeof filters.crime_method_id === 'string' && filters.crime_method_id.trim()) {
        qb.andWhere('app.crime_method_id = :crime_method_id', {
          crime_method_id: filters.crime_method_id.trim(),
        });
      }
      if (typeof filters.status_id === 'string' && filters.status_id.trim()) {
        qb.andWhere('app.status_id = :status_id', { status_id: filters.status_id.trim() });
      } else if (typeof filters.status === 'string' && filters.status.trim()) {
        qb.andWhere('(app.status = :status OR app_status.name = :status)', {
          status: filters.status.trim(),
        });
      }
      if (typeof filters.awareness_status_id === 'string' && filters.awareness_status_id.trim()) {
        qb.andWhere('app.awareness_status_id = :awareness_status_id', {
          awareness_status_id: filters.awareness_status_id.trim(),
        });
      }
      if (typeof filters.repeat_type === 'string' && filters.repeat_type.trim()) {
        qb.andWhere('app.repeat_type = :repeat_type', { repeat_type: filters.repeat_type.trim() });
      }
      if (typeof filters.row_color === 'string' && filters.row_color.trim()) {
        const rc = filters.row_color.trim().toLowerCase();
        if (rc === 'any') {
          qb.andWhere('app.row_color IS NOT NULL');
        } else if (rc === 'none') {
          qb.andWhere('app.row_color IS NULL');
        } else if (/^[a-z0-9_-]{1,40}$/.test(rc)) {
          qb.andWhere('app.row_color = :row_color', { row_color: rc });
        }
      }
      if (typeof filters.application_number === 'string' && filters.application_number.trim()) {
        qb.andWhere('LOWER(app.application_number) LIKE :appNum', {
          appNum: `%${escapeLikePattern(filters.application_number.toLowerCase().trim())}%`,
        });
      }
      if (typeof filters.citizen_name === 'string' && filters.citizen_name.trim()) {
        qb.andWhere('LOWER(citizen.full_name) LIKE :cName', {
          cName: `%${escapeLikePattern(filters.citizen_name.toLowerCase().trim())}%`,
        });
      }
      if (typeof filters.phone_number === 'string' && filters.phone_number.trim()) {
        const cleanPh = filters.phone_number.replace(/\D/g, '');
        if (cleanPh) {
          qb.andWhere('citizen.phone_number LIKE :ph', { ph: `%${escapeLikePattern(cleanPh)}%` });
        }
      }
      if (typeof filters.card_number === 'string' && filters.card_number.trim()) {
        const cleanCard = filters.card_number.replace(/\D/g, '');
        if (cleanCard) {
          qb.andWhere('card.card_number LIKE :crd', { crd: `%${escapeLikePattern(cleanCard)}%` });
        }
      }
      if (typeof filters.description === 'string' && filters.description.trim()) {
        qb.andWhere('LOWER(app.description) LIKE :desc', {
          desc: `%${escapeLikePattern(filters.description.toLowerCase().trim())}%`,
        });
      }
      if (
        typeof filters.date_from === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(filters.date_from.trim().slice(0, 10)) &&
        filters.date_from.trim().length >= 10
      ) {
        qb.andWhere('app.date >= :dateFrom', {
          dateFrom: tashkentDayStart(String(filters.date_from).trim().slice(0, 10)),
        });
      }
      if (
        typeof filters.date_to === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(filters.date_to.trim().slice(0, 10)) &&
        filters.date_to.trim().length >= 10
      ) {
        qb.andWhere('app.date <= :dateTo', {
          dateTo: tashkentDayEnd(String(filters.date_to).trim().slice(0, 10)),
        });
      }

      if (isMineFlag(filters.mine)) {
        await this.responsibilityMatch!.applyMineFilter(qb, 'APPLICATION', 'app', user?.sub);
      }

      qb.orderBy('app.date', 'DESC').addOrderBy('app.created_at', 'DESC');
      qb.take(MAX_BULK_DOCX_RECORDS);

      const matched = await qb.getMany();
      targetIds = matched.map((m) => m.id);
    }

    if (targetIds.length === 0) {
      throw new BadRequestException('Tanlangan shartlar bo‘yicha arizalar topilmadi');
    }

    const loadedApps = await this.applicationsRepository.find({
      where: { id: In(targetIds), is_deleted: false },
      relations: FULL_APPLICATION_RELATIONS,
    });

    if (loadedApps.length === 0) {
      throw new NotFoundException('Tanlangan arizalar bazadan topilmadi');
    }

    if (allowedDistrictIds !== null) {
      for (const app of loadedApps) {
        assertDistrictAccess(
          allowedDistrictIds,
          app.district_id,
          "Siz faqat o'zingizga biriktirilgan tuman(lar) arizalaridan yig'ma hisobot yarata olasiz",
        );
      }
    }

    const byId = new Map(loadedApps.map((a) => [a.id, a]));
    const orderedApps = targetIds.map((id) => byId.get(id)).filter((a): a is Application => !!a);

    const allTransfers = await this.transferRepo.find({
      where: { application_id: In(orderedApps.map((a) => a.id)) },
      relations: {
        sender_card: { bank: true },
        receiver_card: { bank: true },
        payment_provider: true,
      },
    });

    const transfersByAppId = new Map<string, Transfer[]>();
    for (const tr of allTransfers) {
      if (!tr.application_id) continue;
      const list = transfersByAppId.get(tr.application_id) || [];
      list.push(tr);
      transfersByAppId.set(tr.application_id, list);
    }

    const officerUser = await this.resolveActorUser(user);
    const context = buildApplicationsBulkTemplateContext(
      orderedApps,
      transfersByAppId,
      officerUser || user,
      script,
      {
        reportTitle: dto.reportTitle,
        reportDate: dto.reportDate,
        customData: dto.customData,
      },
    );

    const { buffer: templateBuffer, sourceScript } = await this.readTemplateBufferAndScript(
      dbTemplate,
      script,
    );

    const buffer = this.docxEngine.renderTemplate(templateBuffer, context, {
      sourceScript,
      targetScript: script,
    });

    const dateSlug = formatShortDateDots(dto.reportDate || new Date());
    const baseTitle =
      dto.reportTitle?.trim() ||
      (script === 'krill' && dbTemplate.title_krill ? dbTemplate.title_krill : dbTemplate.title);
    const cleanFileName = `${dateSlug}_${baseTitle}`
      .replace(/[^a-zA-Z0-9а-яА-ЯўқғҳЎҚҒҲ._\s-]/g, '')
      .trim()
      .replace(/\s+/g, '_')
      .slice(0, 80);

    return {
      buffer,
      fileName: `${cleanFileName || 'Murojaatlar_tahlili'}.docx`,
      count: orderedApps.length,
    };
  }

  /**
   * Bir nechta Aniqlangan Jinoyatlar (10–500 ta) uchun yig'ma .docx hisobot yaratish
   */
  async bulkGenerateDetectedCrimesDocx(
    dto: BulkGenerateDocxDto,
    user?: DocumentActor | null,
  ): Promise<{ buffer: Buffer; fileName: string; count: number }> {
    const script = dto.script || 'lotin';
    const dbTemplate = await this.resolveDbTemplateOrThrow(dto.templateId, [
      TemplateScope.DETECTED_CRIME_BULK,
    ]);

    const isDistrictOfficer = Boolean(user?.sub && isDistrictScopedRole(user.role));
    const allowedDistrictIds = isDistrictOfficer
      ? await getAllowedDistrictIds(this.usersRepository, user as JwtAccessPayload)
      : null;

    const mode = dto.selectionMode || (dto.ids && dto.ids.length > 0 ? 'ids' : 'filter');
    let targetIds: string[] = [];

    if (mode === 'ids') {
      const rawIds = Array.isArray(dto.ids) ? Array.from(new Set(dto.ids)) : [];
      if (rawIds.length === 0) {
        throw new BadRequestException('Kamida bitta aniqlangan jinoyat tanlanishi shart');
      }
      if (rawIds.length > MAX_BULK_DOCX_RECORDS) {
        throw new BadRequestException(
          `Bir martada ko‘pi bilan ${MAX_BULK_DOCX_RECORDS} ta jinoyat tanlash mumkin`,
        );
      }
      targetIds = rawIds;
    } else {
      const filters = dto.filters || {};
      const qb = this.detectedCrimeRepo
        .createQueryBuilder('dc')
        .innerJoin('dc.criminal_case', 'cc')
        .select(['dc.id', 'dc.detected_at', 'dc.created_at'])
        .where('dc.is_deleted = false');

      if (allowedDistrictIds !== null) {
        if (allowedDistrictIds.length === 0) {
          throw new BadRequestException('Sizga biriktirilgan tuman topilmadi');
        }
        qb.andWhere(
          '(cc.district_id IN (:...allowedDistrictIds) OR cc.cyber_district_id IN (:...allowedDistrictIds))',
          { allowedDistrictIds },
        );
      }

      if (typeof filters.district_id === 'string' && filters.district_id.trim()) {
        qb.andWhere('cc.district_id = :district_id', { district_id: filters.district_id.trim() });
      }
      if (typeof filters.detection_source_id === 'string' && filters.detection_source_id.trim()) {
        qb.andWhere('dc.detection_source_id = :sourceId', {
          sourceId: filters.detection_source_id.trim(),
        });
      }
      if (typeof filters.crime_status_id === 'string' && filters.crime_status_id.trim()) {
        qb.andWhere('dc.crime_status_id = :crimeStatusId', {
          crimeStatusId: filters.crime_status_id.trim(),
        });
      }
      if (typeof filters.qualification_type === 'string' && filters.qualification_type.trim()) {
        qb.andWhere('dc.qualification_type = :qualType', {
          qualType: filters.qualification_type.trim(),
        });
      }
      if (typeof filters.investigator_id === 'string' && filters.investigator_id.trim()) {
        qb.andWhere('cc.investigator_id = :invId', { invId: filters.investigator_id.trim() });
      }
      if (typeof filters.search === 'string' && filters.search.trim()) {
        const s = `%${escapeLikePattern(filters.search.toLowerCase().trim())}%`;
        qb.andWhere(
          "(LOWER(COALESCE(cc.fabula, '')) LIKE :s OR LOWER(cc.case_number) LIKE :s OR LOWER(COALESCE(dc.case_number, '')) LIKE :s OR LOWER(COALESCE(dc.kusp_number, '')) LIKE :s)",
          { s },
        );
      }
      if (
        typeof filters.date_from === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(filters.date_from.trim().slice(0, 10)) &&
        filters.date_from.trim().length >= 10
      ) {
        qb.andWhere('dc.detected_at >= :dateFrom', {
          dateFrom: tashkentDayStart(String(filters.date_from).trim().slice(0, 10)),
        });
      }
      if (
        typeof filters.date_to === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(filters.date_to.trim().slice(0, 10)) &&
        filters.date_to.trim().length >= 10
      ) {
        qb.andWhere('dc.detected_at <= :dateTo', {
          dateTo: tashkentDayEnd(String(filters.date_to).trim().slice(0, 10)),
        });
      }

      if (isMineFlag(filters.mine)) {
        await this.responsibilityMatch!.applyMineFilter(qb, 'DETECTED_CRIME', 'dc', user?.sub);
      }

      qb.orderBy('dc.detected_at', 'DESC').addOrderBy('dc.created_at', 'DESC');
      qb.take(MAX_BULK_DOCX_RECORDS);

      const matched = await qb.getMany();
      targetIds = matched.map((m) => m.id);
    }

    if (targetIds.length === 0) {
      throw new BadRequestException('Tanlangan shartlar bo‘yicha aniqlangan jinoyatlar topilmadi');
    }

    const loadedCrimes = await this.detectedCrimeRepo.find({
      where: { id: In(targetIds), is_deleted: false },
      relations: FULL_DETECTED_CRIME_RELATIONS,
    });

    if (loadedCrimes.length === 0) {
      throw new NotFoundException('Tanlangan jinoyatlar bazadan topilmadi');
    }

    if (allowedDistrictIds !== null) {
      for (const c of loadedCrimes) {
        assertDistrictAccess(
          allowedDistrictIds,
          [c.cyber_district_id, c.district_id].find((d) => !!d && allowedDistrictIds.includes(d)) ??
            c.district_id,
          "Siz faqat o'zingizga biriktirilgan tuman(lar) jinoyatlaridan yig'ma hisobot yarata olasiz",
        );
      }
    }

    const byId = new Map(loadedCrimes.map((c) => [c.id, c]));
    const orderedCrimes = targetIds
      .map((id) => byId.get(id))
      .filter((c): c is DetectedCrime => !!c);

    const officerUser = await this.resolveActorUser(user);
    const context = buildDetectedCrimesBulkTemplateContext(
      orderedCrimes,
      officerUser || user,
      script,
      {
        reportTitle: dto.reportTitle,
        reportDate: dto.reportDate,
        customData: dto.customData,
      },
    );

    const { buffer: templateBuffer, sourceScript } = await this.readTemplateBufferAndScript(
      dbTemplate,
      script,
    );

    const buffer = this.docxEngine.renderTemplate(templateBuffer, context, {
      sourceScript,
      targetScript: script,
    });

    const dateSlug = formatShortDateDots(dto.reportDate || new Date());
    const baseTitle =
      dto.reportTitle?.trim() ||
      (script === 'krill' && dbTemplate.title_krill ? dbTemplate.title_krill : dbTemplate.title);
    const cleanFileName = `${dateSlug}_${baseTitle}`
      .replace(/[^a-zA-Z0-9а-яА-ЯўқғҳЎҚҒҲ._\s-]/g, '')
      .trim()
      .replace(/\s+/g, '_')
      .slice(0, 80);

    return {
      buffer,
      fileName: `${cleanFileName || 'Jinoyat_tahlili'}.docx`,
      count: orderedCrimes.length,
    };
  }
}

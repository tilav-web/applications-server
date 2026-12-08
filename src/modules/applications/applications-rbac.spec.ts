import { ForbiddenException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Repository } from 'typeorm';

import { Role } from '../../common/enums/role.enum';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import type { DetectedCrime } from '../detected-crimes/entities/detected-crime.entity';
import type { DigitalIdentifierEntity } from '../intelligence/entities/digital-identifier.entity';
import type { IntelligenceSyncService } from '../intelligence/intelligence-sync.service';
import type { MinioService } from '../minio/minio.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { SlaQueueService } from '../notifications/sla-queue.service';
import type { User } from '../users/user.entity';
import type { Application } from './application.entity';
import { ApplicationsService } from './applications.service';
import type { ApplicationsRealtimeService } from './applications-realtime.service';
import type { ApplicationsRelationsService } from './applications-relations.service';
import type { ApplicationsResolverService } from './applications-resolver.service';
import type { ApplicationsStatisticsService } from './applications-statistics.service';
import type { ApplicationDocument } from './documents/application-document.entity';
import { DocumentsService } from './documents/documents.service';
import type { DocumentTemplate } from './documents/templates/document-template.entity';
import type { DocxEngineService } from './documents/templates/docx-engine.service';
import { TemplatesManagementService } from './documents/templates/templates-management.service';
import type { ApplicationsExcelService } from './export/applications-excel.service';
import type { CyberControlShablonExcelService } from './export/cybercontrol-shablon-excel.service';
import type { ApplicationRowColorItem } from './row-colors/application-row-color.entity';
import type { ApplicationStatus } from './statuses/application-status.entity';
import type { SuspectFieldConfig } from './suspect-fields/suspect-field-config.entity';
import type { TransferCustomField } from './transfers/custom-fields/transfer-custom-field.entity';
import type { Transfer } from './transfers/transfer.entity';
import { TransfersService } from './transfers/transfers.service';

const OPERATOR_USER: JwtAccessPayload = {
  sub: 'auth-op-1',
  username: 'operator1',
  role: Role.OPERATOR,
};

const STAFF_USER: JwtAccessPayload = {
  sub: 'auth-staff-1',
  username: 'staff1',
  role: Role.STAFF,
};

const DIST_OWN = '11111111-1111-4111-8111-111111111111';
const DIST_FOREIGN = '22222222-2222-4222-8222-222222222222';
const APP_OWN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const APP_FOREIGN = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function createChainQb(overrides?: Record<string, jest.Mock>) {
  const qb: Record<string, jest.Mock> = {
    leftJoin: jest.fn(),
    leftJoinAndSelect: jest.fn(),
    where: jest.fn(),
    andWhere: jest.fn(),
    orderBy: jest.fn(),
    addOrderBy: jest.fn(),
    select: jest.fn(),
    skip: jest.fn(),
    take: jest.fn(),
    update: jest.fn(),
    set: jest.fn(),
    getMany: jest.fn().mockResolvedValue([]),
    getOne: jest.fn().mockResolvedValue(null),
    getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
    execute: jest.fn().mockResolvedValue({ affected: 1 }),
    ...overrides,
  };
  for (const key of [
    'leftJoin',
    'leftJoinAndSelect',
    'where',
    'andWhere',
    'orderBy',
    'addOrderBy',
    'select',
    'skip',
    'take',
    'update',
    'set',
  ]) {
    if (!overrides?.[key]) qb[key].mockReturnValue(qb);
  }
  return qb;
}

describe('Bo‘lim 1 — District RBAC (OPERATOR), bulkRemove ownership & cleanup, Transfers & ONLYOFFICE', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('ApplicationsService — OPERATOR isolation & bulkRemove security', () => {
    const buildAppService = () => {
      const updateQb = createChainQb();
      const filterQb = createChainQb();
      const applicationRepo = {
        findOne: jest.fn(),
        find: jest.fn().mockResolvedValue([]),
        update: jest.fn().mockResolvedValue({ affected: 1 }),
        createQueryBuilder: jest.fn().mockReturnValue(filterQb),
        manager: { transaction: jest.fn() },
      };
      const userRepo = {
        findOne: jest.fn().mockResolvedValue({
          id: 'user-op-1',
          auth_id: OPERATOR_USER.sub,
          assigned_districts: [{ id: DIST_OWN }],
        }),
      };
      const intelligenceSync = { syncApplicationById: jest.fn().mockResolvedValue(undefined) };
      const slaQueueService = {
        cancelForApplication: jest.fn().mockResolvedValue(undefined),
        scheduleForApplication: jest.fn().mockResolvedValue(undefined),
      };
      const notificationsService = {
        onApplicationCreated: jest.fn(),
        onApplicationStatusChanged: jest.fn(),
      };
      const relationsService = {
        attachRelationsSummaries: jest.fn().mockResolvedValue(undefined),
      };
      const realtimeService = { broadcastRowColorUpdate: jest.fn() };
      const rowColorRepo = {
        findOne: jest.fn().mockResolvedValue({ code: 'yellow', is_active: true }),
      };

      const service = new ApplicationsService(
        applicationRepo as unknown as Repository<Application>,
        {} as unknown as Repository<Transfer>,
        {} as unknown as Repository<ApplicationStatus>,
        userRepo as unknown as Repository<User>,
        {} as unknown as ApplicationsExcelService,
        {} as unknown as CyberControlShablonExcelService,
        intelligenceSync as unknown as IntelligenceSyncService,
        notificationsService as unknown as NotificationsService,
        slaQueueService as unknown as SlaQueueService,
        {} as unknown as ApplicationsResolverService,
        relationsService as unknown as ApplicationsRelationsService,
        {} as unknown as ApplicationsStatisticsService,
        realtimeService as unknown as ApplicationsRealtimeService,
        rowColorRepo as unknown as Repository<ApplicationRowColorItem>,
      );

      return {
        service,
        applicationRepo,
        userRepo,
        intelligenceSync,
        slaQueueService,
        filterQb,
        updateQb,
      };
    };

    it('blocks OPERATOR from viewing, color-tagging, or getting SSE scope for another district', async () => {
      const { service, applicationRepo } = buildAppService();

      applicationRepo.findOne.mockResolvedValueOnce({
        id: APP_FOREIGN,
        district_id: DIST_FOREIGN,
        is_deleted: false,
      });
      await expect(service.findOne(APP_FOREIGN, OPERATOR_USER)).rejects.toThrow(ForbiddenException);

      applicationRepo.findOne.mockResolvedValueOnce({
        id: APP_FOREIGN,
        district_id: DIST_FOREIGN,
        is_deleted: false,
      });
      await expect(service.updateRowColor(APP_FOREIGN, 'yellow', OPERATOR_USER)).rejects.toThrow(
        ForbiddenException,
      );

      const sseScope = await service.getRealtimeDistrictScope(OPERATOR_USER);
      expect(sseScope).toEqual([DIST_OWN]);
    });

    it('blocks OPERATOR from creating an application in another district', async () => {
      const { service } = buildAppService();
      await expect(service.create({ district_id: DIST_FOREIGN }, OPERATOR_USER)).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('blocks non-admin (STAFF / OPERATOR) from bulk-deleting applications created by someone else', async () => {
      const { service, applicationRepo, userRepo } = buildAppService();

      userRepo.findOne.mockResolvedValue({
        id: 'user-staff-1',
        auth_id: STAFF_USER.sub,
        assigned_districts: [],
      });
      applicationRepo.find.mockResolvedValueOnce([
        {
          id: APP_OWN,
          district_id: DIST_OWN,
          created_by_id: 'user-other-admin',
          parent_application_id: null,
          root_application_id: null,
        },
      ]);

      await expect(service.bulkRemove({ mode: 'ids', ids: [APP_OWN] }, STAFF_USER)).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('bulkRemove in filter mode uses lightweight query (no 50k findAll), enforces ownership, and runs chain/intelligence/SLA cleanup', async () => {
      const { service, applicationRepo, intelligenceSync, slaQueueService, filterQb, updateQb } =
        buildAppService();
      const findAllSpy = jest.spyOn(service, 'findAll');

      filterQb.getMany.mockResolvedValueOnce([
        {
          id: APP_OWN,
          district_id: DIST_OWN,
          created_by_id: 'user-op-1',
          parent_application_id: 'parent-1',
          root_application_id: 'parent-1',
        },
        {
          id: APP_FOREIGN,
          district_id: DIST_OWN,
          created_by_id: 'user-other',
          parent_application_id: null,
          root_application_id: null,
        },
      ]);

      applicationRepo.createQueryBuilder
        .mockReturnValueOnce(filterQb)
        .mockReturnValueOnce(updateQb);

      const res = await service.bulkRemove({ mode: 'filter', filters: {} }, OPERATOR_USER);
      expect(res).toEqual({ success: true, affected: 1 });
      expect(findAllSpy).not.toHaveBeenCalled();
      expect(filterQb.select).toHaveBeenCalledWith(
        expect.arrayContaining(['app.id', 'app.district_id', 'app.created_by_id']),
      );
      expect(updateQb.where).toHaveBeenCalledWith('id IN (:...chunk)', { chunk: [APP_OWN] });
      expect(applicationRepo.update).toHaveBeenCalledWith(
        { parent_application_id: APP_OWN, is_deleted: false },
        { parent_application_id: 'parent-1' },
      );
      expect(intelligenceSync.syncApplicationById).toHaveBeenCalledWith(APP_OWN);
      expect(slaQueueService.cancelForApplication).toHaveBeenCalledWith(APP_OWN);
    });
  });

  describe('TransfersService — target application_id district scope on update', () => {
    it('blocks OPERATOR from reassigning a transfer to an application in another district', async () => {
      const checkQb = createChainQb({ getOne: jest.fn().mockResolvedValue({ id: 'tr-1' }) });
      const transferRepo = {
        createQueryBuilder: jest.fn().mockReturnValue(checkQb),
        findOne: jest.fn().mockResolvedValue({
          id: 'tr-1',
          application_id: APP_OWN,
          destination_type: 'CARD',
        }),
        manager: {
          query: jest.fn().mockResolvedValue([{ district_id: DIST_FOREIGN, is_deleted: false }]),
          transaction: jest.fn(),
        },
      };
      const userRepo = {
        findOne: jest.fn().mockResolvedValue({
          id: 'user-op-1',
          assigned_districts: [{ id: DIST_OWN }],
        }),
      };

      const service = new TransfersService(
        transferRepo as unknown as Repository<Transfer>,
        {} as unknown as Repository<TransferCustomField>,
        {} as unknown as Repository<DigitalIdentifierEntity>,
        userRepo as unknown as Repository<User>,
        { generateWorkbook: jest.fn() },
      );

      await expect(
        service.update('tr-1', { application_id: APP_FOREIGN }, OPERATOR_USER),
      ).rejects.toThrow(ForbiddenException);
      expect(transferRepo.manager.transaction).not.toHaveBeenCalled();
    });
  });

  describe('DocumentsService & TemplatesManagementService — OPERATOR scope & ONLYOFFICE key fail-closed', () => {
    it('blocks OPERATOR from listing documents of another district application or detected crime', async () => {
      const documentsRepo = { find: jest.fn() };
      const applicationsRepo = {
        findOne: jest.fn().mockResolvedValue({ id: APP_FOREIGN, district_id: DIST_FOREIGN }),
      };
      const detectedCrimeRepo = {
        findOne: jest.fn().mockResolvedValue({ id: 'dc-1', district_id: DIST_FOREIGN }),
      };
      const userRepo = {
        findOne: jest.fn().mockResolvedValue({
          id: 'user-op-1',
          assigned_districts: [{ id: DIST_OWN }],
        }),
      };

      const service = new DocumentsService(
        documentsRepo as unknown as Repository<ApplicationDocument>,
        applicationsRepo as unknown as Repository<Application>,
        detectedCrimeRepo as unknown as Repository<DetectedCrime>,
        userRepo as unknown as Repository<User>,
        {} as unknown as Repository<DocumentTemplate>,
        {} as unknown as Repository<Transfer>,
        {} as unknown as MinioService,
        { get: jest.fn() } as unknown as ConfigService,
        {} as unknown as DocxEngineService,
      );

      await expect(service.getDocumentsByApplication(APP_FOREIGN, OPERATOR_USER)).rejects.toThrow(
        ForbiddenException,
      );
      await expect(service.getDocumentsByDetectedCrime('dc-1', OPERATOR_USER)).rejects.toThrow(
        ForbiddenException,
      );
      expect(documentsRepo.find).not.toHaveBeenCalled();
    });

    it('rejects ONLYOFFICE document and template callbacks when payload omits key while doc_key is set', async () => {
      const configService = {
        get: jest.fn((key: string) =>
          key === 'ONLYOFFICE_JWT_SECRET' ? 'test-onlyoffice-secret' : undefined,
        ),
      } as unknown as ConfigService;

      const docService = new DocumentsService(
        {
          findOne: jest.fn().mockResolvedValue({
            id: 'doc-1',
            doc_key: 'expected_doc_key',
            file_key: 'documents/doc-1.docx',
          }),
        } as unknown as Repository<ApplicationDocument>,
        {} as unknown as Repository<Application>,
        {} as unknown as Repository<DetectedCrime>,
        {} as unknown as Repository<User>,
        {} as unknown as Repository<DocumentTemplate>,
        {} as unknown as Repository<Transfer>,
        {} as unknown as MinioService,
        configService,
        {} as unknown as DocxEngineService,
      );

      const docRes = await docService.handleCallback('doc-1', {
        status: 2,
        url: 'http://uvd_app_onlyoffice/cache/file.docx',
      });
      expect(docRes).toEqual({ error: 1 });

      const tplService = new TemplatesManagementService(
        {
          findOne: jest.fn().mockResolvedValue({
            id: 'tpl-1',
            doc_key: 'expected_tpl_key',
            file_key: 'templates/tpl-1.docx',
          }),
        } as unknown as Repository<DocumentTemplate>,
        {} as unknown as Repository<Application>,
        {} as unknown as Repository<Transfer>,
        {} as unknown as Repository<SuspectFieldConfig>,
        {} as unknown as Repository<User>,
        {} as unknown as MinioService,
        configService,
        {} as unknown as DocxEngineService,
      );

      const tplRes = await tplService.handleTemplateCallback('tpl-1', {
        status: 2,
        url: 'http://uvd_app_onlyoffice/cache/tpl.docx',
      });
      expect(tplRes).toEqual({ error: 1 });
    });
  });
});

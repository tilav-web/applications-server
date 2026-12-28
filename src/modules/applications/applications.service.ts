import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { isUUID } from 'class-validator';
import type { Response } from 'express';
import { type EntityManager, type FindOneOptions, ILike, In, Not, Repository } from 'typeorm';

import { ApplicationRepeatType } from '../../common/enums/appeal-classification.enum';
import { ApplicationDamageType } from '../../common/enums/damage-type.enum';
import { Role } from '../../common/enums/role.enum';
import type { PaginatedResult } from '../../common/interfaces/pagination.interface';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import {
  assertDistrictAccess,
  getAllowedDistrictIds,
  isDistrictScopedRole,
} from '../../common/utils/district-scope.util';
import {
  buildDualScriptLikeParam,
  sqlDualScriptLike,
} from '../../common/utils/dual-script-search.util';
import { escapeLikePattern, isPgUniqueViolation } from '../../common/utils/normalization.util';
import { parseUuidFilterList } from '../../common/utils/report-filter.util';
import {
  tashkentDayEnd,
  tashkentDayStart,
  toTashkentYmd,
} from '../../common/utils/tashkent-date.util';
import { captureDirectWrite, trackChildItems } from '../audit/audit-change.capture';
import { recordSoftDeleteBatch } from '../audit/audit-change.helper';
import { IntelligenceSyncService } from '../intelligence/intelligence-sync.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SlaQueueService } from '../notifications/sla-queue.service';
import { ResponsibilityMatchService } from '../responsibilities/responsibility-match.service';
import { isMineFlag } from '../responsibilities/responsibility-match.util';
import { User } from '../users/user.entity';
import { Application } from './application.entity';
import { ApplicationStatusHistory } from './application-status-history.entity';
import { ApplicationsBulkService } from './applications-bulk.service';
import { ApplicationsChainService } from './applications-chain.service';
import {
  type ApplicationRowColor,
  ApplicationsRealtimeService,
} from './applications-realtime.service';
import { ApplicationsRelationsService } from './applications-relations.service';
import { ApplicationsResolverService } from './applications-resolver.service';
import {
  type ApplicationsDistrictReportFilters,
  ApplicationsStatisticsService,
} from './applications-statistics.service';
import { ApplicationCustomField } from './custom-fields/application-custom-field.entity';
import { applyDamageStatus, clearDamageStatus } from './damage-status.util';
import { ApplicationDamage } from './damages/application-damage.entity';
import { pickDamageCounterparty } from './damages/damage-counterparty.util';
import { replaceDamages } from './damages/replace-damages.util';
import type { BulkUpdateStatusDto } from './dto/bulk-update-status.dto';
import type {
  CreateApplicationDamageDto,
  CreateApplicationDto,
} from './dto/create-application.dto';
import type { UpdateApplicationDto } from './dto/update-application.dto';
import type { BulkApplicationSelectionDto } from './dto/update-row-color.dto';
import { ApplicationsExcelService } from './export/applications-excel.service';
import { CyberControlShablonExcelService } from './export/cybercontrol-shablon-excel.service';
import { ApplicationExternalSystem } from './external-systems/application-external-system.entity';
import { ExternalSystem } from './external-systems/external-system.entity';
import { applyQualityIssueFilter } from './quality-issue.util';
import { ApplicationRowColorItem } from './row-colors/application-row-color.entity';
import {
  ApplicationStatus as ApplicationStatusEntity,
  ApplicationStatusCategory,
} from './statuses/application-status.entity';
import { Bank } from './transfers/banks/bank.entity';
import { PaymentProvider } from './transfers/payment_providers/payment_provider.entity';
import { Transfer } from './transfers/transfer.entity';

export type {
  CardRelationSummary,
  CitizenRelationSummary,
  LinkedApplicationSummary,
  RelationGraphEdge,
  RelationGraphNode,
} from './applications-relations.service';

@Injectable()
export class ApplicationsService {
  constructor(
    @InjectRepository(Application)
    private readonly applicationRepo: Repository<Application>,
    @InjectRepository(Transfer)
    private readonly transferRepo: Repository<Transfer>,
    @InjectRepository(ApplicationStatusEntity)
    private readonly statusRepo: Repository<ApplicationStatusEntity>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly excelService: ApplicationsExcelService,
    private readonly cyberControlExcelService: CyberControlShablonExcelService,
    private readonly intelligenceSync: IntelligenceSyncService,
    private readonly notificationsService: NotificationsService,
    private readonly slaQueueService: SlaQueueService,
    private readonly resolverService: ApplicationsResolverService,
    private readonly relationsService: ApplicationsRelationsService,
    private readonly statisticsService: ApplicationsStatisticsService,
    private readonly realtimeService: ApplicationsRealtimeService,
    @Optional()
    @InjectRepository(ApplicationRowColorItem)
    private readonly rowColorRepo?: Repository<ApplicationRowColorItem>,
    @Optional()
    private readonly injectedChainService?: ApplicationsChainService,
    @Optional()
    private readonly injectedBulkService?: ApplicationsBulkService,
    @Optional()
    private readonly responsibilityMatch?: ResponsibilityMatchService,
  ) {}

  private get chainService(): ApplicationsChainService {
    if (this.injectedChainService) return this.injectedChainService;
    return new ApplicationsChainService(this.applicationRepo, this.userRepo);
  }

  private get bulkService(): ApplicationsBulkService {
    if (this.injectedBulkService) return this.injectedBulkService;
    return new ApplicationsBulkService(
      this.applicationRepo,
      this.userRepo,
      this.intelligenceSync,
      this.slaQueueService,
      this.relationsService,
      this.realtimeService,
      this.chainService,
      this.rowColorRepo,
    );
  }

  private async resolveApplicationChain(
    txAppRepo: Repository<Application>,
    repeatType: ApplicationRepeatType | undefined,
    parentApplicationId: string | null | undefined,
    currentId?: string,
    allowedDistrictIds: string[] | null = null,
  ) {
    return this.chainService.resolveApplicationChain(
      txAppRepo,
      repeatType,
      parentApplicationId,
      currentId,
      allowedDistrictIds,
    );
  }

  private async attachChainCounts(items: Application[]): Promise<void> {
    return this.chainService.attachChainCounts(items);
  }

  private async saveApplicationDamages(
    manager: EntityManager,
    applicationId: string,
    damages: CreateApplicationDamageDto[],
  ): Promise<void> {
    const damageRepo = manager.getRepository(ApplicationDamage);
    const bankRepo = manager.getRepository(Bank);
    const providerRepo = manager.getRepository(PaymentProvider);

    const entities: ApplicationDamage[] = [];
    for (let idx = 0; idx < damages.length; idx++) {
      const d = damages[idx];
      const amount = Number(d.amount);
      if (!Number.isFinite(amount) || amount <= 0) continue;

      const orgName = d.organization_name?.trim() || null;
      let bankId = d.bank_id || null;
      let providerId = d.payment_provider_id || null;

      if (orgName && !bankId) {
        const matchedBank = await bankRepo.findOne({
          where: { name: ILike(escapeLikePattern(orgName)) },
        });
        if (matchedBank) bankId = matchedBank.id;
      }
      if (orgName && !providerId) {
        const matchedProvider = await providerRepo.findOne({
          where: { name: ILike(escapeLikePattern(orgName)) },
        });
        if (matchedProvider) providerId = matchedProvider.id;
      }

      const damageType = d.damage_type || ApplicationDamageType.ONLINE_CREDIT;
      const counterparty = pickDamageCounterparty(damageType, bankId, providerId);

      entities.push(
        damageRepo.create({
          application_id: applicationId,
          damage_type: damageType,
          organization_name: orgName,
          bank_id: counterparty.bank_id,
          payment_provider_id: counterparty.payment_provider_id,
          amount,
          currency: (d.currency || 'UZS').trim().toUpperCase() || 'UZS',
          contract_number: d.contract_number?.trim() || null,
          damage_date: d.damage_date?.trim() || null,
          description: d.description?.trim() || null,
          recipient_info: d.recipient_info?.trim() || null,
          order: d.order ?? idx,
        }),
      );
    }

    await replaceDamages(manager, { application_id: applicationId }, entities);
  }

  private async syncApplicationExternalSystems(
    manager: EntityManager,
    applicationId: string,
    externalSystemIds: string[],
    enteredByUserId: string | null,
  ): Promise<void> {
    const linkRepo = manager.getRepository(ApplicationExternalSystem);
    const systemRepo = manager.getRepository(ExternalSystem);

    const uniqueValidIds = Array.from(
      new Set((externalSystemIds || []).map((id) => id?.trim()).filter((id) => isUUID(id))),
    );

    const validSystemIds =
      uniqueValidIds.length > 0
        ? (await systemRepo.find({ where: { id: In(uniqueValidIds) }, select: { id: true } })).map(
            (s) => s.id,
          )
        : [];
    const targetSet = new Set(validSystemIds);

    const existingLinks = await linkRepo.find({ where: { application_id: applicationId } });
    const recordLinks = await this.trackExternalSystems(manager, applicationId);
    const existingSet = new Set(existingLinks.map((l) => l.external_system_id));

    const toRemoveIds = existingLinks
      .filter((l) => !targetSet.has(l.external_system_id))
      .map((l) => l.id);
    if (toRemoveIds.length > 0) {
      await linkRepo.delete({ id: In(toRemoveIds) });
    }

    const toInsert = validSystemIds
      .filter((sysId) => !existingSet.has(sysId))
      .map((sysId) =>
        linkRepo.create({
          application_id: applicationId,
          external_system_id: sysId,
          entered_at: new Date(),
          entered_by_id: enteredByUserId,
        }),
      );
    if (toInsert.length > 0) {
      await linkRepo.save(toInsert);
    }
    await recordLinks();
  }

  private trackExternalSystems(manager: EntityManager, applicationId: string) {
    return trackChildItems(
      manager,
      ApplicationExternalSystem,
      { application_id: applicationId },
      { entity_type: 'application', entity_id: applicationId, field: 'external_systems' },
      (l) => ({ external_system_id: l.external_system_id }),
    );
  }

  async toggleExternalSystem(
    applicationId: string,
    externalSystemId: string,
    entered: boolean,
    currentUser?: JwtAccessPayload,
  ): Promise<Application> {
    if (currentUser?.role === Role.BOSS) {
      throw new ForbiddenException(
        "Rahbar (Boss) hisobi faqat ma'lumotlarni ko'rish (read-only) rejimida ishlaydi",
      );
    }

    const application = await this.loadAccessibleApplication(applicationId, currentUser, {
      relations: { application_status: true },
    });
    if (currentUser && isDistrictScopedRole(currentUser.role)) {
      const assignedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
      assertDistrictAccess(
        assignedDistrictIds,
        application.district_id,
        "Siz faqat o'zingizga biriktirilgan tuman(lar) arizalarini tahrirlashingiz mumkin",
      );
    }

    const user = currentUser
      ? await this.userRepo.findOne({ where: { auth_id: currentUser.sub } })
      : null;

    await this.applicationRepo.manager.transaction(async (manager) => {
      const systemRepo = manager.getRepository(ExternalSystem);
      const linkRepo = manager.getRepository(ApplicationExternalSystem);

      const sys = await systemRepo.findOne({ where: { id: externalSystemId } });
      if (!sys) {
        throw new NotFoundException('Tashqi tizim topilmadi');
      }

      const existing = await linkRepo.findOne({
        where: { application_id: applicationId, external_system_id: externalSystemId },
      });

      const recordLinks = await this.trackExternalSystems(manager, applicationId);
      if (entered) {
        if (!existing) {
          await linkRepo.save(
            linkRepo.create({
              application_id: applicationId,
              external_system_id: externalSystemId,
              entered_at: new Date(),
              entered_by_id: user?.id || null,
            }),
          );
        }
      } else if (existing) {
        await linkRepo.remove(existing);
      }
      await recordLinks();
    });

    return this.findOne(applicationId, currentUser);
  }

  private async assertUniqueApplicationNumber(
    txAppRepo: Repository<Application>,
    appNumber: string | null,
    excludeId?: string,
  ): Promise<void> {
    if (!appNumber) return;
    const existing = await txAppRepo.findOne({
      where: { application_number: appNumber, is_deleted: false },
      select: { id: true, application_number: true },
    });
    if (existing && existing.id !== excludeId) {
      throw new ConflictException(
        `«${appNumber}» raqamli ariza bazada allaqachon mavjud. Iltimos, ariza raqamini tekshiring yoki mavjud arizani tahrirlang.`,
      );
    }
  }

  async create(dto: CreateApplicationDto, currentUser?: JwtAccessPayload): Promise<Application> {
    if (currentUser?.role === Role.BOSS) {
      throw new ForbiddenException(
        "Rahbar (Boss) hisobi faqat ma'lumotlarni ko'rish (read-only) rejimida ishlaydi",
      );
    }

    // RBAC tekshiruvi barcha DB yozishlardan OLDIN bajariladi
    let creatorUserId: string | null = null;
    let assignedDistrictIds: string[] | null = null;
    if (currentUser) {
      const user = await this.userRepo.findOne({
        where: { auth_id: currentUser.sub },
        relations: { assigned_districts: true },
      });
      creatorUserId = user?.id || null;
      if (isDistrictScopedRole(currentUser.role)) {
        assignedDistrictIds = user?.assigned_districts?.map((d) => d.id) || [];
        if (dto.district_id) {
          assertDistrictAccess(
            assignedDistrictIds,
            dto.district_id,
            "Siz faqat o'zingizga biriktirilgan tuman(lar) uchun ariza yarata olasiz",
          );
        }
      }
    }

    const {
      custom_fields,
      damages,
      external_system_ids,
      date,
      deadline_at,
      sla_days,
      prosecutor_approval_date,
      decision_date,
      status_change_note: _status_change_note,
      citizen_data: _citizen_data,
      district_data: _district_data,
      crime_data: _crime_data,
      card_data: _card_data,
      transfer_data: _transfer_data,
      workplace_data: _workplace_data,
      ...applicationData
    } = dto;

    const appNumber = applicationData.application_number?.trim() || null;

    const savedId = await this.applicationRepo.manager.transaction(async (manager) => {
      const txAppRepo = manager.getRepository(Application);
      const txStatusRepo = manager.getRepository(ApplicationStatusEntity);
      const txTransferRepo = manager.getRepository(Transfer);
      const txHistoryRepo = manager.getRepository(ApplicationStatusHistory);
      const txCustomFieldRepo = manager.getRepository(ApplicationCustomField);

      const resolved = await this.resolverService.resolvePrimaryModels(dto, undefined, manager);

      if (
        assignedDistrictIds !== null &&
        assignedDistrictIds.length > 0 &&
        !resolved.district_id &&
        !dto.district_id
      ) {
        resolved.district_id = assignedDistrictIds[0];
      }

      if (assignedDistrictIds !== null) {
        assertDistrictAccess(
          assignedDistrictIds,
          resolved.district_id || dto.district_id,
          "Siz faqat o'zingizga biriktirilgan tuman(lar) uchun ariza yarata olasiz",
        );
      }

      const statusObj = resolved.status_id
        ? await txStatusRepo.findOne({ where: { id: resolved.status_id } })
        : null;

      const baseDate = date ? new Date(date) : new Date();
      const effectiveSlaDays = sla_days ?? statusObj?.default_sla_days ?? 10;
      let computedDeadline: Date | null = null;
      if (deadline_at) {
        computedDeadline = new Date(deadline_at);
      } else if (!statusObj || statusObj.tracks_sla) {
        computedDeadline = new Date(baseDate.getTime() + effectiveSlaDays * 24 * 60 * 60 * 1000);
      }
      const isClosedStatus = statusObj?.category === ApplicationStatusCategory.CLOSED;

      const chainResolved = await this.resolveApplicationChain(
        txAppRepo,
        dto.repeat_type,
        dto.parent_application_id,
        undefined,
        assignedDistrictIds,
      );

      await this.assertUniqueApplicationNumber(txAppRepo, appNumber);

      const application = txAppRepo.create({
        ...applicationData,
        ...resolved,
        ...chainResolved,
        damage_status:
          resolved.transfer_id || damages?.some((d) => Number(d.amount) > 0)
            ? null
            : (dto.damage_status ?? null),
        repeat_reason: dto.repeat_reason?.trim() || null,
        is_review_terminated: Boolean(dto.is_review_terminated),
        termination_note: dto.termination_note?.trim() || null,
        created_by_id: creatorUserId,
        is_deleted: false,
        application_number: appNumber,
        date: baseDate,
        sla_days: effectiveSlaDays,
        deadline_at: computedDeadline,
        prosecutor_approval_date: prosecutor_approval_date
          ? new Date(prosecutor_approval_date)
          : null,
        decision_date: decision_date ? new Date(decision_date) : null,
        closed_at: isClosedStatus ? new Date() : null,
      });

      let saved: Application;
      try {
        saved = await txAppRepo.save(application);
      } catch (err) {
        if (appNumber && isPgUniqueViolation(err)) {
          throw new ConflictException(
            `«${appNumber}» raqamli ariza bazada allaqachon mavjud. Iltimos, ariza raqamini tekshiring yoki mavjud arizani tahrirlang.`,
          );
        }
        throw err;
      }

      if (resolved.transfer_id) {
        await txTransferRepo.update(resolved.transfer_id, { application_id: saved.id });
      }

      await txHistoryRepo.save(
        txHistoryRepo.create({
          application_id: saved.id,
          action: 'CREATED',
          to_status_id: statusObj?.id || resolved.status_id || null,
          to_status_name: statusObj?.name || saved.status || 'Yangi',
          new_deadline_at: computedDeadline,
          note: 'Ariza ro‘yxatga olindi',
          changed_by_id: creatorUserId,
        }),
      );

      if (custom_fields && custom_fields.length > 0) {
        const fieldEntities = await this.resolverService.processCustomFields(
          custom_fields,
          saved.id,
          manager,
          { primaryTransferId: resolved.transfer_id || null },
        );
        await txCustomFieldRepo.save(fieldEntities);
      }

      if (damages && damages.length > 0) {
        await this.saveApplicationDamages(manager, saved.id, damages);
      }

      if (external_system_ids && external_system_ids.length > 0) {
        await this.syncApplicationExternalSystems(
          manager,
          saved.id,
          external_system_ids,
          creatorUserId,
        );
      }

      await clearDamageStatus(manager, [saved.id]);

      return saved.id;
    });

    await this.intelligenceSync.syncApplicationById(savedId);
    void this.slaQueueService.scheduleForApplication(savedId);
    void this.notificationsService.onApplicationCreated(savedId, currentUser?.sub);
    return this.findOne(savedId, currentUser);
  }

  private async buildApplicationFilterQuery(
    params: {
      search?: string;
      status?: string;
      status_id?: string;
      district_id?: string;
      crime_id?: string;
      crime_method_id?: string;
      application_number?: string;
      citizen_name?: string;
      card_number?: string;
      phone_number?: string;
      description?: string;
      date?: string;
      date_from?: string;
      date_to?: string;
      min_amount?: string | number;
      max_amount?: string | number;
      sla_filter?: string;
      repeat_type?: string;
      awareness_status_id?: string;
      external_system_id?: string;
      external_system_status?: string;
      missing_external_system_id?: string;
      row_color?: string;
      has_criminal_case?: string;
      informed?: string;
      mine?: string;
      quality_issue?: string;
      sort_by?: string;
      sort_order?: string;
    },
    currentUser?: JwtAccessPayload,
  ) {
    const {
      search,
      status,
      status_id,
      district_id,
      crime_id,
      crime_method_id,
      application_number,
      citizen_name,
      card_number,
      phone_number,
      description,
      date,
      date_from,
      date_to,
      min_amount,
      max_amount,
      sla_filter,
      repeat_type,
      awareness_status_id,
      external_system_id,
      external_system_status,
      missing_external_system_id,
      row_color,
      has_criminal_case,
      informed,
      mine,
      quality_issue,
      sort_by,
      sort_order,
    } = params;

    const qb = this.applicationRepo
      .createQueryBuilder('app')
      .leftJoin('app.application_status', 'application_status')
      .leftJoin('app.citizen', 'citizen')
      .leftJoin('app.district', 'district')
      .leftJoin('app.crime', 'crime')
      .where('app.is_deleted = false');

    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    if (allowedDistrictIds !== null) {
      if (allowedDistrictIds.length > 0) {
        qb.andWhere('app.district_id IN (:...userDistricts)', {
          userDistricts: allowedDistrictIds,
        });
      } else {
        qb.andWhere('1 = 0');
      }
    }

    if (search && search.trim()) {
      const q = `%${escapeLikePattern(search.trim())}%`;
      const qNorm = buildDualScriptLikeParam(search.trim());
      qb.andWhere(
        `(app.application_number ILIKE :q OR ${sqlDualScriptLike('app.application_number', 'qNorm')} OR app.description ILIKE :q OR ${sqlDualScriptLike('app.description', 'qNorm')} OR app.officer_notes ILIKE :q OR ${sqlDualScriptLike('app.officer_notes', 'qNorm')} OR citizen.full_name ILIKE :q OR ${sqlDualScriptLike('citizen.full_name', 'qNorm')} OR citizen.phone_number ILIKE :q OR citizen.passport ILIKE :q)`,
        { q, qNorm },
      );
    }

    const stVal = status_id || status;
    if (stVal && stVal.trim()) {
      const val = stVal.trim();
      const upper = val.toUpperCase();
      const statusUuids = parseUuidFilterList(val);
      if (statusUuids.length === 1 && isUUID(val)) {
        qb.andWhere('app.status_id = :stVal', { stVal: val });
      } else if (statusUuids.length > 1) {
        qb.andWhere('app.status_id IN (:...stVals)', { stVals: statusUuids });
      } else if (upper === 'REJECTED') {
        qb.andWhere("UPPER(COALESCE(application_status.code, app.status, '')) LIKE '%RAD%'");
      } else if (upper === 'RESOLVED') {
        qb.andWhere(
          `(
            UPPER(COALESCE(application_status.code, app.status, '')) LIKE '%HAL%'
            OR UPPER(COALESCE(application_status.code, app.status, '')) LIKE '%JI_%'
            OR UPPER(COALESCE(application_status.category, '')) = 'CLOSED'
          ) AND UPPER(COALESCE(application_status.code, app.status, '')) NOT LIKE '%RAD%'`,
        );
      } else if (upper === 'NEW') {
        qb.andWhere(
          `(
            UPPER(COALESCE(application_status.category, '')) IN ('OPEN', 'NEW')
            OR UPPER(COALESCE(application_status.code, app.status, '')) = 'YANGI'
          )
          AND UPPER(COALESCE(application_status.code, app.status, '')) NOT LIKE '%RAD%'
          AND UPPER(COALESCE(application_status.code, app.status, '')) NOT LIKE '%HAL%'`,
        );
      } else if (upper === 'IN_PROGRESS') {
        qb.andWhere(
          `UPPER(COALESCE(application_status.code, app.status, '')) NOT LIKE '%RAD%'
          AND UPPER(COALESCE(application_status.code, app.status, '')) NOT LIKE '%HAL%'
          AND UPPER(COALESCE(application_status.code, app.status, '')) NOT LIKE '%JI_%'
          AND UPPER(COALESCE(application_status.category, '')) != 'CLOSED'
          AND UPPER(COALESCE(application_status.category, '')) NOT IN ('OPEN', 'NEW')
          AND UPPER(COALESCE(application_status.code, app.status, '')) != 'YANGI'`,
        );
      } else {
        qb.andWhere(
          '(app.status ILIKE :stVal OR application_status.code ILIKE :stVal OR application_status.name ILIKE :stVal)',
          { stVal: escapeLikePattern(val) },
        );
      }
    }

    if (district_id && district_id.trim()) {
      const districtIds = parseUuidFilterList(district_id);
      if (districtIds.length === 1) {
        qb.andWhere('app.district_id = :district_id', { district_id: districtIds[0] });
      } else if (districtIds.length > 1) {
        qb.andWhere('app.district_id IN (:...district_ids)', { district_ids: districtIds });
      } else {
        qb.andWhere('app.district_id = :district_id', { district_id: district_id.trim() });
      }
    }

    const criminalCaseCondition = `(
      app.criminal_case_id IS NOT NULL
      OR UPPER(COALESCE(application_status.code, app.status, '')) IN ('JINOYAT_ISHI', 'JINOYAT_ISHI_QOZGATILDI')
      OR UPPER(COALESCE(application_status.code, app.status, '')) LIKE '%JI_%'
      OR (
        UPPER(COALESCE(application_status.code, app.status, '')) LIKE '%JINOYAT%'
        AND UPPER(COALESCE(application_status.code, app.status, '')) NOT LIKE '%RAD%'
      )
    )`;
    const hasCriminalCaseFlag = has_criminal_case?.trim().toLowerCase();
    if (hasCriminalCaseFlag === 'true') {
      qb.andWhere(criminalCaseCondition);
    } else if (hasCriminalCaseFlag === 'false') {
      qb.andWhere(`NOT ${criminalCaseCondition}`);
    }

    applyQualityIssueFilter(qb, quality_issue);

    // SLA muddat nazorati filtri
    if (sla_filter && sla_filter.trim()) {
      const sf = sla_filter.trim().toLowerCase();
      const now = new Date();
      if (sf === 'overdue') {
        qb.andWhere(
          '(application_status.tracks_sla = true OR application_status.id IS NULL) AND app.deadline_at IS NOT NULL AND app.deadline_at < :slaNow',
          { slaNow: now },
        );
      } else if (sf === 'due_24h') {
        const in24h = new Date(now.getTime() + 24 * 60 * 60 * 1000);
        qb.andWhere(
          '(application_status.tracks_sla = true OR application_status.id IS NULL) AND app.deadline_at >= :slaNow AND app.deadline_at <= :slaIn24h',
          { slaNow: now, slaIn24h: in24h },
        );
      } else if (sf === 'due_72h') {
        const in72h = new Date(now.getTime() + 72 * 60 * 60 * 1000);
        qb.andWhere(
          '(application_status.tracks_sla = true OR application_status.id IS NULL) AND app.deadline_at >= :slaNow AND app.deadline_at <= :slaIn72h',
          { slaNow: now, slaIn72h: in72h },
        );
      } else if (sf === 'extended') {
        qb.andWhere("(app.extended_until IS NOT NULL OR application_status.category = 'EXTENDED')");
      } else if (sf === 'active') {
        qb.andWhere(
          "(application_status.tracks_sla = true OR application_status.id IS NULL) AND app.deadline_at IS NOT NULL AND app.deadline_at >= :slaNow AND app.extended_until IS NULL AND (application_status.category IS NULL OR application_status.category != 'EXTENDED')",
          { slaNow: now },
        );
      }
    }

    if (crime_id && crime_id.trim()) {
      const crimeIds = parseUuidFilterList(crime_id);
      if (crimeIds.length === 1) {
        qb.andWhere('app.crime_id = :crime_id', { crime_id: crimeIds[0] });
      } else if (crimeIds.length > 1) {
        qb.andWhere('app.crime_id IN (:...crime_ids)', { crime_ids: crimeIds });
      } else {
        qb.andWhere('app.crime_id = :crime_id', { crime_id: crime_id.trim() });
      }
    }

    if (crime_method_id && crime_method_id.trim()) {
      const methodIds = parseUuidFilterList(crime_method_id);
      if (methodIds.length === 1) {
        qb.andWhere('app.crime_method_id = :crime_method_id', {
          crime_method_id: methodIds[0],
        });
      } else if (methodIds.length > 1) {
        qb.andWhere('app.crime_method_id IN (:...crime_method_ids)', {
          crime_method_ids: methodIds,
        });
      } else {
        qb.andWhere('app.crime_method_id = :crime_method_id', {
          crime_method_id: crime_method_id.trim(),
        });
      }
    }

    if (application_number && application_number.trim()) {
      qb.andWhere(
        `(app.application_number ILIKE :appNum OR ${sqlDualScriptLike('app.application_number', 'appNumNorm')})`,
        {
          appNum: `%${escapeLikePattern(application_number.trim())}%`,
          appNumNorm: buildDualScriptLikeParam(application_number.trim()),
        },
      );
    }

    if (citizen_name && citizen_name.trim()) {
      const cName = `%${escapeLikePattern(citizen_name.trim())}%`;
      const cNameNorm = buildDualScriptLikeParam(citizen_name.trim());
      qb.andWhere(
        `(citizen.full_name ILIKE :cName OR ${sqlDualScriptLike('citizen.full_name', 'cNameNorm')})`,
        { cName, cNameNorm },
      );
    }

    if (card_number && card_number.trim()) {
      const cleanedCard = card_number.replace(/\D/g, '') || card_number.trim();
      const cardQ = `%${escapeLikePattern(cleanedCard)}%`;
      qb.andWhere(
        `(
          EXISTS (
            SELECT 1 FROM cards c
            WHERE c.id = app.card_id AND (c.card_number ILIKE :cardQ OR c.masked_number ILIKE :cardQ)
          )
          OR EXISTS (
            SELECT 1 FROM transfers t
            LEFT JOIN cards sc ON sc.id = t.sender_card_id
            LEFT JOIN cards rc ON rc.id = t.receiver_card_id
            WHERE (t.id = app.transfer_id OR t.application_id = app.id)
              AND (sc.card_number ILIKE :cardQ OR sc.masked_number ILIKE :cardQ OR rc.card_number ILIKE :cardQ OR rc.masked_number ILIKE :cardQ)
          )
          OR EXISTS (
            SELECT 1 FROM entity_application_links eal
            INNER JOIN cards ec ON ec.id = eal.card_id
            WHERE eal.application_id = app.id AND eal.card_id IS NOT NULL AND (ec.card_number ILIKE :cardQ OR ec.masked_number ILIKE :cardQ)
          )
          OR CAST(app.suspect_tree AS text) ILIKE :cardQ
        )`,
        { cardQ },
      );
    }

    if (phone_number && phone_number.trim()) {
      const cleanedPhone = phone_number.replace(/\D/g, '') || phone_number.trim();
      const phoneQ = `%${escapeLikePattern(cleanedPhone)}%`;
      qb.andWhere(
        `(
          citizen.phone_number ILIKE :phoneQ
          OR EXISTS (
            SELECT 1 FROM entity_application_links eal
            INNER JOIN phones ph ON ph.id = eal.phone_id
            WHERE eal.application_id = app.id AND eal.phone_id IS NOT NULL AND ph.phone_number ILIKE :phoneQ
          )
          OR CAST(app.suspect_tree AS text) ILIKE :phoneQ
        )`,
        { phoneQ },
      );
    }

    if (description && description.trim()) {
      const desc = `%${escapeLikePattern(description.trim())}%`;
      const descNorm = buildDualScriptLikeParam(description.trim());
      qb.andWhere(
        `(app.description ILIKE :desc OR ${sqlDualScriptLike('app.description', 'descNorm')} OR app.officer_notes ILIKE :desc OR ${sqlDualScriptLike('app.officer_notes', 'descNorm')})`,
        { desc, descNorm },
      );
    }

    const ymdRe = /^\d{4}-\d{2}-\d{2}/;
    if (date && ymdRe.test(date.trim())) {
      const dStr = date.trim().slice(0, 10);
      qb.andWhere(
        'COALESCE(app.date, app.created_at) >= :filterDayStart AND COALESCE(app.date, app.created_at) <= :filterDayEnd',
        { filterDayStart: tashkentDayStart(dStr), filterDayEnd: tashkentDayEnd(dStr) },
      );
    }

    if (date_from && ymdRe.test(date_from.trim())) {
      qb.andWhere('COALESCE(app.date, app.created_at) >= :date_from', {
        date_from: tashkentDayStart(date_from.trim().slice(0, 10)),
      });
    }

    if (date_to && ymdRe.test(date_to.trim())) {
      qb.andWhere('COALESCE(app.date, app.created_at) <= :date_to', {
        date_to: tashkentDayEnd(date_to.trim().slice(0, 10)),
      });
    }

    const lossSubquery = `((SELECT COALESCE(SUM(t.amount), 0) FROM transfers t WHERE (t.id = app.transfer_id OR t.application_id = app.id) AND COALESCE(t.is_transit, false) = false AND (t.currency IS NULL OR UPPER(t.currency) = 'UZS')) + (SELECT COALESCE(SUM(d.amount), 0) FROM application_damages d WHERE d.application_id = app.id AND (d.currency IS NULL OR UPPER(d.currency) = 'UZS')))`;
    if (
      min_amount !== undefined &&
      min_amount !== null &&
      String(min_amount).trim() !== '' &&
      !Number.isNaN(Number(min_amount))
    ) {
      qb.andWhere(`${lossSubquery} >= :minAmount`, { minAmount: Number(min_amount) });
    }
    if (
      max_amount !== undefined &&
      max_amount !== null &&
      String(max_amount).trim() !== '' &&
      !Number.isNaN(Number(max_amount))
    ) {
      qb.andWhere(`${lossSubquery} <= :maxAmount`, { maxAmount: Number(max_amount) });
    }

    if (repeat_type && repeat_type.trim()) {
      const rt = repeat_type.trim().toUpperCase();
      if (rt === 'ALL_REPEAT' || rt === 'REPEAT_GROUP') {
        qb.andWhere("app.repeat_type IN ('REPEAT', 'DUPLICATE', 'SUPPLEMENTAL')");
      } else if (rt === 'PRIMARY') {
        qb.andWhere("(app.repeat_type = 'PRIMARY' OR app.repeat_type IS NULL)");
      } else {
        qb.andWhere('app.repeat_type = :repeat_type', { repeat_type: rt });
      }
    }
    const informedFlag = informed?.trim().toLowerCase();
    if (informedFlag === 'true') {
      qb.andWhere(
        'EXISTS (SELECT 1 FROM awareness_statuses aws WHERE aws.id = app.awareness_status_id AND aws.is_informed = true)',
      );
    } else if (informedFlag === 'false') {
      qb.andWhere(
        '(app.awareness_status_id IS NULL OR NOT EXISTS (SELECT 1 FROM awareness_statuses aws WHERE aws.id = app.awareness_status_id AND aws.is_informed = true))',
      );
    }
    if (awareness_status_id && awareness_status_id.trim()) {
      const awIds = parseUuidFilterList(awareness_status_id);
      if (awIds.length === 1) {
        qb.andWhere('app.awareness_status_id = :awareness_status_id', {
          awareness_status_id: awIds[0],
        });
      } else if (awIds.length > 1) {
        qb.andWhere('app.awareness_status_id IN (:...awareness_status_ids)', {
          awareness_status_ids: awIds,
        });
      }
    }

    const effectiveExtSysId = (missing_external_system_id || external_system_id || '').trim();
    if (effectiveExtSysId && isUUID(effectiveExtSysId)) {
      const wantEntered =
        !missing_external_system_id &&
        (external_system_status || '').trim().toLowerCase() === 'entered';
      if (wantEntered) {
        qb.andWhere(
          `EXISTS (SELECT 1 FROM application_external_systems aes WHERE aes.application_id = app.id AND aes.external_system_id = :extSysId)`,
          { extSysId: effectiveExtSysId },
        );
      } else {
        qb.andWhere(
          `NOT EXISTS (SELECT 1 FROM application_external_systems aes WHERE aes.application_id = app.id AND aes.external_system_id = :extSysId)`,
          { extSysId: effectiveExtSysId },
        );
      }
    }

    if (row_color && row_color.trim()) {
      const rc = row_color.trim().toLowerCase();
      if (rc === 'any') {
        qb.andWhere('app.row_color IS NOT NULL');
      } else if (rc === 'none') {
        qb.andWhere('app.row_color IS NULL');
      } else if (/^[a-z0-9_-]{1,40}$/.test(rc)) {
        qb.andWhere('app.row_color = :row_color', { row_color: rc });
      }
    }

    if (isMineFlag(mine)) {
      await this.responsibilityMatch!.applyMineFilter(qb, 'APPLICATION', 'app', currentUser?.sub);
    }

    const normalizedSortOrder: 'ASC' | 'DESC' =
      sort_order?.trim().toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
    const normalizedSortBy = sort_by?.trim().toLowerCase() || '';
    const sortExprMap: Record<string, string> = {
      date: 'COALESCE(app.date, app.created_at)',
      application_number: 'app.application_number',
      district: 'district.name',
      crime: 'crime.article',
      status: 'COALESCE(application_status.name, app.status)',
      citizen: 'citizen.full_name',
      deadline: 'app.deadline_at',
      loss_amount: lossSubquery,
    };
    const sortExpr = sortExprMap[normalizedSortBy] ?? null;

    if (!sortExpr) {
      qb.orderBy(
        'app.created_at',
        normalizedSortBy === 'created_at' ? normalizedSortOrder : 'DESC',
      );
    }
    return { qb, allowedDistrictIds, sortExpr, sortDir: normalizedSortOrder };
  }

  async findAll(
    pageOrParams:
      | number
      | {
          page?: number;
          limit?: number;
          search?: string;
          status?: string;
          status_id?: string;
          district_id?: string;
          crime_id?: string;
          crime_method_id?: string;
          application_number?: string;
          citizen_name?: string;
          card_number?: string;
          phone_number?: string;
          description?: string;
          date?: string;
          date_from?: string;
          date_to?: string;
          min_amount?: string | number;
          max_amount?: string | number;
          relations_filter?: string;
          sla_filter?: string;
          repeat_type?: string;
          awareness_status_id?: string;
          external_system_id?: string;
          external_system_status?: string;
          missing_external_system_id?: string;
          row_color?: string;
          has_criminal_case?: string;
          informed?: string;
          mine?: string;
          quality_issue?: string;
          sort_by?: string;
          sort_order?: string;
        } = 1,
    limitParam = 10,
    searchParam?: string,
    statusParam?: string,
    currentUser?: JwtAccessPayload,
  ): Promise<PaginatedResult<Application>> {
    let page = 1;
    let limit = 10;
    let search: string | undefined;
    let status: string | undefined;
    let status_id: string | undefined;
    let district_id: string | undefined;
    let crime_id: string | undefined;
    let crime_method_id: string | undefined;
    let application_number: string | undefined;
    let citizen_name: string | undefined;
    let card_number: string | undefined;
    let phone_number: string | undefined;
    let description: string | undefined;
    let date: string | undefined;
    let date_from: string | undefined;
    let date_to: string | undefined;
    let min_amount: string | number | undefined;
    let max_amount: string | number | undefined;
    let relations_filter: string | undefined;
    let sla_filter: string | undefined;
    let repeat_type: string | undefined;
    let awareness_status_id: string | undefined;
    let external_system_id: string | undefined;
    let external_system_status: string | undefined;
    let missing_external_system_id: string | undefined;
    let row_color: string | undefined;
    let has_criminal_case: string | undefined;
    let informed: string | undefined;
    let mine: string | undefined;
    let quality_issue: string | undefined;
    let sort_by: string | undefined;
    let sort_order: string | undefined;

    if (typeof pageOrParams === 'object') {
      page = Number(pageOrParams.page) || 1;
      limit = Number(pageOrParams.limit) || 10;
      search = pageOrParams.search;
      status = pageOrParams.status;
      status_id = pageOrParams.status_id;
      district_id = pageOrParams.district_id;
      crime_id = pageOrParams.crime_id;
      crime_method_id = pageOrParams.crime_method_id;
      application_number = pageOrParams.application_number;
      citizen_name = pageOrParams.citizen_name;
      card_number = pageOrParams.card_number;
      phone_number = pageOrParams.phone_number;
      description = pageOrParams.description;
      date = pageOrParams.date;
      date_from = pageOrParams.date_from;
      date_to = pageOrParams.date_to;
      min_amount = pageOrParams.min_amount;
      max_amount = pageOrParams.max_amount;
      relations_filter = pageOrParams.relations_filter;
      sla_filter = pageOrParams.sla_filter;
      repeat_type = pageOrParams.repeat_type;
      awareness_status_id = pageOrParams.awareness_status_id;
      external_system_id = pageOrParams.external_system_id;
      external_system_status = pageOrParams.external_system_status;
      missing_external_system_id = pageOrParams.missing_external_system_id;
      row_color = pageOrParams.row_color;
      has_criminal_case = pageOrParams.has_criminal_case;
      informed = pageOrParams.informed;
      mine = pageOrParams.mine;
      quality_issue = pageOrParams.quality_issue;
      sort_by = pageOrParams.sort_by;
      sort_order = pageOrParams.sort_order;
    } else {
      page = Number(pageOrParams) || 1;
      limit = Number(limitParam) || 10;
      search = searchParam;
      status = statusParam;
    }

    page = Math.max(1, page);
    limit = Math.max(1, limit);

    const { qb, allowedDistrictIds, sortExpr, sortDir } = await this.buildApplicationFilterQuery(
      {
        search,
        status,
        status_id,
        district_id,
        crime_id,
        crime_method_id,
        application_number,
        citizen_name,
        card_number,
        phone_number,
        description,
        date,
        date_from,
        date_to,
        min_amount,
        max_amount,
        sla_filter,
        repeat_type,
        awareness_status_id,
        external_system_id,
        external_system_status,
        missing_external_system_id,
        row_color,
        has_criminal_case,
        informed,
        mine,
        quality_issue,
        sort_by,
        sort_order,
      },
      currentUser,
    );

    const relations = {
      application_status: true,
      awareness_status: true,
      documents: true,
      source: true,
      rejection_reason: true,
      created_by: true,
      citizen: {
        district: true,
        neighborhood: true,
      },
      district: true,
      crime: true,
      crime_method: true,
      card: true,
      damages: true,
      external_systems: { external_system: true },
      transfer: {
        sender_card: true,
        receiver_card: true,
        receiver_identifier: true,
      },
      custom_fields: {
        card: true,
        transfer: true,
      },
    };

    const sanitizeListItems = (list: Application[]) => {
      for (const item of list) {
        delete (item as Partial<Application>).suspect_tree;
        if (item.created_by) {
          item.created_by = {
            id: item.created_by.id,
            first_name: item.created_by.first_name,
            last_name: item.created_by.last_name,
          } as User;
        }
        if (Array.isArray(item.documents)) {
          item.documents = item.documents.map(
            (doc) => ({ id: doc.id, title: doc.title }) as Application['documents'][number],
          );
        }
      }
    };

    if (
      relations_filter === 'with_relations' ||
      relations_filter === 'fraud_card' ||
      relations_filter === 'fraud_clue' ||
      relations_filter === 'cross_role'
    ) {
      // To'liq 15-relation gidratsiyasisiz faqat yengil ustunlarni olib bog'lanishlarni hisoblaymiz
      qb.select(['app.id', 'app.created_at', 'app.citizen_id', 'app.card_id', 'app.transfer_id']);
      if (sortExpr) {
        qb.addSelect(sortExpr, 'app_sort_value')
          .orderBy('app_sort_value', sortDir, 'NULLS LAST')
          .addOrderBy('app.created_at', 'DESC');
      }
      const lightweightApps = await qb.getMany();
      if (lightweightApps.length === 0) {
        return {
          items: [],
          meta: {
            total: 0,
            page,
            limit,
            totalPages: 1,
            hasNextPage: false,
            hasPreviousPage: false,
          },
        };
      }

      const BATCH = 500;
      const filteredSummaryById = new Map<string, Application['relations_summary']>();
      const filteredIds: string[] = [];
      for (let i = 0; i < lightweightApps.length; i += BATCH) {
        const batch = lightweightApps.slice(i, i + BATCH);
        await this.relationsService.attachRelationsSummaries(batch, allowedDistrictIds);
        for (const item of batch) {
          const rs = item.relations_summary;
          if (!rs) continue;
          const matches =
            (relations_filter === 'with_relations' &&
              (rs.total > 0 || (rs.detected_crimes_count || 0) > 0)) ||
            (relations_filter === 'fraud_card' && (rs.cards > 0 || rs.has_fraud_card_link)) ||
            (relations_filter === 'fraud_clue' && (rs.suspects || 0) > 0) ||
            (relations_filter === 'cross_role' && Boolean(rs.has_cross_role_collision));
          if (matches) {
            filteredIds.push(item.id);
            filteredSummaryById.set(item.id, rs);
          }
        }
      }

      const total = filteredIds.length;
      const skip = (page - 1) * limit;
      const pageIds = filteredIds.slice(skip, skip + limit);
      let paginatedItems: Application[] = [];
      if (pageIds.length > 0) {
        paginatedItems = await this.applicationRepo.find({
          where: { id: In(pageIds) },
          relations,
        });
        const pageOrderMap = new Map(pageIds.map((id, idx) => [id, idx]));
        paginatedItems.sort(
          (a, b) => (pageOrderMap.get(a.id) ?? 0) - (pageOrderMap.get(b.id) ?? 0),
        );
        for (const item of paginatedItems) {
          item.relations_summary = filteredSummaryById.get(item.id);
        }
        await this.attachChainCounts(paginatedItems);
        sanitizeListItems(paginatedItems);
      }

      const totalPages = Math.ceil(total / limit) || 1;

      return {
        items: paginatedItems,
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

    const skip = (page - 1) * limit;
    let ids: string[] = [];
    let total = 0;

    if (sortExpr) {
      total = await qb.clone().getCount();
      if (total > 0) {
        const rawRows = await qb
          .select('app.id', 'id')
          .addSelect(sortExpr, 'app_sort_value')
          .orderBy('app_sort_value', sortDir, 'NULLS LAST')
          .addOrderBy('app.created_at', 'DESC')
          .offset(skip)
          .limit(limit)
          .getRawMany<{ id: string }>();
        ids = rawRows.map((r) => r.id);
      }
    } else {
      const [matchedApps, matchedTotal] = await qb
        .select(['app.id', 'app.created_at'])
        .skip(skip)
        .take(limit)
        .getManyAndCount();
      ids = matchedApps.map((a) => a.id);
      total = matchedTotal;
    }

    let items: Application[] = [];

    if (ids.length > 0) {
      items = await this.applicationRepo.find({
        where: { id: In(ids) },
        relations,
      });
      const orderMap = new Map(ids.map((id, idx) => [id, idx]));
      items.sort((a, b) => (orderMap.get(a.id) ?? 0) - (orderMap.get(b.id) ?? 0));
      await this.relationsService.attachRelationsSummaries(items, allowedDistrictIds);
      await this.attachChainCounts(items);
      sanitizeListItems(items);
    }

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
   * Filterlangan barcha arizalarni Excel (.xlsx) faylga eksport qilish
   */
  async exportToExcel(
    params: {
      search?: string;
      status?: string;
      status_id?: string;
      district_id?: string;
      crime_id?: string;
      crime_method_id?: string;
      application_number?: string;
      citizen_name?: string;
      card_number?: string;
      phone_number?: string;
      description?: string;
      date?: string;
      date_from?: string;
      date_to?: string;
      min_amount?: string | number;
      max_amount?: string | number;
      relations_filter?: string;
      repeat_type?: string;
      awareness_status_id?: string;
      external_system_id?: string;
      external_system_status?: string;
      missing_external_system_id?: string;
      row_color?: string;
      has_criminal_case?: string;
      mine?: string;
      sla_filter?: string;
      informed?: string;
      quality_issue?: string;
      sort_by?: string;
      sort_order?: string;
    },
    res: Response,
    currentUser?: JwtAccessPayload,
  ): Promise<void> {
    const result = await this.findAll(
      {
        ...params,
        page: 1,
        limit: 10000,
      },
      10000,
      undefined,
      undefined,
      currentUser,
    );

    const appIds = result.items.map((a) => a.id);
    let exportItems = result.items;
    const extraTransfersMap = new Map<string, Transfer[]>();
    if (appIds.length > 0) {
      const hydratedApps = await this.applicationRepo.find({
        where: { id: In(appIds), is_deleted: false },
        relations: {
          application_status: true,
          awareness_status: true,
          source: true,
          rejection_reason: true,
          created_by: true,
          root_application: true,
          parent_application: true,
          workplace: true,
          citizen: {
            district: true,
            neighborhood: true,
            occupation_category: true,
            occupation: true,
            workplace: true,
          },
          district: true,
          crime: true,
          crime_method: { fields: true },
          card: true,
          damages: true,
          transfer: {
            payment_provider: true,
            sender_card: { bank: true, citizen: true },
            receiver_card: { bank: true, citizen: true },
            receiver_identifier: true,
          },
          custom_fields: {
            card: { bank: true },
            transfer: {
              payment_provider: true,
              sender_card: { bank: true, citizen: true },
              receiver_card: { bank: true, citizen: true },
              receiver_identifier: true,
            },
          },
        },
      });
      if (Array.isArray(hydratedApps) && hydratedApps.length > 0) {
        const hydratedById = new Map(hydratedApps.map((app) => [app.id, app]));
        exportItems = result.items.map((listItem) => {
          const full = hydratedById.get(listItem.id);
          if (!full) return listItem;
          full.relations_summary = listItem.relations_summary;
          return full;
        });
      }

      const linkedTransfers = await this.transferRepo.find({
        where: { application_id: In(appIds) },
        relations: {
          payment_provider: true,
          sender_card: { bank: true, citizen: true },
          receiver_card: { bank: true, citizen: true },
          receiver_identifier: true,
        },
        order: { transfer_at: 'ASC', created_at: 'ASC' },
      });
      for (const tr of linkedTransfers) {
        if (!tr.application_id) continue;
        const list = extraTransfersMap.get(tr.application_id) ?? [];
        list.push(tr);
        extraTransfersMap.set(tr.application_id, list);
      }
    }

    const workbook = await this.excelService.generateWorkbook(exportItems, extraTransfersMap);

    const now = new Date();
    const dateStr = toTashkentYmd(now);
    const fileName = `Arizalar_Hisoboti_${dateStr}.xlsx`;

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);

    await workbook.xlsx.write(res);
    res.end();
  }

  /**
   * Tanlangan murojaatlarni CyberControl tizimi import shablonida (murojaat_shablon.xlsx) yuklab olish
   */
  async exportCyberControlTemplate(
    ids: string[],
    res: Response,
    currentUser?: JwtAccessPayload,
  ): Promise<void> {
    const uniqueIds = Array.from(new Set(ids.filter((id) => Boolean(id && id.trim()))));
    if (uniqueIds.length === 0) {
      throw new NotFoundException('Eksport uchun kamida bitta murojaat tanlanishi shart');
    }

    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);

    const apps = await this.applicationRepo.find({
      where: {
        id: In(uniqueIds),
        is_deleted: false,
      },
      relations: {
        citizen: {
          district: true,
          neighborhood: true,
          occupation_category: true,
          occupation: true,
          workplace: true,
        },
        workplace: true,
        district: true,
        crime: true,
        crime_method: true,
        damages: true,
        transfer: true,
        custom_fields: {
          citizen: {
            district: true,
            neighborhood: true,
            occupation_category: true,
            occupation: true,
            workplace: true,
          },
          transfer: true,
        },
      },
    });

    if (apps.length === 0) {
      throw new NotFoundException('Tanlangan murojaatlar topilmadi');
    }

    const filteredApps =
      allowedDistrictIds !== null
        ? apps.filter((a) => a.district_id && allowedDistrictIds.includes(a.district_id))
        : apps;

    if (filteredApps.length === 0) {
      throw new ForbiddenException(
        'Tanlangan murojaatlarni eksport qilish uchun ruxsat mavjud emas',
      );
    }

    // Foydalanuvchi tanlagan tartibni saqlaymiz
    const orderMap = new Map(uniqueIds.map((id, idx) => [id, idx]));
    filteredApps.sort((a, b) => (orderMap.get(a.id) ?? 0) - (orderMap.get(b.id) ?? 0));

    // Qo'shimcha application_id orqali bog'langan transferlarni ham yig'amiz
    const appIds = filteredApps.map((a) => a.id);
    const linkedTransfers = await this.transferRepo.find({
      where: { application_id: In(appIds) },
    });
    const extraTransfersMap = new Map<string, Transfer[]>();
    for (const tr of linkedTransfers) {
      if (!tr.application_id) continue;
      const list = extraTransfersMap.get(tr.application_id) ?? [];
      list.push(tr);
      extraTransfersMap.set(tr.application_id, list);
    }

    const workbook = await this.cyberControlExcelService.generateWorkbook(
      filteredApps,
      extraTransfersMap,
    );

    const dateStr = toTashkentYmd(new Date());
    const fileName = `murojaat_shablon_${dateStr}.xlsx`;

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);

    await workbook.xlsx.write(res);
    res.end();
  }

  async getRelations(id: string, currentUser?: JwtAccessPayload) {
    const currentApp = await this.findOne(id, currentUser);
    return this.relationsService.getRelations(currentApp, currentUser);
  }

  public identifyBank(cardNumber?: string | null): string {
    return this.relationsService.identifyBank(cardNumber);
  }

  /**
   * O'chirilmagan arizani o'qiydi va tuman bo'yicha ruxsatni tekshiradi (IDOR himoyasi).
   * Yozish amallari faqat kerakli bog'lanishlarni so'raydi, to'liq ko'rinish esa `findOne` da.
   */
  private async loadAccessibleApplication(
    id: string,
    currentUser: JwtAccessPayload | undefined,
    options: Pick<FindOneOptions<Application>, 'relations' | 'relationLoadStrategy'>,
  ): Promise<Application> {
    const application = await this.applicationRepo.findOne({
      ...options,
      where: { id, is_deleted: false },
    });

    if (!application) {
      throw new NotFoundException(`Ariza (ID: ${id}) topilmadi`);
    }

    // IDOR himoyasi: Tuman darajasidagi xodim faqat o'ziga biriktirilgan tuman(lar) arizasini ko'ra oladi
    if (currentUser && isDistrictScopedRole(currentUser.role)) {
      const assignedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
      assertDistrictAccess(
        assignedDistrictIds,
        application.district_id,
        "Siz faqat o'zingizga biriktirilgan tuman(lar) arizalarini ko'rishingiz mumkin",
      );
    }

    return application;
  }

  async findOne(id: string, currentUser?: JwtAccessPayload): Promise<Application> {
    // `query` strategiyasi: har bog'lanish alohida so'rov bilan. Bitta ulkan JOIN massivlarni
    // o'zaro ko'paytirib yuborardi (tarix × hujjat × zarar × telefon ...)
    const application = await this.loadAccessibleApplication(id, currentUser, {
      relationLoadStrategy: 'query',
      relations: {
        application_status: true,
        awareness_status: true,
        parent_application: true,
        root_application: true,
        status_history: { changed_by: true },
        documents: true,
        source: true,
        rejection_reason: true,
        criminal_case: {
          crime: true,
          district: true,
          investigating_organ: true,
          investigator: true,
        },
        workplace: {
          district: true,
          neighborhood: true,
          occupation_category: true,
        },
        created_by: true,
        citizen: {
          district: true,
          neighborhood: true,
          occupation_category: true,
          occupation: true,
          workplace: {
            district: true,
            neighborhood: true,
            occupation_category: true,
          },
        },
        district: true,
        crime: true,
        crime_method: { fields: true },
        card: {
          bank: true,
          citizen: true,
          card_phones: { phone: { citizen: true } },
        },
        damages: { bank: true, payment_provider: true },
        external_systems: { external_system: true },
        transfer: {
          payment_provider: true,
          sender_card: {
            bank: true,
            citizen: true,
            card_phones: { phone: { citizen: true } },
          },
          receiver_card: {
            bank: true,
            citizen: true,
            card_phones: { phone: { citizen: true } },
          },
          receiver_identifier: true,
          custom_fields: {
            bank: true,
            card: true,
            citizen: true,
          },
        },
        custom_fields: {
          citizen: {
            district: true,
            neighborhood: true,
            occupation_category: true,
            occupation: true,
          },
          card: {
            bank: true,
            citizen: true,
            card_phones: { phone: { citizen: true } },
          },
          crime: true,
          district: true,
          transfer: {
            payment_provider: true,
            sender_card: {
              bank: true,
              citizen: true,
              card_phones: { phone: { citizen: true } },
            },
            receiver_card: {
              bank: true,
              citizen: true,
              card_phones: { phone: { citizen: true } },
            },
            receiver_identifier: true,
          },
        },
      },
    });

    if (application.status_history && application.status_history.length > 1) {
      application.status_history.sort(
        (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
      );
    }

    // Alohida so'rovlar tartibni kafolatlamaydi: massivlar shu yerda barqaror tartiblanadi
    const createdMs = (row: { created_at?: Date | string }) =>
      row.created_at ? new Date(row.created_at).getTime() : 0;
    const byOrder = (
      a: { order?: number | null; created_at?: Date },
      b: { order?: number | null; created_at?: Date },
    ) => (a.order ?? 0) - (b.order ?? 0) || createdMs(a) - createdMs(b);
    const byCreated = (a: { created_at?: Date }, b: { created_at?: Date }) =>
      createdMs(a) - createdMs(b);

    application.custom_fields?.sort(byOrder);
    application.damages?.sort(byOrder);
    application.documents?.sort(byCreated);
    application.external_systems?.sort(byCreated);
    application.crime_method?.fields?.sort(
      (a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || createdMs(a) - createdMs(b),
    );

    // `query` strategiyasida Transfer'ning @AfterLoad'i eager terminal/merchant yuklanishidan oldin
    // ishlaydi, shuning uchun `terminal_code` / `merchant_code` qayta to'ldiriladi
    const transfers = [
      application.transfer,
      ...(application.custom_fields ?? []).map((cf) => cf.transfer),
    ];
    for (const transfer of transfers) {
      transfer?.exposeTerminalMerchantCodes?.();
      transfer?.custom_fields?.sort(byOrder);
    }

    const sortPhones = (
      card?: { card_phones?: Array<{ is_active?: boolean; created_at?: Date | string }> } | null,
    ) => {
      if (!card?.card_phones || card.card_phones.length <= 1) return;
      card.card_phones.sort((a, b) => {
        if (Boolean(a.is_active) !== Boolean(b.is_active)) return a.is_active ? -1 : 1;
        const tA = a.created_at ? new Date(a.created_at).getTime() : 0;
        const tB = b.created_at ? new Date(b.created_at).getTime() : 0;
        return tB - tA;
      });
    };
    sortPhones(application.card);
    sortPhones(application.transfer?.sender_card);
    sortPhones(application.transfer?.receiver_card);
    for (const cf of application.custom_fields || []) {
      sortPhones(cf.card);
      sortPhones(cf.transfer?.sender_card);
      sortPhones(cf.transfer?.receiver_card);
    }

    await this.attachChainCounts([application]);
    return application;
  }

  /**
   * Murojaat zanjiri (Birlamchi -> Takroriy -> Dublikat -> Qo'shimcha) xronologik ro'yxati
   */
  async getApplicationChain(id: string, currentUser?: JwtAccessPayload) {
    const current = await this.findOne(id, currentUser);
    return this.chainService.getApplicationChainForCurrent(current, currentUser);
  }

  /**
   * Fuqaroning avvalgi arizalari (yangi ariza yaratayotganda takroriylikni avtomatik aniqlash uchun)
   */
  async findByCitizen(citizenId: string, excludeId?: string, currentUser?: JwtAccessPayload) {
    let assignedDistrictIds: string[] | null = null;
    if (currentUser && isDistrictScopedRole(currentUser.role)) {
      assignedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
      if (assignedDistrictIds && assignedDistrictIds.length === 0) {
        return [];
      }
    }

    const qb = this.applicationRepo
      .createQueryBuilder('app')
      .leftJoinAndSelect('app.application_status', 'application_status')
      .leftJoinAndSelect('app.district', 'district')
      .leftJoinAndSelect('app.crime', 'crime')
      .leftJoinAndSelect('app.source', 'source')
      .where('app.is_deleted = false')
      .andWhere('app.citizen_id = :citizenId', { citizenId })
      .orderBy('app.date', 'DESC', 'NULLS LAST')
      .addOrderBy('app.created_at', 'DESC')
      .take(20);

    if (excludeId && isUUID(excludeId)) {
      qb.andWhere('app.id != :excludeId', { excludeId });
    }
    if (assignedDistrictIds !== null) {
      qb.andWhere('app.district_id IN (:...userDistricts)', {
        userDistricts: assignedDistrictIds,
      });
    }

    const apps = await qb.getMany();
    return apps.map((a) => ({
      id: a.id,
      application_number: a.application_number,
      date: a.date || a.created_at,
      repeat_type: a.repeat_type,
      repeat_sequence: a.repeat_sequence,
      root_application_id: a.root_application_id,
      status_name: a.application_status?.name || a.status || 'Yangi',
      status_color: a.application_status?.color || 'blue',
      district_id: a.district_id,
      district_name: a.district?.name || null,
      crime_id: a.crime_id,
      crime_name: a.crime?.article || a.crime?.title || null,
      crime_method_id: a.crime_method_id,
      source_name: a.source?.name || null,
      description: a.description ? a.description.slice(0, 140) : null,
    }));
  }

  async extendDeadline(
    id: string,
    dto: {
      new_deadline_at?: string;
      extend_days?: number;
      reason: string;
      prosecutor_approval_number?: string;
      prosecutor_approval_date?: string;
      switch_to_extended_status?: boolean;
    },
    currentUser?: JwtAccessPayload,
  ): Promise<Application> {
    const application = await this.findOne(id, currentUser);

    if (currentUser?.role === Role.BOSS) {
      throw new ForbiddenException(
        "Rahbar (Boss) hisobi faqat ma'lumotlarni ko'rish (read-only) rejimida ishlaydi",
      );
    }

    const reason = dto.reason?.trim();
    if (!reason) {
      throw new BadRequestException('Muddatni uzaytirish sababi kiritilishi shart');
    }

    const baseDate = application.date || application.created_at || new Date();
    const oldDeadline = application.deadline_at;
    let newDeadline: Date;

    if (dto.new_deadline_at) {
      newDeadline = new Date(dto.new_deadline_at);
    } else {
      const days = Math.max(1, Math.min(365, Number(dto.extend_days) || 30));
      newDeadline = new Date(new Date(baseDate).getTime() + days * 24 * 60 * 60 * 1000);
    }

    if (Number.isNaN(newDeadline.getTime())) {
      throw new BadRequestException('Yangi muddat sanasi noto‘g‘ri');
    }

    const actorUser = currentUser
      ? await this.userRepo.findOne({ where: { auth_id: currentUser.sub } })
      : null;

    const oldStatusId = application.status_id;
    const oldStatusName = application.application_status?.name || application.status || null;
    let targetStatus = application.application_status;

    if (dto.switch_to_extended_status !== false) {
      const extendedStatus = await this.statusRepo.findOne({
        where: [{ code: 'MUDDATI_UZAYTIRILGAN' }, { category: ApplicationStatusCategory.EXTENDED }],
      });
      if (extendedStatus) {
        targetStatus = extendedStatus;
        application.status_id = extendedStatus.id;
        application.status = extendedStatus.code || extendedStatus.name;
      }
    }

    const totalDays = Math.max(
      1,
      Math.round((newDeadline.getTime() - new Date(baseDate).getTime()) / (24 * 60 * 60 * 1000)),
    );

    delete (application as unknown as Record<string, unknown>).application_status;
    delete (application as unknown as Record<string, unknown>).status_history;

    application.deadline_at = newDeadline;
    application.extended_until = newDeadline;
    application.extension_reason = reason;
    application.sla_days = totalDays;
    application.prosecutor_approval_number = dto.prosecutor_approval_number?.trim() || null;
    application.prosecutor_approval_date = dto.prosecutor_approval_date
      ? new Date(dto.prosecutor_approval_date)
      : null;

    await this.applicationRepo.manager.transaction(async (manager) => {
      await manager.getRepository(Application).save(application);

      await manager.getRepository(ApplicationStatusHistory).save(
        manager.getRepository(ApplicationStatusHistory).create({
          application_id: id,
          action: 'DEADLINE_EXTENDED',
          from_status_id: oldStatusId,
          from_status_name: oldStatusName,
          to_status_id: targetStatus?.id || application.status_id,
          to_status_name: targetStatus?.name || application.status,
          old_deadline_at: oldDeadline,
          new_deadline_at: newDeadline,
          prosecutor_approval_number: application.prosecutor_approval_number,
          prosecutor_approval_date: application.prosecutor_approval_date,
          note: reason,
          changed_by_id: actorUser?.id || null,
        }),
      );
    });

    void this.slaQueueService.scheduleForApplication(id);
    const fresh = await this.findOne(id, currentUser);
    void this.notificationsService.onDeadlineExtended(
      'APPLICATION',
      fresh,
      newDeadline,
      reason,
      currentUser?.sub,
    );
    return fresh;
  }

  async getSlaOverview(currentUser?: JwtAccessPayload) {
    return this.statisticsService.getSlaOverview(currentUser);
  }

  async update(
    id: string,
    dto: UpdateApplicationDto,
    currentUser?: JwtAccessPayload,
  ): Promise<Application> {
    // Faqat ariza va statusi: to'liq ko'rinish oxirida `findOne` bilan qaytariladi
    const application = await this.loadAccessibleApplication(id, currentUser, {
      relations: { application_status: true },
    });

    let officerDistrictIds: string[] | null = null;
    if (currentUser) {
      if (currentUser.role === Role.BOSS) {
        throw new ForbiddenException(
          "Rahbar (Boss) hisobi faqat ma'lumotlarni ko'rish (read-only) rejimida ishlaydi",
        );
      }
      if (isDistrictScopedRole(currentUser.role)) {
        officerDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
        assertDistrictAccess(
          officerDistrictIds,
          application.district_id,
          "Siz faqat o'zingizga biriktirilgan tuman(lar) arizalarini tahrirlashingiz mumkin",
        );
        if (dto.district_id !== undefined) {
          assertDistrictAccess(
            officerDistrictIds,
            dto.district_id,
            "Siz arizani boshqa tumanga o'tkaza olmaysiz",
          );
        }
      }
    }

    const oldStatusId = application.status_id;
    const oldStatusName = application.application_status?.name || application.status || null;
    const oldDeadlineAt = application.deadline_at;
    const oldDateMs = application.date ? new Date(application.date).getTime() : null;

    const {
      custom_fields,
      damages,
      external_system_ids,
      date,
      deadline_at,
      sla_days,
      prosecutor_approval_date,
      decision_date,
      status_change_note,
      citizen_data: _citizen_data,
      district_data: _district_data,
      crime_data: _crime_data,
      card_data: _card_data,
      transfer_data: _transfer_data,
      workplace_data: _workplace_data,
      ...applicationData
    } = dto;
    const oldDamageStatus = application.damage_status ?? null;

    const { statusChanged, deadlineChanged } = await this.applicationRepo.manager.transaction(
      async (manager) => {
        const txAppRepo = manager.getRepository(Application);
        const txStatusRepo = manager.getRepository(ApplicationStatusEntity);
        const txHistoryRepo = manager.getRepository(ApplicationStatusHistory);
        const txCustomFieldRepo = manager.getRepository(ApplicationCustomField);

        const resolved = await this.resolverService.resolvePrimaryModels(dto, id, manager);

        // district_data orqali boshqa tumanga o'tkazish urinishini ham bloklaymiz
        if (officerDistrictIds !== null && resolved.district_id !== undefined) {
          assertDistrictAccess(
            officerDistrictIds,
            resolved.district_id,
            "Siz arizani boshqa tumanga o'tkaza olmaysiz",
          );
        }

        const nextStatusId = resolved.status_id || application.status_id;
        const nextStatusObj = nextStatusId
          ? await txStatusRepo.findOne({ where: { id: nextStatusId } })
          : null;
        const isStatusChanged = Boolean(nextStatusId && nextStatusId !== oldStatusId);

        // Yuklangan status ob'ekti yangi `status_id` ni bosib ketmasligi kerak
        delete (application as unknown as Record<string, unknown>).application_status;

        const oldPrimaryTransferId = application.transfer_id;
        const prevRepeatType = application.repeat_type;
        const prevParentId = application.parent_application_id;

        // Aniq `status_id: null` / `status: null` saqlangan statusni o'chirib yubormasligi kerak
        const safeApplicationData = { ...applicationData } as Record<string, unknown>;
        if (safeApplicationData.status_id == null) delete safeApplicationData.status_id;
        if (safeApplicationData.status == null) delete safeApplicationData.status;
        // O'tkazma va zararlar saqlangach `applyDamageStatus` yozadi
        delete safeApplicationData.damage_status;
        Object.assign(application, safeApplicationData, resolved);

        if (dto.repeat_type !== undefined || dto.parent_application_id !== undefined) {
          const nextRepeatType = dto.repeat_type ?? application.repeat_type;
          const nextParentId =
            dto.parent_application_id !== undefined
              ? dto.parent_application_id
              : application.parent_application_id;

          if (nextRepeatType !== prevRepeatType || nextParentId !== prevParentId) {
            const chainResolved = await this.resolveApplicationChain(
              txAppRepo,
              nextRepeatType,
              nextParentId,
              id,
              officerDistrictIds,
            );
            application.repeat_type = chainResolved.repeat_type;
            application.parent_application_id = chainResolved.parent_application_id;
            application.root_application_id = chainResolved.root_application_id;
            application.repeat_sequence = chainResolved.repeat_sequence;

            // Agar joriy ariza avval ildiz yoki bo'g'in bo'lgan bo'lsa, uning barcha avlodlarining root_application_id sini ham sinxronlaymiz
            const nextSubtreeRootId = chainResolved.root_application_id || id;
            if (typeof txAppRepo.createQueryBuilder === 'function') {
              await captureDirectWrite(
                manager,
                Application,
                [
                  { root_application_id: id, id: Not(id) },
                  { parent_application_id: id, id: Not(id) },
                ],
                () =>
                  txAppRepo
                    .createQueryBuilder()
                    .update(Application)
                    .set({ root_application_id: nextSubtreeRootId })
                    .where('(root_application_id = :selfId OR parent_application_id = :selfId)', {
                      selfId: id,
                    })
                    .andWhere('id != :selfId', { selfId: id })
                    .execute(),
              );
            }
          }
        }
        if (dto.repeat_reason !== undefined) {
          application.repeat_reason = dto.repeat_reason ? dto.repeat_reason.trim() : null;
        }
        if (dto.termination_note !== undefined) {
          application.termination_note = dto.termination_note ? dto.termination_note.trim() : null;
        }
        if (applicationData.application_number !== undefined) {
          const nextAppNumber = applicationData.application_number
            ? applicationData.application_number.trim()
            : null;
          if (nextAppNumber && nextAppNumber !== application.application_number) {
            await this.assertUniqueApplicationNumber(txAppRepo, nextAppNumber, id);
          }
          application.application_number = nextAppNumber;
        }
        if (date) {
          const parsedDate = new Date(date);
          if (Number.isNaN(parsedDate.getTime())) {
            throw new BadRequestException("Ariza sanasi noto'g'ri formatda");
          }
          application.date = parsedDate;
        }
        if (prosecutor_approval_date !== undefined) {
          if (prosecutor_approval_date) {
            const parsedProcDate = new Date(prosecutor_approval_date);
            if (Number.isNaN(parsedProcDate.getTime())) {
              throw new BadRequestException("Prokuror ruxsati sanasi noto'g'ri formatda");
            }
            application.prosecutor_approval_date = parsedProcDate;
          } else {
            application.prosecutor_approval_date = null;
          }
        }
        if (decision_date !== undefined) {
          if (decision_date) {
            const parsedDecisionDate = new Date(decision_date);
            if (Number.isNaN(parsedDecisionDate.getTime())) {
              throw new BadRequestException("Qaror sanasi noto'g'ri formatda");
            }
            application.decision_date = parsedDecisionDate;
          } else {
            application.decision_date = null;
          }
        }
        if (deadline_at !== undefined) {
          if (deadline_at) {
            const parsedDeadline = new Date(deadline_at);
            if (Number.isNaN(parsedDeadline.getTime())) {
              throw new BadRequestException("Muddat sanasi noto'g'ri formatda");
            }
            application.deadline_at = parsedDeadline;
          } else {
            application.deadline_at = null;
          }
        } else if (sla_days !== undefined && sla_days !== null) {
          // Forma `sla_days` ni har doim yuboradi: kun ham, sana ham o'zgarmagan bo'lsa (masalan aniq
          // sanaga uzaytirilgan) muddat qayta hisoblanmaydi
          const nextDateMs = application.date ? new Date(application.date).getTime() : null;
          const isUnchanged =
            Boolean(application.deadline_at) &&
            Number(application.sla_days) === Number(sla_days) &&
            nextDateMs === oldDateMs;
          if (!isUnchanged) {
            const base = application.date || application.created_at || new Date();
            application.deadline_at = new Date(
              new Date(base).getTime() + sla_days * 24 * 60 * 60 * 1000,
            );
          }
        }
        if (sla_days !== undefined) {
          application.sla_days = sla_days;
        }

        if (nextStatusObj) {
          if (nextStatusObj.category === ApplicationStatusCategory.CLOSED) {
            application.closed_at = application.closed_at || new Date();
          } else if (isStatusChanged) {
            application.closed_at = null;
          }
        }

        try {
          await txAppRepo.save(application);
        } catch (err) {
          if (application.application_number && isPgUniqueViolation(err)) {
            throw new ConflictException(
              `«${application.application_number}» raqamli ariza bazada allaqachon mavjud. Iltimos, ariza raqamini tekshiring yoki mavjud arizani tahrirlang.`,
            );
          }
          throw err;
        }

        const isDeadlineChanged =
          (oldDeadlineAt?.getTime() || null) !== (application.deadline_at?.getTime() || null);
        if (isStatusChanged || isDeadlineChanged) {
          const actorUser = currentUser
            ? await this.userRepo.findOne({ where: { auth_id: currentUser.sub } })
            : null;
          const isClosed = nextStatusObj?.category === ApplicationStatusCategory.CLOSED;
          await txHistoryRepo.save(
            txHistoryRepo.create({
              application_id: id,
              action: isClosed ? 'CLOSED' : isStatusChanged ? 'STATUS_CHANGED' : 'DEADLINE_CHANGED',
              from_status_id: oldStatusId,
              from_status_name: oldStatusName,
              to_status_id: nextStatusObj?.id || application.status_id,
              to_status_name: nextStatusObj?.name || application.status,
              old_deadline_at: oldDeadlineAt,
              new_deadline_at: application.deadline_at,
              decision_number: application.decision_number,
              decision_date: application.decision_date,
              note: status_change_note?.trim() || application.decision_note || null,
              changed_by_id: actorUser?.id || null,
            }),
          );
        }

        if (custom_fields !== undefined) {
          const prevFields = await txCustomFieldRepo.find({
            where: { application_id: id },
            select: { id: true, transfer_id: true },
          });
          const prevTransferIds = new Set<string>(
            prevFields.map((pf) => pf.transfer_id).filter((tid): tid is string => Boolean(tid)),
          );
          if (oldPrimaryTransferId && oldPrimaryTransferId !== application.transfer_id) {
            prevTransferIds.add(oldPrimaryTransferId);
          }

          // Qo'shimcha o'tkazmalar o'z yozuvi bilan jurnalga tushadi, shuning uchun bu yerda chiqarib tashlanadi
          const recordFields = await trackChildItems(
            manager,
            ApplicationCustomField,
            { application_id: id },
            { entity_type: 'application', entity_id: id, field: 'custom_fields' },
            (f) =>
              f.transfer_id
                ? null
                : {
                    label: f.label,
                    entity_role: f.entity_role,
                    type: f.type,
                    value: f.value,
                    citizen_id: f.citizen_id,
                    card_id: f.card_id,
                    crime_id: f.crime_id,
                    district_id: f.district_id,
                  },
          );
          await txCustomFieldRepo.delete({ application_id: id });

          // O'chirilgan qo'shimcha o'tkazmalarni processCustomFields dan OLDIN tozalaymiz,
          // shunda ularning transaction_id si shu arizaga qo'shilayotgan yangi o'tkazma bilan to'qnashmaydi
          const incomingTransferIds = new Set<string>();
          if (application.transfer_id) {
            incomingTransferIds.add(application.transfer_id);
          }
          for (const cf of custom_fields) {
            if (cf.transfer_id) incomingTransferIds.add(cf.transfer_id);
          }
          const deletedTransferIds = new Set<string>();
          const preRemovedTransferIds = Array.from(prevTransferIds).filter(
            (tid) => !incomingTransferIds.has(tid),
          );
          if (preRemovedTransferIds.length > 0) {
            for (const orphanTid of preRemovedTransferIds) {
              const otherAppRef = await txAppRepo.count({
                where: { transfer_id: orphanTid },
              });
              const otherFieldRef = await txCustomFieldRepo.count({
                where: { transfer_id: orphanTid },
              });
              if (otherAppRef === 0 && otherFieldRef === 0) {
                await this.deleteOrphanTransfer(manager, orphanTid, id);
                deletedTransferIds.add(orphanTid);
              }
            }
          }

          const keptTransferIds = new Set<string>();
          if (application.transfer_id) {
            keptTransferIds.add(application.transfer_id);
          }

          if (custom_fields.length > 0) {
            const fieldEntities = await this.resolverService.processCustomFields(
              custom_fields,
              id,
              manager,
              { primaryTransferId: application.transfer_id || null },
            );
            for (const fe of fieldEntities) {
              if (fe.transfer_id) keptTransferIds.add(fe.transfer_id);
            }
            await txCustomFieldRepo.save(fieldEntities);
          }
          await recordFields();

          // O'chirilgan qo'shimcha o'tkazmalarning bazada yetim qolishini oldini olamiz
          const removedTransferIds = Array.from(prevTransferIds).filter(
            (tid) => !keptTransferIds.has(tid) && !deletedTransferIds.has(tid),
          );
          if (removedTransferIds.length > 0) {
            for (const orphanTid of removedTransferIds) {
              const otherAppRef = await txAppRepo.count({
                where: { transfer_id: orphanTid },
              });
              const otherFieldRef = await txCustomFieldRepo.count({
                where: { transfer_id: orphanTid },
              });
              if (otherAppRef === 0 && otherFieldRef === 0) {
                await this.deleteOrphanTransfer(manager, orphanTid, id);
              }
            }
          }
        } else if (oldPrimaryTransferId && oldPrimaryTransferId !== application.transfer_id) {
          // custom_fields yuborilmagan PATCH so'rovida ham almashtirilgan/tozalangan asosiy transferni yetim qoldirmaymiz
          const otherAppRef = await txAppRepo.count({
            where: { transfer_id: oldPrimaryTransferId },
          });
          const otherFieldRef = await txCustomFieldRepo.count({
            where: { transfer_id: oldPrimaryTransferId },
          });
          if (otherAppRef === 0 && otherFieldRef === 0) {
            await this.deleteOrphanTransfer(manager, oldPrimaryTransferId, id);
          }
        }

        if (damages !== undefined) {
          await this.saveApplicationDamages(manager, id, damages);
        }

        if (external_system_ids !== undefined) {
          const actor = currentUser
            ? await manager.getRepository(User).findOne({ where: { auth_id: currentUser.sub } })
            : null;
          await this.syncApplicationExternalSystems(
            manager,
            id,
            external_system_ids,
            actor?.id || null,
          );
        }

        await applyDamageStatus(
          manager,
          id,
          dto.damage_status === undefined ? oldDamageStatus : dto.damage_status,
          oldDamageStatus,
        );

        return {
          statusChanged: isStatusChanged,
          deadlineChanged: isDeadlineChanged,
        };
      },
    );

    await this.intelligenceSync.syncApplicationById(id);
    if (statusChanged || deadlineChanged) {
      if (oldDeadlineAt) {
        void this.slaQueueService.scheduleForApplication(
          id,
          undefined,
          undefined,
          new Date(oldDeadlineAt).getTime(),
        );
      } else {
        void this.slaQueueService.scheduleForApplication(id);
      }
    }
    return this.findOne(id, currentUser);
  }

  /** `repo.delete()` subscriberni chetlab o'tadi — o'chirilgan o'tkazma tarixda ko'rinishi uchun */
  private async deleteOrphanTransfer(
    manager: EntityManager,
    transferId: string,
    applicationId: string,
  ): Promise<void> {
    const where = { id: transferId, application_id: applicationId };
    await captureDirectWrite(manager, Transfer, where, () =>
      manager.getRepository(Transfer).delete(where),
    );
  }

  private async detachDeletedApplicationFromChain(deletedApp: Application): Promise<void> {
    return this.chainService.detachDeletedApplicationFromChain(deletedApp);
  }

  async remove(
    id: string,
    currentUser?: JwtAccessPayload,
  ): Promise<{ success: boolean; message: string }> {
    const application = await this.findOne(id, currentUser);

    if (currentUser) {
      if (currentUser.role === Role.BOSS) {
        throw new ForbiddenException(
          "Rahbar (Boss) hisobi faqat ma'lumotlarni ko'rish (read-only) rejimida ishlaydi",
        );
      }

      if (currentUser.role !== Role.SUPER_ADMIN && currentUser.role !== Role.ADMIN) {
        const user = await this.userRepo.findOne({ where: { auth_id: currentUser.sub } });
        const currentUserId = user?.id;
        if (!application.created_by_id || application.created_by_id !== currentUserId) {
          throw new ForbiddenException("Faqat o'zingiz yaratgan arizani o'chira olasiz");
        }
        await this.applicationRepo.update(id, {
          is_deleted: true,
          deleted_at: new Date(),
          deleted_by_id: currentUserId || null,
        });
        await recordSoftDeleteBatch(this.applicationRepo.manager, 'application', [
          { id, summary: application.application_number },
        ]);
        await this.detachDeletedApplicationFromChain(application);
        await this.intelligenceSync.syncApplicationById(id);
        void this.slaQueueService.cancelForApplication(id);
        return { success: true, message: "Ariza arxivlandi (o'chirildi)" };
      }
    }

    const adminUser = currentUser
      ? await this.userRepo.findOne({ where: { auth_id: currentUser.sub } })
      : null;
    await this.applicationRepo.update(id, {
      is_deleted: true,
      deleted_at: new Date(),
      deleted_by_id: adminUser?.id || null,
    });
    await recordSoftDeleteBatch(this.applicationRepo.manager, 'application', [
      { id, summary: application.application_number },
    ]);
    await this.detachDeletedApplicationFromChain(application);
    await this.intelligenceSync.syncApplicationById(id);
    void this.slaQueueService.cancelForApplication(id);
    return { success: true, message: "Ariza muvaffaqiyatli o'chirildi" };
  }

  async getRealtimeDistrictScope(currentUser?: JwtAccessPayload): Promise<string[] | null> {
    if (currentUser && isDistrictScopedRole(currentUser.role)) {
      return getAllowedDistrictIds(this.userRepo, currentUser);
    }
    return null;
  }

  async updateRowColor(
    id: string,
    rawColor: string | null | undefined,
    currentUser?: JwtAccessPayload,
  ): Promise<{
    id: string;
    row_color: ApplicationRowColor | null;
    row_color_by: string | null;
    row_color_updated_at: string | null;
  }> {
    return this.bulkService.updateRowColor(id, rawColor, currentUser);
  }

  async bulkRemove(
    input: string[] | BulkApplicationSelectionDto,
    currentUser?: JwtAccessPayload,
  ): Promise<{ success: boolean; affected: number }> {
    return this.bulkService.bulkRemove(
      input,
      (params, user) => this.buildApplicationFilterQuery(params, user),
      currentUser,
    );
  }

  async bulkUpdateRowColor(
    input: string[] | BulkApplicationSelectionDto,
    rawColor: string | null | undefined,
    currentUser?: JwtAccessPayload,
  ): Promise<{
    updatedCount: number;
    items: Array<{
      id: string;
      row_color: ApplicationRowColor | null;
      row_color_by: string | null;
      row_color_updated_at: string | null;
    }>;
  }> {
    return this.bulkService.bulkUpdateRowColor(
      input,
      rawColor,
      (params, user) => this.buildApplicationFilterQuery(params, user),
      currentUser,
    );
  }

  async bulkUpdateStatus(
    dto: BulkUpdateStatusDto,
    currentUser?: JwtAccessPayload,
  ): Promise<{ updated: number; skipped: number }> {
    return this.bulkService.bulkUpdateStatus(dto, currentUser);
  }

  async getStatistics(
    period = 'month',
    startDate?: string,
    endDate?: string,
    currentUser?: JwtAccessPayload,
    crimeMethodId?: string,
  ) {
    return this.statisticsService.getStatistics(
      period,
      startDate,
      endDate,
      currentUser,
      crimeMethodId,
    );
  }

  async getMapStats(
    period = 'month',
    startDate?: string,
    endDate?: string,
    currentUser?: JwtAccessPayload,
    crimeMethodId?: string,
  ) {
    const stats = await this.statisticsService.getStatistics(
      period,
      startDate,
      endDate,
      currentUser,
      crimeMethodId,
    );
    return {
      byDistrict: stats.byDistrict,
      unassignedCount: stats.unassignedCount,
      byNeighborhood: stats.byNeighborhood,
      byOccupation: stats.byOccupation,
      byVictim: stats.byVictim,
      byAwareness: stats.byAwareness,
      scopedDistrictNames: stats.scopedDistrictNames,
    };
  }

  async getNeighborhoodApplications(
    neighborhoodId: string,
    params?: {
      period?: string;
      startDate?: string;
      endDate?: string;
      crimeCategory?: string;
      crimeMethodId?: string;
    },
    currentUser?: JwtAccessPayload,
  ) {
    return this.statisticsService.getNeighborhoodApplications(neighborhoodId, params, currentUser);
  }

  async getDistrictReport(
    period = 'month',
    startDate?: string,
    endDate?: string,
    currentUser?: JwtAccessPayload,
    filters?: ApplicationsDistrictReportFilters,
  ) {
    return this.statisticsService.getDistrictReport(
      period,
      startDate,
      endDate,
      currentUser,
      filters,
    );
  }

  async exportDistrictReportExcel(params: {
    period?: string;
    startDate?: string;
    endDate?: string;
    expandedCrimeIds?: string[];
    filters?: ApplicationsDistrictReportFilters;
    res: Response;
    currentUser?: JwtAccessPayload;
  }) {
    return this.statisticsService.exportDistrictReportExcel(params);
  }
}

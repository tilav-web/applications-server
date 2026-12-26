import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';

import { Role } from '../../common/enums/role.enum';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import {
  assertDistrictAccess,
  getAllowedDistrictIds,
} from '../../common/utils/district-scope.util';
import { normalizeForDualScriptSearch } from '../../common/utils/dual-script-search.util';
import { escapeLikePattern } from '../../common/utils/normalization.util';
import {
  tashkentDayEnd,
  tashkentDayStart,
  toTashkentYmd,
} from '../../common/utils/tashkent-date.util';
import { Application } from '../applications/application.entity';
import { Citizen } from '../applications/citizens/citizen.entity';
import { Crime } from '../applications/crimes/crime.entity';
import { CrimeMethod } from '../applications/crimes/methods/crime-method.entity';
import { District } from '../applications/districts/district.entity';
import { Neighborhood } from '../applications/neighborhoods/neighborhood.entity';
import { Occupation } from '../applications/occupations/occupation.entity';
import { Region } from '../applications/regions/region.entity';
import { ApplicationSource } from '../applications/sources/application-source.entity';
import { ApplicationStatus } from '../applications/statuses/application-status.entity';
import { Bank } from '../applications/transfers/banks/bank.entity';
import { Card } from '../applications/transfers/cards/card.entity';
import { TransferChannel } from '../applications/transfers/channels/transfer-channel.entity';
import { PaymentProvider } from '../applications/transfers/payment_providers/payment_provider.entity';
import { Transfer } from '../applications/transfers/transfer.entity';
import { Workplace } from '../applications/workplaces/workplace.entity';
import { CriminalCase } from '../criminal-cases/entities/criminal-case.entity';
import { DetectedCrime } from '../detected-crimes/entities/detected-crime.entity';
import { InvestigatingOrgan } from '../detected-crimes/entities/investigating-organ.entity';
import { Investigator } from '../detected-crimes/entities/investigator.entity';
import { DigitalIdentifierEntity } from '../intelligence/entities/digital-identifier.entity';
import { PhoneEntity } from '../intelligence/entities/phone.entity';
import { IntelligenceService } from '../intelligence/intelligence.service';
import { User } from '../users/user.entity';
import { type AgentDateRangeInput, resolveAgentRange } from './agent-period.util';
import { AGENT_REFERENCE_TYPES } from './agent-tools.catalog';
import type {
  AgentApplicationsQueryDto,
  AgentCardsQueryDto,
  AgentCitizensQueryDto,
  AgentCriminalCasesQueryDto,
  AgentDetectedCrimesQueryDto,
  AgentIdentifiersQueryDto,
  AgentPhonesQueryDto,
  AgentReferenceLookupDto,
  AgentTransfersQueryDto,
} from './dto/agent-resources.dto';

export interface AgentListResponse<T> {
  resource: string;
  total: number;
  page: number;
  limit: number;
  items: T[];
}

function clampPageLimit(
  page?: number,
  limit?: number,
): { page: number; limit: number; skip: number } {
  const safePage = Math.max(1, Math.min(200, page ?? 1));
  const safeLimit = Math.max(1, Math.min(25, limit ?? 10));
  return { page: safePage, limit: safeLimit, skip: (safePage - 1) * safeLimit };
}

/** `YYYY-MM-DD` is a Tashkent calendar day (as on the site), not a UTC one. */
function parseIsoDateBoundary(raw: string | undefined, endOfDay: boolean): Date | null {
  if (!raw?.trim()) return null;
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return endOfDay ? tashkentDayEnd(trimmed) : tashkentDayStart(trimmed);
  }
  const d = new Date(trimmed);
  return Number.isNaN(d.getTime()) ? null : d;
}

@Injectable()
export class AgentResourcesService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly intelligenceService: IntelligenceService,
  ) {}

  private async resolveAllowedDistricts(currentUser?: JwtAccessPayload): Promise<string[] | null> {
    return getAllowedDistrictIds(this.userRepo, currentUser);
  }

  // ---------------------------------------------------------------------------
  // 1. APPLICATIONS (findAll + findOne)
  // ---------------------------------------------------------------------------
  async findAllApplications(
    dto: AgentApplicationsQueryDto,
    currentUser?: JwtAccessPayload,
  ): Promise<AgentListResponse<Record<string, unknown>>> {
    const { page, limit, skip } = clampPageLimit(dto.page, dto.limit);
    const allowedDistricts = await this.resolveAllowedDistricts(currentUser);
    if (allowedDistricts !== null && allowedDistricts.length === 0) {
      return { resource: 'applications', total: 0, page, limit, items: [] };
    }

    const qb = this.dataSource
      .getRepository(Application)
      .createQueryBuilder('a')
      .leftJoinAndSelect('a.citizen', 'citizen')
      .leftJoinAndSelect('a.district', 'district')
      .leftJoinAndSelect('a.crime', 'crime')
      .leftJoinAndSelect('a.crime_method', 'crime_method')
      .leftJoinAndSelect('a.application_status', 'app_status')
      .leftJoinAndSelect('a.source', 'source')
      .leftJoinAndSelect('a.transfer', 'transfer')
      .leftJoinAndSelect('transfer.payment_provider', 'provider')
      .where('a.is_deleted = false');

    if (allowedDistricts !== null) {
      qb.andWhere('a.district_id IN (:...allowedDistricts)', { allowedDistricts });
    }
    if (dto.district_id) {
      qb.andWhere('a.district_id = :districtId', { districtId: dto.district_id });
    }
    if (dto.citizen_id) {
      qb.andWhere('a.citizen_id = :citizenId', { citizenId: dto.citizen_id });
    }
    if (dto.crime_id) {
      qb.andWhere('a.crime_id = :crimeId', { crimeId: dto.crime_id });
    }
    if (dto.crime_method_id) {
      qb.andWhere('a.crime_method_id = :crimeMethodId', { crimeMethodId: dto.crime_method_id });
    }
    if (dto.status_id) {
      qb.andWhere('a.status_id = :statusId', { statusId: dto.status_id });
    }
    if (dto.source_id) {
      qb.andWhere('a.source_id = :sourceId', { sourceId: dto.source_id });
    }
    if (dto.provider_id) {
      qb.andWhere(
        `EXISTS (SELECT 1 FROM transfers t WHERE t.application_id = a.id AND t.payment_provider_id = :providerId)`,
        { providerId: dto.provider_id },
      );
    }
    if (dto.bank_id) {
      qb.andWhere(
        `EXISTS (
          SELECT 1 FROM transfers t
          LEFT JOIN cards sc ON sc.id = t.sender_card_id
          LEFT JOIN cards rc ON rc.id = t.receiver_card_id
          WHERE t.application_id = a.id AND (sc.bank_id = :bankId OR rc.bank_id = :bankId)
        )`,
        { bankId: dto.bank_id },
      );
    }
    if (dto.card_id) {
      qb.andWhere(
        `EXISTS (
          SELECT 1 FROM transfers t
          WHERE t.application_id = a.id
            AND (t.sender_card_id = :cardId OR t.receiver_card_id = :cardId OR t.card_id = :cardId)
        )`,
        { cardId: dto.card_id },
      );
    }
    if (dto.card_number?.trim()) {
      const digits = dto.card_number.replace(/\D/g, '');
      if (digits.length >= 4) {
        qb.andWhere(
          `EXISTS (
            SELECT 1 FROM transfers t
            LEFT JOIN cards sc ON sc.id = t.sender_card_id
            LEFT JOIN cards rc ON rc.id = t.receiver_card_id
            WHERE t.application_id = a.id
              AND (sc.card_number ILIKE :cardPat OR rc.card_number ILIKE :cardPat)
          )`,
          { cardPat: `%${digits}%` },
        );
      }
    }
    if (dto.phone?.trim()) {
      const digits = dto.phone.replace(/\D/g, '');
      if (digits.length >= 4) {
        qb.andWhere(
          `(citizen.phone_number ILIKE :phonePat OR EXISTS (
            SELECT 1 FROM entity_application_links eal
            JOIN phones p ON p.id = eal.phone_id
            WHERE eal.application_id = a.id AND p.phone_number ILIKE :phonePat
          ))`,
          { phonePat: `%${digits}%` },
        );
      }
    }
    if (typeof dto.min_loss === 'number') {
      qb.andWhere('COALESCE(transfer.amount, 0) >= :minLoss', { minLoss: dto.min_loss });
    }
    if (typeof dto.max_loss === 'number') {
      qb.andWhere('COALESCE(transfer.amount, 0) <= :maxLoss', { maxLoss: dto.max_loss });
    }
    // The application's own date, like the site's list and statistics: an application entered
    // today with yesterday's date belongs to yesterday.
    const dFrom = parseIsoDateBoundary(dto.date_from, false);
    if (dFrom) {
      qb.andWhere('COALESCE(a.date, a.created_at) >= :dFrom', { dFrom });
    }
    const dTo = parseIsoDateBoundary(dto.date_to, true);
    if (dTo) {
      qb.andWhere('COALESCE(a.date, a.created_at) <= :dTo', { dTo });
    }
    if (dto.has_criminal_case === true) {
      qb.andWhere('a.criminal_case_id IS NOT NULL');
    } else if (dto.has_criminal_case === false) {
      qb.andWhere('a.criminal_case_id IS NULL');
    }
    if (dto.unresolved_only === true) {
      qb.andWhere(`(a.status IS NULL OR a.status NOT IN ('RESOLVED', 'REJECTED', 'CLOSED'))`);
    }
    if (dto.sla_filter) {
      const now = new Date();
      if (dto.sla_filter === 'overdue') {
        qb.andWhere('a.deadline_at IS NOT NULL AND a.deadline_at < :now', { now });
        qb.andWhere(`(a.status IS NULL OR a.status NOT IN ('RESOLVED', 'REJECTED', 'CLOSED'))`);
      } else if (dto.sla_filter === 'due_24h') {
        const next24 = new Date(now.getTime() + 24 * 3600_000);
        qb.andWhere('a.deadline_at >= :now AND a.deadline_at <= :next24', { now, next24 });
      } else if (dto.sla_filter === 'due_72h') {
        const next72 = new Date(now.getTime() + 72 * 3600_000);
        qb.andWhere('a.deadline_at >= :now AND a.deadline_at <= :next72', { now, next72 });
      } else if (dto.sla_filter === 'active') {
        qb.andWhere(`(a.status IS NULL OR a.status NOT IN ('RESOLVED', 'REJECTED', 'CLOSED'))`);
      }
    }
    if (dto.search?.trim()) {
      const norm = normalizeForDualScriptSearch(dto.search.trim());
      qb.andWhere(
        `(uz_search_norm(a.application_number) ILIKE :s OR uz_search_norm(a.description) ILIKE :s OR uz_search_norm(citizen.full_name) ILIKE :s OR uz_search_norm(crime_method.name) ILIKE :s OR uz_search_norm(crime.article) ILIKE :s)`,
        { s: `%${norm}%` },
      );
    }

    qb.orderBy('a.created_at', 'DESC').skip(skip).take(limit);
    const [rows, total] = await qb.getManyAndCount();

    return {
      resource: 'applications',
      total,
      page,
      limit,
      items: rows.map((a) => ({
        id: a.id,
        application_number: a.application_number,
        created_at: a.created_at,
        deadline_at: a.deadline_at,
        status: a.application_status?.name ?? a.status,
        citizen_id: a.citizen_id,
        citizen_name: a.citizen?.full_name ?? null,
        district_id: a.district_id,
        district_name: a.district?.name ?? null,
        crime_id: a.crime_id,
        crime_article: a.crime?.article ?? null,
        crime_method: a.crime_method?.name ?? null,
        source: a.source?.name ?? null,
        loss_amount: a.transfer?.amount ?? null,
        currency: a.transfer?.currency ?? 'UZS',
        provider: a.transfer?.payment_provider?.name ?? null,
        criminal_case_id: a.criminal_case_id ?? null,
        fabula_excerpt: a.description ? a.description.slice(0, 220) : null,
        route: `/applications/${a.id}`,
      })),
    };
  }

  async findOneApplication(
    id: string,
    currentUser?: JwtAccessPayload,
  ): Promise<Record<string, unknown>> {
    const allowedDistricts = await this.resolveAllowedDistricts(currentUser);
    const app = await this.dataSource.getRepository(Application).findOne({
      where: { id, is_deleted: false },
      relations: {
        citizen: true,
        district: true,
        crime: true,
        crime_method: true,
        application_status: true,
        source: true,
        transfer: { payment_provider: true, sender_card: true, receiver_card: true },
      },
    });
    if (!app) {
      throw new NotFoundException(`Ariza topilmadi: ${id}`);
    }
    assertDistrictAccess(allowedDistricts, app.district_id);

    const transferRows = await this.dataSource.getRepository(Transfer).find({
      where: { application_id: app.id },
      relations: { payment_provider: true, sender_card: true, receiver_card: true },
      take: 20,
    });
    const sourceTransfers =
      transferRows.length > 0 ? transferRows : app.transfer ? [app.transfer] : [];
    const allTransfers = sourceTransfers.map((t) => ({
      id: t.id,
      amount: t.amount,
      currency: t.currency,
      transfer_date: t.transfer_date,
      destination_type: t.destination_type,
      provider: t.payment_provider?.name ?? null,
      sender_card_id: t.sender_card_id,
      sender_card_number: t.sender_card?.card_number ?? null,
      receiver_card_id: t.receiver_card_id,
      receiver_card_number: t.receiver_card?.card_number ?? null,
    }));

    return {
      id: app.id,
      application_number: app.application_number,
      created_at: app.created_at,
      deadline_at: app.deadline_at,
      status: app.application_status?.name ?? app.status,
      citizen: app.citizen
        ? {
            id: app.citizen.id,
            full_name: app.citizen.full_name,
            phone_number: app.citizen.phone_number,
            birth_date: app.citizen.birth_date,
            gender: app.citizen.gender,
          }
        : null,
      district: app.district ? { id: app.district.id, name: app.district.name } : null,
      crime: app.crime ? { id: app.crime.id, article: app.crime.article } : null,
      crime_method: app.crime_method
        ? { id: app.crime_method.id, name: app.crime_method.name }
        : null,
      source: app.source ? { id: app.source.id, name: app.source.name } : null,
      criminal_case_id: app.criminal_case_id ?? null,
      description: app.description ? app.description.slice(0, 1200) : null,
      transfers: allTransfers,
      route: `/applications/${app.id}`,
    };
  }

  // ---------------------------------------------------------------------------
  // 2. CITIZENS (findAll + findOne)
  // ---------------------------------------------------------------------------
  async findAllCitizens(
    dto: AgentCitizensQueryDto,
    currentUser?: JwtAccessPayload,
  ): Promise<AgentListResponse<Record<string, unknown>>> {
    const { page, limit, skip } = clampPageLimit(dto.page, dto.limit);
    const allowedDistricts = await this.resolveAllowedDistricts(currentUser);
    if (allowedDistricts !== null && allowedDistricts.length === 0) {
      return { resource: 'citizens', total: 0, page, limit, items: [] };
    }

    const qb = this.dataSource
      .getRepository(Citizen)
      .createQueryBuilder('c')
      .leftJoinAndSelect('c.district', 'district')
      .leftJoinAndSelect('c.neighborhood', 'neighborhood');

    if (allowedDistricts !== null) {
      qb.andWhere(
        `(c.district_id IN (:...allowedDistricts) OR EXISTS (
          SELECT 1 FROM applications a WHERE a.citizen_id = c.id AND a.is_deleted = false AND a.district_id IN (:...allowedDistricts)
        ))`,
        { allowedDistricts },
      );
    }
    if (dto.district_id) {
      qb.andWhere('c.district_id = :districtId', { districtId: dto.district_id });
    }
    if (dto.neighborhood_id) {
      qb.andWhere('c.neighborhood_id = :neighborhoodId', { neighborhoodId: dto.neighborhood_id });
    }
    if (dto.gender) {
      qb.andWhere('c.gender = :gender', { gender: dto.gender });
    }
    if (dto.occupation_id) {
      qb.andWhere('c.occupation_id = :occId', { occId: dto.occupation_id });
    }
    if (dto.birth_year_from) {
      qb.andWhere('EXTRACT(YEAR FROM c.birth_date) >= :byFrom', { byFrom: dto.birth_year_from });
    }
    if (dto.birth_year_to) {
      qb.andWhere('EXTRACT(YEAR FROM c.birth_date) <= :byTo', { byTo: dto.birth_year_to });
    }
    if (dto.search?.trim()) {
      const raw = escapeLikePattern(dto.search.trim());
      const norm = escapeLikePattern(normalizeForDualScriptSearch(dto.search.trim()));
      qb.andWhere(
        `(uz_search_norm(c.full_name) ILIKE :s OR c.passport ILIKE :rawPat OR c.pinfl ILIKE :rawPat OR c.phone_number ILIKE :rawPat)`,
        { s: `%${norm}%`, rawPat: `%${raw}%` },
      );
    }

    qb.orderBy('c.created_at', 'DESC').skip(skip).take(limit);
    const [rows, total] = await qb.getManyAndCount();

    return {
      resource: 'citizens',
      total,
      page,
      limit,
      items: rows.map((c) => ({
        id: c.id,
        full_name: c.full_name,
        phone_number: c.phone_number,
        birth_date: c.birth_date,
        gender: c.gender,
        district_id: c.district_id,
        district_name: c.district?.name ?? null,
        neighborhood_name: c.neighborhood?.name ?? null,
        route: `/citizens/${c.id}`,
      })),
    };
  }

  async findOneCitizen(
    id: string,
    currentUser?: JwtAccessPayload,
  ): Promise<Record<string, unknown>> {
    const dossier = await this.intelligenceService.getCitizenDossier(id, currentUser);
    return {
      id,
      entityType: dossier.entityType,
      citizen: dossier.citizen,
      stats: dossier.stats,
      ownedCardsCount: dossier.ownedCards.length,
      ownedPhonesCount: dossier.ownedPhones.length,
      criminalCasesCount: dossier.criminalCases?.length ?? 0,
      route: `/citizens/${id}`,
    };
  }

  // ---------------------------------------------------------------------------
  // 3. CARDS (findAll + findOne)
  // ---------------------------------------------------------------------------
  async findAllCards(
    dto: AgentCardsQueryDto,
    currentUser?: JwtAccessPayload,
  ): Promise<AgentListResponse<Record<string, unknown>>> {
    const { page, limit, skip } = clampPageLimit(dto.page, dto.limit);
    const allowedDistricts = await this.resolveAllowedDistricts(currentUser);
    if (allowedDistricts !== null && allowedDistricts.length === 0) {
      return { resource: 'cards', total: 0, page, limit, items: [] };
    }

    const qb = this.dataSource
      .getRepository(Card)
      .createQueryBuilder('card')
      .leftJoinAndSelect('card.bank', 'bank')
      .leftJoinAndSelect('card.citizen', 'citizen');

    if (allowedDistricts !== null) {
      qb.andWhere(
        `EXISTS (
          SELECT 1 FROM transfers t
          JOIN applications a ON a.id = t.application_id AND a.is_deleted = false
          WHERE (t.sender_card_id = card.id OR t.receiver_card_id = card.id OR t.card_id = card.id)
            AND a.district_id IN (:...allowedDistricts)
        )`,
        { allowedDistricts },
      );
    }
    if (dto.bank_id) {
      qb.andWhere('card.bank_id = :bankId', { bankId: dto.bank_id });
    }
    if (dto.citizen_id) {
      qb.andWhere('card.citizen_id = :citizenId', { citizenId: dto.citizen_id });
    }
    if (dto.card_type) {
      qb.andWhere('card.card_type = :cardType', { cardType: dto.card_type.toUpperCase() });
    }
    if (dto.card_status) {
      qb.andWhere('card.card_status = :cardStatus', { cardStatus: dto.card_status.toUpperCase() });
    }
    if (dto.search?.trim()) {
      const raw = dto.search.trim();
      const digits = raw.replace(/\D/g, '');
      const norm = escapeLikePattern(normalizeForDualScriptSearch(raw));
      if (digits.length >= 4) {
        qb.andWhere(
          `(card.card_number ILIKE :digitsPat OR uz_search_norm(card.full_name) ILIKE :normPat)`,
          { digitsPat: `%${digits}%`, normPat: `%${norm}%` },
        );
      } else {
        qb.andWhere(`uz_search_norm(card.full_name) ILIKE :normPat`, { normPat: `%${norm}%` });
      }
    }

    qb.orderBy('card.created_at', 'DESC').skip(skip).take(limit);
    const [rows, total] = await qb.getManyAndCount();

    return {
      resource: 'cards',
      total,
      page,
      limit,
      items: rows.map((card) => ({
        id: card.id,
        card_number: card.card_number,
        full_name: card.full_name,
        card_type: card.card_type,
        card_status: card.card_status,
        bank_id: card.bank_id,
        bank_name: card.bank?.name ?? null,
        citizen_id: card.citizen_id,
        citizen_name: card.citizen?.full_name ?? null,
        route: `/cards/${card.id}`,
      })),
    };
  }

  async findOneCard(id: string, currentUser?: JwtAccessPayload): Promise<Record<string, unknown>> {
    const dossier = await this.intelligenceService.getCardDossier(id, currentUser);
    return {
      id,
      entityType: dossier.entityType,
      card: dossier.card,
      citizen: dossier.citizen,
      stats: dossier.stats,
      multiHopChainsCount: dossier.multiHopChains.length,
      criminalCasesCount: dossier.criminalCases?.length ?? 0,
      route: `/cards/${id}`,
    };
  }

  // ---------------------------------------------------------------------------
  // 4. TRANSFERS (findAll + findOne)
  // ---------------------------------------------------------------------------
  async findAllTransfers(
    dto: AgentTransfersQueryDto,
    currentUser?: JwtAccessPayload,
  ): Promise<AgentListResponse<Record<string, unknown>>> {
    const { page, limit, skip } = clampPageLimit(dto.page, dto.limit);
    const allowedDistricts = await this.resolveAllowedDistricts(currentUser);
    if (allowedDistricts !== null && allowedDistricts.length === 0) {
      return { resource: 'transfers', total: 0, page, limit, items: [] };
    }

    const qb = this.dataSource
      .getRepository(Transfer)
      .createQueryBuilder('t')
      .leftJoinAndSelect('t.sender_card', 'sc')
      .leftJoinAndSelect('t.receiver_card', 'rc')
      .leftJoinAndSelect('t.payment_provider', 'provider')
      .leftJoin('t.application', 'app');

    if (allowedDistricts !== null) {
      qb.andWhere('app.is_deleted = false AND app.district_id IN (:...allowedDistricts)', {
        allowedDistricts,
      });
    }
    if (dto.application_id) {
      qb.andWhere('t.application_id = :appId', { appId: dto.application_id });
    }
    if (dto.sender_card_id) {
      qb.andWhere('t.sender_card_id = :scId', { scId: dto.sender_card_id });
    }
    if (dto.receiver_card_id) {
      qb.andWhere('t.receiver_card_id = :rcId', { rcId: dto.receiver_card_id });
    }
    if (dto.card_number?.trim()) {
      const digits = dto.card_number.replace(/\D/g, '');
      if (digits.length >= 4) {
        qb.andWhere('(sc.card_number ILIKE :cPat OR rc.card_number ILIKE :cPat)', {
          cPat: `%${digits}%`,
        });
      }
    }
    if (dto.provider_id) {
      qb.andWhere('t.payment_provider_id = :provId', { provId: dto.provider_id });
    }
    if (dto.bank_id) {
      qb.andWhere('(sc.bank_id = :bankId OR rc.bank_id = :bankId)', { bankId: dto.bank_id });
    }
    if (dto.destination_type) {
      qb.andWhere('t.destination_type = :destType', {
        destType: dto.destination_type.toUpperCase(),
      });
    }
    if (typeof dto.min_amount === 'number') {
      qb.andWhere('COALESCE(t.amount, 0) >= :minAmt', { minAmt: dto.min_amount });
    }
    if (typeof dto.max_amount === 'number') {
      qb.andWhere('COALESCE(t.amount, 0) <= :maxAmt', { maxAmt: dto.max_amount });
    }
    const dFrom = parseIsoDateBoundary(dto.date_from, false);
    if (dFrom) {
      qb.andWhere('COALESCE(t.transfer_at, t.created_at) >= :dFrom', { dFrom });
    }
    const dTo = parseIsoDateBoundary(dto.date_to, true);
    if (dTo) {
      qb.andWhere('COALESCE(t.transfer_at, t.created_at) <= :dTo', { dTo });
    }

    qb.orderBy('t.transfer_at', 'DESC', 'NULLS LAST')
      .addOrderBy('t.created_at', 'DESC')
      .skip(skip)
      .take(limit);
    const [rows, total] = await qb.getManyAndCount();

    return {
      resource: 'transfers',
      total,
      page,
      limit,
      items: rows.map((t) => ({
        id: t.id,
        application_id: t.application_id,
        amount: t.amount,
        currency: t.currency,
        transfer_date: t.transfer_date,
        destination_type: t.destination_type,
        provider: t.payment_provider?.name ?? null,
        sender_card_id: t.sender_card_id,
        sender_card_number: t.sender_card?.card_number ?? null,
        receiver_card_id: t.receiver_card_id,
        receiver_card_number: t.receiver_card?.card_number ?? null,
        is_transit: t.is_transit,
        route: t.application_id ? `/applications/${t.application_id}` : '/transfers',
      })),
    };
  }

  async findOneTransfer(
    id: string,
    currentUser?: JwtAccessPayload,
  ): Promise<Record<string, unknown>> {
    const allowedDistricts = await this.resolveAllowedDistricts(currentUser);
    const transfer = await this.dataSource.getRepository(Transfer).findOne({
      where: { id },
      relations: {
        application: { district: true },
        sender_card: { bank: true, citizen: true },
        receiver_card: { bank: true, citizen: true },
        payment_provider: true,
      },
    });
    if (!transfer) {
      throw new NotFoundException(`O‘tkazma topilmadi: ${id}`);
    }
    assertDistrictAccess(allowedDistricts, transfer.application?.district_id);

    return {
      id: transfer.id,
      transaction_id: transfer.transaction_id,
      amount: transfer.amount,
      currency: transfer.currency,
      transfer_date: transfer.transfer_date,
      transfer_time: transfer.transfer_time,
      destination_type: transfer.destination_type,
      is_transit: transfer.is_transit,
      application_id: transfer.application_id,
      provider: transfer.payment_provider?.name ?? null,
      sender_card: transfer.sender_card
        ? {
            id: transfer.sender_card.id,
            card_number: transfer.sender_card.card_number,
            full_name: transfer.sender_card.full_name,
            bank: transfer.sender_card.bank?.name ?? null,
            citizen_id: transfer.sender_card.citizen_id,
          }
        : null,
      receiver_card: transfer.receiver_card
        ? {
            id: transfer.receiver_card.id,
            card_number: transfer.receiver_card.card_number,
            full_name: transfer.receiver_card.full_name,
            bank: transfer.receiver_card.bank?.name ?? null,
            citizen_id: transfer.receiver_card.citizen_id,
          }
        : null,
      route: transfer.application_id ? `/applications/${transfer.application_id}` : '/transfers',
    };
  }

  // ---------------------------------------------------------------------------
  // 5. CRIMINAL CASES (findAll + findOne)
  // ---------------------------------------------------------------------------
  async findAllCriminalCases(
    dto: AgentCriminalCasesQueryDto,
    currentUser?: JwtAccessPayload,
  ): Promise<AgentListResponse<Record<string, unknown>>> {
    const { page, limit, skip } = clampPageLimit(dto.page, dto.limit);
    const allowedDistricts = await this.resolveAllowedDistricts(currentUser);
    if (allowedDistricts !== null && allowedDistricts.length === 0) {
      return { resource: 'criminal-cases', total: 0, page, limit, items: [] };
    }

    const qb = this.dataSource
      .getRepository(CriminalCase)
      .createQueryBuilder('cc')
      .leftJoinAndSelect('cc.district', 'district')
      .leftJoinAndSelect('cc.crime', 'crime')
      .leftJoinAndSelect('cc.crime_method', 'crime_method')
      .where('cc.is_deleted = false');

    if (allowedDistricts !== null) {
      qb.andWhere(
        '(cc.district_id IN (:...allowedDistricts) OR cc.cyber_district_id IN (:...allowedDistricts))',
        { allowedDistricts },
      );
    }
    if (dto.district_id) {
      qb.andWhere('(cc.district_id = :dId OR cc.cyber_district_id = :dId)', {
        dId: dto.district_id,
      });
    }
    if (dto.crime_id) {
      qb.andWhere('cc.crime_id = :crimeId', { crimeId: dto.crime_id });
    }
    if (dto.crime_method_id) {
      qb.andWhere('cc.crime_method_id = :cmId', { cmId: dto.crime_method_id });
    }
    if (dto.platform) {
      qb.andWhere('cc.platform = :platform', { platform: dto.platform.toUpperCase() });
    }
    if (dto.procedural_stage) {
      qb.andWhere('cc.procedural_stage = :stage', { stage: dto.procedural_stage.toUpperCase() });
    }
    if (typeof dto.is_solved === 'boolean') {
      qb.andWhere('cc.is_solved = :isSolved', { isSolved: dto.is_solved });
    }
    if (dto.linked_only === true) {
      qb.andWhere(
        `EXISTS (SELECT 1 FROM applications a WHERE a.criminal_case_id = cc.id AND a.is_deleted = false)`,
      );
    }
    if (dto.application_id) {
      qb.andWhere(
        `EXISTS (SELECT 1 FROM applications a WHERE a.criminal_case_id = cc.id AND a.id = :appId AND a.is_deleted = false)`,
        { appId: dto.application_id },
      );
    }
    if (dto.card_id) {
      qb.andWhere(
        `EXISTS (SELECT 1 FROM criminal_case_cards ccc WHERE ccc.criminal_case_id = cc.id AND ccc.card_id = :cardId)`,
        { cardId: dto.card_id },
      );
    }
    if (dto.phone_id) {
      qb.andWhere(
        `EXISTS (SELECT 1 FROM criminal_case_phones ccp WHERE ccp.criminal_case_id = cc.id AND ccp.phone_id = :phoneId)`,
        { phoneId: dto.phone_id },
      );
    }
    if (typeof dto.min_damage === 'number') {
      qb.andWhere('COALESCE(cc.damage_amount, 0) >= :minDmg', { minDmg: dto.min_damage });
    }
    const dFrom = parseIsoDateBoundary(dto.date_from, false);
    if (dFrom) {
      qb.andWhere('COALESCE(cc.initiated_at, cc.created_at) >= :dFrom', { dFrom });
    }
    const dTo = parseIsoDateBoundary(dto.date_to, true);
    if (dTo) {
      qb.andWhere('COALESCE(cc.initiated_at, cc.created_at) <= :dTo', { dTo });
    }
    if (dto.search?.trim()) {
      const norm = normalizeForDualScriptSearch(dto.search.trim());
      qb.andWhere(
        `(uz_search_norm(cc.case_number) ILIKE :s OR uz_search_norm(cc.fabula) ILIKE :s OR uz_search_norm(cc.victim_full_name) ILIKE :s)`,
        { s: `%${norm}%` },
      );
    }

    qb.orderBy('cc.initiated_at', 'DESC', 'NULLS LAST')
      .addOrderBy('cc.created_at', 'DESC')
      .skip(skip)
      .take(limit);
    const [rows, total] = await qb.getManyAndCount();

    return {
      resource: 'criminal-cases',
      total,
      page,
      limit,
      items: rows.map((cc) => ({
        id: cc.id,
        case_number: cc.case_number,
        initiated_at: cc.initiated_at,
        district_id: cc.district_id,
        district_name: cc.district?.name ?? null,
        crime_article: cc.crime?.article ?? cc.crime_article_raw ?? null,
        crime_method: cc.crime_method?.name ?? null,
        is_solved: cc.is_solved,
        procedural_stage: cc.procedural_stage,
        platform: cc.platform,
        damage_amount: cc.damage_amount,
        victim_full_name: cc.victim_full_name,
        fabula_excerpt: cc.fabula ? cc.fabula.slice(0, 220) : null,
        route: `/criminal-cases/${cc.id}`,
      })),
    };
  }

  async findOneCriminalCase(
    id: string,
    currentUser?: JwtAccessPayload,
  ): Promise<Record<string, unknown>> {
    const allowedDistricts = await this.resolveAllowedDistricts(currentUser);
    const cc = await this.dataSource.getRepository(CriminalCase).findOne({
      where: { id, is_deleted: false },
      relations: {
        district: true,
        crime: true,
        crime_method: true,
        investigator: true,
        investigating_organ: true,
      },
    });
    if (!cc) {
      throw new NotFoundException(`Jinoyat ishi topilmadi: ${id}`);
    }
    assertDistrictAccess(allowedDistricts, cc.district_id ?? cc.cyber_district_id);

    const linkedApps = await this.dataSource.getRepository(Application).find({
      where: { criminal_case_id: cc.id, is_deleted: false },
      select: { id: true, application_number: true, status: true, created_at: true },
      take: 15,
    });

    return {
      id: cc.id,
      case_number: cc.case_number,
      initiated_at: cc.initiated_at,
      district: cc.district ? { id: cc.district.id, name: cc.district.name } : null,
      crime: cc.crime
        ? { id: cc.crime.id, article: cc.crime.article }
        : { id: null, article: cc.crime_article_raw },
      crime_method: cc.crime_method ? { id: cc.crime_method.id, name: cc.crime_method.name } : null,
      is_solved: cc.is_solved,
      procedural_stage: cc.procedural_stage,
      platform: cc.platform,
      damage_amount: cc.damage_amount,
      victim_full_name: cc.victim_full_name,
      investigator: cc.investigator?.full_name ?? null,
      investigating_organ: cc.investigating_organ?.name ?? null,
      fabula: cc.fabula ? cc.fabula.slice(0, 1200) : null,
      linked_applications: linkedApps,
      route: `/criminal-cases/${cc.id}`,
    };
  }

  // ---------------------------------------------------------------------------
  // 6. DETECTED CRIMES (findAll + findOne)
  // ---------------------------------------------------------------------------
  async findAllDetectedCrimes(
    dto: AgentDetectedCrimesQueryDto,
    currentUser?: JwtAccessPayload,
  ): Promise<AgentListResponse<Record<string, unknown>>> {
    const { page, limit, skip } = clampPageLimit(dto.page, dto.limit);
    const allowedDistricts = await this.resolveAllowedDistricts(currentUser);
    if (allowedDistricts !== null && allowedDistricts.length === 0) {
      return { resource: 'detected-crimes', total: 0, page, limit, items: [] };
    }

    const qb = this.dataSource
      .getRepository(DetectedCrime)
      .createQueryBuilder('dc')
      .innerJoinAndSelect('dc.criminal_case', 'cc')
      .leftJoinAndSelect('cc.district', 'district')
      .leftJoinAndSelect('cc.crime', 'crime')
      .leftJoinAndSelect('dc.crime_status', 'dc_status')
      .leftJoinAndSelect('dc.application_status', 'app_status')
      .leftJoinAndSelect('cc.investigator', 'investigator')
      .leftJoinAndSelect('cc.investigating_organ', 'organ')
      .where('dc.is_deleted = false');

    if (allowedDistricts !== null) {
      qb.andWhere(
        '(cc.district_id IN (:...allowedDistricts) OR cc.cyber_district_id IN (:...allowedDistricts))',
        { allowedDistricts },
      );
    }
    if (dto.district_id) {
      qb.andWhere('cc.district_id = :dId', { dId: dto.district_id });
    }
    if (dto.crime_id) {
      qb.andWhere('cc.crime_id = :cId', { cId: dto.crime_id });
    }
    if (dto.status_id) {
      qb.andWhere('dc.status_id = :sId', { sId: dto.status_id });
    }
    if (dto.investigator_id) {
      qb.andWhere('cc.investigator_id = :invId', { invId: dto.investigator_id });
    }
    if (dto.organ_id) {
      qb.andWhere('cc.investigating_organ_id = :orgId', { orgId: dto.organ_id });
    }
    const dFrom = parseIsoDateBoundary(dto.date_from, false);
    if (dFrom) {
      qb.andWhere('dc.detected_at >= :dFrom', { dFrom });
    }
    const dTo = parseIsoDateBoundary(dto.date_to, true);
    if (dTo) {
      qb.andWhere('dc.detected_at <= :dTo', { dTo });
    }
    if (dto.search?.trim()) {
      const raw = escapeLikePattern(dto.search.trim());
      const norm = escapeLikePattern(normalizeForDualScriptSearch(dto.search.trim()));
      qb.andWhere(
        `(uz_search_norm(cc.fabula) ILIKE :s OR cc.case_number ILIKE :rawPat OR dc.case_number ILIKE :rawPat OR dc.kusp_number ILIKE :rawPat)`,
        { s: `%${norm}%`, rawPat: `%${raw}%` },
      );
    }

    qb.orderBy('dc.detected_at', 'DESC').skip(skip).take(limit);
    const [rows, total] = await qb.getManyAndCount();

    return {
      resource: 'detected-crimes',
      total,
      page,
      limit,
      items: rows.map((dc) => ({
        id: dc.id,
        title: dc.title,
        case_number: dc.case_number,
        kusp_number: dc.kusp_number,
        detected_at: dc.detected_at,
        district_id: dc.district_id,
        district_name: dc.district?.name ?? null,
        crime_article: dc.crime?.article ?? null,
        status: dc.crime_status?.name ?? dc.application_status?.name ?? null,
        investigator: dc.investigator?.full_name ?? null,
        organ: dc.investigating_organ?.name ?? null,
        route: `/detected-crimes/${dc.id}`,
      })),
    };
  }

  async findOneDetectedCrime(
    id: string,
    currentUser?: JwtAccessPayload,
  ): Promise<Record<string, unknown>> {
    const allowedDistricts = await this.resolveAllowedDistricts(currentUser);
    const dc = await this.dataSource.getRepository(DetectedCrime).findOne({
      where: { id, is_deleted: false },
      relations: {
        criminal_case: {
          district: true,
          crime: true,
          crime_method: true,
          investigator: true,
          investigating_organ: true,
        },
        crime_status: true,
        application_status: true,
      },
    });
    if (!dc) {
      throw new NotFoundException(`Aniqlangan jinoyat topilmadi: ${id}`);
    }
    if (!dc.cyber_district_id || !allowedDistricts?.includes(dc.cyber_district_id)) {
      assertDistrictAccess(allowedDistricts, dc.district_id);
    }

    return {
      id: dc.id,
      title: dc.title,
      case_number: dc.case_number,
      kusp_number: dc.kusp_number,
      report_number: dc.report_number,
      detected_at: dc.detected_at,
      district: dc.district ? { id: dc.district.id, name: dc.district.name } : null,
      crime: dc.crime ? { id: dc.crime.id, article: dc.crime.article } : null,
      crime_method: dc.crime_method ? { id: dc.crime_method.id, name: dc.crime_method.name } : null,
      status: dc.crime_status?.name ?? dc.application_status?.name ?? null,
      investigator: dc.investigator?.full_name ?? null,
      organ: dc.investigating_organ?.name ?? null,
      description: dc.description ? dc.description.slice(0, 1200) : null,
      route: `/detected-crimes/${dc.id}`,
    };
  }

  // ---------------------------------------------------------------------------
  // 7. PHONES & DIGITAL IDENTIFIERS (findAll + findOne)
  // ---------------------------------------------------------------------------
  async findAllPhones(
    dto: AgentPhonesQueryDto,
    currentUser?: JwtAccessPayload,
  ): Promise<AgentListResponse<Record<string, unknown>>> {
    const { page, limit, skip } = clampPageLimit(dto.page, dto.limit);
    const allowedDistricts = await this.resolveAllowedDistricts(currentUser);
    if (allowedDistricts !== null && allowedDistricts.length === 0) {
      return { resource: 'phones', total: 0, page, limit, items: [] };
    }

    const qb = this.dataSource
      .getRepository(PhoneEntity)
      .createQueryBuilder('p')
      .leftJoinAndSelect('p.citizen', 'citizen');

    if (allowedDistricts !== null) {
      qb.andWhere(
        `(citizen.district_id IN (:...allowedDistricts) OR EXISTS (
          SELECT 1 FROM entity_application_links eal
          JOIN applications a ON a.id = eal.application_id AND a.is_deleted = false
          WHERE eal.phone_id = p.id AND a.district_id IN (:...allowedDistricts)
        ))`,
        { allowedDistricts },
      );
    }
    if (dto.citizen_id) {
      qb.andWhere('p.citizen_id = :cId', { cId: dto.citizen_id });
    }
    if (dto.operator?.trim()) {
      qb.andWhere('p.operator ILIKE :op', { op: `%${escapeLikePattern(dto.operator.trim())}%` });
    }
    if (dto.search?.trim()) {
      const digits = dto.search.replace(/\D/g, '') || dto.search.trim();
      qb.andWhere('(p.phone_number ILIKE :pat OR p.formatted_number ILIKE :pat)', {
        pat: `%${escapeLikePattern(digits)}%`,
      });
    }

    qb.orderBy('p.created_at', 'DESC').skip(skip).take(limit);
    const [rows, total] = await qb.getManyAndCount();

    return {
      resource: 'phones',
      total,
      page,
      limit,
      items: rows.map((p) => ({
        id: p.id,
        phone_number: p.phone_number,
        formatted_number: p.formatted_number,
        operator: p.operator,
        citizen_id: p.citizen_id,
        citizen_name: p.citizen?.full_name ?? null,
        route: `/dossier/phone/${p.id}`,
      })),
    };
  }

  async findOnePhone(id: string, currentUser?: JwtAccessPayload): Promise<Record<string, unknown>> {
    const dossier = await this.intelligenceService.getPhoneDossier(id, currentUser);
    return {
      id,
      entityType: dossier.entityType,
      phone: dossier.phone,
      citizen: dossier.citizen,
      stats: dossier.stats,
      route: `/dossier/phone/${id}`,
    };
  }

  async findAllIdentifiers(
    dto: AgentIdentifiersQueryDto,
    currentUser?: JwtAccessPayload,
  ): Promise<AgentListResponse<Record<string, unknown>>> {
    const { page, limit, skip } = clampPageLimit(dto.page, dto.limit);
    const allowedDistricts = await this.resolveAllowedDistricts(currentUser);
    if (allowedDistricts !== null && allowedDistricts.length === 0) {
      return { resource: 'identifiers', total: 0, page, limit, items: [] };
    }

    const qb = this.dataSource
      .getRepository(DigitalIdentifierEntity)
      .createQueryBuilder('di')
      .leftJoinAndSelect('di.citizen', 'citizen');

    if (allowedDistricts !== null) {
      qb.andWhere(
        `(citizen.district_id IN (:...allowedDistricts) OR EXISTS (
          SELECT 1 FROM entity_application_links eal
          JOIN applications a ON a.id = eal.application_id AND a.is_deleted = false
          WHERE eal.identifier_id = di.id AND a.district_id IN (:...allowedDistricts)
        ))`,
        { allowedDistricts },
      );
    }
    if (dto.citizen_id) {
      qb.andWhere('di.citizen_id = :cId', { cId: dto.citizen_id });
    }
    if (dto.type?.trim()) {
      qb.andWhere('di.type ILIKE :t', { t: `%${escapeLikePattern(dto.type.trim())}%` });
    }
    if (dto.search?.trim()) {
      qb.andWhere('(di.raw_value ILIKE :pat OR di.normalized_value ILIKE :pat)', {
        pat: `%${escapeLikePattern(dto.search.trim())}%`,
      });
    }

    qb.orderBy('di.created_at', 'DESC').skip(skip).take(limit);
    const [rows, total] = await qb.getManyAndCount();

    return {
      resource: 'identifiers',
      total,
      page,
      limit,
      items: rows.map((di) => ({
        id: di.id,
        type: di.type,
        type_label: di.type_label,
        raw_value: di.raw_value,
        citizen_id: di.citizen_id,
        citizen_name: di.citizen?.full_name ?? null,
        route: `/dossier/identifier/${di.id}`,
      })),
    };
  }

  async findOneIdentifier(
    id: string,
    currentUser?: JwtAccessPayload,
  ): Promise<Record<string, unknown>> {
    const dossier = await this.intelligenceService.getIdentifierDossier(id, currentUser);
    return {
      id,
      entityType: dossier.entityType,
      identifier: dossier.identifier,
      citizen: dossier.citizen,
      stats: dossier.stats,
      route: `/dossier/identifier/${id}`,
    };
  }

  // ---------------------------------------------------------------------------
  // 8. UNIFIED REFERENCES LOOKUP (14 master tables for ID resolution)
  // ---------------------------------------------------------------------------
  async lookupReference(
    rawType: string,
    dto: AgentReferenceLookupDto,
    currentUser?: JwtAccessPayload,
  ): Promise<{ type: string; total: number; items: Array<Record<string, unknown>> }> {
    const type = rawType.trim().toLowerCase();
    const limit = Math.max(1, Math.min(50, dto.limit ?? 20));
    const rawSearch = dto.search?.trim() || '';
    const search = rawSearch ? escapeLikePattern(rawSearch) : '';
    const norm = rawSearch ? escapeLikePattern(normalizeForDualScriptSearch(rawSearch)) : '';
    const allowedDistricts = await this.resolveAllowedDistricts(currentUser);

    switch (type) {
      case 'districts': {
        const qb = this.dataSource.getRepository(District).createQueryBuilder('d');
        if (allowedDistricts !== null) {
          if (allowedDistricts.length === 0) return { type, total: 0, items: [] };
          qb.andWhere('d.id IN (:...allowedDistricts)', { allowedDistricts });
        }
        if (search) {
          qb.andWhere('(uz_search_norm(d.name) ILIKE :s OR d.name ILIKE :raw)', {
            s: `%${norm}%`,
            raw: `%${search}%`,
          });
        }
        const [rows, total] = await qb.orderBy('d.name', 'ASC').take(limit).getManyAndCount();
        return { type, total, items: rows.map((r) => ({ id: r.id, name: r.name })) };
      }
      case 'neighborhoods': {
        const qb = this.dataSource
          .getRepository(Neighborhood)
          .createQueryBuilder('n')
          .leftJoinAndSelect('n.district', 'd');
        if (allowedDistricts !== null) {
          if (allowedDistricts.length === 0) return { type, total: 0, items: [] };
          qb.andWhere('n.district_id IN (:...allowedDistricts)', { allowedDistricts });
        }
        if (dto.district_id) {
          qb.andWhere('n.district_id = :dId', { dId: dto.district_id });
        }
        if (search) {
          qb.andWhere('(uz_search_norm(n.name) ILIKE :s OR n.name ILIKE :raw)', {
            s: `%${norm}%`,
            raw: `%${search}%`,
          });
        }
        const [rows, total] = await qb.orderBy('n.name', 'ASC').take(limit).getManyAndCount();
        return {
          type,
          total,
          items: rows.map((r) => ({
            id: r.id,
            name: r.name,
            district_id: r.district_id,
            district_name: r.district?.name ?? null,
          })),
        };
      }
      case 'regions': {
        const qb = this.dataSource.getRepository(Region).createQueryBuilder('r');
        if (search) qb.andWhere('r.name ILIKE :raw', { raw: `%${search}%` });
        const [rows, total] = await qb.orderBy('r.name', 'ASC').take(limit).getManyAndCount();
        return { type, total, items: rows.map((r) => ({ id: r.id, name: r.name })) };
      }
      case 'crimes': {
        const qb = this.dataSource.getRepository(Crime).createQueryBuilder('c');
        if (search) {
          qb.andWhere('(c.article ILIKE :raw OR c.title ILIKE :raw)', { raw: `%${search}%` });
        }
        const [rows, total] = await qb.orderBy('c.sort_order', 'ASC').take(limit).getManyAndCount();
        return {
          type,
          total,
          items: rows.map((r) => ({
            id: r.id,
            article: r.article,
            title: r.title,
            scope: r.scope,
          })),
        };
      }
      case 'crime-methods': {
        const qb = this.dataSource.getRepository(CrimeMethod).createQueryBuilder('cm');
        if (dto.crime_id) {
          qb.andWhere(
            `(EXISTS (SELECT 1 FROM crime_method_crimes cmc WHERE cmc.crime_method_id = cm.id AND cmc.crime_id = :cId)
              OR NOT EXISTS (SELECT 1 FROM crime_method_crimes cmc WHERE cmc.crime_method_id = cm.id))`,
            { cId: dto.crime_id },
          );
        }
        if (search) qb.andWhere('cm.name ILIKE :raw', { raw: `%${search}%` });
        const [rows, total] = await qb.orderBy('cm.name', 'ASC').take(limit).getManyAndCount();
        return {
          type,
          total,
          items: rows.map((r) => ({ id: r.id, name: r.name, group_name: r.group_name })),
        };
      }
      case 'statuses': {
        const qb = this.dataSource.getRepository(ApplicationStatus).createQueryBuilder('s');
        if (search) {
          qb.andWhere('(s.name ILIKE :raw OR s.code ILIKE :raw)', { raw: `%${search}%` });
        }
        const [rows, total] = await qb.orderBy('s.sort_order', 'ASC').take(limit).getManyAndCount();
        return {
          type,
          total,
          items: rows.map((r) => ({ id: r.id, name: r.name, code: r.code })),
        };
      }
      case 'sources': {
        const qb = this.dataSource.getRepository(ApplicationSource).createQueryBuilder('s');
        if (search) qb.andWhere('s.name ILIKE :raw', { raw: `%${search}%` });
        const [rows, total] = await qb.orderBy('s.name', 'ASC').take(limit).getManyAndCount();
        return { type, total, items: rows.map((r) => ({ id: r.id, name: r.name })) };
      }
      case 'banks': {
        const qb = this.dataSource.getRepository(Bank).createQueryBuilder('b');
        if (search) {
          qb.andWhere('(b.name ILIKE :raw OR b.mfo ILIKE :raw)', { raw: `%${search}%` });
        }
        const [rows, total] = await qb.orderBy('b.name', 'ASC').take(limit).getManyAndCount();
        return { type, total, items: rows.map((r) => ({ id: r.id, name: r.name, mfo: r.mfo })) };
      }
      case 'payment-providers': {
        const qb = this.dataSource.getRepository(PaymentProvider).createQueryBuilder('p');
        if (search) qb.andWhere('p.name ILIKE :raw', { raw: `%${search}%` });
        const [rows, total] = await qb.orderBy('p.name', 'ASC').take(limit).getManyAndCount();
        return { type, total, items: rows.map((r) => ({ id: r.id, name: r.name })) };
      }
      case 'transfer-channels': {
        const qb = this.dataSource.getRepository(TransferChannel).createQueryBuilder('tc');
        if (search) qb.andWhere('tc.name ILIKE :raw', { raw: `%${search}%` });
        const [rows, total] = await qb.orderBy('tc.name', 'ASC').take(limit).getManyAndCount();
        return { type, total, items: rows.map((r) => ({ id: r.id, name: r.name })) };
      }
      case 'occupations': {
        const qb = this.dataSource.getRepository(Occupation).createQueryBuilder('o');
        if (search) qb.andWhere('o.name ILIKE :raw', { raw: `%${search}%` });
        const [rows, total] = await qb.orderBy('o.name', 'ASC').take(limit).getManyAndCount();
        return { type, total, items: rows.map((r) => ({ id: r.id, name: r.name })) };
      }
      case 'workplaces': {
        const qb = this.dataSource.getRepository(Workplace).createQueryBuilder('w');
        if (search) qb.andWhere('w.name ILIKE :raw', { raw: `%${search}%` });
        const [rows, total] = await qb.orderBy('w.name', 'ASC').take(limit).getManyAndCount();
        return { type, total, items: rows.map((r) => ({ id: r.id, name: r.name })) };
      }
      case 'investigators': {
        const qb = this.dataSource.getRepository(Investigator).createQueryBuilder('inv');
        if (search) qb.andWhere('inv.full_name ILIKE :raw', { raw: `%${search}%` });
        const [rows, total] = await qb
          .orderBy('inv.full_name', 'ASC')
          .take(limit)
          .getManyAndCount();
        return { type, total, items: rows.map((r) => ({ id: r.id, full_name: r.full_name })) };
      }
      case 'organs': {
        const qb = this.dataSource.getRepository(InvestigatingOrgan).createQueryBuilder('org');
        if (search) qb.andWhere('org.name ILIKE :raw', { raw: `%${search}%` });
        const [rows, total] = await qb.orderBy('org.name', 'ASC').take(limit).getManyAndCount();
        return { type, total, items: rows.map((r) => ({ id: r.id, name: r.name })) };
      }
      default:
        throw new BadRequestException(
          `Noto‘g‘ri ma’lumotnoma turi: "${rawType}". Ruxsat etilganlar: ${AGENT_REFERENCE_TYPES.join(', ')}`,
        );
    }
  }

  // ---------------------------------------------------------------------------
  // 10. UNIFIED DAILY EXECUTIVE BRIEF ("Bugungi holat qanday?")
  // ---------------------------------------------------------------------------
  async getDailyBrief(
    currentUser: JwtAccessPayload,
    auditBrief?: {
      summary: string;
      facts: Record<string, unknown>;
      kpis: Array<{ label: string; value: string; tone?: string }>;
    } | null,
  ) {
    // Tashkent (UTC+5) calendar date so "today" aligns with local working day even on UTC servers
    const tashkentNow = new Date(Date.now() + 5 * 3600_000);
    const todayIso = tashkentNow.toISOString().slice(0, 10);

    const [todayApps, overdueApps, todayCases, todayDetected, suspiciousCards] = await Promise.all([
      this.findAllApplications({ date_from: todayIso, limit: 10 }, currentUser),
      this.findAllApplications({ sla_filter: 'overdue', limit: 5 }, currentUser),
      this.findAllCriminalCases({ date_from: todayIso, limit: 10 }, currentUser),
      this.findAllDetectedCrimes({ date_from: todayIso, limit: 10 }, currentUser),
      this.findAllCards({ card_status: 'BLOCKED', limit: 5 }, currentUser),
    ]);

    const todayLoss = todayApps.items.reduce(
      (sum, item) => sum + (typeof item.loss_amount === 'number' ? item.loss_amount : 0),
      0,
    );
    const solvedToday = todayCases.items.filter((c) => c.is_solved === true).length;

    const fmtMoney = (v: number) => {
      if (!v) return '0 so‘m';
      if (v >= 1_000_000_000) return `${(v / 1_000_000_000).toFixed(2)} mlrd so‘m`;
      if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)} mln so‘m`;
      return `${Math.round(v)} so‘m`;
    };

    const kpis: Array<{ label: string; value: string; tone?: string }> = [
      { label: 'Bugungi arizalar', value: String(todayApps.total), tone: 'primary' },
      { label: 'Qo‘zg‘atilgan J/I', value: String(todayCases.total), tone: 'warning' },
      { label: 'Aniqlangan jinoyat', value: String(todayDetected.total), tone: 'success' },
      {
        label: 'Bloklangan/shubhali karta',
        value: String(suspiciousCards.total),
        tone: suspiciousCards.total > 0 ? 'danger' : 'default',
      },
    ];
    if (overdueApps.total > 0) {
      kpis.push({
        label: 'Muddati o‘tgan (SLA)',
        value: String(overdueApps.total),
        tone: 'danger',
      });
    }

    const highlights: string[] = [
      `Bugun (${todayIso}) ${todayApps.total} ta ariza kiritilgan (namuna zarar: ${fmtMoney(todayLoss)}), muddati o‘tgan faol arizalar: ${overdueApps.total} ta.`,
      `Qo‘zg‘atilgan jinoyat ishlari: ${todayCases.total} ta (fosh etilgan: ${solvedToday} ta), aniqlangan jinoyatlar: ${todayDetected.total} ta.`,
      `Shubhali/bloklangan kartalar bazada: ${suspiciousCards.total} ta${
        suspiciousCards.items.length > 0
          ? ` (${suspiciousCards.items
              .slice(0, 2)
              .map((c) => (typeof c.card_number === 'string' ? c.card_number : ''))
              .filter(Boolean)
              .join(', ')})`
          : ''
      }.`,
    ];

    const links: Array<{ label: string; route: string }> = [
      { label: 'Arizalar ro‘yxati', route: '/applications' },
      { label: 'Qo‘zg‘atilgan jinoyatlar', route: '/criminal-cases' },
      { label: 'Plastik kartalar', route: '/cards' },
    ];

    let auditSection: Record<string, unknown> | null = null;
    if (currentUser.role === Role.SUPER_ADMIN && auditBrief) {
      auditSection = auditBrief.facts;
      const todayLogs = Number(auditBrief.facts.todayLogs ?? 0);
      const failedAuth = Number(auditBrief.facts.failedAuth24h ?? 0);
      const blockedIps = Number(auditBrief.facts.blockedIpsCount ?? 0);
      kpis.push({
        label: 'Audit (bugun / xato)',
        value: `${todayLogs} / ${failedAuth}`,
        tone: failedAuth > 5 || blockedIps > 0 ? 'warning' : 'default',
      });
      highlights.push(
        `Audit va xavfsizlik: bugun ${todayLogs} ta log, oxirgi 24 soatda ${failedAuth} ta xato kirish, ${blockedIps} ta bloklangan IP.`,
      );
      links.push({ label: 'Audit & Xavfsizlik', route: '/audit' });
    }

    const summary = `Bugun (${todayIso}) jami ${todayApps.total} ta ariza, ${todayCases.total} ta qo‘zg‘atilgan jinoyat ishi va ${todayDetected.total} ta aniqlangan jinoyat qayd etildi. Tizimda ${suspiciousCards.total} ta bloklangan/shubhali karta va ${overdueApps.total} ta muddati o‘tgan ariza mavjud.`;

    return {
      topic: `Bugungi to‘liq operativ holat (${todayIso})`,
      kpis,
      summary,
      highlights,
      links,
      facts: {
        date: todayIso,
        today_applications: todayApps.total,
        today_sample_loss_uzs: todayLoss,
        overdue_applications: overdueApps.total,
        today_criminal_cases: todayCases.total,
        today_solved_cases: solvedToday,
        today_detected_crimes: todayDetected.total,
        suspicious_cards_total: suspiciousCards.total,
        suspicious_cards_sample: suspiciousCards.items.slice(0, 3),
        recent_applications: todayApps.items.slice(0, 3),
        audit: auditSection,
      },
    };
  }

  // ---------------------------------------------------------------------------
  // 11. CROSS-MODEL TOPIC / CRIME-METHOD BRIEF ("APK bo'yicha arizalar bormi?")
  // ---------------------------------------------------------------------------
  async getTopicBrief(
    rawTopic: string,
    period: 'today' | 'week' | 'month' | 'year' | 'all' = 'all',
    currentUser: JwtAccessPayload,
    dates?: AgentDateRangeInput,
  ) {
    const topic = rawTopic.trim();
    if (!topic) {
      throw new BadRequestException("Qidiruv mavzusi (topic) bo'sh bo'lishi mumkin emas");
    }

    const range = resolveAgentRange(period, dates?.dateFrom, dates?.dateTo);
    const dateFrom = range.start ? toTashkentYmd(range.start) : undefined;
    const dateTo = range.custom && range.end ? toTashkentYmd(range.end) : undefined;

    const [methodsRef, appsRes, casesRes, detectedRes] = await Promise.all([
      this.lookupReference('crime-methods', { search: topic, limit: 5 }, currentUser),
      this.findAllApplications(
        { search: topic, date_from: dateFrom, date_to: dateTo, limit: 10 },
        currentUser,
      ),
      this.findAllCriminalCases(
        { search: topic, date_from: dateFrom, date_to: dateTo, limit: 10 },
        currentUser,
      ),
      this.findAllDetectedCrimes(
        { search: topic, date_from: dateFrom, date_to: dateTo, limit: 10 },
        currentUser,
      ),
    ]);

    // Extract unique affected citizens from matched applications
    const seenCitizens = new Map<string, { id: string; full_name: string; route: string }>();
    for (const app of appsRes.items) {
      const cid = typeof app.citizen_id === 'string' ? app.citizen_id : '';
      const cname = typeof app.citizen_name === 'string' ? app.citizen_name : '';
      if (cid && cname && !seenCitizens.has(cid)) {
        seenCitizens.set(cid, { id: cid, full_name: cname, route: `/citizens/${cid}` });
      }
    }
    const affectedCitizens = Array.from(seenCitizens.values());

    const periodLabel = range.label;

    const matchedMethodNames = methodsRef.items
      .map((m) => (typeof m.name === 'string' ? m.name : ''))
      .filter(Boolean);

    const highlights: string[] = [];
    if (matchedMethodNames.length > 0) {
      highlights.push(`Mos jinoyat usullari: ${matchedMethodNames.slice(0, 3).join(', ')}.`);
    }
    for (const app of appsRes.items.slice(0, 3)) {
      const num = typeof app.application_number === 'string' ? app.application_number : 'Ariza';
      const cit = typeof app.citizen_name === 'string' ? app.citizen_name : '';
      highlights.push(`Ariza № ${num}${cit ? ` — ${cit}` : ''}`);
    }
    for (const cc of casesRes.items.slice(0, 2)) {
      const num = typeof cc.case_number === 'string' ? cc.case_number : 'J/I';
      highlights.push(`Qo‘zg‘atilgan J/I ${num}`);
    }
    if (affectedCitizens.length > 0) {
      highlights.push(
        `Jabrlangan fuqarolar (${affectedCitizens.length} ta namuna): ${affectedCitizens
          .slice(0, 3)
          .map((c) => c.full_name)
          .join(', ')}.`,
      );
    }

    const links: Array<{ label: string; route: string }> = [];
    if (typeof appsRes.items[0]?.route === 'string') {
      const appNum =
        typeof appsRes.items[0].application_number === 'string'
          ? appsRes.items[0].application_number
          : '';
      links.push({
        label: `Ariza № ${appNum}`,
        route: appsRes.items[0].route,
      });
    }
    if (affectedCitizens[0]) {
      links.push({
        label: affectedCitizens[0].full_name,
        route: affectedCitizens[0].route,
      });
    }
    if (typeof casesRes.items[0]?.route === 'string') {
      const caseNum =
        typeof casesRes.items[0].case_number === 'string' ? casesRes.items[0].case_number : '';
      links.push({
        label: `J/I ${caseNum}`,
        route: casesRes.items[0].route,
      });
    }
    links.push({
      label: `"${topic}" bo‘yicha arizalar`,
      route: `/applications?search=${encodeURIComponent(topic)}`,
    });

    const totalAll = appsRes.total + casesRes.total + detectedRes.total;
    const summary =
      totalAll === 0
        ? `"${topic}" mavzusi bo‘yicha (${periodLabel}) arizalar, qo‘zg‘atilgan yoki aniqlangan jinoyatlar topilmadi.`
        : `"${topic}" (${periodLabel}) bo‘yicha jami ${appsRes.total} ta ariza, ${affectedCitizens.length} nafar jabrlangan fuqaro (namuna), ${casesRes.total} ta qo‘zg‘atilgan jinoyat ishi va ${detectedRes.total} ta aniqlangan jinoyat aniqlandi.`;

    return {
      topic: `"${topic}" bo‘yicha kross-tahlil (${periodLabel})`,
      kpis: [
        {
          label: 'Arizalar',
          value: String(appsRes.total),
          tone: appsRes.total > 0 ? 'primary' : 'default',
        },
        { label: 'Jabrlanuvchilar', value: String(affectedCitizens.length), tone: 'warning' },
        { label: 'Qo‘zg‘atilgan J/I', value: String(casesRes.total), tone: 'danger' },
        { label: 'Aniqlangan jinoyat', value: String(detectedRes.total), tone: 'success' },
      ],
      summary,
      highlights,
      links: links.slice(0, 4),
      facts: {
        topic,
        period: periodLabel,
        ...(range.custom ? { date_from: dateFrom, date_to: dateTo } : {}),
        matched_crime_methods: methodsRef.items,
        applications_total: appsRes.total,
        applications_sample: appsRes.items.slice(0, 5),
        affected_citizens: affectedCitizens.slice(0, 5),
        criminal_cases_total: casesRes.total,
        criminal_cases_sample: casesRes.items.slice(0, 5),
        detected_crimes_total: detectedRes.total,
        detected_crimes_sample: detectedRes.items.slice(0, 5),
      },
    };
  }
}

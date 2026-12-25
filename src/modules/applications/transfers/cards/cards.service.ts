import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Response } from 'express';
import { In, Repository } from 'typeorm';

import { assertNoDependencies } from '../../../../common/database/dependency-guard.util';
import { runWithUniqueSavepoint } from '../../../../common/database/pg-savepoint.util';
import { Role } from '../../../../common/enums/role.enum';
import type { PaginatedResult } from '../../../../common/interfaces/pagination.interface';
import type { JwtAccessPayload } from '../../../../common/types/jwt-payload.interface';
import {
  assertDistrictAccess,
  getAllowedDistrictIds,
} from '../../../../common/utils/district-scope.util';
import {
  buildDualScriptLikeParam,
  sqlDualScriptLike,
} from '../../../../common/utils/dual-script-search.util';
import { formatUzbekName } from '../../../../common/utils/name-formatter.util';
import {
  CARD_NUMBER_16_MESSAGE,
  classifyCardInput,
  escapeLikePattern,
  isPgUniqueViolation,
  normalizeCardNumber,
  normalizePassport,
  normalizePinfl,
  normalizeUzPhone,
} from '../../../../common/utils/normalization.util';
import { toTashkentYmd } from '../../../../common/utils/tashkent-date.util';
import { PhoneEntity } from '../../../intelligence/entities/phone.entity';
import { IntelligenceSyncService } from '../../../intelligence/intelligence-sync.service';
import { normalizePhoneDigits } from '../../../intelligence/utils/identifier-normalizer.util';
import { User } from '../../../users/user.entity';
import { Citizen } from '../../citizens/citizen.entity';
import { Card } from './card.entity';
import { CardPhone } from './card-phone.entity';
import type {
  AttachCardPhoneDto,
  InlineCitizenInputDto,
  UpdateCardPhoneDto,
} from './dto/card-phone.dto';
import type { CreateCardDto } from './dto/create-card.dto';
import type { UpdateCardDto } from './dto/update-card.dto';
import { CardsExcelService } from './export/cards-excel.service';
import { trackCardPhones } from './track-card-phones.util';

@Injectable()
export class CardsService {
  constructor(
    @InjectRepository(Card)
    private readonly cardRepo: Repository<Card>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly excelService: CardsExcelService,
    @Optional()
    private readonly intelligenceSync?: IntelligenceSyncService,
    @Optional()
    @InjectRepository(CardPhone)
    private readonly cardPhoneRepo?: Repository<CardPhone>,
    @Optional()
    @InjectRepository(PhoneEntity)
    private readonly phoneRepo?: Repository<PhoneEntity>,
    @Optional()
    @InjectRepository(Citizen)
    private readonly citizenRepo?: Repository<Citizen>,
  ) {}

  private sortCardPhones(card: Card | null | undefined): void {
    if (!card?.card_phones?.length) return;
    card.card_phones.sort((a, b) => {
      if (a.is_active !== b.is_active) return a.is_active ? -1 : 1;
      const tA = a.created_at ? new Date(a.created_at).getTime() : 0;
      const tB = b.created_at ? new Date(b.created_at).getTime() : 0;
      return tB - tA;
    });
  }

  private hasInlineCitizenValues(owner?: InlineCitizenInputDto): boolean {
    if (!owner) return false;
    return Boolean(
      owner.full_name?.trim() ||
      owner.passport?.trim() ||
      owner.pinfl?.trim() ||
      owner.phone_number?.trim() ||
      owner.birth_date?.trim() ||
      owner.gender ||
      owner.address?.trim() ||
      owner.district_id?.trim() ||
      owner.neighborhood_id?.trim() ||
      owner.occupation_category_id?.trim() ||
      owner.occupation_id?.trim() ||
      owner.workplace_id?.trim() ||
      owner.work_position?.trim(),
    );
  }

  private async resolveOrUpsertCitizen(
    citizenId?: string | null,
    owner?: InlineCitizenInputDto,
    allowedDistrictIds?: string[] | null,
  ): Promise<string | null> {
    const cleanCitizenId = citizenId?.trim() || null;
    const hasOwnerData = this.hasInlineCitizenValues(owner);

    if (
      allowedDistrictIds !== null &&
      allowedDistrictIds !== undefined &&
      owner?.district_id?.trim()
    ) {
      assertDistrictAccess(
        allowedDistrictIds,
        owner.district_id.trim(),
        'Siz fuqaroni boshqa tumanga biriktira olmaysiz',
      );
    }

    const assertCitizenWritable = (citizen: Citizen) => {
      if (allowedDistrictIds === null || allowedDistrictIds === undefined) return;
      if (citizen.district_id && !allowedDistrictIds.includes(citizen.district_id)) {
        throw new ForbiddenException(
          "Siz boshqa tumandagi fuqaro ma'lumotlarini o'zgartira olmaysiz",
        );
      }
    };

    const citizenRepo = this.citizenRepo;
    if (!citizenRepo) {
      return cleanCitizenId;
    }

    const applyPartialFields = (target: Citizen, data: InlineCitizenInputDto, isNew: boolean) => {
      if (data.full_name !== undefined) {
        const trimmed = data.full_name?.trim() || null;
        if (isNew || trimmed !== null || data.full_name === '') {
          target.full_name = trimmed ? formatUzbekName(trimmed) : null;
        }
      }
      if (data.passport !== undefined) {
        target.passport = normalizePassport(data.passport);
      }
      if (data.pinfl !== undefined) {
        target.pinfl = normalizePinfl(data.pinfl);
      }
      if (data.phone_number !== undefined) {
        target.phone_number = normalizeUzPhone(data.phone_number);
      }
      if (data.birth_date !== undefined) {
        target.birth_date = data.birth_date?.trim() || null;
      }
      if (data.gender !== undefined) {
        target.gender = data.gender ?? null;
      }
      if (data.address !== undefined) {
        target.address = data.address?.trim() || null;
      }
      if (data.district_id !== undefined) {
        target.district_id = data.district_id?.trim() || null;
        delete (target as unknown as Record<string, unknown>).district;
      }
      if (data.neighborhood_id !== undefined) {
        target.neighborhood_id = data.neighborhood_id?.trim() || null;
        delete (target as unknown as Record<string, unknown>).neighborhood;
      }
      if (data.occupation_category_id !== undefined) {
        target.occupation_category_id = data.occupation_category_id?.trim() || null;
      }
      if (data.occupation_id !== undefined) {
        target.occupation_id = data.occupation_id?.trim() || null;
      }
      if (data.workplace_id !== undefined) {
        target.workplace_id = data.workplace_id?.trim() || null;
      }
      if (data.work_position !== undefined) {
        target.work_position = data.work_position?.trim() || null;
      }
    };

    // 1. Mavjud citizen_id berilgan bo'lsa — agar owner ma'lumotlari kelsa shu fuqaroni boyitamiz
    if (cleanCitizenId) {
      if (!hasOwnerData || !owner) return cleanCitizenId;
      const existing = await this.citizenRepo.findOne({ where: { id: cleanCitizenId } });
      if (!existing) {
        throw new NotFoundException(`Fuqaro (ID: ${cleanCitizenId}) topilmadi`);
      }
      assertCitizenWritable(existing);
      applyPartialFields(existing, owner, false);
      try {
        await this.citizenRepo.save(existing);
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          throw new ConflictException(
            'Ushbu pasport yoki JShShIR (PINFL) bazada boshqa fuqaroga tegishli',
          );
        }
        throw err;
      }
      return existing.id;
    }

    // 2. citizen_id berilmagan, lekin qisman fuqaro ma'lumotlari kiritilgan (hech bir maydon majburiy emas)
    if (!hasOwnerData || !owner) return null;

    const cleanPinfl = normalizePinfl(owner.pinfl);
    const cleanPassport = normalizePassport(owner.passport);
    const cleanPhone = normalizeUzPhone(owner.phone_number);
    const cleanFullName = owner.full_name?.trim() ? formatUzbekName(owner.full_name.trim()) : null;
    let matched: Citizen | null = null;
    if (cleanPinfl) {
      matched = await this.citizenRepo.findOne({ where: { pinfl: cleanPinfl } });
    }
    if (!matched && cleanPassport) {
      matched = await this.citizenRepo.findOne({ where: { passport: cleanPassport } });
    }
    if (
      !matched &&
      cleanPhone &&
      cleanPhone.length >= 7 &&
      typeof this.citizenRepo.find === 'function'
    ) {
      const candidates = await this.citizenRepo.find({ where: { phone_number: cleanPhone } });
      if (candidates.length > 0) {
        const compatible = candidates.filter((c) => {
          if (cleanPassport && c.passport && c.passport !== cleanPassport) return false;
          if (cleanPinfl && c.pinfl && c.pinfl !== cleanPinfl) return false;
          return true;
        });
        if (cleanFullName) {
          const targetName = cleanFullName.toLowerCase();
          matched =
            compatible.find((c) => (c.full_name || '').trim().toLowerCase() === targetName) ?? null;
        } else if (compatible.length === 1) {
          matched = compatible[0];
        }
      }
    }

    if (matched) {
      assertCitizenWritable(matched);
      applyPartialFields(matched, owner, false);
      const saved = await this.citizenRepo.save(matched);
      return saved.id;
    }

    const created = citizenRepo.create({});
    applyPartialFields(created, owner, true);
    return runWithUniqueSavepoint(
      citizenRepo,
      async () => {
        const saved = await citizenRepo.save(created);
        return saved.id;
      },
      async () => {
        const raced =
          (cleanPinfl ? await citizenRepo.findOne({ where: { pinfl: cleanPinfl } }) : null) ||
          (cleanPassport
            ? await citizenRepo.findOne({ where: { passport: cleanPassport } })
            : null);
        if (raced) {
          assertCitizenWritable(raced);
          return raced.id;
        }
        throw new ConflictException(
          'Ushbu pasport yoki JShShIR (PINFL) bazada boshqa fuqaroga tegishli',
        );
      },
    );
  }

  private async isCardFlaggedAsFraudOrReceiver(cardId: string): Promise<boolean> {
    if (!this.cardRepo.manager?.query) return false;
    const rows: Array<{ is_fraud: boolean }> = await this.cardRepo.manager.query(
      `SELECT (
         EXISTS (SELECT 1 FROM transfers WHERE receiver_card_id = $1)
         OR EXISTS (
           SELECT 1 FROM entity_application_links
           WHERE card_id = $1 AND role IN ('DROPPER', 'SUSPECT', 'TRANSIT')
         )
       ) AS is_fraud`,
      [cardId],
    );
    return Boolean(rows?.[0]?.is_fraud);
  }

  async create(dto: CreateCardDto, currentUser?: JwtAccessPayload): Promise<Card> {
    if (currentUser?.role === Role.BOSS || currentUser?.role === Role.USER) {
      throw new ForbiddenException("Ushbu foydalanuvchi hisobi faqat ko'rish rejimida ishlaydi");
    }
    const cardInput = classifyCardInput(dto.card_number);
    if (cardInput.kind === 'invalid') {
      throw new BadRequestException(CARD_NUMBER_16_MESSAGE);
    }
    const cleanNum = cardInput.kind === 'full' ? (cardInput.cardNumber ?? '') : '';
    const attachIfExisting = async (): Promise<Card | null> => {
      if (cleanNum.length !== 16) return null;
      const existing = await this.cardRepo.findOne({
        where: { card_number: cleanNum },
        relations: { citizen: true, bank: true },
      });
      if (!existing) return null;
      let changed = false;
      let citizenAttached = false;
      if (dto.citizen_id && !existing.citizen_id) {
        const isFraud = await this.isCardFlaggedAsFraudOrReceiver(existing.id);
        if (!isFraud) {
          existing.citizen_id = dto.citizen_id;
          delete (existing as unknown as Record<string, unknown>).citizen;
          changed = true;
          citizenAttached = true;
        }
      }
      if (dto.bank_id && !existing.bank_id) {
        existing.bank_id = dto.bank_id;
        delete (existing as unknown as Record<string, unknown>).bank;
        changed = true;
      }
      if (dto.full_name && !existing.full_name) {
        existing.full_name = formatUzbekName(dto.full_name);
        changed = true;
      }
      if (dto.expire_date && !existing.expire_date) {
        existing.expire_date = dto.expire_date;
        changed = true;
      }
      if (!changed) return existing;
      const saved = await this.cardRepo.save(existing);
      if (citizenAttached) {
        await this.intelligenceSync?.syncApplicationsByCardId(saved.id);
      }
      return saved;
    };

    const existingBefore = await attachIfExisting();
    if (existingBefore) return existingBefore;

    const card = this.cardRepo.create({
      ...dto,
      full_name: dto.full_name ? formatUzbekName(dto.full_name) : null,
      card_number: cleanNum || null,
      ...(cardInput.kind === 'masked' ? { masked_number: cardInput.masked } : {}),
    });
    try {
      return await this.cardRepo.save(card);
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        const raceExisting = await attachIfExisting();
        if (raceExisting) return raceExisting;
      }
      throw err;
    }
  }

  private buildCardsFilterQuery(
    search?: string,
    citizenId?: string,
    filters?: {
      bankId?: string;
      ownerState?: string;
      cardNumber?: string;
      ownerName?: string;
      phoneNumber?: string;
      expireDate?: string;
    },
  ) {
    const qb = this.cardRepo
      .createQueryBuilder('card')
      .leftJoin('card.citizen', 'citizen')
      .orderBy('card.created_at', 'DESC');

    if (citizenId?.trim()) {
      qb.andWhere('card.citizen_id = :citizenId', { citizenId: citizenId.trim() });
    }
    if (filters?.bankId?.trim()) {
      qb.andWhere('card.bank_id = :bankId', { bankId: filters.bankId.trim() });
    }
    if (filters?.ownerState === 'attached') {
      qb.andWhere('card.citizen_id IS NOT NULL');
    } else if (filters?.ownerState === 'unattached') {
      qb.andWhere('card.citizen_id IS NULL');
    }
    if (filters?.cardNumber?.trim()) {
      const cleaned = filters.cardNumber.replace(/\D/g, '') || filters.cardNumber.trim();
      const cardQ = `%${escapeLikePattern(cleaned)}%`;
      qb.andWhere('(card.card_number ILIKE :cardQ OR card.masked_number ILIKE :cardQ)', { cardQ });
    }
    if (filters?.ownerName?.trim()) {
      const ownerQ = `%${escapeLikePattern(filters.ownerName.trim())}%`;
      const ownerNorm = buildDualScriptLikeParam(filters.ownerName.trim());
      qb.andWhere(
        `(card.full_name ILIKE :ownerQ OR ${sqlDualScriptLike('card.full_name', 'ownerNorm')} OR citizen.full_name ILIKE :ownerQ OR ${sqlDualScriptLike('citizen.full_name', 'ownerNorm')})`,
        { ownerQ, ownerNorm },
      );
    }
    if (filters?.phoneNumber?.trim()) {
      const cleanedPhone = filters.phoneNumber.replace(/\D/g, '') || filters.phoneNumber.trim();
      const phoneQ = `%${escapeLikePattern(cleanedPhone)}%`;
      qb.andWhere(
        `(
          citizen.phone_number ILIKE :phoneQ
          OR EXISTS (
            SELECT 1 FROM phones ph
            WHERE ph.citizen_id = citizen.id AND ph.phone_number ILIKE :phoneQ
          )
          OR EXISTS (
            SELECT 1 FROM card_phones cp
            INNER JOIN phones ph2 ON ph2.id = cp.phone_id
            WHERE cp.card_id = card.id AND ph2.phone_number ILIKE :phoneQ
          )
        )`,
        { phoneQ },
      );
    }
    if (filters?.expireDate?.trim()) {
      qb.andWhere('card.expire_date ILIKE :expQ', {
        expQ: `%${escapeLikePattern(filters.expireDate.trim())}%`,
      });
    }
    if (search?.trim()) {
      const q = `%${escapeLikePattern(search.trim())}%`;
      const qNorm = buildDualScriptLikeParam(search.trim());
      const digits = search.replace(/\D/g, '');
      if (digits.length >= 3) {
        qb.andWhere(
          `(card.card_number ILIKE :q OR card.masked_number ILIKE :q OR card.full_name ILIKE :q OR ${sqlDualScriptLike('card.full_name', 'qNorm')} OR card.card_number ILIKE :digitsQ OR citizen.full_name ILIKE :q OR ${sqlDualScriptLike('citizen.full_name', 'qNorm')})`,
          { q, qNorm, digitsQ: `%${escapeLikePattern(digits)}%` },
        );
      } else {
        qb.andWhere(
          `(card.card_number ILIKE :q OR card.masked_number ILIKE :q OR card.full_name ILIKE :q OR ${sqlDualScriptLike('card.full_name', 'qNorm')} OR citizen.full_name ILIKE :q OR ${sqlDualScriptLike('citizen.full_name', 'qNorm')})`,
          { q, qNorm },
        );
      }
    }

    return qb;
  }

  private applyDistrictScope(
    qb: ReturnType<Repository<Card>['createQueryBuilder']>,
    allowedDistrictIds: string[] | null,
  ): void {
    if (allowedDistrictIds === null) return;
    if (allowedDistrictIds.length === 0) {
      qb.andWhere('1 = 0');
      return;
    }
    qb.andWhere(
      `(
        citizen.district_id IN (:...allowedDistrictIds)
        OR EXISTS (
          SELECT 1 FROM applications a
          WHERE a.card_id = card.id
            AND a.is_deleted = false
            AND a.district_id IN (:...allowedDistrictIds)
        )
        OR EXISTS (
          SELECT 1 FROM transfers t
          INNER JOIN applications a ON (a.id = t.application_id OR a.transfer_id = t.id)
          WHERE (t.sender_card_id = card.id OR t.receiver_card_id = card.id OR t.card_id = card.id)
            AND a.is_deleted = false
            AND a.district_id IN (:...allowedDistrictIds)
        )
      )`,
      { allowedDistrictIds },
    );
  }

  async findAll(
    page = 1,
    limit = 10,
    search?: string,
    citizenId?: string,
    filters?: {
      bankId?: string;
      ownerState?: string;
      cardNumber?: string;
      ownerName?: string;
      phoneNumber?: string;
      expireDate?: string;
    },
    currentUser?: JwtAccessPayload,
  ): Promise<PaginatedResult<Card>> {
    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    const safePage = Math.max(1, page);
    const safeLimit = Math.max(1, limit);
    const take = safeLimit;
    const skip = (safePage - 1) * safeLimit;

    const qb = this.buildCardsFilterQuery(search, citizenId, filters);
    this.applyDistrictScope(qb, allowedDistrictIds);
    const [matched, total] = await qb
      .select(['card.id', 'card.created_at'])
      .skip(skip)
      .take(take)
      .getManyAndCount();

    const ids = matched.map((c) => c.id);
    let items: Card[] = [];
    if (ids.length > 0) {
      items = await this.cardRepo.find({
        where: { id: In(ids) },
        relations: {
          citizen: true,
          bank: true,
          card_phones: { phone: { citizen: true } },
        },
      });
      const orderMap = new Map(ids.map((id, idx) => [id, idx]));
      items.sort((a, b) => (orderMap.get(a.id) ?? 0) - (orderMap.get(b.id) ?? 0));
      for (const item of items) {
        this.sortCardPhones(item);
      }
    }

    const totalPages = Math.ceil(total / safeLimit) || 1;

    return {
      items,
      meta: {
        total,
        page: safePage,
        limit: safeLimit,
        totalPages,
        hasNextPage: safePage < totalPages,
        hasPreviousPage: safePage > 1,
      },
    };
  }

  async findOne(id: string, currentUser?: JwtAccessPayload): Promise<Card> {
    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    if (allowedDistrictIds !== null) {
      const checkQb = this.cardRepo
        .createQueryBuilder('card')
        .leftJoin('card.citizen', 'citizen')
        .where('card.id = :id', { id });
      this.applyDistrictScope(checkQb, allowedDistrictIds);
      const accessible = await checkQb.select('card.id').getOne();
      if (!accessible) {
        throw new ForbiddenException(
          "Siz faqat o'zingizga biriktirilgan tuman(lar) plastik kartalarini ko'rishingiz mumkin",
        );
      }
    }

    const card = await this.cardRepo.findOne({
      where: { id },
      relations: {
        citizen: {
          district: true,
          neighborhood: true,
          occupation_category: true,
          occupation: true,
          workplace: true,
        },
        bank: true,
        applications: true,
        card_phones: {
          phone: {
            citizen: {
              district: true,
              neighborhood: true,
            },
          },
        },
      },
    });

    if (!card) {
      throw new NotFoundException(`Karta (ID: ${id}) topilmadi`);
    }

    this.sortCardPhones(card);

    card.applications = (card.applications || []).filter(
      (a) =>
        !a.is_deleted &&
        (allowedDistrictIds === null ||
          (Boolean(a.district_id) && allowedDistrictIds.includes(a.district_id!))),
    );

    return card;
  }

  async update(id: string, dto: UpdateCardDto, currentUser?: JwtAccessPayload): Promise<Card> {
    if (currentUser?.role === Role.BOSS || currentUser?.role === Role.USER) {
      throw new ForbiddenException("Ushbu foydalanuvchi hisobi faqat ko'rish rejimida ishlaydi");
    }
    const card = await this.findOne(id, currentUser);
    const { owner, detach_citizen, ...cardFields } = dto;

    const targetCitizenId = detach_citizen
      ? null
      : cardFields.citizen_id !== undefined
        ? cardFields.citizen_id
        : card.citizen_id;

    if (
      targetCitizenId &&
      card.citizen_id &&
      card.citizen_id !== targetCitizenId &&
      currentUser &&
      currentUser.role !== Role.SUPER_ADMIN &&
      currentUser.role !== Role.ADMIN
    ) {
      throw new ConflictException(
        'Ushbu plastik karta allaqachon boshqa fuqaroga biriktirilgan. Uni qayta biriktirish uchun Admin ruxsati talab etiladi',
      );
    }

    // Karta egasini inline yaratish yoki mavjud fuqaroni qisman boyitish (majburiy maydon yo'q)
    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    if (
      allowedDistrictIds !== null &&
      !detach_citizen &&
      cardFields.citizen_id &&
      cardFields.citizen_id !== card.citizen_id &&
      this.citizenRepo
    ) {
      const targetCitizen = await this.citizenRepo.findOne({
        where: { id: cardFields.citizen_id },
        select: { id: true, district_id: true },
      });
      if (targetCitizen?.district_id && !allowedDistrictIds.includes(targetCitizen.district_id)) {
        throw new ForbiddenException('Siz kartani boshqa tumandagi fuqaroga biriktira olmaysiz');
      }
    }

    let resolvedCitizenId = targetCitizenId;
    if (!detach_citizen && owner) {
      resolvedCitizenId = await this.resolveOrUpsertCitizen(
        targetCitizenId,
        owner,
        allowedDistrictIds,
      );
    }

    const updatedData: Partial<Card> = { ...cardFields };
    if (detach_citizen) {
      updatedData.citizen_id = null;
    } else if (resolvedCitizenId !== card.citizen_id) {
      updatedData.citizen_id = resolvedCitizenId;
    }

    if (cardFields.full_name !== undefined) {
      updatedData.full_name = cardFields.full_name ? formatUzbekName(cardFields.full_name) : null;
    }
    if (cardFields.card_number !== undefined) {
      // Faqat o'zgargan qiymat tekshiriladi (eski 8-15 xonali kartalarni qayta saqlash mumkin)
      const unchanged =
        normalizeCardNumber(cardFields.card_number) === (card.card_number ?? null) ||
        (!cardFields.card_number?.trim() && !card.card_number);
      if (!unchanged && classifyCardInput(cardFields.card_number).kind === 'invalid') {
        throw new BadRequestException(CARD_NUMBER_16_MESSAGE);
      }
      const maskedInput = classifyCardInput(cardFields.card_number);
      if (!unchanged && maskedInput.kind === 'masked') {
        // Yashirin raqam to'liq raqamni almashtira olmaydi; faqat raqamsiz kartaga niqob yoziladi
        if (card.card_number) throw new BadRequestException(CARD_NUMBER_16_MESSAGE);
        updatedData.card_number = null;
        updatedData.masked_number = maskedInput.masked;
      } else {
        const normalizedCardNumber = normalizeCardNumber(cardFields.card_number);
        if (normalizedCardNumber && !unchanged) {
          const duplicate = await this.cardRepo.findOne({
            where: { card_number: normalizedCardNumber },
          });
          if (duplicate && duplicate.id !== id) {
            throw new ConflictException(
              `"${normalizedCardNumber}" raqamli plastik karta bazada allaqachon mavjud`,
            );
          }
        }
        updatedData.card_number = normalizedCardNumber;
      }
    }

    // Stale loaded relation ob'ektlarini tozalash (TypeORM FK yangilanishini bosib ketmasligi uchun)
    if (cardFields.bank_id !== undefined) delete (card as unknown as Record<string, unknown>).bank;
    if (detach_citizen || cardFields.citizen_id !== undefined || owner) {
      delete (card as unknown as Record<string, unknown>).citizen;
    }
    delete (card as unknown as Record<string, unknown>).applications;
    delete (card as unknown as Record<string, unknown>).card_phones;

    Object.assign(card, updatedData);
    try {
      await this.cardRepo.save(card);
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new ConflictException('Ushbu karta raqami bazada allaqachon mavjud');
      }
      throw err;
    }
    if (
      detach_citizen ||
      cardFields.citizen_id !== undefined ||
      cardFields.card_number !== undefined ||
      owner
    ) {
      await this.intelligenceSync?.syncApplicationsByCardId(id);
    }
    return this.findOne(id, currentUser);
  }

  async attachPhone(
    cardId: string,
    dto: AttachCardPhoneDto,
    currentUser?: JwtAccessPayload,
  ): Promise<Card> {
    if (currentUser?.role === Role.BOSS || currentUser?.role === Role.USER) {
      throw new ForbiddenException("Ushbu foydalanuvchi hisobi faqat ko'rish rejimida ishlaydi");
    }
    if (!this.cardPhoneRepo || !this.phoneRepo) {
      throw new BadRequestException('Telefon bog‘lash moduli ulanmagan');
    }

    await this.findOne(cardId, currentUser);

    const cleanPhone = normalizePhoneDigits(dto.phone_number);
    if (cleanPhone.length < 7) {
      throw new BadRequestException("Telefon raqami kamida 7 ta raqamdan iborat bo'lishi kerak");
    }

    // 1. Yagona phones master jadvalidan qidirish yoki 1 marta yaratish (AGENTS.md 1.A)
    const recordPhones = await trackCardPhones(this.cardPhoneRepo.manager, cardId);
    let phone = await this.phoneRepo.findOne({ where: { phone_number: cleanPhone } });
    if (!phone) {
      phone = this.phoneRepo.create({ phone_number: cleanPhone });
      try {
        phone = await this.phoneRepo.save(phone);
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          phone = await this.phoneRepo.findOne({ where: { phone_number: cleanPhone } });
        } else {
          throw err;
        }
      }
    }
    if (!phone) {
      throw new BadRequestException('Telefon raqamini saqlab bo‘lmadi');
    }

    // 2. Telefon egasini (phones.citizen_id) biriktirish / yangilash
    if (dto.detach_owner) {
      if (phone.citizen_id !== null) {
        phone.citizen_id = null;
        delete (phone as unknown as Record<string, unknown>).citizen;
        await this.phoneRepo.save(phone);
      }
    } else if (dto.owner_citizen_id !== undefined || dto.owner) {
      const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
      const targetPhoneOwnerId =
        dto.owner_citizen_id !== undefined ? dto.owner_citizen_id : phone.citizen_id;
      const resolvedPhoneOwnerId = await this.resolveOrUpsertCitizen(
        targetPhoneOwnerId,
        dto.owner,
        allowedDistrictIds,
      );
      if (resolvedPhoneOwnerId !== phone.citizen_id) {
        phone.citizen_id = resolvedPhoneOwnerId;
        delete (phone as unknown as Record<string, unknown>).citizen;
        await this.phoneRepo.save(phone);
      }
    }

    // 3. card_phones ulanishini saqlash va yagona active raqam qoidasini ta'minlash
    const existingLinks = await this.cardPhoneRepo.find({ where: { card_id: cardId } });
    const existingForPhone = existingLinks.find((cp) => cp.phone_id === phone.id);
    const shouldBeActive =
      dto.is_active === true || (existingLinks.length === 0 && dto.is_active !== false);

    if (shouldBeActive) {
      const activeOthers = existingLinks.filter(
        (cp) => cp.is_active && cp.id !== existingForPhone?.id,
      );
      if (activeOthers.length > 0) {
        for (const other of activeOthers) {
          other.is_active = false;
        }
        await this.cardPhoneRepo.save(activeOthers);
      }
    }

    if (existingForPhone) {
      if (dto.link_type !== undefined) existingForPhone.link_type = dto.link_type;
      if (dto.note !== undefined) existingForPhone.note = dto.note?.trim() || null;
      if (dto.is_active !== undefined || shouldBeActive) {
        existingForPhone.is_active = shouldBeActive ? true : Boolean(dto.is_active);
      }
      await this.cardPhoneRepo.save(existingForPhone);
    } else {
      const link = this.cardPhoneRepo.create({
        card_id: cardId,
        phone_id: phone.id,
        is_active: shouldBeActive,
        link_type: dto.link_type || 'SMS_INFORMING',
        note: dto.note?.trim() || null,
      });
      await this.cardPhoneRepo.save(link);
    }
    await recordPhones();

    return this.findOne(cardId, currentUser);
  }

  async updateCardPhone(
    cardId: string,
    cardPhoneId: string,
    dto: UpdateCardPhoneDto,
    currentUser?: JwtAccessPayload,
  ): Promise<Card> {
    if (currentUser?.role === Role.BOSS || currentUser?.role === Role.USER) {
      throw new ForbiddenException("Ushbu foydalanuvchi hisobi faqat ko'rish rejimida ishlaydi");
    }
    if (!this.cardPhoneRepo || !this.phoneRepo) {
      throw new BadRequestException('Telefon bog‘lash moduli ulanmagan');
    }

    await this.findOne(cardId, currentUser);

    const link = await this.cardPhoneRepo.findOne({
      where: { id: cardPhoneId, card_id: cardId },
      relations: { phone: true },
    });
    if (!link) {
      throw new NotFoundException('Kartaga bog‘langan telefon raqami topilmadi');
    }

    const recordPhones = await trackCardPhones(this.cardPhoneRepo.manager, cardId);
    // Telefon egasini yangilash
    if (link.phone) {
      if (dto.detach_owner) {
        link.phone.citizen_id = null;
        delete (link.phone as unknown as Record<string, unknown>).citizen;
        await this.phoneRepo.save(link.phone);
      } else if (dto.owner_citizen_id !== undefined || dto.owner) {
        const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
        const targetPhoneOwnerId =
          dto.owner_citizen_id !== undefined ? dto.owner_citizen_id : link.phone.citizen_id;
        const resolvedPhoneOwnerId = await this.resolveOrUpsertCitizen(
          targetPhoneOwnerId,
          dto.owner,
          allowedDistrictIds,
        );
        if (resolvedPhoneOwnerId !== link.phone.citizen_id) {
          link.phone.citizen_id = resolvedPhoneOwnerId;
          delete (link.phone as unknown as Record<string, unknown>).citizen;
          await this.phoneRepo.save(link.phone);
        }
      }
    }

    // Agar ushbu raqam faol qilinsa — kartaning boshqa faol raqamlarini avtomatik nofaol qilish
    if (dto.is_active === true) {
      const otherLinks = await this.cardPhoneRepo.find({
        where: { card_id: cardId, is_active: true },
      });
      const toDeactivate = otherLinks.filter((o) => o.id !== link.id);
      if (toDeactivate.length > 0) {
        for (const other of toDeactivate) {
          other.is_active = false;
        }
        await this.cardPhoneRepo.save(toDeactivate);
      }
      link.is_active = true;
    } else if (dto.is_active === false) {
      link.is_active = false;
    }

    if (dto.link_type !== undefined) link.link_type = dto.link_type;
    if (dto.note !== undefined) link.note = dto.note?.trim() || null;

    delete (link as unknown as Record<string, unknown>).phone;
    await this.cardPhoneRepo.save(link);
    await recordPhones();

    return this.findOne(cardId, currentUser);
  }

  async removeCardPhone(
    cardId: string,
    cardPhoneId: string,
    currentUser?: JwtAccessPayload,
  ): Promise<Card> {
    if (currentUser?.role === Role.BOSS || currentUser?.role === Role.USER) {
      throw new ForbiddenException("Ushbu foydalanuvchi hisobi faqat ko'rish rejimida ishlaydi");
    }
    if (!this.cardPhoneRepo) {
      throw new BadRequestException('Telefon bog‘lash moduli ulanmagan');
    }

    await this.findOne(cardId, currentUser);

    const link = await this.cardPhoneRepo.findOne({
      where: { id: cardPhoneId, card_id: cardId },
    });
    if (!link) {
      throw new NotFoundException('Kartaga bog‘langan telefon raqami topilmadi');
    }

    const recordPhones = await trackCardPhones(this.cardPhoneRepo.manager, cardId);
    await this.cardPhoneRepo.remove(link);
    await recordPhones();
    return this.findOne(cardId, currentUser);
  }

  async remove(id: string): Promise<{ success: boolean; message: string }> {
    const card = await this.findOne(id);
    const cardLabel = card.card_number || card.masked_number || 'Plastik karta';
    const activeTransferWhere =
      '(application_id IS NULL OR EXISTS (SELECT 1 FROM applications a WHERE a.id = application_id AND a.is_deleted = false)) AND NOT EXISTS (SELECT 1 FROM applications ad WHERE ad.transfer_id = transfers.id AND ad.is_deleted = true AND application_id IS NULL)';
    await assertNoDependencies(this.cardRepo.manager, `«${cardLabel}» kartasi`, card.id, [
      {
        table: 'applications',
        column: 'card_id',
        label: 'ariza',
        extraWhere: 'is_deleted = false',
      },
      {
        table: 'transfers',
        column: 'sender_card_id',
        label: "yuboruvchi o'tkazma",
        extraWhere: activeTransferWhere,
      },
      {
        table: 'transfers',
        column: 'receiver_card_id',
        label: "qabul qiluvchi o'tkazma",
        extraWhere: activeTransferWhere,
      },
      {
        table: 'transfers',
        column: 'card_id',
        label: "bog'langan o'tkazma",
        extraWhere: activeTransferWhere,
      },
      {
        table: 'application_custom_fields',
        column: 'card_id',
        label: "ariza qo'shimcha maydoni",
        extraWhere:
          'application_id IS NULL OR EXISTS (SELECT 1 FROM applications a WHERE a.id = application_id AND a.is_deleted = false)',
      },
      {
        table: 'transfer_custom_fields',
        column: 'card_id',
        label: "o'tkazma qo'shimcha maydoni",
        extraWhere:
          'transfer_id IS NULL OR NOT EXISTS (SELECT 1 FROM transfers tr INNER JOIN applications a ON (a.id = tr.application_id OR a.transfer_id = tr.id) WHERE tr.id = transfer_id AND a.is_deleted = true)',
      },
    ]);
    await this.cardRepo.remove(card);
    return { success: true, message: "Karta muvaffaqiyatli o'chirildi" };
  }

  async exportToExcel(
    search?: string,
    citizenId?: string,
    res?: Response,
    filters?: {
      bankId?: string;
      ownerState?: string;
      cardNumber?: string;
      ownerName?: string;
      phoneNumber?: string;
      expireDate?: string;
    },
    currentUser?: JwtAccessPayload,
  ): Promise<void> {
    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    const qb = this.buildCardsFilterQuery(search, citizenId, filters);
    this.applyDistrictScope(qb, allowedDistrictIds);
    const matched = await qb.select(['card.id', 'card.created_at']).take(10000).getMany();
    const ids = matched.map((c) => c.id);
    const items =
      ids.length > 0
        ? await this.cardRepo.find({
            where: { id: In(ids) },
            relations: { citizen: true, bank: true, applications: true },
            order: { created_at: 'DESC' },
          })
        : [];

    const cardStatsMap = new Map<
      string,
      {
        incomingCount: number;
        incomingAmount: number;
        outgoingCount: number;
        outgoingAmount: number;
        appNumbers: Set<string>;
      }
    >();

    if (ids.length > 0) {
      for (const card of items) {
        card.applications = (card.applications || []).filter(
          (a) =>
            !a.is_deleted &&
            (allowedDistrictIds === null ||
              (Boolean(a.district_id) && allowedDistrictIds.includes(a.district_id!))),
        );
        const appNums = new Set<string>();
        for (const a of card.applications) {
          appNums.add(a.application_number || `AR-${a.id.slice(0, 8)}`);
        }
        cardStatsMap.set(card.id, {
          incomingCount: 0,
          incomingAmount: 0,
          outgoingCount: 0,
          outgoingAmount: 0,
          appNumbers: appNums,
        });
      }

      const districtFilterA1 =
        allowedDistrictIds !== null ? ' AND a1.district_id = ANY($2::uuid[])' : '';
      const districtFilterA2 =
        allowedDistrictIds !== null ? ' AND a2.district_id = ANY($2::uuid[])' : '';
      const activeTransferFilter =
        allowedDistrictIds !== null
          ? ' AND (a1.id IS NOT NULL OR a2.id IS NOT NULL)'
          : ' AND (t.application_id IS NULL OR a1.id IS NOT NULL) AND NOT EXISTS (SELECT 1 FROM applications ad WHERE ad.transfer_id = t.id AND ad.is_deleted = true AND t.application_id IS NULL)';
      const txParams: unknown[] = allowedDistrictIds !== null ? [ids, allowedDistrictIds] : [ids];

      const txRows: Array<{
        sender_card_id: string | null;
        receiver_card_id: string | null;
        amount: string | number | null;
        currency: string | null;
        app_id: string | null;
        app_num: string | null;
      }> = await this.cardRepo.manager.query(
        `SELECT t.sender_card_id, t.receiver_card_id, t.amount, t.currency,
                COALESCE(a1.id, a2.id) AS app_id,
                COALESCE(a1.application_number, a2.application_number) AS app_num
         FROM transfers t
         LEFT JOIN applications a1 ON a1.id = t.application_id AND a1.is_deleted = false${districtFilterA1}
         LEFT JOIN applications a2 ON a2.transfer_id = t.id AND a2.is_deleted = false${districtFilterA2}
         WHERE (t.sender_card_id = ANY($1::uuid[]) OR t.receiver_card_id = ANY($1::uuid[]))${activeTransferFilter}`,
        txParams,
      );

      for (const row of txRows) {
        const amt = Number(row.amount) || 0;
        const isUzs = !row.currency || row.currency.toUpperCase() === 'UZS';
        const appLabel = row.app_num || (row.app_id ? `AR-${row.app_id.slice(0, 8)}` : null);

        if (row.sender_card_id && cardStatsMap.has(row.sender_card_id)) {
          const st = cardStatsMap.get(row.sender_card_id)!;
          st.outgoingCount++;
          if (isUzs) st.outgoingAmount += amt;
          if (appLabel) st.appNumbers.add(appLabel);
        }
        if (row.receiver_card_id && cardStatsMap.has(row.receiver_card_id)) {
          const st = cardStatsMap.get(row.receiver_card_id)!;
          st.incomingCount++;
          if (isUzs) st.incomingAmount += amt;
          if (appLabel) st.appNumbers.add(appLabel);
        }
      }
    }

    const workbook = await this.excelService.generateWorkbook(items, cardStatsMap);
    const dateStr = toTashkentYmd(new Date());
    const fileName = `Plastik_Kartalar_${dateStr}.xlsx`;

    if (res) {
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      await workbook.xlsx.write(res);
      res.end();
    }
  }

  async getStats(currentUser?: JwtAccessPayload): Promise<{
    total: number;
    attachedCount: number;
    unattachedCount: number;
    uzcardCount: number;
    humoCount: number;
    visaMasterCount: number;
    otherSystemCount: number;
    topBanks: Array<{ id: string; name: string; count: number; percent: number }>;
  }> {
    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);

    const summaryQb = this.cardRepo
      .createQueryBuilder('card')
      .leftJoin('card.citizen', 'citizen')
      .select('COUNT(card.id)', 'total')
      .addSelect('COUNT(*) FILTER (WHERE card.citizen_id IS NOT NULL)', 'attachedCount')
      .addSelect('COUNT(*) FILTER (WHERE card.citizen_id IS NULL)', 'unattachedCount')
      .addSelect(
        `COUNT(*) FILTER (WHERE REGEXP_REPLACE(COALESCE(card.card_number, ''), '[^0-9]', '', 'g') LIKE '8600%' OR REGEXP_REPLACE(COALESCE(card.card_number, ''), '[^0-9]', '', 'g') LIKE '5614%')`,
        'uzcardCount',
      )
      .addSelect(
        `COUNT(*) FILTER (WHERE REGEXP_REPLACE(COALESCE(card.card_number, ''), '[^0-9]', '', 'g') LIKE '9860%')`,
        'humoCount',
      )
      .addSelect(
        `COUNT(*) FILTER (WHERE (REGEXP_REPLACE(COALESCE(card.card_number, ''), '[^0-9]', '', 'g') LIKE '4%' OR REGEXP_REPLACE(COALESCE(card.card_number, ''), '[^0-9]', '', 'g') LIKE '5%') AND REGEXP_REPLACE(COALESCE(card.card_number, ''), '[^0-9]', '', 'g') NOT LIKE '5614%')`,
        'visaMasterCount',
      );
    this.applyDistrictScope(summaryQb, allowedDistrictIds);

    const bankQb = this.cardRepo
      .createQueryBuilder('card')
      .leftJoin('card.citizen', 'citizen')
      .innerJoin('card.bank', 'bank')
      .select('bank.id', 'id')
      .addSelect('bank.name', 'name')
      .addSelect('COUNT(card.id)', 'count')
      .groupBy('bank.id')
      .addGroupBy('bank.name')
      .orderBy('COUNT(card.id)', 'DESC')
      .limit(5);
    this.applyDistrictScope(bankQb, allowedDistrictIds);

    const [rawSummary, rawBanks] = await Promise.all([
      summaryQb.getRawOne<Record<string, string | null>>(),
      bankQb.getRawMany<{ id: string; name: string | null; count: string }>(),
    ]);

    const total = Number(rawSummary?.total) || 0;
    const uzcardCount = Number(rawSummary?.uzcardCount) || 0;
    const humoCount = Number(rawSummary?.humoCount) || 0;
    const visaMasterCount = Number(rawSummary?.visaMasterCount) || 0;
    const otherSystemCount = Math.max(0, total - uzcardCount - humoCount - visaMasterCount);

    const topBanks = rawBanks.map((row) => {
      const count = Number(row.count) || 0;
      return {
        id: row.id,
        name: row.name || 'Noma‘lum bank',
        count,
        percent: total > 0 ? Math.round((count / total) * 100) : 0,
      };
    });

    return {
      total,
      attachedCount: Number(rawSummary?.attachedCount) || 0,
      unattachedCount: Number(rawSummary?.unattachedCount) || 0,
      uzcardCount,
      humoCount,
      visaMasterCount,
      otherSystemCount,
      topBanks,
    };
  }
}

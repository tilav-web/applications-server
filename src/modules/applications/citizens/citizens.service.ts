import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Response } from 'express';
import { In, Repository } from 'typeorm';

import { assertNoDependencies } from '../../../common/database/dependency-guard.util';
import { Role } from '../../../common/enums/role.enum';
import type { PaginatedResult } from '../../../common/interfaces/pagination.interface';
import type { JwtAccessPayload } from '../../../common/types/jwt-payload.interface';
import { getAllowedDistrictIds } from '../../../common/utils/district-scope.util';
import {
  buildDualScriptLikeParam,
  normalizeForDualScriptSearch,
  pickNameBirthMatch,
  splitNormalizedNameTokens,
  sqlDualScriptLike,
  sqlDualScriptTokensLike,
} from '../../../common/utils/dual-script-search.util';
import { formatUzbekName } from '../../../common/utils/name-formatter.util';
import {
  escapeLikePattern,
  isPgUniqueViolation,
  normalizeCitizenFullName,
  normalizePassport,
  normalizePinfl,
  normalizeUzPhone,
} from '../../../common/utils/normalization.util';
import { IntelligenceSyncService } from '../../intelligence/intelligence-sync.service';
import { User } from '../../users/user.entity';
import { Citizen } from './citizen.entity';
import type { CreateCitizenDto } from './dto/create-citizen.dto';
import type { UpdateCitizenDto } from './dto/update-citizen.dto';
import { CitizensExcelService } from './export/citizens-excel.service';

@Injectable()
export class CitizensService {
  constructor(
    @InjectRepository(Citizen)
    private readonly citizenRepo: Repository<Citizen>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly excelService: CitizensExcelService,
    private readonly intelligenceSync: IntelligenceSyncService,
  ) {}

  async create(dto: CreateCitizenDto, currentUser?: JwtAccessPayload): Promise<Citizen> {
    if (currentUser?.role === Role.BOSS || currentUser?.role === Role.USER) {
      throw new ForbiddenException("Ushbu foydalanuvchi hisobi faqat ko'rish rejimida ishlaydi");
    }
    const cleanPassport = normalizePassport(dto.passport);
    const cleanPinfl = normalizePinfl(dto.pinfl);
    const cleanPhone = normalizeUzPhone(dto.phone_number);
    const rawFullName = normalizeCitizenFullName(dto);
    const formattedFullName = rawFullName ? formatUzbekName(rawFullName) : null;

    const findExisting = async (): Promise<Citizen | null> => {
      const byPassport = cleanPassport
        ? await this.citizenRepo.findOne({ where: { passport: cleanPassport } })
        : null;
      const byPinfl = cleanPinfl
        ? await this.citizenRepo.findOne({ where: { pinfl: cleanPinfl } })
        : null;

      if (byPassport && byPinfl && byPassport.id !== byPinfl.id) {
        throw new ConflictException(
          'Kiritilgan pasport va JSHSHIR ikki xil fuqaroga tegishli. Maʼlumotlarni tekshiring',
        );
      }
      if (byPassport) {
        if (cleanPinfl && byPassport.pinfl && byPassport.pinfl !== cleanPinfl) {
          throw new ConflictException(
            'Ushbu pasport egasiga boshqa JSHSHIR biriktirilgan. Maʼlumotlarni tekshiring',
          );
        }
        return byPassport;
      }
      if (byPinfl) {
        if (cleanPassport && byPinfl.passport && byPinfl.passport !== cleanPassport) {
          throw new ConflictException(
            'Ushbu JSHSHIR egasiga boshqa pasport biriktirilgan. Maʼlumotlarni tekshiring',
          );
        }
        return byPinfl;
      }
      if (cleanPhone && cleanPhone.length >= 7 && formattedFullName) {
        const targetNorm = normalizeForDualScriptSearch(formattedFullName);
        const samePhone =
          typeof this.citizenRepo.find === 'function'
            ? await this.citizenRepo.find({ where: { phone_number: cleanPhone } })
            : [];
        const matched = samePhone.find(
          (c) => c.full_name && normalizeForDualScriptSearch(c.full_name) === targetNorm,
        );
        if (matched) return matched;
        const exact = await this.citizenRepo.findOne({
          where: {
            phone_number: cleanPhone,
            full_name: formattedFullName,
          },
        });
        if (exact) return exact;
      }
      // Faqat ism bo'yicha avto-moslashtirish: tug'ilgan sana ikkala tomonda bor va teng bo'lsa,
      // bir nechta bir xil nomzod bo'lsa eng eskisi tanlanadi.
      if (
        formattedFullName &&
        splitNormalizedNameTokens(formattedFullName).length >= 3 &&
        dto.birth_date
      ) {
        const nameCond = sqlDualScriptTokensLike('c.full_name', 'nameTok', formattedFullName);
        if (nameCond && typeof this.citizenRepo.createQueryBuilder === 'function') {
          const byNameQb = this.citizenRepo
            .createQueryBuilder('c')
            .where(nameCond.sql, nameCond.params)
            .andWhere('c.birth_date = :bDate', { bDate: dto.birth_date });
          if (dto.district_id) {
            byNameQb.andWhere('(c.district_id = :dId OR c.district_id IS NULL)', {
              dId: dto.district_id,
            });
          }
          const nameCandidates = await byNameQb.orderBy('c.created_at', 'ASC').take(20).getMany();
          const byName = pickNameBirthMatch(nameCandidates, formattedFullName, {
            passport: cleanPassport,
            pinfl: cleanPinfl,
          });
          if (
            byName &&
            (!cleanPassport || !byName.passport || byName.passport === cleanPassport) &&
            (!cleanPinfl || !byName.pinfl || byName.pinfl === cleanPinfl)
          ) {
            return byName;
          }
        }
      }
      return null;
    };

    const existingBefore = await findExisting();
    if (existingBefore) return existingBefore;

    const {
      first_name: _firstName,
      last_name: _lastName,
      middle_name: _middleName,
      ...restDto
    } = dto;

    const citizen = this.citizenRepo.create({
      ...restDto,
      full_name: formattedFullName,
      passport: cleanPassport,
      pinfl: cleanPinfl,
      phone_number: cleanPhone,
    });
    let saved: Citizen;
    try {
      saved = await this.citizenRepo.save(citizen);
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        const raceExisting = await findExisting();
        if (raceExisting) return raceExisting;
      }
      throw err;
    }
    await this.intelligenceSync.syncCitizenEntity(saved);
    return saved;
  }

  private buildCitizensFilterQuery(
    search?: string,
    filters?: {
      fullName?: string;
      firstName?: string;
      lastName?: string;
      middleName?: string;
      passport?: string;
      phoneNumber?: string;
      cardNumber?: string;
      pinfl?: string;
      gender?: string;
      birthDate?: string;
      districtId?: string;
    },
  ) {
    const qb = this.citizenRepo.createQueryBuilder('citizen').orderBy('citizen.created_at', 'DESC');

    if (search?.trim()) {
      const q = `%${escapeLikePattern(search.trim())}%`;
      const qNorm = buildDualScriptLikeParam(search.trim());
      // So'z tartibidan mustaqil ism qidiruvi: "Familiya Ism" == "Ism Familiya"
      const tokens = sqlDualScriptTokensLike('citizen.full_name', 'qTok', search.trim());
      const nameExpr = tokens
        ? `(citizen.full_name ILIKE :q OR ${sqlDualScriptLike('citizen.full_name', 'qNorm')} OR ${tokens.sql})`
        : `(citizen.full_name ILIKE :q OR ${sqlDualScriptLike('citizen.full_name', 'qNorm')})`;
      qb.andWhere(
        `(${nameExpr} OR citizen.passport ILIKE :q OR citizen.pinfl ILIKE :q OR citizen.phone_number ILIKE :q)`,
        { q, qNorm, ...(tokens?.params ?? {}) },
      );
    }

    if (filters?.fullName?.trim()) {
      const tokens = sqlDualScriptTokensLike('citizen.full_name', 'fullNameTok', filters.fullName);
      qb.andWhere(
        `(citizen.full_name ILIKE :fullName OR ${sqlDualScriptLike('citizen.full_name', 'fullNameNorm')}${tokens ? ` OR ${tokens.sql}` : ''})`,
        {
          fullName: `%${escapeLikePattern(filters.fullName.trim())}%`,
          fullNameNorm: buildDualScriptLikeParam(filters.fullName.trim()),
          ...(tokens?.params ?? {}),
        },
      );
    }
    if (filters?.firstName?.trim()) {
      qb.andWhere(
        `(citizen.full_name ILIKE :firstName OR ${sqlDualScriptLike('citizen.full_name', 'firstNameNorm')})`,
        {
          firstName: `%${escapeLikePattern(filters.firstName.trim())}%`,
          firstNameNorm: buildDualScriptLikeParam(filters.firstName.trim()),
        },
      );
    }
    if (filters?.lastName?.trim()) {
      qb.andWhere(
        `(citizen.full_name ILIKE :lastName OR ${sqlDualScriptLike('citizen.full_name', 'lastNameNorm')})`,
        {
          lastName: `%${escapeLikePattern(filters.lastName.trim())}%`,
          lastNameNorm: buildDualScriptLikeParam(filters.lastName.trim()),
        },
      );
    }
    if (filters?.middleName?.trim()) {
      qb.andWhere(
        `(citizen.full_name ILIKE :middleName OR ${sqlDualScriptLike('citizen.full_name', 'middleNameNorm')})`,
        {
          middleName: `%${escapeLikePattern(filters.middleName.trim())}%`,
          middleNameNorm: buildDualScriptLikeParam(filters.middleName.trim()),
        },
      );
    }
    if (filters?.passport?.trim()) {
      qb.andWhere('citizen.passport ILIKE :passport', {
        passport: `%${escapeLikePattern(filters.passport.trim())}%`,
      });
    }
    if (filters?.pinfl?.trim()) {
      qb.andWhere('citizen.pinfl ILIKE :pinfl', {
        pinfl: `%${escapeLikePattern(filters.pinfl.trim())}%`,
      });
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
        )`,
        { phoneQ },
      );
    }
    if (filters?.cardNumber?.trim()) {
      const cleanedCard = filters.cardNumber.replace(/\D/g, '') || filters.cardNumber.trim();
      const cardQ = `%${escapeLikePattern(cleanedCard)}%`;
      qb.andWhere(
        `EXISTS (
          SELECT 1 FROM cards c
          WHERE c.citizen_id = citizen.id AND (c.card_number ILIKE :cardQ OR c.masked_number ILIKE :cardQ)
        )`,
        { cardQ },
      );
    }
    if (filters?.gender?.trim()) {
      qb.andWhere('citizen.gender = :gender', { gender: filters.gender.trim() });
    }
    if (filters?.birthDate?.trim()) {
      qb.andWhere('citizen.birth_date = :birthDate', { birthDate: filters.birthDate.trim() });
    }
    if (filters?.districtId?.trim()) {
      qb.andWhere('citizen.district_id = :districtId', { districtId: filters.districtId.trim() });
    }

    return qb;
  }

  private applyDistrictScope(
    qb: ReturnType<Repository<Citizen>['createQueryBuilder']>,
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
          WHERE a.citizen_id = citizen.id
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
    filters?: {
      fullName?: string;
      firstName?: string;
      lastName?: string;
      middleName?: string;
      passport?: string;
      phoneNumber?: string;
      cardNumber?: string;
      pinfl?: string;
      gender?: string;
      birthDate?: string;
      districtId?: string;
    },
    currentUser?: JwtAccessPayload,
  ): Promise<PaginatedResult<Citizen>> {
    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    const safePage = Math.max(1, page);
    const safeLimit = Math.max(1, limit);
    const take = safeLimit;
    const skip = (safePage - 1) * safeLimit;

    const qb = this.buildCitizensFilterQuery(search, filters);
    this.applyDistrictScope(qb, allowedDistrictIds);
    const [matched, total] = await qb
      .select(['citizen.id', 'citizen.created_at'])
      .skip(skip)
      .take(take)
      .getManyAndCount();

    const ids = matched.map((c) => c.id);
    let items: Citizen[] = [];
    if (ids.length > 0) {
      // AGENTS.md §2E.1: 4-tomonlama OneToMany Cartesian join va katta nested massivlarsiz (cards[]/applications[]) yengil ro'yxat
      items = await this.citizenRepo.find({
        where: { id: In(ids) },
        select: {
          id: true,
          full_name: true,
          passport: true,
          pinfl: true,
          phone_number: true,
          birth_date: true,
          gender: true,
          address: true,
          district_id: true,
          neighborhood_id: true,
          occupation_category_id: true,
          occupation_id: true,
          workplace_id: true,
          work_position: true,
          created_at: true,
          updated_at: true,
        },
        relations: {
          workplace: true,
          district: true,
          neighborhood: true,
          occupation_category: true,
          occupation: true,
        },
      });
      const orderMap = new Map(ids.map((id, idx) => [id, idx]));
      items.sort((a, b) => (orderMap.get(a.id) ?? 0) - (orderMap.get(b.id) ?? 0));

      const cardsCountMap = new Map<string, number>();
      const phonesCountMap = new Map<string, number>();
      const appsCountMap = new Map<string, number>();

      if (typeof this.citizenRepo.manager?.query === 'function') {
        const [cardRows, phoneRows, appRows] = await Promise.all([
          this.citizenRepo.manager.query<Array<{ citizen_id: string; cnt: string }>>(
            `SELECT citizen_id, COUNT(*)::text AS cnt FROM cards WHERE citizen_id = ANY($1::uuid[]) GROUP BY citizen_id`,
            [ids],
          ),
          this.citizenRepo.manager.query<Array<{ citizen_id: string; cnt: string }>>(
            `SELECT citizen_id, COUNT(*)::text AS cnt FROM phones WHERE citizen_id = ANY($1::uuid[]) GROUP BY citizen_id`,
            [ids],
          ),
          allowedDistrictIds === null
            ? this.citizenRepo.manager.query<Array<{ citizen_id: string; cnt: string }>>(
                `SELECT citizen_id, COUNT(*)::text AS cnt FROM applications WHERE is_deleted = false AND citizen_id = ANY($1::uuid[]) GROUP BY citizen_id`,
                [ids],
              )
            : allowedDistrictIds.length > 0
              ? this.citizenRepo.manager.query<Array<{ citizen_id: string; cnt: string }>>(
                  `SELECT citizen_id, COUNT(*)::text AS cnt FROM applications WHERE is_deleted = false AND citizen_id = ANY($1::uuid[]) AND district_id = ANY($2::uuid[]) GROUP BY citizen_id`,
                  [ids, allowedDistrictIds],
                )
              : Promise.resolve([]),
        ]);

        for (const r of cardRows || []) cardsCountMap.set(r.citizen_id, Number(r.cnt) || 0);
        for (const r of phoneRows || []) phonesCountMap.set(r.citizen_id, Number(r.cnt) || 0);
        for (const r of appRows || []) appsCountMap.set(r.citizen_id, Number(r.cnt) || 0);
      }

      for (const item of items) {
        const enriched = item as Citizen & {
          cards_count?: number;
          phones_count?: number;
          applications_count?: number;
        };
        enriched.cards_count = cardsCountMap.get(item.id) ?? 0;
        enriched.phones_count = phonesCountMap.get(item.id) ?? 0;
        enriched.applications_count = appsCountMap.get(item.id) ?? 0;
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

  async findOne(id: string, currentUser?: JwtAccessPayload): Promise<Citizen> {
    const citizen = await this.citizenRepo.findOne({
      where: { id },
      relations: {
        cards: true,
        phones: true,
        digital_identifiers: true,
        applications: true,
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
    });

    if (!citizen) {
      throw new NotFoundException(`Fuqaro (ID: ${id}) topilmadi`);
    }

    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    if (allowedDistrictIds !== null) {
      const inOwnDistrict =
        Boolean(citizen.district_id && allowedDistrictIds.includes(citizen.district_id)) ||
        (citizen.applications || []).some(
          (a) => !a.is_deleted && a.district_id && allowedDistrictIds.includes(a.district_id),
        );
      if (!inOwnDistrict) {
        throw new ForbiddenException(
          "Siz faqat o'zingizga biriktirilgan tuman(lar) fuqarolarini ko'rishingiz mumkin",
        );
      }
    }
    citizen.applications = (citizen.applications || []).filter(
      (a) =>
        !a.is_deleted &&
        (allowedDistrictIds === null ||
          (Boolean(a.district_id) && allowedDistrictIds.includes(a.district_id!))),
    );

    return citizen;
  }

  async update(
    id: string,
    dto: UpdateCitizenDto,
    currentUser?: JwtAccessPayload,
  ): Promise<Citizen> {
    if (currentUser?.role === Role.BOSS || currentUser?.role === Role.USER) {
      throw new ForbiddenException("Ushbu foydalanuvchi hisobi faqat ko'rish rejimida ishlaydi");
    }
    const citizen = await this.findOne(id, currentUser);
    const {
      first_name: legacyFirstName,
      last_name: legacyLastName,
      middle_name: legacyMiddleName,
      ...restDto
    } = dto;
    const updatedData: Partial<Citizen> = { ...restDto };
    if (
      dto.full_name !== undefined ||
      legacyFirstName !== undefined ||
      legacyLastName !== undefined ||
      legacyMiddleName !== undefined
    ) {
      const mergedName = normalizeCitizenFullName({
        full_name: dto.full_name,
        last_name: legacyLastName,
        first_name: legacyFirstName,
        middle_name: legacyMiddleName,
      });
      updatedData.full_name = mergedName ? formatUzbekName(mergedName) : null;
    }
    if (dto.passport !== undefined) {
      const normalizedPassport = normalizePassport(dto.passport);
      if (normalizedPassport) {
        const duplicate = await this.citizenRepo.findOne({
          where: { passport: normalizedPassport },
        });
        if (duplicate && duplicate.id !== id) {
          throw new ConflictException(
            `"${normalizedPassport}" pasport raqamli fuqaro bazada allaqachon mavjud`,
          );
        }
      }
      updatedData.passport = normalizedPassport;
    }
    if (dto.pinfl !== undefined) {
      const normalizedPinfl = normalizePinfl(dto.pinfl);
      if (normalizedPinfl) {
        const duplicate = await this.citizenRepo.findOne({
          where: { pinfl: normalizedPinfl },
        });
        if (duplicate && duplicate.id !== id) {
          throw new ConflictException(
            `"${normalizedPinfl}" JSHSHIR raqamli fuqaro bazada allaqachon mavjud`,
          );
        }
      }
      updatedData.pinfl = normalizedPinfl;
    }
    if (dto.phone_number !== undefined) {
      updatedData.phone_number = normalizeUzPhone(dto.phone_number);
    }
    // Stale loaded relation ob'ektlarini tozalash (TypeORM FK yangilanishini bosib ketmasligi uchun)
    if (dto.district_id !== undefined)
      delete (citizen as unknown as Record<string, unknown>).district;
    if (dto.neighborhood_id !== undefined)
      delete (citizen as unknown as Record<string, unknown>).neighborhood;
    if (dto.occupation_category_id !== undefined)
      delete (citizen as unknown as Record<string, unknown>).occupation_category;
    if (dto.occupation_id !== undefined)
      delete (citizen as unknown as Record<string, unknown>).occupation;
    if (dto.workplace_id !== undefined)
      delete (citizen as unknown as Record<string, unknown>).workplace;
    delete (citizen as unknown as Record<string, unknown>).cards;
    delete (citizen as unknown as Record<string, unknown>).phones;
    delete (citizen as unknown as Record<string, unknown>).digital_identifiers;
    delete (citizen as unknown as Record<string, unknown>).applications;

    Object.assign(citizen, updatedData);
    let saved: Citizen;
    try {
      saved = await this.citizenRepo.save(citizen);
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new ConflictException(
          'Kiritilgan pasport yoki JSHSHIR boshqa fuqaroga biriktirilgan',
        );
      }
      throw err;
    }
    await this.intelligenceSync.syncCitizenEntity(saved);
    if (dto.phone_number !== undefined) {
      await this.intelligenceSync.syncApplicationsByCitizenId(saved.id);
    }
    const reloaded = await this.findOne(id);
    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    reloaded.applications = (reloaded.applications || []).filter(
      (a) =>
        !a.is_deleted &&
        (allowedDistrictIds === null ||
          (Boolean(a.district_id) && allowedDistrictIds.includes(a.district_id!))),
    );
    return reloaded;
  }

  async remove(id: string): Promise<{ success: boolean; message: string }> {
    const citizen = await this.findOne(id);
    const fullName = citizen.full_name?.trim() || 'Fuqaro';
    await assertNoDependencies(this.citizenRepo.manager, `«${fullName}»`, citizen.id, [
      {
        table: 'applications',
        column: 'citizen_id',
        label: 'ariza',
        extraWhere: 'is_deleted = false',
      },
      { table: 'cards', column: 'citizen_id', label: 'plastik karta' },
      {
        table: 'detected_crime_suspects',
        column: 'citizen_id',
        label: 'aniqlangan jinoyat',
        extraWhere:
          'EXISTS (SELECT 1 FROM detected_crimes dc WHERE dc.id = detected_crime_id AND dc.is_deleted = false)',
      },
      {
        table: 'application_custom_fields',
        column: 'citizen_id',
        label: "ariza qo'shimcha maydoni",
        extraWhere:
          'application_id IS NULL OR EXISTS (SELECT 1 FROM applications a WHERE a.id = application_id AND a.is_deleted = false)',
      },
      {
        table: 'transfer_custom_fields',
        column: 'citizen_id',
        label: "o'tkazma qo'shimcha maydoni",
        extraWhere:
          'transfer_id IS NULL OR NOT EXISTS (SELECT 1 FROM transfers tr INNER JOIN applications a ON (a.id = tr.application_id OR a.transfer_id = tr.id) WHERE tr.id = transfer_id AND a.is_deleted = true)',
      },
    ]);
    await this.citizenRepo.manager.query(
      `DELETE FROM "detected_crime_suspects"
       WHERE "citizen_id" = $1
         AND EXISTS (SELECT 1 FROM "detected_crimes" dc WHERE dc."id" = "detected_crime_id" AND dc."is_deleted" = true)`,
      [citizen.id],
    );
    await this.citizenRepo.manager.query(
      `DELETE FROM "entity_application_links"
       WHERE "citizen_id" = $1
         AND "card_id" IS NULL
         AND "phone_id" IS NULL
         AND "identifier_id" IS NULL`,
      [citizen.id],
    );
    await this.citizenRepo.remove(citizen);
    return { success: true, message: "Fuqaro muvaffaqiyatli o'chirildi" };
  }

  async exportToExcel(
    search?: string,
    filters?: {
      fullName?: string;
      firstName?: string;
      lastName?: string;
      middleName?: string;
      passport?: string;
      phoneNumber?: string;
      cardNumber?: string;
      pinfl?: string;
      gender?: string;
      birthDate?: string;
      districtId?: string;
    },
    res?: Response,
    currentUser?: JwtAccessPayload,
  ): Promise<void> {
    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    const qb = this.buildCitizensFilterQuery(search, filters);
    this.applyDistrictScope(qb, allowedDistrictIds);
    const matched = await qb.select(['citizen.id', 'citizen.created_at']).take(10000).getMany();
    const ids = matched.map((c) => c.id);
    const items =
      ids.length > 0
        ? await this.citizenRepo.find({
            where: { id: In(ids) },
            relations: {
              cards: { bank: true },
              applications: true,
              district: true,
              neighborhood: true,
              occupation_category: true,
              occupation: true,
              workplace: true,
              phones: true,
            },
            order: { created_at: 'DESC' },
          })
        : [];

    for (const item of items) {
      item.applications = (item.applications || []).filter(
        (a) =>
          !a.is_deleted &&
          (allowedDistrictIds === null ||
            (Boolean(a.district_id) && allowedDistrictIds.includes(a.district_id!))),
      );
    }

    const workbook = await this.excelService.generateWorkbook(items);
    const dateStr = new Date().toISOString().slice(0, 10);
    const fileName = `Fuqarolar_Bazasi_${dateStr}.xlsx`;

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
    maleCount: number;
    femaleCount: number;
    withPhoneCount: number;
    withPassportCount: number;
    withCardsCount: number;
    topDistricts: Array<{ id: string; name: string; count: number; percent: number }>;
  }> {
    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);

    const summaryQb = this.citizenRepo
      .createQueryBuilder('citizen')
      .select('COUNT(citizen.id)', 'total')
      .addSelect(
        `COUNT(*) FILTER (WHERE LOWER(COALESCE(citizen.gender, '')) = 'male')`,
        'maleCount',
      )
      .addSelect(
        `COUNT(*) FILTER (WHERE LOWER(COALESCE(citizen.gender, '')) = 'female')`,
        'femaleCount',
      )
      .addSelect(
        `COUNT(*) FILTER (WHERE citizen.phone_number IS NOT NULL AND TRIM(citizen.phone_number) <> '')`,
        'withPhoneCount',
      )
      .addSelect(
        `COUNT(*) FILTER (WHERE citizen.passport IS NOT NULL AND TRIM(citizen.passport) <> '')`,
        'withPassportCount',
      )
      .addSelect(
        `COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM cards c WHERE c.citizen_id = citizen.id))`,
        'withCardsCount',
      );
    this.applyDistrictScope(summaryQb, allowedDistrictIds);

    const distQb = this.citizenRepo
      .createQueryBuilder('citizen')
      .innerJoin('citizen.district', 'district')
      .select('district.id', 'id')
      .addSelect('district.name', 'name')
      .addSelect('COUNT(citizen.id)', 'count')
      .groupBy('district.id')
      .addGroupBy('district.name')
      .orderBy('COUNT(citizen.id)', 'DESC')
      .limit(5);
    this.applyDistrictScope(distQb, allowedDistrictIds);

    const [rawSummary, rawDistricts] = await Promise.all([
      summaryQb.getRawOne<Record<string, string | null>>(),
      distQb.getRawMany<{ id: string; name: string | null; count: string }>(),
    ]);

    const total = Number(rawSummary?.total) || 0;
    const topDistricts = rawDistricts.map((row) => {
      const count = Number(row.count) || 0;
      return {
        id: row.id,
        name: row.name || 'Noma‘lum tuman',
        count,
        percent: total > 0 ? Math.round((count / total) * 100) : 0,
      };
    });

    return {
      total,
      maleCount: Number(rawSummary?.maleCount) || 0,
      femaleCount: Number(rawSummary?.femaleCount) || 0,
      withPhoneCount: Number(rawSummary?.withPhoneCount) || 0,
      withPassportCount: Number(rawSummary?.withPassportCount) || 0,
      withCardsCount: Number(rawSummary?.withCardsCount) || 0,
      topDistricts,
    };
  }
}

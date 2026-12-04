import { BadRequestException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { FindOptionsWhere, ILike, Repository } from 'typeorm';

import { assertNoDependencies } from '../../../common/database/dependency-guard.util';
import type { PaginatedResult } from '../../../common/interfaces/pagination.interface';
import { formatTitleCase } from '../../../common/utils/name-formatter.util';
import {
  escapeLikePattern,
  getApostropheVariants,
  isPgUniqueViolation,
  normalizeApostrophes,
} from '../../../common/utils/normalization.util';
import { cyrillicToLatinNormalized } from '../../../common/utils/uzbek-latin.util';
import { Crime, type CrimeScope } from './crime.entity';
import type { CreateCrimeDto } from './dto/create-crime.dto';
import type { UpdateCrimeDto } from './dto/update-crime.dto';

const DEFAULT_CRIMES = ['Firibgarlik', "O'g'rilik", 'Boshqa'];

@Injectable()
export class CrimesService implements OnModuleInit {
  constructor(
    @InjectRepository(Crime)
    private readonly crimeRepo: Repository<Crime>,
  ) {}

  async onModuleInit() {
    const count = await this.crimeRepo.count({ where: { scope: 'APPLICATION' } });
    if (count > 0) return;

    for (let i = 0; i < DEFAULT_CRIMES.length; i++) {
      const name = DEFAULT_CRIMES[i];
      const existing = await this.crimeRepo.findOne({
        where: [
          { article: ILike(name), scope: 'APPLICATION' },
          { title: ILike(name), scope: 'APPLICATION' },
        ],
      });
      if (!existing) {
        await this.crimeRepo.save(
          this.crimeRepo.create({
            article: name,
            title: name,
            sort_order: i + 1,
            scope: 'APPLICATION',
          }),
        );
      }
    }
  }

  async create(dto: CreateCrimeDto): Promise<Crime> {
    const article = dto.article
      ? formatTitleCase(normalizeApostrophes(cyrillicToLatinNormalized(dto.article)).trim())
      : '';
    if (!article) throw new BadRequestException('Jinoyat moddasi kiritilishi shart');
    const scope: CrimeScope = dto.scope === 'CRIMINAL_CODE' ? 'CRIMINAL_CODE' : 'APPLICATION';
    const variants = getApostropheVariants(article);
    const findExisting = () =>
      this.crimeRepo.findOne({
        where: variants.map((v) => ({ article: ILike(escapeLikePattern(v)), scope })),
      });
    const existing = await findExisting();
    if (existing) return existing;

    const crime = this.crimeRepo.create({
      ...dto,
      article,
      title: dto.title
        ? formatTitleCase(normalizeApostrophes(cyrillicToLatinNormalized(dto.title)).trim())
        : article,
      sort_order:
        dto.sort_order !== undefined && dto.sort_order !== null ? Number(dto.sort_order) : 0,
      scope,
    });
    try {
      return await this.crimeRepo.save(crime);
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        const raceExisting = await findExisting();
        if (raceExisting) return raceExisting;
      }
      throw err;
    }
  }

  async findAll(
    page = 1,
    limit = 50,
    search?: string,
    scope?: string,
  ): Promise<PaginatedResult<Crime>> {
    const take = limit;
    const skip = (page - 1) * limit;

    const normalizedScope = scope?.trim().toUpperCase();
    const scopeFilter: CrimeScope | null =
      normalizedScope === 'ALL'
        ? null
        : normalizedScope === 'CRIMINAL_CODE'
          ? 'CRIMINAL_CODE'
          : 'APPLICATION';

    let where: FindOptionsWhere<Crime> | FindOptionsWhere<Crime>[] = scopeFilter
      ? { scope: scopeFilter }
      : {};
    if (search && search.trim()) {
      const latinSearch = normalizeApostrophes(cyrillicToLatinNormalized(search.trim()));
      const q = `%${escapeLikePattern(latinSearch)}%`;
      const base = scopeFilter ? { scope: scopeFilter } : {};
      where = [
        { ...base, article: ILike(q) },
        { ...base, title: ILike(q) },
        { ...base, category: ILike(q) },
      ];
    }

    const [items, total] = await this.crimeRepo.findAndCount({
      where,
      order: { sort_order: 'ASC', article: 'ASC' },
      skip,
      take,
    });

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

  async findOne(id: string): Promise<Crime> {
    const crime = await this.crimeRepo.findOne({
      where: { id },
      relations: { applications: true },
    });

    if (!crime) {
      throw new NotFoundException(`Jinoyat moddasi (ID: ${id}) topilmadi`);
    }

    return crime;
  }

  async update(id: string, dto: UpdateCrimeDto): Promise<Crime> {
    const crime = await this.findOne(id);
    const updatedData: Partial<Crime> = { ...dto };
    const nextScope: CrimeScope = dto.scope || crime.scope || 'APPLICATION';
    if (dto.article !== undefined) {
      const nextArticle = dto.article
        ? formatTitleCase(normalizeApostrophes(cyrillicToLatinNormalized(dto.article)).trim())
        : '';
      if (!nextArticle) throw new BadRequestException("Jinoyat moddasi bo'sh bo'lishi mumkin emas");
      const variants = getApostropheVariants(nextArticle);
      const existing = await this.crimeRepo.findOne({
        where: variants.map((v) => ({ article: ILike(escapeLikePattern(v)), scope: nextScope })),
      });
      if (existing && existing.id !== id) {
        throw new BadRequestException(`"${nextArticle}" jinoyat moddasi allaqachon mavjud`);
      }
      updatedData.article = nextArticle;
    }
    if (dto.title !== undefined) {
      updatedData.title = dto.title
        ? formatTitleCase(normalizeApostrophes(cyrillicToLatinNormalized(dto.title)).trim())
        : updatedData.article || crime.article;
    }
    Object.assign(crime, updatedData);
    return this.crimeRepo.save(crime);
  }

  async remove(id: string): Promise<{ success: boolean; message: string }> {
    const crime = await this.findOne(id);
    await assertNoDependencies(
      this.crimeRepo.manager,
      `«${crime.article}» jinoyat moddasi`,
      crime.id,
      [
        {
          table: 'applications',
          column: 'crime_id',
          label: 'ariza',
          extraWhere: 'is_deleted = false',
        },
        {
          table: 'detected_crimes',
          column: 'crime_id',
          label: 'aniqlangan jinoyat',
          extraWhere: 'is_deleted = false',
        },
        {
          table: 'application_custom_fields',
          column: 'crime_id',
          label: "ariza qo'shimcha maydoni",
          extraWhere:
            'application_id IS NULL OR EXISTS (SELECT 1 FROM applications a WHERE a.id = application_id AND a.is_deleted = false)',
        },
        {
          table: 'crime_method_crimes',
          column: 'crime_id',
          label: "jinoyat sodir etish usuli bog'lamasi",
        },
      ],
    );
    await this.crimeRepo.remove(crime);
    return {
      success: true,
      message: "Jinoyat moddasi muvaffaqiyatli o'chirildi",
    };
  }
}

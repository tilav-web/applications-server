import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { type EntityManager, ILike, Repository } from 'typeorm';

import { assertNoDependencies } from '../../common/database/dependency-guard.util';
import {
  buildDualScriptLikeParam,
  normalizeForDualScriptSearch,
  sqlDualScriptLike,
} from '../../common/utils/dual-script-search.util';
import {
  escapeLikePattern,
  getApostropheVariants,
  isPgUniqueViolation,
  normalizeApostrophes,
} from '../../common/utils/normalization.util';
import { cyrillicToLatinNormalized } from '../../common/utils/uzbek-latin.util';
import { InvestigatingOrgan } from './entities/investigating-organ.entity';

@Injectable()
export class InvestigatingOrgansService {
  constructor(
    @InjectRepository(InvestigatingOrgan)
    private readonly repo: Repository<InvestigatingOrgan>,
  ) {}

  normalizeOrganName(raw: string): string {
    return normalizeApostrophes(cyrillicToLatinNormalized(raw || ''))
      .replace(/\s+/g, ' ')
      .trim();
  }

  async findAll(params?: {
    search?: string;
    district_id?: string;
    include_inactive?: boolean;
  }): Promise<InvestigatingOrgan[]> {
    const qb = this.repo
      .createQueryBuilder('io')
      .leftJoinAndSelect('io.district', 'district')
      .orderBy('io.name', 'ASC');

    if (!params?.include_inactive) {
      qb.andWhere('io.is_active = true');
    }
    if (params?.district_id) {
      qb.andWhere('io.district_id = :dId', { dId: params.district_id });
    }
    if (params?.search?.trim()) {
      const clean = this.normalizeOrganName(params.search);
      const q = `%${escapeLikePattern(clean)}%`;
      const hasDual = normalizeForDualScriptSearch(params.search.trim()).length > 0;
      const qDual = buildDualScriptLikeParam(params.search.trim());
      qb.andWhere(
        `(io.name ILIKE :q OR io.short_name ILIKE :q${
          hasDual
            ? ` OR ${sqlDualScriptLike('io.name', 'qDual')} OR ${sqlDualScriptLike('io.short_name', 'qDual')}`
            : ''
        })`,
        { q, qDual },
      );
    }
    return qb.getMany();
  }

  async findOne(id: string): Promise<InvestigatingOrgan> {
    const item = await this.repo.findOne({
      where: { id },
      relations: { district: true },
    });
    if (!item) throw new NotFoundException('Tergov organi topilmadi');
    return item;
  }

  /**
   * AGENTS.md qoidasi: Agar tergov organi bazada bor bo'lsa mavjud yozuvni qaytaradi,
   * yo'q bo'lsa 1 marta yaratib qaytaradi (dublikat yaratilmaydi).
   */
  async findOrCreate(
    data: {
      name: string;
      short_name?: string | null;
      district_id?: string | null;
      is_active?: boolean;
    },
    manager?: EntityManager,
  ): Promise<InvestigatingOrgan> {
    const txRepo = manager ? manager.getRepository(InvestigatingOrgan) : this.repo;
    const cleanName = this.normalizeOrganName(data.name);
    if (!cleanName) throw new BadRequestException('Tergov organi nomi kiritilishi shart');

    const variants = getApostropheVariants(cleanName);
    const findExisting = () =>
      txRepo.findOne({
        where: variants.map((v) => ({ name: ILike(escapeLikePattern(v)) })),
        relations: { district: true },
      });

    const existing = await findExisting();
    if (existing) {
      let changed = false;
      if (!existing.district_id && data.district_id) {
        existing.district_id = data.district_id;
        changed = true;
      }
      if (!existing.short_name && data.short_name?.trim()) {
        existing.short_name = this.normalizeOrganName(data.short_name);
        changed = true;
      }
      if (!existing.is_active && data.is_active === true) {
        existing.is_active = true;
        changed = true;
      }
      if (changed) {
        await txRepo.save(existing);
      }
      return existing;
    }

    const entity = txRepo.create({
      name: cleanName,
      short_name: data.short_name?.trim() ? this.normalizeOrganName(data.short_name) : null,
      district_id: data.district_id || null,
      is_active: data.is_active ?? true,
    });

    try {
      const saved = await txRepo.save(entity);
      return (
        (await txRepo.findOne({ where: { id: saved.id }, relations: { district: true } })) || saved
      );
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        const raceExisting = await findExisting();
        if (raceExisting) return raceExisting;
      }
      throw err;
    }
  }

  async create(dto: {
    name: string;
    short_name?: string | null;
    district_id?: string | null;
    is_active?: boolean;
  }): Promise<InvestigatingOrgan> {
    return this.findOrCreate(dto);
  }

  async update(
    id: string,
    dto: {
      name?: string;
      short_name?: string | null;
      district_id?: string | null;
      is_active?: boolean;
    },
  ): Promise<InvestigatingOrgan> {
    const item = await this.findOne(id);
    delete (item as unknown as Record<string, unknown>).district;

    if (dto.name !== undefined) {
      const cleanName = this.normalizeOrganName(dto.name);
      if (!cleanName)
        throw new BadRequestException("Tergov organi nomi bo'sh bo'lishi mumkin emas");
      const variants = getApostropheVariants(cleanName);
      const dup = await this.repo.findOne({
        where: variants.map((v) => ({ name: ILike(escapeLikePattern(v)) })),
      });
      if (dup && dup.id !== id) {
        throw new ConflictException(`«${cleanName}» tergov organi allaqachon mavjud`);
      }
      item.name = cleanName;
    }
    if (dto.short_name !== undefined) {
      item.short_name = dto.short_name?.trim() ? this.normalizeOrganName(dto.short_name) : null;
    }
    if (dto.district_id !== undefined) {
      item.district_id = dto.district_id || null;
    }
    if (dto.is_active !== undefined) {
      item.is_active = Boolean(dto.is_active);
    }

    try {
      await this.repo.save(item);
      return this.findOne(id);
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new ConflictException('Bunday nomdagi tergov organi allaqachon mavjud');
      }
      throw err;
    }
  }

  async remove(id: string): Promise<{ success: boolean; message: string }> {
    const item = await this.findOne(id);
    await assertNoDependencies(this.repo.manager, `«${item.name}» tergov organi`, item.id, [
      {
        table: 'detected_crimes',
        column: 'investigating_organ_id',
        label: 'aniqlangan jinoyat',
        extraWhere: 'is_deleted = false',
      },
      {
        table: 'investigators',
        column: 'investigating_organ_id',
        label: 'tergovchi / surishtiruvchi',
      },
    ]);
    await this.repo.remove(item);
    return { success: true, message: "Tergov organi muvaffaqiyatli o'chirildi" };
  }
}

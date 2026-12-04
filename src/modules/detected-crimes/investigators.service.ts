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
import { formatUzbekName } from '../../common/utils/name-formatter.util';
import {
  escapeLikePattern,
  getApostropheVariants,
  isPgUniqueViolation,
  normalizeApostrophes,
  normalizeUzPhone,
} from '../../common/utils/normalization.util';
import { cyrillicToLatinNormalized } from '../../common/utils/uzbek-latin.util';
import { Investigator } from './entities/investigator.entity';

const KNOWN_POSITIONS: Array<{ pattern: RegExp; canonical: string }> = [
  {
    pattern: /^o'ta\s+muhim\s+ishlar\s+bo'yicha\s+katta\s+tergovchi\b/i,
    canonical: "O'ta muhim ishlar bo'yicha katta tergovchi",
  },
  {
    pattern: /^o'ta\s+muhim\s+ishlar\s+bo'yicha\s+tergovchi\b/i,
    canonical: "O'ta muhim ishlar bo'yicha tergovchi",
  },
  {
    pattern: /^tuman\s*\/\s*shahar\s+iib\s+boshlig'i\s+o'rinbosari\b/i,
    canonical: "Tuman/shahar IIB boshlig'i o'rinbosari",
  },
  {
    pattern: /^(?:tuman|shahar)\s+iib\s+boshlig'i\s+o'rinbosari\b/i,
    canonical: "Tuman/shahar IIB boshlig'i o'rinbosari",
  },
  {
    pattern: /^iio\s+fmb\s+boshlig'i\s+o'rinbosari\b/i,
    canonical: "IIO FMB boshlig'i o'rinbosari",
  },
  {
    pattern: /^tergov\s+bo'limi\s+boshlig'i\s+o'rinbosari\b/i,
    canonical: "Tergov bo'limi boshlig'i o'rinbosari",
  },
  {
    pattern: /^tergov\s+bo'limi\s+boshlig'i\b/i,
    canonical: "Tergov bo'limi boshlig'i",
  },
  {
    pattern: /^tergov\s+bo'linmasi\s+boshlig'i\b/i,
    canonical: "Tergov bo'linmasi boshlig'i",
  },
  {
    pattern: /^bo'lim\s+boshlig'i\s+o'rinbosari\b/i,
    canonical: "Bo'lim boshlig'i o'rinbosari",
  },
  {
    pattern: /^bo'linma\s+boshlig'i\s+o'rinbosari\b/i,
    canonical: "Bo'linma boshlig'i o'rinbosari",
  },
  { pattern: /^bo'lim\s+boshlig'i\b/i, canonical: "Bo'lim boshlig'i" },
  { pattern: /^bo'linma\s+boshlig'i\b/i, canonical: "Bo'linma boshlig'i" },
  { pattern: /^tergov\s+guruhi\s+rahbari\b/i, canonical: 'Tergov guruhi rahbari' },
  { pattern: /^guruh\s+rahbari\b/i, canonical: 'Guruh rahbari' },
  { pattern: /^katta\s+tergovchi\b/i, canonical: 'Katta tergovchi' },
  { pattern: /^katta\s+surishtiruvchi\b/i, canonical: 'Katta surishtiruvchi' },
  { pattern: /^katta\s+inspektor\b/i, canonical: 'Katta inspektor' },
  { pattern: /^profilaktika\s+inspektori\b/i, canonical: 'Profilaktika inspektori' },
  { pattern: /^tezkor\s+vakil\b/i, canonical: 'Tezkor vakil' },
  { pattern: /^tergovchi\b/i, canonical: 'Tergovchi' },
  { pattern: /^surishtiruvchi\b/i, canonical: 'Surishtiruvchi' },
];

/**
 * 1-Shakl T ustunidagi «Суриштирувчи TILOVMURODOVA DINORA NUSRAT QIZI»
 * yoki «Бўлинма бошлиғи ISLOMOV FARRUXJON...» satrini lavozim va F.I.SH. ga ajratadi.
 * Agar faqat umumiy lavozim bo'lib shaxs ismi bo'lmasa (`Surishtiruvchi`), `fullName: ''` qaytaradi.
 */
export function parseInvestigatorRawLabel(raw: string): {
  fullName: string;
  position: string | null;
} {
  const latin = normalizeApostrophes(cyrillicToLatinNormalized(raw || ''))
    .replace(/\s+/g, ' ')
    .trim();
  if (!latin) {
    return { fullName: '', position: null };
  }

  for (const { pattern, canonical } of KNOWN_POSITIONS) {
    const m = pattern.exec(latin);
    if (m) {
      const rest = latin
        .slice(m[0].length)
        .replace(/^[\s:,-]+/, '')
        .trim();
      if (rest.length >= 3) {
        return {
          fullName: formatUzbekName(rest) || rest,
          position: canonical,
        };
      }
      // Faqat lavozim yozilgan (masalan "Surishtiruvchi") — soxta shaxs yaratmaymiz
      return { fullName: '', position: canonical };
    }
  }

  return {
    fullName: formatUzbekName(latin) || latin,
    position: null,
  };
}

@Injectable()
export class InvestigatorsService {
  constructor(
    @InjectRepository(Investigator)
    private readonly repo: Repository<Investigator>,
  ) {}

  async findAll(params?: {
    search?: string;
    district_id?: string;
    investigating_organ_id?: string;
    include_inactive?: boolean;
  }): Promise<Investigator[]> {
    const qb = this.repo
      .createQueryBuilder('inv')
      .leftJoinAndSelect('inv.investigating_organ', 'organ')
      .leftJoinAndSelect('inv.district', 'district')
      .orderBy('inv.full_name', 'ASC');

    if (!params?.include_inactive) {
      qb.andWhere('inv.is_active = true');
    }
    if (params?.district_id) {
      qb.andWhere('inv.district_id = :dId', { dId: params.district_id });
    }
    if (params?.investigating_organ_id) {
      qb.andWhere('inv.investigating_organ_id = :oId', { oId: params.investigating_organ_id });
    }
    if (params?.search?.trim()) {
      const clean = normalizeApostrophes(cyrillicToLatinNormalized(params.search)).trim();
      const q = `%${escapeLikePattern(clean)}%`;
      const hasDual = normalizeForDualScriptSearch(params.search.trim()).length > 0;
      const qDual = buildDualScriptLikeParam(params.search.trim());
      qb.andWhere(
        `(inv.full_name ILIKE :q OR inv.position ILIKE :q OR inv.phone_number ILIKE :q${
          hasDual
            ? ` OR ${sqlDualScriptLike('inv.full_name', 'qDual')} OR ${sqlDualScriptLike('inv.position', 'qDual')}`
            : ''
        })`,
        { q, qDual },
      );
    }
    return qb.getMany();
  }

  async findOne(id: string): Promise<Investigator> {
    const item = await this.repo.findOne({
      where: { id },
      relations: { investigating_organ: true, district: true },
    });
    if (!item) throw new NotFoundException('Tergovchi / surishtiruvchi topilmadi');
    return item;
  }

  /**
   * AGENTS.md qoidasi: F.I.SH. bo'yicha yagona tergovchi topiladi yoki 1 marta yaratiladi.
   */
  async findOrCreate(
    data: {
      full_name: string;
      position?: string | null;
      rank?: string | null;
      phone_number?: string | null;
      investigating_organ_id?: string | null;
      district_id?: string | null;
      is_active?: boolean;
    },
    manager?: EntityManager,
  ): Promise<Investigator> {
    const txRepo = manager ? manager.getRepository(Investigator) : this.repo;
    const parsed = parseInvestigatorRawLabel(data.full_name);
    const cleanFullName = parsed.fullName;
    if (!cleanFullName) {
      throw new BadRequestException('Tergovchi F.I.SH. kiritilishi shart');
    }

    const cleanPosition = data.position?.trim()
      ? normalizeApostrophes(cyrillicToLatinNormalized(data.position)).trim()
      : parsed.position;
    const cleanRank = data.rank?.trim()
      ? normalizeApostrophes(cyrillicToLatinNormalized(data.rank)).trim()
      : null;
    const cleanPhone = normalizeUzPhone(data.phone_number || null);

    const variants = getApostropheVariants(cleanFullName);
    const findExisting = () =>
      txRepo.findOne({
        where: variants.map((v) => ({ full_name: ILike(escapeLikePattern(v)) })),
        relations: { investigating_organ: true, district: true },
      });

    const existing = await findExisting();
    if (existing) {
      let changed = false;
      if (!existing.position && cleanPosition) {
        existing.position = cleanPosition;
        changed = true;
      }
      if (!existing.rank && cleanRank) {
        existing.rank = cleanRank;
        changed = true;
      }
      if (!existing.phone_number && cleanPhone) {
        existing.phone_number = cleanPhone;
        changed = true;
      }
      if (!existing.investigating_organ_id && data.investigating_organ_id) {
        existing.investigating_organ_id = data.investigating_organ_id;
        changed = true;
      }
      if (!existing.district_id && data.district_id) {
        existing.district_id = data.district_id;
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
      full_name: cleanFullName,
      position: cleanPosition || null,
      rank: cleanRank,
      phone_number: cleanPhone,
      investigating_organ_id: data.investigating_organ_id || null,
      district_id: data.district_id || null,
      is_active: data.is_active ?? true,
    });

    try {
      const saved = await txRepo.save(entity);
      return (
        (await txRepo.findOne({
          where: { id: saved.id },
          relations: { investigating_organ: true, district: true },
        })) || saved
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
    full_name: string;
    position?: string | null;
    rank?: string | null;
    phone_number?: string | null;
    investigating_organ_id?: string | null;
    district_id?: string | null;
    is_active?: boolean;
  }): Promise<Investigator> {
    return this.findOrCreate(dto);
  }

  async update(
    id: string,
    dto: {
      full_name?: string;
      position?: string | null;
      rank?: string | null;
      phone_number?: string | null;
      investigating_organ_id?: string | null;
      district_id?: string | null;
      is_active?: boolean;
    },
  ): Promise<Investigator> {
    const item = await this.findOne(id);
    delete (item as unknown as Record<string, unknown>).investigating_organ;
    delete (item as unknown as Record<string, unknown>).district;

    if (dto.full_name !== undefined) {
      const parsed = parseInvestigatorRawLabel(dto.full_name);
      if (!parsed.fullName) {
        throw new BadRequestException("Tergovchi F.I.SH. bo'sh bo'lishi mumkin emas");
      }
      const variants = getApostropheVariants(parsed.fullName);
      const dup = await this.repo.findOne({
        where: variants.map((v) => ({ full_name: ILike(escapeLikePattern(v)) })),
      });
      if (dup && dup.id !== id) {
        throw new ConflictException(`«${parsed.fullName}» tergovchisi allaqachon mavjud`);
      }
      item.full_name = parsed.fullName;
      if (dto.position === undefined && !item.position && parsed.position) {
        item.position = parsed.position;
      }
    }

    if (dto.position !== undefined) {
      item.position = dto.position?.trim()
        ? normalizeApostrophes(cyrillicToLatinNormalized(dto.position)).trim()
        : null;
    }
    if (dto.rank !== undefined) {
      item.rank = dto.rank?.trim()
        ? normalizeApostrophes(cyrillicToLatinNormalized(dto.rank)).trim()
        : null;
    }
    if (dto.phone_number !== undefined) {
      item.phone_number = normalizeUzPhone(dto.phone_number || null);
    }
    if (dto.investigating_organ_id !== undefined) {
      item.investigating_organ_id = dto.investigating_organ_id || null;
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
        throw new ConflictException('Bunday F.I.SH. ga ega tergovchi allaqachon mavjud');
      }
      throw err;
    }
  }

  async remove(id: string): Promise<{ success: boolean; message: string }> {
    const item = await this.findOne(id);
    await assertNoDependencies(this.repo.manager, `«${item.full_name}» tergovchisi`, item.id, [
      {
        table: 'detected_crimes',
        column: 'investigator_id',
        label: 'aniqlangan jinoyat',
        extraWhere: 'is_deleted = false',
      },
    ]);
    await this.repo.remove(item);
    return { success: true, message: "Tergovchi / surishtiruvchi muvaffaqiyatli o'chirildi" };
  }
}

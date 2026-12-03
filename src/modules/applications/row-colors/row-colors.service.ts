import { BadRequestException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ILike, Repository } from 'typeorm';

import { assertNoDependencies } from '../../../common/database/dependency-guard.util';
import { escapeLikePattern } from '../../../common/utils/normalization.util';
import { ApplicationRowColorItem } from './application-row-color.entity';
import type { CreateRowColorItemDto, UpdateRowColorItemDto } from './dto/row-color.dto';

export const DEFAULT_ROW_COLOR_ITEMS: Array<{
  code: string;
  name: string;
  meaning: string;
  hex_color: string;
  sort_order: number;
}> = [
  {
    code: 'yellow',
    name: 'Sariq',
    meaning: 'Nazoratda / Kutilmoqda',
    hex_color: '#F59E0B',
    sort_order: 1,
  },
  {
    code: 'red',
    name: 'Qizil',
    meaning: 'Shoshilinch / Muhim ariza',
    hex_color: '#EF4444',
    sort_order: 2,
  },
  {
    code: 'green',
    name: 'Yashil',
    meaning: 'Tekshirilgan / Tasdiqlangan',
    hex_color: '#10B981',
    sort_order: 3,
  },
  {
    code: 'blue',
    name: 'Ko‘k',
    meaning: 'Jarayonda / Ishlanmoqda',
    hex_color: '#0EA5E9',
    sort_order: 4,
  },
  {
    code: 'purple',
    name: 'Binafsha',
    meaning: 'Alohida topshiriq',
    hex_color: '#A855F7',
    sort_order: 5,
  },
  {
    code: 'orange',
    name: 'To‘q sariq',
    meaning: 'Muddati yaqinlashgan',
    hex_color: '#F97316',
    sort_order: 6,
  },
];

@Injectable()
export class RowColorsService implements OnModuleInit {
  constructor(
    @InjectRepository(ApplicationRowColorItem)
    private readonly repo: Repository<ApplicationRowColorItem>,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.seedDefaults();
  }

  async seedDefaults(): Promise<void> {
    try {
      const count = await this.repo.count();
      if (count > 0) return;

      for (const item of DEFAULT_ROW_COLOR_ITEMS) {
        await this.repo.save(
          this.repo.create({
            ...item,
            is_active: true,
          }),
        );
      }
    } catch {
      // Migratsiya hali ishga tushmagan bo'lishi mumkin
    }
  }

  async findAll(includeInactive = false): Promise<ApplicationRowColorItem[]> {
    return this.repo.find({
      where: includeInactive ? {} : { is_active: true },
      order: { sort_order: 'ASC', created_at: 'ASC' },
    });
  }

  async findOne(id: string): Promise<ApplicationRowColorItem> {
    const item = await this.repo.findOne({ where: { id } });
    if (!item) throw new NotFoundException('Qator rangi topilmadi');
    return item;
  }

  private normalizeCode(rawCode?: string, fallbackName?: string): string {
    const base = (rawCode || fallbackName || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40);
    return base || `color_${Date.now().toString(36).slice(-6)}`;
  }

  async create(dto: CreateRowColorItemDto): Promise<ApplicationRowColorItem> {
    const cleanName = (dto.name || '').trim();
    if (!cleanName) throw new BadRequestException('Rang nomi kiritilishi shart');

    const cleanMeaning = (dto.meaning || '').trim();
    if (!cleanMeaning) throw new BadRequestException('Rang ma’nosi kiritilishi shart');

    const dupName = await this.repo.findOne({
      where: { name: ILike(escapeLikePattern(cleanName)) },
    });
    if (dupName) {
      throw new BadRequestException(`«${cleanName}» nomli rang allaqachon mavjud`);
    }

    let code = this.normalizeCode(dto.code, cleanName);
    const dupCode = await this.repo.findOne({ where: { code: ILike(escapeLikePattern(code)) } });
    if (dupCode) {
      if (dto.code?.trim()) {
        throw new BadRequestException(`«${code}» kodli rang allaqachon mavjud`);
      }
      code = `${code.slice(0, 32)}_${Date.now().toString(36).slice(-5)}`;
    }

    const entity = this.repo.create({
      code,
      name: cleanName,
      meaning: cleanMeaning,
      hex_color: (dto.hex_color || '#3B82F6').trim().toUpperCase(),
      sort_order: dto.sort_order ?? 10,
      is_active: dto.is_active ?? true,
    });
    return this.repo.save(entity);
  }

  async update(id: string, dto: UpdateRowColorItemDto): Promise<ApplicationRowColorItem> {
    const item = await this.findOne(id);

    if (dto.name !== undefined) {
      const cleanName = dto.name.trim();
      if (!cleanName) throw new BadRequestException('Rang nomi bo‘sh bo‘lishi mumkin emas');
      const dup = await this.repo.findOne({
        where: { name: ILike(escapeLikePattern(cleanName)) },
      });
      if (dup && dup.id !== id) {
        throw new BadRequestException(`«${cleanName}» nomli rang allaqachon mavjud`);
      }
      item.name = cleanName;
    }

    if (dto.meaning !== undefined) {
      const cleanMeaning = dto.meaning.trim();
      if (!cleanMeaning) throw new BadRequestException('Rang ma’nosi bo‘sh bo‘lishi mumkin emas');
      item.meaning = cleanMeaning;
    }

    if (dto.hex_color !== undefined) {
      item.hex_color = dto.hex_color.trim().toUpperCase();
    }

    if (dto.sort_order !== undefined) {
      item.sort_order = Number(dto.sort_order) || 0;
    }

    if (dto.is_active !== undefined) {
      item.is_active = Boolean(dto.is_active);
    }

    return this.repo.save(item);
  }

  async remove(id: string): Promise<{ success: boolean; message: string }> {
    const item = await this.findOne(id);
    await assertNoDependencies(
      this.repo.manager,
      `«${item.name} (${item.meaning})» rangi`,
      item.code,
      [
        {
          table: 'applications',
          column: 'row_color',
          label: 'belgilangan ariza',
          extraWhere: 'is_deleted = false',
        },
      ],
    );
    await this.repo.remove(item);
    return { success: true, message: 'Qator rangi o‘chirildi' };
  }
}

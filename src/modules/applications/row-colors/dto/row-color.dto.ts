import { Type } from 'class-transformer';
import { IsBoolean, IsInt, IsOptional, IsString, Matches, MaxLength, Min } from 'class-validator';

export class CreateRowColorItemDto {
  @IsOptional()
  @IsString()
  @MaxLength(40)
  code?: string;

  @IsString({ message: 'Rang nomi matn ko‘rinishida bo‘lishi kerak' })
  @MaxLength(120)
  name: string;

  @IsString({ message: 'Rang ma’nosi matn ko‘rinishida bo‘lishi kerak' })
  @MaxLength(255)
  meaning: string;

  @IsOptional()
  @IsString()
  @Matches(/^#[0-9a-fA-F]{6}$/, { message: 'HEX rang formati #RRGGBB ko‘rinishida bo‘lishi kerak' })
  hex_color?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  sort_order?: number;

  @IsOptional()
  @IsBoolean()
  is_active?: boolean;
}

export class UpdateRowColorItemDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  meaning?: string;

  @IsOptional()
  @IsString()
  @Matches(/^#[0-9a-fA-F]{6}$/, { message: 'HEX rang formati #RRGGBB ko‘rinishida bo‘lishi kerak' })
  hex_color?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  sort_order?: number;

  @IsOptional()
  @IsBoolean()
  is_active?: boolean;
}

import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

import {
  MAX_WATCH_ITEMS,
  WATCH_RELATIONS,
  WATCH_ROLES,
  type WatchRelation,
  type WatchRole,
} from '../watch-note.types';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class WatchNoteItemDto {
  /** So'rov ichidagi vaqtinchalik kalit: `parent_key` shunga ishora qiladi */
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  key: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  parent_key?: string | null;

  @Matches(/^[a-z0-9_]{2,60}$/, { message: 'Iz turi noto‘g‘ri' })
  type: string;

  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Iz qiymati bo‘sh' })
  @MaxLength(1000)
  value: string;

  @IsOptional()
  @IsIn(WATCH_ROLES)
  role?: WatchRole | null;

  @IsOptional()
  @IsIn(WATCH_RELATIONS)
  relation?: WatchRelation;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(1e15)
  amount?: number | null;

  @IsOptional()
  @Matches(/^[A-Z]{3,5}$/)
  currency?: string | null;

  @IsOptional()
  @IsDateString({ strict: true })
  @MaxLength(10)
  transferred_on?: string | null;
}

export class SaveWatchNoteDto {
  @Transform(trim)
  @IsString()
  @MinLength(3, { message: 'Nega saqlayotganingizni yozing' })
  @MaxLength(4000)
  reason: string;

  @IsOptional()
  @IsUUID()
  region_id?: string | null;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  case_number?: string | null;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_WATCH_ITEMS)
  @ValidateNested({ each: true })
  @Type(() => WatchNoteItemDto)
  items: WatchNoteItemDto[];
}

export class ListWatchNotesQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  search?: string;

  @IsOptional()
  // `obj`: avtomatik konvertatsiya 'false' matnini ham true qilib yuboradi
  @Transform(({ obj }: { obj: { mine?: unknown } }) =>
    ['true', '1', true].includes(obj.mine as string),
  )
  @IsBoolean()
  mine?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}

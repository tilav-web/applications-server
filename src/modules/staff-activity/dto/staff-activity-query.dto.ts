import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export const STAFF_PERIODS = ['today', 'week', 'month', 'custom'] as const;
export const TIMELINE_KINDS = ['created', 'changed', 'viewed', 'export'] as const;
export type TimelineKind = (typeof TIMELINE_KINDS)[number];

export class StaffPeriodDto {
  @IsOptional()
  @IsIn(STAFF_PERIODS)
  period?: (typeof STAFF_PERIODS)[number];

  @IsOptional() @IsString() @MaxLength(40) startDate?: string;
  @IsOptional() @IsString() @MaxLength(40) endDate?: string;
}

export class StaffTimelineQueryDto extends StaffPeriodDto {
  @IsOptional()
  @IsIn(TIMELINE_KINDS)
  kind?: TimelineKind;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export const RESPONSIBLE_STATES = ['changed', 'opened', 'other', 'untouched', 'overdue'] as const;

export class StaffResponsibilityQueryDto extends StaffPeriodDto {
  @IsOptional()
  @IsIn(RESPONSIBLE_STATES)
  state?: (typeof RESPONSIBLE_STATES)[number];

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class StaffExportDto extends StaffPeriodDto {
  /** Ekranda ko'rinib turgan hodimlar (auth.id), o'sha tartibda */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(2000)
  @IsUUID('all', { each: true })
  ids?: string[];
}

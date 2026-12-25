import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';

export const HISTORY_ENTITY_TYPES = [
  'application',
  'criminal_case',
  'detected_crime',
  'citizen',
] as const;

/** Yozuv tarixi va «Kim ko'rgan» uchun: qaysi yozuv */
export class RecordRefDto {
  @IsIn(HISTORY_ENTITY_TYPES)
  entity_type: (typeof HISTORY_ENTITY_TYPES)[number];

  @IsUUID()
  entity_id: string;
}

export class RecordHistoryQueryDto extends RecordRefDto {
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

export class EntityChangesQueryDto {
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

  @IsOptional() @IsString() @MaxLength(64) entity_type?: string;
  @IsOptional() @IsString() @MaxLength(128) entity_id?: string;
  @IsOptional() @IsString() @MaxLength(64) user_id?: string;
  @IsOptional() @IsString() @MaxLength(128) username?: string;
  @IsOptional() @IsString() @MaxLength(16) action?: string;
  @IsOptional() @IsString() @MaxLength(64) request_id?: string;
  @IsOptional() @IsString() @MaxLength(16) source?: string;
  @IsOptional() @IsString() @MaxLength(40) date_from?: string;
  @IsOptional() @IsString() @MaxLength(40) date_to?: string;
}

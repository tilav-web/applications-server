import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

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

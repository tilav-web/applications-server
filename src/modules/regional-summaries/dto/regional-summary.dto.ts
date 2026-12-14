import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

export class ListRegionalSummariesQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  search?: string;

  @IsOptional()
  @Matches(YMD_RE, { message: 'date_from YYYY-MM-DD formatida bo‘lishi kerak' })
  date_from?: string;

  @IsOptional()
  @Matches(YMD_RE, { message: 'date_to YYYY-MM-DD formatida bo‘lishi kerak' })
  date_to?: string;

  /** Faqat adminlar uchun */
  @IsOptional()
  @IsUUID('all')
  uploader_id?: string;
}

export class CreateRegionalSummaryDto {
  @IsOptional()
  @IsString()
  @MaxLength(255, { message: 'Sarlavha 255 belgidan oshmasligi kerak' })
  title?: string;

  @IsOptional()
  @Matches(YMD_RE, { message: 'Svodka sanasi YYYY-MM-DD formatida bo‘lishi kerak' })
  summary_date?: string;
}

export class UpdateRegionalSummaryDto {
  @IsOptional()
  @IsString()
  @MaxLength(255, { message: 'Sarlavha 255 belgidan oshmasligi kerak' })
  title?: string;

  @IsOptional()
  @Matches(YMD_RE, { message: 'Svodka sanasi YYYY-MM-DD formatida bo‘lishi kerak' })
  summary_date?: string;
}

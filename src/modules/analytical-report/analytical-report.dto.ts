import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

import type { AnalyticalReportData } from './analytical-report.types';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

class CountItemDto {
  @IsString()
  @MaxLength(300)
  label: string;

  @IsInt()
  @Min(0)
  count: number;
}

class ApplicationsBlockDto {
  @IsInt() @Min(0) total: number;
  @IsInt() @Min(0) prevTotal: number;
  @IsInt() @Min(0) repeat: number;

  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => CountItemDto)
  topDistricts: CountItemDto[];
}

class CrimesBlockDto {
  @IsInt() @Min(0) total: number;
  @IsInt() @Min(0) prevTotal: number;
  @IsInt() @Min(0) theft: number;
  @IsInt() @Min(0) fraud: number;

  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => CountItemDto)
  otherArticles: CountItemDto[];

  @IsInt() @Min(0) otherRest: number;
}

class SolvedBlockDto {
  @IsInt() @Min(0) operative: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  ic: number | null;
}

class DamageBlockDto {
  @IsNumber() @Min(0) total: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  recovered: number | null;
}

class AgeGroupsDto {
  @IsInt() @Min(0) under18: number;
  @IsInt() @Min(0) from18to30: number;
  @IsInt() @Min(0) from31to40: number;
  @IsInt() @Min(0) from41to50: number;
  @IsInt() @Min(0) from51to60: number;
  @IsInt() @Min(0) over60: number;
}

export class AnalyticalReportDocxDto implements AnalyticalReportData {
  @Matches(ISO_DATE) startDate: string;
  @Matches(ISO_DATE) endDate: string;

  @ValidateNested() @Type(() => ApplicationsBlockDto) applications: ApplicationsBlockDto;
  @ValidateNested() @Type(() => CrimesBlockDto) crimes: CrimesBlockDto;

  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => CountItemDto)
  methods: CountItemDto[];

  @IsInt() @Min(0) methodsOther: number;

  @ValidateNested() @Type(() => SolvedBlockDto) solved: SolvedBlockDto;
  @ValidateNested() @Type(() => DamageBlockDto) damage: DamageBlockDto;
  @ValidateNested() @Type(() => AgeGroupsDto) victimsAge: AgeGroupsDto;

  @IsString() @MaxLength(5000) investigationText: string;
  @IsString() @MaxLength(5000) apkText: string;
  @IsString() @MaxLength(5000) closingText: string;
}

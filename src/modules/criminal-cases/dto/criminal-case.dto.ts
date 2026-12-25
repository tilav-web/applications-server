import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';

import type { CriminalCaseStatFlags } from '../entities/criminal-case.entity';

export class CreateCriminalCaseDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  external_stat_id?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  account_type?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  case_number?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  is_attempt_jk25?: string | null;

  @IsOptional()
  @IsUUID()
  crime_id?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  crime_article_raw?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  crime_part?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  crime_band?: string | null;

  @IsOptional()
  @IsDateString()
  committed_at?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  committed_time_note?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  decision_label?: string | null;

  @IsOptional()
  @IsDateString()
  initiated_at?: string | null;

  @IsOptional()
  @IsDateString()
  registered_at?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  region_name?: string | null;

  @IsOptional()
  @IsUUID()
  district_id?: string | null;

  @IsOptional()
  @IsUUID()
  neighborhood_id?: string | null;

  @IsOptional()
  @IsUUID()
  cyber_district_id?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  sector?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  card_approval_status?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  investigation_result?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  crime_gravity?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  classification?: string | null;

  @IsOptional()
  @IsUUID()
  investigating_organ_id?: string | null;

  @IsOptional()
  @IsUUID()
  investigator_id?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  investigator_raw?: string | null;

  @IsOptional()
  @IsString()
  fabula?: string | null;

  @IsOptional()
  @IsObject()
  stat_flags?: CriminalCaseStatFlags | null;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  refusal_organ?: string | null;

  @IsOptional()
  @IsBoolean()
  is_solved?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  solved_raw?: string | null;

  @IsOptional()
  @IsString()
  officer_notes?: string | null;

  @IsOptional()
  @IsArray()
  suspect_tree?: Record<string, unknown>[] | null;

  @IsOptional()
  @IsArray()
  transfers?: Record<string, unknown>[] | null;

  @IsOptional()
  @IsArray()
  damages?: Record<string, unknown>[] | null;
}

export class UpdateCriminalCaseDto extends CreateCriminalCaseDto {}

export class LinkApplicationsDto {
  @IsArray()
  @ArrayMinSize(1, { message: 'Kamida 1 ta ariza tanlanishi shart' })
  @IsUUID('4', { each: true })
  application_ids: string[];
}

export interface CriminalCaseBulkFilters {
  search?: string;
  district_id?: string;
  crime_id?: string;
  crime_method_id?: string;
  procedural_stage?: string;
  platform?: string;
  has_data_quality_warning?: string;
  mine?: string;
  link_state?: 'all' | 'linked' | 'unlinked';
  is_solved?: string;
  date_from?: string;
  date_to?: string;
  committed_from?: string;
  committed_to?: string;
  crime_part?: string;
  crime_band?: string;
  min_amount?: string | number;
  max_amount?: string | number;
}

export class BulkCriminalCaseIdsDto {
  @IsOptional()
  @IsIn(['ids', 'filter'])
  mode?: 'ids' | 'filter';

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(1000)
  @IsUUID('4', { each: true })
  ids?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(1000)
  @IsUUID('4', { each: true })
  excluded_ids?: string[];

  @IsOptional()
  @IsObject()
  filters?: CriminalCaseBulkFilters;
}

export class BulkCriminalCaseSolvedDto extends BulkCriminalCaseIdsDto {
  @IsBoolean()
  is_solved: boolean;
}

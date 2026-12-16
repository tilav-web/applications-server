import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

import { AgentDateRangeDto, type AgentPeriod } from './agent-query.dto';

const VALID_PERIODS: readonly AgentPeriod[] = ['today', 'week', 'month', 'year', 'all'];
const VALID_ENTITY_TYPES = ['card', 'phone', 'identifier', 'citizen', 'all'] as const;
const VALID_SINGLE_ENTITY_TYPES = ['card', 'phone', 'identifier', 'citizen'] as const;
const VALID_FRAUDSTER_SORTS = ['victims', 'amount', 'districts', 'risk'] as const;
const VALID_HIDDEN_LINK_MODES = [
  'neighbors',
  'shortest_path',
  'cross_role_collisions',
  'probable_matches',
] as const;

export type AgentAnalyticsEntityType = (typeof VALID_ENTITY_TYPES)[number];
export type AgentSingleEntityType = (typeof VALID_SINGLE_ENTITY_TYPES)[number];
export type AgentFraudsterSort = (typeof VALID_FRAUDSTER_SORTS)[number];
export type AgentHiddenLinkMode = (typeof VALID_HIDDEN_LINK_MODES)[number];

const toBool = ({ value }: { value: unknown }) => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (lower === 'true' || lower === '1') return true;
    if (lower === 'false' || lower === '0') return false;
  }
  return undefined;
};

export class AgentFraudstersQueryDto {
  @IsOptional()
  @IsIn(VALID_ENTITY_TYPES)
  entity_type?: AgentAnalyticsEntityType = 'all';

  @IsOptional()
  @IsUUID()
  district_id?: string;

  @IsOptional()
  @IsUUID()
  crime_id?: string;

  @IsOptional()
  @IsIn(VALID_PERIODS)
  period?: AgentPeriod = 'all';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  min_victims?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  min_amount?: number;

  @IsOptional()
  @IsIn(VALID_FRAUDSTER_SORTS)
  sort_by?: AgentFraudsterSort = 'risk';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(30)
  limit?: number = 15;
}

export class AgentClustersQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(2)
  @Max(20)
  min_size?: number = 2;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  min_damage?: number;

  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  cross_district_only?: boolean = false;

  @IsOptional()
  @IsIn(VALID_PERIODS)
  period?: AgentPeriod = 'all';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20)
  limit?: number = 10;
}

export class AgentHiddenLinksQueryDto {
  @IsOptional()
  @IsIn(VALID_HIDDEN_LINK_MODES)
  mode?: AgentHiddenLinkMode;

  @IsOptional()
  @IsIn(VALID_SINGLE_ENTITY_TYPES)
  entity_type?: AgentSingleEntityType;

  @IsOptional()
  @IsUUID()
  entity_id?: string;

  @IsOptional()
  @IsIn(VALID_SINGLE_ENTITY_TYPES)
  target_type?: AgentSingleEntityType;

  @IsOptional()
  @IsUUID()
  target_id?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(4)
  max_hops?: number = 3;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(30)
  limit?: number = 15;
}

export class AgentAnomaliesQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(7)
  @Max(90)
  days?: number = 14;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20)
  limit?: number = 10;
}

export class AgentRadarQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(32)
  card_number?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  phone?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  pinfl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  passport?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  identifier?: string;
}

export class AgentEntityDetailQueryDto {
  @IsOptional()
  @IsIn(['brief', 'full'])
  detail?: 'brief' | 'full' = 'brief';
}

export const VALID_BREAKDOWN_KINDS = [
  'crime_methods',
  'neighborhoods',
  'banks',
  'providers',
  'repeat_victims',
  'officers',
  'investigators',
] as const;

export type AgentBreakdownKind = (typeof VALID_BREAKDOWN_KINDS)[number];

export class AgentBreakdownQueryDto extends AgentDateRangeDto {
  @IsOptional()
  @IsIn(VALID_BREAKDOWN_KINDS)
  kind?: AgentBreakdownKind = 'crime_methods';

  @IsOptional()
  @IsIn(VALID_PERIODS)
  period?: AgentPeriod = 'all';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(25)
  limit?: number = 10;
}

export class AgentUserLookupQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10)
  limit?: number = 5;
}

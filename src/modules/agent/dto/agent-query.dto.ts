import { Transform } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export const ALLOWED_AGENT_PERIODS = ['today', 'week', 'month', 'year', 'all'] as const;
export type AgentPeriod = (typeof ALLOWED_AGENT_PERIODS)[number];

export class AgentOverviewQueryDto {
  @IsOptional()
  @IsIn(ALLOWED_AGENT_PERIODS)
  period?: AgentPeriod;
}

export class AgentDistrictQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  district_id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;
}

export class AgentSearchQueryDto {
  @IsString()
  @MaxLength(160)
  q!: string;

  @IsOptional()
  @Transform(({ value }) => (value !== undefined ? Number(value) : undefined))
  @IsInt()
  @Min(1)
  @Max(20)
  limit?: number;
}

export class AgentEntityQueryDto {
  @IsString()
  @MaxLength(160)
  q!: string;
}

export class AgentTopicBriefQueryDto {
  @IsString()
  @MaxLength(120)
  topic!: string;

  @IsOptional()
  @IsIn(ALLOWED_AGENT_PERIODS)
  period?: AgentPeriod;
}

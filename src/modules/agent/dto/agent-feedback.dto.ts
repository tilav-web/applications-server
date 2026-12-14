import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

import type {
  AgentFeedbackRating,
  AgentFeedbackReviewStatus,
} from '../entities/agent-feedback-log.entity';

export class CreateAgentFeedbackDto {
  @IsString()
  @MaxLength(500)
  query!: string;

  @IsString()
  @MaxLength(80)
  routed_tool_id!: string;

  @IsOptional()
  @IsIn(['fast_path', 'semantic', 'llm', 'rules', 'forced', 'facts'])
  routing_mode?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  confidence?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(120000)
  latency_ms?: number;

  @IsIn(['up', 'down'])
  rating!: AgentFeedbackRating;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  corrected_tool_id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(400)
  user_note?: string;

  /** Page route the command was issued from, e.g. `/applications/create`. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  current_route?: string;

  /** Tool ids offered to the router model (max 32). */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(32)
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  candidate_tool_ids?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(16)
  lang?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  prompt_version?: string;

  /** Parameters chosen by the model (district_name, topic, period, ...). */
  @IsOptional()
  @IsObject()
  routed_params?: Record<string, unknown>;
}

export class AgentFeedbackQueueQueryDto {
  @IsOptional()
  @IsIn(['pending', 'approved', 'rejected', 'auto_gold', 'all'])
  status?: AgentFeedbackReviewStatus | 'all' = 'pending';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 30;
}

export class ReviewAgentFeedbackDto {
  @IsIn(['approved', 'rejected'])
  review_status!: 'approved' | 'rejected';

  @IsOptional()
  @IsString()
  @MaxLength(80)
  corrected_tool_id?: string;
}

export class ExportAgentFeedbackQueryDto {
  @IsOptional()
  @IsIn(['train', 'gold-test'])
  split?: 'train' | 'gold-test' = 'train';
}

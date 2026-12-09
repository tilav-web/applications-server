import { Type } from 'class-transformer';
import { IsIn, IsInt, IsNumber, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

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

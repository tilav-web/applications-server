import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  registerDecorator,
  ValidateNested,
  type ValidationOptions,
} from 'class-validator';

const MAX_PARAMS_JSON_LENGTH = 8000;

function MaxJsonLength(max: number, options?: ValidationOptions) {
  return (target: object, propertyName: string) => {
    registerDecorator({
      name: 'maxJsonLength',
      target: target.constructor,
      propertyName,
      options: { message: `${propertyName} juda katta`, ...options },
      validator: {
        validate(value: unknown) {
          try {
            return JSON.stringify(value).length <= max;
          } catch {
            return false;
          }
        },
      },
    });
  };
}

export class AgentTurnKpiDto {
  @IsString()
  @MaxLength(120)
  label!: string;

  @IsString()
  @MaxLength(120)
  value!: string;
}

export class CreateAgentTurnLogDto {
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  question!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  routed_question?: string;

  @IsString()
  @MaxLength(32)
  action!: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  tool_id?: string;

  @IsOptional()
  @IsObject()
  @MaxJsonLength(MAX_PARAMS_JSON_LENGTH)
  params?: Record<string, unknown>;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  current_route?: string;

  @IsBoolean()
  ok!: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  error?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  topic?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  summary?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => AgentTurnKpiDto)
  kpis?: AgentTurnKpiDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(500, { each: true })
  highlights?: string[];

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(600000)
  latency_ms?: number;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  agent_version?: string;

  @IsOptional()
  @IsIn(['voice', 'text'])
  source?: 'voice' | 'text';
}

export class AgentTurnLogsQueryDto {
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

  @IsOptional()
  @IsUUID()
  user_id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  tool_id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  action?: string;

  @IsOptional()
  @IsIn(['true', 'false'])
  ok?: 'true' | 'false';

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date_from?: string;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date_to?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(200)
  q?: string;
}

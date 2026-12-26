import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class UpdateNotificationPrefsDto {
  @IsOptional()
  @IsBoolean()
  telegram_enabled?: boolean;

  @IsOptional()
  @IsBoolean()
  high_value?: boolean;

  @IsOptional()
  @IsBoolean()
  cross_case?: boolean;

  @IsOptional()
  @IsBoolean()
  watch_match?: boolean;

  @IsOptional()
  @IsBoolean()
  sla?: boolean;

  @IsOptional()
  @IsBoolean()
  new_application?: boolean;

  @IsOptional()
  @IsBoolean()
  new_criminal_case?: boolean;

  @IsOptional()
  @IsBoolean()
  new_detected_crime?: boolean;

  @IsOptional()
  @IsBoolean()
  status_changed?: boolean;

  @IsOptional()
  @IsBoolean()
  daily_digest?: boolean;

  /** "Ariza xabarlari" qoidasi — serverda `normalizeAppFeed` bilan tozalanadi */
  @IsOptional()
  @IsObject()
  app_feed?: Record<string, unknown>;

  /** Tur -> { bell, telegram } — serverda `applyPrefsPatch` bilan tozalanadi */
  @IsOptional()
  @IsObject()
  channels?: Record<string, unknown>;

  /** Bo'lim -> maydon -> yoqiq/o'chiq — serverda katalog bo'yicha tozalanadi */
  @IsOptional()
  @IsObject()
  changes?: Record<string, unknown>;
}

export class UpdateAdminRulesDto {
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  high_value_threshold?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  sla_days?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(720)
  sla_warn_hours_before?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(720)
  sla_urgent_hours_before?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(720)
  sla_escalate_hours_after?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  sla_max_extension_days?: number;

  @IsOptional()
  @IsBoolean()
  daily_digest_enabled?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(23)
  daily_digest_hour?: number;
}

export class ConfigureTelegramBotDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  token: string;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

export class ToggleTelegramBotDto {
  @IsBoolean()
  enabled: boolean;
}

/** Hodim o'zi uchun tanlagan jinoyat usullari (bildirishnoma yo'nalishlari) */
export class UpdateMyCrimeMethodsDto {
  @IsArray()
  @ArrayMaxSize(300)
  @IsUUID('all', { each: true })
  crime_method_ids!: string[];
}

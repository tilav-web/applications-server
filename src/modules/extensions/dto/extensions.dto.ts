import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

import { Role } from '../../../common/enums/role.enum';
import type { ExtensionConfigField, ExtensionKind } from '../extension.entity';

const EXTENSION_KINDS: ExtensionKind[] = ['local_bridge', 'server_tool', 'ui_helper'];
const CONFIG_FIELD_TYPES = ['select', 'number', 'boolean', 'string'] as const;

export class ExtensionConfigOptionDto {
  @IsString()
  @MaxLength(80)
  value: string;

  @IsString()
  @MaxLength(150)
  label: string;
}

export class ExtensionConfigFieldDto implements ExtensionConfigField {
  @IsString()
  @Matches(/^[a-zA-Z0-9_]{1,64}$/)
  key: string;

  @IsString()
  @MaxLength(120)
  label: string;

  @IsIn(CONFIG_FIELD_TYPES)
  type: 'select' | 'number' | 'boolean' | 'string';

  @IsOptional()
  @IsString()
  @MaxLength(300)
  description?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ExtensionConfigOptionDto)
  options?: ExtensionConfigOptionDto[];

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  min?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  max?: number;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  placeholder?: string;
}

export class UpdateMyExtensionDto {
  @IsOptional()
  @IsBoolean()
  is_enabled?: boolean;

  @IsOptional()
  @IsObject()
  user_config?: Record<string, unknown>;
}

export class AdminCreateExtensionDto {
  @IsString()
  @Matches(/^[a-z0-9_]{2,80}$/, {
    message: 'code faqat kichik lotin harflari, raqamlar va _ dan iborat bo‘lishi kerak',
  })
  code: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @IsOptional()
  @IsIn(EXTENSION_KINDS)
  kind?: ExtensionKind;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  version?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  download_url?: string | null;

  @IsOptional()
  @IsBoolean()
  is_globally_enabled?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsEnum(Role, { each: true })
  allowed_roles?: Role[];

  @IsOptional()
  @IsObject()
  default_config?: Record<string, unknown>;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => ExtensionConfigFieldDto)
  config_schema?: ExtensionConfigFieldDto[];

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10000)
  sort_order?: number;
}

export class AdminUpdateExtensionDto {
  @IsOptional()
  @IsString()
  @MaxLength(150)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @IsOptional()
  @IsIn(EXTENSION_KINDS)
  kind?: ExtensionKind;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  version?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  download_url?: string | null;

  @IsOptional()
  @IsBoolean()
  is_globally_enabled?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsEnum(Role, { each: true })
  allowed_roles?: Role[];

  @IsOptional()
  @IsObject()
  default_config?: Record<string, unknown>;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => ExtensionConfigFieldDto)
  config_schema?: ExtensionConfigFieldDto[];

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10000)
  sort_order?: number;
}

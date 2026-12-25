import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsNumber,
  IsOptional,
  IsUUID,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import {
  RESPONSIBILITY_CRITERIA,
  RESPONSIBILITY_ENTITY_TYPES,
  type ResponsibilityCriterion,
  type ResponsibilityEntityType,
} from '../responsibility.types';

export class ResponsibilityItemDto {
  @IsIn(RESPONSIBILITY_ENTITY_TYPES)
  entity_type!: ResponsibilityEntityType;

  @IsIn(RESPONSIBILITY_CRITERIA)
  criterion!: ResponsibilityCriterion;

  @ValidateIf((o: ResponsibilityItemDto) => o.criterion === 'CRIME_METHOD')
  @IsUUID('all')
  crime_method_id?: string | null;

  @ValidateIf((o: ResponsibilityItemDto) => o.criterion === 'CRIME')
  @IsUUID('all')
  crime_id?: string | null;

  @ValidateIf((o: ResponsibilityItemDto) => o.criterion === 'MIN_AMOUNT')
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1)
  @Max(1_000_000_000_000_000)
  min_amount?: number | null;
}

export class SaveResponsibilitiesDto {
  @IsArray()
  @ArrayMaxSize(1500)
  @ValidateNested({ each: true })
  @Type(() => ResponsibilityItemDto)
  items!: ResponsibilityItemDto[];
}

export class SaveMyResponsibilitiesDto extends SaveResponsibilitiesDto {
  /** Hodim "admin belgilagan" ogohlantirishini ko'rib, baribir o'zgartirishni tasdiqladi */
  @IsOptional()
  @IsBoolean()
  confirm_admin_override?: boolean;
}

export class BulkResponsibilitiesDto {
  @IsIn(['add', 'remove'])
  action!: 'add' | 'remove';

  /** Hodimlar (auth id — foydalanuvchilar ro'yxatidagi id) */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @IsUUID('all', { each: true })
  user_ids!: string[];

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => ResponsibilityItemDto)
  items!: ResponsibilityItemDto[];
}

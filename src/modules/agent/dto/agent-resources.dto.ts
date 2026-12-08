import { Transform } from 'class-transformer';
import {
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

const toOptionalInt = ({ value }: { value: unknown }) => {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'number') return Number.isFinite(value) ? Math.trunc(value) : NaN;
  if (typeof value === 'string') return Number.parseInt(value, 10);
  return NaN;
};

const toOptionalNumber = ({ value }: { value: unknown }) =>
  value === undefined || value === '' ? undefined : Number(value);

const toOptionalBool = ({ value }: { value: unknown }) => {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'boolean') return value;
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const s = String(value).trim().toLowerCase();
  if (s === 'true' || s === '1') return true;
  if (s === 'false' || s === '0') return false;
  return undefined;
};

export class AgentPaginationBaseDto {
  @IsOptional()
  @Transform(toOptionalInt)
  @IsInt()
  @Min(1)
  @Max(25)
  limit?: number;

  @IsOptional()
  @Transform(toOptionalInt)
  @IsInt()
  @Min(1)
  @Max(200)
  page?: number;
}

export class AgentApplicationsQueryDto extends AgentPaginationBaseDto {
  @IsOptional()
  @IsString()
  @MaxLength(160)
  search?: string;

  @IsOptional()
  @IsUUID()
  district_id?: string;

  @IsOptional()
  @IsUUID()
  citizen_id?: string;

  @IsOptional()
  @IsUUID()
  card_id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  card_number?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  phone?: string;

  @IsOptional()
  @IsUUID()
  crime_id?: string;

  @IsOptional()
  @IsUUID()
  crime_method_id?: string;

  @IsOptional()
  @IsUUID()
  status_id?: string;

  @IsOptional()
  @IsUUID()
  source_id?: string;

  @IsOptional()
  @IsUUID()
  provider_id?: string;

  @IsOptional()
  @IsUUID()
  bank_id?: string;

  @IsOptional()
  @Transform(toOptionalNumber)
  @IsNumber()
  @Min(0)
  min_loss?: number;

  @IsOptional()
  @Transform(toOptionalNumber)
  @IsNumber()
  @Min(0)
  max_loss?: number;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  date_from?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  date_to?: string;

  @IsOptional()
  @IsIn(['overdue', 'due_24h', 'due_72h', 'active'])
  sla_filter?: 'overdue' | 'due_24h' | 'due_72h' | 'active';

  @IsOptional()
  @Transform(toOptionalBool)
  has_criminal_case?: boolean;

  @IsOptional()
  @Transform(toOptionalBool)
  unresolved_only?: boolean;
}

export class AgentCitizensQueryDto extends AgentPaginationBaseDto {
  @IsOptional()
  @IsString()
  @MaxLength(160)
  search?: string;

  @IsOptional()
  @IsUUID()
  district_id?: string;

  @IsOptional()
  @IsUUID()
  neighborhood_id?: string;

  @IsOptional()
  @IsIn(['male', 'female'])
  gender?: 'male' | 'female';

  @IsOptional()
  @Transform(toOptionalInt)
  @IsInt()
  @Min(1900)
  @Max(2030)
  birth_year_from?: number;

  @IsOptional()
  @Transform(toOptionalInt)
  @IsInt()
  @Min(1900)
  @Max(2030)
  birth_year_to?: number;

  @IsOptional()
  @IsUUID()
  occupation_id?: string;
}

export class AgentCardsQueryDto extends AgentPaginationBaseDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @IsOptional()
  @IsUUID()
  bank_id?: string;

  @IsOptional()
  @IsUUID()
  citizen_id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  card_type?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  card_status?: string;
}

export class AgentTransfersQueryDto extends AgentPaginationBaseDto {
  @IsOptional()
  @IsUUID()
  application_id?: string;

  @IsOptional()
  @IsUUID()
  sender_card_id?: string;

  @IsOptional()
  @IsUUID()
  receiver_card_id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  card_number?: string;

  @IsOptional()
  @IsUUID()
  provider_id?: string;

  @IsOptional()
  @IsUUID()
  bank_id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  destination_type?: string;

  @IsOptional()
  @Transform(toOptionalNumber)
  @IsNumber()
  @Min(0)
  min_amount?: number;

  @IsOptional()
  @Transform(toOptionalNumber)
  @IsNumber()
  @Min(0)
  max_amount?: number;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  date_from?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  date_to?: string;
}

export class AgentCriminalCasesQueryDto extends AgentPaginationBaseDto {
  @IsOptional()
  @IsString()
  @MaxLength(160)
  search?: string;

  @IsOptional()
  @IsUUID()
  district_id?: string;

  @IsOptional()
  @IsUUID()
  crime_id?: string;

  @IsOptional()
  @IsUUID()
  crime_method_id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  platform?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  procedural_stage?: string;

  @IsOptional()
  @Transform(toOptionalBool)
  is_solved?: boolean;

  @IsOptional()
  @Transform(toOptionalBool)
  linked_only?: boolean;

  @IsOptional()
  @IsUUID()
  application_id?: string;

  @IsOptional()
  @IsUUID()
  card_id?: string;

  @IsOptional()
  @IsUUID()
  phone_id?: string;

  @IsOptional()
  @Transform(toOptionalNumber)
  @IsNumber()
  @Min(0)
  min_damage?: number;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  date_from?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  date_to?: string;
}

export class AgentDetectedCrimesQueryDto extends AgentPaginationBaseDto {
  @IsOptional()
  @IsString()
  @MaxLength(160)
  search?: string;

  @IsOptional()
  @IsUUID()
  district_id?: string;

  @IsOptional()
  @IsUUID()
  crime_id?: string;

  @IsOptional()
  @IsUUID()
  status_id?: string;

  @IsOptional()
  @IsUUID()
  investigator_id?: string;

  @IsOptional()
  @IsUUID()
  organ_id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  date_from?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  date_to?: string;
}

export class AgentPhonesQueryDto extends AgentPaginationBaseDto {
  @IsOptional()
  @IsString()
  @MaxLength(60)
  search?: string;

  @IsOptional()
  @IsUUID()
  citizen_id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  operator?: string;
}

export class AgentIdentifiersQueryDto extends AgentPaginationBaseDto {
  @IsOptional()
  @IsString()
  @MaxLength(160)
  search?: string;

  @IsOptional()
  @IsUUID()
  citizen_id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  type?: string;
}

export class AgentReferenceLookupDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @IsOptional()
  @IsUUID()
  district_id?: string;

  @IsOptional()
  @IsUUID()
  crime_id?: string;

  @IsOptional()
  @Transform(toOptionalInt)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}

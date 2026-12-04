import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import type { CardPhoneLinkType } from '../card-phone.entity';

const CARD_PHONE_LINK_TYPES: CardPhoneLinkType[] = [
  'SMS_INFORMING',
  'MOBILE_BANKING',
  'CONTACT',
  'OTHER',
];

/**
 * Karta egasi yoki telefon egasi bo'lgan fuqaroni qisman to'ldirish uchun DTO.
 * HECH BIR maydon majburiy emas — hodim aniq bo'lgan istalgan detalni kiritib qo'yishi mumkin.
 */
export class InlineCitizenInputDto {
  @IsOptional()
  @IsString()
  full_name?: string | null;

  @IsOptional()
  @ValidateIf((o: InlineCitizenInputDto) => Boolean(o.passport && o.passport.trim() !== ''))
  @IsString()
  @Length(9, 9, {
    message: "Pasport seriyasi va raqami 9 ta belgidan iborat bo'lishi kerak (masalan: AC1234567)",
  })
  @Matches(/^[A-Za-z]{2}\d{7}$/, {
    message: "Pasport formati to'g'ri emas (masalan: AC1234567)",
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim() !== ''
      ? value.replace(/\s+/g, '').toUpperCase()
      : null,
  )
  passport?: string | null;

  @IsOptional()
  @ValidateIf((o: InlineCitizenInputDto) => Boolean(o.pinfl && o.pinfl.trim() !== ''))
  @IsString()
  @Length(14, 14, { message: "JShShIR (PINFL) 14 ta raqam bo'lishi kerak" })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim() !== '' ? value.trim() : null,
  )
  pinfl?: string | null;

  @IsOptional()
  @IsString()
  phone_number?: string | null;

  @IsOptional()
  @ValidateIf((o: InlineCitizenInputDto) => Boolean(o.birth_date && o.birth_date.trim() !== ''))
  @IsString()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim() !== '' ? value.trim() : null,
  )
  birth_date?: string | null;

  @IsOptional()
  @ValidateIf(
    (o: InlineCitizenInputDto) =>
      o.birth_year !== undefined && o.birth_year !== null && String(o.birth_year).trim() !== '',
  )
  @Type(() => Number)
  @IsInt({ message: "Tug'ilgan yil butun son bo'lishi kerak" })
  @Min(1900)
  @Max(2100)
  birth_year?: number | null;

  @IsOptional()
  @ValidateIf((o: InlineCitizenInputDto) => Boolean(o.gender && o.gender.trim() !== ''))
  @IsIn(['male', 'female'], { message: "Jinsi faqat 'male' yoki 'female' bo'lishi mumkin" })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim() !== '' ? value.trim().toLowerCase() : null,
  )
  gender?: 'male' | 'female' | null;

  @IsOptional()
  @IsString()
  address?: string | null;

  @IsOptional()
  @ValidateIf((o: InlineCitizenInputDto) => Boolean(o.district_id && o.district_id.trim() !== ''))
  @IsUUID('4')
  district_id?: string | null;

  @IsOptional()
  @ValidateIf((o: InlineCitizenInputDto) =>
    Boolean(o.neighborhood_id && o.neighborhood_id.trim() !== ''),
  )
  @IsUUID('4')
  neighborhood_id?: string | null;

  @IsOptional()
  @ValidateIf((o: InlineCitizenInputDto) =>
    Boolean(o.occupation_category_id && o.occupation_category_id.trim() !== ''),
  )
  @IsUUID('4')
  occupation_category_id?: string | null;

  @IsOptional()
  @ValidateIf((o: InlineCitizenInputDto) =>
    Boolean(o.occupation_id && o.occupation_id.trim() !== ''),
  )
  @IsUUID('4')
  occupation_id?: string | null;

  @IsOptional()
  @ValidateIf((o: InlineCitizenInputDto) => Boolean(o.workplace_id && o.workplace_id.trim() !== ''))
  @IsUUID('4')
  workplace_id?: string | null;

  @IsOptional()
  @IsString()
  work_position?: string | null;
}

export class AttachCardPhoneDto {
  @IsString()
  @IsNotEmpty({ message: 'Telefon raqami kiritilishi shart' })
  phone_number: string;

  @IsOptional()
  @IsIn(CARD_PHONE_LINK_TYPES)
  link_type?: CardPhoneLinkType;

  @IsOptional()
  @IsBoolean()
  is_active?: boolean;

  @IsOptional()
  @IsString()
  note?: string | null;

  @IsOptional()
  @ValidateIf((o: AttachCardPhoneDto) =>
    Boolean(o.owner_citizen_id && o.owner_citizen_id.trim() !== ''),
  )
  @IsUUID('4', { message: "owner_citizen_id to'g'ri UUID bo'lishi kerak" })
  owner_citizen_id?: string | null;

  @IsOptional()
  @IsBoolean()
  detach_owner?: boolean;

  @IsOptional()
  @ValidateNested()
  @Type(() => InlineCitizenInputDto)
  owner?: InlineCitizenInputDto;
}

export class UpdateCardPhoneDto {
  @IsOptional()
  @IsIn(CARD_PHONE_LINK_TYPES)
  link_type?: CardPhoneLinkType;

  @IsOptional()
  @IsBoolean()
  is_active?: boolean;

  @IsOptional()
  @IsString()
  note?: string | null;

  @IsOptional()
  @ValidateIf((o: UpdateCardPhoneDto) =>
    Boolean(o.owner_citizen_id && o.owner_citizen_id.trim() !== ''),
  )
  @IsUUID('4', { message: "owner_citizen_id to'g'ri UUID bo'lishi kerak" })
  owner_citizen_id?: string | null;

  @IsOptional()
  @IsBoolean()
  detach_owner?: boolean;

  @IsOptional()
  @ValidateNested()
  @Type(() => InlineCitizenInputDto)
  owner?: InlineCitizenInputDto;
}

import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, IsUUID, ValidateIf } from 'class-validator';

import type { CardStatus, CardType } from '../card.entity';

const CARD_TYPES: CardType[] = [
  'UZCARD',
  'HUMO',
  'VISA',
  'MASTERCARD',
  'UNIONPAY',
  'VIRTUAL',
  'OTHER',
];

const CARD_STATUSES: CardStatus[] = ['ACTIVE', 'BLOCKED', 'EXPIRED', 'ARRESTED'];

export class CreateCardDto {
  @IsOptional()
  @IsString()
  card_number?: string | null;

  @IsOptional()
  @IsString()
  masked_number?: string | null;

  @IsOptional()
  @IsString()
  expire_date?: string | null;

  @IsOptional()
  @IsString()
  full_name?: string | null;

  @IsOptional()
  @ValidateIf((o: CreateCardDto) => Boolean(o.card_type && o.card_type.trim() !== ''))
  @IsIn(CARD_TYPES)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim() !== '' ? value.trim().toUpperCase() : null,
  )
  card_type?: CardType | null;

  @IsOptional()
  @IsString()
  account_number?: string | null;

  @IsOptional()
  @IsString()
  bank_branch?: string | null;

  @IsOptional()
  @ValidateIf((o: CreateCardDto) => Boolean(o.issued_date && o.issued_date.trim() !== ''))
  @IsString()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim() !== '' ? value.trim() : null,
  )
  issued_date?: string | null;

  @IsOptional()
  @ValidateIf((o: CreateCardDto) => Boolean(o.card_status && o.card_status.trim() !== ''))
  @IsIn(CARD_STATUSES)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim() !== '' ? value.trim().toUpperCase() : null,
  )
  card_status?: CardStatus | null;

  @IsOptional()
  @IsString()
  notes?: string | null;

  @IsOptional()
  @ValidateIf((o: CreateCardDto) => Boolean(o.citizen_id && o.citizen_id.trim() !== ''))
  @IsUUID('4', { message: "citizen_id to'g'ri UUID bo'lishi kerak" })
  citizen_id?: string | null;

  @IsOptional()
  @ValidateIf((o: CreateCardDto) => Boolean(o.bank_id && o.bank_id.trim() !== ''))
  @IsUUID('4', { message: "bank_id to'g'ri UUID bo'lishi kerak" })
  bank_id?: string | null;
}

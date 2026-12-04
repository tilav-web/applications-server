import { Type } from 'class-transformer';
import { IsBoolean, IsOptional, ValidateNested } from 'class-validator';

import { InlineCitizenInputDto } from './card-phone.dto';
import { CreateCardDto } from './create-card.dto';

export class UpdateCardDto extends CreateCardDto {
  /** Karta egasi (Citizen) ni sahifadan to'g'ridan-to'g'ri yaratish yoki qisman boyitish */
  @IsOptional()
  @ValidateNested()
  @Type(() => InlineCitizenInputDto)
  owner?: InlineCitizenInputDto;

  /** Kartani joriy fuqaroga biriktirilganligidan ajratish */
  @IsOptional()
  @IsBoolean()
  detach_citizen?: boolean;
}

import {
  ArrayMinSize,
  IsArray,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  ValidateIf,
} from 'class-validator';

import type { ApplicationRowColor } from '../applications-realtime.service';

export class UpdateRowColorDto {
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined && value !== '')
  @IsString({ message: 'Rang matn ko‘rinishida bo‘lishi kerak' })
  @Matches(/^[a-zA-Z0-9_-]{1,40}$/, {
    message: 'Rang kodi noto‘g‘ri formatda',
  })
  row_color?: ApplicationRowColor | null;
}

export class BulkUpdateRowColorDto {
  @IsArray({ message: 'Arizalar ID ro‘yxati massiv bo‘lishi kerak' })
  @ArrayMinSize(1, { message: 'Kamida bitta ariza tanlanishi shart' })
  @IsUUID('all', { each: true, message: 'Ariza ID formati noto‘g‘ri' })
  ids: string[];

  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined && value !== '')
  @IsString({ message: 'Rang matn ko‘rinishida bo‘lishi kerak' })
  @Matches(/^[a-zA-Z0-9_-]{1,40}$/, {
    message: 'Rang kodi noto‘g‘ri formatda',
  })
  row_color?: ApplicationRowColor | null;
}

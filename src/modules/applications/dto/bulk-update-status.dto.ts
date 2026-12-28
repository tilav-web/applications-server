import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';

export class BulkUpdateStatusDto {
  @IsArray({ message: 'Arizalar ID ro‘yxati massiv bo‘lishi kerak' })
  @ArrayMinSize(1, { message: 'Kamida bitta ariza tanlanishi shart' })
  @ArrayMaxSize(200, { message: 'Bir martada ko‘pi bilan 200 ta arizani o‘zgartirish mumkin' })
  @ArrayUnique({ message: 'Ariza ID lari takrorlanmasligi kerak' })
  @IsUUID('all', { each: true, message: 'Ariza ID formati noto‘g‘ri' })
  ids: string[];

  @IsUUID('all', { message: 'Status ID formati noto‘g‘ri' })
  status_id: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000, { message: 'Izoh 2000 belgidan oshmasligi kerak' })
  note?: string;
}

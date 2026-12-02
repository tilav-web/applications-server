import { Type } from 'class-transformer';
import {
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateNeighborhoodDto {
  @IsNotEmpty({ message: 'Mahalla nomi bo‘sh bo‘lishi mumkin emas' })
  @IsString()
  @MaxLength(150)
  name: string;

  @IsNotEmpty({ message: 'Tuman ID kiritilishi shart' })
  @IsUUID('4', { message: 'Tuman ID to‘g‘ri formatda bo‘lishi kerak' })
  district_id: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({}, { message: 'Sektor raqam bo‘lishi kerak' })
  @Min(1)
  @Max(4)
  sector?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({}, { message: 'Kenglik (latitude) raqam bo‘lishi kerak' })
  @Min(-90)
  @Max(90)
  latitude?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({}, { message: 'Uzunlik (longitude) raqam bo‘lishi kerak' })
  @Min(-180)
  @Max(180)
  longitude?: number | null;
}

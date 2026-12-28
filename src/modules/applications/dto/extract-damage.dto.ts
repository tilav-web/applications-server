import { IsString, MaxLength } from 'class-validator';

export class ExtractDamageDto {
  @IsString({ message: 'Matn kiritilishi shart' })
  @MaxLength(20000, { message: 'Matn 20000 belgidan oshmasligi kerak' })
  text: string;
}

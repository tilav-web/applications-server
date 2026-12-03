import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
} from 'class-validator';

export const MAX_BULK_DOCX_RECORDS = 500;

export class BulkGenerateDocxDto {
  @IsNotEmpty({ message: 'Shablon tanlanishi shart' })
  @IsUUID('all', { message: 'Shablon ID formati noto‘g‘ri' })
  templateId: string;

  @IsNotEmpty({ message: 'Alifbo tanlanishi shart' })
  @IsIn(['lotin', 'krill'], { message: "Alifbo faqat 'lotin' yoki 'krill' bo‘lishi mumkin" })
  script: 'lotin' | 'krill';

  @IsOptional()
  @IsIn(['ids', 'filter'], { message: "Tanlash rejimi 'ids' yoki 'filter' bo‘lishi kerak" })
  selectionMode?: 'ids' | 'filter';

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_BULK_DOCX_RECORDS, {
    message: `Bir martada ko‘pi bilan ${MAX_BULK_DOCX_RECORDS} ta yozuv tanlash mumkin`,
  })
  @IsUUID('all', { each: true, message: 'ID formati noto‘g‘ri' })
  ids?: string[];

  @IsOptional()
  @IsObject()
  filters?: Record<string, unknown>;

  @IsOptional()
  @IsString()
  reportTitle?: string;

  @IsOptional()
  @IsString()
  reportDate?: string;

  @IsOptional()
  @IsObject()
  customData?: Record<string, string>;
}

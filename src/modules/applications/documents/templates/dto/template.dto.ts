import { IsBoolean, IsEnum, IsNotEmpty, IsOptional, IsString } from 'class-validator';

import { TemplateScope } from '../../../../../common/enums/template-scope.enum';

export class CreateTemplateDto {
  @IsNotEmpty({ message: 'Shablon nomi kiritilishi shart' })
  @IsString()
  title: string;

  @IsOptional()
  @IsString()
  title_krill?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsString()
  category?: string;

  @IsOptional()
  @IsEnum(TemplateScope, { message: 'Shablon turi (template_scope) noto‘g‘ri' })
  template_scope?: TemplateScope;
}

export class UpdateTemplateDto {
  @IsOptional()
  @IsString()
  title?: string;

  @IsOptional()
  @IsString()
  title_krill?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsString()
  category?: string;

  @IsOptional()
  @IsEnum(TemplateScope, { message: 'Shablon turi (template_scope) noto‘g‘ri' })
  template_scope?: TemplateScope;

  @IsOptional()
  @IsBoolean()
  is_active?: boolean;
}

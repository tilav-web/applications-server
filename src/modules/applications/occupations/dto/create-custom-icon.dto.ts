import { IsOptional, IsString } from 'class-validator';

export class CreateCustomIconDto {
  @IsString()
  svg: string;

  @IsOptional()
  @IsString()
  name?: string;
}

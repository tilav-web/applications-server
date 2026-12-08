import { IsBoolean, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class CreateRejectionReasonDto {
  @IsNotEmpty({ message: 'Rad etish sababi nomi majburiy' })
  @IsString()
  @MaxLength(255)
  name: string;

  @IsOptional()
  @IsBoolean()
  is_active?: boolean;
}

export class UpdateRejectionReasonDto {
  @IsOptional()
  @IsString()
  @MaxLength(255)
  name?: string;

  @IsOptional()
  @IsBoolean()
  is_active?: boolean;
}

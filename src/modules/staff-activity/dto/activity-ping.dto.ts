import { IsOptional, IsString, MaxLength } from 'class-validator';

export class ActivityPingDto {
  @IsOptional()
  @IsString()
  @MaxLength(40)
  section?: string;
}

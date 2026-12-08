import { IsBoolean, IsUUID } from 'class-validator';

export class ToggleExternalSystemDto {
  @IsUUID('all', { message: 'Tashqi tizim ID formati noto‘g‘ri' })
  external_system_id: string;

  @IsBoolean({ message: 'entered qiymati boolean bo‘lishi kerak' })
  entered: boolean;
}

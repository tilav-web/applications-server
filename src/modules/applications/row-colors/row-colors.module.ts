import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AuthModule } from '../../auth/auth.module';
import { ApplicationRowColorItem } from './application-row-color.entity';
import { RowColorsController } from './row-colors.controller';
import { RowColorsService } from './row-colors.service';

@Module({
  imports: [TypeOrmModule.forFeature([ApplicationRowColorItem]), AuthModule],
  controllers: [RowColorsController],
  providers: [RowColorsService],
  exports: [RowColorsService, TypeOrmModule],
})
export class RowColorsModule {}

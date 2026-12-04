import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AuthModule } from '../../../auth/auth.module';
import { PhoneEntity } from '../../../intelligence/entities/phone.entity';
import { User } from '../../../users/user.entity';
import { Citizen } from '../../citizens/citizen.entity';
import { Card } from './card.entity';
import { CardPhone } from './card-phone.entity';
import { CardsController } from './cards.controller';
import { CardsService } from './cards.service';
import { CardsExcelService } from './export/cards-excel.service';

@Module({
  imports: [TypeOrmModule.forFeature([Card, CardPhone, PhoneEntity, Citizen, User]), AuthModule],
  controllers: [CardsController],
  providers: [CardsService, CardsExcelService],
  exports: [CardsService, CardsExcelService],
})
export class CardsModule {}

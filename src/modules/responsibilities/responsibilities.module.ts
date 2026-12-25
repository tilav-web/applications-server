import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { Crime } from '../applications/crimes/crime.entity';
import { CrimeMethod } from '../applications/crimes/methods/crime-method.entity';
import { Auth } from '../auth/auth.entity';
import { AuthModule } from '../auth/auth.module';
import { User } from '../users/user.entity';
import { ResponsibilitiesController } from './responsibilities.controller';
import { ResponsibilitiesService } from './responsibilities.service';
import { ResponsibilityMatchService } from './responsibility-match.service';
import { UserResponsibility } from './user-responsibility.entity';

/** Global: moslik qoidasi bildirishnomalar va uchala ro'yxatda ishlatiladi */
@Global()
@Module({
  imports: [
    TypeOrmModule.forFeature([UserResponsibility, User, Auth, Crime, CrimeMethod]),
    AuthModule,
  ],
  controllers: [ResponsibilitiesController],
  providers: [ResponsibilitiesService, ResponsibilityMatchService],
  exports: [ResponsibilitiesService, ResponsibilityMatchService],
})
export class ResponsibilitiesModule {}

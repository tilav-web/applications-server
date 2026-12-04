import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { Application } from '../applications/application.entity';
import { ApplicationStatusHistory } from '../applications/application-status-history.entity';
import { Crime } from '../applications/crimes/crime.entity';
import { DecisionType } from '../applications/decision-types/decision-type.entity';
import { District } from '../applications/districts/district.entity';
import { Neighborhood } from '../applications/neighborhoods/neighborhood.entity';
import { ApplicationStatus } from '../applications/statuses/application-status.entity';
import { AuthModule } from '../auth/auth.module';
import { DetectedCrimesModule } from '../detected-crimes/detected-crimes.module';
import { InvestigatingOrgan } from '../detected-crimes/entities/investigating-organ.entity';
import { Investigator } from '../detected-crimes/entities/investigator.entity';
import { User } from '../users/user.entity';
import { CriminalCasesController } from './criminal-cases.controller';
import { CriminalCasesService } from './criminal-cases.service';
import { CriminalCasesImportService } from './criminal-cases-import.service';
import { CriminalCase } from './entities/criminal-case.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      CriminalCase,
      Application,
      ApplicationStatus,
      ApplicationStatusHistory,
      DecisionType,
      District,
      Neighborhood,
      Crime,
      InvestigatingOrgan,
      Investigator,
      User,
    ]),
    AuthModule,
    DetectedCrimesModule,
  ],
  controllers: [CriminalCasesController],
  providers: [CriminalCasesService, CriminalCasesImportService],
  exports: [CriminalCasesService, CriminalCasesImportService],
})
export class CriminalCasesModule {}

import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { ApplicationsModule } from '../applications/applications.module';
import { ApplicationDamage } from '../applications/damages/application-damage.entity';
import { Transfer } from '../applications/transfers/transfer.entity';
import { Citizen } from '../applications/citizens/citizen.entity';
import { Crime } from '../applications/crimes/crime.entity';
import { CrimeMethod } from '../applications/crimes/methods/crime-method.entity';
import { District } from '../applications/districts/district.entity';
import { Neighborhood } from '../applications/neighborhoods/neighborhood.entity';
import { ApplicationStatus } from '../applications/statuses/application-status.entity';
import { SuspectFieldConfig } from '../applications/suspect-fields/suspect-field-config.entity';
import { Card } from '../applications/transfers/cards/card.entity';
import { AuthModule } from '../auth/auth.module';
import { User } from '../users/user.entity';
import { DetectedCrimeStatusesService } from './detected-crime-statuses.service';
import {
  DetectedCrimesController,
  DetectedCrimeStatusesController,
  DetectionSourcesController,
  InvestigatingOrgansController,
  InvestigatorsController,
} from './detected-crimes.controller';
import { DetectedCrimesService } from './detected-crimes.service';
import { DetectedCrimesImportService } from './detected-crimes-import.service';
import { DetectedCrimesImportTemplateService } from './detected-crimes-import-template.service';
import { DetectionSourcesService } from './detection-sources.service';
import { DetectedCrime } from './entities/detected-crime.entity';
import { DetectedCrimeEvidence } from './entities/detected-crime-evidence.entity';
import { DetectedCrimeStatus } from './entities/detected-crime-status.entity';
import { DetectedCrimeSuspect } from './entities/detected-crime-suspect.entity';
import { DetectionSource } from './entities/detection-source.entity';
import { InvestigatingOrgan } from './entities/investigating-organ.entity';
import { Investigator } from './entities/investigator.entity';
import { InvestigatingOrgansService } from './investigating-organs.service';
import { InvestigatorsService } from './investigators.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      DetectionSource,
      DetectedCrimeStatus,
      DetectedCrime,
      DetectedCrimeSuspect,
      DetectedCrimeEvidence,
      InvestigatingOrgan,
      Investigator,
      ApplicationStatus,
      District,
      Neighborhood,
      Crime,
      CrimeMethod,
      SuspectFieldConfig,
      Citizen,
      Card,
      User,
      Transfer,
      ApplicationDamage,
    ]),
    AuthModule,
    ApplicationsModule,
  ],
  controllers: [
    DetectionSourcesController,
    DetectedCrimeStatusesController,
    InvestigatingOrgansController,
    InvestigatorsController,
    DetectedCrimesController,
  ],
  providers: [
    DetectionSourcesService,
    DetectedCrimeStatusesService,
    InvestigatingOrgansService,
    InvestigatorsService,
    DetectedCrimesService,
    DetectedCrimesImportTemplateService,
    DetectedCrimesImportService,
  ],
  exports: [
    DetectionSourcesService,
    DetectedCrimeStatusesService,
    InvestigatingOrgansService,
    InvestigatorsService,
    DetectedCrimesService,
    DetectedCrimesImportTemplateService,
    DetectedCrimesImportService,
  ],
})
export class DetectedCrimesModule {}

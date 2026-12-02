import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { Citizen } from '../applications/citizens/citizen.entity';
import { Crime } from '../applications/crimes/crime.entity';
import { DecisionType } from '../applications/decision-types/decision-type.entity';
import { District } from '../applications/districts/district.entity';
import { Neighborhood } from '../applications/neighborhoods/neighborhood.entity';
import { ApplicationStatus } from '../applications/statuses/application-status.entity';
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
      DecisionType,
      Citizen,
      User,
    ]),
    AuthModule,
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
    DetectedCrimesImportService,
  ],
  exports: [
    DetectionSourcesService,
    DetectedCrimeStatusesService,
    InvestigatingOrgansService,
    InvestigatorsService,
    DetectedCrimesService,
    DetectedCrimesImportService,
  ],
})
export class DetectedCrimesModule {}

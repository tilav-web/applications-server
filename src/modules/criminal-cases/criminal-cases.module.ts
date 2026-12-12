import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { Application } from '../applications/application.entity';
import { ApplicationsModule } from '../applications/applications.module';
import { ApplicationDamage } from '../applications/damages/application-damage.entity';
import { Transfer } from '../applications/transfers/transfer.entity';
import { ApplicationStatusHistory } from '../applications/application-status-history.entity';
import { Crime } from '../applications/crimes/crime.entity';
import { CrimeMethod } from '../applications/crimes/methods/crime-method.entity';
import { District } from '../applications/districts/district.entity';
import { Neighborhood } from '../applications/neighborhoods/neighborhood.entity';
import { ApplicationStatus } from '../applications/statuses/application-status.entity';
import { Card } from '../applications/transfers/cards/card.entity';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { DetectedCrimesModule } from '../detected-crimes/detected-crimes.module';
import { DetectedCrime } from '../detected-crimes/entities/detected-crime.entity';
import { InvestigatingOrgan } from '../detected-crimes/entities/investigating-organ.entity';
import { Investigator } from '../detected-crimes/entities/investigator.entity';
import { PhoneEntity } from '../intelligence/entities/phone.entity';
import { User } from '../users/user.entity';
import { CriminalCasesController } from './criminal-cases.controller';
import { CriminalCasesService } from './criminal-cases.service';
import { CriminalCasesEnrichmentService } from './criminal-cases-enrichment.service';
import { CriminalCasesImportService } from './criminal-cases-import.service';
import { CriminalCasesStatisticsService } from './criminal-cases-statistics.service';
import { CriminalCase } from './entities/criminal-case.entity';
import { CriminalCaseCard } from './entities/criminal-case-card.entity';
import { CriminalCasePhone } from './entities/criminal-case-phone.entity';

@Module({
  imports: [
    AuditModule,
    TypeOrmModule.forFeature([
      CriminalCase,
      CriminalCaseCard,
      CriminalCasePhone,
      Application,
      ApplicationStatus,
      ApplicationStatusHistory,
      District,
      Neighborhood,
      Crime,
      CrimeMethod,
      Card,
      PhoneEntity,
      InvestigatingOrgan,
      Investigator,
      User,
      DetectedCrime,
      Transfer,
      ApplicationDamage,
    ]),
    AuthModule,
    ApplicationsModule,
    DetectedCrimesModule,
  ],
  controllers: [CriminalCasesController],
  providers: [
    CriminalCasesService,
    CriminalCasesImportService,
    CriminalCasesEnrichmentService,
    CriminalCasesStatisticsService,
  ],
  exports: [
    CriminalCasesService,
    CriminalCasesImportService,
    CriminalCasesEnrichmentService,
    CriminalCasesStatisticsService,
  ],
})
export class CriminalCasesModule {}

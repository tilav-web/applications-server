import { Injectable, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { Application } from '../applications/application.entity';
import { Citizen } from '../applications/citizens/citizen.entity';
import { Bank } from '../applications/transfers/banks/bank.entity';
import { Card } from '../applications/transfers/cards/card.entity';
import { CardPhone } from '../applications/transfers/cards/card-phone.entity';
import { PaymentProvider } from '../applications/transfers/payment_providers/payment_provider.entity';
import { Transfer } from '../applications/transfers/transfer.entity';
import { DetectedCrime } from '../detected-crimes/entities/detected-crime.entity';
import { DetectedCrimeEvidence } from '../detected-crimes/entities/detected-crime-evidence.entity';
import { DetectedCrimeSuspect } from '../detected-crimes/entities/detected-crime-suspect.entity';
import { FinancialFlowService } from '../financial-flow/financial-flow.service';
import { User } from '../users/user.entity';
import { DigitalIdentifierEntity } from './entities/digital-identifier.entity';
import { EntityApplicationLink } from './entities/entity-application-link.entity';
import { PhoneEntity } from './entities/phone.entity';
import type {
  DetectedCrimeLinkItem,
  FullDossierResponse,
  GlobalSearchResponse,
  INetworkGraph,
  LiveRadarResponse,
} from './intelligence.types';
import { IntelligenceBindingService } from './intelligence-binding.service';
import { IntelligenceDossierService } from './intelligence-dossier.service';
import { IntelligenceGraphService } from './intelligence-graph.service';
import { IntelligenceSearchService } from './intelligence-search.service';
import { IntelligenceSyncService } from './intelligence-sync.service';

@Injectable()
export class IntelligenceService {
  private readonly searchService: IntelligenceSearchService;
  private readonly dossierService: IntelligenceDossierService;
  private readonly bindingService: IntelligenceBindingService;
  private readonly graphService: IntelligenceGraphService;

  constructor(
    @InjectRepository(PhoneEntity)
    phoneRepo: Repository<PhoneEntity>,
    @InjectRepository(DigitalIdentifierEntity)
    identifierRepo: Repository<DigitalIdentifierEntity>,
    @InjectRepository(EntityApplicationLink)
    linkRepo: Repository<EntityApplicationLink>,
    @InjectRepository(Citizen)
    citizenRepo: Repository<Citizen>,
    @InjectRepository(Card)
    cardRepo: Repository<Card>,
    @InjectRepository(Bank)
    bankRepo: Repository<Bank>,
    @InjectRepository(PaymentProvider)
    providerRepo: Repository<PaymentProvider>,
    @InjectRepository(Transfer)
    transferRepo: Repository<Transfer>,
    @InjectRepository(Application)
    appRepo: Repository<Application>,
    @InjectRepository(User)
    userRepo: Repository<User>,
    syncService: IntelligenceSyncService,
    financialFlowService: FinancialFlowService,
    @Optional()
    @InjectRepository(DetectedCrime)
    detectedCrimeRepo?: Repository<DetectedCrime>,
    @Optional()
    @InjectRepository(DetectedCrimeSuspect)
    detectedCrimeSuspectRepo?: Repository<DetectedCrimeSuspect>,
    @Optional()
    @InjectRepository(DetectedCrimeEvidence)
    detectedCrimeEvidenceRepo?: Repository<DetectedCrimeEvidence>,
    @Optional()
    @InjectRepository(CardPhone)
    cardPhoneRepo?: Repository<CardPhone>,
    @Optional() injectedSearch?: IntelligenceSearchService,
    @Optional() injectedDossier?: IntelligenceDossierService,
    @Optional() injectedBinding?: IntelligenceBindingService,
    @Optional() injectedGraph?: IntelligenceGraphService,
  ) {
    this.searchService =
      injectedSearch ??
      new IntelligenceSearchService(
        phoneRepo,
        identifierRepo,
        linkRepo,
        citizenRepo,
        cardRepo,
        transferRepo,
        appRepo,
        userRepo,
        financialFlowService,
        detectedCrimeRepo,
        detectedCrimeSuspectRepo,
        detectedCrimeEvidenceRepo,
      );

    this.dossierService =
      injectedDossier ??
      new IntelligenceDossierService(
        phoneRepo,
        identifierRepo,
        linkRepo,
        citizenRepo,
        cardRepo,
        transferRepo,
        appRepo,
        userRepo,
        financialFlowService,
      );

    this.bindingService =
      injectedBinding ??
      new IntelligenceBindingService(
        phoneRepo,
        identifierRepo,
        linkRepo,
        citizenRepo,
        cardRepo,
        bankRepo,
        providerRepo,
        transferRepo,
        appRepo,
        userRepo,
        syncService,
        financialFlowService,
        cardPhoneRepo,
      );

    this.graphService =
      injectedGraph ??
      new IntelligenceGraphService(
        phoneRepo,
        identifierRepo,
        linkRepo,
        citizenRepo,
        cardRepo,
        transferRepo,
        appRepo,
        userRepo,
        financialFlowService,
        this.dossierService,
        this.searchService,
      );
  }

  async globalSearch(
    rawQuery: string,
    category?: string,
    limit = 30,
    currentUser?: JwtAccessPayload,
  ): Promise<GlobalSearchResponse> {
    return this.searchService.globalSearch(rawQuery, category, limit, currentUser);
  }

  async checkRadar(
    type: string,
    rawValue: string,
    excludeAppId?: string,
    currentUser?: JwtAccessPayload,
  ): Promise<LiveRadarResponse> {
    return this.searchService.checkRadar(type, rawValue, excludeAppId, currentUser);
  }

  async findDetectedCrimesForEntities(
    entities: Parameters<IntelligenceSearchService['findDetectedCrimesForEntities']>[0],
    currentUser?: JwtAccessPayload,
  ): Promise<DetectedCrimeLinkItem[]> {
    return this.searchService.findDetectedCrimesForEntities(entities, currentUser);
  }

  async getCitizenDossier(
    citizenId: string,
    currentUser?: JwtAccessPayload,
  ): Promise<FullDossierResponse> {
    return this.dossierService.getCitizenDossier(citizenId, currentUser);
  }

  async getCardDossier(
    cardId: string,
    currentUser?: JwtAccessPayload,
  ): Promise<FullDossierResponse> {
    return this.dossierService.getCardDossier(cardId, currentUser);
  }

  async getPhoneDossier(
    phoneId: string,
    currentUser?: JwtAccessPayload,
  ): Promise<FullDossierResponse> {
    return this.dossierService.getPhoneDossier(phoneId, currentUser);
  }

  async getIdentifierDossier(
    identifierId: string,
    currentUser?: JwtAccessPayload,
  ): Promise<FullDossierResponse> {
    return this.dossierService.getIdentifierDossier(identifierId, currentUser);
  }

  async addPhoneToCitizen(
    citizenId: string,
    dto: Parameters<IntelligenceBindingService['addPhoneToCitizen']>[1],
    currentUser?: JwtAccessPayload,
  ) {
    return this.bindingService.addPhoneToCitizen(citizenId, dto, currentUser);
  }

  async removePhoneFromCitizen(phoneId: string, currentUser?: JwtAccessPayload) {
    return this.bindingService.removePhoneFromCitizen(phoneId, currentUser);
  }

  async addCardToCitizen(
    citizenId: string,
    dto: Parameters<IntelligenceBindingService['addCardToCitizen']>[1],
    currentUser?: JwtAccessPayload,
  ) {
    return this.bindingService.addCardToCitizen(citizenId, dto, currentUser);
  }

  async unlinkCardFromCitizen(cardId: string, currentUser?: JwtAccessPayload) {
    return this.bindingService.unlinkCardFromCitizen(cardId, currentUser);
  }

  async addIdentifierToCitizen(
    citizenId: string,
    dto: Parameters<IntelligenceBindingService['addIdentifierToCitizen']>[1],
    currentUser?: JwtAccessPayload,
  ) {
    return this.bindingService.addIdentifierToCitizen(citizenId, dto, currentUser);
  }

  async removeIdentifierFromCitizen(identifierId: string, currentUser?: JwtAccessPayload) {
    return this.bindingService.removeIdentifierFromCitizen(identifierId, currentUser);
  }

  async bindEntityToCitizen(
    dto: Parameters<IntelligenceBindingService['bindEntityToCitizen']>[0],
    currentUser?: JwtAccessPayload,
  ) {
    return this.bindingService.bindEntityToCitizen(dto, currentUser);
  }

  async createTransitTransfer(
    dto: Parameters<IntelligenceBindingService['createTransitTransfer']>[0],
    currentUser?: JwtAccessPayload,
  ) {
    return this.bindingService.createTransitTransfer(dto, currentUser);
  }

  async linkCitizenRoleToApplication(
    dto: Parameters<IntelligenceBindingService['linkCitizenRoleToApplication']>[0],
    currentUser?: JwtAccessPayload,
  ) {
    return this.bindingService.linkCitizenRoleToApplication(dto, currentUser);
  }

  async confirmProbableMatch(
    dto: Parameters<IntelligenceBindingService['confirmProbableMatch']>[0],
    currentUser?: JwtAccessPayload,
  ) {
    return this.bindingService.confirmProbableMatch(dto, currentUser);
  }

  async expandGraphNode(
    nodeType: string,
    entityId: string,
    currentUser?: JwtAccessPayload,
  ): Promise<INetworkGraph> {
    return this.graphService.expandGraphNode(nodeType, entityId, currentUser);
  }

  async getEnhancedApplicationIntelligence(applicationId: string, currentUser?: JwtAccessPayload) {
    return this.graphService.getEnhancedApplicationIntelligence(applicationId, currentUser);
  }

  buildMicroStats(
    apps: Parameters<IntelligenceDossierService['buildMicroStats']>[0],
    transfers: Parameters<IntelligenceDossierService['buildMicroStats']>[1],
  ) {
    return this.dossierService.buildMicroStats(apps, transfers);
  }
}

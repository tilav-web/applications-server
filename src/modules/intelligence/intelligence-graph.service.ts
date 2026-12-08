import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Not, Repository } from 'typeorm';

import { ApplicationRepeatType } from '../../common/enums/appeal-classification.enum';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import {
  buildDualScriptLikeParam,
  normalizeForDualScriptSearch,
  sqlDualScriptLike,
} from '../../common/utils/dual-script-search.util';
import { Application } from '../applications/application.entity';
import { Citizen } from '../applications/citizens/citizen.entity';
import { Card } from '../applications/transfers/cards/card.entity';
import { Transfer } from '../applications/transfers/transfer.entity';
import { FinancialFlowService } from '../financial-flow/financial-flow.service';
import { User } from '../users/user.entity';
import { DigitalIdentifierEntity } from './entities/digital-identifier.entity';
import { EntityApplicationLink, EntityLinkRole } from './entities/entity-application-link.entity';
import { PhoneEntity } from './entities/phone.entity';
import type {
  DossierApplicationItem,
  INetworkEdge,
  INetworkGraph,
  INetworkNode,
  MultiHopChainItem,
  ProbableMatchItem,
} from './intelligence.types';
import { IntelligenceBaseService } from './intelligence-base.service';
import { IntelligenceDossierService } from './intelligence-dossier.service';
import { IntelligenceSearchService } from './intelligence-search.service';
import {
  formatPhoneDisplay,
  getIdentifierTypeLabel,
  isLinkableIdentifierType,
} from './utils/identifier-normalizer.util';

const FRAUD_LINK_ROLES: ReadonlySet<EntityLinkRole> = new Set(['SUSPECT', 'DROPPER', 'TRANSIT']);

function isFraudLinkRole(role?: string | null): boolean {
  return Boolean(role && FRAUD_LINK_ROLES.has(role as EntityLinkRole));
}

@Injectable()
export class IntelligenceGraphService extends IntelligenceBaseService {
  constructor(
    @InjectRepository(PhoneEntity)
    private readonly phoneRepo: Repository<PhoneEntity>,
    @InjectRepository(DigitalIdentifierEntity)
    private readonly identifierRepo: Repository<DigitalIdentifierEntity>,
    @InjectRepository(EntityApplicationLink)
    linkRepo: Repository<EntityApplicationLink>,
    @InjectRepository(Citizen)
    private readonly citizenRepo: Repository<Citizen>,
    @InjectRepository(Card)
    private readonly cardRepo: Repository<Card>,
    @InjectRepository(Transfer)
    private readonly transferRepo: Repository<Transfer>,
    @InjectRepository(Application)
    appRepo: Repository<Application>,
    @InjectRepository(User)
    userRepo: Repository<User>,
    financialFlowService: FinancialFlowService,
    private readonly dossierService: IntelligenceDossierService,
    private readonly searchService: IntelligenceSearchService,
  ) {
    super(linkRepo, appRepo, userRepo, financialFlowService);
  }

  async expandGraphNode(
    nodeType: string,
    entityId: string,
    currentUser?: JwtAccessPayload,
  ): Promise<INetworkGraph> {
    const t = nodeType.toUpperCase();
    if (t === 'CITIZEN') {
      const d = await this.dossierService.getCitizenDossier(entityId, currentUser);
      return d.networkGraph;
    }
    if (t === 'CARD') {
      const d = await this.dossierService.getCardDossier(entityId, currentUser);
      return d.networkGraph;
    }
    if (t === 'PHONE') {
      const d = await this.dossierService.getPhoneDossier(entityId, currentUser);
      return d.networkGraph;
    }
    if (t === 'IDENTIFIER') {
      const d = await this.dossierService.getIdentifierDossier(entityId, currentUser);
      return d.networkGraph;
    }
    if (t === 'APPLICATION') {
      const app = await this.appRepo.findOne({
        where: { id: entityId, is_deleted: false },
        relations: { citizen: true, district: true, transfer: true },
      });
      if (!app) return { nodes: [], edges: [] };

      const permCtx = await this.getUserPermissionsContext(currentUser);
      if (
        permCtx.isDistrictOfficer &&
        (!app.district_id || !permCtx.assignedDistrictIds.includes(app.district_id))
      ) {
        return { nodes: [], edges: [] };
      }

      const links = await this.linkRepo.find({
        where: { application_id: app.id },
        relations: { card: { bank: true }, phone: true, identifier: true, citizen: true },
      });

      const nodes = new Map<string, INetworkNode>();
      const edges: INetworkEdge[] = [];
      const centerId = `application:${app.id}`;

      nodes.set(centerId, {
        id: centerId,
        entityId: app.id,
        nodeType: 'APPLICATION',
        label: `№ ${app.application_number || 'Raqamsiz'}`,
        sublabel: app.district?.name || 'Ariza',
        role: 'APPLICATION',
        riskScore: 0,
        appsCount: 1,
        amount: app.transfer?.amount ? Number(app.transfer.amount) : 0,
        targetRoute: `/applications/${app.id}`,
      });

      for (const l of links) {
        if (l.citizen) {
          const cid = `citizen:${l.citizen.id}`;
          nodes.set(cid, {
            id: cid,
            entityId: l.citizen.id,
            nodeType: 'CITIZEN',
            label: this.formatCitizenFullName(l.citizen),
            sublabel: l.role,
            role: l.role === 'VICTIM' ? 'VICTIM' : 'SUSPECT',
            riskScore: l.role === 'VICTIM' ? 15 : 75,
            appsCount: 1,
            targetRoute: `/citizens/${l.citizen.id}`,
          });
          edges.push({
            id: `exp_${centerId}_${cid}`,
            from: centerId,
            to: cid,
            relationType: l.role === 'VICTIM' ? 'VICTIM_LINK' : 'SUSPECT_CLUE',
            label: l.role,
          });
        }
        if (l.card) {
          const crdId = `card:${l.card.id}`;
          nodes.set(crdId, {
            id: crdId,
            entityId: l.card.id,
            nodeType: 'CARD',
            label: this.formatCardDisplay(l.card.card_number, l.card.masked_number),
            sublabel: l.card.bank?.name || 'Karta',
            role: l.role === 'DROPPER' || l.role === 'SUSPECT' ? 'DROPPER' : 'VICTIM',
            riskScore: l.role === 'DROPPER' ? 80 : 15,
            appsCount: 1,
            targetRoute: `/cards/${l.card.id}`,
          });
          edges.push({
            id: `exp_${centerId}_${crdId}`,
            from: centerId,
            to: crdId,
            relationType: l.role === 'DROPPER' ? 'SUSPECT_CLUE' : 'VICTIM_LINK',
            label: l.role === 'DROPPER' ? 'Dropper karta' : 'Karta',
          });
        }
        if (l.phone) {
          const pid = `phone:${l.phone.id}`;
          nodes.set(pid, {
            id: pid,
            entityId: l.phone.id,
            nodeType: 'PHONE',
            label: l.phone.formatted_number || l.phone.phone_number,
            sublabel: l.phone.operator || 'Telefon',
            role: l.role === 'SUSPECT' ? 'SUSPECT' : 'VICTIM',
            riskScore: l.role === 'SUSPECT' ? 75 : 10,
            appsCount: 1,
            targetRoute: `/dossier/phone/${l.phone.id}`,
          });
          edges.push({
            id: `exp_${centerId}_${pid}`,
            from: centerId,
            to: pid,
            relationType: l.role === 'SUSPECT' ? 'SUSPECT_CLUE' : 'VICTIM_LINK',
            label: l.role === 'SUSPECT' ? 'Gumonlanuvchi tel' : 'Telefon',
          });
        }
        if (l.identifier) {
          const iid = `identifier:${l.identifier.id}`;
          nodes.set(iid, {
            id: iid,
            entityId: l.identifier.id,
            nodeType: 'IDENTIFIER',
            label: l.identifier.raw_value,
            sublabel: l.identifier.type_label || l.identifier.type,
            role: 'SUSPECT',
            riskScore: 80,
            appsCount: 1,
            targetRoute: `/dossier/identifier/${l.identifier.id}`,
          });
          edges.push({
            id: `exp_${centerId}_${iid}`,
            from: centerId,
            to: iid,
            relationType: 'SUSPECT_CLUE',
            label: l.identifier.type_label || 'Iz',
          });
        }
      }

      return { nodes: Array.from(nodes.values()), edges };
    }

    return { nodes: [], edges: [] };
  }

  // ===========================================================================
  // 9. ANIQLANGAN JINOYATLAR (DETECTED CRIMES) BILAN FIRIBGAR KESISHMALARI
  // ===========================================================================

  async getEnhancedApplicationIntelligence(applicationId: string, currentUser?: JwtAccessPayload) {
    const permCtx = await this.getUserPermissionsContext(currentUser);

    const currentAppMeta = await this.appRepo.findOne({
      where: { id: applicationId },
      select: { id: true, repeat_type: true, root_application_id: true },
    });
    const currentRootId = currentAppMeta?.root_application_id || applicationId;
    const isCurrentDuplicate = currentAppMeta?.repeat_type === ApplicationRepeatType.DUPLICATE;

    const currentLinksRaw = await this.linkRepo.find({
      where: { application_id: applicationId },
      relations: {
        card: { bank: true, citizen: true },
        phone: { citizen: true },
        identifier: { citizen: true },
        citizen: true,
      },
    });

    // Erkin tavsiflar (telegram_bio, other_info) avtomatik bog'liqlikka kirmaydi
    const currentLinks = currentLinksRaw.filter(
      (l) => !l.identifier || isLinkableIdentifierType(l.identifier.type),
    );

    const cardIds = Array.from(
      new Set(currentLinks.map((l) => l.card_id).filter((id): id is string => Boolean(id))),
    );
    const phoneIds = Array.from(
      new Set(currentLinks.map((l) => l.phone_id).filter((id): id is string => Boolean(id))),
    );
    const identIds = Array.from(
      new Set(currentLinks.map((l) => l.identifier_id).filter((id): id is string => Boolean(id))),
    );
    const citIds = Array.from(
      new Set(currentLinks.map((l) => l.citizen_id).filter((id): id is string => Boolean(id))),
    );

    const curCardRoleMap = new Map<string, Set<EntityLinkRole>>();
    const curPhoneRoleMap = new Map<string, Set<EntityLinkRole>>();
    const curIdentRoleMap = new Map<string, Set<EntityLinkRole>>();
    const curCitRoleMap = new Map<string, Set<EntityLinkRole>>();
    const addRole = (map: Map<string, Set<EntityLinkRole>>, k: string, r: EntityLinkRole) => {
      if (!map.has(k)) map.set(k, new Set());
      map.get(k)!.add(r);
    };
    for (const cl of currentLinks) {
      if (cl.card_id) addRole(curCardRoleMap, cl.card_id, cl.role);
      if (cl.phone_id) addRole(curPhoneRoleMap, cl.phone_id, cl.role);
      if (cl.identifier_id) addRole(curIdentRoleMap, cl.identifier_id, cl.role);
      if (cl.citizen_id) addRole(curCitRoleMap, cl.citizen_id, cl.role);
    }

    const hasFraudRoleInSet = (roles?: Set<EntityLinkRole>): boolean =>
      Boolean(roles && Array.from(roles).some((r) => isFraudLinkRole(r)));

    // Boshqa arizalardagi mosliklar (faqat firibgar/dropper/tranzit yoki rol to'qnashuvi!)
    const rawOtherLinks =
      cardIds.length || phoneIds.length || identIds.length || citIds.length
        ? await this.linkRepo.find({
            where: [
              ...(cardIds.length
                ? [{ card_id: In(cardIds), application_id: Not(applicationId) }]
                : []),
              ...(phoneIds.length
                ? [{ phone_id: In(phoneIds), application_id: Not(applicationId) }]
                : []),
              ...(identIds.length
                ? [{ identifier_id: In(identIds), application_id: Not(applicationId) }]
                : []),
              ...(citIds.length
                ? [{ citizen_id: In(citIds), application_id: Not(applicationId) }]
                : []),
            ],
            relations: {
              card: { bank: true, citizen: true },
              phone: { citizen: true },
              identifier: { citizen: true },
              citizen: true,
            },
          })
        : [];

    // Qoida: VICTIM ↔ VICTIM shovqinini chiqarib tashlash!
    const candidateOtherLinks = rawOtherLinks.filter((ol) => {
      if (ol.identifier && !isLinkableIdentifierType(ol.identifier.type)) return false;
      const otherIsFraud = isFraudLinkRole(ol.role);
      const curIsFraud =
        (ol.card_id ? hasFraudRoleInSet(curCardRoleMap.get(ol.card_id)) : false) ||
        (ol.phone_id ? hasFraudRoleInSet(curPhoneRoleMap.get(ol.phone_id)) : false) ||
        (ol.identifier_id ? hasFraudRoleInSet(curIdentRoleMap.get(ol.identifier_id)) : false) ||
        (ol.citizen_id ? hasFraudRoleInSet(curCitRoleMap.get(ol.citizen_id)) : false);
      return otherIsFraud || curIsFraud;
    });

    const otherAppIdsAll = Array.from(new Set(candidateOtherLinks.map((ol) => ol.application_id)));
    const otherAppsLoaded = await this.loadDetailedApplications(otherAppIdsAll);

    // Bir xil hodisaning DUPLICATE arizasini chiqarib tashlash
    const isSameChainDuplicate = (app: Application): boolean => {
      const otherRootId = app.root_application_id || app.id;
      const otherIsDup = app.repeat_type === ApplicationRepeatType.DUPLICATE;
      return (isCurrentDuplicate || otherIsDup) && otherRootId === currentRootId;
    };

    const otherAppMap = new Map<string, Application>();
    for (const oa of otherAppsLoaded) {
      if (!isSameChainDuplicate(oa)) {
        otherAppMap.set(oa.id, oa);
      }
    }

    const otherLinks = candidateOtherLinks.filter((ol) => otherAppMap.has(ol.application_id));

    // Multi-Hop: FAQAT firibgar/dropper/tranzit obyektlaridan boshlab 2-qadam zanjir topamiz
    // (Jabrlanuvchining o'zining 2-kartasi hech qachon multi-hop sifatida chiqmaydi!)
    const fraudLinks = currentLinks.filter((cl) => isFraudLinkRole(cl.role));
    const discoveredFraudOwnerCitizenIds = new Set<string>();
    const fraudCardIds = new Set<string>();
    const fraudPhoneDigits: string[] = [];
    const fraudCardNumbers: string[] = [];
    const fraudIdentifierValues: string[] = [];

    for (const fl of fraudLinks) {
      if (fl.citizen_id) discoveredFraudOwnerCitizenIds.add(fl.citizen_id);
      if (fl.card?.citizen_id) discoveredFraudOwnerCitizenIds.add(fl.card.citizen_id);
      if (fl.phone?.citizen_id) discoveredFraudOwnerCitizenIds.add(fl.phone.citizen_id);
      if (fl.identifier?.citizen_id) discoveredFraudOwnerCitizenIds.add(fl.identifier.citizen_id);

      if (fl.card_id) fraudCardIds.add(fl.card_id);
      if (fl.card?.card_number) fraudCardNumbers.push(fl.card.card_number);
      if (fl.phone?.phone_number) fraudPhoneDigits.push(fl.phone.phone_number);
      if (fl.identifier?.normalized_value) {
        fraudIdentifierValues.push(fl.identifier.normalized_value);
      }
    }

    const multiHopChains: MultiHopChainItem[] = [];
    const directMatchedAppIds = new Set(otherLinks.map((ol) => ol.application_id));
    directMatchedAppIds.add(applicationId);

    // Multi-Hop A: Firibgar/Dropper shaxsning BOSHQA kartalari, telefonlari va raqamli izlari
    if (discoveredFraudOwnerCitizenIds.size > 0) {
      const ownerIdsArr = Array.from(discoveredFraudOwnerCitizenIds);
      const [ownerExtraCards, ownerExtraPhones, ownerExtraIdents] = await Promise.all([
        this.cardRepo.find({
          where: { citizen_id: In(ownerIdsArr) },
          relations: { citizen: true },
        }),
        this.phoneRepo.find({
          where: { citizen_id: In(ownerIdsArr) },
          relations: { citizen: true },
        }),
        this.identifierRepo.find({
          where: { citizen_id: In(ownerIdsArr) },
          relations: { citizen: true },
        }),
      ]);

      const extraCardIds = ownerExtraCards.map((c) => c.id).filter((id) => !cardIds.includes(id));
      const extraPhoneIds = ownerExtraPhones
        .map((p) => p.id)
        .filter((id) => !phoneIds.includes(id));
      const extraIdentIds = ownerExtraIdents
        .filter((i) => isLinkableIdentifierType(i.type))
        .map((i) => i.id)
        .filter((id) => !identIds.includes(id));

      if (extraCardIds.length || extraPhoneIds.length || extraIdentIds.length) {
        const hopLinks = await this.linkRepo.find({
          where: [
            ...(extraCardIds.length ? [{ card_id: In(extraCardIds) }] : []),
            ...(extraPhoneIds.length ? [{ phone_id: In(extraPhoneIds) }] : []),
            ...(extraIdentIds.length ? [{ identifier_id: In(extraIdentIds) }] : []),
          ],
          relations: {
            card: { citizen: true },
            phone: { citizen: true },
            identifier: { citizen: true },
          },
        });

        const hopAppIds = Array.from(
          new Set(
            hopLinks.map((hl) => hl.application_id).filter((aid) => !directMatchedAppIds.has(aid)),
          ),
        );
        const hopApps = await this.loadDetailedApplications(hopAppIds);
        const hopAppMap = new Map(
          hopApps.filter((a) => !isSameChainDuplicate(a)).map((a) => [a.id, a]),
        );

        for (const hl of hopLinks) {
          const tApp = hopAppMap.get(hl.application_id);
          if (!tApp) continue;
          if (multiHopChains.some((m) => m.target_application.id === tApp.id)) continue;

          const ownerCit = hl.card?.citizen || hl.phone?.citizen || hl.identifier?.citizen;
          const viaLabel = hl.card
            ? `Karta: ${this.formatCardDisplay(hl.card.card_number, hl.card.masked_number)}`
            : hl.phone
              ? `Tel: ${hl.phone.formatted_number || hl.phone.phone_number}`
              : `${hl.identifier?.type_label || 'Raqamli iz'}: ${hl.identifier?.raw_value}`;

          const viaEntity = hl.card
            ? { type: 'card', label: viaLabel, route: `/cards/${hl.card.id}` }
            : hl.phone
              ? { type: 'phone', label: viaLabel, route: `/dossier/phone/${hl.phone.id}` }
              : {
                  type: 'identifier',
                  label: viaLabel,
                  route: `/dossier/identifier/${hl.identifier!.id}`,
                };

          multiHopChains.push({
            target_application: this.toDossierAppItem(
              tApp,
              hl.role,
              'MULTI_HOP',
              [`Firibgar/dropper egasining boshqa rekviziti (${viaLabel}) orqali zanjir`],
              permCtx,
            ),
            hops_count: 2,
            chain_steps: [
              'Joriy ariza',
              ownerCit ? this.formatCitizenFullName(ownerCit) : 'Dropper / Gumonlanuvchi',
              viaLabel,
              `Ariza № ${tApp.application_number || 'Raqamsiz'}`,
            ],
            intermediate_entities: [
              ...(ownerCit
                ? [
                    {
                      type: 'citizen',
                      label: this.formatCitizenFullName(ownerCit),
                      route: `/citizens/${ownerCit.id}`,
                    },
                  ]
                : []),
              viaEntity,
            ],
          });
        }
      }
    }

    // Multi-Hop B: Tranzit pul o'tkazmalari (Dropper Karta 1 -> Tranzit Karta 2 / Kripto -> Boshqa ariza)
    if (fraudCardIds.size > 0) {
      const fCardArr = Array.from(fraudCardIds);
      const transitTransfers = await this.transferRepo.find({
        where: [{ sender_card_id: In(fCardArr) }, { receiver_card_id: In(fCardArr) }],
        relations: {
          sender_card: true,
          receiver_card: true,
          receiver_identifier: true,
        },
        take: 100,
      });

      const transitCardIds = new Set<string>();
      const transitIdentIds = new Set<string>();
      const transitViaMap = new Map<
        string,
        { fromLabel: string; toLabel: string; toRoute: string; toType: string }
      >();

      for (const tr of transitTransfers) {
        if (tr.sender_card_id && fraudCardIds.has(tr.sender_card_id)) {
          const fromLabel = this.formatCardDisplay(
            tr.sender_card?.card_number,
            tr.sender_card?.masked_number,
          );
          if (
            tr.receiver_card_id &&
            !fraudCardIds.has(tr.receiver_card_id) &&
            !cardIds.includes(tr.receiver_card_id)
          ) {
            transitCardIds.add(tr.receiver_card_id);
            transitViaMap.set(`card:${tr.receiver_card_id}`, {
              fromLabel,
              toLabel: this.formatCardDisplay(
                tr.receiver_card?.card_number,
                tr.receiver_card?.masked_number,
              ),
              toRoute: `/cards/${tr.receiver_card_id}`,
              toType: 'card',
            });
          }
          if (
            tr.receiver_identifier_id &&
            !identIds.includes(tr.receiver_identifier_id) &&
            tr.receiver_identifier &&
            isLinkableIdentifierType(tr.receiver_identifier.type)
          ) {
            transitIdentIds.add(tr.receiver_identifier_id);
            transitViaMap.set(`ident:${tr.receiver_identifier_id}`, {
              fromLabel,
              toLabel: `${tr.receiver_identifier.type_label || tr.receiver_identifier.type}: ${tr.receiver_identifier.raw_value}`,
              toRoute: `/dossier/identifier/${tr.receiver_identifier_id}`,
              toType: 'identifier',
            });
          }
        }
      }

      if (transitCardIds.size > 0 || transitIdentIds.size > 0) {
        const transitLinks = await this.linkRepo.find({
          where: [
            ...(transitCardIds.size > 0 ? [{ card_id: In(Array.from(transitCardIds)) }] : []),
            ...(transitIdentIds.size > 0
              ? [{ identifier_id: In(Array.from(transitIdentIds)) }]
              : []),
          ],
        });
        const transitAppIds = Array.from(
          new Set(
            transitLinks
              .filter((tl) => isFraudLinkRole(tl.role))
              .map((tl) => tl.application_id)
              .filter(
                (aid) =>
                  !directMatchedAppIds.has(aid) &&
                  !multiHopChains.some((m) => m.target_application.id === aid),
              ),
          ),
        );
        if (transitAppIds.length > 0) {
          const transitApps = await this.loadDetailedApplications(transitAppIds);
          const transitAppMap = new Map(
            transitApps.filter((a) => !isSameChainDuplicate(a)).map((a) => [a.id, a]),
          );
          for (const tl of transitLinks) {
            if (!isFraudLinkRole(tl.role)) continue;
            const tApp = transitAppMap.get(tl.application_id);
            if (!tApp) continue;
            if (multiHopChains.some((m) => m.target_application.id === tApp.id)) continue;

            const viaKey = tl.card_id ? `card:${tl.card_id}` : `ident:${tl.identifier_id}`;
            const via = transitViaMap.get(viaKey);
            if (!via) continue;

            multiHopChains.push({
              target_application: this.toDossierAppItem(
                tApp,
                tl.role,
                'MULTI_HOP',
                [`Tranzit pul oqimi: ${via.fromLabel} ➔ ${via.toLabel}`],
                permCtx,
              ),
              hops_count: 2,
              chain_steps: [
                'Joriy ariza',
                via.fromLabel,
                via.toLabel,
                `Ariza № ${tApp.application_number || 'Raqamsiz'}`,
              ],
              intermediate_entities: [
                {
                  type: via.toType,
                  label: via.toLabel,
                  route: via.toRoute,
                },
              ],
            });
          }
        }
      }
    }

    // Probable matches: biriktirilmagan dropper kartaning full_name bo'yicha ehtimoliy egasi
    const probableMatches: ProbableMatchItem[] = [];
    const seenProbCardIds = new Set<string>();
    for (const fl of fraudLinks) {
      const card = fl.card;
      if (!card || card.citizen_id || !card.full_name || seenProbCardIds.has(card.id)) continue;
      seenProbCardIds.add(card.id);
      const parts = card.full_name
        .trim()
        .split(/\s+/)
        .filter((w) => w.length >= 3);
      if (parts.length < 2) continue;
      const p0Norm = normalizeForDualScriptSearch(parts[0]);
      const p1Norm = normalizeForDualScriptSearch(parts[1]);
      if (!p0Norm || !p1Norm) continue;

      const candidateCitizens = await this.citizenRepo
        .createQueryBuilder('c')
        .leftJoinAndSelect('c.district', 'district')
        .where(
          `(${sqlDualScriptLike('c.full_name', 'p0Dual')} AND ${sqlDualScriptLike('c.full_name', 'p1Dual')})`,
          {
            p0Dual: buildDualScriptLikeParam(parts[0]),
            p1Dual: buildDualScriptLikeParam(parts[1]),
          },
        )
        .take(5)
        .getMany();

      for (const cand of candidateCitizens) {
        probableMatches.push({
          id: `prob_app_card_${card.id}_${cand.id}`,
          match_type: 'CARD_OWNER_NAME',
          confidence: 88,
          title: `${this.formatCardDisplay(card.card_number, card.masked_number)} ↔ ${this.formatCitizenFullName(cand)}`,
          subtitle: `Kartadagi F.I.Sh.: "${card.full_name}" · ${cand.passport ? `Pasport: ${cand.passport}` : cand.phone_number ? formatPhoneDisplay(cand.phone_number) : cand.district?.name || 'Fuqaro'}`,
          reason: `Dropper kartadagi "${card.full_name}" yozuvi bazadagi fuqaro profiliga mos keldi (hali rasman biriktirilmagan).`,
          target_entity_type: 'citizen',
          target_entity_id: cand.id,
          target_route: `/citizens/${cand.id}`,
          linked_apps_count: 0,
          total_amount: 0,
          confirm_action: {
            action_type: 'LINK_CITIZEN_TO_CARD',
            citizen_id: cand.id,
            card_id: card.id,
          },
        });
      }
    }

    // Aniqlangan jinoyatlar bilan kesishma
    const detectedCrimeRelations = await this.searchService.findDetectedCrimesForEntities(
      {
        citizenIds: Array.from(discoveredFraudOwnerCitizenIds),
        cardNumbers: fraudCardNumbers,
        phoneDigits: fraudPhoneDigits,
        identifierValues: fraudIdentifierValues,
      },
      currentUser,
    );

    // Network Graph for Application (faqat firibgar / rol-to'qnashuvi kesishmalarini ulaymiz)
    const baseExpand = await this.expandGraphNode('APPLICATION', applicationId, currentUser);
    const nodes = new Map<string, INetworkNode>(baseExpand.nodes.map((n) => [n.id, n]));
    const edges: INetworkEdge[] = [...baseExpand.edges];

    const centerNode = nodes.get(`application:${applicationId}`);
    if (centerNode) centerNode.isCenter = true;

    for (const ol of otherLinks) {
      const oa = otherAppMap.get(ol.application_id);
      if (!oa) continue;
      const restricted =
        permCtx.isDistrictOfficer &&
        (!oa.district_id || !permCtx.assignedDistrictIds.includes(oa.district_id));
      const oaNodeId = `application:${oa.id}`;
      if (!nodes.has(oaNodeId)) {
        nodes.set(oaNodeId, {
          id: oaNodeId,
          entityId: oa.id,
          nodeType: 'APPLICATION',
          label: restricted ? 'Boshqa tuman' : `№ ${oa.application_number || 'Raqamsiz'}`,
          sublabel: restricted ? 'Boshqa tuman arizasi' : oa.district?.name || oa.status || 'Ariza',
          role: 'APPLICATION',
          riskScore: 0,
          appsCount: 1,
          amount: oa.transfer?.amount ? Number(oa.transfer.amount) : 0,
          targetRoute: `/applications/${oa.id}`,
        });
      }

      const bridgeId = ol.card_id
        ? `card:${ol.card_id}`
        : ol.phone_id
          ? `phone:${ol.phone_id}`
          : ol.identifier_id
            ? `identifier:${ol.identifier_id}`
            : ol.citizen_id
              ? `citizen:${ol.citizen_id}`
              : null;

      if (bridgeId && nodes.has(bridgeId)) {
        const edgeId = `rel_${bridgeId}_${oaNodeId}`;
        if (!edges.some((e) => e.id === edgeId)) {
          edges.push({
            id: edgeId,
            from: bridgeId,
            to: oaNodeId,
            relationType:
              ol.role === 'SUSPECT' || ol.role === 'DROPPER' || ol.role === 'TRANSIT'
                ? 'SUSPECT_CLUE'
                : 'VICTIM_LINK',
            label:
              ol.role === 'DROPPER'
                ? 'Dropper'
                : ol.role === 'SUSPECT'
                  ? 'Gumonlanuvchi'
                  : ol.role === 'TRANSIT'
                    ? 'Tranzit'
                    : 'Rol toʻqnashuvi',
          });
        }
      }
    }

    // Telefon va Raqamli izlar ro'yxati — FAQAT gumonlanuvchi/dropper/tranzit yoki rol to'qnashuvi!
    // (Jabrlanuvchining oddiy telefoni boshqa jabrlanuvchi sifatida chiqarilmaydi!)
    const seenClueKeys = new Set<string>();
    const clueRelations = [
      ...currentLinks
        .filter((l) => {
          if (!l.phone) return false;
          const matchingOther = otherLinks.filter((ol) => ol.phone_id === l.phone_id);
          return isFraudLinkRole(l.role) || matchingOther.some((ol) => isFraudLinkRole(ol.role));
        })
        .map((l) => {
          const dedupKey = `phone:${l.phone!.id}`;
          if (seenClueKeys.has(dedupKey)) return null;
          seenClueKeys.add(dedupKey);
          const matchingOther = otherLinks.filter((ol) => ol.phone_id === l.phone_id);
          const seenOtherAppIds = new Set<string>();
          return {
            id: l.phone!.id,
            entity_type: 'phone' as const,
            label: l.role === 'VICTIM' ? 'Telefon (Rol toʻqnashuvi)' : 'Gumonlanuvchi telefoni',
            value: l.phone!.formatted_number || formatPhoneDisplay(l.phone!.phone_number),
            operator: l.phone!.operator,
            role_in_current_app: l.role,
            owner_citizen: l.phone!.citizen
              ? {
                  id: l.phone!.citizen.id,
                  full_name: this.formatCitizenFullName(l.phone!.citizen),
                }
              : null,
            target_route: `/dossier/phone/${l.phone!.id}`,
            linked_applications: matchingOther
              .map((mo) => {
                if (seenOtherAppIds.has(mo.application_id)) return null;
                seenOtherAppIds.add(mo.application_id);
                const oa = otherAppMap.get(mo.application_id);
                if (!oa) return null;
                const isCrossRole = isFraudLinkRole(l.role) !== isFraudLinkRole(mo.role);
                return this.toDossierAppItem(
                  oa,
                  mo.role,
                  mo.source,
                  [isCrossRole ? 'Rol toʻqnashuvi (Telefon)' : 'Bir xil gumonlanuvchi telefoni'],
                  permCtx,
                );
              })
              .filter((x): x is DossierApplicationItem => Boolean(x)),
          };
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x)),
      ...currentLinks
        .filter((l) => l.identifier && isLinkableIdentifierType(l.identifier.type))
        .map((l) => {
          const dedupKey = `ident:${l.identifier!.id}`;
          if (seenClueKeys.has(dedupKey)) return null;
          seenClueKeys.add(dedupKey);
          const matchingOther = otherLinks.filter((ol) => ol.identifier_id === l.identifier_id);
          const seenOtherAppIds = new Set<string>();
          return {
            id: l.identifier!.id,
            entity_type: 'identifier' as const,
            label: l.identifier!.type_label || getIdentifierTypeLabel(l.identifier!.type),
            value: l.identifier!.raw_value,
            operator: null,
            role_in_current_app: l.role,
            owner_citizen: l.identifier!.citizen
              ? {
                  id: l.identifier!.citizen.id,
                  full_name: this.formatCitizenFullName(l.identifier!.citizen),
                }
              : null,
            target_route: `/dossier/identifier/${l.identifier!.id}`,
            linked_applications: matchingOther
              .map((mo) => {
                if (seenOtherAppIds.has(mo.application_id)) return null;
                seenOtherAppIds.add(mo.application_id);
                const oa = otherAppMap.get(mo.application_id);
                return oa
                  ? this.toDossierAppItem(
                      oa,
                      mo.role,
                      mo.source,
                      [`Bir xil ${l.identifier!.type_label || 'belgi'}`],
                      permCtx,
                    )
                  : null;
              })
              .filter((x): x is DossierApplicationItem => Boolean(x)),
          };
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x)),
    ];

    return {
      clue_relations: clueRelations,
      multi_hop_chains: multiHopChains,
      probable_matches: probableMatches,
      detected_crime_relations: detectedCrimeRelations,
      network_graph: {
        nodes: Array.from(nodes.values()),
        edges,
      },
    };
  }
}

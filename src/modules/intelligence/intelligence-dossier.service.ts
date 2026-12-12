import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ILike, In, IsNull, Not, Repository } from 'typeorm';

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
  CoOccurringClueItem,
  DossierApplicationItem,
  FullDossierResponse,
  INetworkEdge,
  INetworkNode,
  MultiHopChainItem,
  ProbableMatchItem,
} from './intelligence.types';
import { IntelligenceBaseService } from './intelligence-base.service';
import { formatPhoneDisplay, getIdentifierTypeLabel } from './utils/identifier-normalizer.util';

@Injectable()
export class IntelligenceDossierService extends IntelligenceBaseService {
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
  ) {
    super(linkRepo, appRepo, userRepo, financialFlowService);
  }

  private async computeCoOccurringClues(
    appIds: string[],
    excludeKeys: Set<string>,
  ): Promise<CoOccurringClueItem[]> {
    if (appIds.length === 0) return [];

    const allLinksInApps = await this.linkRepo.find({
      where: { application_id: In(appIds) },
      relations: {
        card: { citizen: true, bank: true },
        phone: { citizen: true },
        identifier: { citizen: true },
        citizen: true,
      },
    });

    const clueMap = new Map<
      string,
      {
        item: CoOccurringClueItem;
        apps: Set<string>;
      }
    >();

    for (const l of allLinksInApps) {
      if (l.card) {
        const key = `card:${l.card.id}`;
        if (!excludeKeys.has(key)) {
          if (!clueMap.has(key)) {
            clueMap.set(key, {
              apps: new Set(),
              item: {
                id: l.card.id,
                entity_type: 'card',
                type_label: l.card.bank?.name || 'Plastik karta',
                value: this.formatCardDisplay(l.card.card_number, l.card.masked_number),
                owner_name: l.card.citizen
                  ? this.formatCitizenFullName(l.card.citizen)
                  : l.card.full_name || null,
                shared_apps_count: 0,
                role: l.role,
                target_route: `/cards/${l.card.id}`,
              },
            });
          }
          clueMap.get(key)!.apps.add(l.application_id);
        }
      }

      if (l.phone) {
        const key = `phone:${l.phone.id}`;
        if (!excludeKeys.has(key)) {
          if (!clueMap.has(key)) {
            clueMap.set(key, {
              apps: new Set(),
              item: {
                id: l.phone.id,
                entity_type: 'phone',
                type_label: l.phone.operator || 'Telefon raqam',
                value:
                  l.phone.formatted_number ||
                  formatPhoneDisplay(l.phone.phone_number) ||
                  l.phone.phone_number,
                owner_name: l.phone.citizen ? this.formatCitizenFullName(l.phone.citizen) : null,
                shared_apps_count: 0,
                role: l.role,
                target_route: `/dossier/phone/${l.phone.id}`,
              },
            });
          }
          clueMap.get(key)!.apps.add(l.application_id);
        }
      }

      if (l.identifier) {
        const key = `identifier:${l.identifier.id}`;
        if (!excludeKeys.has(key)) {
          if (!clueMap.has(key)) {
            clueMap.set(key, {
              apps: new Set(),
              item: {
                id: l.identifier.id,
                entity_type: 'identifier',
                type_label: l.identifier.type_label || getIdentifierTypeLabel(l.identifier.type),
                value: l.identifier.raw_value,
                owner_name: l.identifier.citizen
                  ? this.formatCitizenFullName(l.identifier.citizen)
                  : null,
                shared_apps_count: 0,
                role: l.role,
                target_route: `/dossier/identifier/${l.identifier.id}`,
              },
            });
          }
          clueMap.get(key)!.apps.add(l.application_id);
        }
      }
    }

    return Array.from(clueMap.values())
      .map((entry) => ({
        ...entry.item,
        shared_apps_count: entry.apps.size,
      }))
      .sort((a, b) => b.shared_apps_count - a.shared_apps_count)
      .slice(0, 30);
  }

  async getCitizenDossier(
    citizenId: string,
    currentUser?: JwtAccessPayload,
  ): Promise<FullDossierResponse> {
    const citizen = await this.citizenRepo.findOne({
      where: { id: citizenId },
      relations: {
        district: true,
        neighborhood: true,
        occupation_category: true,
        occupation: true,
        workplace: {
          district: true,
          neighborhood: true,
          occupation_category: true,
        },
      },
    });

    if (!citizen) {
      throw new NotFoundException(`Fuqaro (ID: ${citizenId}) topilmadi`);
    }

    const permCtx = await this.getUserPermissionsContext(currentUser);

    const [ownedCards, ownedPhones, ownedIdentifiers] = await Promise.all([
      this.cardRepo.find({
        where: { citizen_id: citizen.id },
        relations: { bank: true, citizen: true },
        order: { created_at: 'DESC' },
      }),
      this.phoneRepo.find({
        where: { citizen_id: citizen.id },
        order: { is_primary: 'DESC', created_at: 'DESC' },
      }),
      this.identifierRepo.find({
        where: { citizen_id: citizen.id },
        order: { created_at: 'DESC' },
      }),
    ]);

    const cardIds = ownedCards.map((c) => c.id);
    const phoneIds = ownedPhones.map((p) => p.id);
    const identIds = ownedIdentifiers.map((i) => i.id);

    // Tier 1: Aniq bog'langan arizalar (Fuqaro + uning barcha kartalari, telefonlari va raqamli izlari bo'yicha)
    const directLinks = await this.linkRepo.find({
      where: [
        { citizen_id: citizen.id },
        ...(cardIds.length ? [{ card_id: In(cardIds) }] : []),
        ...(phoneIds.length ? [{ phone_id: In(phoneIds) }] : []),
        ...(identIds.length ? [{ identifier_id: In(identIds) }] : []),
      ],
      relations: { card: true, phone: true, identifier: true },
    });

    const appReasonsMap = new Map<
      string,
      { role: EntityLinkRole; source: string; reasons: Set<string> }
    >();

    const rolePriority: Record<EntityLinkRole, number> = {
      SUSPECT: 5,
      DROPPER: 4,
      TRANSIT: 3,
      VICTIM: 2,
      WITNESS: 1,
      RELATED: 0,
    };

    for (const l of directLinks) {
      if (!appReasonsMap.has(l.application_id)) {
        appReasonsMap.set(l.application_id, {
          role: l.role,
          source: l.source,
          reasons: new Set(),
        });
      }
      const entry = appReasonsMap.get(l.application_id)!;
      if (rolePriority[l.role] > rolePriority[entry.role]) {
        entry.role = l.role;
      }
      if (l.source !== 'AUTO_SYNC') {
        entry.source = l.source;
      }

      if (l.card) {
        entry.reasons.add(
          `Karta: ${this.formatCardDisplay(l.card.card_number, l.card.masked_number)} (${l.role})`,
        );
      } else if (l.phone) {
        entry.reasons.add(
          `Telefon: ${l.phone.formatted_number || l.phone.phone_number} (${l.role})`,
        );
      } else if (l.identifier) {
        entry.reasons.add(
          `${l.identifier.type_label || l.identifier.type}: ${l.identifier.raw_value}`,
        );
      } else {
        entry.reasons.add(l.note || 'Fuqaro profili biriktirilgan');
      }
    }

    const directAppIds = Array.from(appReasonsMap.keys());
    const directAppEntities = await this.loadDetailedApplications(directAppIds);

    const directApplications: DossierApplicationItem[] = directAppEntities.map((app) => {
      const meta = appReasonsMap.get(app.id)!;
      return this.toDossierAppItem(app, meta.role, meta.source, Array.from(meta.reasons), permCtx);
    });

    // Fuqaroning kartalaridagi barcha Kirim/Chiqim O'tkazmalar
    const rawTransfers = cardIds.length
      ? await this.transferRepo.find({
          where: [
            { sender_card_id: In(cardIds) },
            { receiver_card_id: In(cardIds) },
            { card_id: In(cardIds) },
          ],
          relations: {
            payment_provider: true,
            sender_card: { bank: true, citizen: true },
            receiver_card: { bank: true, citizen: true },
            application: true,
            custom_fields: true,
          },
          order: { created_at: 'DESC' },
        })
      : [];

    const ownedCardSet = new Set(cardIds);
    const transfers = this.mapTransfersForCardSet(rawTransfers, ownedCardSet);

    // Tier 2: Zanjirli (2-3 qadamli) bog'liqliklar (Counterparty kartalar va ularning egalari orqali)
    const counterpartyCardIds = new Set<string>();
    const cardToViaCard = new Map<string, Card>();

    for (const tr of rawTransfers) {
      if (tr.sender_card_id && !ownedCardSet.has(tr.sender_card_id) && tr.receiver_card) {
        counterpartyCardIds.add(tr.sender_card_id);
        cardToViaCard.set(tr.sender_card_id, tr.receiver_card);
      }
      if (tr.receiver_card_id && !ownedCardSet.has(tr.receiver_card_id) && tr.sender_card) {
        counterpartyCardIds.add(tr.receiver_card_id);
        cardToViaCard.set(tr.receiver_card_id, tr.sender_card);
      }
    }

    const multiHopChains: MultiHopChainItem[] = [];
    if (counterpartyCardIds.size > 0) {
      const hopLinks = await this.linkRepo.find({
        where: { card_id: In(Array.from(counterpartyCardIds)) },
        relations: { card: { citizen: true } },
      });

      const hopAppIds = Array.from(
        new Set(hopLinks.map((hl) => hl.application_id).filter((aid) => !appReasonsMap.has(aid))),
      );

      if (hopAppIds.length > 0) {
        const hopApps = await this.loadDetailedApplications(hopAppIds);
        const hopAppMap = new Map(hopApps.map((a) => [a.id, a]));

        for (const hl of hopLinks) {
          if (appReasonsMap.has(hl.application_id)) continue;
          const targetApp = hopAppMap.get(hl.application_id);
          if (!targetApp || !hl.card) continue;
          if (multiHopChains.some((m) => m.target_application.id === targetApp.id)) continue;

          const ownCard = cardToViaCard.get(hl.card.id);
          const ownCardLabel = ownCard
            ? this.formatCardDisplay(ownCard.card_number, ownCard.masked_number)
            : 'Fuqaro kartasi';
          const cpLabel = this.formatCardDisplay(hl.card.card_number, hl.card.masked_number);

          multiHopChains.push({
            target_application: this.toDossierAppItem(
              targetApp,
              hl.role,
              'MULTI_HOP',
              [`Tranzit zanjir: ${ownCardLabel} ➔ ${cpLabel}`],
              permCtx,
            ),
            hops_count: 2,
            chain_steps: [
              this.formatCitizenFullName(citizen),
              ownCardLabel,
              cpLabel,
              `Ariza № ${targetApp.application_number || 'Raqamsiz'}`,
            ],
            intermediate_entities: [
              {
                type: 'card',
                label: cpLabel,
                route: `/cards/${hl.card.id}`,
              },
            ],
          });
        }
      }
    }

    this.assertDossierDistrictAccess(permCtx, {
      citizenDistrictId: citizen.district_id,
      directApps: directAppEntities,
      multiHopChains,
    });

    // Tier 3: Ehtimoliy mosliklar (Karta full_name === Fuqaro F.I.O, lekin citizen_id biriktirilmagan!)
    const probableMatches: ProbableMatchItem[] = [];
    const nameTokens = (citizen.full_name || '')
      .trim()
      .split(/\s+/)
      .filter((w) => w.length >= 2);
    if (nameTokens.length >= 2) {
      const t0Raw = nameTokens[0];
      const t1Raw = nameTokens[1];
      const fNorm = this.normalizePersonName(t1Raw);
      const lNorm = this.normalizePersonName(t0Raw);

      if (fNorm.length >= 2 && lNorm.length >= 2) {
        const unlinkedCards = await this.cardRepo.find({
          where: [
            { citizen_id: IsNull(), full_name: ILike(`%${t0Raw}%`) },
            { citizen_id: IsNull(), full_name: ILike(`%${t1Raw}%`) },
          ],
          relations: { bank: true },
          take: 30,
        });

        for (const uc of unlinkedCards) {
          const ucNorm = this.normalizePersonName(uc.full_name);
          if (ucNorm.includes(fNorm) && ucNorm.includes(lNorm)) {
            const ucLinks = await this.linkRepo.find({
              where: { card_id: uc.id },
              relations: { application: { transfer: true } },
            });
            const validLinks = ucLinks.filter((l) => l.application && !l.application.is_deleted);
            const loss = validLinks.reduce(
              (s, l) => s + Number(l.application?.transfer?.amount || 0),
              0,
            );

            probableMatches.push({
              id: `prob_card_${uc.id}`,
              match_type: 'CARD_OWNER_NAME',
              confidence: 88,
              title: this.formatCardDisplay(uc.card_number, uc.masked_number),
              subtitle: `Kartadagi F.I.O: "${uc.full_name}" · ${uc.bank?.name || 'Bank'}`,
              reason: `Plastik kartada yozilgan "${uc.full_name}" ismi ushbu fuqaroning F.I.Sh. bilan mos kelmoqda, ammo karta profilga rasman biriktirilmagan.`,
              target_entity_type: 'card',
              target_entity_id: uc.id,
              target_route: `/cards/${uc.id}`,
              linked_apps_count: new Set(validLinks.map((l) => l.application_id)).size,
              total_amount: loss,
              confirm_action: {
                action_type: 'BIND_CARD_TO_CITIZEN',
                citizen_id: citizen.id,
                card_id: uc.id,
              },
            });
          }
        }
      }
    }

    // Co-occurring clues
    const excludeSet = new Set<string>([
      `citizen:${citizen.id}`,
      ...cardIds.map((id) => `card:${id}`),
      ...phoneIds.map((id) => `phone:${id}`),
      ...identIds.map((id) => `identifier:${id}`),
    ]);
    const coOccurringClues = await this.computeCoOccurringClues(directAppIds, excludeSet);
    const evidenceFiles = this.extractEvidenceFiles(directAppEntities);
    const stats = this.buildMicroStats(directApplications, transfers);

    // Ikki rejimli Graf: 1) To'liq Bog'liqliklar Xaritasi (NetworkGraph), 2) Moliyaviy Oqim (FinancialGraph)
    const networkGraph = this.buildCitizenNetworkGraph(
      citizen,
      stats,
      ownedCards,
      ownedPhones,
      ownedIdentifiers,
      directApplications,
      probableMatches,
      rawTransfers,
    );

    const allGraphCards = [
      ...ownedCards,
      ...rawTransfers.map((t) => t.sender_card).filter((c): c is Card => Boolean(c)),
      ...rawTransfers.map((t) => t.receiver_card).filter((c): c is Card => Boolean(c)),
    ];
    const financialGraph = this.buildFinancialSubgraph(allGraphCards, rawTransfers, ownedCardSet);

    return {
      entityType: 'citizen',
      canMutate: permCtx.canMutate,
      citizen: citizen as unknown as Record<string, unknown>,
      ownedCards: ownedCards as unknown as Record<string, unknown>[],
      ownedPhones: ownedPhones as unknown as Record<string, unknown>[],
      ownedIdentifiers: ownedIdentifiers as unknown as Record<string, unknown>[],
      stats,
      directApplications,
      multiHopChains,
      probableMatches,
      transfers,
      coOccurringClues,
      evidenceFiles,
      networkGraph,
      financialGraph,
    };
  }

  async getCardDossier(
    cardId: string,
    currentUser?: JwtAccessPayload,
  ): Promise<FullDossierResponse> {
    const card = await this.cardRepo.findOne({
      where: { id: cardId },
      relations: {
        bank: true,
        citizen: { district: true, neighborhood: true },
        card_phones: {
          phone: {
            citizen: { district: true, neighborhood: true },
          },
        },
      },
    });

    if (!card) {
      throw new NotFoundException(`Karta (ID: ${cardId}) topilmadi`);
    }

    const sortedCardPhones = [...(card.card_phones || [])].sort((a, b) => {
      if (a.is_active !== b.is_active) return a.is_active ? -1 : 1;
      const tA = a.created_at ? new Date(a.created_at).getTime() : 0;
      const tB = b.created_at ? new Date(b.created_at).getTime() : 0;
      return tB - tA;
    });
    card.card_phones = sortedCardPhones;

    const permCtx = await this.getUserPermissionsContext(currentUser);

    const directLinks = await this.linkRepo.find({
      where: { card_id: card.id },
    });

    const rolePriority: Record<EntityLinkRole, number> = {
      SUSPECT: 5,
      DROPPER: 4,
      TRANSIT: 3,
      VICTIM: 2,
      WITNESS: 1,
      RELATED: 0,
    };

    const appRoleMap = new Map<string, { role: EntityLinkRole; source: string; note?: string }>();
    for (const l of directLinks) {
      const existing = appRoleMap.get(l.application_id);
      if (!existing || rolePriority[l.role] > rolePriority[existing.role]) {
        appRoleMap.set(l.application_id, {
          role: l.role,
          source: l.source,
          note: l.note || existing?.note || undefined,
        });
      }
    }

    const allCardTransfers = await this.transferRepo.find({
      where: [{ sender_card_id: card.id }, { receiver_card_id: card.id }, { card_id: card.id }],
      relations: {
        payment_provider: true,
        sender_card: { bank: true, citizen: true },
        receiver_card: { bank: true, citizen: true },
        application: true,
        custom_fields: true,
      },
      order: { created_at: 'DESC' },
    });
    // O'chirilgan (soft-delete) arizalarga tegishli o'tkazmalar dosye, statistika va grafga kirmaydi
    const rawTransfers = allCardTransfers.filter((tr) => !tr.application?.is_deleted);

    for (const tr of rawTransfers) {
      if (tr.application_id && !appRoleMap.has(tr.application_id)) {
        appRoleMap.set(tr.application_id, {
          role: tr.receiver_card_id === card.id ? 'DROPPER' : 'VICTIM',
          source: 'TRANSFER',
        });
      }
    }

    const directAppIds = Array.from(appRoleMap.keys());
    const directAppEntities = await this.loadDetailedApplications(directAppIds);
    const directApplications = directAppEntities.map((app) => {
      const m = appRoleMap.get(app.id)!;
      return this.toDossierAppItem(
        app,
        m.role,
        m.source,
        [m.note || (m.role === 'DROPPER' ? 'Qabul qiluvchi karta' : 'Joʻnatuvchi karta')],
        permCtx,
      );
    });

    const cardSet = new Set([card.id]);
    const transfers = this.mapTransfersForCardSet(rawTransfers, cardSet);

    // Tier 2: Karta egasi (Citizen) ning BOSHQA kartalari yoki Counterparty kartalar orqali zanjirlar!
    const multiHopChains: MultiHopChainItem[] = [];
    let siblingCards: Card[] = [];
    let ownerPhones: PhoneEntity[] = [];
    let ownerIdentifiers: DigitalIdentifierEntity[] = [];

    if (card.citizen_id) {
      const [sCards, oPhones, oIdents] = await Promise.all([
        this.cardRepo.find({
          where: { citizen_id: card.citizen_id, id: Not(card.id) },
          relations: { bank: true },
        }),
        this.phoneRepo.find({ where: { citizen_id: card.citizen_id } }),
        this.identifierRepo.find({ where: { citizen_id: card.citizen_id } }),
      ]);
      siblingCards = sCards;
      ownerPhones = oPhones;
      ownerIdentifiers = oIdents;

      const siblingCardIds = siblingCards.map((sc) => sc.id);
      if (siblingCardIds.length > 0) {
        const sibLinks = await this.linkRepo.find({
          where: { card_id: In(siblingCardIds) },
          relations: { card: true },
        });
        const newAppIds = Array.from(
          new Set(sibLinks.map((sl) => sl.application_id).filter((aid) => !appRoleMap.has(aid))),
        );
        const newApps = await this.loadDetailedApplications(newAppIds);
        const newAppMap = new Map(newApps.map((a) => [a.id, a]));

        for (const sl of sibLinks) {
          const tApp = newAppMap.get(sl.application_id);
          if (!tApp || !sl.card) continue;
          if (multiHopChains.some((c) => c.target_application.id === tApp.id)) continue;

          const sibLabel = this.formatCardDisplay(sl.card.card_number, sl.card.masked_number);
          multiHopChains.push({
            target_application: this.toDossierAppItem(
              tApp,
              sl.role,
              'MULTI_HOP',
              [`Karta egasining boshqa kartasi (${sibLabel}) orqali bogʻlangan`],
              permCtx,
            ),
            hops_count: 2,
            chain_steps: [
              this.formatCardDisplay(card.card_number, card.masked_number),
              `Fuqaro: ${this.formatCitizenFullName(card.citizen)}`,
              sibLabel,
              `Ariza № ${tApp.application_number || 'Raqamsiz'}`,
            ],
            intermediate_entities: [
              {
                type: 'citizen',
                label: this.formatCitizenFullName(card.citizen),
                route: `/citizens/${card.citizen_id}`,
              },
              {
                type: 'card',
                label: sibLabel,
                route: `/cards/${sl.card.id}`,
              },
            ],
          });
        }
      }
    }

    // Tier 3: Agar kartada citizen_id yo'q bo'lsa-yu, full_name yozilgan bo'lsa — bazadagi Fuqarolardan mosini qidirish!
    const probableMatches: ProbableMatchItem[] = [];
    if (!card.citizen_id && card.full_name) {
      const parts = card.full_name
        .trim()
        .split(/\s+/)
        .filter((w) => w.length >= 3);
      if (parts.length >= 2) {
        const p0Norm = normalizeForDualScriptSearch(parts[0]);
        const p1Norm = normalizeForDualScriptSearch(parts[1]);
        const candidateCitizens =
          p0Norm && p1Norm
            ? await this.citizenRepo
                .createQueryBuilder('c')
                .leftJoinAndSelect('c.district', 'district')
                .where(
                  `(${sqlDualScriptLike('c.full_name', 'p0Dual')} AND ${sqlDualScriptLike('c.full_name', 'p1Dual')})`,
                  {
                    p0Dual: buildDualScriptLikeParam(parts[0]),
                    p1Dual: buildDualScriptLikeParam(parts[1]),
                  },
                )
                .take(10)
                .getMany()
            : [];

        for (const cand of candidateCitizens) {
          probableMatches.push({
            id: `prob_cit_${cand.id}`,
            match_type: 'CARD_OWNER_NAME',
            confidence: 88,
            title: this.formatCitizenFullName(cand),
            subtitle: `${cand.passport ? `Pasport: ${cand.passport} · ` : ''}${cand.phone_number ? formatPhoneDisplay(cand.phone_number) : cand.district?.name || 'Fuqaro'}`,
            reason: `Kartadagi "${card.full_name}" yozuvi bazadagi fuqaro F.I.Sh. bilan mos keldi.`,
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
    }

    const excludeSet = new Set([`card:${card.id}`]);
    const coOccurringClues = await this.computeCoOccurringClues(directAppIds, excludeSet);
    const evidenceFiles = this.extractEvidenceFiles(directAppEntities);
    const stats = this.buildMicroStats(directApplications, transfers);

    // Network Graph centered on Card
    const netNodes = new Map<string, INetworkNode>();
    const netEdges: INetworkEdge[] = [];
    const centerId = `card:${card.id}`;
    const cleanCardNum = (card.card_number || '').replace(/\D/g, '');

    netNodes.set(centerId, {
      id: centerId,
      entityId: card.id,
      nodeType: 'CARD',
      label: this.formatCardDisplay(card.card_number, card.masked_number),
      sublabel: card.bank?.name || this.financialFlowService.identifyBank(cleanCardNum),
      role: stats.suspectOrDropperAppsCount > 0 ? 'DROPPER' : 'VICTIM',
      riskScore: stats.riskScore,
      appsCount: stats.totalApplications,
      isCenter: true,
      targetRoute: `/cards/${card.id}`,
    });

    if (card.citizen) {
      const citNodeId = `citizen:${card.citizen.id}`;
      netNodes.set(citNodeId, {
        id: citNodeId,
        entityId: card.citizen.id,
        nodeType: 'CITIZEN',
        label: this.formatCitizenFullName(card.citizen),
        sublabel: card.citizen.passport || 'Karta egasi',
        role: stats.suspectOrDropperAppsCount > 0 ? 'DROPPER' : 'VICTIM',
        riskScore: stats.riskScore,
        appsCount: stats.totalApplications,
        targetRoute: `/citizens/${card.citizen.id}`,
      });
      netEdges.push({
        id: `e_${citNodeId}_${centerId}`,
        from: citNodeId,
        to: centerId,
        relationType: 'OWNERSHIP',
        label: 'Karta egasi',
      });
    }

    for (const a of directApplications) {
      const aid = `application:${a.id}`;
      netNodes.set(aid, {
        id: aid,
        entityId: a.id,
        nodeType: 'APPLICATION',
        label: `№ ${a.application_number}`,
        sublabel: a.district_name || a.status_label,
        role: 'APPLICATION',
        riskScore: 0,
        appsCount: 1,
        amount: a.transfer_amount || 0,
        targetRoute: `/applications/${a.id}`,
      });
      netEdges.push({
        id: `e_${centerId}_${aid}`,
        from: centerId,
        to: aid,
        relationType:
          a.role_in_app === 'DROPPER' || a.role_in_app === 'SUSPECT'
            ? 'SUSPECT_CLUE'
            : 'VICTIM_LINK',
        label: a.role_in_app === 'DROPPER' ? 'Pul olgan (Dropper)' : 'Jabrlanuvchi kartasi',
      });
    }

    for (const tr of rawTransfers.slice(0, 25)) {
      const otherCard = tr.sender_card_id === card.id ? tr.receiver_card : tr.sender_card;
      if (otherCard && otherCard.id !== card.id) {
        const oid = `card:${otherCard.id}`;
        if (!netNodes.has(oid)) {
          netNodes.set(oid, {
            id: oid,
            entityId: otherCard.id,
            nodeType: 'CARD',
            label: this.formatCardDisplay(otherCard.card_number, otherCard.masked_number),
            sublabel: otherCard.full_name || 'Kontragent karta',
            role: tr.sender_card_id === card.id ? 'DROPPER' : 'VICTIM',
            riskScore: tr.sender_card_id === card.id ? 75 : 20,
            appsCount: 0,
            targetRoute: `/cards/${otherCard.id}`,
          });
        }
        netEdges.push({
          id: `tr_${tr.id}`,
          from: tr.sender_card_id === card.id ? centerId : oid,
          to: tr.sender_card_id === card.id ? oid : centerId,
          relationType: 'TRANSFER',
          label: `${new Intl.NumberFormat('uz-UZ').format(Number(tr.amount || 0))} UZS`,
          amount: Number(tr.amount || 0),
        });
      }
    }

    const allGraphCards = [
      card,
      ...siblingCards,
      ...rawTransfers.map((t) => t.sender_card).filter((c): c is Card => Boolean(c)),
      ...rawTransfers.map((t) => t.receiver_card).filter((c): c is Card => Boolean(c)),
    ];
    this.assertDossierDistrictAccess(permCtx, {
      citizenDistrictId: card.citizen?.district_id,
      directApps: directAppEntities,
      multiHopChains,
    });
    const financialGraph = this.buildFinancialSubgraph(allGraphCards, rawTransfers, cardSet);

    let criminalCases: FullDossierResponse['criminalCases'] = [];
    if (typeof this.cardRepo.manager?.query === 'function') {
      try {
        const hasDistrictScope = permCtx.isDistrictOfficer;
        if (!hasDistrictScope || permCtx.assignedDistrictIds.length > 0) {
          const rows = await this.cardRepo.manager.query<
            Array<{
              id: string;
              case_number: string | null;
              external_stat_id: string | null;
              role: string;
              crime_article: string | null;
              district_name: string | null;
              procedural_stage: string | null;
              is_solved: boolean;
              damage_amount: string | null;
              damage_currency: string | null;
              victim_full_name: string | null;
              initiated_at: Date | string | null;
              has_data_quality_warning: boolean;
            }>
          >(
            `SELECT
               cc.id,
               cc.case_number,
               cc.external_stat_id,
               ccc.role,
               COALESCE(cr.article, cc.crime_article_raw) AS crime_article,
               d.name AS district_name,
               cc.procedural_stage,
               cc.is_solved,
               cc.damage_amount,
               cc.damage_currency,
               cc.victim_full_name,
               cc.initiated_at,
               cc.has_data_quality_warning
             FROM "criminal_case_cards" ccc
             JOIN "criminal_cases" cc ON cc.id = ccc.criminal_case_id AND cc.is_deleted = false
             LEFT JOIN "crimes" cr ON cr.id = cc.crime_id
             LEFT JOIN "districts" d ON d.id = cc.district_id
             WHERE ccc.card_id = $1
               ${hasDistrictScope ? 'AND (cc.district_id = ANY($2::uuid[]) OR cc.cyber_district_id = ANY($2::uuid[]))' : ''}
             ORDER BY cc.initiated_at DESC NULLS LAST
             LIMIT 50`,
            hasDistrictScope ? [card.id, permCtx.assignedDistrictIds] : [card.id],
          );
          criminalCases = rows.map((r) => ({
            id: r.id,
            case_number: r.case_number,
            external_stat_id: r.external_stat_id,
            role: r.role,
            crime_article: r.crime_article,
            district_name: r.district_name,
            procedural_stage: r.procedural_stage,
            is_solved: Boolean(r.is_solved),
            damage_amount: r.damage_amount !== null ? Number(r.damage_amount) : null,
            damage_currency: r.damage_currency,
            victim_full_name: r.victim_full_name,
            initiated_at: r.initiated_at ? new Date(r.initiated_at).toISOString() : null,
            has_data_quality_warning: Boolean(r.has_data_quality_warning),
          }));
        }
      } catch {
        criminalCases = [];
      }
    }

    return {
      entityType: 'card',
      canMutate: permCtx.canMutate,
      card: {
        ...card,
        inferred_bank_name: card.bank?.name || this.financialFlowService.identifyBank(cleanCardNum),
      } as unknown as Record<string, unknown>,
      citizen: (card.citizen as unknown as Record<string, unknown>) || null,
      ownedCards: siblingCards as unknown as Record<string, unknown>[],
      ownedPhones: ownerPhones as unknown as Record<string, unknown>[],
      ownedIdentifiers: ownerIdentifiers as unknown as Record<string, unknown>[],
      cardPhones: sortedCardPhones as unknown as Record<string, unknown>[],
      criminalCases,
      stats,
      directApplications,
      multiHopChains,
      probableMatches,
      transfers,
      coOccurringClues,
      evidenceFiles,
      networkGraph: { nodes: Array.from(netNodes.values()), edges: netEdges },
      financialGraph,
    };
  }

  // ===========================================================================
  // 6. TELEFON VA RAQAMLI IZLAR 360° DOSYESI (GET /intelligence/dossier/phone|:id)
  // ===========================================================================

  async getPhoneDossier(
    phoneId: string,
    currentUser?: JwtAccessPayload,
  ): Promise<FullDossierResponse> {
    const phone = await this.phoneRepo.findOne({
      where: { id: phoneId },
      relations: { citizen: { district: true, neighborhood: true } },
    });
    if (!phone) {
      throw new NotFoundException(`Telefon raqam (ID: ${phoneId}) topilmadi`);
    }

    const permCtx = await this.getUserPermissionsContext(currentUser);
    const links = await this.linkRepo.find({ where: { phone_id: phone.id } });

    const rolePriority: Record<EntityLinkRole, number> = {
      SUSPECT: 5,
      DROPPER: 4,
      TRANSIT: 3,
      VICTIM: 2,
      WITNESS: 1,
      RELATED: 0,
    };

    const appRoleMap = new Map<string, { role: EntityLinkRole; source: string; note?: string }>();
    for (const l of links) {
      const existing = appRoleMap.get(l.application_id);
      if (!existing || rolePriority[l.role] > rolePriority[existing.role]) {
        appRoleMap.set(l.application_id, {
          role: l.role,
          source: l.source,
          note: l.note || existing?.note || undefined,
        });
      }
    }

    const directAppIds = Array.from(appRoleMap.keys());
    const directAppEntities = await this.loadDetailedApplications(directAppIds);
    this.assertDossierDistrictAccess(permCtx, {
      citizenDistrictId: phone.citizen?.district_id,
      directApps: directAppEntities,
    });
    const directApplications = directAppEntities.map((app) => {
      const m = appRoleMap.get(app.id)!;
      return this.toDossierAppItem(
        app,
        m.role,
        m.source,
        [m.note || `Telefon raqami (${phone.formatted_number || phone.phone_number})`],
        permCtx,
      );
    });

    let ownedCards: Card[] = [];
    let ownedPhones: PhoneEntity[] = [];
    let ownedIdentifiers: DigitalIdentifierEntity[] = [];
    let rawTransfers: Transfer[] = [];

    if (phone.citizen_id) {
      [ownedCards, ownedPhones, ownedIdentifiers] = await Promise.all([
        this.cardRepo.find({
          where: { citizen_id: phone.citizen_id },
          relations: { bank: true, citizen: true },
        }),
        this.phoneRepo.find({ where: { citizen_id: phone.citizen_id } }),
        this.identifierRepo.find({ where: { citizen_id: phone.citizen_id } }),
      ]);
      const cIds = ownedCards.map((c) => c.id);
      if (cIds.length > 0) {
        rawTransfers = await this.transferRepo.find({
          where: [{ sender_card_id: In(cIds) }, { receiver_card_id: In(cIds) }],
          relations: {
            payment_provider: true,
            sender_card: { bank: true, citizen: true },
            receiver_card: { bank: true, citizen: true },
            application: true,
          },
          order: { created_at: 'DESC' },
        });
      }
    } else {
      // Arizalardagi o'tkazmalarni ko'rsatish
      rawTransfers = directAppEntities
        .map((a) => a.transfer)
        .filter((t): t is Transfer => Boolean(t));
    }

    const cardSet = new Set(ownedCards.map((c) => c.id));
    const hasSuspectPhoneRole = directApplications.some(
      (a) => a.role_in_app === 'SUSPECT' || a.role_in_app === 'DROPPER',
    );
    const transfers = this.mapTransfersForCardSet(rawTransfers, cardSet, {
      defaultDirection: hasSuspectPhoneRole ? 'INCOMING' : 'OUTGOING',
    });
    const coOccurringClues = await this.computeCoOccurringClues(
      directAppIds,
      new Set([`phone:${phone.id}`]),
    );
    const evidenceFiles = this.extractEvidenceFiles(directAppEntities);
    const stats = this.buildMicroStats(directApplications, transfers);

    const netNodes = new Map<string, INetworkNode>();
    const netEdges: INetworkEdge[] = [];
    const centerId = `phone:${phone.id}`;

    netNodes.set(centerId, {
      id: centerId,
      entityId: phone.id,
      nodeType: 'PHONE',
      label: phone.formatted_number || formatPhoneDisplay(phone.phone_number) || phone.phone_number,
      sublabel: phone.operator || 'Telefon',
      role: stats.suspectOrDropperAppsCount > 0 ? 'SUSPECT' : 'VICTIM',
      riskScore: stats.riskScore,
      appsCount: stats.totalApplications,
      isCenter: true,
      targetRoute: `/dossier/phone/${phone.id}`,
    });

    if (phone.citizen) {
      const cid = `citizen:${phone.citizen.id}`;
      netNodes.set(cid, {
        id: cid,
        entityId: phone.citizen.id,
        nodeType: 'CITIZEN',
        label: this.formatCitizenFullName(phone.citizen),
        sublabel: 'Raqam egasi',
        role: stats.suspectOrDropperAppsCount > 0 ? 'SUSPECT' : 'VICTIM',
        riskScore: stats.riskScore,
        appsCount: stats.totalApplications,
        targetRoute: `/citizens/${phone.citizen.id}`,
      });
      netEdges.push({
        id: `e_${cid}_${centerId}`,
        from: cid,
        to: centerId,
        relationType: 'OWNERSHIP',
        label: 'Raqam egasi',
      });
    }

    for (const a of directApplications) {
      const aid = `application:${a.id}`;
      netNodes.set(aid, {
        id: aid,
        entityId: a.id,
        nodeType: 'APPLICATION',
        label: `№ ${a.application_number}`,
        sublabel: a.district_name || a.status_label,
        role: 'APPLICATION',
        riskScore: 0,
        appsCount: 1,
        amount: a.transfer_amount || 0,
        targetRoute: `/applications/${a.id}`,
      });
      netEdges.push({
        id: `e_${centerId}_${aid}`,
        from: centerId,
        to: aid,
        relationType: a.role_in_app === 'SUSPECT' ? 'SUSPECT_CLUE' : 'VICTIM_LINK',
        label: a.role_in_app === 'SUSPECT' ? 'Gumonlanuvchi raqami' : 'Jabrlanuvchi raqami',
      });
    }

    for (const clue of coOccurringClues.slice(0, 12)) {
      const cid = `${clue.entity_type}:${clue.id}`;
      if (!netNodes.has(cid)) {
        netNodes.set(cid, {
          id: cid,
          entityId: clue.id,
          nodeType:
            clue.entity_type === 'card'
              ? 'CARD'
              : clue.entity_type === 'phone'
                ? 'PHONE'
                : 'IDENTIFIER',
          label: clue.value,
          sublabel: clue.type_label,
          role: 'SUSPECT',
          riskScore: 65,
          appsCount: clue.shared_apps_count,
          targetRoute: clue.target_route,
        });
        netEdges.push({
          id: `co_${centerId}_${cid}`,
          from: centerId,
          to: cid,
          relationType: 'SUSPECT_CLUE',
          label: `${clue.shared_apps_count} ta ishda birga`,
          isDashed: true,
        });
      }
    }

    const allGraphCards = [
      ...ownedCards,
      ...rawTransfers.map((t) => t.sender_card).filter((c): c is Card => Boolean(c)),
      ...rawTransfers.map((t) => t.receiver_card).filter((c): c is Card => Boolean(c)),
    ];

    return {
      entityType: 'phone',
      canMutate: permCtx.canMutate,
      phone: phone as unknown as Record<string, unknown>,
      citizen: (phone.citizen as unknown as Record<string, unknown>) || null,
      ownedCards: ownedCards as unknown as Record<string, unknown>[],
      ownedPhones: ownedPhones as unknown as Record<string, unknown>[],
      ownedIdentifiers: ownedIdentifiers as unknown as Record<string, unknown>[],
      stats,
      directApplications,
      multiHopChains: [],
      probableMatches: [],
      transfers,
      coOccurringClues,
      evidenceFiles,
      networkGraph: { nodes: Array.from(netNodes.values()), edges: netEdges },
      financialGraph: this.buildFinancialSubgraph(allGraphCards, rawTransfers, cardSet),
    };
  }

  async getIdentifierDossier(
    identifierId: string,
    currentUser?: JwtAccessPayload,
  ): Promise<FullDossierResponse> {
    const identifier = await this.identifierRepo.findOne({
      where: { id: identifierId },
      relations: { citizen: { district: true, neighborhood: true } },
    });
    if (!identifier) {
      throw new NotFoundException(`Raqamli identifikator (ID: ${identifierId}) topilmadi`);
    }

    const permCtx = await this.getUserPermissionsContext(currentUser);
    const links = await this.linkRepo.find({ where: { identifier_id: identifier.id } });

    const rolePriority: Record<EntityLinkRole, number> = {
      SUSPECT: 5,
      DROPPER: 4,
      TRANSIT: 3,
      VICTIM: 2,
      WITNESS: 1,
      RELATED: 0,
    };

    const appRoleMap = new Map<string, { role: EntityLinkRole; source: string; note?: string }>();
    for (const l of links) {
      const existing = appRoleMap.get(l.application_id);
      if (!existing || rolePriority[l.role] > rolePriority[existing.role]) {
        appRoleMap.set(l.application_id, {
          role: l.role,
          source: l.source,
          note: l.note || existing?.note || undefined,
        });
      }
    }

    const directAppIds = Array.from(appRoleMap.keys());
    const directAppEntities = await this.loadDetailedApplications(directAppIds);
    this.assertDossierDistrictAccess(permCtx, {
      citizenDistrictId: identifier.citizen?.district_id,
      directApps: directAppEntities,
    });
    const directApplications = directAppEntities.map((app) => {
      const m = appRoleMap.get(app.id)!;
      return this.toDossierAppItem(
        app,
        m.role,
        m.source,
        [m.note || `${identifier.type_label || identifier.type}: ${identifier.raw_value}`],
        permCtx,
      );
    });

    const directIdentTransfers = await this.transferRepo.find({
      where: { receiver_identifier_id: identifier.id },
      relations: {
        payment_provider: true,
        sender_card: { bank: true, citizen: true },
        receiver_card: { bank: true, citizen: true },
        application: true,
        custom_fields: true,
      },
      order: { created_at: 'DESC' },
    });
    const transferById = new Map<string, Transfer>();
    for (const tr of directIdentTransfers) {
      transferById.set(tr.id, tr);
    }
    for (const a of directAppEntities) {
      if (a.transfer && !transferById.has(a.transfer.id)) {
        transferById.set(a.transfer.id, a.transfer);
      }
    }
    const rawTransfers = Array.from(transferById.values());
    const transfers = this.mapTransfersForCardSet(rawTransfers, new Set(), {
      ownedIdentifierId: identifier.id,
      defaultDirection: 'INCOMING',
    });
    const coOccurringClues = await this.computeCoOccurringClues(
      directAppIds,
      new Set([`identifier:${identifier.id}`]),
    );
    const evidenceFiles = this.extractEvidenceFiles(directAppEntities);
    const stats = this.buildMicroStats(directApplications, transfers);

    const netNodes = new Map<string, INetworkNode>();
    const netEdges: INetworkEdge[] = [];
    const centerId = `identifier:${identifier.id}`;

    netNodes.set(centerId, {
      id: centerId,
      entityId: identifier.id,
      nodeType: 'IDENTIFIER',
      label: identifier.raw_value,
      sublabel: identifier.type_label || getIdentifierTypeLabel(identifier.type),
      role: 'SUSPECT',
      riskScore: Math.max(stats.riskScore, 65),
      appsCount: stats.totalApplications,
      isCenter: true,
      targetRoute: `/dossier/identifier/${identifier.id}`,
    });

    if (identifier.citizen) {
      const cid = `citizen:${identifier.citizen.id}`;
      netNodes.set(cid, {
        id: cid,
        entityId: identifier.citizen.id,
        nodeType: 'CITIZEN',
        label: this.formatCitizenFullName(identifier.citizen),
        sublabel: 'Biriktirilgan shaxs',
        role: 'SUSPECT',
        riskScore: stats.riskScore,
        appsCount: stats.totalApplications,
        targetRoute: `/citizens/${identifier.citizen.id}`,
      });
      netEdges.push({
        id: `e_${cid}_${centerId}`,
        from: cid,
        to: centerId,
        relationType: 'OWNERSHIP',
        label: 'Egasi',
      });
    }

    for (const a of directApplications) {
      const aid = `application:${a.id}`;
      netNodes.set(aid, {
        id: aid,
        entityId: a.id,
        nodeType: 'APPLICATION',
        label: `№ ${a.application_number}`,
        sublabel: a.district_name || a.status_label,
        role: 'APPLICATION',
        riskScore: 0,
        appsCount: 1,
        amount: a.transfer_amount || 0,
        targetRoute: `/applications/${a.id}`,
      });
      netEdges.push({
        id: `e_${centerId}_${aid}`,
        from: centerId,
        to: aid,
        relationType: 'SUSPECT_CLUE',
        label: 'Gumonlanuvchi izi',
      });
    }

    for (const clue of coOccurringClues.slice(0, 12)) {
      const cid = `${clue.entity_type}:${clue.id}`;
      if (!netNodes.has(cid)) {
        netNodes.set(cid, {
          id: cid,
          entityId: clue.id,
          nodeType:
            clue.entity_type === 'card'
              ? 'CARD'
              : clue.entity_type === 'phone'
                ? 'PHONE'
                : 'IDENTIFIER',
          label: clue.value,
          sublabel: clue.type_label,
          role: 'SUSPECT',
          riskScore: 70,
          appsCount: clue.shared_apps_count,
          targetRoute: clue.target_route,
        });
        netEdges.push({
          id: `co_${centerId}_${cid}`,
          from: centerId,
          to: cid,
          relationType: 'SUSPECT_CLUE',
          label: `${clue.shared_apps_count} ta ishda birga`,
          isDashed: true,
        });
      }
    }

    const allGraphCards = [
      ...rawTransfers.map((t) => t.sender_card).filter((c): c is Card => Boolean(c)),
      ...rawTransfers.map((t) => t.receiver_card).filter((c): c is Card => Boolean(c)),
    ];

    return {
      entityType: 'identifier',
      canMutate: permCtx.canMutate,
      identifier: identifier as unknown as Record<string, unknown>,
      citizen: (identifier.citizen as unknown as Record<string, unknown>) || null,
      ownedCards: [],
      ownedPhones: [],
      ownedIdentifiers: [],
      stats,
      directApplications,
      multiHopChains: [],
      probableMatches: [],
      transfers,
      coOccurringClues,
      evidenceFiles,
      networkGraph: { nodes: Array.from(netNodes.values()), edges: netEdges },
      financialGraph: this.buildFinancialSubgraph(allGraphCards, rawTransfers, new Set()),
    };
  }

  // ===========================================================================
  // 7. TERGOV AMALLARI: TELEFON, KARTA, IDENTIFIKATOR QO'SHISH & TRANZIT OQIM
  // ===========================================================================
}

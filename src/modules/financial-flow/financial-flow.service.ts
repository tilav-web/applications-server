import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Repository } from 'typeorm';

import { TransferDestinationType } from '../../common/enums/transfer-destination-type.enum';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { getAllowedDistrictIds } from '../../common/utils/district-scope.util';
import { escapeLikePattern } from '../../common/utils/normalization.util';
import { Application } from '../applications/application.entity';
import { Bank } from '../applications/transfers/banks/bank.entity';
import { Card } from '../applications/transfers/cards/card.entity';
import { Transfer } from '../applications/transfers/transfer.entity';
import { User } from '../users/user.entity';

export type GraphCardRole =
  | 'MULE_DROPPER'
  | 'TRANSIT'
  | 'VICTIM_SOURCE'
  | 'COMPROMISED_VICTIM'
  | 'ATM_TERMINAL'
  | 'CRYPTO_CASHOUT'
  | 'PLATFORM_CASHOUT'
  | 'BANK_ACCOUNT_OUT';

export interface LinkedApplicationInfo {
  id: string;
  application_number: string;
  status: string | null;
  status_label: string;
  status_color: string;
  date: string | null;
  citizen_name: string;
  citizen_phone?: string | null;
  role_in_that_app?: 'RECEIVER' | 'SENDER' | 'RELATED';
  transfer_amount?: number | null;
  currency?: string;
  payment_provider?: string | null;
  description?: string | null;
}

export interface IGraphNode {
  id: string;
  cardNumber: string;
  maskedCard: string;
  bankName: string;
  totalIn: number;
  totalOut: number;
  netFlow: number;
  inDegree: number;
  outDegree: number;
  reportsCount: number;
  reportIds: string[];
  riskScore: number;
  role: GraphCardRole;
  isBlacklisted: boolean;
  isUnknownDestination?: boolean;
  ownerName?: string;
  pinfl?: string;
  passport?: string;
  phone?: string;
  destinationType?: string;
  identifierId?: string;
  linkedApplications?: LinkedApplicationInfo[];
}

export interface IGraphEdge {
  id: string;
  from: string;
  to: string;
  amount: number;
  displayAmount?: number;
  currency?: string;
  paymentProvider?: string;
  transactionsCount: number;
  lastDate: string;
  applicationNumber?: string;
  applicationId?: string;
  isUnknownDestination?: boolean;
}

export interface IGraphSummary {
  totalCards: number;
  totalFlowAmount: number;
  droppersCount: number;
  transitCount: number;
  blacklistedCount: number;
}

export interface IGraphData {
  nodes: IGraphNode[];
  edges: IGraphEdge[];
  summary: IGraphSummary;
}

export interface GraphFilterQuery {
  searchCard?: string;
  riskLevel?: string;
  minAmount?: number;
}

@Injectable()
export class FinancialFlowService {
  constructor(
    @InjectRepository(Card)
    private readonly cardRepo: Repository<Card>,
    @InjectRepository(Transfer)
    private readonly transferRepo: Repository<Transfer>,
    @InjectRepository(Application)
    private readonly applicationRepo: Repository<Application>,
    @InjectRepository(Bank)
    private readonly bankRepo: Repository<Bank>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
  ) {}

  public identifyBank(cardNumber: string): string {
    const clean = cardNumber.replace(/\D/g, '');
    const p6 = clean.substring(0, 6);
    const p4 = clean.substring(0, 4);

    // 6-xonali aniq BIN prefikslar birinchi tekshirilishi shart (4-xonali umumiy prefikslardan oldin)
    if (p6 === '986003' || p6 === '986004') return 'Ipak Yo‘li Banki';
    if (p6 === '860002') return 'O‘zsanoatqurilishbank';
    if (p6 === '860004') return 'Agrobank';
    if (p6 === '860006') return 'Xalq Banki';
    if (p6 === '860012') return 'Milliy Bank (NBU)';
    if (p6 === '860014') return 'Hamkorbank';
    if (p6 === '860031') return 'Ipoteka Bank';
    if (p6 === '860048') return 'Anorbank';
    if (p6 === '986016') return 'Anorbank Humo';
    if (p6 === '986024') return 'TBC Bank Humo';
    if (p6 === '986035') return 'Payme Card';
    if (p6 === '986060') return 'Uzum Bank';
    if (p6 === '400845') return 'Xalq Banki (Visa)';
    if (p6 === '415865') return 'Kapitalbank (Visa)';
    if (p6 === '416973') return 'Ipak Yo‘li Banki (Visa)';
    if (p6 === '427209') return 'Hamkorbank (Visa)';

    if (p4 === '8600') return 'Uzcard';
    if (p4 === '9860') return 'Humo';
    if (p4 === '5614') return 'Uzcard Cobadged';
    if (p4 === '6262') return 'Agrobank';
    if (p4 === '5300') return 'TBC Bank';
    if (p4 === '4000' || p4 === '4001') return 'Kapitalbank';
    return 'Noma‘lum bank';
  }

  private pickLatestDate(current: string, candidate: string): string {
    if (!candidate) return current;
    if (!current) return candidate;
    const curMs = new Date(current).getTime();
    const candMs = new Date(candidate).getTime();
    if (Number.isNaN(candMs)) return current;
    if (Number.isNaN(curMs)) return candidate;
    return candMs > curMs ? candidate : current;
  }

  private cleanCard(cardStr: string | null | undefined): string {
    if (!cardStr) return '';
    return cardStr.replace(/\D/g, '');
  }

  private formatCard(cardStr: string): string {
    const c = this.cleanCard(cardStr);
    if (c.length === 16) {
      return `${c.slice(0, 4)} ${c.slice(4, 8)} ${c.slice(8, 12)} ${c.slice(12, 16)}`;
    }
    return cardStr;
  }

  private collectDirectedFlowSubgraph(
    seedNodeIds: Set<string>,
    edges: IGraphEdge[],
  ): { nodeIds: Set<string>; edgeIds: Set<string> } {
    const outgoing = new Map<string, IGraphEdge[]>();
    const incoming = new Map<string, IGraphEdge[]>();
    for (const e of edges) {
      const outList = outgoing.get(e.from);
      if (outList) outList.push(e);
      else outgoing.set(e.from, [e]);

      const inList = incoming.get(e.to);
      if (inList) inList.push(e);
      else incoming.set(e.to, [e]);
    }

    const nodeIds = new Set<string>(seedNodeIds);
    const edgeIds = new Set<string>();

    // 1. Downstream (forward: pul qaysi kartalar / kanallarga chiqib ketgan — barcha bosqichlar)
    const downVisited = new Set<string>(seedNodeIds);
    const downQueue = Array.from(seedNodeIds);
    while (downQueue.length > 0) {
      const curr = downQueue.shift()!;
      for (const e of outgoing.get(curr) || []) {
        edgeIds.add(e.id);
        nodeIds.add(e.from);
        nodeIds.add(e.to);
        if (!downVisited.has(e.to)) {
          downVisited.add(e.to);
          downQueue.push(e.to);
        }
      }
    }

    // 2. Upstream (backward: pul qaysi manbalardan kirib kelgan — barcha bosqichlar)
    const upVisited = new Set<string>(seedNodeIds);
    const upQueue = Array.from(seedNodeIds);
    while (upQueue.length > 0) {
      const curr = upQueue.shift()!;
      for (const e of incoming.get(curr) || []) {
        edgeIds.add(e.id);
        nodeIds.add(e.from);
        nodeIds.add(e.to);
        if (!upVisited.has(e.from)) {
          upVisited.add(e.from);
          upQueue.push(e.from);
        }
      }
    }

    return { nodeIds, edgeIds };
  }

  /**
   * Butun tizimdagi barcha kartalar va to'lov o'tkazmalari bo'yicha
   * global Canvas Network Graph ma'lumotlarini shakllantirish
   */
  async getNetworkGraph(
    filter: GraphFilterQuery = {},
    currentUser?: JwtAccessPayload,
  ): Promise<IGraphData> {
    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    if (allowedDistrictIds !== null && allowedDistrictIds.length === 0) {
      return {
        nodes: [],
        edges: [],
        summary: {
          totalCards: 0,
          totalFlowAmount: 0,
          droppersCount: 0,
          transitCount: 0,
          blacklistedCount: 0,
        },
      };
    }

    const GRAPH_MAX_ROWS = 500;
    const searchDigits = filter.searchCard ? filter.searchCard.replace(/\D/g, '') : '';
    let searchScopedCardIds: string[] | null = null;
    if (filter.searchCard?.trim()) {
      const qRaw = `%${escapeLikePattern(filter.searchCard.trim())}%`;
      const cardMatchQb = this.cardRepo
        .createQueryBuilder('c')
        .leftJoin('c.bank', 'b')
        .select('c.id')
        .where(
          '(c.card_number ILIKE :qRaw OR c.masked_number ILIKE :qRaw OR c.full_name ILIKE :qRaw OR b.name ILIKE :qRaw)',
          { qRaw },
        )
        .take(200);
      if (searchDigits.length >= 4) {
        cardMatchQb.orWhere('c.card_number ILIKE :qDigits', {
          qDigits: `%${escapeLikePattern(searchDigits)}%`,
        });
      }
      const matchedCards = await cardMatchQb.getMany();
      searchScopedCardIds = matchedCards.map((c) => c.id);
    }

    // 1. Faol arizalarni yuklash (DISTRICT_OFFICER uchun faqat o'z tumanlari, oxirgi 500 ta cheklangan)
    const applications = await this.applicationRepo.find({
      where:
        allowedDistrictIds !== null
          ? { is_deleted: false, district_id: In(allowedDistrictIds) }
          : { is_deleted: false },
      relations: {
        application_status: true,
        citizen: true,
        card: { bank: true, citizen: true },
        transfer: {
          payment_provider: true,
          sender_card: { bank: true, citizen: true },
          receiver_card: { bank: true, citizen: true },
        },
      },
      order: { created_at: 'DESC' },
      take: GRAPH_MAX_ROWS,
    });

    const allowedAppIds = applications.map((a) => a.id);
    const primaryTransferIds = Array.from(
      new Set(applications.map((a) => a.transfer_id).filter((tid): tid is string => Boolean(tid))),
    );

    // 2. O'tkazmalarni yuklash (cheklangan va kerak bo'lsa searchCard bo'yicha SQL filtrlangan)
    let transfers: Transfer[];
    if (allowedDistrictIds !== null) {
      const officerTransferWhere = [
        ...(allowedAppIds.length > 0 ? [{ application_id: In(allowedAppIds) }] : []),
        ...(primaryTransferIds.length > 0 ? [{ id: In(primaryTransferIds) }] : []),
      ];
      transfers =
        officerTransferWhere.length > 0
          ? await this.transferRepo.find({
              where: officerTransferWhere,
              relations: {
                payment_provider: true,
                sender_card: { bank: true, citizen: true },
                receiver_card: { bank: true, citizen: true },
                receiver_identifier: true,
                card: { bank: true, citizen: true },
                application: { citizen: true, application_status: true },
              },
              order: { created_at: 'DESC' },
              take: GRAPH_MAX_ROWS,
            })
          : [];
    } else if (searchScopedCardIds !== null && searchScopedCardIds.length > 0) {
      // Ko'p bosqichli (multi-hop) kiruvchi va chiquvchi oqim zanjirini yuklash (uzilib qolmasligi uchun)
      const transferRelations = {
        payment_provider: true,
        sender_card: { bank: true, citizen: true },
        receiver_card: { bank: true, citizen: true },
        receiver_identifier: true,
        card: { bank: true, citizen: true },
        application: { citizen: true, application_status: true },
      } as const;

      const collectedTransfers = new Map<string, Transfer>();
      const MAX_HOPS = 6;
      let hasNonCardChannelHop = false;

      // Downstream (chiqim zanjiri: Karta -> Tranzit -> Cashout/Kripto)
      const visitedDown = new Set<string>(searchScopedCardIds);
      let downFrontier = Array.from(searchScopedCardIds);
      for (let hop = 0; hop < MAX_HOPS && downFrontier.length > 0; hop++) {
        const remaining = GRAPH_MAX_ROWS - collectedTransfers.size;
        if (remaining <= 0) break;
        const hopTransfers = await this.transferRepo.find({
          where: { sender_card_id: In(downFrontier) },
          relations: transferRelations,
          order: { created_at: 'DESC' },
          take: remaining,
        });
        const nextFrontier: string[] = [];
        for (const tr of hopTransfers) {
          if (!collectedTransfers.has(tr.id)) {
            collectedTransfers.set(tr.id, tr);
          }
          if (tr.destination_type && tr.destination_type !== TransferDestinationType.CARD) {
            hasNonCardChannelHop = true;
          }
          if (tr.receiver_card_id && !visitedDown.has(tr.receiver_card_id)) {
            visitedDown.add(tr.receiver_card_id);
            nextFrontier.push(tr.receiver_card_id);
          }
        }
        downFrontier = nextFrontier;
      }

      // Upstream (kirim zanjiri: Jabrlanuvchilar -> Dropper -> Karta)
      const visitedUp = new Set<string>(searchScopedCardIds);
      let upFrontier = Array.from(searchScopedCardIds);
      for (let hop = 0; hop < MAX_HOPS && upFrontier.length > 0; hop++) {
        const remaining = GRAPH_MAX_ROWS - collectedTransfers.size;
        if (remaining <= 0) break;
        const hopTransfers = await this.transferRepo.find({
          where: { receiver_card_id: In(upFrontier) },
          relations: transferRelations,
          order: { created_at: 'DESC' },
          take: remaining,
        });
        const nextFrontier: string[] = [];
        for (const tr of hopTransfers) {
          if (!collectedTransfers.has(tr.id)) {
            collectedTransfers.set(tr.id, tr);
          }
          if (!tr.sender_card_id && tr.destination_details && tr.destination_details.source_type) {
            hasNonCardChannelHop = true;
          }
          if (tr.sender_card_id && !visitedUp.has(tr.sender_card_id)) {
            visitedUp.add(tr.sender_card_id);
            nextFrontier.push(tr.sender_card_id);
          }
        }
        upFrontier = nextFrontier;
      }

      // Agar zanjirda Kripto/Servis/Naqd kanallari uchrab qolsa, kartasiz bog'lovchi o'tkazmalarni ham yuklaymiz
      if (hasNonCardChannelHop && collectedTransfers.size < GRAPH_MAX_ROWS) {
        const channelTransfers = await this.transferRepo.find({
          where: { sender_card_id: IsNull() },
          relations: transferRelations,
          order: { created_at: 'DESC' },
          take: Math.min(150, GRAPH_MAX_ROWS - collectedTransfers.size),
        });
        for (const tr of channelTransfers) {
          if (!collectedTransfers.has(tr.id)) {
            collectedTransfers.set(tr.id, tr);
          }
        }
      }

      transfers = Array.from(collectedTransfers.values());
    } else {
      transfers = await this.transferRepo.find({
        relations: {
          payment_provider: true,
          sender_card: { bank: true, citizen: true },
          receiver_card: { bank: true, citizen: true },
          receiver_identifier: true,
          card: { bank: true, citizen: true },
          application: { citizen: true, application_status: true },
        },
        order: { created_at: 'DESC' },
        take: GRAPH_MAX_ROWS,
      });
    }

    // 3. Kartalarni yuklash (faqat grafda ishtirok etuvchi yoki qidiruvga mos kartalar)
    const scopedCardIds = new Set<string>(searchScopedCardIds || []);
    for (const app of applications) {
      if (app.card_id) scopedCardIds.add(app.card_id);
      if (app.transfer?.sender_card_id) scopedCardIds.add(app.transfer.sender_card_id);
      if (app.transfer?.receiver_card_id) scopedCardIds.add(app.transfer.receiver_card_id);
    }
    for (const tr of transfers) {
      if (tr.sender_card_id) scopedCardIds.add(tr.sender_card_id);
      if (tr.receiver_card_id) scopedCardIds.add(tr.receiver_card_id);
      if (tr.card_id) scopedCardIds.add(tr.card_id);
    }

    const allCards: Card[] =
      scopedCardIds.size > 0
        ? await this.cardRepo.find({
            where: { id: In(Array.from(scopedCardIds)) },
            relations: { bank: true, citizen: true },
            order: { created_at: 'DESC' },
            take: GRAPH_MAX_ROWS,
          })
        : [];

    const nodeMap = new Map<string, IGraphNode>();
    const edgeMap = new Map<string, IGraphEdge>();

    // Yordamchi: Kartani ro'yxatdan o'tkazish yoki mavjudini olish
    const getOrCreateNode = (
      cardObj: Card | null | undefined,
      rawNum: string | null | undefined,
      defaultRole: GraphCardRole = 'TRANSIT',
    ): IGraphNode | null => {
      const cleanNum = this.cleanCard(rawNum || cardObj?.card_number || cardObj?.masked_number);
      if (!cleanNum) return null;

      if (!nodeMap.has(cleanNum)) {
        const bankName = cardObj?.bank?.name || this.identifyBank(cleanNum);
        const ownerName = cardObj?.full_name || cardObj?.citizen?.full_name?.trim() || undefined;

        nodeMap.set(cleanNum, {
          id: cardObj?.id || cleanNum,
          cardNumber: cleanNum,
          maskedCard: this.formatCard(cleanNum),
          bankName,
          totalIn: 0,
          totalOut: 0,
          netFlow: 0,
          inDegree: 0,
          outDegree: 0,
          reportsCount: 0,
          reportIds: [],
          riskScore: 20,
          role: defaultRole,
          isBlacklisted: false,
          ownerName: ownerName || undefined,
          phone: cardObj?.citizen?.phone_number || undefined,
          passport: cardObj?.citizen?.passport || undefined,
          pinfl: cardObj?.citizen?.pinfl || undefined,
          linkedApplications: [],
        });
      }

      const node = nodeMap.get(cleanNum)!;
      if (cardObj?.bank?.name && (!node.bankName || node.bankName === 'Noma‘lum bank')) {
        node.bankName = cardObj.bank.name;
      }
      if (cardObj?.full_name && !node.ownerName) {
        node.ownerName = cardObj.full_name;
      }
      return node;
    };

    // Barcha mavjud kartalarni tugun qilib qo'shish
    for (const c of allCards) {
      getOrCreateNode(c, c.card_number, 'TRANSIT');
    }

    // 4. O'tkazmalar bo'yicha bog'liqliklar va yo'nalishlar (Edges) tuzish
    const activeTransfers = transfers.filter((tr) => !tr.application?.is_deleted);
    const hasUzsFlow = activeTransfers.some(
      (tr) => (!tr.currency || tr.currency.toUpperCase() === 'UZS') && Number(tr.amount) > 0,
    );

    const resolveChannelRole = (chType: TransferDestinationType): GraphCardRole => {
      if (chType === TransferDestinationType.CRYPTO) return 'CRYPTO_CASHOUT';
      if (chType === TransferDestinationType.CASH) return 'ATM_TERMINAL';
      if (chType === TransferDestinationType.BANK_ACCOUNT) return 'BANK_ACCOUNT_OUT';
      return 'PLATFORM_CASHOUT';
    };

    const resolveChannelDefaultLabel = (chType: TransferDestinationType): string => {
      if (chType === TransferDestinationType.CASH) return 'Naqdlashtirish (ATM)';
      if (chType === TransferDestinationType.CRYPTO) return 'Kripto / Birja';
      if (chType === TransferDestinationType.BANK_ACCOUNT) return 'Bank hisob raqami';
      if (chType === TransferDestinationType.PLATFORM) return 'Onlayn servis';
      return 'Boshqa kanal';
    };

    const getOrCreateChannelNode = (opts: {
      channelType: TransferDestinationType;
      displayLabel: string;
      subLabel: string;
      identifierId?: string;
      ownerName?: string;
    }): { key: string; node: IGraphNode } => {
      const nodeKey = opts.identifierId
        ? `ident__${opts.identifierId}`
        : `dest__${opts.channelType}__${opts.displayLabel.toLowerCase().trim()}`;

      if (!nodeMap.has(nodeKey)) {
        nodeMap.set(nodeKey, {
          id: nodeKey,
          cardNumber: opts.displayLabel,
          maskedCard: opts.displayLabel,
          bankName: opts.subLabel,
          totalIn: 0,
          totalOut: 0,
          netFlow: 0,
          inDegree: 0,
          outDegree: 0,
          reportsCount: 0,
          reportIds: [],
          riskScore: 80,
          role: resolveChannelRole(opts.channelType),
          isBlacklisted: false,
          ownerName: opts.ownerName || undefined,
          destinationType: opts.channelType,
          identifierId: opts.identifierId || undefined,
          linkedApplications: [],
        });
      } else if (opts.ownerName && !nodeMap.get(nodeKey)!.ownerName) {
        nodeMap.get(nodeKey)!.ownerName = opts.ownerName;
      }

      return { key: nodeKey, node: nodeMap.get(nodeKey)! };
    };

    const attachLinkedApplication = (
      node: IGraphNode | null | undefined,
      app: Application | null | undefined,
      roleInApp: 'RECEIVER' | 'SENDER' | 'RELATED',
      opts?: {
        transferAmount?: number | null;
        currency?: string;
        paymentProvider?: string | null;
      },
    ) => {
      if (!node || !app || app.is_deleted) return;
      const appNumber = app.application_number || 'Raqamsiz';
      const rawDate = app.date || app.created_at;
      const appDate: string | null = rawDate
        ? typeof rawDate === 'string'
          ? rawDate
          : rawDate.toISOString()
        : null;
      const citizenName = app.citizen?.full_name?.trim() || 'Noma‘lum fuqaro';
      const citizenPhone = app.citizen?.phone_number || null;
      const statusLabel = app.application_status?.name || app.status || 'YANGI';
      const statusColor = app.application_status?.color || '#3b82f6';

      if (!node.reportIds.includes(app.id)) {
        node.reportIds.push(app.id);
        node.reportsCount += 1;
      }
      if (!node.linkedApplications) {
        node.linkedApplications = [];
      }
      const existing = node.linkedApplications.find((la) => la.id === app.id);
      if (!existing) {
        node.linkedApplications.push({
          id: app.id,
          application_number: appNumber,
          status: app.status,
          status_label: statusLabel,
          status_color: statusColor,
          date: appDate,
          citizen_name: citizenName,
          citizen_phone: citizenPhone,
          role_in_that_app: roleInApp,
          transfer_amount: opts?.transferAmount ?? null,
          currency: opts?.currency,
          payment_provider: opts?.paymentProvider ?? null,
          description: app.description,
        });
      } else {
        if (existing.role_in_that_app === 'RELATED' && roleInApp !== 'RELATED') {
          existing.role_in_that_app = roleInApp;
        }
        if (
          (existing.transfer_amount === null || existing.transfer_amount === undefined) &&
          opts?.transferAmount !== undefined &&
          opts?.transferAmount !== null
        ) {
          existing.transfer_amount = opts.transferAmount;
        }
        if (!existing.currency && opts?.currency) {
          existing.currency = opts.currency;
        }
        if (!existing.payment_provider && opts?.paymentProvider) {
          existing.payment_provider = opts.paymentProvider;
        }
      }
    };

    for (const tr of activeTransfers) {
      const senderCard = tr.sender_card;
      const receiverCard = tr.receiver_card;
      const rawAmount = Number(tr.amount) || 0;
      const curr = (tr.currency || 'UZS').toUpperCase();
      const amount = !hasUzsFlow || curr === 'UZS' ? rawAmount : 0;
      const dateStr = tr.transfer_date || tr.created_at?.toISOString() || '';
      const providerName = tr.payment_provider?.name || 'To‘lov tizimi';

      const sClean = senderCard ? this.cleanCard(senderCard.card_number) : '';
      const rClean = receiverCard ? this.cleanCard(receiverCard.card_number) : '';
      const destType = tr.destination_type || TransferDestinationType.CARD;
      const details = (tr.destination_details || {}) as Record<string, string | undefined>;
      const sourceType =
        (details.source_type as TransferDestinationType) || TransferDestinationType.CARD;

      // 4.1 Manba tugunini (fromNode) aniqlash: Karta yoki Kripto/Servis/Hisob/Naqd
      let fromNode: IGraphNode | null = null;
      let fromKey = '';
      if (sClean) {
        fromNode = getOrCreateNode(senderCard, sClean, 'VICTIM_SOURCE');
        fromKey = sClean;
      } else if (sourceType !== TransferDestinationType.CARD) {
        const sPlatform = details.source_platform || '';
        const sNetwork = details.source_network || '';
        const sVal = details.source_value || '';
        const sLabel =
          details.source_label ||
          (sPlatform && sVal ? `${sPlatform}: ${sVal}` : sVal || sPlatform) ||
          resolveChannelDefaultLabel(sourceType);
        const sSubLabel =
          sPlatform && sNetwork
            ? `${sPlatform} · ${sNetwork}`
            : sPlatform || sNetwork || resolveChannelDefaultLabel(sourceType);
        const created = getOrCreateChannelNode({
          channelType: sourceType,
          displayLabel: sLabel,
          subLabel: sSubLabel,
          identifierId: details.source_identifier_id || undefined,
          ownerName: details.source_owner_name || undefined,
        });
        fromNode = created.node;
        fromKey = created.key;
      }

      // 4.2 Qabul qiluvchi tugunini (toNode) aniqlash: Karta yoki Kripto/Servis/Hisob/Naqd
      let toNode: IGraphNode | null = null;
      let toKey = '';
      let edgeProviderLabel = providerName;

      if (destType !== TransferDestinationType.CARD) {
        const ident = tr.receiver_identifier;
        const dPlatform = details.platform || '';
        const dNetwork = details.network || '';
        const dVal = details.value || '';
        const displayLabel =
          tr.destination_label ||
          (ident ? `${ident.type_label || ident.type}: ${ident.raw_value}` : null) ||
          dVal ||
          dPlatform ||
          resolveChannelDefaultLabel(destType);
        const subLabel =
          dPlatform && dNetwork
            ? `${dPlatform} · ${dNetwork}`
            : dPlatform || dNetwork || ident?.type_label || resolveChannelDefaultLabel(destType);
        const created = getOrCreateChannelNode({
          channelType: destType,
          displayLabel,
          subLabel,
          identifierId: ident?.id || undefined,
          ownerName: details.owner_name || undefined,
        });
        toNode = created.node;
        toKey = created.key;
        if (dPlatform) {
          edgeProviderLabel = dNetwork ? `${dPlatform} · ${dNetwork}` : dPlatform;
        }
      } else if (rClean) {
        toNode = getOrCreateNode(receiverCard, rClean, 'MULE_DROPPER');
        toKey = rClean;
        if (sourceType !== TransferDestinationType.CARD && details.source_platform) {
          edgeProviderLabel = details.source_network
            ? `${details.source_platform} · ${details.source_network}`
            : details.source_platform;
        }
      }

      if (fromNode && toNode && fromNode.id !== toNode.id) {
        fromNode.totalOut += amount;
        fromNode.outDegree += 1;
        toNode.totalIn += amount;
        toNode.inDegree += 1;

        const edgeKey = curr === 'UZS' ? `${fromKey}__${toKey}` : `${fromKey}__${toKey}__${curr}`;
        if (edgeMap.has(edgeKey)) {
          const existingEdge = edgeMap.get(edgeKey)!;
          existingEdge.amount += amount;
          existingEdge.displayAmount = (existingEdge.displayAmount ?? 0) + rawAmount;
          existingEdge.transactionsCount += 1;
          existingEdge.lastDate = this.pickLatestDate(existingEdge.lastDate, dateStr);
        } else {
          edgeMap.set(edgeKey, {
            id: tr.id || edgeKey,
            from: fromNode.id,
            to: toNode.id,
            amount,
            displayAmount: rawAmount,
            currency: curr,
            paymentProvider: edgeProviderLabel,
            transactionsCount: 1,
            lastDate: dateStr,
            applicationId: tr.application_id || undefined,
            applicationNumber: tr.application?.application_number || undefined,
          });
        }
      }

      // 4.3 Transferga bevosita bog'langan arizani har ikkala tugunning linkedApplications ro'yxatiga qo'shish
      // (Bitta arizada bir nechta o'tkazma bo'lsa ham barcha kartalar arizalar ro'yxatida to'liq chiqadi)
      if (tr.application && !tr.application.is_deleted) {
        if (fromNode) {
          attachLinkedApplication(fromNode, tr.application, 'SENDER', {
            transferAmount: rawAmount,
            currency: curr,
            paymentProvider: edgeProviderLabel,
          });
        }
        if (toNode) {
          attachLinkedApplication(toNode, tr.application, 'RECEIVER', {
            transferAmount: rawAmount,
            currency: curr,
            paymentProvider: edgeProviderLabel,
          });
        }
      }
    }

    // 5. Arizalarni ko'rib chiqish va arizalarga tegishli o'tkazmalarni kiritish
    for (const app of applications) {
      const appNumber = app.application_number || 'Raqamsiz';
      const rawDate = app.date || app.created_at;
      const appDate: string | null = rawDate
        ? typeof rawDate === 'string'
          ? rawDate
          : rawDate.toISOString()
        : null;
      const citizenName = app.citizen?.full_name?.trim() || 'Noma‘lum fuqaro';
      const citizenPhone = app.citizen?.phone_number || null;
      const statusLabel = app.application_status?.name || app.status || 'YANGI';
      const statusColor = app.application_status?.color || '#3b82f6';

      // 5.1 Asosiy transfer
      const tr = app.transfer;
      if (tr) {
        const sClean = tr.sender_card ? this.cleanCard(tr.sender_card.card_number) : '';
        const rClean = tr.receiver_card ? this.cleanCard(tr.receiver_card.card_number) : '';
        const amount = Number(tr.amount) || 0;
        const providerName = tr.payment_provider?.name || 'To‘lov tizimi';

        // Qabul qiluvchi karta
        if (rClean) {
          const rNode = getOrCreateNode(tr.receiver_card, rClean, 'MULE_DROPPER');
          attachLinkedApplication(rNode, app, 'RECEIVER', {
            transferAmount: amount,
            currency: (tr.currency || 'UZS').toUpperCase(),
            paymentProvider: providerName,
          });
        }

        // Jo'natuvchi karta
        if (sClean) {
          const sNode = getOrCreateNode(tr.sender_card, sClean, 'VICTIM_SOURCE');
          attachLinkedApplication(sNode, app, 'SENDER', {
            transferAmount: amount,
            currency: (tr.currency || 'UZS').toUpperCase(),
            paymentProvider: providerName,
          });
        }

        // Agar jo'natuvchi karta bo'lmay, faqat arizachi bo'lsa va qabul qiluvchi bo'lsa
        if (!sClean && rClean && app.citizen) {
          const citKey = `cit__${app.citizen.id}`;
          const trCurr = (tr.currency || 'UZS').toUpperCase();
          const flowAmount = !hasUzsFlow || trCurr === 'UZS' ? amount : 0;
          if (!nodeMap.has(citKey)) {
            nodeMap.set(citKey, {
              id: citKey,
              cardNumber: app.citizen.full_name?.trim() || 'Arizachi',
              maskedCard: citizenName,
              bankName: `Ariza № ${appNumber}`,
              totalIn: 0,
              totalOut: 0,
              netFlow: 0,
              inDegree: 0,
              outDegree: 0,
              reportsCount: 0,
              reportIds: [],
              riskScore: 10,
              role: 'VICTIM_SOURCE',
              isBlacklisted: false,
              ownerName: citizenName,
              phone: citizenPhone || undefined,
              passport: app.citizen.passport || undefined,
              pinfl: app.citizen.pinfl || undefined,
              linkedApplications: [],
            });
          }
          const citNode = nodeMap.get(citKey)!;
          citNode.totalOut += flowAmount;
          citNode.outDegree += 1;
          if (!citNode.reportIds.includes(app.id)) {
            citNode.reportIds.push(app.id);
            citNode.reportsCount += 1;
            citNode.linkedApplications?.push({
              id: app.id,
              application_number: appNumber,
              status: app.status,
              status_label: statusLabel,
              status_color: statusColor,
              date: appDate,
              citizen_name: citizenName,
              citizen_phone: citizenPhone,
              role_in_that_app: 'SENDER',
              transfer_amount: amount,
              currency: trCurr,
              payment_provider: providerName,
              description: app.description,
            });
          }
          const rNode = nodeMap.get(rClean);
          if (rNode) {
            rNode.totalIn += flowAmount;
            rNode.inDegree += 1;
            const edgeKey = `${citKey}__${rClean}`;
            if (edgeMap.has(edgeKey)) {
              const existingEdge = edgeMap.get(edgeKey)!;
              existingEdge.amount += flowAmount;
              existingEdge.transactionsCount += 1;
              existingEdge.lastDate = this.pickLatestDate(existingEdge.lastDate, appDate || '');
            } else {
              edgeMap.set(edgeKey, {
                id: `edge_${app.id}`,
                from: citNode.id,
                to: rNode.id,
                amount: flowAmount,
                paymentProvider: providerName,
                transactionsCount: 1,
                lastDate: appDate || '',
                applicationId: app.id,
                applicationNumber: appNumber,
              });
            }
          }
        }
      }

      // 5.2 Arizaning to'g'ridan-to'g'ri biriktirilgan kartasi (app.card)
      if (app.card) {
        const cClean = this.cleanCard(app.card.card_number);
        if (cClean) {
          const cNode = getOrCreateNode(app.card, cClean, 'VICTIM_SOURCE');
          attachLinkedApplication(cNode, app, 'RELATED');
        }
      }
    }

    // 6. Rollar va Risk Ballarini hisoblash
    const specialExitRoles = new Set<GraphCardRole>([
      'ATM_TERMINAL',
      'CRYPTO_CASHOUT',
      'PLATFORM_CASHOUT',
      'BANK_ACCOUNT_OUT',
    ]);

    for (const node of nodeMap.values()) {
      node.netFlow = node.totalIn - node.totalOut;

      if (node.linkedApplications && node.linkedApplications.length > 1) {
        node.linkedApplications.sort((a, b) => {
          const tA = a.date ? new Date(a.date).getTime() : 0;
          const tB = b.date ? new Date(b.date).getTime() : 0;
          return (Number.isNaN(tB) ? 0 : tB) - (Number.isNaN(tA) ? 0 : tA);
        });
      }

      if (specialExitRoles.has(node.role)) {
        node.riskScore = Math.min(95, 70 + (node.inDegree + node.outDegree) * 6);
      } else if (node.inDegree > 0 && node.outDegree === 0) {
        node.role = 'MULE_DROPPER';
        node.riskScore = Math.min(95, 60 + node.inDegree * 10 + (node.reportsCount > 1 ? 20 : 0));
      } else if (node.inDegree > 0 && node.outDegree > 0) {
        node.role = 'TRANSIT';
        node.riskScore = Math.min(85, 40 + (node.inDegree + node.outDegree) * 5);
      } else {
        node.role = 'VICTIM_SOURCE';
        node.riskScore = 15;
      }
    }

    // 7. Filtrlash
    let nodes = Array.from(nodeMap.values());
    let edges = Array.from(edgeMap.values());

    // Qidiruv filtri (mos tugunning barcha ko'p bosqichli kirim va chiqim oqim zanjiri saqlanadi)
    if (filter.searchCard) {
      const q = filter.searchCard.toLowerCase().replace(/\s+/g, '');
      const qDigits = filter.searchCard.replace(/\D/g, '');
      const matchedNodeIds = new Set(
        nodes
          .filter((n) => {
            const cardMatch =
              n.cardNumber.toLowerCase().includes(q) ||
              (qDigits.length >= 4 && n.cardNumber.replace(/\D/g, '').includes(qDigits));
            const ownerMatch = (n.ownerName || '').toLowerCase().replace(/\s+/g, '').includes(q);
            const bankMatch = (n.bankName || '').toLowerCase().replace(/\s+/g, '').includes(q);
            const phoneMatch =
              qDigits.length >= 4 && (n.phone || '').replace(/\D/g, '').includes(qDigits);
            return cardMatch || ownerMatch || bankMatch || phoneMatch;
          })
          .map((n) => n.id),
      );
      const { nodeIds: keepNodeIds, edgeIds: keepEdgeIds } = this.collectDirectedFlowSubgraph(
        matchedNodeIds,
        edges,
      );
      edges = edges.filter((e) => keepEdgeIds.has(e.id));
      nodes = nodes.filter((n) => keepNodeIds.has(n.id));
    }

    // Minimal summa filtri
    if (filter.minAmount && filter.minAmount > 0) {
      edges = edges.filter((e) => e.amount >= filter.minAmount!);
      const connectedNodeIds = new Set<string>();
      edges.forEach((e) => {
        connectedNodeIds.add(e.from);
        connectedNodeIds.add(e.to);
      });
      nodes = nodes.filter((n) => connectedNodeIds.has(n.id));
    }

    // Xavf darajasi / kanal filtri (tanlangan rol tugunlari hamda ularning oqim qo'shnilari ko'rsatiladi)
    if (filter.riskLevel && filter.riskLevel !== 'ALL') {
      let roleMatchedNodes = nodes;
      if (filter.riskLevel === 'RED') {
        roleMatchedNodes = nodes.filter((n) => n.role === 'MULE_DROPPER' || n.riskScore >= 70);
      } else if (filter.riskLevel === 'YELLOW') {
        roleMatchedNodes = nodes.filter((n) => n.role === 'TRANSIT');
      } else if (filter.riskLevel === 'BLUE') {
        roleMatchedNodes = nodes.filter((n) => n.role === 'VICTIM_SOURCE');
      } else if (filter.riskLevel === 'CRYPTO') {
        roleMatchedNodes = nodes.filter((n) => n.role === 'CRYPTO_CASHOUT');
      } else if (filter.riskLevel === 'CASH') {
        roleMatchedNodes = nodes.filter((n) => n.role === 'ATM_TERMINAL');
      } else if (filter.riskLevel === 'PLATFORM') {
        roleMatchedNodes = nodes.filter(
          (n) => n.role === 'PLATFORM_CASHOUT' || n.role === 'BANK_ACCOUNT_OUT',
        );
      }
      const matchedNodeIds = new Set(roleMatchedNodes.map((n) => n.id));
      edges = edges.filter((e) => matchedNodeIds.has(e.from) || matchedNodeIds.has(e.to));
      const keepNodeIds = new Set<string>(matchedNodeIds);
      for (const e of edges) {
        keepNodeIds.add(e.from);
        keepNodeIds.add(e.to);
      }
      nodes = nodes.filter((n) => keepNodeIds.has(n.id));
    }

    const totalFlowAmount = edges.reduce((acc, e) => acc + (Number(e.amount) || 0), 0);
    const filteredDroppers = nodes.filter(
      (n) => n.role === 'MULE_DROPPER' || specialExitRoles.has(n.role),
    ).length;
    const filteredTransit = nodes.filter((n) => n.role === 'TRANSIT').length;
    const filteredBlacklisted = nodes.filter((n) => n.riskScore >= 75).length;

    return {
      nodes,
      edges,
      summary: {
        totalCards: nodes.length,
        totalFlowAmount,
        droppersCount: filteredDroppers,
        transitCount: filteredTransit,
        blacklistedCount: filteredBlacklisted,
      },
    };
  }

  /**
   * Karta bo'yicha batafsil ma'lumot olish (butun global grafni qurmasdan, to'g'ridan-to'g'ri SQL orqali)
   */
  async getCardDetails(cardNumber: string, currentUser?: JwtAccessPayload) {
    const cleanNum = this.cleanCard(cardNumber);
    if (!cleanNum) {
      return { card: null, node: undefined, linkedApplications: [] };
    }

    const allowedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    if (allowedDistrictIds !== null && allowedDistrictIds.length === 0) {
      return { card: null, node: undefined, linkedApplications: [] };
    }

    const card = await this.cardRepo.findOne({
      where: [{ card_number: cleanNum }, { masked_number: cleanNum }],
      relations: { bank: true, citizen: true },
    });

    if (!card) {
      return { card: null, node: undefined, linkedApplications: [] };
    }

    const cardTransfers = await this.transferRepo.find({
      where: [{ sender_card_id: card.id }, { receiver_card_id: card.id }, { card_id: card.id }],
      relations: {
        payment_provider: true,
        application: { citizen: true, application_status: true },
      },
      order: { created_at: 'DESC' },
    });

    const directAppsQb = this.applicationRepo
      .createQueryBuilder('app')
      .leftJoinAndSelect('app.citizen', 'citizen')
      .leftJoinAndSelect('app.application_status', 'application_status')
      .leftJoinAndSelect('app.transfer', 'transfer')
      .leftJoinAndSelect('transfer.payment_provider', 'payment_provider')
      .where('app.is_deleted = false')
      .andWhere(
        `(app.card_id = :cardId OR transfer.sender_card_id = :cardId OR transfer.receiver_card_id = :cardId OR EXISTS (SELECT 1 FROM transfers t WHERE t.application_id = app.id AND (t.sender_card_id = :cardId OR t.receiver_card_id = :cardId OR t.card_id = :cardId)))`,
        { cardId: card.id },
      );

    if (allowedDistrictIds !== null) {
      directAppsQb.andWhere('app.district_id IN (:...allowedDistrictIds)', { allowedDistrictIds });
    }

    const linkedAppsRaw = await directAppsQb.orderBy('app.created_at', 'DESC').take(200).getMany();

    if (allowedDistrictIds !== null && linkedAppsRaw.length === 0) {
      const citizenDistrictAllowed = Boolean(
        card.citizen?.district_id && allowedDistrictIds.includes(card.citizen.district_id),
      );
      if (!citizenDistrictAllowed) {
        return { card: null, node: undefined, linkedApplications: [] };
      }
    }

    const allowedAppSet = new Set(linkedAppsRaw.map((a) => a.id));
    let totalIn = 0;
    let totalOut = 0;
    let inDegree = 0;
    let outDegree = 0;

    for (const tr of cardTransfers) {
      if (tr.application?.is_deleted) continue;
      if (
        allowedDistrictIds !== null &&
        tr.application_id &&
        !allowedAppSet.has(tr.application_id)
      ) {
        continue;
      }
      const amt = Number(tr.amount) || 0;
      const isUzs = !tr.currency || tr.currency.toUpperCase() === 'UZS';
      if (tr.receiver_card_id === card.id) {
        inDegree += 1;
        if (isUzs) totalIn += amt;
      }
      if (tr.sender_card_id === card.id) {
        outDegree += 1;
        if (isUzs) totalOut += amt;
      }
    }

    const linkedApplications: LinkedApplicationInfo[] = linkedAppsRaw.map((app) => {
      const roleInApp: 'RECEIVER' | 'SENDER' | 'RELATED' =
        app.transfer?.receiver_card_id === card.id
          ? 'RECEIVER'
          : app.transfer?.sender_card_id === card.id
            ? 'SENDER'
            : 'RELATED';
      const rawDate = app.date || app.created_at;
      return {
        id: app.id,
        application_number: app.application_number || 'Raqamsiz',
        status: app.status,
        status_label: app.application_status?.name || app.status || 'YANGI',
        status_color: app.application_status?.color || '#3b82f6',
        date: rawDate ? (typeof rawDate === 'string' ? rawDate : rawDate.toISOString()) : null,
        citizen_name: app.citizen?.full_name?.trim() || 'Noma‘lum fuqaro',
        citizen_phone: app.citizen?.phone_number || null,
        role_in_that_app: roleInApp,
        transfer_amount: app.transfer?.amount ? Number(app.transfer.amount) : null,
        currency: app.transfer?.currency || 'UZS',
        payment_provider: app.transfer?.payment_provider?.name || null,
        description: app.description,
      };
    });

    let role: GraphCardRole = 'VICTIM_SOURCE';
    let riskScore = 15;
    if (inDegree > 0 && outDegree === 0) {
      role = 'MULE_DROPPER';
      riskScore = Math.min(95, 60 + inDegree * 10 + (linkedApplications.length > 1 ? 20 : 0));
    } else if (inDegree > 0 && outDegree > 0) {
      role = 'TRANSIT';
      riskScore = Math.min(85, 40 + (inDegree + outDegree) * 5);
    }

    const ownerName = card.full_name || card.citizen?.full_name?.trim() || undefined;

    const node: IGraphNode = {
      id: card.id,
      cardNumber: cleanNum,
      maskedCard: this.formatCard(cleanNum),
      bankName: card.bank?.name || this.identifyBank(cleanNum),
      totalIn,
      totalOut,
      netFlow: totalIn - totalOut,
      inDegree,
      outDegree,
      reportsCount: linkedApplications.length,
      reportIds: linkedApplications.map((a) => a.id),
      riskScore,
      role,
      isBlacklisted: riskScore >= 75,
      ownerName: ownerName || undefined,
      phone: card.citizen?.phone_number || undefined,
      passport: card.citizen?.passport || undefined,
      pinfl: card.citizen?.pinfl || undefined,
      linkedApplications,
    };

    return {
      card,
      node,
      linkedApplications,
    };
  }
}

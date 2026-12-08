import { ConflictException, ForbiddenException } from '@nestjs/common';
import { In, Repository } from 'typeorm';

import { Role } from '../../common/enums/role.enum';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { isDistrictScopedRole } from '../../common/utils/district-scope.util';
import { Application } from '../applications/application.entity';
import { Citizen } from '../applications/citizens/citizen.entity';
import { Card } from '../applications/transfers/cards/card.entity';
import { Transfer } from '../applications/transfers/transfer.entity';
import {
  FinancialFlowService,
  IGraphEdge,
  IGraphNode,
} from '../financial-flow/financial-flow.service';
import { User } from '../users/user.entity';
import { DigitalIdentifierEntity } from './entities/digital-identifier.entity';
import { EntityApplicationLink, EntityLinkRole } from './entities/entity-application-link.entity';
import { PhoneEntity } from './entities/phone.entity';
import type {
  DossierApplicationItem,
  DossierMicroStats,
  DossierTransferItem,
  FullDossierResponse,
  INetworkEdge,
  INetworkGraph,
  INetworkNode,
  MultiHopChainItem,
  ProbableMatchItem,
} from './intelligence.types';
import { formatPhoneDisplay } from './utils/identifier-normalizer.util';

export abstract class IntelligenceBaseService {
  constructor(
    protected readonly linkRepo: Repository<EntityApplicationLink>,
    protected readonly appRepo: Repository<Application>,
    protected readonly userRepo: Repository<User>,
    protected readonly financialFlowService: FinancialFlowService,
  ) {}

  protected assertCanMutate(currentUser?: JwtAccessPayload): void {
    if (currentUser?.role === Role.BOSS || currentUser?.role === Role.USER) {
      throw new ForbiddenException(
        "Ushbu foydalanuvchi hisobi faqat ma'lumotlarni ko'rish (read-only) rejimida ishlaydi",
      );
    }
  }

  protected async getUserPermissionsContext(currentUser?: JwtAccessPayload): Promise<{
    canMutate: boolean;
    isDistrictOfficer: boolean;
    assignedDistrictIds: string[];
  }> {
    if (!currentUser) {
      return { canMutate: true, isDistrictOfficer: false, assignedDistrictIds: [] };
    }
    if (currentUser.role === Role.BOSS) {
      return { canMutate: false, isDistrictOfficer: false, assignedDistrictIds: [] };
    }
    if (isDistrictScopedRole(currentUser.role)) {
      const u = await this.userRepo.findOne({
        where: { auth_id: currentUser.sub },
        relations: { assigned_districts: true },
      });
      return {
        canMutate: currentUser.role !== Role.USER,
        isDistrictOfficer: true,
        assignedDistrictIds: u?.assigned_districts?.map((d) => d.id) || [],
      };
    }
    return { canMutate: true, isDistrictOfficer: false, assignedDistrictIds: [] };
  }

  protected assertDossierDistrictAccess(
    permCtx: { isDistrictOfficer: boolean; assignedDistrictIds: string[] },
    opts: {
      citizenDistrictId?: string | null;
      directApps: Application[];
      multiHopChains?: MultiHopChainItem[];
    },
  ): void {
    if (!permCtx.isDistrictOfficer) return;
    if (permCtx.assignedDistrictIds.length === 0) {
      throw new ForbiddenException(
        "Sizga tuman biriktirilmagan — 360° dosye ma'lumotlariga kirish taqiqlangan",
      );
    }
    if (opts.citizenDistrictId && permCtx.assignedDistrictIds.includes(opts.citizenDistrictId)) {
      return;
    }
    const hasOwnDistrictApp = opts.directApps.some(
      (a) =>
        !a.is_deleted &&
        Boolean(a.district_id) &&
        permCtx.assignedDistrictIds.includes(a.district_id!),
    );
    if (hasOwnDistrictApp) return;

    const hasOwnMultiHopChain = Boolean(
      opts.multiHopChains?.some(
        (m) =>
          Boolean(m.target_application.district_id) &&
          permCtx.assignedDistrictIds.includes(m.target_application.district_id!),
      ),
    );
    if (hasOwnMultiHopChain) return;

    throw new ForbiddenException(
      "Siz faqat o'zingizga biriktirilgan tuman(lar)ga aloqador ob'ektlar 360° dosyesini ko'ra olasiz",
    );
  }

  protected async assertOfficerCanMutateCitizen(
    citizen: Citizen,
    currentUser?: JwtAccessPayload,
  ): Promise<void> {
    const permCtx = await this.getUserPermissionsContext(currentUser);
    if (!permCtx.isDistrictOfficer) return;
    if (permCtx.assignedDistrictIds.length === 0) {
      throw new ForbiddenException('Sizga tuman biriktirilmagan');
    }
    if (!citizen.district_id || permCtx.assignedDistrictIds.includes(citizen.district_id)) {
      return;
    }
    const linked = await this.linkRepo.find({
      where: { citizen_id: citizen.id },
      relations: { application: true },
    });
    const hasAccessibleApp = linked.some(
      (l) =>
        l.application &&
        !l.application.is_deleted &&
        Boolean(l.application.district_id) &&
        permCtx.assignedDistrictIds.includes(l.application.district_id!),
    );
    if (!hasAccessibleApp) {
      throw new ForbiddenException(
        "Siz boshqa tumanga biriktirilgan va tumaningiz ishlarida qatnashmagan fuqaro ma'lumotlarini o'zgartira olmaysiz",
      );
    }
  }

  protected canEditApp(
    appDistrictId: string | null | undefined,
    ctx: { canMutate: boolean; isDistrictOfficer: boolean; assignedDistrictIds: string[] },
  ): boolean {
    if (!ctx.canMutate) return false;
    if (!ctx.isDistrictOfficer) return true;
    if (!appDistrictId) return false;
    return ctx.assignedDistrictIds.includes(appDistrictId);
  }

  protected assertCanReassignOwnership(
    existingCitizenId: string | null | undefined,
    targetCitizenId: string,
    entityLabel: string,
    currentUser?: JwtAccessPayload,
  ): void {
    if (!existingCitizenId || existingCitizenId === targetCitizenId) return;
    const isPrivilegedAdmin =
      currentUser?.role === Role.SUPER_ADMIN || currentUser?.role === Role.ADMIN;
    if (!isPrivilegedAdmin) {
      throw new ConflictException(
        `Ushbu ${entityLabel} allaqachon boshqa fuqaroga biriktirilgan. Uni qayta biriktirish uchun Admin ruxsati talab etiladi`,
      );
    }
  }

  protected normalizePersonName(name?: string | null): string {
    if (!name) return '';
    return name
      .toLowerCase()
      .replace(/['ʻʼ`‘’]/g, "'")
      .replace(/[^a-z0-9а-яёўқғҳ'\s]/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  protected formatCardDisplay(num?: string | null, masked?: string | null): string {
    const clean = (num || '').replace(/\D/g, '');
    if (clean.length === 16) {
      return `${clean.slice(0, 4)} ${clean.slice(4, 8)} ${clean.slice(8, 12)} ${clean.slice(12, 16)}`;
    }
    return masked || num || 'Raqamsiz karta';
  }

  protected formatCitizenFullName(cit?: Citizen | null): string {
    if (!cit) return 'Nomaʼlum shaxs';
    return cit.full_name?.trim() || 'Ism kiritilmagan';
  }

  // ===========================================================================
  // 1. GLOBAL QIDIRUV (CTRL + K COMMAND PALETTE)
  // ===========================================================================

  public buildMicroStats(
    directApps: DossierApplicationItem[],
    transfers: DossierTransferItem[],
  ): DossierMicroStats {
    let victimAppsCount = 0;
    let suspectOrDropperAppsCount = 0;
    let witnessAppsCount = 0;
    let totalLossInLinkedApps = 0;

    const districtMap = new Map<string, { name: string; count: number; loss: number }>();
    const crimeMap = new Map<string, { article: string; title: string | null; count: number }>();
    const providerMap = new Map<string, { name: string; count: number; amount: number }>();
    const allDates: number[] = [];

    const dominantAppCurrency = (() => {
      const nonZero = directApps.filter((a) => Number(a.transfer_amount || 0) > 0);
      if (nonZero.some((a) => (a.currency || 'UZS').toUpperCase() === 'UZS')) return 'UZS';
      return (nonZero[0]?.currency || 'UZS').toUpperCase();
    })();

    for (const a of directApps) {
      if (a.role_in_app === 'VICTIM') victimAppsCount++;
      else if (
        a.role_in_app === 'SUSPECT' ||
        a.role_in_app === 'DROPPER' ||
        a.role_in_app === 'TRANSIT'
      )
        suspectOrDropperAppsCount++;
      else if (a.role_in_app === 'WITNESS') witnessAppsCount++;

      const amt = Number(a.transfer_amount || 0);
      const curr = (a.currency || 'UZS').toUpperCase();
      if (curr === dominantAppCurrency) {
        totalLossInLinkedApps += amt;
      }

      if (a.date) {
        const ts = new Date(a.date).getTime();
        if (!isNaN(ts)) allDates.push(ts);
      }

      if (a.district_name) {
        const d = districtMap.get(a.district_name) || {
          name: a.district_name,
          count: 0,
          loss: 0,
        };
        d.count++;
        if (curr === dominantAppCurrency) {
          d.loss += amt;
        }
        districtMap.set(a.district_name, d);
      }

      if (a.crime_article) {
        const c = crimeMap.get(a.crime_article) || {
          article: a.crime_article,
          title: a.crime_method || null,
          count: 0,
        };
        c.count++;
        crimeMap.set(a.crime_article, c);
      }

      if (transfers.length === 0 && a.payment_provider) {
        const p = providerMap.get(a.payment_provider) || {
          name: a.payment_provider,
          count: 0,
          amount: 0,
        };
        p.count++;
        if (curr === dominantAppCurrency) {
          p.amount += amt;
        }
        providerMap.set(a.payment_provider, p);
      }
    }

    let totalIncomingAmount = 0;
    let totalOutgoingAmount = 0;
    let totalInternalAmount = 0;
    let maxTransactionAmount = 0;
    const dominantTransferCurrency = (() => {
      const nonZero = transfers.filter((t) => Number(t.amount || 0) > 0);
      if (nonZero.some((t) => (t.currency || 'UZS').toUpperCase() === 'UZS')) return 'UZS';
      return (nonZero[0]?.currency || 'UZS').toUpperCase();
    })();

    const hourlySlots = [
      { slot: '00:00–04:00', count: 0, amount: 0 },
      { slot: '04:00–08:00', count: 0, amount: 0 },
      { slot: '08:00–12:00', count: 0, amount: 0 },
      { slot: '12:00–16:00', count: 0, amount: 0 },
      { slot: '16:00–20:00', count: 0, amount: 0 },
      { slot: '20:00–24:00', count: 0, amount: 0 },
    ];

    for (const tr of transfers) {
      const amt = Number(tr.amount || 0);
      const curr = (tr.currency || 'UZS').toUpperCase();
      const countableAmt = curr === dominantTransferCurrency ? amt : 0;

      if (tr.direction === 'INCOMING') totalIncomingAmount += countableAmt;
      else if (tr.direction === 'OUTGOING') totalOutgoingAmount += countableAmt;
      else totalInternalAmount += countableAmt;

      if (countableAmt > maxTransactionAmount) maxTransactionAmount = countableAmt;

      if (tr.transfer_date) {
        const ts = new Date(tr.transfer_date).getTime();
        if (!isNaN(ts)) allDates.push(ts);
      }

      if (tr.payment_provider) {
        const p = providerMap.get(tr.payment_provider) || {
          name: tr.payment_provider,
          count: 0,
          amount: 0,
        };
        p.count++;
        p.amount += countableAmt;
        providerMap.set(tr.payment_provider, p);
      }

      let hour: number | null = null;
      if (tr.transfer_time) {
        const m = tr.transfer_time.match(/^(\d{1,2}):/);
        if (m) hour = parseInt(m[1], 10);
      }
      if (hour !== null && hour >= 0 && hour < 24) {
        const idx = Math.min(Math.floor(hour / 4), 5);
        hourlySlots[idx].count++;
        hourlySlots[idx].amount += countableAmt;
      }
    }

    const totalVolume = totalIncomingAmount + totalOutgoingAmount + totalInternalAmount;
    const avgTransactionAmount =
      transfers.length > 0 ? Math.round(totalVolume / transfers.length) : 0;

    allDates.sort((a, b) => a - b);
    const firstSeenDate = allDates.length > 0 ? new Date(allDates[0]).toISOString() : null;
    const lastSeenDate =
      allDates.length > 0 ? new Date(allDates[allDates.length - 1]).toISOString() : null;
    const activeSpanDays =
      allDates.length >= 2
        ? Math.max(1, Math.ceil((allDates[allDates.length - 1] - allDates[0]) / (1000 * 3600 * 24)))
        : allDates.length === 1
          ? 1
          : 0;

    const isCrossRoleCollision = victimAppsCount > 0 && suspectOrDropperAppsCount > 0;

    let riskScore = 10;
    if (suspectOrDropperAppsCount > 0) {
      riskScore = Math.min(
        98,
        65 + suspectOrDropperAppsCount * 10 + (isCrossRoleCollision ? 10 : 0),
      );
    } else if (totalIncomingAmount > 0 && totalOutgoingAmount > 0) {
      riskScore = 45;
    } else if (victimAppsCount > 0) {
      riskScore = 15;
    }

    const riskLevel: DossierMicroStats['riskLevel'] =
      riskScore >= 80 ? 'CRITICAL' : riskScore >= 60 ? 'HIGH' : riskScore >= 35 ? 'MEDIUM' : 'LOW';

    const riskLabel = isCrossRoleCollision
      ? 'Ikki tomonlama shubhali profil (Jabrlanuvchi + Dropper/Gumonlanuvchi)'
      : riskLevel === 'CRITICAL'
        ? 'Oʻta xavfli seriyali firibgar / Dropper'
        : riskLevel === 'HIGH'
          ? 'Yuqori xavfli (Gumonlanuvchi / Dropper)'
          : riskLevel === 'MEDIUM'
            ? 'Tranzit / Tekshiruv talab etiladi'
            : 'Jabrlanuvchi / Oddiy fuqaro';

    return {
      totalApplications: directApps.length,
      victimAppsCount,
      suspectOrDropperAppsCount,
      witnessAppsCount,
      isCrossRoleCollision,
      totalLossInLinkedApps,
      totalIncomingAmount,
      totalOutgoingAmount,
      netFlowAmount: totalIncomingAmount - totalOutgoingAmount,
      transactionsCount: transfers.length,
      avgTransactionAmount,
      maxTransactionAmount,
      firstSeenDate,
      lastSeenDate,
      activeSpanDays,
      riskScore,
      riskLevel,
      riskLabel,
      hourlyDistribution: hourlySlots,
      byDistrict: Array.from(districtMap.values()).sort((a, b) => b.count - a.count),
      byPaymentProvider: Array.from(providerMap.values()).sort((a, b) => b.amount - a.amount),
      byCrime: Array.from(crimeMap.values()).sort((a, b) => b.count - a.count),
    };
  }

  protected async loadDetailedApplications(appIds: string[]): Promise<Application[]> {
    if (appIds.length === 0) return [];
    return this.appRepo.find({
      where: { id: In(appIds), is_deleted: false },
      relations: {
        application_status: true,
        citizen: true,
        district: true,
        crime: true,
        crime_method: true,
        damages: true,
        card: { bank: true, citizen: true },
        transfer: {
          payment_provider: true,
          sender_card: { bank: true, citizen: true },
          receiver_card: { bank: true, citizen: true },
          custom_fields: true,
        },
        custom_fields: {
          card: { bank: true, citizen: true },
          citizen: true,
          transfer: {
            payment_provider: true,
            sender_card: { bank: true, citizen: true },
            receiver_card: { bank: true, citizen: true },
          },
        },
      },
      order: { date: 'DESC', created_at: 'DESC' },
    });
  }

  protected extractEvidenceFiles(apps: Application[]): FullDossierResponse['evidenceFiles'] {
    const files: FullDossierResponse['evidenceFiles'] = [];
    const seen = new Set<string>();

    const addUrl = (url: unknown, title: string, app: Application) => {
      if (typeof url !== 'string' || !url.trim()) return;
      const u = url.trim();
      if (seen.has(u)) return;
      seen.add(u);
      const isImg = /\.(jpg|jpeg|png|webp|gif|bmp)$/i.test(u);
      files.push({
        url: u,
        title,
        application_id: app.id,
        application_number: app.application_number || 'Raqamsiz',
        is_image: isImg,
      });
    };

    for (const app of apps) {
      for (const cf of app.custom_fields || []) {
        const cfType = String(cf.type || '');
        if (cfType === 'IMAGES' || cfType === 'FILES') {
          if (Array.isArray(cf.value)) {
            cf.value.forEach((v) => addUrl(v, cf.label || 'Dalil fayl', app));
          } else {
            addUrl(cf.value, cf.label || 'Dalil fayl', app);
          }
        }
      }
      for (const tf of app.transfer?.custom_fields || []) {
        const tfType = String(tf.type || '');
        if (tfType === 'IMAGES' || tfType === 'FILES') {
          if (Array.isArray(tf.value)) {
            tf.value.forEach((v) => addUrl(v, tf.label || 'Chek / Kvitansiya', app));
          } else {
            addUrl(tf.value, tf.label || 'Chek / Kvitansiya', app);
          }
        }
      }
    }
    return files;
  }

  protected buildFinancialSubgraph(
    cards: Card[],
    transfers: Transfer[],
    focusCardIds: Set<string>,
  ): {
    nodes: IGraphNode[];
    edges: IGraphEdge[];
    summary: {
      totalCards: number;
      totalFlowAmount: number;
      droppersCount: number;
      transitCount: number;
      blacklistedCount: number;
    };
  } {
    const nodeMap = new Map<string, IGraphNode>();
    const edgeMap = new Map<string, IGraphEdge>();

    const ensureNode = (c: Card | null | undefined, defaultRole: IGraphNode['role']) => {
      if (!c) return null;
      if (!nodeMap.has(c.id)) {
        const clean = (c.card_number || '').replace(/\D/g, '');
        const owner = c.citizen ? this.formatCitizenFullName(c.citizen) : c.full_name || undefined;
        nodeMap.set(c.id, {
          id: c.id,
          cardNumber: clean || c.masked_number || 'Karta',
          maskedCard: this.formatCardDisplay(c.card_number, c.masked_number),
          bankName: c.bank?.name || this.financialFlowService.identifyBank(clean),
          totalIn: 0,
          totalOut: 0,
          netFlow: 0,
          inDegree: 0,
          outDegree: 0,
          reportsCount: 0,
          reportIds: [],
          riskScore: defaultRole === 'MULE_DROPPER' ? 80 : 20,
          role: defaultRole,
          isBlacklisted: focusCardIds.has(c.id) && defaultRole === 'MULE_DROPPER',
          ownerName: owner,
          phone: c.citizen?.phone_number || undefined,
          passport: c.citizen?.passport || undefined,
          pinfl: c.citizen?.pinfl || undefined,
          linkedApplications: [],
        });
      }
      return nodeMap.get(c.id)!;
    };

    const specialExitRoles = new Set<IGraphNode['role']>([
      'CRYPTO_CASHOUT',
      'ATM_TERMINAL',
      'PLATFORM_CASHOUT',
      'BANK_ACCOUNT_OUT',
    ]);

    const ensureExitNode = (tr: Transfer): IGraphNode | null => {
      const dt = (tr.destination_type || 'CARD').toUpperCase();
      if (dt === 'CARD') return null;
      const role: IGraphNode['role'] =
        dt === 'CRYPTO'
          ? 'CRYPTO_CASHOUT'
          : dt === 'CASH'
            ? 'ATM_TERMINAL'
            : dt === 'BANK_ACCOUNT'
              ? 'BANK_ACCOUNT_OUT'
              : 'PLATFORM_CASHOUT';
      const nodeId = tr.receiver_identifier_id
        ? `ident__${tr.receiver_identifier_id}`
        : `exit__${dt}__${tr.destination_label || tr.id}`;
      if (!nodeMap.has(nodeId)) {
        const label =
          tr.destination_label ||
          tr.receiver_identifier?.raw_value ||
          (dt === 'CASH' ? 'Bankomat / Naqdlashtirish' : dt);
        nodeMap.set(nodeId, {
          id: nodeId,
          cardNumber: label,
          maskedCard: label,
          bankName:
            dt === 'CRYPTO'
              ? 'Kripto-hamyon / Birja'
              : dt === 'CASH'
                ? 'Naqdlashtirish (ATM)'
                : dt === 'BANK_ACCOUNT'
                  ? 'Bank hisob raqami'
                  : 'Onlayn tizim / Platforma',
          totalIn: 0,
          totalOut: 0,
          netFlow: 0,
          inDegree: 0,
          outDegree: 0,
          reportsCount: 0,
          reportIds: [],
          riskScore: 85,
          role,
          isBlacklisted: true,
          linkedApplications: [],
        });
      }
      return nodeMap.get(nodeId)!;
    };

    for (const c of cards) {
      ensureNode(c, 'TRANSIT');
    }

    for (const tr of transfers) {
      const amt = Number(tr.amount || 0);
      const sNode = ensureNode(tr.sender_card, 'VICTIM_SOURCE');
      const rNode = tr.receiver_card
        ? ensureNode(tr.receiver_card, 'MULE_DROPPER')
        : ensureExitNode(tr);
      if (sNode && rNode && sNode.id !== rNode.id) {
        sNode.totalOut += amt;
        sNode.outDegree += 1;
        rNode.totalIn += amt;
        rNode.inDegree += 1;

        const key = `${sNode.id}__${rNode.id}`;
        if (edgeMap.has(key)) {
          const ex = edgeMap.get(key)!;
          ex.amount += amt;
          ex.transactionsCount += 1;
        } else {
          edgeMap.set(key, {
            id: tr.id,
            from: sNode.id,
            to: rNode.id,
            amount: amt,
            paymentProvider: tr.payment_provider?.name || 'Toʻlov',
            transactionsCount: 1,
            lastDate: tr.transfer_date || tr.created_at?.toISOString() || '',
            applicationId: tr.application_id || undefined,
          });
        }
      }
    }

    let droppersCount = 0;
    let transitCount = 0;
    let blacklistedCount = 0;

    for (const n of nodeMap.values()) {
      n.netFlow = n.totalIn - n.totalOut;
      if (specialExitRoles.has(n.role)) {
        droppersCount++;
        if (n.riskScore >= 75) blacklistedCount++;
        continue;
      }
      if (n.inDegree > 0 && n.outDegree === 0) {
        n.role = 'MULE_DROPPER';
        n.riskScore = Math.min(95, 70 + n.inDegree * 8);
        droppersCount++;
      } else if (n.inDegree > 0 && n.outDegree > 0) {
        n.role = 'TRANSIT';
        n.riskScore = 55;
        transitCount++;
      } else {
        n.role = 'VICTIM_SOURCE';
        n.riskScore = 15;
      }
      if (n.riskScore >= 75) blacklistedCount++;
    }

    const edges = Array.from(edgeMap.values());
    return {
      nodes: Array.from(nodeMap.values()),
      edges,
      summary: {
        totalCards: nodeMap.size,
        totalFlowAmount: edges.reduce((sum, e) => sum + e.amount, 0),
        droppersCount,
        transitCount,
        blacklistedCount,
      },
    };
  }

  protected toDossierAppItem(
    app: Application,
    role: EntityLinkRole,
    source: string,
    reasons: string[],
    permCtx: { canMutate: boolean; isDistrictOfficer: boolean; assignedDistrictIds: string[] },
  ): DossierApplicationItem {
    const isRestrictedCrossDistrict =
      permCtx.isDistrictOfficer &&
      (!app.district_id || !permCtx.assignedDistrictIds.includes(app.district_id));

    return {
      id: app.id,
      application_number: isRestrictedCrossDistrict
        ? 'Boshqa tuman arizasi'
        : app.application_number || 'Raqamsiz',
      description: isRestrictedCrossDistrict
        ? 'Boshqa tuman yurituvidagi ariza (maxfiy tafsilotlar yopiq)'
        : app.description || null,
      officer_notes: isRestrictedCrossDistrict ? null : app.officer_notes || null,
      status: app.status,
      status_label: app.application_status?.name || app.status || 'YANGI',
      status_color: app.application_status?.color || '#3b82f6',
      date: app.date ? new Date(app.date).toISOString() : app.created_at.toISOString(),
      district_id: app.district_id,
      district_name: app.district?.name || null,
      crime_article: app.crime?.article || null,
      crime_method: app.crime_method?.name || null,
      victim_name: isRestrictedCrossDistrict
        ? 'Boshqa tuman fuqarosi'
        : app.citizen
          ? this.formatCitizenFullName(app.citizen)
          : null,
      victim_phone: isRestrictedCrossDistrict ? null : app.citizen?.phone_number || null,
      role_in_app: role,
      link_source: source,
      match_reasons: reasons,
      transfer_amount: (() => {
        let uzsSum = 0;
        const seenTrIds = new Set<string>();
        const pushTr = (t?: Transfer | null) => {
          if (!t || t.is_transit) return;
          if (t.id) {
            if (seenTrIds.has(t.id)) return;
            seenTrIds.add(t.id);
          }
          if (!t.currency || t.currency.toUpperCase() === 'UZS') {
            uzsSum += Number(t.amount || 0);
          }
        };
        pushTr(app.transfer);
        for (const cf of app.custom_fields || []) {
          pushTr(cf.transfer);
        }
        for (const d of app.damages || []) {
          if (!d.currency || d.currency.toUpperCase() === 'UZS') {
            uzsSum += Number(d.amount || 0);
          }
        }
        if (uzsSum > 0) return uzsSum;
        return app.transfer?.amount && !app.transfer.is_transit
          ? Number(app.transfer.amount)
          : null;
      })(),
      currency: (() => {
        const hasUzs =
          Boolean(
            app.transfer &&
            !app.transfer.is_transit &&
            (!app.transfer.currency || app.transfer.currency.toUpperCase() === 'UZS') &&
            Number(app.transfer.amount || 0) > 0,
          ) ||
          (app.damages || []).some(
            (d) => (!d.currency || d.currency.toUpperCase() === 'UZS') && Number(d.amount || 0) > 0,
          );
        if (hasUzs) return 'UZS';
        return app.transfer?.currency || 'UZS';
      })(),
      payment_provider: app.transfer?.payment_provider?.name || null,
      can_edit: this.canEditApp(app.district_id, permCtx),
    };
  }

  protected mapTransfersForCardSet(
    rawTransfers: Transfer[],
    ownedCardIds: Set<string>,
    opts?: {
      ownedIdentifierId?: string | null;
      defaultDirection?: DossierTransferItem['direction'];
    },
  ): DossierTransferItem[] {
    return rawTransfers.map((tr) => {
      const sOwned = tr.sender_card_id ? ownedCardIds.has(tr.sender_card_id) : false;
      const rOwned =
        (tr.receiver_card_id ? ownedCardIds.has(tr.receiver_card_id) : false) ||
        Boolean(opts?.ownedIdentifierId && tr.receiver_identifier_id === opts.ownedIdentifierId);
      const direction: DossierTransferItem['direction'] =
        sOwned && rOwned
          ? 'INTERNAL'
          : rOwned
            ? 'INCOMING'
            : sOwned
              ? 'OUTGOING'
              : opts?.defaultDirection || 'INTERNAL';

      const images: string[] = [];
      for (const cf of tr.custom_fields || []) {
        if (String(cf.type || '') === 'IMAGES') {
          if (Array.isArray(cf.value)) {
            cf.value.forEach((v) => typeof v === 'string' && images.push(v));
          } else if (typeof cf.value === 'string') {
            images.push(cf.value);
          }
        }
      }

      return {
        id: tr.id,
        transaction_id: tr.transaction_id,
        direction,
        amount: Number(tr.amount || 0),
        currency: tr.currency || 'UZS',
        transfer_date: tr.transfer_date || (tr.created_at ? tr.created_at.toISOString() : null),
        transfer_time: tr.transfer_time || null,
        payment_provider: tr.payment_provider?.name || null,
        sender_card_id: tr.sender_card_id,
        sender_card_number: tr.sender_card
          ? this.formatCardDisplay(tr.sender_card.card_number, tr.sender_card.masked_number)
          : null,
        sender_owner_name: tr.sender_card?.citizen
          ? this.formatCitizenFullName(tr.sender_card.citizen)
          : tr.sender_card?.full_name || null,
        receiver_card_id: tr.receiver_card_id,
        receiver_card_number: tr.receiver_card
          ? this.formatCardDisplay(tr.receiver_card.card_number, tr.receiver_card.masked_number)
          : null,
        receiver_owner_name: tr.receiver_card?.citizen
          ? this.formatCitizenFullName(tr.receiver_card.citizen)
          : tr.receiver_card?.full_name || null,
        destination_type: tr.destination_type || 'CARD',
        destination_label: tr.destination_label || tr.receiver_identifier?.raw_value || null,
        receiver_identifier_id: tr.receiver_identifier_id || null,
        application_id: tr.application_id,
        application_number: tr.application?.application_number || null,
        images,
      };
    });
  }

  // ===========================================================================
  // 4. FUQARO 360° TAHLILIY DOSYESI (GET /intelligence/dossier/citizen/:id)
  // ===========================================================================

  protected buildCitizenNetworkGraph(
    citizen: Citizen,
    stats: DossierMicroStats,
    cards: Card[],
    phones: PhoneEntity[],
    identifiers: DigitalIdentifierEntity[],
    apps: DossierApplicationItem[],
    probableMatches: ProbableMatchItem[],
    transfers: Transfer[],
  ): INetworkGraph {
    const nodes = new Map<string, INetworkNode>();
    const edges: INetworkEdge[] = [];

    const centerId = `citizen:${citizen.id}`;
    nodes.set(centerId, {
      id: centerId,
      entityId: citizen.id,
      nodeType: 'CITIZEN',
      label: this.formatCitizenFullName(citizen),
      sublabel: citizen.pinfl ? `JSHSHIR: ${citizen.pinfl}` : citizen.passport || 'Fuqaro',
      role: stats.isCrossRoleCollision
        ? 'MIXED'
        : stats.suspectOrDropperAppsCount > 0
          ? 'DROPPER'
          : 'VICTIM',
      riskScore: stats.riskScore,
      appsCount: stats.totalApplications,
      isCenter: true,
      targetRoute: `/citizens/${citizen.id}`,
    });

    for (const c of cards) {
      const nid = `card:${c.id}`;
      nodes.set(nid, {
        id: nid,
        entityId: c.id,
        nodeType: 'CARD',
        label: this.formatCardDisplay(c.card_number, c.masked_number),
        sublabel: c.bank?.name || this.financialFlowService.identifyBank(c.card_number || ''),
        role: stats.suspectOrDropperAppsCount > 0 ? 'DROPPER' : 'VICTIM',
        riskScore: stats.riskScore,
        appsCount: 0,
        targetRoute: `/cards/${c.id}`,
      });
      edges.push({
        id: `e_${centerId}_${nid}`,
        from: centerId,
        to: nid,
        relationType: 'OWNERSHIP',
        label: 'Karta egasi',
      });
    }

    for (const p of phones) {
      const nid = `phone:${p.id}`;
      nodes.set(nid, {
        id: nid,
        entityId: p.id,
        nodeType: 'PHONE',
        label: p.formatted_number || formatPhoneDisplay(p.phone_number) || p.phone_number,
        sublabel: p.operator || 'Telefon',
        role: 'NEUTRAL',
        riskScore: 20,
        appsCount: 0,
        targetRoute: `/dossier/phone/${p.id}`,
      });
      edges.push({
        id: `e_${centerId}_${nid}`,
        from: centerId,
        to: nid,
        relationType: 'OWNERSHIP',
        label: p.is_primary ? 'Asosiy raqam' : p.label || 'Qoʻshimcha raqam',
      });
    }

    for (const ident of identifiers) {
      const nid = `identifier:${ident.id}`;
      nodes.set(nid, {
        id: nid,
        entityId: ident.id,
        nodeType: 'IDENTIFIER',
        label: ident.raw_value,
        sublabel: ident.type_label || ident.type,
        role: 'SUSPECT',
        riskScore: 70,
        appsCount: 0,
        targetRoute: `/dossier/identifier/${ident.id}`,
      });
      edges.push({
        id: `e_${centerId}_${nid}`,
        from: centerId,
        to: nid,
        relationType: 'OWNERSHIP',
        label: ident.type_label || 'Raqamli iz',
      });
    }

    for (const a of apps) {
      const nid = `application:${a.id}`;
      nodes.set(nid, {
        id: nid,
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
      edges.push({
        id: `e_${centerId}_${nid}`,
        from: centerId,
        to: nid,
        relationType:
          a.role_in_app === 'SUSPECT' || a.role_in_app === 'DROPPER'
            ? 'SUSPECT_CLUE'
            : 'VICTIM_LINK',
        label:
          a.role_in_app === 'DROPPER'
            ? 'Dropper'
            : a.role_in_app === 'SUSPECT'
              ? 'Gumonlanuvchi'
              : 'Jabrlanuvchi',
        amount: a.transfer_amount || undefined,
      });
    }

    // Counterparty transfer cards on graph
    for (const tr of transfers.slice(0, 20)) {
      if (tr.sender_card && tr.receiver_card && tr.sender_card.id !== tr.receiver_card.id) {
        const sId = `card:${tr.sender_card.id}`;
        const rId = `card:${tr.receiver_card.id}`;
        if (!nodes.has(sId)) {
          nodes.set(sId, {
            id: sId,
            entityId: tr.sender_card.id,
            nodeType: 'CARD',
            label: this.formatCardDisplay(tr.sender_card.card_number, tr.sender_card.masked_number),
            sublabel: tr.sender_card.full_name || 'Joʻnatuvchi karta',
            role: 'VICTIM',
            riskScore: 15,
            appsCount: 0,
            targetRoute: `/cards/${tr.sender_card.id}`,
          });
        }
        if (!nodes.has(rId)) {
          nodes.set(rId, {
            id: rId,
            entityId: tr.receiver_card.id,
            nodeType: 'CARD',
            label: this.formatCardDisplay(
              tr.receiver_card.card_number,
              tr.receiver_card.masked_number,
            ),
            sublabel: tr.receiver_card.full_name || 'Qabul qiluvchi karta',
            role: 'DROPPER',
            riskScore: 75,
            appsCount: 0,
            targetRoute: `/cards/${tr.receiver_card.id}`,
          });
        }
        edges.push({
          id: `tr_${tr.id}`,
          from: sId,
          to: rId,
          relationType: 'TRANSFER',
          label: `${new Intl.NumberFormat('uz-UZ').format(Number(tr.amount || 0))} UZS`,
          amount: Number(tr.amount || 0),
        });
      }
    }

    for (const pm of probableMatches.slice(0, 5)) {
      const nid = `${pm.target_entity_type}:${pm.target_entity_id}`;
      if (!nodes.has(nid)) {
        nodes.set(nid, {
          id: nid,
          entityId: pm.target_entity_id,
          nodeType: pm.target_entity_type === 'card' ? 'CARD' : 'CITIZEN',
          label: pm.title,
          sublabel: `Ehtimoliy (${pm.confidence}%)`,
          role: 'TRANSIT',
          riskScore: 50,
          appsCount: pm.linked_apps_count,
          targetRoute: pm.target_route,
        });
        edges.push({
          id: `prob_${pm.id}`,
          from: centerId,
          to: nid,
          relationType: 'PROBABLE_MATCH',
          label: `Ehtimoliy F.I.O (${pm.confidence}%)`,
          isDashed: true,
        });
      }
    }

    return { nodes: Array.from(nodes.values()), edges };
  }

  // ===========================================================================
  // 5. PLASTIK KARTA 360° TAHLILIY DOSYESI (GET /intelligence/dossier/card/:id)
  // ===========================================================================
}

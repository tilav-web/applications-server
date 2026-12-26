import { Injectable, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';

import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import {
  buildDualScriptLikeParam,
  normalizeForDualScriptSearch,
  sqlDualScriptLike,
  sqlDualScriptTokensLike,
} from '../../common/utils/dual-script-search.util';
import { escapeLikePattern, normalizePassport } from '../../common/utils/normalization.util';
import { Application } from '../applications/application.entity';
import { shouldIncludeInDamageTotal } from '../applications/application-chain.util';
import { Citizen } from '../applications/citizens/citizen.entity';
import { Card } from '../applications/transfers/cards/card.entity';
import { Transfer } from '../applications/transfers/transfer.entity';
import { DetectedCrime } from '../detected-crimes/entities/detected-crime.entity';
import { DetectedCrimeEvidence } from '../detected-crimes/entities/detected-crime-evidence.entity';
import { DetectedCrimeSuspect } from '../detected-crimes/entities/detected-crime-suspect.entity';
import { FinancialFlowService } from '../financial-flow/financial-flow.service';
import { User } from '../users/user.entity';
import { DigitalIdentifierEntity } from './entities/digital-identifier.entity';
import { EntityApplicationLink, EntityLinkRole } from './entities/entity-application-link.entity';
import { PhoneEntity } from './entities/phone.entity';
import type {
  DetectedCrimeLinkItem,
  GlobalSearchResponse,
  GlobalSearchResultItem,
  LiveRadarResponse,
} from './intelligence.types';
import { IntelligenceBaseService } from './intelligence-base.service';
import {
  formatPhoneDisplay,
  getIdentifierTypeLabel,
  isCardLikeFieldKey,
  isLinkableIdentifierType,
  isPhoneLikeFieldKey,
  normalizeIdentifierValue,
  normalizePhoneDigits,
} from './utils/identifier-normalizer.util';

const FRAUD_LINK_ROLES: ReadonlySet<EntityLinkRole> = new Set(['SUSPECT', 'DROPPER', 'TRANSIT']);

function isFraudLinkRole(role?: string | null): boolean {
  return Boolean(role && FRAUD_LINK_ROLES.has(role as EntityLinkRole));
}

@Injectable()
export class IntelligenceSearchService extends IntelligenceBaseService {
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
    @Optional()
    @InjectRepository(DetectedCrime)
    private readonly detectedCrimeRepo?: Repository<DetectedCrime>,
    @Optional()
    @InjectRepository(DetectedCrimeSuspect)
    private readonly detectedCrimeSuspectRepo?: Repository<DetectedCrimeSuspect>,
    @Optional()
    @InjectRepository(DetectedCrimeEvidence)
    private readonly detectedCrimeEvidenceRepo?: Repository<DetectedCrimeEvidence>,
  ) {
    super(linkRepo, appRepo, userRepo, financialFlowService);
  }

  async globalSearch(
    rawQuery: string,
    category?: string,
    limit = 30,
    currentUser?: JwtAccessPayload,
  ): Promise<GlobalSearchResponse> {
    const q = (rawQuery || '').trim();
    if (!q) {
      return {
        query: '',
        totalCount: 0,
        items: [],
        countsByCategory: {
          citizens: 0,
          cards: 0,
          phones: 0,
          identifiers: 0,
          applications: 0,
          transfers: 0,
        },
      };
    }

    const permCtx = await this.getUserPermissionsContext(currentUser);
    if (permCtx.isDistrictOfficer && permCtx.assignedDistrictIds.length === 0) {
      return {
        query: q,
        totalCount: 0,
        items: [],
        countsByCategory: {
          citizens: 0,
          cards: 0,
          phones: 0,
          identifiers: 0,
          applications: 0,
          transfers: 0,
        },
      };
    }

    const digits = q.replace(/\D/g, '');
    const handleClean = q
      .replace(/^(https?:\/\/)?(www\.)?(t\.me|telegram\.me|instagram\.com)\//i, '')
      .replace(/^@+/, '')
      .trim();
    const ilikeQ = `%${escapeLikePattern(q)}%`;
    const hasDualQ = normalizeForDualScriptSearch(q).length > 0;
    const dualQ = buildDualScriptLikeParam(q);
    const digitsQ = `%${escapeLikePattern(digits)}%`;
    const handleQ = `%${escapeLikePattern(handleClean.toLowerCase())}%`;
    // So'z tartibidan mustaqil F.I.SH. qidiruvi ("Familiya Ism" == "Ism Familiya")
    const citizenNameTokens = sqlDualScriptTokensLike('c.full_name', 'nameTokC', q);
    const cardNameTokens = sqlDualScriptTokensLike('card.full_name', 'nameTokK', q);
    const perCategoryLimit = Math.min(Math.max(Number(limit) || 25, 10), 50);

    // 1. Fuqarolar qidiruvi
    const citizenQb = this.citizenRepo
      .createQueryBuilder('c')
      .leftJoinAndSelect('c.district', 'district')
      .leftJoinAndSelect('c.cards', 'cards')
      .where(
        `(
          c.full_name ILIKE :ilikeQ
          OR c.passport ILIKE :ilikeQ
          OR c.pinfl ILIKE :ilikeQ
          OR c.address ILIKE :ilikeQ
          ${hasDualQ ? `OR ${sqlDualScriptLike('c.full_name', 'dualQ')} OR ${sqlDualScriptLike('c.address', 'dualQ')}` : ''}
          ${citizenNameTokens ? `OR ${citizenNameTokens.sql}` : ''}
          ${digits.length >= 3 ? 'OR c.phone_number ILIKE :digitsQ OR c.pinfl ILIKE :digitsQ' : ''}
        )`,
        { ilikeQ, dualQ, digitsQ, ...(citizenNameTokens?.params ?? {}) },
      )
      .orderBy('c.created_at', 'DESC')
      .take(perCategoryLimit);

    // 2. Kartalar qidiruvi (to'liq raqam, oxirgi 4 raqam, niqoblangan raqam yoki F.I.O)
    const cardQb = this.cardRepo
      .createQueryBuilder('card')
      .leftJoinAndSelect('card.citizen', 'citizen')
      .leftJoinAndSelect('card.bank', 'bank')
      .where(
        `(
          card.card_number ILIKE :ilikeQ
          OR card.masked_number ILIKE :ilikeQ
          OR card.full_name ILIKE :ilikeQ
          ${hasDualQ ? `OR ${sqlDualScriptLike('card.full_name', 'dualQ')}` : ''}
          ${cardNameTokens ? `OR ${cardNameTokens.sql}` : ''}
          ${digits.length >= 3 ? 'OR card.card_number ILIKE :digitsQ OR card.masked_number ILIKE :digitsQ' : ''}
        )`,
        { ilikeQ, dualQ, digitsQ, ...(cardNameTokens?.params ?? {}) },
      )
      .orderBy('card.created_at', 'DESC')
      .take(perCategoryLimit);

    // 3. Telefonlar qidiruvi
    const phoneQb = this.phoneRepo
      .createQueryBuilder('p')
      .leftJoinAndSelect('p.citizen', 'citizen')
      .where(
        `(
          p.phone_number ILIKE :ilikeQ
          OR p.formatted_number ILIKE :ilikeQ
          OR p.label ILIKE :ilikeQ
          OR p.operator ILIKE :ilikeQ
          ${hasDualQ ? `OR ${sqlDualScriptLike('p.label', 'dualQ')} OR ${sqlDualScriptLike('p.operator', 'dualQ')}` : ''}
          ${digits.length >= 3 ? 'OR p.phone_number ILIKE :digitsQ' : ''}
        )`,
        { ilikeQ, dualQ, digitsQ },
      )
      .orderBy('p.created_at', 'DESC')
      .take(perCategoryLimit);

    // 4. Raqamli izlar (Telegram, IP, Kripto, IMEI va h.k.)
    const identQb = this.identifierRepo
      .createQueryBuilder('d')
      .leftJoinAndSelect('d.citizen', 'citizen')
      .where(
        `(
          d.raw_value ILIKE :ilikeQ
          OR d.normalized_value ILIKE :handleQ
          OR d.type_label ILIKE :ilikeQ
          OR d.notes ILIKE :ilikeQ
          ${hasDualQ ? `OR ${sqlDualScriptLike('d.type_label', 'dualQ')} OR ${sqlDualScriptLike('d.notes', 'dualQ')}` : ''}
        )`,
        { ilikeQ, dualQ, handleQ },
      )
      .orderBy('d.created_at', 'DESC')
      .take(perCategoryLimit);

    // 5. Arizalar qidiruvi
    const appQb = this.appRepo
      .createQueryBuilder('a')
      .leftJoinAndSelect('a.citizen', 'citizen')
      .leftJoinAndSelect('a.district', 'district')
      .leftJoinAndSelect('a.transfer', 'transfer')
      .leftJoinAndSelect('a.application_status', 'appStatus')
      .where('a.is_deleted = false')
      .andWhere(
        `(
          a.application_number ILIKE :ilikeQ
          OR a.description ILIKE :ilikeQ
          OR a.officer_notes ILIKE :ilikeQ
          ${hasDualQ ? `OR ${sqlDualScriptLike('a.application_number', 'dualQ')} OR ${sqlDualScriptLike('a.description', 'dualQ')} OR ${sqlDualScriptLike('a.officer_notes', 'dualQ')}` : ''}
        )`,
        { ilikeQ, dualQ },
      )
      .orderBy('a.created_at', 'DESC')
      .take(perCategoryLimit);

    // 6. O'tkazmalar qidiruvi
    const transferQb = this.transferRepo
      .createQueryBuilder('tr')
      .leftJoinAndSelect('tr.sender_card', 'senderCard')
      .leftJoinAndSelect('tr.receiver_card', 'receiverCard')
      .leftJoinAndSelect('tr.payment_provider', 'provider')
      .where(
        `(
          tr.transaction_id ILIKE :ilikeQ
          ${digits.length >= 4 ? 'OR CAST(tr.amount AS TEXT) ILIKE :digitsQ' : ''}
        )`,
        { ilikeQ, digitsQ },
      )
      .orderBy('tr.created_at', 'DESC')
      .take(15);

    if (permCtx.isDistrictOfficer) {
      const assignedIds = permCtx.assignedDistrictIds;
      citizenQb.andWhere(
        `(c.district_id IN (:...assignedIds) OR EXISTS (SELECT 1 FROM applications a_sc WHERE a_sc.citizen_id = c.id AND a_sc.is_deleted = false AND a_sc.district_id IN (:...assignedIds)))`,
        { assignedIds },
      );
      cardQb.andWhere(
        `(citizen.district_id IN (:...assignedIds) OR EXISTS (SELECT 1 FROM entity_application_links e_sc INNER JOIN applications a_sc ON a_sc.id = e_sc.application_id WHERE e_sc.card_id = card.id AND a_sc.is_deleted = false AND a_sc.district_id IN (:...assignedIds)))`,
        { assignedIds },
      );
      phoneQb.andWhere(
        `(citizen.district_id IN (:...assignedIds) OR EXISTS (SELECT 1 FROM entity_application_links e_sc INNER JOIN applications a_sc ON a_sc.id = e_sc.application_id WHERE e_sc.phone_id = p.id AND a_sc.is_deleted = false AND a_sc.district_id IN (:...assignedIds)))`,
        { assignedIds },
      );
      identQb.andWhere(
        `(citizen.district_id IN (:...assignedIds) OR EXISTS (SELECT 1 FROM entity_application_links e_sc INNER JOIN applications a_sc ON a_sc.id = e_sc.application_id WHERE e_sc.identifier_id = d.id AND a_sc.is_deleted = false AND a_sc.district_id IN (:...assignedIds)))`,
        { assignedIds },
      );
      appQb.andWhere('a.district_id IN (:...assignedIds)', { assignedIds });
      transferQb.andWhere(
        `EXISTS (SELECT 1 FROM applications a_sc WHERE (a_sc.id = tr.application_id OR a_sc.transfer_id = tr.id) AND a_sc.is_deleted = false AND a_sc.district_id IN (:...assignedIds))`,
        { assignedIds },
      );
    }

    const [citizens, cards, phones, identifiers, apps, transfers] = await Promise.all([
      citizenQb.getMany(),
      cardQb.getMany(),
      phoneQb.getMany(),
      identQb.getMany(),
      appQb.getMany(),
      transferQb.getMany(),
    ]);

    // Mini-statistika uchun bog'liqliklarni bitta batch so'rov bilan olish
    const citIds = citizens.map((c) => c.id);
    const cardIds = cards.map((c) => c.id);
    const phoneIds = phones.map((p) => p.id);
    const identIds = identifiers.map((i) => i.id);

    const relevantLinks =
      citIds.length || cardIds.length || phoneIds.length || identIds.length
        ? await this.linkRepo.find({
            where: [
              ...(citIds.length ? [{ citizen_id: In(citIds) }] : []),
              ...(cardIds.length ? [{ card_id: In(cardIds) }] : []),
              ...(phoneIds.length ? [{ phone_id: In(phoneIds) }] : []),
              ...(identIds.length ? [{ identifier_id: In(identIds) }] : []),
            ],
            relations: { application: { transfer: true } },
          })
        : [];

    const computeQuickStats = (
      predicate: (l: EntityApplicationLink) => boolean,
    ): {
      appsCount: number;
      suspectCount: number;
      victimCount: number;
      totalAmount: number;
    } => {
      const appSet = new Set<string>();
      const suspectSet = new Set<string>();
      const victimSet = new Set<string>();
      let totalAmount = 0;

      for (const l of relevantLinks) {
        if (!predicate(l) || !l.application || l.application.is_deleted) continue;
        if (!appSet.has(l.application_id)) {
          appSet.add(l.application_id);
          const tr = l.application.transfer;
          if (
            tr &&
            !tr.is_transit &&
            (!tr.currency || tr.currency.toUpperCase() === 'UZS') &&
            shouldIncludeInDamageTotal(l.application.repeat_type)
          ) {
            totalAmount += Number(tr.amount || 0);
          }
        }
        if (isFraudLinkRole(l.role)) {
          suspectSet.add(l.application_id);
        } else if (l.role === 'VICTIM') {
          victimSet.add(l.application_id);
        }
      }
      return {
        appsCount: appSet.size,
        suspectCount: suspectSet.size,
        victimCount: victimSet.size,
        totalAmount,
      };
    };

    const items: GlobalSearchResultItem[] = [];

    for (const c of citizens) {
      const st = computeQuickStats((l) => l.citizen_id === c.id);
      const isMixed = st.suspectCount > 0 && st.victimCount > 0;
      const isSuspect = st.suspectCount > 0;
      const risk = isSuspect
        ? Math.min(95, 65 + st.suspectCount * 10)
        : st.victimCount > 0
          ? 15
          : 0;

      items.push({
        id: c.id,
        category: 'citizens',
        title: this.formatCitizenFullName(c),
        subtitle:
          [
            c.passport ? `Pasport: ${c.passport}` : null,
            c.pinfl ? `JSHSHIR: ${c.pinfl}` : null,
            c.phone_number ? formatPhoneDisplay(c.phone_number) : null,
            c.district?.name || null,
          ]
            .filter(Boolean)
            .join(' · ') || 'Shaxsiy profil',
        badgeLabel: isMixed
          ? 'Aralash rol (Shubhali)'
          : isSuspect
            ? `Dropper / Gumonlanuvchi (${st.suspectCount})`
            : st.victimCount > 0
              ? `Jabrlanuvchi (${st.victimCount})`
              : 'Fuqaro',
        badgeVariant: isMixed || isSuspect ? 'danger' : st.victimCount > 0 ? 'info' : 'neutral',
        appsCount: st.appsCount,
        totalAmount: st.totalAmount,
        riskScore: risk,
        targetRoute: `/citizens/${c.id}`,
      });
    }

    for (const card of cards) {
      const st = computeQuickStats((l) => l.card_id === card.id);
      const isDropper = st.suspectCount > 0;
      const owner = card.citizen
        ? this.formatCitizenFullName(card.citizen)
        : card.full_name || 'Egasi biriktirilmagan';
      const bank =
        card.bank?.name || this.financialFlowService.identifyBank(card.card_number || '');

      items.push({
        id: card.id,
        category: 'cards',
        title: this.formatCardDisplay(card.card_number, card.masked_number),
        subtitle: `${bank} · Egasi: ${owner}`,
        badgeLabel: isDropper
          ? `Firibgar / Dropper (${st.suspectCount} ta ariza)`
          : st.victimCount > 0
            ? 'Jabrlanuvchi kartasi'
            : 'Plastik karta',
        badgeVariant: isDropper ? 'danger' : st.victimCount > 0 ? 'info' : 'neutral',
        appsCount: st.appsCount,
        totalAmount: st.totalAmount,
        riskScore: isDropper ? Math.min(95, 70 + st.suspectCount * 10) : 15,
        targetRoute: `/cards/${card.id}`,
      });
    }

    for (const p of phones) {
      const st = computeQuickStats((l) => l.phone_id === p.id);
      const isSuspect = st.suspectCount > 0;
      const owner = p.citizen ? this.formatCitizenFullName(p.citizen) : 'Egasi nomaʼlum';

      items.push({
        id: p.id,
        category: 'phones',
        title: p.formatted_number || formatPhoneDisplay(p.phone_number) || p.phone_number,
        subtitle: `${p.operator || 'Aloqa'} · Egasi: ${owner}`,
        badgeLabel: isSuspect
          ? `Gumonlanuvchi raqami (${st.suspectCount})`
          : st.victimCount > 0
            ? 'Fuqaro raqami'
            : 'Telefon',
        badgeVariant: isSuspect ? 'danger' : st.victimCount > 0 ? 'info' : 'neutral',
        appsCount: st.appsCount,
        totalAmount: st.totalAmount,
        riskScore: isSuspect ? Math.min(92, 65 + st.suspectCount * 10) : 10,
        targetRoute: `/dossier/phone/${p.id}`,
      });
    }

    for (const d of identifiers) {
      const st = computeQuickStats((l) => l.identifier_id === d.id);
      const owner = d.citizen ? this.formatCitizenFullName(d.citizen) : 'Egasi aniqlanmagan';

      items.push({
        id: d.id,
        category: 'identifiers',
        title: d.raw_value,
        subtitle: `${d.type_label || getIdentifierTypeLabel(d.type)} · Egasi: ${owner}`,
        badgeLabel:
          st.suspectCount > 0
            ? `Gumonlanuvchi izi (${st.suspectCount} ta ariza)`
            : d.type_label || 'Raqamli iz',
        badgeVariant: st.suspectCount > 0 ? 'danger' : 'warning',
        appsCount: st.appsCount,
        totalAmount: st.totalAmount,
        riskScore: st.suspectCount > 0 ? Math.min(95, 70 + st.suspectCount * 10) : 40,
        targetRoute: `/dossier/identifier/${d.id}`,
      });
    }

    for (const a of apps) {
      const citName = a.citizen ? this.formatCitizenFullName(a.citizen) : 'Arizachi kiritilmagan';
      const amt = Number(a.transfer?.amount || 0);
      items.push({
        id: a.id,
        category: 'applications',
        title: `Ariza № ${a.application_number || 'Raqamsiz'}`,
        subtitle: `${citName}${a.district?.name ? ` · ${a.district.name}` : ''}${a.description ? ` — ${a.description.slice(0, 70)}` : ''}`,
        badgeLabel: a.application_status?.name || a.status || 'YANGI',
        badgeVariant: 'info',
        appsCount: 1,
        totalAmount: amt,
        riskScore: 0,
        targetRoute: `/applications/${a.id}`,
      });
    }

    for (const tr of transfers) {
      const amt = Number(tr.amount || 0);
      const sMask = tr.sender_card
        ? this.formatCardDisplay(tr.sender_card.card_number, tr.sender_card.masked_number)
        : 'Nomaʼlum';
      const rMask = tr.receiver_card
        ? this.formatCardDisplay(tr.receiver_card.card_number, tr.receiver_card.masked_number)
        : 'Nomaʼlum';
      const route = tr.application_id
        ? `/applications/${tr.application_id}`
        : tr.receiver_card_id
          ? `/cards/${tr.receiver_card_id}`
          : `/transfers`;

      items.push({
        id: tr.id,
        category: 'transfers',
        title: tr.transaction_id ? `Chek #${tr.transaction_id}` : `Oʻtkazma: ${sMask} ➔ ${rMask}`,
        subtitle: `${tr.payment_provider?.name || 'Toʻlov'} · ${sMask} ➔ ${rMask}`,
        badgeLabel: 'Pul oʻtkazmasi',
        badgeVariant: 'success',
        appsCount: tr.application_id ? 1 : 0,
        totalAmount: amt,
        riskScore: 0,
        targetRoute: route,
      });
    }

    const countsByCategory: Record<string, number> = {
      citizens: citizens.length,
      cards: cards.length,
      phones: phones.length,
      identifiers: identifiers.length,
      applications: apps.length,
      transfers: transfers.length,
    };

    const filteredItems =
      category && category !== 'all' ? items.filter((it) => it.category === category) : items;

    // Eng muhim va ko'p bog'langan natijalarni yuqoriga saralash
    filteredItems.sort((a, b) => {
      if (b.appsCount !== a.appsCount) return b.appsCount - a.appsCount;
      return b.riskScore - a.riskScore;
    });

    return {
      query: q,
      totalCount: items.length,
      items: filteredItems,
      countsByCategory,
    };
  }

  // ===========================================================================
  // 2. JONLI RADAR (LIVE COLLISION CHECK WHILE TYPING IN FORMS)
  // ===========================================================================

  async checkRadar(
    type: string,
    rawValue: string,
    excludeAppId?: string,
    currentUser?: JwtAccessPayload,
  ): Promise<LiveRadarResponse> {
    const empty: LiveRadarResponse = {
      found: false,
      appsCount: 0,
      suspectCount: 0,
      victimCount: 0,
      totalLoss: 0,
      riskLevel: 'NONE',
      recentApplications: [],
    };

    if (!rawValue || rawValue.trim().length < 3) return empty;

    const cleanType = (type || 'other_info').toLowerCase();
    if (
      !isPhoneLikeFieldKey(cleanType) &&
      !isCardLikeFieldKey(cleanType) &&
      cleanType !== 'pinfl' &&
      cleanType !== 'passport' &&
      !isLinkableIdentifierType(cleanType)
    ) {
      return empty;
    }

    let entityType: 'card' | 'phone' | 'identifier' | 'citizen' | undefined;
    let entityId: string | undefined;
    let title: string | undefined;
    let subtitle: string | undefined;
    let targetRoute: string | undefined;
    let ownerCitizen: LiveRadarResponse['ownerCitizen'] = null;
    let links: EntityApplicationLink[] = [];
    const dcTokens: string[] = [];
    const dcCitizenIds: string[] = [];

    if (isCardLikeFieldKey(cleanType)) {
      const digits = rawValue.replace(/\D/g, '');
      if (digits.length < 8) return empty;
      dcTokens.push(digits);
      const card = await this.cardRepo.findOne({
        where: { card_number: digits },
        relations: { citizen: true, bank: true },
      });
      if (card) {
        entityType = 'card';
        entityId = card.id;
        title = this.formatCardDisplay(card.card_number, card.masked_number);
        subtitle = card.bank?.name || this.financialFlowService.identifyBank(digits);
        targetRoute = `/cards/${card.id}`;
        if (card.citizen) {
          dcCitizenIds.push(card.citizen.id);
          ownerCitizen = {
            id: card.citizen.id,
            fullName: this.formatCitizenFullName(card.citizen),
            phone: card.citizen.phone_number,
          };
        }
        links = await this.linkRepo.find({
          where: { card_id: card.id },
          relations: { application: { transfer: true } },
        });
      }
    } else if (isPhoneLikeFieldKey(cleanType)) {
      const digits = normalizePhoneDigits(rawValue);
      if (digits.length < 7) return empty;
      dcTokens.push(digits);
      const phone = await this.phoneRepo.findOne({
        where: { phone_number: digits },
        relations: { citizen: true },
      });
      if (phone) {
        entityType = 'phone';
        entityId = phone.id;
        title = phone.formatted_number || formatPhoneDisplay(phone.phone_number);
        subtitle = phone.operator || 'Aloqa tarmogʻi';
        targetRoute = `/dossier/phone/${phone.id}`;
        if (phone.citizen) {
          dcCitizenIds.push(phone.citizen.id);
          ownerCitizen = {
            id: phone.citizen.id,
            fullName: this.formatCitizenFullName(phone.citizen),
            phone: phone.citizen.phone_number,
          };
        }
        links = await this.linkRepo.find({
          where: { phone_id: phone.id },
          relations: { application: { transfer: true } },
        });
      }
    } else if (cleanType === 'pinfl' || cleanType === 'passport') {
      const cleanVal =
        cleanType === 'pinfl' ? rawValue.replace(/\D/g, '') : normalizePassport(rawValue) || '';
      if (cleanVal.length < 6) return empty;

      const citizen = await this.citizenRepo.findOne({
        where: cleanType === 'pinfl' ? { pinfl: cleanVal } : { passport: cleanVal },
      });
      if (citizen) {
        dcCitizenIds.push(citizen.id);
        entityType = 'citizen';
        entityId = citizen.id;
        title = this.formatCitizenFullName(citizen);
        subtitle = `${cleanType.toUpperCase()}: ${cleanVal}`;
        targetRoute = `/citizens/${citizen.id}`;
        ownerCitizen = {
          id: citizen.id,
          fullName: title,
          phone: citizen.phone_number,
        };
        links = await this.linkRepo.find({
          where: { citizen_id: citizen.id },
          relations: { application: { transfer: true } },
        });
      }
    } else {
      const normalized = normalizeIdentifierValue(cleanType, rawValue);
      if (normalized.length < 3) return empty;
      dcTokens.push(normalized);

      const exactIdent = await this.identifierRepo.findOne({
        where: { type: cleanType, normalized_value: normalized },
        relations: { citizen: true },
      });
      const ident =
        exactIdent ||
        (await this.identifierRepo.findOne({
          where: { normalized_value: normalized },
          relations: { citizen: true },
        }));
      if (ident) {
        entityType = 'identifier';
        entityId = ident.id;
        title = ident.raw_value;
        subtitle = ident.type_label || getIdentifierTypeLabel(ident.type);
        targetRoute = `/dossier/identifier/${ident.id}`;
        if (ident.citizen) {
          dcCitizenIds.push(ident.citizen.id);
          ownerCitizen = {
            id: ident.citizen.id,
            fullName: this.formatCitizenFullName(ident.citizen),
            phone: ident.citizen.phone_number,
          };
        }
        links = await this.linkRepo.find({
          where: { identifier_id: ident.id },
          relations: { application: { transfer: true } },
        });
      }
    }

    const detectedCrimesFound = await this.findDetectedCrimesForEntities(
      {
        citizenIds: dcCitizenIds,
        cardNumbers: isCardLikeFieldKey(cleanType) ? dcTokens : [],
        phoneDigits: isPhoneLikeFieldKey(cleanType) ? dcTokens : [],
        identifierValues:
          !isCardLikeFieldKey(cleanType) &&
          !isPhoneLikeFieldKey(cleanType) &&
          cleanType !== 'pinfl' &&
          cleanType !== 'passport'
            ? dcTokens
            : [],
      },
      currentUser,
    );

    if (!entityId && detectedCrimesFound.length === 0) return empty;

    const filteredLinks = links.filter(
      (l) => l.application && !l.application.is_deleted && l.application_id !== excludeAppId,
    );

    if (filteredLinks.length === 0 && !ownerCitizen && detectedCrimesFound.length === 0) {
      return {
        found: true,
        entityType,
        entityId,
        title,
        subtitle,
        targetRoute,
        ownerCitizen: null,
        appsCount: 0,
        suspectCount: 0,
        victimCount: 0,
        detectedCrimesCount: 0,
        detectedCrimes: [],
        totalLoss: 0,
        riskLevel: 'LOW',
        recentApplications: [],
      };
    }

    const rolePriority: Record<EntityLinkRole, number> = {
      SUSPECT: 5,
      DROPPER: 4,
      TRANSIT: 3,
      VICTIM: 2,
      WITNESS: 1,
      RELATED: 0,
    };

    const byApp = new Map<
      string,
      {
        id: string;
        application_number: string;
        role: EntityLinkRole;
        date: string | null;
        amount: number | null;
        currency: string;
      }
    >();

    for (const l of filteredLinks) {
      const app = l.application;
      const amt = app.transfer?.amount ? Number(app.transfer.amount) : null;
      const curr = (app.transfer?.currency || 'UZS').toUpperCase();
      const existing = byApp.get(app.id);
      if (!existing) {
        byApp.set(app.id, {
          id: app.id,
          application_number: app.application_number || 'Raqamsiz',
          role: l.role,
          date: app.date ? new Date(app.date).toISOString() : app.created_at.toISOString(),
          amount: amt,
          currency: curr,
        });
      } else if (rolePriority[l.role] > rolePriority[existing.role]) {
        existing.role = l.role;
      }
    }

    let suspectCount = 0;
    let victimCount = 0;
    let totalLoss = 0;
    const dominantRadarCurrency = (() => {
      const appVals = Array.from(byApp.values()).filter((a) => (a.amount || 0) > 0);
      if (appVals.some((a) => (a.currency || 'UZS').toUpperCase() === 'UZS')) return 'UZS';
      return (appVals[0]?.currency || 'UZS').toUpperCase();
    })();
    for (const item of byApp.values()) {
      if ((item.currency || 'UZS').toUpperCase() === dominantRadarCurrency) {
        totalLoss += item.amount || 0;
      }
      if (item.role === 'SUSPECT' || item.role === 'DROPPER' || item.role === 'TRANSIT')
        suspectCount++;
      else if (item.role === 'VICTIM') victimCount++;
    }

    const riskLevel: LiveRadarResponse['riskLevel'] =
      suspectCount >= 2 || detectedCrimesFound.length > 0
        ? 'CRITICAL'
        : suspectCount === 1
          ? 'HIGH'
          : victimCount > 0
            ? 'MEDIUM'
            : 'LOW';

    const permCtx = await this.getUserPermissionsContext(currentUser);
    const recentApplications = Array.from(byApp.values())
      .slice(0, 5)
      .map((item) => {
        if (permCtx.isDistrictOfficer) {
          const linkedApp = links.find((l) => l.application?.id === item.id)?.application;
          const allowed = Boolean(
            linkedApp?.district_id && permCtx.assignedDistrictIds.includes(linkedApp.district_id),
          );
          if (!allowed) {
            return {
              ...item,
              application_number: 'Boshqa tuman (yopiq)',
            };
          }
        }
        return item;
      });

    return {
      found: true,
      entityType,
      entityId,
      title: title || rawValue.trim(),
      subtitle: subtitle || getIdentifierTypeLabel(cleanType),
      targetRoute: targetRoute || detectedCrimesFound[0]?.target_route,
      ownerCitizen,
      appsCount: byApp.size,
      suspectCount,
      victimCount,
      detectedCrimesCount: detectedCrimesFound.length,
      detectedCrimes: detectedCrimesFound.slice(0, 5).map((dc) => ({
        id: dc.id,
        case_number: dc.case_number,
        title: dc.title,
        matched_by: dc.matched_by.join(', '),
      })),
      totalLoss,
      riskLevel,
      recentApplications,
    };
  }

  // ===========================================================================
  // 3. UMUMIY MIKRO-STATISTIKA VA GRAF HISOBLAGICHLARI
  // ===========================================================================

  async findDetectedCrimesForEntities(
    entities: {
      citizenIds: string[];
      cardNumbers: string[];
      phoneDigits: string[];
      identifierValues: string[];
    },
    currentUser?: JwtAccessPayload,
  ): Promise<DetectedCrimeLinkItem[]> {
    if (!this.detectedCrimeRepo) return [];

    const citizenIds = Array.from(new Set(entities.citizenIds.filter(Boolean)));
    const cardNumbers = Array.from(
      new Set(entities.cardNumbers.map((c) => c.replace(/\D/g, '')).filter((c) => c.length >= 8)),
    );
    const phoneDigits = Array.from(
      new Set(
        entities.phoneDigits.map((p) => normalizePhoneDigits(p)).filter((p) => p.length >= 7),
      ),
    );
    const identVals = Array.from(
      new Set(
        entities.identifierValues.map((v) => v.trim().toLowerCase()).filter((v) => v.length >= 3),
      ),
    );

    if (
      citizenIds.length === 0 &&
      cardNumbers.length === 0 &&
      phoneDigits.length === 0 &&
      identVals.length === 0
    ) {
      return [];
    }

    const matchReasonsByDcId = new Map<string, Set<string>>();
    const addReason = (dcId: string, reason: string) => {
      if (!matchReasonsByDcId.has(dcId)) {
        matchReasonsByDcId.set(dcId, new Set());
      }
      matchReasonsByDcId.get(dcId)!.add(reason);
    };

    // 1. Gumonlanuvchi fuqaro bo'yicha (detected_crime_suspects)
    if (citizenIds.length > 0 && this.detectedCrimeSuspectRepo) {
      const suspects = await this.detectedCrimeSuspectRepo.find({
        where: { citizen_id: In(citizenIds) },
        relations: { citizen: true },
      });
      for (const s of suspects) {
        addReason(
          s.detected_crime_id,
          `Gumonlanuvchi: ${this.formatCitizenFullName(s.citizen)} (${s.role_in_crime})`,
        );
      }
    }

    // 2. Ashyoviy dalillar va suspect_tree / channel_or_source_url bo'yicha
    const tokenEntries: Array<{ raw: string; pattern: string; label: string }> = [
      ...cardNumbers.map((c) => ({
        raw: c,
        pattern: `%${c.replace(/[%_\\]/g, '\\$&')}%`,
        label: `Karta: ${this.formatCardDisplay(c)}`,
      })),
      ...phoneDigits.map((p) => ({
        raw: p,
        pattern: `%${(p.length >= 9 ? p.slice(-9) : p).replace(/[%_\\]/g, '\\$&')}%`,
        label: `Telefon: ${formatPhoneDisplay(p)}`,
      })),
      ...identVals.slice(0, 20).map((v) => ({
        raw: v,
        pattern: `%${v.replace(/[%_\\]/g, '\\$&')}%`,
        label: `Raqamli iz: ${v}`,
      })),
    ];

    if (tokenEntries.length > 0) {
      const patterns = tokenEntries.map((t) => t.pattern);
      if (this.detectedCrimeEvidenceRepo) {
        const evidences: Array<{
          detected_crime_id: string;
          identifier_value: string | null;
          title: string | null;
        }> = await this.detectedCrimeRepo.manager.query(
          `SELECT e.detected_crime_id, e.identifier_value, e.title
           FROM detected_crime_evidences e
           INNER JOIN detected_crimes dc ON dc.id = e.detected_crime_id AND dc.is_deleted = false
           WHERE e.identifier_value IS NOT NULL
             AND (
               LOWER(e.identifier_value) LIKE ANY($1::text[])
               OR REGEXP_REPLACE(e.identifier_value, '[^0-9]', '', 'g') LIKE ANY($1::text[])
             )
           LIMIT 50`,
          [patterns],
        );

        for (const ev of evidences) {
          const evLow = (ev.identifier_value || '').toLowerCase();
          const evDigits = (ev.identifier_value || '').replace(/\D/g, '');
          for (const tok of tokenEntries) {
            const matchDigits = tok.raw.length >= 9 ? tok.raw.slice(-9) : tok.raw;
            if (
              evLow.includes(tok.raw) ||
              (evDigits.length >= 7 && evDigits.includes(matchDigits))
            ) {
              addReason(ev.detected_crime_id, `Ashyoviy dalil (${tok.label})`);
            }
          }
        }
      }

      const matchedDcs: Array<{
        id: string;
        channel_or_source_url: string | null;
        suspect_tree: unknown;
      }> = await this.detectedCrimeRepo.manager.query(
        `SELECT dc.id, dc.channel_or_source_url, dc.suspect_tree
         FROM detected_crime_details dc
         WHERE dc.is_deleted = false
           AND (
             (dc.channel_or_source_url IS NOT NULL AND LOWER(dc.channel_or_source_url) LIKE ANY($1::text[]))
             OR (dc.suspect_tree IS NOT NULL AND LOWER(dc.suspect_tree::text) LIKE ANY($1::text[]))
           )
         LIMIT 50`,
        [patterns],
      );

      for (const row of matchedDcs) {
        const hay =
          `${row.channel_or_source_url || ''} ${JSON.stringify(row.suspect_tree || '')}`.toLowerCase();
        const hayDigits = hay.replace(/\D/g, '');
        for (const tok of tokenEntries) {
          const matchDigits = tok.raw.length >= 9 ? tok.raw.slice(-9) : tok.raw;
          if (
            hay.includes(tok.raw) ||
            (matchDigits.length >= 8 && hayDigits.includes(matchDigits))
          ) {
            addReason(row.id, tok.label);
          }
        }
      }
    }

    const dcIds = Array.from(matchReasonsByDcId.keys());
    if (dcIds.length === 0) return [];

    const permCtx = await this.getUserPermissionsContext(currentUser);
    const crimes = await this.detectedCrimeRepo.find({
      where: { id: In(dcIds), is_deleted: false },
      relations: {
        criminal_case: { district: true, crime: true },
        crime_status: true,
        application_status: true,
      },
      order: { detected_at: 'DESC' },
    });

    return crimes.map((dc) => {
      const restricted =
        permCtx.isDistrictOfficer &&
        ![dc.district_id, dc.cyber_district_id].some(
          (d) => !!d && permCtx.assignedDistrictIds.includes(d),
        );
      return {
        id: dc.id,
        case_number: restricted ? 'Boshqa tuman ishi' : dc.case_number || dc.kusp_number || null,
        title: restricted ? 'Boshqa tuman aniqlangan jinoyati' : dc.title,
        detected_at: dc.detected_at ? new Date(dc.detected_at).toISOString() : null,
        district_name: dc.district?.name || null,
        status_label:
          dc.crime_status?.name ||
          dc.application_status?.name ||
          dc.qualification_type ||
          'Tekshiruvda',
        crime_article: dc.crime?.article || dc.mjtk_article || null,
        matched_by: Array.from(matchReasonsByDcId.get(dc.id) || []),
        target_route: `/detected-crimes/${dc.id}`,
      };
    });
  }

  // ===========================================================================
  // 10. ARIZA BOG'LIQLIKLARINI BOYITISH (FIRIBGAR-MARKAZLI NETWORK + MULTI-HOP + DETECTED CRIMES)
  // ===========================================================================
}

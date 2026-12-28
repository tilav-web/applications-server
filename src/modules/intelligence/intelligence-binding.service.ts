import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ILike, IsNull, Repository } from 'typeorm';

import { TransferDestinationType } from '../../common/enums/transfer-destination-type.enum';
import { TransferStatus } from '../../common/enums/transfer-status.enum';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { formatTitleCase, formatUzbekName } from '../../common/utils/name-formatter.util';
import {
  CARD_NUMBER_16_MESSAGE,
  classifyCardInput,
  escapeLikePattern,
  isPgUniqueViolation,
  normalizePassport,
  normalizePinfl,
  normalizeUzPhone,
} from '../../common/utils/normalization.util';
import { toTashkentYmd } from '../../common/utils/tashkent-date.util';
import { Application } from '../applications/application.entity';
import { Citizen } from '../applications/citizens/citizen.entity';
import { clearDamageStatus } from '../applications/damage-status.util';
import { Bank } from '../applications/transfers/banks/bank.entity';
import { Card } from '../applications/transfers/cards/card.entity';
import {
  CardPhone,
  type CardPhoneLinkType,
} from '../applications/transfers/cards/card-phone.entity';
import type { InlineCitizenInputDto } from '../applications/transfers/cards/dto/card-phone.dto';
import { trackCardPhones } from '../applications/transfers/cards/track-card-phones.util';
import { PaymentProvider } from '../applications/transfers/payment_providers/payment_provider.entity';
import { Transfer } from '../applications/transfers/transfer.entity';
import { FinancialFlowService } from '../financial-flow/financial-flow.service';
import { User } from '../users/user.entity';
import { DigitalIdentifierEntity } from './entities/digital-identifier.entity';
import { EntityApplicationLink, EntityLinkRole } from './entities/entity-application-link.entity';
import { PhoneEntity } from './entities/phone.entity';
import { IntelligenceBaseService } from './intelligence-base.service';
import { IntelligenceSyncService } from './intelligence-sync.service';
import {
  isCardLikeFieldKey,
  isPhoneLikeFieldKey,
  normalizePhoneDigits,
  resolveCanonicalChannelIdentifierType,
} from './utils/identifier-normalizer.util';

@Injectable()
export class IntelligenceBindingService extends IntelligenceBaseService {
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
    @InjectRepository(Bank)
    private readonly bankRepo: Repository<Bank>,
    @InjectRepository(PaymentProvider)
    private readonly providerRepo: Repository<PaymentProvider>,
    @InjectRepository(Transfer)
    private readonly transferRepo: Repository<Transfer>,
    @InjectRepository(Application)
    appRepo: Repository<Application>,
    @InjectRepository(User)
    userRepo: Repository<User>,
    private readonly syncService: IntelligenceSyncService,
    financialFlowService: FinancialFlowService,
    @Optional()
    @InjectRepository(CardPhone)
    private readonly cardPhoneRepo?: Repository<CardPhone>,
  ) {
    super(linkRepo, appRepo, userRepo, financialFlowService);
  }

  async addPhoneToCitizen(
    citizenId: string,
    dto: { phone_number: string; label?: string; notes?: string; is_primary?: boolean },
    currentUser?: JwtAccessPayload,
  ) {
    this.assertCanMutate(currentUser);
    const citizen = await this.citizenRepo.findOne({ where: { id: citizenId } });
    if (!citizen) throw new NotFoundException('Fuqaro topilmadi');
    await this.assertOfficerCanMutateCitizen(citizen, currentUser);

    const clean = normalizePhoneDigits(dto.phone_number);
    if (clean.length < 7) {
      throw new BadRequestException('Telefon raqami kamida 7 ta raqamdan iborat boʻlishi kerak');
    }

    const existingBefore = await this.phoneRepo.findOne({ where: { phone_number: clean } });
    this.assertCanReassignOwnership(
      existingBefore?.citizen_id,
      citizen.id,
      'telefon raqami',
      currentUser,
    );
    const phone = await this.syncService.upsertPhone(clean, {
      citizenId: citizen.id,
      isPrimary: dto.is_primary,
      label: dto.label || 'Qoʻshimcha raqam',
      notes: dto.notes || null,
    });

    if (!phone) throw new BadRequestException('Telefon raqamini saqlab boʻlmadi');

    // Agar oldin egasi bo'lmagan bo'lsa yoki boshqaga tegishli bo'lmagan bo'lsa, citizen_id ni yangilaymiz
    if (phone.citizen_id !== citizen.id) {
      phone.citizen_id = citizen.id;
      await this.phoneRepo.save(phone);
    }

    if (dto.is_primary || !citizen.phone_number) {
      citizen.phone_number = clean;
      await this.citizenRepo.save(citizen);
    }

    // Ushbu telefon oldin noma'lum gumonlanuvchi sifatida o'tgan arizalarni avtomatik fuqaroga bog'lash!
    const existingPhoneLinks = await this.linkRepo.find({ where: { phone_id: phone.id } });
    const phoneLinksToUpdate = existingPhoneLinks.filter((pl) => !pl.citizen_id);
    if (phoneLinksToUpdate.length > 0) {
      for (const pl of phoneLinksToUpdate) {
        pl.citizen_id = citizen.id;
      }
      await this.linkRepo.save(phoneLinksToUpdate);
    }
    const newlyLinkedAppsCount = phoneLinksToUpdate.length;

    return {
      phone,
      wasAlreadyInDatabase: Boolean(existingBefore),
      newlyLinkedAppsCount,
    };
  }

  private async clearCitizenFromEntityLinks(
    where: { card_id?: string; phone_id?: string; identifier_id?: string },
    prevCitizenId?: string | null,
  ): Promise<void> {
    if (typeof this.linkRepo.find !== 'function') return;
    const links = await this.linkRepo.find({ where });
    const toUpdate = links.filter(
      (l) =>
        l.citizen_id &&
        (!prevCitizenId || l.citizen_id === prevCitizenId) &&
        l.source !== 'MANUAL_OFFICER',
    );
    if (toUpdate.length > 0) {
      for (const l of toUpdate) {
        l.citizen_id = null;
        if (l.source === 'CONFIRMED_MATCH') {
          l.source = 'AUTO_SYNC';
        }
      }
      await this.linkRepo.save(toUpdate);
    }
  }

  async removePhoneFromCitizen(phoneId: string, currentUser?: JwtAccessPayload) {
    this.assertCanMutate(currentUser);
    const phone = await this.phoneRepo.findOne({ where: { id: phoneId } });
    if (!phone) throw new NotFoundException('Telefon topilmadi');

    const prevCitizenId = phone.citizen_id;
    if (prevCitizenId) {
      const owner = await this.citizenRepo.findOne({ where: { id: prevCitizenId } });
      if (owner && owner.phone_number === phone.phone_number) {
        owner.phone_number = null;
        await this.citizenRepo.save(owner);
      }
    }

    const linkCount = await this.linkRepo.count({ where: { phone_id: phone.id } });
    if (linkCount > 0) {
      // Arizalarda ishtirok etgan bo'lsa, master yozuvni o'chirmasdan faqat citizen_id ni uzamiz va arizalarni qayta sinxronlaymiz
      phone.citizen_id = null;
      phone.is_primary = false;
      await this.phoneRepo.save(phone);
      await this.clearCitizenFromEntityLinks({ phone_id: phone.id }, prevCitizenId);
      if (typeof this.syncService.syncApplicationsByPhoneId === 'function') {
        await this.syncService.syncApplicationsByPhoneId(phone.id);
      }
      return { success: true, message: 'Telefon raqami fuqaro profilidan uzildi' };
    }

    await this.phoneRepo.remove(phone);
    return { success: true, message: 'Telefon raqami oʻchirildi' };
  }

  async addCardToCitizen(
    citizenId: string,
    dto: {
      card_number: string;
      expire_date?: string;
      bank_id?: string;
      bank_name?: string;
      full_name?: string;
    },
    currentUser?: JwtAccessPayload,
  ) {
    this.assertCanMutate(currentUser);
    const citizen = await this.citizenRepo.findOne({ where: { id: citizenId } });
    if (!citizen) throw new NotFoundException('Fuqaro topilmadi');
    await this.assertOfficerCanMutateCitizen(citizen, currentUser);

    const cardInput = classifyCardInput(dto.card_number);
    if (cardInput.kind === 'invalid' || cardInput.kind === 'empty') {
      throw new BadRequestException(CARD_NUMBER_16_MESSAGE);
    }
    const clean = cardInput.kind === 'full' ? (cardInput.cardNumber ?? '') : '';

    let bankId = dto.bank_id || null;
    if (!bankId && dto.bank_name?.trim()) {
      const bName = formatTitleCase(dto.bank_name.trim());
      let bank = await this.bankRepo.findOne({ where: { name: ILike(escapeLikePattern(bName)) } });
      if (!bank) {
        try {
          bank = await this.bankRepo.save(this.bankRepo.create({ name: bName }));
        } catch (err) {
          if (isPgUniqueViolation(err)) {
            bank = await this.bankRepo.findOne({
              where: { name: ILike(escapeLikePattern(bName)) },
            });
            if (!bank) throw err;
          } else {
            throw err;
          }
        }
      }
      bankId = bank.id;
    }

    const existingBefore = clean
      ? await this.cardRepo.findOne({ where: { card_number: clean } })
      : null;
    this.assertCanReassignOwnership(
      existingBefore?.citizen_id,
      citizen.id,
      'plastik karta',
      currentUser,
    );
    const defaultHolderName = dto.full_name
      ? formatUzbekName(dto.full_name)
      : this.formatCitizenFullName(citizen);

    let card = await this.syncService.upsertCard(clean || dto.card_number, {
      allowMasked: true,
      citizenId: citizen.id,
      fullName: defaultHolderName,
      expireDate: dto.expire_date || null,
      bankId,
    });

    if (!card) throw new BadRequestException('Kartani saqlab boʻlmadi');

    if (card.citizen_id !== citizen.id) {
      card.citizen_id = citizen.id;
      if (bankId) card.bank_id = bankId;
      if (dto.expire_date) card.expire_date = dto.expire_date;
      card = await this.cardRepo.save(card);
    }

    const existingCardLinks = await this.linkRepo.find({ where: { card_id: card.id } });
    const cardLinksToUpdate = existingCardLinks.filter((cl) => !cl.citizen_id);
    if (cardLinksToUpdate.length > 0) {
      for (const cl of cardLinksToUpdate) {
        cl.citizen_id = citizen.id;
      }
      await this.linkRepo.save(cardLinksToUpdate);
    }
    const newlyLinkedAppsCount = cardLinksToUpdate.length;

    return {
      card,
      wasAlreadyInDatabase: Boolean(existingBefore),
      newlyLinkedAppsCount,
    };
  }

  async unlinkCardFromCitizen(cardId: string, currentUser?: JwtAccessPayload) {
    this.assertCanMutate(currentUser);
    const card = await this.cardRepo.findOne({ where: { id: cardId } });
    if (!card) throw new NotFoundException('Karta topilmadi');
    const prevCitizenId = card.citizen_id;
    card.citizen_id = null;
    await this.cardRepo.save(card);
    await this.clearCitizenFromEntityLinks({ card_id: card.id }, prevCitizenId);
    if (typeof this.syncService.syncApplicationsByCardId === 'function') {
      await this.syncService.syncApplicationsByCardId(card.id);
    }
    return { success: true, message: 'Karta fuqaro profilidan uzildi' };
  }

  async addIdentifierToCitizen(
    citizenId: string,
    dto: { type: string; value: string; type_label?: string; notes?: string },
    currentUser?: JwtAccessPayload,
  ) {
    this.assertCanMutate(currentUser);
    if (isPhoneLikeFieldKey(dto.type) || isCardLikeFieldKey(dto.type)) {
      throw new BadRequestException(
        "Telefon raqam va plastik kartalar yagona master jadvallar ('phones' / 'cards') orqali biriktirilishi shart",
      );
    }
    const citizen = await this.citizenRepo.findOne({ where: { id: citizenId } });
    if (!citizen) throw new NotFoundException('Fuqaro topilmadi');

    const ident = await this.syncService.upsertDigitalIdentifier(dto.type, dto.value, {
      typeLabel: dto.type_label,
      citizenId: citizen.id,
      notes: dto.notes,
    });
    if (!ident) {
      throw new BadRequestException('Qiymat juda qisqa yoki notoʻgʻri');
    }

    this.assertCanReassignOwnership(ident.citizen_id, citizen.id, 'raqamli iz', currentUser);
    if (ident.citizen_id !== citizen.id) {
      ident.citizen_id = citizen.id;
      await this.identifierRepo.save(ident);
    }

    const existingLinks = await this.linkRepo.find({ where: { identifier_id: ident.id } });
    const identLinksToUpdate = existingLinks.filter((el) => !el.citizen_id);
    if (identLinksToUpdate.length > 0) {
      for (const el of identLinksToUpdate) {
        el.citizen_id = citizen.id;
      }
      await this.linkRepo.save(identLinksToUpdate);
    }
    const newlyLinkedAppsCount = identLinksToUpdate.length;

    return { identifier: ident, newlyLinkedAppsCount };
  }

  async removeIdentifierFromCitizen(identifierId: string, currentUser?: JwtAccessPayload) {
    this.assertCanMutate(currentUser);
    const ident = await this.identifierRepo.findOne({ where: { id: identifierId } });
    if (!ident) throw new NotFoundException('Identifikator topilmadi');

    const prevCitizenId = ident.citizen_id;
    const linkCount = await this.linkRepo.count({ where: { identifier_id: ident.id } });
    const transferRefCount =
      typeof this.transferRepo.count === 'function'
        ? await this.transferRepo.count({ where: { receiver_identifier_id: ident.id } })
        : 0;

    if (linkCount > 0 || transferRefCount > 0) {
      ident.citizen_id = null;
      await this.identifierRepo.save(ident);
      await this.clearCitizenFromEntityLinks({ identifier_id: ident.id }, prevCitizenId);
      if (typeof this.syncService.syncApplicationsByIdentifierId === 'function') {
        await this.syncService.syncApplicationsByIdentifierId(ident.id);
      }
      return { success: true, message: 'Identifikator fuqaro profilidan uzildi' };
    }

    await this.identifierRepo.remove(ident);
    return { success: true, message: 'Identifikator oʻchirildi' };
  }

  /**
   * Egasi noma'lum bo'lgan Karta / Telefon / Raqamli izni tanlangan Fuqaroga biriktirish
   */
  async bindEntityToCitizen(
    dto: {
      entity_type: 'card' | 'phone' | 'identifier';
      entity_id: string;
      citizen_id: string;
    },
    currentUser?: JwtAccessPayload,
  ) {
    this.assertCanMutate(currentUser);
    const citizen = await this.citizenRepo.findOne({ where: { id: dto.citizen_id } });
    if (!citizen) throw new NotFoundException('Fuqaro topilmadi');
    await this.assertOfficerCanMutateCitizen(citizen, currentUser);

    if (dto.entity_type === 'card') {
      const card = await this.cardRepo.findOne({ where: { id: dto.entity_id } });
      if (!card) throw new NotFoundException('Karta topilmadi');
      this.assertCanReassignOwnership(card.citizen_id, citizen.id, 'plastik karta', currentUser);
      card.citizen_id = citizen.id;
      if (!card.full_name) card.full_name = this.formatCitizenFullName(citizen);
      await this.cardRepo.save(card);

      await this.linkRepo.update(
        { card_id: card.id, citizen_id: IsNull() },
        { citizen_id: citizen.id, source: 'CONFIRMED_MATCH' },
      );
      await this.syncService.syncApplicationsByCardId(card.id);
      return { success: true, message: 'Karta fuqaroga muvaffaqiyatli biriktirildi' };
    }

    if (dto.entity_type === 'phone') {
      const phone = await this.phoneRepo.findOne({ where: { id: dto.entity_id } });
      if (!phone) throw new NotFoundException('Telefon topilmadi');
      this.assertCanReassignOwnership(phone.citizen_id, citizen.id, 'telefon raqami', currentUser);
      phone.citizen_id = citizen.id;
      await this.phoneRepo.save(phone);

      if (!citizen.phone_number) {
        citizen.phone_number = phone.phone_number;
        await this.citizenRepo.save(citizen);
      }
      await this.linkRepo.update(
        { phone_id: phone.id, citizen_id: IsNull() },
        { citizen_id: citizen.id, source: 'CONFIRMED_MATCH' },
      );
      await this.syncService.syncApplicationsByPhoneId(phone.id);
      return { success: true, message: 'Telefon raqam fuqaroga muvaffaqiyatli biriktirildi' };
    }

    const ident = await this.identifierRepo.findOne({ where: { id: dto.entity_id } });
    if (!ident) throw new NotFoundException('Raqamli iz topilmadi');
    this.assertCanReassignOwnership(ident.citizen_id, citizen.id, 'raqamli iz', currentUser);
    ident.citizen_id = citizen.id;
    await this.identifierRepo.save(ident);

    await this.linkRepo.update(
      { identifier_id: ident.id, citizen_id: IsNull() },
      { citizen_id: citizen.id, source: 'CONFIRMED_MATCH' },
    );
    await this.syncService.syncApplicationsByIdentifierId(ident.id);
    return { success: true, message: 'Raqamli iz fuqaroga muvaffaqiyatli biriktirildi' };
  }

  /**
   * Bank vipiskasi / Karta yoki Kripto harakati bo'yicha yangi Moliyaviy Oqim O'tkazmasini kiritish
   */
  private hasInlineCitizenValues(owner?: InlineCitizenInputDto | null): boolean {
    if (!owner) return false;
    return Boolean(
      owner.full_name?.trim() ||
      owner.passport?.trim() ||
      owner.pinfl?.trim() ||
      owner.phone_number?.trim() ||
      owner.birth_date?.trim() ||
      owner.gender ||
      owner.address?.trim() ||
      owner.district_id?.trim() ||
      owner.neighborhood_id?.trim() ||
      owner.occupation_category_id?.trim() ||
      owner.occupation_id?.trim() ||
      owner.workplace_id?.trim() ||
      owner.work_position?.trim(),
    );
  }

  private async resolveOrUpsertInlineCitizen(
    citizenId?: string | null,
    owner?: InlineCitizenInputDto | null,
  ): Promise<string | null> {
    const cleanCitizenId = citizenId?.trim() || null;
    const hasOwnerData = this.hasInlineCitizenValues(owner);
    if (!cleanCitizenId && !hasOwnerData) return null;

    const applyFields = (target: Citizen, data: InlineCitizenInputDto, isNew: boolean) => {
      if (data.full_name !== undefined) {
        const trimmed = data.full_name?.trim() || null;
        if (isNew || trimmed !== null || data.full_name === '') {
          target.full_name = trimmed ? formatUzbekName(trimmed) : null;
        }
      }
      if (data.passport !== undefined) target.passport = normalizePassport(data.passport);
      if (data.pinfl !== undefined) target.pinfl = normalizePinfl(data.pinfl);
      if (data.phone_number !== undefined) {
        target.phone_number = normalizeUzPhone(data.phone_number);
      }
      if (data.birth_date !== undefined) target.birth_date = data.birth_date?.trim() || null;
      if (data.gender !== undefined) target.gender = data.gender ?? null;
      if (data.address !== undefined) target.address = data.address?.trim() || null;
      if (data.district_id !== undefined) {
        target.district_id = data.district_id?.trim() || null;
        delete (target as unknown as Record<string, unknown>).district;
      }
      if (data.neighborhood_id !== undefined) {
        target.neighborhood_id = data.neighborhood_id?.trim() || null;
        delete (target as unknown as Record<string, unknown>).neighborhood;
      }
      if (data.occupation_category_id !== undefined) {
        target.occupation_category_id = data.occupation_category_id?.trim() || null;
      }
      if (data.occupation_id !== undefined) {
        target.occupation_id = data.occupation_id?.trim() || null;
      }
      if (data.workplace_id !== undefined) {
        target.workplace_id = data.workplace_id?.trim() || null;
      }
      if (data.work_position !== undefined) {
        target.work_position = data.work_position?.trim() || null;
      }
    };

    if (cleanCitizenId) {
      if (!hasOwnerData || !owner) return cleanCitizenId;
      const existing = await this.citizenRepo.findOne({ where: { id: cleanCitizenId } });
      if (!existing) return cleanCitizenId;
      applyFields(existing, owner, false);
      try {
        await this.citizenRepo.save(existing);
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          throw new ConflictException(
            'Ushbu pasport yoki JShShIR (PINFL) bazada boshqa fuqaroga tegishli',
          );
        }
        throw err;
      }
      return existing.id;
    }

    if (!owner) return null;
    const cleanPinfl = normalizePinfl(owner.pinfl);
    const cleanPassport = normalizePassport(owner.passport);
    let matched: Citizen | null = null;
    if (cleanPinfl) matched = await this.citizenRepo.findOne({ where: { pinfl: cleanPinfl } });
    if (!matched && cleanPassport) {
      matched = await this.citizenRepo.findOne({ where: { passport: cleanPassport } });
    }
    if (matched) {
      applyFields(matched, owner, false);
      const saved = await this.citizenRepo.save(matched);
      return saved.id;
    }

    const created = this.citizenRepo.create({});
    applyFields(created, owner, true);
    const saved = await this.citizenRepo.save(created);
    return saved.id;
  }

  private async applyTransitCardOwnerAndPhone(
    cardId: string,
    params: {
      ownerCitizenId?: string | null;
      owner?: InlineCitizenInputDto | null;
      detachOwner?: boolean;
      phoneNumber?: string | null;
      phoneLinkType?: CardPhoneLinkType;
      phoneOwnerCitizenId?: string | null;
      phoneOwner?: InlineCitizenInputDto | null;
      phoneDetachOwner?: boolean;
    },
  ): Promise<void> {
    if (params.detachOwner || params.ownerCitizenId || this.hasInlineCitizenValues(params.owner)) {
      const card = await this.cardRepo.findOne({ where: { id: cardId } });
      if (card) {
        let dirty = false;
        if (params.detachOwner) {
          if (card.citizen_id !== null) {
            card.citizen_id = null;
            delete (card as unknown as Record<string, unknown>).citizen;
            dirty = true;
          }
        } else {
          const resolvedId = await this.resolveOrUpsertInlineCitizen(
            params.ownerCitizenId || card.citizen_id || null,
            params.owner,
          );
          if (resolvedId && resolvedId !== card.citizen_id) {
            card.citizen_id = resolvedId;
            delete (card as unknown as Record<string, unknown>).citizen;
            dirty = true;
          }
          if (params.owner?.full_name?.trim() && !card.full_name) {
            card.full_name = formatUzbekName(params.owner.full_name);
            dirty = true;
          }
        }
        if (dirty) await this.cardRepo.save(card);
      }
    }

    const cleanPhone = params.phoneNumber ? normalizePhoneDigits(params.phoneNumber) : '';
    if (cleanPhone.length >= 7 && this.cardPhoneRepo) {
      let phone = await this.phoneRepo.findOne({ where: { phone_number: cleanPhone } });
      if (!phone) {
        try {
          phone = await this.phoneRepo.save(this.phoneRepo.create({ phone_number: cleanPhone }));
        } catch (err) {
          if (isPgUniqueViolation(err)) {
            phone = await this.phoneRepo.findOne({ where: { phone_number: cleanPhone } });
          } else {
            throw err;
          }
        }
      }
      if (phone) {
        const recordPhones = await trackCardPhones(this.cardPhoneRepo.manager, cardId);
        if (params.phoneDetachOwner) {
          if (phone.citizen_id !== null) {
            phone.citizen_id = null;
            delete (phone as unknown as Record<string, unknown>).citizen;
            await this.phoneRepo.save(phone);
          }
        } else if (params.phoneOwnerCitizenId || this.hasInlineCitizenValues(params.phoneOwner)) {
          const resolvedOwnerId = await this.resolveOrUpsertInlineCitizen(
            params.phoneOwnerCitizenId || phone.citizen_id || null,
            params.phoneOwner,
          );
          if (resolvedOwnerId && resolvedOwnerId !== phone.citizen_id) {
            phone.citizen_id = resolvedOwnerId;
            delete (phone as unknown as Record<string, unknown>).citizen;
            await this.phoneRepo.save(phone);
          }
        }

        const existingLinks = await this.cardPhoneRepo.find({ where: { card_id: cardId } });
        const existingForPhone = existingLinks.find((cp) => cp.phone_id === phone.id);
        const activeOthers = existingLinks.filter(
          (cp) => cp.is_active && cp.id !== existingForPhone?.id,
        );
        if (activeOthers.length > 0) {
          for (const other of activeOthers) other.is_active = false;
          await this.cardPhoneRepo.save(activeOthers);
        }

        if (existingForPhone) {
          existingForPhone.is_active = true;
          if (params.phoneLinkType) existingForPhone.link_type = params.phoneLinkType;
          await this.cardPhoneRepo.save(existingForPhone);
        } else {
          try {
            await this.cardPhoneRepo.save(
              this.cardPhoneRepo.create({
                card_id: cardId,
                phone_id: phone.id,
                is_active: true,
                link_type: params.phoneLinkType || 'SMS_INFORMING',
              }),
            );
          } catch (err) {
            if (!isPgUniqueViolation(err)) throw err;
          }
        }
        await recordPhones();
      }
    }
  }

  /**
   * Tranzit o'tkazma yaratish (ixtiyoriy manbadan ixtiyoriy qabul qiluvchiga)
   */
  async createTransitTransfer(
    dto: {
      sender_card_id?: string;
      sender_card_number?: string;
      sender_owner_name?: string;
      sender_bank_name?: string;
      sender_owner_citizen_id?: string | null;
      sender_owner?: InlineCitizenInputDto;
      sender_detach_owner?: boolean;
      sender_phone_number?: string;
      sender_phone_link_type?: CardPhoneLinkType;
      sender_phone_owner_citizen_id?: string | null;
      sender_phone_owner?: InlineCitizenInputDto;
      sender_phone_detach_owner?: boolean;
      receiver_card_id?: string;
      receiver_card_number?: string;
      receiver_owner_name?: string;
      receiver_bank_name?: string;
      receiver_owner_citizen_id?: string | null;
      receiver_owner?: InlineCitizenInputDto;
      receiver_detach_owner?: boolean;
      receiver_phone_number?: string;
      receiver_phone_link_type?: CardPhoneLinkType;
      receiver_phone_owner_citizen_id?: string | null;
      receiver_phone_owner?: InlineCitizenInputDto;
      receiver_phone_detach_owner?: boolean;
      source_type?: string;
      source_platform?: string;
      source_network?: string;
      source_value?: string;
      source_label?: string;
      amount: number;
      currency?: string;
      transfer_date?: string;
      transfer_time?: string;
      payment_provider_id?: string;
      payment_provider_name?: string;
      transaction_id?: string;
      application_id?: string;
      destination_type?: string;
      destination_platform?: string;
      destination_network?: string;
      destination_value?: string;
      destination_label?: string;
      destination_details?: Record<string, unknown>;
      is_transit?: boolean;
      parent_transfer_id?: string;
    },
    currentUser?: JwtAccessPayload,
  ) {
    this.assertCanMutate(currentUser);

    if (dto.application_id) {
      const targetApp = await this.appRepo.findOne({
        where: { id: dto.application_id, is_deleted: false },
        select: { id: true, district_id: true },
      });
      if (!targetApp) {
        throw new NotFoundException('Ariza topilmadi');
      }
      const permCtx = await this.getUserPermissionsContext(currentUser);
      if (!this.canEditApp(targetApp.district_id, permCtx)) {
        throw new ForbiddenException(
          "Siz faqat o'zingizga biriktirilgan tuman(lar) arizalariga o'tkazma qo'sha olasiz",
        );
      }
    }

    const parsedAmount = Number(dto.amount);
    if (!Number.isFinite(parsedAmount) || parsedAmount < 0) {
      throw new BadRequestException("O'tkazma summasi noto'g'ri yoki manfiy bo'lishi mumkin emas");
    }

    const resolveBankId = async (rawBankName?: string): Promise<string | null> => {
      const clean = rawBankName?.trim();
      if (!clean) return null;
      const escaped = escapeLikePattern(clean);
      let bank = await this.bankRepo.findOne({ where: { name: ILike(escaped) } });
      if (!bank) {
        try {
          bank = await this.bankRepo.save(
            this.bankRepo.create({
              name: formatTitleCase(clean),
              code: clean.toLowerCase().replace(/[^a-z0-9]+/g, '_'),
              is_active: true,
            }),
          );
        } catch (err) {
          if (isPgUniqueViolation(err)) {
            bank = await this.bankRepo.findOne({ where: { name: ILike(escaped) } });
            if (!bank) throw err;
          } else {
            throw err;
          }
        }
      }
      return bank.id;
    };

    const resolveIdentType = (channelType: TransferDestinationType, plat: string): string =>
      resolveCanonicalChannelIdentifierType(channelType, plat);

    const resolveTypeLabel = (
      channelType: TransferDestinationType,
      plat: string,
      net: string,
    ): string => {
      const base =
        plat ||
        (channelType === TransferDestinationType.CRYPTO
          ? 'Kripto-hamyon / Birja'
          : channelType === TransferDestinationType.BANK_ACCOUNT
            ? 'Bank hisob raqami'
            : 'Onlayn tizim / Profil');
      return net && !base.toLowerCase().includes(net.toLowerCase()) ? `${base} (${net})` : base;
    };

    const buildChannelLabel = (plat: string, net: string, val: string): string | null => {
      const prefix =
        plat && net && !plat.toLowerCase().includes(net.toLowerCase())
          ? `${plat} (${net})`
          : plat || net;
      if (prefix && val) return `${prefix}: ${val}`;
      if (val) return val;
      if (prefix) return prefix;
      return null;
    };

    const sourceType = (dto.source_type as TransferDestinationType) || TransferDestinationType.CARD;
    const destType =
      (dto.destination_type as TransferDestinationType) || TransferDestinationType.CARD;

    let senderCardId =
      sourceType === TransferDestinationType.CARD ? dto.sender_card_id || null : null;
    if (sourceType === TransferDestinationType.CARD) {
      const senderBankId = await resolveBankId(dto.sender_bank_name);
      if (!senderCardId && dto.sender_card_number) {
        if (classifyCardInput(dto.sender_card_number).kind === 'invalid') {
          throw new BadRequestException(CARD_NUMBER_16_MESSAGE);
        }
        const sc = await this.syncService.upsertCard(dto.sender_card_number, {
          allowMasked: true,
          fullName: dto.sender_owner_name ? formatUzbekName(dto.sender_owner_name) : null,
          bankId: senderBankId,
        });
        senderCardId = sc?.id || null;
      } else if (senderCardId && (dto.sender_owner_name || senderBankId)) {
        const existingCard = await this.cardRepo.findOne({ where: { id: senderCardId } });
        if (existingCard) {
          let changed = false;
          if (dto.sender_owner_name && !existingCard.full_name) {
            existingCard.full_name = formatUzbekName(dto.sender_owner_name);
            changed = true;
          }
          if (senderBankId && !existingCard.bank_id) {
            existingCard.bank_id = senderBankId;
            changed = true;
          }
          if (changed) await this.cardRepo.save(existingCard);
        }
      }
      if (senderCardId) {
        await this.applyTransitCardOwnerAndPhone(senderCardId, {
          ownerCitizenId: dto.sender_owner_citizen_id,
          owner: dto.sender_owner,
          detachOwner: dto.sender_detach_owner,
          phoneNumber: dto.sender_phone_number,
          phoneLinkType: dto.sender_phone_link_type,
          phoneOwnerCitizenId: dto.sender_phone_owner_citizen_id,
          phoneOwner: dto.sender_phone_owner,
          phoneDetachOwner: dto.sender_phone_detach_owner,
        });
      }
    }

    let receiverCardId =
      destType === TransferDestinationType.CARD ? dto.receiver_card_id || null : null;
    if (destType === TransferDestinationType.CARD) {
      const receiverBankId = await resolveBankId(dto.receiver_bank_name);
      if (!receiverCardId && dto.receiver_card_number) {
        if (classifyCardInput(dto.receiver_card_number).kind === 'invalid') {
          throw new BadRequestException(CARD_NUMBER_16_MESSAGE);
        }
        const rc = await this.syncService.upsertCard(dto.receiver_card_number, {
          allowMasked: true,
          fullName: dto.receiver_owner_name ? formatUzbekName(dto.receiver_owner_name) : null,
          bankId: receiverBankId,
        });
        receiverCardId = rc?.id || null;
      } else if (receiverCardId && (dto.receiver_owner_name || receiverBankId)) {
        const existingCard = await this.cardRepo.findOne({ where: { id: receiverCardId } });
        if (existingCard) {
          let changed = false;
          if (dto.receiver_owner_name && !existingCard.full_name) {
            existingCard.full_name = formatUzbekName(dto.receiver_owner_name);
            changed = true;
          }
          if (receiverBankId && !existingCard.bank_id) {
            existingCard.bank_id = receiverBankId;
            changed = true;
          }
          if (changed) await this.cardRepo.save(existingCard);
        }
      }
      if (receiverCardId) {
        await this.applyTransitCardOwnerAndPhone(receiverCardId, {
          ownerCitizenId: dto.receiver_owner_citizen_id,
          owner: dto.receiver_owner,
          detachOwner: dto.receiver_detach_owner,
          phoneNumber: dto.receiver_phone_number,
          phoneLinkType: dto.receiver_phone_link_type,
          phoneOwnerCitizenId: dto.receiver_phone_owner_citizen_id,
          phoneOwner: dto.receiver_phone_owner,
          phoneDetachOwner: dto.receiver_phone_detach_owner,
        });
      }
    }

    if (senderCardId && receiverCardId && senderCardId === receiverCardId) {
      throw new BadRequestException(
        'Joʻnatuvchi va qabul qiluvchi plastik karta bir xil boʻlishi mumkin emas',
      );
    }

    // Manba (Qayerdan) — agar Karta emas (Kripto / Servis / Hisob / Naqd) bo'lsa
    let sourceIdentifierId: string | null = null;
    const sourcePlatform = dto.source_platform?.trim() || '';
    const sourceNetwork = dto.source_network?.trim() || '';
    const sourceRawVal = dto.source_value?.trim() || '';
    const sourceLabel =
      dto.source_label?.trim() || buildChannelLabel(sourcePlatform, sourceNetwork, sourceRawVal);

    if (sourceType !== TransferDestinationType.CARD) {
      senderCardId = null;
      if (sourceRawVal.length >= 2 && sourceType !== TransferDestinationType.CASH) {
        const ident = await this.syncService.upsertDigitalIdentifier(
          resolveIdentType(sourceType, sourcePlatform),
          sourceRawVal,
          {
            typeLabel: resolveTypeLabel(sourceType, sourcePlatform, sourceNetwork),
          },
        );
        sourceIdentifierId = ident?.id || null;
      }
    }

    // Qabul qiluvchi (Qayerga) — agar Karta emas (Kripto / Servis / Hisob / Naqd) bo'lsa
    let receiverIdentifierId: string | null = null;
    const platform = dto.destination_platform?.trim() || '';
    const destNetwork = dto.destination_network?.trim() || '';
    const rawVal = dto.destination_value?.trim() || '';
    let destLabel = dto.destination_label?.trim() || null;

    const destDetails: Record<string, unknown> = {
      ...(dto.destination_details || {}),
      ...(platform ? { platform } : {}),
      ...(destNetwork ? { network: destNetwork } : {}),
      ...(rawVal ? { value: rawVal } : {}),
      ...(dto.receiver_owner_name?.trim() && destType !== TransferDestinationType.CARD
        ? { owner_name: dto.receiver_owner_name.trim() }
        : {}),
      ...(sourceType !== TransferDestinationType.CARD
        ? {
            source_type: sourceType,
            ...(sourcePlatform ? { source_platform: sourcePlatform } : {}),
            ...(sourceNetwork ? { source_network: sourceNetwork } : {}),
            ...(sourceRawVal ? { source_value: sourceRawVal } : {}),
            ...(sourceLabel ? { source_label: sourceLabel } : {}),
            ...(sourceIdentifierId ? { source_identifier_id: sourceIdentifierId } : {}),
            ...(dto.sender_owner_name?.trim()
              ? { source_owner_name: dto.sender_owner_name.trim() }
              : {}),
          }
        : {}),
    };

    if (destType !== TransferDestinationType.CARD) {
      receiverCardId = null;
      if (!destLabel) {
        destLabel = buildChannelLabel(platform, destNetwork, rawVal);
      }

      if (rawVal.length >= 2 && destType !== TransferDestinationType.CASH) {
        const ident = await this.syncService.upsertDigitalIdentifier(
          resolveIdentType(destType, platform),
          rawVal,
          {
            typeLabel: resolveTypeLabel(destType, platform, destNetwork),
          },
        );
        receiverIdentifierId = ident?.id || null;
      }
    }

    const hasSource = Boolean(
      senderCardId ||
      sourceIdentifierId ||
      (sourceType !== TransferDestinationType.CARD && (sourceRawVal || sourcePlatform)),
    );
    const hasDest = Boolean(
      receiverCardId ||
      receiverIdentifierId ||
      (destType !== TransferDestinationType.CARD && (rawVal || platform)),
    );

    if (!hasSource && !hasDest) {
      throw new BadRequestException(
        'Joʻnatuvchi va qabul qiluvchi maʼlumotlari (karta, kripto-hamyon yoki kanal) koʻrsatilishi shart',
      );
    }

    let providerId = dto.payment_provider_id || null;
    if (!providerId && dto.payment_provider_name?.trim()) {
      const pName = formatTitleCase(dto.payment_provider_name.trim());
      const escapedPName = escapeLikePattern(pName);
      let prov = await this.providerRepo.findOne({ where: { name: ILike(escapedPName) } });
      if (!prov) {
        try {
          prov = await this.providerRepo.save(
            this.providerRepo.create({
              name: pName,
              code: pName.toLowerCase().replace(/\s+/g, '_'),
            }),
          );
        } catch (err) {
          if (isPgUniqueViolation(err)) {
            prov = await this.providerRepo.findOne({ where: { name: ILike(escapedPName) } });
            if (!prov) throw err;
          } else {
            throw err;
          }
        }
      }
      providerId = prov.id;
    }

    const transfer = this.transferRepo.create({
      transaction_id: dto.transaction_id?.trim() || null,
      amount: parsedAmount,
      currency: (dto.currency || 'UZS').toUpperCase(),
      status: TransferStatus.MUVAFFAQIYATLI,
      transfer_date: dto.transfer_date || toTashkentYmd(new Date()),
      transfer_time: dto.transfer_time || null,
      payment_provider_id: providerId,
      sender_card_id: senderCardId,
      receiver_card_id: receiverCardId,
      card_id: senderCardId || receiverCardId,
      application_id: dto.application_id || null,
      destination_type: destType,
      receiver_identifier_id: receiverIdentifierId,
      destination_label: destLabel,
      destination_details: Object.keys(destDetails).length > 0 ? destDetails : null,
      is_transit: dto.is_transit !== undefined ? Boolean(dto.is_transit) : true,
      parent_transfer_id: dto.parent_transfer_id || null,
    });

    let saved: Transfer;
    try {
      saved = await this.transferRepo.save(transfer);
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new ConflictException(
          "Ushbu tranzaksiya ID (transaction_id) bilan o'tkazma allaqachon mavjud",
        );
      }
      throw err;
    }
    if (dto.application_id) {
      await clearDamageStatus(this.transferRepo.manager, [dto.application_id]);
      await this.syncService.syncApplicationById(dto.application_id);
    }

    return saved;
  }

  /**
   * Fuqaroni arizaga aniq rol (Gumonlanuvchi, Dropper, Guvoh, Jabrlanuvchi) bilan biriktirish
   */
  async linkCitizenRoleToApplication(
    dto: {
      application_id: string;
      citizen_id: string;
      role: EntityLinkRole;
      note?: string;
    },
    currentUser?: JwtAccessPayload,
  ) {
    this.assertCanMutate(currentUser);
    const app = await this.appRepo.findOne({
      where: { id: dto.application_id, is_deleted: false },
      select: { id: true, district_id: true },
    });
    if (!app) {
      throw new NotFoundException('Ariza topilmadi');
    }
    const permCtx = await this.getUserPermissionsContext(currentUser);
    if (!this.canEditApp(app.district_id, permCtx)) {
      throw new ForbiddenException(
        "Siz faqat o'zingizga biriktirilgan tuman(lar) arizalariga shaxs biriktira olasiz",
      );
    }

    const existing = await this.linkRepo.findOne({
      where: {
        application_id: dto.application_id,
        citizen_id: dto.citizen_id,
        role: dto.role,
      },
    });

    if (existing) {
      existing.source = 'MANUAL_OFFICER';
      if (dto.note) existing.note = dto.note;
      return this.linkRepo.save(existing);
    }

    const link = this.linkRepo.create({
      application_id: dto.application_id,
      citizen_id: dto.citizen_id,
      role: dto.role,
      source: 'MANUAL_OFFICER',
      note: dto.note || 'Xodim tomonidan biriktirildi',
    });
    return this.linkRepo.save(link);
  }

  /**
   * Ehtimoliy moslikni 1 tugma bilan tasdiqlash
   */
  async confirmProbableMatch(
    dto: {
      citizen_id: string;
      card_id: string;
    },
    currentUser?: JwtAccessPayload,
  ) {
    return this.bindEntityToCitizen(
      {
        entity_type: 'card',
        entity_id: dto.card_id,
        citizen_id: dto.citizen_id,
      },
      currentUser,
    );
  }

  // ===========================================================================
  // 8. DOUBLE-CLICK EXPAND NODE (INTERAKTIV GRAF KENGAYTIRGICHI)
  // ===========================================================================
}

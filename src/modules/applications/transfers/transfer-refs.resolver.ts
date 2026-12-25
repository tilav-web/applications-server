import { BadRequestException, ConflictException } from '@nestjs/common';
import { type EntityManager, ILike, Repository } from 'typeorm';

import {
  insertOrRecoverUnique,
  runWithUniqueSavepoint,
} from '../../../common/database/pg-savepoint.util';
import { isSameNameIgnoringOrder } from '../../../common/utils/dual-script-search.util';
import { formatTitleCase, formatUzbekName } from '../../../common/utils/name-formatter.util';
import {
  CARD_NUMBER_16_MESSAGE,
  classifyCardInput,
  escapeLikePattern,
  getApostropheVariants,
  isPgUniqueViolation,
  normalizeApostrophes,
  normalizePassport,
  normalizePinfl,
  normalizeUzPhone,
} from '../../../common/utils/normalization.util';
import { normalizeTerminalMerchantCode } from '../../../common/utils/terminal-merchant-code.util';
import { cyrillicToLatinNormalized } from '../../../common/utils/uzbek-latin.util';
import { PhoneEntity } from '../../intelligence/entities/phone.entity';
import { normalizePhoneDigits } from '../../intelligence/utils/identifier-normalizer.util';
import { Citizen } from '../citizens/citizen.entity';
import { Bank } from './banks/bank.entity';
import { BankAlias, normalizeBankAlias } from './banks/bank-alias.entity';
import { Card } from './cards/card.entity';
import { CardPhone, type CardPhoneLinkType } from './cards/card-phone.entity';
import { trackCardPhones } from './cards/track-card-phones.util';
import { Merchant } from './merchants/merchant.entity';
import { PaymentProvider } from './payment_providers/payment_provider.entity';
import { PaymentTerminal } from './terminals/payment-terminal.entity';

/**
 * O'tkazma bilan bog'liq master ob'ektlarni (bank, karta, karta egasi, telefon, terminal,
 * merchant, to'lov provayderi) topish yoki 1 marta yaratish — AGENTS.md 1.A qoidasi.
 * Hammasi `EntityManager` orqali ishlaydi, shuning uchun chaqiruvchining tranzaksiyasi ichida qoladi.
 * Ariza resolveri va moliyaviy oqim importi shu yagona joydan foydalanadi.
 */
export class TransferRefsResolver {
  /**
   * Bank nomini `bank_aliases` jadvalidan qidiradi ("Халқ банк" → Xalq Banki, "НБУ" → NBU).
   * Alias jadvali bo'lmagan muhitda (unit testdagi mock repo) jim null qaytaradi.
   */
  async findBankIdByAlias(manager: EntityManager | undefined, rawName?: string | null) {
    const alias = normalizeBankAlias(rawName);
    if (!alias || !manager || typeof manager.getRepository !== 'function') return null;
    try {
      const repo = manager.getRepository(BankAlias);
      if (!repo || typeof repo.findOne !== 'function') return null;
      const hit = await repo.findOne({ where: { alias }, select: { id: true, bank_id: true } });
      if (hit?.bank_id) return hit.bank_id;
      // Alias yozilmagan bo'lsa ham mavjud bank nomlari shu kalit bilan solishtiriladi
      // ("Xalq Banki" bazada, faylda "Халқ банк") — banklar jadvali kichik (<200 qator).
      const bankRepo = manager.getRepository(Bank);
      if (!bankRepo || typeof bankRepo.find !== 'function') return null;
      const banks = await bankRepo.find({ select: { id: true, name: true } });
      const matched = (banks ?? []).filter((b) => normalizeBankAlias(b.name) === alias);
      return matched.length === 1 ? matched[0].id : null;
    } catch {
      return null;
    }
  }

  async findOrCreateBankId(
    bankRepo: Repository<Bank>,
    rawName?: string | null,
    mfo?: string | null,
  ): Promise<string | null> {
    const clean = rawName
      ? formatTitleCase(normalizeApostrophes(cyrillicToLatinNormalized(rawName)).trim())
      : '';
    if (!clean) return null;
    // 1) Alias (kirill/lotin/qisqa nom) — dublikat bank yaratilishining asosiy oldini olish
    const aliasBankId =
      (await this.findBankIdByAlias(bankRepo.manager, rawName)) ||
      (await this.findBankIdByAlias(bankRepo.manager, clean));
    if (aliasBankId) return aliasBankId;
    const variants = getApostropheVariants(clean);
    const cleanMfo = mfo?.trim() || null;
    const findExisting = async () =>
      (await bankRepo.findOne({
        where: variants.map((v) => ({ name: ILike(escapeLikePattern(v)) })),
      })) ||
      // MFO unique indeks: yangi nom, lekin mavjud MFO bo'lsa mavjud bankka bog'lanadi
      (cleanMfo ? await bankRepo.findOne({ where: { mfo: cleanMfo } }) : null);
    let b = await findExisting();
    if (!b) {
      b = await insertOrRecoverUnique(
        bankRepo,
        () => bankRepo.save(bankRepo.create({ name: clean, mfo: cleanMfo })),
        findExisting,
      );
    }
    return b.id;
  }

  async findOrCreatePaymentProviderId(
    paymentProviderRepo: Repository<PaymentProvider>,
    rawName?: string | null,
  ): Promise<string | null> {
    const clean = rawName
      ? formatTitleCase(normalizeApostrophes(cyrillicToLatinNormalized(rawName)).trim())
      : '';
    if (!clean) return null;
    const code = clean
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 50);
    const variants = getApostropheVariants(clean);
    const findExisting = () =>
      paymentProviderRepo.findOne({
        where: [
          ...variants.map((v) => ({ name: ILike(escapeLikePattern(v)) })),
          ...(code ? [{ code }] : []),
        ],
      });
    let prov = await findExisting();
    if (!prov) {
      prov = await insertOrRecoverUnique(
        paymentProviderRepo,
        () =>
          paymentProviderRepo.save(paymentProviderRepo.create({ name: clean, code: code || null })),
        findExisting,
      );
    }
    return prov.id;
  }

  /**
   * POS-terminal / merchant kodini master jadvaldan topadi, yo'q bo'lsa 1 marta yaratadi.
   * Kod `normalizeTerminalMerchantCode()` bilan tozalanadi, shuning uchun "ab 1234" va "AB1234"
   * bitta yozuvga bog'lanadi.
   */
  async findOrCreateCodeEntityId<T extends PaymentTerminal | Merchant>(
    repo: Repository<T>,
    rawCode: string | null,
  ): Promise<string | null> {
    const code = normalizeTerminalMerchantCode(rawCode);
    if (!code) return null;
    const findExisting = () => repo.findOne({ where: { code } as never });
    let item = await findExisting();
    if (!item) {
      item = await insertOrRecoverUnique(
        repo,
        () => repo.save(repo.create({ code } as never) as unknown as T),
        findExisting,
      );
    }
    return item.id;
  }

  async isCardFlaggedAsFraud(manager: EntityManager, cardId: string): Promise<boolean> {
    if (!manager.query) return false;
    try {
      const rows: Array<{ is_fraud: boolean }> = await manager.query(
        `SELECT (
           EXISTS (SELECT 1 FROM transfers WHERE receiver_card_id = $1)
           OR EXISTS (
             SELECT 1 FROM entity_application_links
             WHERE card_id = $1 AND role IN ('DROPPER', 'SUSPECT', 'TRANSIT')
           )
         ) AS is_fraud`,
        [cardId],
      );
      return Boolean(rows?.[0]?.is_fraud);
    } catch {
      return false;
    }
  }

  async createOrReuseMaskedCard(
    cardRepo: Repository<Card>,
    masked: string,
    fields: {
      expire_date: string | null;
      full_name: string | null;
      bank_id: string | null;
      citizen_id?: string | null;
    },
    reuseCardId?: string | null,
  ): Promise<Card> {
    // Yashirin karta uchun global unikal qidiruv yo'q: faqat shu arizaning o'z kartasi qayta ishlatiladi
    if (reuseCardId) {
      const current = await cardRepo.findOne({ where: { id: reuseCardId } });
      if (current && !current.card_number && current.masked_number === masked) return current;
    }
    return cardRepo.save(
      cardRepo.create({
        card_number: null,
        masked_number: masked,
        expire_date: fields.expire_date,
        full_name: fields.full_name,
        bank_id: fields.bank_id,
        citizen_id: fields.citizen_id ?? null,
      }),
    );
  }

  async findCitizenMatchingPhoneAndName(
    citizenRepo: Repository<Citizen>,
    cleanPhone: string,
    fullName: string | null,
    cleanPassport: string | null,
    cleanPinfl: string | null,
  ): Promise<Citizen | null> {
    const candidates: Citizen[] =
      typeof citizenRepo.find === 'function'
        ? await citizenRepo.find({ where: { phone_number: cleanPhone } })
        : await citizenRepo
            .findOne({ where: { phone_number: cleanPhone } })
            .then((c) => (c ? [c] : []));

    for (const cand of candidates) {
      if (cleanPassport && cand.passport && cand.passport !== cleanPassport) continue;
      if (cleanPinfl && cand.pinfl && cand.pinfl !== cleanPinfl) continue;
      if (fullName && cand.full_name) {
        if (!isSameNameIgnoringOrder(fullName, cand.full_name)) continue;
      }
      return cand;
    }
    return null;
  }

  async assertNoCitizenIdentifierCollision(
    citizenRepo: Repository<Citizen>,
    currentCitizenId: string,
    nextPassport: string | null | undefined,
    nextPinfl: string | null | undefined,
  ): Promise<void> {
    if (nextPassport) {
      const owner = await citizenRepo.findOne({ where: { passport: nextPassport } });
      if (owner && owner.id !== currentCitizenId) {
        throw new ConflictException(
          `"${nextPassport}" pasport raqamli fuqaro bazada allaqachon boshqa profilga biriktirilgan`,
        );
      }
    }
    if (nextPinfl) {
      const owner = await citizenRepo.findOne({ where: { pinfl: nextPinfl } });
      if (owner && owner.id !== currentCitizenId) {
        throw new ConflictException(
          `"${nextPinfl}" JSHSHIR raqamli fuqaro bazada allaqachon boshqa profilga biriktirilgan`,
        );
      }
    }
  }

  hasInlineOwnerValues(owner: Record<string, unknown> | null | undefined): boolean {
    if (!owner) return false;
    const str = (key: string) => {
      const v = owner[key];
      return typeof v === 'string' && v.trim() !== '';
    };
    return Boolean(
      str('full_name') ||
      str('passport') ||
      str('pinfl') ||
      str('phone_number') ||
      str('birth_date') ||
      str('gender') ||
      str('address') ||
      str('district_id') ||
      str('neighborhood_id') ||
      str('occupation_category_id') ||
      str('occupation_id') ||
      str('workplace_id') ||
      str('work_position'),
    );
  }

  async resolveOrUpsertCardOwnerCitizen(
    manager: EntityManager,
    citizenId?: string | null,
    owner?: Record<string, unknown> | null,
  ): Promise<string | null> {
    const cleanCitizenId =
      typeof citizenId === 'string' && citizenId.trim() ? citizenId.trim() : null;
    const hasOwnerData = this.hasInlineOwnerValues(owner);

    if (!cleanCitizenId && !hasOwnerData) return null;

    const citizenRepo = manager.getRepository(Citizen);
    if (!citizenRepo) return cleanCitizenId;

    const applyPartialFields = (target: Citizen, data: Record<string, unknown>, isNew: boolean) => {
      if (data.full_name !== undefined) {
        const trimmed = typeof data.full_name === 'string' ? data.full_name.trim() : '';
        if (isNew || trimmed || data.full_name === '') {
          target.full_name = trimmed ? formatUzbekName(trimmed) : null;
        }
      }
      if (data.passport !== undefined) {
        target.passport = normalizePassport(
          typeof data.passport === 'string' ? data.passport : null,
        );
      }
      if (data.pinfl !== undefined) {
        target.pinfl = normalizePinfl(typeof data.pinfl === 'string' ? data.pinfl : null);
      }
      if (data.phone_number !== undefined) {
        target.phone_number = normalizeUzPhone(
          typeof data.phone_number === 'string' ? data.phone_number : null,
        );
      }
      if (data.birth_date !== undefined) {
        const dt = typeof data.birth_date === 'string' ? data.birth_date.trim() : '';
        target.birth_date = dt || null;
      }
      if (data.gender !== undefined) {
        const g = typeof data.gender === 'string' ? data.gender.trim().toLowerCase() : '';
        target.gender = g === 'male' || g === 'female' ? g : null;
      }
      if (data.address !== undefined) {
        const addr = typeof data.address === 'string' ? data.address.trim() : '';
        target.address = addr || null;
      }
      if (data.district_id !== undefined) {
        target.district_id =
          typeof data.district_id === 'string' && data.district_id.trim()
            ? data.district_id.trim()
            : null;
        delete (target as unknown as Record<string, unknown>).district;
      }
      if (data.neighborhood_id !== undefined) {
        target.neighborhood_id =
          typeof data.neighborhood_id === 'string' && data.neighborhood_id.trim()
            ? data.neighborhood_id.trim()
            : null;
        delete (target as unknown as Record<string, unknown>).neighborhood;
      }
      if (data.occupation_category_id !== undefined) {
        target.occupation_category_id =
          typeof data.occupation_category_id === 'string' && data.occupation_category_id.trim()
            ? data.occupation_category_id.trim()
            : null;
      }
      if (data.occupation_id !== undefined) {
        target.occupation_id =
          typeof data.occupation_id === 'string' && data.occupation_id.trim()
            ? data.occupation_id.trim()
            : null;
      }
      if (data.workplace_id !== undefined) {
        target.workplace_id =
          typeof data.workplace_id === 'string' && data.workplace_id.trim()
            ? data.workplace_id.trim()
            : null;
      }
      if (data.work_position !== undefined) {
        const wp = typeof data.work_position === 'string' ? data.work_position.trim() : '';
        target.work_position = wp || null;
      }
    };

    if (cleanCitizenId) {
      if (!hasOwnerData || !owner) return cleanCitizenId;
      const existing = await citizenRepo.findOne({ where: { id: cleanCitizenId } });
      if (!existing) return cleanCitizenId;
      const nextPassport =
        owner.passport !== undefined
          ? normalizePassport(typeof owner.passport === 'string' ? owner.passport : null)
          : undefined;
      const nextPinfl =
        owner.pinfl !== undefined
          ? normalizePinfl(typeof owner.pinfl === 'string' ? owner.pinfl : null)
          : undefined;
      await this.assertNoCitizenIdentifierCollision(
        citizenRepo,
        existing.id,
        nextPassport,
        nextPinfl,
      );
      applyPartialFields(existing, owner, false);
      try {
        await citizenRepo.save(existing);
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

    const cleanPinfl = normalizePinfl(typeof owner.pinfl === 'string' ? owner.pinfl : null);
    const cleanPassport = normalizePassport(
      typeof owner.passport === 'string' ? owner.passport : null,
    );
    const cleanPhone = normalizeUzPhone(
      typeof owner.phone_number === 'string' ? owner.phone_number : null,
    );
    const rawFullName = typeof owner.full_name === 'string' ? owner.full_name.trim() : '';
    const formattedFullName = rawFullName ? formatUzbekName(rawFullName) : null;

    let matched: Citizen | null = null;
    if (cleanPinfl) {
      matched = await citizenRepo.findOne({ where: { pinfl: cleanPinfl } });
    }
    if (!matched && cleanPassport) {
      matched = await citizenRepo.findOne({ where: { passport: cleanPassport } });
    }
    if (!matched && cleanPhone && cleanPhone.length >= 7) {
      matched = await this.findCitizenMatchingPhoneAndName(
        citizenRepo,
        cleanPhone,
        formattedFullName,
        cleanPassport,
        cleanPinfl,
      );
    }

    if (matched) {
      await this.assertNoCitizenIdentifierCollision(
        citizenRepo,
        matched.id,
        !matched.passport ? cleanPassport : null,
        !matched.pinfl ? cleanPinfl : null,
      );
      applyPartialFields(matched, owner, false);
      const saved = await citizenRepo.save(matched);
      return saved.id;
    }

    const created = citizenRepo.create({});
    applyPartialFields(created, owner, true);
    return runWithUniqueSavepoint(
      manager,
      async () => {
        const saved = await citizenRepo.save(created);
        return saved.id;
      },
      async () => {
        const raced =
          (cleanPinfl ? await citizenRepo.findOne({ where: { pinfl: cleanPinfl } }) : null) ||
          (cleanPassport
            ? await citizenRepo.findOne({ where: { passport: cleanPassport } })
            : null);
        if (raced) return raced.id;
        throw new ConflictException(
          'Ushbu pasport yoki JShShIR (PINFL) bazada boshqa fuqaroga tegishli',
        );
      },
    );
  }

  async attachCardPhoneAndOwner(
    manager: EntityManager,
    cardId: string,
    params: {
      phoneNumber?: string | null;
      linkType?: string | null;
      ownerCitizenId?: string | null;
      owner?: Record<string, unknown> | null;
      detachOwner?: boolean;
    },
  ): Promise<void> {
    const cleanPhone = params.phoneNumber ? normalizePhoneDigits(params.phoneNumber) : '';
    if (cleanPhone.length < 7) return;

    const phoneRepo = manager.getRepository(PhoneEntity);
    const cardPhoneRepo = manager.getRepository(CardPhone);
    if (!phoneRepo || !cardPhoneRepo) return;

    // 1. Yagona phones master jadvalidan topish yoki 1 marta yaratish (AGENTS.md 1.A)
    let phone = await phoneRepo.findOne({ where: { phone_number: cleanPhone } });
    if (!phone) {
      phone = await runWithUniqueSavepoint(
        manager,
        () => phoneRepo.save(phoneRepo.create({ phone_number: cleanPhone })),
        () => phoneRepo.findOne({ where: { phone_number: cleanPhone } }),
      );
    }
    if (!phone) return;
    const recordPhones = await trackCardPhones(manager, cardId);

    // 2. Telefon egasini (phones.citizen_id) biriktirish / yangilash
    if (params.detachOwner) {
      if (phone.citizen_id !== null) {
        phone.citizen_id = null;
        delete (phone as unknown as Record<string, unknown>).citizen;
        await phoneRepo.save(phone);
      }
    } else if (params.ownerCitizenId || this.hasInlineOwnerValues(params.owner)) {
      const targetPhoneOwnerId = params.ownerCitizenId || phone.citizen_id || null;
      const resolvedPhoneOwnerId = await this.resolveOrUpsertCardOwnerCitizen(
        manager,
        targetPhoneOwnerId,
        params.owner,
      );
      if (resolvedPhoneOwnerId && resolvedPhoneOwnerId !== phone.citizen_id) {
        phone.citizen_id = resolvedPhoneOwnerId;
        delete (phone as unknown as Record<string, unknown>).citizen;
        await phoneRepo.save(phone);
      }
    }

    // 3. card_phones ulanishini saqlash va yagona active raqam qoidasini ta'minlash
    const allowedLinkTypes: CardPhoneLinkType[] = [
      'SMS_INFORMING',
      'MOBILE_BANKING',
      'CONTACT',
      'OTHER',
    ];
    const resolvedLinkType: CardPhoneLinkType =
      typeof params.linkType === 'string' &&
      allowedLinkTypes.includes(params.linkType as CardPhoneLinkType)
        ? (params.linkType as CardPhoneLinkType)
        : 'SMS_INFORMING';

    const existingLinks =
      typeof cardPhoneRepo.find === 'function'
        ? await cardPhoneRepo.find({ where: { card_id: cardId } })
        : [];
    const existingForPhone = existingLinks.find((cp) => cp.phone_id === phone.id);

    const activeOthers = existingLinks.filter(
      (cp) => cp.is_active && cp.id !== existingForPhone?.id,
    );
    if (activeOthers.length > 0) {
      for (const other of activeOthers) {
        other.is_active = false;
      }
      await cardPhoneRepo.save(activeOthers);
    }

    if (existingForPhone) {
      let dirty = false;
      if (!existingForPhone.is_active) {
        existingForPhone.is_active = true;
        dirty = true;
      }
      if (params.linkType && existingForPhone.link_type !== resolvedLinkType) {
        existingForPhone.link_type = resolvedLinkType;
        dirty = true;
      }
      if (dirty) {
        await cardPhoneRepo.save(existingForPhone);
      }
    } else {
      await runWithUniqueSavepoint(
        manager,
        async () => {
          await cardPhoneRepo.save(
            cardPhoneRepo.create({
              card_id: cardId,
              phone_id: phone.id,
              is_active: true,
              link_type: resolvedLinkType,
            }),
          );
        },
        () => Promise.resolve(),
      );
    }
    await recordPhones();
  }

  async applyExplicitCardOwnerAndPhone(
    manager: EntityManager,
    cardRepo: Repository<Card>,
    cardId: string,
    params: {
      ownerCitizenId?: string | null;
      owner?: Record<string, unknown> | null;
      detachOwner?: boolean;
      phoneNumber?: string | null;
      phoneLinkType?: string | null;
      phoneOwnerCitizenId?: string | null;
      phoneOwner?: Record<string, unknown> | null;
      phoneDetachOwner?: boolean;
    },
  ): Promise<void> {
    const hasExplicitOwnerIntent = Boolean(
      params.detachOwner || params.ownerCitizenId || this.hasInlineOwnerValues(params.owner),
    );
    if (hasExplicitOwnerIntent) {
      const card = await cardRepo.findOne({ where: { id: cardId } });
      if (card) {
        let dirty = false;
        if (params.detachOwner) {
          if (card.citizen_id !== null) {
            card.citizen_id = null;
            delete (card as unknown as Record<string, unknown>).citizen;
            dirty = true;
          }
        } else {
          const targetOwnerId = params.ownerCitizenId || card.citizen_id || null;
          const resolvedOwnerId = await this.resolveOrUpsertCardOwnerCitizen(
            manager,
            targetOwnerId,
            params.owner,
          );
          if (resolvedOwnerId && resolvedOwnerId !== card.citizen_id) {
            card.citizen_id = resolvedOwnerId;
            delete (card as unknown as Record<string, unknown>).citizen;
            dirty = true;
          }
          const ownerFullName =
            typeof params.owner?.full_name === 'string' && params.owner.full_name.trim()
              ? formatUzbekName(params.owner.full_name)
              : null;
          if (ownerFullName && !card.full_name) {
            card.full_name = ownerFullName;
            dirty = true;
          }
        }
        if (dirty) {
          await cardRepo.save(card);
        }
      }
    }

    if (params.phoneNumber && normalizePhoneDigits(params.phoneNumber).length >= 7) {
      await this.attachCardPhoneAndOwner(manager, cardId, {
        phoneNumber: params.phoneNumber,
        linkType: params.phoneLinkType,
        ownerCitizenId: params.phoneOwnerCitizenId,
        owner: params.phoneOwner,
        detachOwner: params.phoneDetachOwner,
      });
    }
  }

  async resolveOrUpsertTransferCardId(
    manager: EntityManager,
    cardRepo: Repository<Card>,
    bankRepo: Repository<Bank>,
    params: {
      cardId?: string | null;
      cardNumber?: string | null;
      cardExpire?: string | null;
      fullName?: string | null;
      bankId?: string | null;
      bankName?: string | null;
      ownerCitizenId?: string | null;
      owner?: Record<string, unknown> | null;
      detachOwner?: boolean;
      phoneNumber?: string | null;
      phoneLinkType?: string | null;
      phoneOwnerCitizenId?: string | null;
      phoneOwner?: Record<string, unknown> | null;
      phoneDetachOwner?: boolean;
    },
  ): Promise<string | null> {
    let resolvedCardId = params.cardId?.trim() ? params.cardId.trim() : null;
    const formattedName = params.fullName?.trim() ? formatUzbekName(params.fullName) : null;

    let resolvedBankId = params.bankId?.trim() ? params.bankId.trim() : null;
    if (!resolvedBankId && params.bankName?.trim()) {
      resolvedBankId = await this.findOrCreateBankId(bankRepo, params.bankName);
    }

    if (!resolvedCardId && params.cardNumber) {
      const cardInput = classifyCardInput(params.cardNumber);
      if (cardInput.kind === 'invalid') {
        throw new BadRequestException(CARD_NUMBER_16_MESSAGE);
      }
      if (cardInput.kind === 'masked') {
        const maskedCard = await this.createOrReuseMaskedCard(cardRepo, cardInput.masked!, {
          expire_date: params.cardExpire || null,
          full_name: formattedName,
          bank_id: resolvedBankId,
        });
        resolvedCardId = maskedCard.id;
      }
      const cleanedNumber = cardInput.kind === 'full' ? (cardInput.cardNumber ?? null) : null;
      if (cleanedNumber) {
        let existing = await cardRepo.findOne({ where: { card_number: cleanedNumber } });
        if (!existing) {
          existing = await insertOrRecoverUnique(
            manager,
            () =>
              cardRepo.save(
                cardRepo.create({
                  card_number: cleanedNumber,
                  expire_date: params.cardExpire || null,
                  full_name: formattedName,
                  bank_id: resolvedBankId,
                }),
              ),
            () => cardRepo.findOne({ where: { card_number: cleanedNumber } }),
          );
        } else {
          let dirty = false;
          if (formattedName && !existing.full_name) {
            existing.full_name = formattedName;
            dirty = true;
          }
          if (resolvedBankId && !existing.bank_id) {
            existing.bank_id = resolvedBankId;
            dirty = true;
          }
          if (dirty) {
            await cardRepo.save(existing);
          }
        }
        resolvedCardId = existing.id;
      }
    } else if (resolvedCardId && (formattedName || resolvedBankId)) {
      const existing = await cardRepo.findOne({ where: { id: resolvedCardId } });
      if (existing) {
        let dirty = false;
        if (formattedName && !existing.full_name) {
          existing.full_name = formattedName;
          dirty = true;
        }
        if (resolvedBankId && !existing.bank_id) {
          existing.bank_id = resolvedBankId;
          dirty = true;
        }
        if (dirty) {
          await cardRepo.save(existing);
        }
      }
    }

    if (resolvedCardId) {
      await this.applyExplicitCardOwnerAndPhone(manager, cardRepo, resolvedCardId, params);
    }

    return resolvedCardId;
  }
}

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { recordFieldChange } from '../audit/audit-change.helper';
import { InjectRepository } from '@nestjs/typeorm';
import { type EntityManager, ILike, In, Repository } from 'typeorm';

import {
  insertOrRecoverUnique,
  runWithUniqueSavepoint,
} from '../../common/database/pg-savepoint.util';
import { ApplicationDamageType } from '../../common/enums/damage-type.enum';
import { TransferCustomFieldType } from '../../common/enums/transfer-custom-field-type.enum';
import { TransferDestinationType } from '../../common/enums/transfer-destination-type.enum';
import {
  isSameNameIgnoringOrder,
  pickNameBirthMatch,
  splitNormalizedNameTokens,
  sqlDualScriptTokensLike,
} from '../../common/utils/dual-script-search.util';
import { formatTitleCase, formatUzbekName } from '../../common/utils/name-formatter.util';
import {
  CARD_NUMBER_16_MESSAGE,
  type CardInputClassification,
  classifyCardInput,
  escapeLikePattern,
  getApostropheVariants,
  isPgUniqueViolation,
  normalizeApostrophes,
  normalizeCardNumber,
  normalizeCitizenFullName,
  normalizePassport,
  normalizePinfl,
  normalizeUzPhone,
  validateCitizenIdentifiers,
} from '../../common/utils/normalization.util';
import { normalizeTerminalMerchantCode } from '../../common/utils/terminal-merchant-code.util';
import { cyrillicToLatinNormalized } from '../../common/utils/uzbek-latin.util';
import { DigitalIdentifierEntity } from '../intelligence/entities/digital-identifier.entity';
import { PhoneEntity } from '../intelligence/entities/phone.entity';
import {
  getIdentifierTypeLabel,
  normalizeIdentifierValue,
  normalizePhoneDigits,
  resolveCanonicalChannelIdentifierType,
} from '../intelligence/utils/identifier-normalizer.util';
import { Application } from './application.entity';
import { Citizen } from './citizens/citizen.entity';
import { Crime } from './crimes/crime.entity';
import { ApplicationCustomField } from './custom-fields/application-custom-field.entity';
import { ApplicationDamage } from './damages/application-damage.entity';
import { District } from './districts/district.entity';
import type { CreateApplicationDto } from './dto/create-application.dto';
import type { UpdateApplicationDto } from './dto/update-application.dto';
import { Neighborhood } from './neighborhoods/neighborhood.entity';
import { ApplicationStatus as ApplicationStatusEntity } from './statuses/application-status.entity';
import { Bank } from './transfers/banks/bank.entity';
import { Card } from './transfers/cards/card.entity';
import { CardPhone, type CardPhoneLinkType } from './transfers/cards/card-phone.entity';
import { TransferCustomField } from './transfers/custom-fields/transfer-custom-field.entity';
import { Merchant } from './transfers/merchants/merchant.entity';
import { PaymentProvider } from './transfers/payment_providers/payment_provider.entity';
import { PaymentTerminal } from './transfers/terminals/payment-terminal.entity';
import { Transfer } from './transfers/transfer.entity';
import { WorkplacesService } from './workplaces/workplaces.service';

export interface ResolvedApplicationModels {
  citizen_id?: string | null;
  district_id?: string | null;
  crime_id?: string | null;
  crime_method_id?: string | null;
  card_id?: string | null;
  transfer_id?: string | null;
  status_id?: string | null;
  status?: string | null;
  source_id?: string | null;
  rejection_reason_id?: string | null;
  workplace_id?: string | null;
  work_position?: string | null;
}

@Injectable()
export class ApplicationsResolverService {
  constructor(
    @InjectRepository(Application)
    private readonly applicationRepo: Repository<Application>,
    private readonly workplacesService: WorkplacesService,
  ) {}

  private parseTransferAmount(raw: unknown): number | null {
    if (raw === null || raw === undefined || raw === '') return null;
    if (typeof raw === 'number') {
      return Number.isFinite(raw) && raw > 0 ? raw : null;
    }
    if (typeof raw !== 'string') return null;
    const cleaned = raw.replace(/[\s\u00A0\u202F,]/g, '').replace(/[^\d.-]/g, '');
    if (!cleaned) return null;
    const num = Number(cleaned);
    return Number.isFinite(num) && num > 0 ? num : null;
  }

  async syncEntityTransfersAndDamages(
    manager: EntityManager,
    owner: { criminalCaseId?: string; detectedCrimeId?: string },
    payload: {
      transfers?: Array<Record<string, unknown>>;
      damages?: Array<Record<string, unknown>>;
    },
  ): Promise<void> {
    const ownerWhere = owner.criminalCaseId
      ? { criminal_case_id: owner.criminalCaseId }
      : owner.detectedCrimeId
        ? { detected_crime_id: owner.detectedCrimeId }
        : null;
    if (!ownerWhere) return;

    if (payload.transfers !== undefined) {
      const transferRepo = manager.getRepository(Transfer);
      const existingTransfers = await transferRepo.find({
        where: ownerWhere,
        select: { id: true },
      });
      const existingIds = existingTransfers.map((t) => t.id);
      const keptIds: string[] = [];
      const clientKeyToTransferId = new Map<string, string>();
      const pendingParentLinks: Array<{ transferId: string; parentClientKey: string }> = [];

      for (const rawTr of payload.transfers) {
        if (!rawTr || typeof rawTr !== 'object') continue;
        const tData = rawTr;
        const explicitId =
          typeof tData.transfer_id === 'string' && tData.transfer_id.trim()
            ? tData.transfer_id.trim()
            : typeof tData.id === 'string' && tData.id.trim()
              ? tData.id.trim()
              : null;
        const clientKey =
          typeof tData.client_key === 'string' && tData.client_key.trim()
            ? tData.client_key.trim()
            : null;
        const parentClientKey =
          typeof tData.parent_client_key === 'string' && tData.parent_client_key.trim()
            ? tData.parent_client_key.trim()
            : null;
        const explicitParentId =
          typeof tData.parent_transfer_id === 'string' && tData.parent_transfer_id.trim()
            ? tData.parent_transfer_id.trim()
            : null;
        const resolvedByClientKey = parentClientKey
          ? (clientKeyToTransferId.get(parentClientKey) ?? null)
          : null;

        const savedId = await this.upsertTransferFromInlineData(manager, tData, {
          existingTransferId: explicitId,
          senderCardId: null,
          applicationId: null,
          criminalCaseId: owner.criminalCaseId ?? null,
          detectedCrimeId: owner.detectedCrimeId ?? null,
          defaultCustomFieldType: TransferCustomFieldType.TEXT,
          parentTransferId: resolvedByClientKey || explicitParentId || null,
        });

        if (savedId) {
          keptIds.push(savedId);
          if (clientKey) {
            clientKeyToTransferId.set(clientKey, savedId);
          }
          if (parentClientKey && !resolvedByClientKey) {
            pendingParentLinks.push({ transferId: savedId, parentClientKey });
          }
        }
      }

      for (const link of pendingParentLinks) {
        const resolvedParentId = clientKeyToTransferId.get(link.parentClientKey);
        if (resolvedParentId && resolvedParentId !== link.transferId) {
          await transferRepo.update(link.transferId, { parent_transfer_id: resolvedParentId });
        }
      }

      const removedIds = existingIds.filter((id) => !keptIds.includes(id));
      if (removedIds.length > 0) {
        await transferRepo.update(
          { id: In(removedIds) },
          ownerWhere.criminal_case_id ? { criminal_case_id: null } : { detected_crime_id: null },
        );
      }
    }

    if (payload.damages !== undefined) {
      const damageRepo = manager.getRepository(ApplicationDamage);
      const bankRepo = manager.getRepository(Bank);
      const providerRepo = manager.getRepository(PaymentProvider);

      await damageRepo.delete(ownerWhere);

      const entities: ApplicationDamage[] = [];
      for (const d of payload.damages) {
        if (!d || typeof d !== 'object') continue;
        const parsedAmount = this.parseTransferAmount(d.amount);
        if (parsedAmount === null || parsedAmount <= 0) continue;

        const orgName =
          typeof d.organization_name === 'string' && d.organization_name.trim()
            ? d.organization_name.trim()
            : null;
        const rawDamageType =
          typeof d.damage_type === 'string' &&
          Object.values(ApplicationDamageType).includes(d.damage_type as ApplicationDamageType)
            ? (d.damage_type as ApplicationDamageType)
            : ApplicationDamageType.ONLINE_CREDIT;

        let bankId: string | null = null;
        let providerId: string | null = null;
        if (orgName) {
          const isBank = rawDamageType === ApplicationDamageType.ONLINE_CREDIT;
          if (isBank) {
            bankId = await this.resolveOrCreateBankId(bankRepo, orgName);
          } else {
            providerId = await this.findOrCreatePaymentProviderId(providerRepo, orgName);
          }
        }

        entities.push(
          damageRepo.create({
            application_id: null,
            criminal_case_id: owner.criminalCaseId ?? null,
            detected_crime_id: owner.detectedCrimeId ?? null,
            damage_type: rawDamageType,
            organization_name: orgName,
            bank_id: bankId,
            payment_provider_id: providerId,
            amount: parsedAmount,
            currency:
              typeof d.currency === 'string' && d.currency.trim()
                ? d.currency.trim().toUpperCase()
                : 'UZS',
            contract_number:
              typeof d.contract_number === 'string' && d.contract_number.trim()
                ? d.contract_number.trim()
                : null,
            damage_date:
              typeof d.damage_date === 'string' && d.damage_date.trim()
                ? d.damage_date.trim()
                : null,
            description:
              typeof d.description === 'string' && d.description.trim()
                ? d.description.trim()
                : null,
            recipient_info:
              typeof d.recipient_info === 'string' && d.recipient_info.trim()
                ? d.recipient_info.trim()
                : null,
          }),
        );
      }
      if (entities.length > 0) {
        await damageRepo.save(entities);
      }
    }
  }

  private async resolveOrCreateBankId(
    bankRepo: Repository<Bank>,
    name: string,
  ): Promise<string | null> {
    const clean = name.trim();
    if (!clean) return null;
    const existing = await bankRepo.findOne({ where: { name: ILike(escapeLikePattern(clean)) } });
    if (existing) return existing.id;
    try {
      const saved = await bankRepo.save(bankRepo.create({ name: clean }));
      return saved.id;
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        const raced = await bankRepo.findOne({ where: { name: ILike(escapeLikePattern(clean)) } });
        return raced?.id || null;
      }
      throw err;
    }
  }

  private async lookupExistingDistrictId(
    districtRepo: Repository<District>,
    rawName?: string | null,
  ): Promise<string | null> {
    const clean = rawName ? normalizeApostrophes(cyrillicToLatinNormalized(rawName)).trim() : '';
    if (!clean) return null;
    const variants = getApostropheVariants(clean);
    const existing = await districtRepo.findOne({
      where: variants.map((v) => ({ name: ILike(escapeLikePattern(v)) })),
    });
    return existing?.id || null;
  }

  private async findOrCreateNeighborhoodId(
    neighborhoodRepo: Repository<Neighborhood>,
    districtId: string,
    rawName?: string | null,
  ): Promise<string | null> {
    const clean = rawName
      ? formatTitleCase(normalizeApostrophes(cyrillicToLatinNormalized(rawName)).trim())
      : '';
    if (!clean) return null;
    const variants = getApostropheVariants(clean);
    const findExisting = () =>
      neighborhoodRepo.findOne({
        where: variants.map((v) => ({
          district_id: districtId,
          name: ILike(escapeLikePattern(v)),
        })),
      });
    let m = await findExisting();
    if (!m) {
      m = await insertOrRecoverUnique(
        neighborhoodRepo,
        () =>
          neighborhoodRepo.save(neighborhoodRepo.create({ name: clean, district_id: districtId })),
        findExisting,
      );
    }
    return m.id;
  }

  private async findOrCreateBankId(
    bankRepo: Repository<Bank>,
    rawName?: string | null,
    mfo?: string | null,
  ): Promise<string | null> {
    const clean = rawName
      ? formatTitleCase(normalizeApostrophes(cyrillicToLatinNormalized(rawName)).trim())
      : '';
    if (!clean) return null;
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

  private async findOrCreatePaymentProviderId(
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
  private async findOrCreateCodeEntityId<T extends PaymentTerminal | Merchant>(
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

  private async findOrCreateCrimeId(
    crimeRepo: Repository<Crime>,
    rawArticle?: string | null,
    rawTitle?: string | null,
    category?: string | null,
    description?: string | null,
  ): Promise<string | null> {
    const cleanArt = rawArticle
      ? formatTitleCase(normalizeApostrophes(cyrillicToLatinNormalized(rawArticle)).trim())
      : '';
    if (!cleanArt) return null;
    const variants = getApostropheVariants(cleanArt);
    const findExisting = () =>
      crimeRepo.findOne({
        where: [
          ...variants.map((v) => ({
            article: ILike(escapeLikePattern(v)),
            scope: 'APPLICATION' as const,
          })),
          ...variants.map((v) => ({
            title: ILike(escapeLikePattern(v)),
            scope: 'APPLICATION' as const,
          })),
        ],
      });
    let cr = await findExisting();
    if (!cr) {
      cr = await insertOrRecoverUnique(
        crimeRepo,
        () =>
          crimeRepo.save(
            crimeRepo.create({
              article: cleanArt,
              title: rawTitle?.trim()
                ? formatTitleCase(normalizeApostrophes(cyrillicToLatinNormalized(rawTitle)).trim())
                : cleanArt,
              category: category || null,
              description: description || null,
              scope: 'APPLICATION',
            }),
          ),
        findExisting,
      );
    }
    return cr.id;
  }

  private async isCardFlaggedAsFraud(manager: EntityManager, cardId: string): Promise<boolean> {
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

  /**
   * Faqat YANGI/o'zgargan qiymatlar tekshiriladi: bazada allaqachon mavjud (eski) pasport/JSHSHIR
   * qayta saqlashda rad etilmaydi.
   */
  private async assertCitizenInputValid(
    citizenRepo: Repository<Citizen>,
    data: Record<string, unknown>,
    stored?: Citizen | null,
  ): Promise<void> {
    const first = validateCitizenIdentifiers(data, stored);
    if (!first) return;
    const pass = normalizePassport(typeof data.passport === 'string' ? data.passport : null);
    const pinfl = normalizePinfl(typeof data.pinfl === 'string' ? data.pinfl : null);
    const known =
      (pass ? await citizenRepo.findOne({ where: { passport: pass } }) : null) ||
      (pinfl ? await citizenRepo.findOne({ where: { pinfl } }) : null);
    const error = validateCitizenIdentifiers(data, known);
    if (error) throw new BadRequestException(error);
  }

  private async createOrReuseMaskedCard(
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

  private async findCitizenMatchingPhoneAndName(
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

  private async assertNoCitizenIdentifierCollision(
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

  private asRecord(raw: unknown): Record<string, unknown> | null {
    return raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : null;
  }

  private hasInlineOwnerValues(owner: Record<string, unknown> | null | undefined): boolean {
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

  private async resolveOrUpsertCardOwnerCitizen(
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

  private async attachCardPhoneAndOwner(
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
  }

  private async applyExplicitCardOwnerAndPhone(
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

  private async resolveOrUpsertTransferCardId(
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

  private buildDuplicateTransactionIdMessage(
    transactionId: string | null,
    isSameApplication = false,
  ): string {
    if (transactionId && isSameApplication) {
      return `«${transactionId}» tranzaksiya ID ushbu arizaning boshqa o‘tkazmasida takrorlangan. Har bir o‘tkazma uchun unikal tranzaksiya ID kiriting yoki bo‘sh qoldiring.`;
    }
    if (transactionId) {
      return `«${transactionId}» tranzaksiya ID bilan o‘tkazma bazada allaqachon mavjud. Iltimos, tranzaksiya ID ni tekshiring yoki bo‘sh qoldiring.`;
    }
    return "Ushbu tranzaksiya ID (transaction_id) bilan o'tkazma allaqachon mavjud";
  }

  private async assertUniqueTransferTransactionId(
    manager: EntityManager,
    transferRepo: Repository<Transfer>,
    transactionId: string | null,
    opts: {
      excludeTransferId?: string | null;
      applicationId?: string | null;
      allowedPrimaryTransferId?: string | null;
    },
  ): Promise<void> {
    if (!transactionId) return;

    const existing = await transferRepo.findOne({
      where: { transaction_id: transactionId },
      select: { id: true, application_id: true, transaction_id: true },
    });
    if (!existing || (opts.excludeTransferId && existing.id === opts.excludeTransferId)) {
      return;
    }

    const isSameApplication = Boolean(
      (opts.applicationId && existing.application_id === opts.applicationId) ||
      (opts.allowedPrimaryTransferId && existing.id === opts.allowedPrimaryTransferId),
    );
    if (isSameApplication) {
      throw new ConflictException(this.buildDuplicateTransactionIdMessage(transactionId, true));
    }

    // Agar ushbu transaction_id faqat arxivlangan (soft-deleted) arizaga tegishli bo'lsa
    // va birorta faol ariza unga murojaat qilmasa, uni bo'shatamiz
    if (existing.application_id) {
      const appRepo = manager.getRepository(Application);
      const ownerApp = await appRepo.findOne({
        where: { id: existing.application_id },
        select: { id: true, is_deleted: true },
      });
      if (ownerApp?.is_deleted) {
        const customFieldRepo = manager.getRepository(ApplicationCustomField);
        const hasActiveAppRef =
          typeof appRepo.count === 'function'
            ? (await appRepo.count({ where: { transfer_id: existing.id, is_deleted: false } })) > 0
            : false;
        let hasActiveFieldRef = false;
        if (!hasActiveAppRef && typeof customFieldRepo.createQueryBuilder === 'function') {
          const activeFieldCount = await customFieldRepo
            .createQueryBuilder('cf')
            .innerJoin('applications', 'a', 'a.id = cf.application_id AND a.is_deleted = false')
            .where('cf.transfer_id = :tid', { tid: existing.id })
            .getCount();
          hasActiveFieldRef = activeFieldCount > 0;
        }
        if (!hasActiveAppRef && !hasActiveFieldRef) {
          await transferRepo.update(existing.id, { transaction_id: null });
          return;
        }
      }
    }

    throw new ConflictException(this.buildDuplicateTransactionIdMessage(transactionId, false));
  }

  private async upsertTransferFromInlineData(
    manager: EntityManager,
    tData: Record<string, unknown>,
    opts: {
      existingTransferId: string | null;
      allowedPrimaryTransferId?: string | null;
      senderCardId: string | null;
      applicationId: string | null;
      criminalCaseId?: string | null;
      detectedCrimeId?: string | null;
      defaultCustomFieldType: TransferCustomFieldType;
      parentTransferId?: string | null;
    },
  ): Promise<string | null> {
    const cardRepo = manager.getRepository(Card);
    const transferRepo = manager.getRepository(Transfer);
    const bankRepo = manager.getRepository(Bank);
    const paymentProviderRepo = manager.getRepository(PaymentProvider);
    const transferCustomFieldRepo = manager.getRepository(TransferCustomField);

    const parsedAmount = this.parseTransferAmount(tData.amount);
    const currency =
      typeof tData.currency === 'string' && tData.currency.trim()
        ? tData.currency.trim().toUpperCase()
        : 'UZS';
    const transferDate =
      typeof tData.transfer_date === 'string' && tData.transfer_date.trim()
        ? tData.transfer_date.trim()
        : null;
    const transferTime =
      typeof tData.transfer_time === 'string' && tData.transfer_time.trim()
        ? tData.transfer_time.trim()
        : null;
    const transactionId =
      typeof tData.transaction_id === 'string' && tData.transaction_id.trim()
        ? tData.transaction_id.trim()
        : null;
    // Terminal / merchant kodlari master jadvallarga (payment_terminals, merchants) bog'lanadi
    const hasTerminalInput = tData.terminal_code !== undefined;
    const hasMerchantInput = tData.merchant_code !== undefined;
    const paymentTerminalId = hasTerminalInput
      ? await this.findOrCreateCodeEntityId(
          manager.getRepository(PaymentTerminal),
          typeof tData.terminal_code === 'string' ? tData.terminal_code : null,
        )
      : null;
    const merchantRefId = hasMerchantInput
      ? await this.findOrCreateCodeEntityId(
          manager.getRepository(Merchant),
          typeof tData.merchant_code === 'string' ? tData.merchant_code : null,
        )
      : null;

    let providerId =
      typeof tData.payment_provider_id === 'string' && tData.payment_provider_id.trim()
        ? tData.payment_provider_id.trim()
        : null;
    if (
      !providerId &&
      typeof tData.payment_provider_name === 'string' &&
      tData.payment_provider_name.trim()
    ) {
      providerId = await this.findOrCreatePaymentProviderId(
        paymentProviderRepo,
        tData.payment_provider_name,
      );
    }

    const isTransit = Boolean(tData.is_transit);
    const parentTransferId =
      opts.parentTransferId !== undefined
        ? opts.parentTransferId
        : typeof tData.parent_transfer_id === 'string' && tData.parent_transfer_id.trim()
          ? tData.parent_transfer_id.trim()
          : null;

    let receiverCardId = await this.resolveOrUpsertTransferCardId(manager, cardRepo, bankRepo, {
      cardId: typeof tData.receiver_card_id === 'string' ? tData.receiver_card_id : null,
      cardNumber:
        typeof tData.receiver_card_number === 'string' ? tData.receiver_card_number : null,
      cardExpire:
        typeof tData.receiver_card_expire === 'string' ? tData.receiver_card_expire : null,
      fullName:
        typeof tData.receiver_card_full_name === 'string'
          ? tData.receiver_card_full_name
          : typeof tData.receiver_full_name === 'string'
            ? tData.receiver_full_name
            : null,
      bankId: typeof tData.receiver_bank_id === 'string' ? tData.receiver_bank_id : null,
      bankName: typeof tData.receiver_bank_name === 'string' ? tData.receiver_bank_name : null,
      ownerCitizenId:
        typeof tData.receiver_owner_citizen_id === 'string'
          ? tData.receiver_owner_citizen_id
          : null,
      owner: this.asRecord(tData.receiver_owner),
      detachOwner: Boolean(tData.receiver_detach_owner),
      phoneNumber:
        typeof tData.receiver_phone_number === 'string' ? tData.receiver_phone_number : null,
      phoneLinkType:
        typeof tData.receiver_phone_link_type === 'string' ? tData.receiver_phone_link_type : null,
      phoneOwnerCitizenId:
        typeof tData.receiver_phone_owner_citizen_id === 'string'
          ? tData.receiver_phone_owner_citizen_id
          : null,
      phoneOwner: this.asRecord(tData.receiver_phone_owner),
      phoneDetachOwner: Boolean(tData.receiver_phone_detach_owner),
    });

    const effectiveSenderCardId =
      opts.senderCardId ||
      (await this.resolveOrUpsertTransferCardId(manager, cardRepo, bankRepo, {
        cardId: typeof tData.sender_card_id === 'string' ? tData.sender_card_id : null,
        cardNumber: typeof tData.sender_card_number === 'string' ? tData.sender_card_number : null,
        cardExpire: typeof tData.sender_card_expire === 'string' ? tData.sender_card_expire : null,
        fullName:
          typeof tData.sender_card_full_name === 'string'
            ? tData.sender_card_full_name
            : typeof tData.sender_full_name === 'string'
              ? tData.sender_full_name
              : null,
        bankId: typeof tData.sender_bank_id === 'string' ? tData.sender_bank_id : null,
        bankName: typeof tData.sender_bank_name === 'string' ? tData.sender_bank_name : null,
        ownerCitizenId:
          typeof tData.sender_owner_citizen_id === 'string' ? tData.sender_owner_citizen_id : null,
        owner: this.asRecord(tData.sender_owner),
        detachOwner: Boolean(tData.sender_detach_owner),
        phoneNumber:
          typeof tData.sender_phone_number === 'string' ? tData.sender_phone_number : null,
        phoneLinkType:
          typeof tData.sender_phone_link_type === 'string' ? tData.sender_phone_link_type : null,
        phoneOwnerCitizenId:
          typeof tData.sender_phone_owner_citizen_id === 'string'
            ? tData.sender_phone_owner_citizen_id
            : null,
        phoneOwner: this.asRecord(tData.sender_phone_owner),
        phoneDetachOwner: Boolean(tData.sender_phone_detach_owner),
      }));

    // Chiqish kanali (CARD, CRYPTO, PLATFORM, BANK_ACCOUNT, CASH) va raqamli qabul qiluvchi manzil
    const rawDestType =
      typeof tData.destination_type === 'string' && tData.destination_type.trim()
        ? (tData.destination_type.trim().toUpperCase() as TransferDestinationType)
        : TransferDestinationType.CARD;
    const destinationType: TransferDestinationType = Object.values(
      TransferDestinationType,
    ).includes(rawDestType)
      ? rawDestType
      : TransferDestinationType.CARD;
    const destPlatform =
      typeof tData.destination_platform === 'string' ? tData.destination_platform.trim() : '';
    const destValue =
      typeof tData.destination_value === 'string' ? tData.destination_value.trim() : '';
    const rawDestDetails =
      tData.destination_details && typeof tData.destination_details === 'object'
        ? (tData.destination_details as Record<string, unknown>)
        : {};
    const destinationDetails: Record<string, unknown> | null =
      destPlatform || destValue || Object.keys(rawDestDetails).length > 0
        ? {
            ...rawDestDetails,
            ...(destPlatform ? { platform: destPlatform } : {}),
            ...(destValue ? { value: destValue } : {}),
          }
        : null;
    let destinationLabel =
      typeof tData.destination_label === 'string' && tData.destination_label.trim()
        ? tData.destination_label.trim()
        : null;
    let receiverIdentifierId =
      typeof tData.receiver_identifier_id === 'string' && tData.receiver_identifier_id.trim()
        ? tData.receiver_identifier_id.trim()
        : null;

    if (destinationType !== TransferDestinationType.CARD) {
      receiverCardId = null;
      if (!destinationLabel) {
        if (destPlatform && destValue) destinationLabel = `${destPlatform}: ${destValue}`;
        else if (destValue) destinationLabel = destValue;
        else if (destPlatform) destinationLabel = destPlatform;
      }
      if (
        !receiverIdentifierId &&
        destValue.length >= 2 &&
        destinationType !== TransferDestinationType.CASH
      ) {
        const identRepo = manager.getRepository(DigitalIdentifierEntity);
        const identType = resolveCanonicalChannelIdentifierType(destinationType, destPlatform);
        const normalized = normalizeIdentifierValue(identType, destValue);
        if (normalized && normalized.length >= 2) {
          let ident = await identRepo.findOne({
            where: { type: identType, normalized_value: normalized },
          });
          if (!ident) {
            ident = await insertOrRecoverUnique(
              manager,
              () =>
                identRepo.save(
                  identRepo.create({
                    type: identType,
                    type_label:
                      destPlatform ||
                      getIdentifierTypeLabel(
                        identType,
                        destinationType === TransferDestinationType.CRYPTO
                          ? 'Kripto-hamyon / Birja'
                          : destinationType === TransferDestinationType.BANK_ACCOUNT
                            ? 'Bank hisob raqami'
                            : 'Onlayn tizim / Profil',
                      ),
                    raw_value: destValue,
                    normalized_value: normalized,
                  }),
                ),
              () =>
                identRepo.findOne({
                  where: { type: identType, normalized_value: normalized },
                }),
            );
          }
          receiverIdentifierId = ident.id;
        }
      }
    }

    if (effectiveSenderCardId && receiverCardId && effectiveSenderCardId === receiverCardId) {
      throw new BadRequestException(
        'Joʻnatuvchi va qabul qiluvchi plastik karta bir xil boʻlishi mumkin emas',
      );
    }

    if (parentTransferId) {
      if (opts.existingTransferId && parentTransferId === opts.existingTransferId) {
        throw new BadRequestException('O‘tkazma o‘ziga ota-o‘tkazma bo‘la olmaydi');
      }
      const parentRow = await transferRepo.findOne({
        where: { id: parentTransferId },
        select: { id: true, application_id: true },
      });
      if (!parentRow) {
        throw new BadRequestException('Tanlangan ota-o‘tkazma topilmadi');
      }
      const parentOwnedByCurrentApp =
        (opts.applicationId && parentRow.application_id === opts.applicationId) ||
        (opts.allowedPrimaryTransferId && parentRow.id === opts.allowedPrimaryTransferId) ||
        !parentRow.application_id;
      if (!parentOwnedByCurrentApp) {
        throw new ForbiddenException('Ota-o‘tkazma boshqa arizaga tegishli');
      }
    }

    const rawTransferFields = Array.isArray(tData.custom_fields)
      ? tData.custom_fields
      : Array.isArray(tData.transfer_custom_fields)
        ? tData.transfer_custom_fields
        : null;

    // Mavjud transfer bo'lsa (tahrirlash rejimida) — faqat shu arizaga tegishli bo'lsa yangilaymiz
    if (opts.existingTransferId) {
      const existingTransfer = await transferRepo.findOne({
        where: { id: opts.existingTransferId },
      });
      if (existingTransfer) {
        const isOwnedByCurrentApp =
          (opts.applicationId && existingTransfer.application_id === opts.applicationId) ||
          (opts.allowedPrimaryTransferId &&
            existingTransfer.id === opts.allowedPrimaryTransferId) ||
          (!opts.applicationId && !existingTransfer.application_id);
        if (!isOwnedByCurrentApp) {
          throw new ForbiddenException(
            'Boshqa arizaga tegishli o‘tkazmani o‘zgartirish mumkin emas',
          );
        }

        existingTransfer.amount = parsedAmount;
        existingTransfer.currency = currency;
        existingTransfer.payment_provider_id = providerId;
        existingTransfer.receiver_card_id = receiverCardId;
        existingTransfer.sender_card_id = effectiveSenderCardId;
        existingTransfer.transfer_date = transferDate;
        existingTransfer.transfer_time = transferTime;
        existingTransfer.destination_type = destinationType;
        existingTransfer.receiver_identifier_id =
          destinationType === TransferDestinationType.CARD ? null : receiverIdentifierId;
        existingTransfer.destination_label =
          destinationType === TransferDestinationType.CARD ? null : destinationLabel;
        existingTransfer.destination_details =
          destinationType === TransferDestinationType.CARD ? null : destinationDetails;
        existingTransfer.is_transit = isTransit;
        existingTransfer.parent_transfer_id = parentTransferId;
        if (tData.transaction_id !== undefined) {
          if (transactionId && transactionId !== existingTransfer.transaction_id) {
            await this.assertUniqueTransferTransactionId(manager, transferRepo, transactionId, {
              excludeTransferId: existingTransfer.id,
              applicationId: opts.applicationId,
              allowedPrimaryTransferId: opts.allowedPrimaryTransferId,
            });
          }
          existingTransfer.transaction_id = transactionId;
        }
        // Eager yuklangan relation obyekti FK ustunidan ustun turadi, shuning uchun ikkalasini ham yangilaymiz
        if (hasTerminalInput) {
          existingTransfer.payment_terminal_id = paymentTerminalId;
          existingTransfer.payment_terminal = paymentTerminalId
            ? ({ id: paymentTerminalId } as PaymentTerminal)
            : null;
        }
        if (hasMerchantInput) {
          existingTransfer.merchant_id = merchantRefId;
          existingTransfer.merchant = merchantRefId ? ({ id: merchantRefId } as Merchant) : null;
        }
        if (opts.applicationId && !existingTransfer.application_id) {
          existingTransfer.application_id = opts.applicationId;
        }
        if (opts.criminalCaseId && !existingTransfer.criminal_case_id) {
          existingTransfer.criminal_case_id = opts.criminalCaseId;
        }
        if (opts.detectedCrimeId && !existingTransfer.detected_crime_id) {
          existingTransfer.detected_crime_id = opts.detectedCrimeId;
        }
        try {
          await transferRepo.save(existingTransfer);
        } catch (err) {
          if (isPgUniqueViolation(err)) {
            throw new ConflictException(this.buildDuplicateTransactionIdMessage(transactionId));
          }
          throw err;
        }

        if (rawTransferFields && rawTransferFields.length > 0) {
          if (typeof transferCustomFieldRepo.delete === 'function') {
            await transferCustomFieldRepo.delete({ transfer_id: existingTransfer.id });
          }
          const tFields = rawTransferFields.map((tf: Record<string, unknown>, idx: number) =>
            transferCustomFieldRepo.create({
              transfer_id: existingTransfer.id,
              label: typeof tf.label === 'string' ? tf.label : 'Qo‘shimcha ma‘lumot',
              key: typeof tf.key === 'string' ? tf.key : `field_${idx}`,
              type: (typeof tf.type === 'string'
                ? tf.type
                : opts.defaultCustomFieldType) as TransferCustomFieldType,
              value: tf.value ?? null,
              card_id: typeof tf.card_id === 'string' ? tf.card_id : null,
              citizen_id: typeof tf.citizen_id === 'string' ? tf.citizen_id : null,
              bank_id: typeof tf.bank_id === 'string' ? tf.bank_id : null,
              payment_provider_id:
                typeof tf.payment_provider_id === 'string' ? tf.payment_provider_id : null,
              order: idx,
            }),
          );
          await transferCustomFieldRepo.save(tFields);
        }

        return existingTransfer.id;
      }
    }

    const hasMeaningfulTransferData = Boolean(
      parsedAmount !== null ||
      receiverCardId ||
      receiverIdentifierId ||
      destinationLabel ||
      transferDate ||
      transferTime ||
      providerId ||
      transactionId ||
      effectiveSenderCardId,
    );
    if (!hasMeaningfulTransferData) {
      return null;
    }

    await this.assertUniqueTransferTransactionId(manager, transferRepo, transactionId, {
      applicationId: opts.applicationId,
      allowedPrimaryTransferId: opts.allowedPrimaryTransferId,
    });

    const createdTransfer = transferRepo.create({
      transaction_id: transactionId,
      payment_terminal_id: paymentTerminalId,
      merchant_id: merchantRefId,
      amount: parsedAmount,
      currency,
      payment_provider_id: providerId,
      receiver_card_id: receiverCardId,
      sender_card_id: effectiveSenderCardId,
      application_id: opts.applicationId,
      criminal_case_id: opts.criminalCaseId ?? null,
      detected_crime_id: opts.detectedCrimeId ?? null,
      transfer_date: transferDate,
      transfer_time: transferTime,
      destination_type: destinationType,
      receiver_identifier_id:
        destinationType === TransferDestinationType.CARD ? null : receiverIdentifierId,
      destination_label: destinationType === TransferDestinationType.CARD ? null : destinationLabel,
      destination_details:
        destinationType === TransferDestinationType.CARD ? null : destinationDetails,
      is_transit: isTransit,
      parent_transfer_id: parentTransferId,
    });
    let savedTransfer: Transfer;
    try {
      savedTransfer = await transferRepo.save(createdTransfer);
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new ConflictException(this.buildDuplicateTransactionIdMessage(transactionId));
      }
      throw err;
    }

    if (rawTransferFields && rawTransferFields.length > 0) {
      const tFields = rawTransferFields.map((tf: Record<string, unknown>, idx: number) =>
        transferCustomFieldRepo.create({
          transfer_id: savedTransfer.id,
          label: typeof tf.label === 'string' ? tf.label : 'Qo‘shimcha ma‘lumot',
          key: typeof tf.key === 'string' ? tf.key : `field_${idx}`,
          type: (typeof tf.type === 'string'
            ? tf.type
            : opts.defaultCustomFieldType) as TransferCustomFieldType,
          value: tf.value ?? null,
          card_id: typeof tf.card_id === 'string' ? tf.card_id : null,
          citizen_id: typeof tf.citizen_id === 'string' ? tf.citizen_id : null,
          bank_id: typeof tf.bank_id === 'string' ? tf.bank_id : null,
          payment_provider_id:
            typeof tf.payment_provider_id === 'string' ? tf.payment_provider_id : null,
          order: idx,
        }),
      );
      await transferCustomFieldRepo.save(tFields);
    }

    return savedTransfer.id;
  }

  async processCustomFields(
    fields: NonNullable<CreateApplicationDto['custom_fields']>,
    applicationId: string,
    manager: EntityManager = this.applicationRepo.manager,
    opts?: { primaryTransferId?: string | null },
  ): Promise<ApplicationCustomField[]> {
    const customFieldRepo = manager.getRepository(ApplicationCustomField);
    const citizenRepo = manager.getRepository(Citizen);
    const crimeRepo = manager.getRepository(Crime);
    const districtRepo = manager.getRepository(District);
    const neighborhoodRepo = manager.getRepository(Neighborhood);
    const cardRepo = manager.getRepository(Card);
    const bankRepo = manager.getRepository(Bank);

    const clientKeyToTransferId = new Map<string, string>();
    const pendingParentLinks: Array<{ transferId: string; parentClientKey: string }> = [];
    if (opts?.primaryTransferId) {
      clientKeyToTransferId.set('__primary__', opts.primaryTransferId);
    }

    const entities: ApplicationCustomField[] = [];

    for (const f of fields) {
      let citizenId = f.citizen_id || null;
      let cardId = f.card_id || null;
      let crimeId = f.crime_id || null;
      let districtId = f.district_id || null;
      let transferId = f.transfer_id || null;

      // 1. Yangi yoki mavjud Fuqaro (inline_citizen — yaratish va tahrirlashda ham saqlanadi)
      if (f.inline_citizen) {
        const cData = f.inline_citizen as Record<string, string | null | undefined>;
        await this.assertCitizenInputValid(
          citizenRepo,
          cData,
          f.citizen_id ? await citizenRepo.findOne({ where: { id: f.citizen_id } }) : null,
        );
        const pNum = normalizeUzPhone(cData.phone_number);
        const pass = normalizePassport(cData.passport);
        const pinfl = normalizePinfl(cData.pinfl);
        const rawFullName = normalizeCitizenFullName(cData);
        const fullName = rawFullName ? formatUzbekName(rawFullName) : null;
        const addr =
          typeof cData.address === 'string' && cData.address.trim() ? cData.address.trim() : null;

        // Tuman va Mahallani aniqlash (Unique Models — dublikat tuman avto-yaratilmaydi)
        let citDistrictId = cData.district_id || null;
        if (
          !citDistrictId &&
          typeof cData.district_name === 'string' &&
          cData.district_name.trim()
        ) {
          citDistrictId = await this.lookupExistingDistrictId(districtRepo, cData.district_name);
        }

        let citNeighborhoodId = cData.neighborhood_id || null;
        if (
          !citNeighborhoodId &&
          typeof cData.neighborhood_name === 'string' &&
          cData.neighborhood_name.trim() &&
          citDistrictId
        ) {
          citNeighborhoodId = await this.findOrCreateNeighborhoodId(
            neighborhoodRepo,
            citDistrictId,
            cData.neighborhood_name,
          );
        }

        if (citizenId) {
          // Mavjud qo'shimcha fuqaro tahrirlanayotgan bo'lsa — faqat mazmunli maydonlarni yangilaymiz va kolliziyani tekshiramiz
          const existingLinked = await citizenRepo.findOne({ where: { id: citizenId } });
          if (existingLinked) {
            await this.assertNoCitizenIdentifierCollision(
              citizenRepo,
              existingLinked.id,
              pass,
              pinfl,
            );
            if (
              (cData.full_name !== undefined ||
                cData.first_name !== undefined ||
                cData.last_name !== undefined ||
                cData.middle_name !== undefined) &&
              fullName
            ) {
              existingLinked.full_name = fullName;
            }
            if (pass) existingLinked.passport = pass;
            if (pinfl) existingLinked.pinfl = pinfl;
            if (pNum) existingLinked.phone_number = pNum;
            if (cData.address !== undefined && (addr || cData.address === null)) {
              existingLinked.address = addr;
            }
            if (cData.birth_date) {
              existingLinked.birth_date = cData.birth_date;
            } else if (cData.birth_date === null) {
              existingLinked.birth_date = null;
            }
            if (cData.gender) {
              existingLinked.gender = cData.gender as 'male' | 'female';
            } else if (cData.gender === null) {
              existingLinked.gender = null;
            }
            if (citDistrictId !== null || cData.district_id === null) {
              existingLinked.district_id = citDistrictId;
            }
            if (citNeighborhoodId !== null || cData.neighborhood_id === null) {
              existingLinked.neighborhood_id = citNeighborhoodId;
            }
            try {
              await citizenRepo.save(existingLinked);
            } catch (err) {
              if (isPgUniqueViolation(err)) {
                throw new ConflictException(
                  'Fuqaro identifikatori (pasport yoki JSHSHIR) boshqa profilga biriktirilgan',
                );
              }
              throw err;
            }
          }
        } else if (fullName || pass || pinfl || pNum || citDistrictId || citNeighborhoodId) {
          const byPassport = pass ? await citizenRepo.findOne({ where: { passport: pass } }) : null;
          const byPinfl = pinfl ? await citizenRepo.findOne({ where: { pinfl } }) : null;

          if (byPassport && byPinfl && byPassport.id !== byPinfl.id) {
            throw new ConflictException(
              'Kiritilgan pasport va JSHSHIR ikki xil fuqaroga tegishli — ma’lumotlarni tekshiring',
            );
          }
          if (byPassport && pinfl && byPassport.pinfl && byPassport.pinfl !== pinfl) {
            throw new ConflictException(
              `"${pass}" pasportli fuqaro bazada boshqa JSHSHIR bilan ro'yxatdan o'tgan`,
            );
          }
          if (byPinfl && pass && byPinfl.passport && byPinfl.passport !== pass) {
            throw new ConflictException(
              `"${pinfl}" JSHSHIRli fuqaro bazada boshqa pasport bilan ro'yxatdan o'tgan`,
            );
          }

          let existingCitizen: Citizen | null = byPassport || byPinfl;
          if (!existingCitizen && pNum && pNum.length >= 7) {
            existingCitizen = await this.findCitizenMatchingPhoneAndName(
              citizenRepo,
              pNum,
              fullName,
              pass,
              pinfl,
            );
          }
          // Faqat ism bo'yicha birlashtirish xavfli: ikkala tomonda tug'ilgan sana bo'lib,
          // teng bo'lgandagina avtomatik moslashtiramiz (bir nechta bir xil nomzod bo'lsa — eng eskisi).
          if (
            !existingCitizen &&
            fullName &&
            splitNormalizedNameTokens(fullName).length >= 3 &&
            cData.birth_date &&
            typeof citizenRepo.createQueryBuilder === 'function'
          ) {
            const nameCond = sqlDualScriptTokensLike('c.full_name', 'nameTok', fullName);
            if (nameCond) {
              const byNameQb = citizenRepo
                .createQueryBuilder('c')
                .where(nameCond.sql, nameCond.params)
                .andWhere('c.birth_date = :bDate', { bDate: cData.birth_date });
              if (citDistrictId) {
                byNameQb.andWhere('(c.district_id = :dId OR c.district_id IS NULL)', {
                  dId: citDistrictId,
                });
              }
              const nameCandidates = await byNameQb
                .orderBy('c.created_at', 'ASC')
                .take(20)
                .getMany();
              const matchedByName = pickNameBirthMatch(nameCandidates, fullName, {
                passport: pass,
                pinfl,
              });
              if (
                matchedByName &&
                (!pass || !matchedByName.passport || matchedByName.passport === pass) &&
                (!pinfl || !matchedByName.pinfl || matchedByName.pinfl === pinfl)
              ) {
                existingCitizen = matchedByName;
              }
            }
          }

          if (existingCitizen) {
            await this.assertNoCitizenIdentifierCollision(
              citizenRepo,
              existingCitizen.id,
              !existingCitizen.passport ? pass : null,
              !existingCitizen.pinfl ? pinfl : null,
            );
            // Faqat bo'sh maydonlarni to'ldiramiz, mavjud identifikatorlarni qayta yozmaymiz
            if (addr && !existingCitizen.address) existingCitizen.address = addr;
            if (fullName && !existingCitizen.full_name) existingCitizen.full_name = fullName;
            if (cData.birth_date && !existingCitizen.birth_date)
              existingCitizen.birth_date = cData.birth_date;
            if (cData.gender && !existingCitizen.gender)
              existingCitizen.gender = cData.gender as 'male' | 'female';
            if (citDistrictId && !existingCitizen.district_id)
              existingCitizen.district_id = citDistrictId;
            if (citNeighborhoodId && !existingCitizen.neighborhood_id)
              existingCitizen.neighborhood_id = citNeighborhoodId;
            if (pass && !existingCitizen.passport) existingCitizen.passport = pass;
            if (pinfl && !existingCitizen.pinfl) existingCitizen.pinfl = pinfl;
            if (pNum && !existingCitizen.phone_number) existingCitizen.phone_number = pNum;
            await citizenRepo.save(existingCitizen);
            citizenId = existingCitizen.id;
          } else {
            const createdCitizen = citizenRepo.create({
              full_name: fullName,
              passport: pass,
              pinfl: pinfl,
              phone_number: pNum,
              birth_date: cData.birth_date || null,
              gender: (cData.gender as 'male' | 'female') || null,
              address: addr,
              district_id: citDistrictId,
              neighborhood_id: citNeighborhoodId,
            });
            citizenId = await runWithUniqueSavepoint(
              manager,
              async () => {
                const savedCitizen = await citizenRepo.save(createdCitizen);
                return savedCitizen.id;
              },
              async () => {
                const raced =
                  (pass ? await citizenRepo.findOne({ where: { passport: pass } }) : null) ||
                  (pinfl ? await citizenRepo.findOne({ where: { pinfl } }) : null);
                if (
                  raced &&
                  (!pass || !raced.passport || raced.passport === pass) &&
                  (!pinfl || !raced.pinfl || raced.pinfl === pinfl)
                ) {
                  return raced.id;
                }
                throw new ConflictException(
                  'Fuqaro identifikatori (pasport yoki JSHSHIR) boshqa profilga biriktirilgan',
                );
              },
            );
          }
        }
      }

      // 2. Yangi yoki mavjud Karta (inline_card)
      if (f.inline_card) {
        const cdData = f.inline_card;
        const rawCardNum = typeof cdData.card_number === 'string' ? cdData.card_number : undefined;
        // Faqat yangi karta yaratilishi kerak bo'lganda tekshiriladi (card_id berilgan bo'lsa — eski qiymat)
        const cardInput: CardInputClassification = cardId
          ? { kind: 'empty' }
          : classifyCardInput(rawCardNum);
        if (cardInput.kind === 'invalid') {
          throw new BadRequestException(CARD_NUMBER_16_MESSAGE);
        }
        const cleaned = cardInput.kind === 'full' ? (cardInput.cardNumber ?? null) : null;
        let bankId = typeof cdData.bank_id === 'string' ? cdData.bank_id : null;
        const rawBankName = typeof cdData.bank_name === 'string' ? cdData.bank_name : undefined;
        const rawBankMfo = typeof cdData.bank_mfo === 'string' ? cdData.bank_mfo : undefined;
        if (!bankId && rawBankName) {
          bankId = await this.findOrCreateBankId(bankRepo, rawBankName, rawBankMfo);
        }
        const cardFullName =
          typeof cdData.full_name === 'string' && cdData.full_name.trim()
            ? formatUzbekName(cdData.full_name)
            : null;
        const rawExpire = typeof cdData.expire_date === 'string' ? cdData.expire_date : null;
        const rawCardCitizenId = typeof cdData.citizen_id === 'string' ? cdData.citizen_id : null;

        if (!cardId && cardInput.kind === 'masked') {
          cardId = (
            await this.createOrReuseMaskedCard(cardRepo, cardInput.masked!, {
              expire_date: rawExpire,
              full_name: cardFullName,
              bank_id: bankId,
              citizen_id: citizenId || rawCardCitizenId || null,
            })
          ).id;
        } else if (!cardId && cleaned) {
          let existingCard = await cardRepo.findOne({ where: { card_number: cleaned } });
          if (!existingCard) {
            existingCard = await insertOrRecoverUnique(
              manager,
              () =>
                cardRepo.save(
                  cardRepo.create({
                    card_number: cleaned,
                    expire_date: rawExpire,
                    full_name: cardFullName,
                    bank_id: bankId,
                    citizen_id: citizenId || rawCardCitizenId || null,
                  }),
                ),
              () => cardRepo.findOne({ where: { card_number: cleaned } }),
            );
          } else {
            let dirty = false;
            if (cardFullName && !existingCard.full_name) {
              existingCard.full_name = cardFullName;
              dirty = true;
            }
            if (bankId && !existingCard.bank_id) {
              existingCard.bank_id = bankId;
              dirty = true;
            }
            if (dirty) await cardRepo.save(existingCard);
          }
          cardId = existingCard.id;
        } else if (cardId && (cardFullName || bankId)) {
          const existingCard = await cardRepo.findOne({ where: { id: cardId } });
          if (existingCard) {
            let dirty = false;
            if (cardFullName && !existingCard.full_name) {
              existingCard.full_name = cardFullName;
              dirty = true;
            }
            if (bankId && !existingCard.bank_id) {
              existingCard.bank_id = bankId;
              dirty = true;
            }
            if (dirty) await cardRepo.save(existingCard);
          }
        }

        if (cardId) {
          await this.applyExplicitCardOwnerAndPhone(manager, cardRepo, cardId, {
            ownerCitizenId:
              typeof cdData.owner_citizen_id === 'string' ? cdData.owner_citizen_id : null,
            owner: this.asRecord(cdData.owner),
            detachOwner: Boolean(cdData.detach_owner),
            phoneNumber: typeof cdData.phone_number === 'string' ? cdData.phone_number : null,
            phoneLinkType:
              typeof cdData.phone_link_type === 'string' ? cdData.phone_link_type : null,
            phoneOwnerCitizenId:
              typeof cdData.phone_owner_citizen_id === 'string'
                ? cdData.phone_owner_citizen_id
                : null,
            phoneOwner: this.asRecord(cdData.phone_owner),
            phoneDetachOwner: Boolean(cdData.phone_detach_owner),
          });
        }
      }

      // 3. Yangi yoki mavjud Jinoyat Moddasi (inline_crime)
      if (f.inline_crime && !crimeId) {
        const crData = f.inline_crime as Record<string, string>;
        if (crData.article) {
          crimeId = await this.findOrCreateCrimeId(
            crimeRepo,
            crData.article,
            crData.title,
            crData.category,
            crData.description,
          );
        }
      }

      // 4. Mavjud Tuman (inline_district — dublikat tuman avto-yaratilmaydi)
      if (f.inline_district && !districtId) {
        const dData = f.inline_district as Record<string, string>;
        districtId = await this.lookupExistingDistrictId(districtRepo, dData.name);
      }

      // 5. Yangi yoki mavjud inline Transfer kiritilgan/tahrirlangan bo'lsa
      if (f.inline_transfer) {
        const inlineTr = f.inline_transfer;
        const parentClientKey =
          typeof inlineTr.parent_client_key === 'string' && inlineTr.parent_client_key.trim()
            ? inlineTr.parent_client_key.trim()
            : null;
        const explicitParentTransferId =
          typeof inlineTr.parent_transfer_id === 'string' && inlineTr.parent_transfer_id.trim()
            ? inlineTr.parent_transfer_id.trim()
            : null;
        const resolvedByClientKey = parentClientKey
          ? (clientKeyToTransferId.get(parentClientKey) ?? null)
          : null;
        const resolvedParentTransferId = resolvedByClientKey || explicitParentTransferId || null;

        transferId = await this.upsertTransferFromInlineData(manager, inlineTr, {
          existingTransferId: transferId,
          allowedPrimaryTransferId: opts?.primaryTransferId ?? null,
          senderCardId: cardId,
          applicationId,
          defaultCustomFieldType: TransferCustomFieldType.TEXT,
          parentTransferId: resolvedParentTransferId,
        });

        if (transferId && parentClientKey && !resolvedByClientKey) {
          pendingParentLinks.push({ transferId, parentClientKey });
        }
      }

      if (transferId && typeof f.client_key === 'string' && f.client_key.trim()) {
        clientKeyToTransferId.set(f.client_key.trim(), transferId);
      }

      entities.push(
        customFieldRepo.create({
          application_id: applicationId,
          label: f.label || null,
          key: f.key || null,
          entity_role: f.entity_role || null,
          type: f.type || null,
          value: f.value ?? null,
          citizen_id: citizenId,
          card_id: cardId,
          crime_id: crimeId,
          district_id: districtId,
          transfer_id: transferId,
          order: f.order ?? 0,
        }),
      );
    }

    // 2-pass: agar child tranzit hop parentdan oldin kelgan bo'lsa, parent_transfer_id ni bog'laymiz
    if (pendingParentLinks.length > 0) {
      const transferRepo = manager.getRepository(Transfer);
      for (const link of pendingParentLinks) {
        const resolvedParentId = clientKeyToTransferId.get(link.parentClientKey);
        if (!resolvedParentId) continue;
        if (resolvedParentId === link.transferId) {
          throw new BadRequestException('O‘tkazma o‘ziga ota-o‘tkazma bo‘la olmaydi');
        }
        await transferRepo.update(link.transferId, { parent_transfer_id: resolvedParentId });
      }
    }

    return entities;
  }

  async resolvePrimaryModels(
    dto: CreateApplicationDto | UpdateApplicationDto,
    applicationId?: string,
    manager: EntityManager = this.applicationRepo.manager,
  ): Promise<ResolvedApplicationModels> {
    const applicationRepo = manager.getRepository(Application);
    const citizenRepo = manager.getRepository(Citizen);
    const crimeRepo = manager.getRepository(Crime);
    const districtRepo = manager.getRepository(District);
    const neighborhoodRepo = manager.getRepository(Neighborhood);
    const cardRepo = manager.getRepository(Card);
    const bankRepo = manager.getRepository(Bank);
    const statusRepo = manager.getRepository(ApplicationStatusEntity);

    let citizenId = dto.citizen_id || null;
    let districtId = dto.district_id || null;
    let crimeId = dto.crime_id || null;
    let crimeMethodId = dto.crime_method_id !== undefined ? dto.crime_method_id : null;
    let cardId = dto.card_id || null;
    let transferId = dto.transfer_id || null;
    let sourceId = dto.source_id !== undefined ? dto.source_id : null;
    let rejectionReasonId = dto.rejection_reason_id !== undefined ? dto.rejection_reason_id : null;

    let existingAppTransferId: string | null = null;
    let existingAppCardId: string | null = null;
    if (applicationId) {
      const existingApp = await applicationRepo.findOne({
        where: { id: applicationId },
        select: {
          id: true,
          citizen_id: true,
          district_id: true,
          crime_id: true,
          crime_method_id: true,
          card_id: true,
          transfer_id: true,
          source_id: true,
          rejection_reason_id: true,
        },
      });
      if (existingApp) {
        existingAppTransferId = existingApp.transfer_id ?? null;
        existingAppCardId = existingApp.card_id ?? null;
        if (
          !citizenId &&
          existingApp.citizen_id &&
          dto.citizen_id === undefined &&
          dto.citizen_data === undefined
        ) {
          citizenId = existingApp.citizen_id;
        }
        if (
          !districtId &&
          existingApp.district_id &&
          dto.district_id === undefined &&
          dto.district_data === undefined
        ) {
          districtId = existingApp.district_id;
        }
        if (
          !crimeId &&
          existingApp.crime_id &&
          dto.crime_id === undefined &&
          dto.crime_data === undefined
        ) {
          crimeId = existingApp.crime_id;
        }
        if (
          crimeMethodId === null &&
          existingApp.crime_method_id &&
          dto.crime_method_id === undefined
        ) {
          crimeMethodId = existingApp.crime_method_id;
        }
        const hasNewCardNumber = Boolean(
          dto.card_data &&
          typeof dto.card_data.card_number === 'string' &&
          normalizeCardNumber(dto.card_data.card_number),
        );
        if (!cardId && existingApp.card_id && dto.card_id === undefined && !hasNewCardNumber) {
          cardId = existingApp.card_id;
        }
        if (!transferId && existingApp.transfer_id && dto.transfer_id === undefined) {
          transferId = existingApp.transfer_id;
        }
        if (!sourceId && existingApp.source_id && dto.source_id === undefined) {
          sourceId = existingApp.source_id;
        }
        if (
          !rejectionReasonId &&
          existingApp.rejection_reason_id &&
          dto.rejection_reason_id === undefined
        ) {
          rejectionReasonId = existingApp.rejection_reason_id;
        }
      }
    }

    // 1. Fuqaro (Agar citizen_id berilgan yoki arizadan olingan bo'lsa)
    if (citizenId && dto.citizen_data && Object.keys(dto.citizen_data).length > 0) {
      const data = dto.citizen_data as Record<string, string | null | undefined>;
      const existing = await citizenRepo.findOne({ where: { id: citizenId } });
      await this.assertCitizenInputValid(citizenRepo, data, existing);
      if (existing) {
        const nextPassport =
          data.passport !== undefined ? normalizePassport(data.passport) : undefined;
        const nextPinfl = data.pinfl !== undefined ? normalizePinfl(data.pinfl) : undefined;
        const nextPhone =
          data.phone_number !== undefined ? normalizeUzPhone(data.phone_number) : undefined;

        await this.assertNoCitizenIdentifierCollision(
          citizenRepo,
          existing.id,
          nextPassport,
          nextPinfl,
        );

        let citDistrictId = data.district_id || null;
        if (!citDistrictId && typeof data.district_name === 'string' && data.district_name.trim()) {
          citDistrictId = await this.lookupExistingDistrictId(districtRepo, data.district_name);
        }

        let citNeighborhoodId = data.neighborhood_id || null;
        if (
          !citNeighborhoodId &&
          typeof data.neighborhood_name === 'string' &&
          data.neighborhood_name.trim() &&
          citDistrictId
        ) {
          citNeighborhoodId = await this.findOrCreateNeighborhoodId(
            neighborhoodRepo,
            citDistrictId,
            data.neighborhood_name,
          );
        }

        if (citDistrictId !== null || data.district_id === null) {
          existing.district_id = citDistrictId;
        }
        if (citNeighborhoodId !== null || data.neighborhood_id === null) {
          existing.neighborhood_id = citNeighborhoodId;
        }
        if (data.address !== undefined) {
          const cleanAddr = typeof data.address === 'string' ? data.address.trim() : null;
          if (cleanAddr || data.address === null) {
            existing.address = cleanAddr || null;
          }
        }
        if (data.birth_date) {
          existing.birth_date = data.birth_date;
        } else if (data.birth_date === null) {
          existing.birth_date = null;
        }
        if (data.gender) {
          existing.gender = data.gender as 'male' | 'female';
        } else if (data.gender === null) {
          existing.gender = null;
        }
        if (
          data.full_name !== undefined ||
          data.first_name !== undefined ||
          data.last_name !== undefined ||
          data.middle_name !== undefined
        ) {
          const merged = normalizeCitizenFullName(data);
          if (merged) {
            existing.full_name = formatUzbekName(merged);
          }
        }
        if (nextPassport) {
          existing.passport = nextPassport;
        } else if (data.passport === null) {
          existing.passport = null;
        }
        if (nextPinfl) {
          existing.pinfl = nextPinfl;
        } else if (data.pinfl === null) {
          existing.pinfl = null;
        }
        if (nextPhone) {
          existing.phone_number = nextPhone;
        } else if (data.phone_number === null) {
          existing.phone_number = null;
        }
        if (data.occupation_category_id) {
          existing.occupation_category_id = data.occupation_category_id;
        } else if (data.occupation_category_id === null) {
          existing.occupation_category_id = null;
        }
        if (data.occupation_id) {
          existing.occupation_id = data.occupation_id;
        } else if (data.occupation_id === null) {
          existing.occupation_id = null;
        }
        try {
          await citizenRepo.save(existing);
        } catch (err) {
          if (isPgUniqueViolation(err)) {
            throw new ConflictException(
              'Fuqaro identifikatori (pasport yoki JSHSHIR) boshqa profilga biriktirilgan',
            );
          }
          throw err;
        }
      }
    } else if (!citizenId && dto.citizen_data && Object.keys(dto.citizen_data).length > 0) {
      const data = dto.citizen_data as Record<string, string>;
      await this.assertCitizenInputValid(citizenRepo, data);
      const cleanPassport = normalizePassport(data.passport);
      const cleanPinfl = normalizePinfl(data.pinfl);
      const cleanPhone = normalizeUzPhone(data.phone_number);
      const rawFullName = normalizeCitizenFullName(data);
      const fullName = rawFullName ? formatUzbekName(rawFullName) : null;

      if (rawFullName || cleanPassport || cleanPhone || cleanPinfl) {
        const byPassport = cleanPassport
          ? await citizenRepo.findOne({ where: { passport: cleanPassport } })
          : null;
        const byPinfl = cleanPinfl
          ? await citizenRepo.findOne({ where: { pinfl: cleanPinfl } })
          : null;

        if (byPassport && byPinfl && byPassport.id !== byPinfl.id) {
          throw new ConflictException(
            'Kiritilgan pasport va JSHSHIR ikki xil fuqaroga tegishli — ma’lumotlarni tekshiring',
          );
        }
        if (byPassport && cleanPinfl && byPassport.pinfl && byPassport.pinfl !== cleanPinfl) {
          throw new ConflictException(
            `"${cleanPassport}" pasportli fuqaro bazada boshqa JSHSHIR bilan ro'yxatdan o'tgan`,
          );
        }
        if (byPinfl && cleanPassport && byPinfl.passport && byPinfl.passport !== cleanPassport) {
          throw new ConflictException(
            `"${cleanPinfl}" JSHSHIRli fuqaro bazada boshqa pasport bilan ro'yxatdan o'tgan`,
          );
        }

        let existingCitizen: Citizen | null = byPassport || byPinfl;
        if (!existingCitizen && cleanPhone && cleanPhone.length >= 7) {
          existingCitizen = await this.findCitizenMatchingPhoneAndName(
            citizenRepo,
            cleanPhone,
            fullName,
            cleanPassport,
            cleanPinfl,
          );
        }

        let citDistrictId = data.district_id || null;
        if (!citDistrictId && typeof data.district_name === 'string' && data.district_name.trim()) {
          citDistrictId = await this.lookupExistingDistrictId(districtRepo, data.district_name);
        }

        let citNeighborhoodId = data.neighborhood_id || null;
        if (
          !citNeighborhoodId &&
          typeof data.neighborhood_name === 'string' &&
          data.neighborhood_name.trim() &&
          citDistrictId
        ) {
          citNeighborhoodId = await this.findOrCreateNeighborhoodId(
            neighborhoodRepo,
            citDistrictId,
            data.neighborhood_name,
          );
        }

        if (existingCitizen) {
          await this.assertNoCitizenIdentifierCollision(
            citizenRepo,
            existingCitizen.id,
            !existingCitizen.passport ? cleanPassport : null,
            !existingCitizen.pinfl ? cleanPinfl : null,
          );
          // Avto-biriktirilganda mavjud ma'lumotlarni buzib yubormasdan faqat bo'sh maydonlarni to'ldiramiz
          if (citDistrictId && !existingCitizen.district_id)
            existingCitizen.district_id = citDistrictId;
          if (citNeighborhoodId && !existingCitizen.neighborhood_id)
            existingCitizen.neighborhood_id = citNeighborhoodId;
          if (data.address && !existingCitizen.address) existingCitizen.address = data.address;
          if (data.birth_date && !existingCitizen.birth_date)
            existingCitizen.birth_date = data.birth_date;
          if (data.gender && !existingCitizen.gender)
            existingCitizen.gender = data.gender as 'male' | 'female';
          if (fullName && !existingCitizen.full_name) existingCitizen.full_name = fullName;
          if (cleanPassport && !existingCitizen.passport) existingCitizen.passport = cleanPassport;
          if (cleanPinfl && !existingCitizen.pinfl) existingCitizen.pinfl = cleanPinfl;
          if (cleanPhone && !existingCitizen.phone_number)
            existingCitizen.phone_number = cleanPhone;
          if (data.occupation_category_id && !existingCitizen.occupation_category_id)
            existingCitizen.occupation_category_id = data.occupation_category_id;
          if (data.occupation_id && !existingCitizen.occupation_id)
            existingCitizen.occupation_id = data.occupation_id;
          await citizenRepo.save(existingCitizen);
          citizenId = existingCitizen.id;
        } else {
          // Whitelist: mass-assignment (`...data`) ishlatilmaydi
          const newCitizen = citizenRepo.create({
            full_name: fullName,
            passport: cleanPassport,
            pinfl: cleanPinfl,
            phone_number: cleanPhone,
            birth_date: data.birth_date || null,
            gender: (data.gender as 'male' | 'female') || null,
            address: data.address ? data.address.trim() : null,
            district_id: citDistrictId,
            neighborhood_id: citNeighborhoodId,
            occupation_category_id: data.occupation_category_id || null,
            occupation_id: data.occupation_id || null,
          });
          citizenId = await runWithUniqueSavepoint(
            manager,
            async () => {
              const saved = await citizenRepo.save(newCitizen);
              return saved.id;
            },
            async () => {
              const raced =
                (cleanPassport
                  ? await citizenRepo.findOne({ where: { passport: cleanPassport } })
                  : null) ||
                (cleanPinfl ? await citizenRepo.findOne({ where: { pinfl: cleanPinfl } }) : null);
              if (
                raced &&
                (!cleanPassport || !raced.passport || raced.passport === cleanPassport) &&
                (!cleanPinfl || !raced.pinfl || raced.pinfl === cleanPinfl)
              ) {
                return raced.id;
              }
              throw new ConflictException(
                'Fuqaro identifikatori (pasport yoki JSHSHIR) boshqa profilga biriktirilgan',
              );
            },
          );
        }
      }
    }

    // 2. Tuman (Mavjud tumanni topish — dublikat tuman avto-yaratilmaydi)
    if (!districtId && dto.district_data && Object.keys(dto.district_data).length > 0) {
      const data = dto.district_data as Record<string, string>;
      districtId = await this.lookupExistingDistrictId(districtRepo, data.name);
    }

    // 3. Jinoyat turi
    if (!crimeId && dto.crime_data && Object.keys(dto.crime_data).length > 0) {
      const data = dto.crime_data as Record<string, string>;
      const rawCrimeName = (data.article || data.title || '').trim();
      if (rawCrimeName) {
        crimeId = await this.findOrCreateCrimeId(crimeRepo, rawCrimeName, data.title);
      }
    }

    // 4. Plastik karta (Asosiy / Jabrlanuvchi kartasi)
    if (dto.card_data && Object.keys(dto.card_data).length > 0) {
      const data = dto.card_data;
      const rawCardNum = typeof data.card_number === 'string' ? data.card_number : undefined;
      let cardInput: CardInputClassification = cardId
        ? { kind: 'empty' }
        : classifyCardInput(rawCardNum);
      if (cardInput.kind === 'invalid' && existingAppCardId) {
        // Arizaning o'z (eski) kartasi raqami o'zgarmagan bo'lsa qayta saqlashda rad etilmaydi
        const current = await cardRepo.findOne({ where: { id: existingAppCardId } });
        const unchanged =
          current &&
          (current.card_number === normalizeCardNumber(rawCardNum) ||
            (!current.card_number && current.masked_number === rawCardNum?.trim()));
        if (unchanged) {
          cardId = existingAppCardId;
          cardInput = { kind: 'empty' };
        }
      }
      if (cardInput.kind === 'invalid') {
        throw new BadRequestException(CARD_NUMBER_16_MESSAGE);
      }
      const cleaned = cardInput.kind === 'full' ? (cardInput.cardNumber ?? null) : null;
      const cardFullName =
        typeof data.full_name === 'string' && data.full_name.trim()
          ? formatUzbekName(data.full_name)
          : null;

      let bankId = typeof data.bank_id === 'string' ? data.bank_id : null;
      const rawBankName = typeof data.bank_name === 'string' ? data.bank_name : undefined;
      const rawBankMfo = typeof data.bank_mfo === 'string' ? data.bank_mfo : undefined;
      if (!bankId && rawBankName) {
        bankId = await this.findOrCreateBankId(bankRepo, rawBankName, rawBankMfo);
      }

      const rawExpire = typeof data.expire_date === 'string' ? data.expire_date : null;
      const rawCardCitizenId = typeof data.citizen_id === 'string' ? data.citizen_id : null;
      const hasExplicitCardOwner = Boolean(
        data.detach_owner ||
        (typeof data.owner_citizen_id === 'string' && data.owner_citizen_id.trim()) ||
        this.hasInlineOwnerValues(this.asRecord(data.owner)),
      );

      if (!cardId && cardInput.kind === 'masked') {
        cardId = (
          await this.createOrReuseMaskedCard(
            cardRepo,
            cardInput.masked!,
            {
              expire_date: rawExpire,
              full_name: cardFullName,
              bank_id: bankId,
              citizen_id: hasExplicitCardOwner ? null : citizenId || rawCardCitizenId || null,
            },
            existingAppCardId,
          )
        ).id;
      } else if (!cardId && cleaned) {
        let existingCard = await cardRepo.findOne({ where: { card_number: cleaned } });
        if (!existingCard) {
          existingCard = await insertOrRecoverUnique(
            manager,
            () =>
              cardRepo.save(
                cardRepo.create({
                  card_number: cleaned,
                  expire_date: rawExpire,
                  full_name: cardFullName,
                  bank_id: bankId,
                  citizen_id: hasExplicitCardOwner ? null : citizenId || rawCardCitizenId || null,
                }),
              ),
            () => cardRepo.findOne({ where: { card_number: cleaned } }),
          );
        } else {
          let dirty = false;
          if (cardFullName && !existingCard.full_name) {
            existingCard.full_name = cardFullName;
            dirty = true;
          }
          if (bankId && !existingCard.bank_id) {
            existingCard.bank_id = bankId;
            dirty = true;
          }
          if (
            !hasExplicitCardOwner &&
            !existingCard.citizen_id &&
            citizenId &&
            !(await this.isCardFlaggedAsFraud(manager, existingCard.id))
          ) {
            existingCard.citizen_id = citizenId;
            dirty = true;
          }
          if (dirty) {
            await cardRepo.save(existingCard);
          }
        }
        cardId = existingCard.id;
      } else if (cardId && (cardFullName || bankId)) {
        const existingCard = await cardRepo.findOne({ where: { id: cardId } });
        if (existingCard) {
          let dirty = false;
          if (cardFullName && !existingCard.full_name) {
            existingCard.full_name = cardFullName;
            dirty = true;
          }
          if (bankId && !existingCard.bank_id) {
            existingCard.bank_id = bankId;
            dirty = true;
          }
          if (dirty) {
            await cardRepo.save(existingCard);
          }
        }
      }

      if (cardId) {
        await this.applyExplicitCardOwnerAndPhone(manager, cardRepo, cardId, {
          ownerCitizenId: typeof data.owner_citizen_id === 'string' ? data.owner_citizen_id : null,
          owner: this.asRecord(data.owner),
          detachOwner: Boolean(data.detach_owner),
          phoneNumber: typeof data.phone_number === 'string' ? data.phone_number : null,
          phoneLinkType: typeof data.phone_link_type === 'string' ? data.phone_link_type : null,
          phoneOwnerCitizenId:
            typeof data.phone_owner_citizen_id === 'string' ? data.phone_owner_citizen_id : null,
          phoneOwner: this.asRecord(data.phone_owner),
          phoneDetachOwner: Boolean(data.phone_detach_owner),
        });
      }
    }

    // 5. To'lov o'tkazmasi (Transfer) — yaratish va tahrirlashda ham to'liq yangilanadi
    if (dto.transfer_data && Object.keys(dto.transfer_data).length > 0) {
      transferId = await this.upsertTransferFromInlineData(manager, dto.transfer_data, {
        existingTransferId: transferId,
        allowedPrimaryTransferId: existingAppTransferId,
        senderCardId: cardId,
        applicationId: applicationId || null,
        defaultCustomFieldType: TransferCustomFieldType.STRING,
      });
    } else if (transferId && (cardId || dto.transfer_id)) {
      // DTO'dan kelgan transfer_id egasi har doim tekshiriladi (karta bo'lmasa ham)
      const transferRepo = manager.getRepository(Transfer);
      const existingTransfer = await transferRepo.findOne({
        where: { id: transferId },
        select: { id: true, sender_card_id: true, application_id: true },
      });
      if (existingTransfer) {
        const isOwned =
          (applicationId && existingTransfer.application_id === applicationId) ||
          (existingAppTransferId && existingTransfer.id === existingAppTransferId) ||
          !existingTransfer.application_id;
        if (!isOwned) {
          throw new ForbiddenException(
            'Boshqa arizaga tegishli o‘tkazmani biriktirish mumkin emas',
          );
        }
        if (cardId && existingTransfer.sender_card_id !== cardId) {
          await transferRepo.update(transferId, { sender_card_id: cardId });
        }
      }
    }

    // 6. Ariza statusi (Master Entity — noma'lum status stringidan avto-yaratish taqiqlangan!)
    let statusId = dto.status_id || null;
    let statusCode = dto.status || null;

    if (statusId) {
      const st = await statusRepo.findOne({ where: { id: statusId } });
      if (!st) {
        throw new BadRequestException(`Tanlangan ariza statusi (ID: ${statusId}) topilmadi`);
      }
      statusId = st.id;
      statusCode = st.code || st.name;
    } else if (dto.status && dto.status.trim()) {
      const cleanStatus = dto.status.trim();
      const escapedStatus = escapeLikePattern(cleanStatus);
      const st = await statusRepo.findOne({
        where: [{ code: ILike(escapedStatus) }, { name: ILike(escapedStatus) }],
      });
      if (!st) {
        throw new BadRequestException(
          `«${cleanStatus}» ariza statusi ma'lumotnomada mavjud emas. Avval ma'lumotnomalar bo'limidan status yarating.`,
        );
      }
      statusId = st.id;
      statusCode = st.code || st.name;
    } else if (!applicationId) {
      const def = await statusRepo.findOne({
        where: [{ is_default: true }, { code: 'YANGI' }],
        order: { sort_order: 'ASC' },
      });
      if (def) {
        statusId = def.id;
        statusCode = def.code || def.name;
      }
    }

    // Ish joyi / Tashkilot (workplaces master modeli) ni hal qilish (findOrCreate — tranzaksiya ichida)
    let workplaceId: string | null | undefined = dto.workplace_id;
    if (!workplaceId && dto.workplace_data) {
      const wpData = dto.workplace_data as Record<string, string | null | undefined>;
      if (wpData.name && wpData.name.trim()) {
        const wp = await this.workplacesService.findOrCreate(
          {
            name: wpData.name,
            district_id: wpData.district_id || null,
            neighborhood_id: wpData.neighborhood_id || null,
            occupation_category_id: wpData.occupation_category_id || null,
            address: wpData.address || null,
            inn: wpData.inn || null,
          },
          manager,
        );
        workplaceId = wp.id;
      }
    }

    const workPosition =
      dto.work_position !== undefined ? dto.work_position?.trim() || null : undefined;

    // Ariza darajasida bo'sh qoldirilgan workplace_id/work_position mavjud Fuqaro profilini tozalab yubormaydi
    if (citizenId && (workplaceId || workPosition)) {
      const citizenPatch: { workplace_id?: string; work_position?: string } = {};
      if (workplaceId) citizenPatch.workplace_id = workplaceId;
      if (workPosition) citizenPatch.work_position = workPosition;
      if (Object.keys(citizenPatch).length > 0) {
        const beforeCitizen =
          typeof citizenRepo.findOne === 'function'
            ? await citizenRepo.findOne({
                where: { id: citizenId },
                select: { id: true, full_name: true, workplace_id: true, work_position: true },
              })
            : null;
        await citizenRepo.update(citizenId, citizenPatch);
        await recordFieldChange(citizenRepo.manager, {
          entity_type: 'citizen',
          entity_id: citizenId,
          before: beforeCitizen as unknown as Record<string, unknown> | null,
          after: citizenPatch,
          summary: beforeCitizen?.full_name ?? null,
        });
      }
    }

    return {
      citizen_id: citizenId,
      district_id: districtId,
      crime_id: crimeId,
      crime_method_id: crimeMethodId,
      card_id: cardId,
      transfer_id: transferId,
      // Tahrirlashda status berilmasa, saqlangan status o'zgarmasligi uchun kalitlar qo'shilmaydi
      ...(applicationId && !statusId ? {} : { status_id: statusId, status: statusCode }),
      source_id: sourceId,
      rejection_reason_id: rejectionReasonId,
      ...(workplaceId !== undefined ? { workplace_id: workplaceId || null } : {}),
      ...(workPosition !== undefined ? { work_position: workPosition } : {}),
    };
  }
}

import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';

import { classifyCardInput, isPgUniqueViolation } from '../../common/utils/normalization.util';
import { Application } from '../applications/application.entity';
import { Citizen } from '../applications/citizens/citizen.entity';
import { SuspectFieldConfig } from '../applications/suspect-fields/suspect-field-config.entity';
import { Bank } from '../applications/transfers/banks/bank.entity';
import { Card } from '../applications/transfers/cards/card.entity';
import { CardPhone } from '../applications/transfers/cards/card-phone.entity';
import { Transfer } from '../applications/transfers/transfer.entity';
import { DetectedCrime } from '../detected-crimes/entities/detected-crime.entity';
import { DigitalIdentifierEntity } from './entities/digital-identifier.entity';
import { EntityApplicationLink, EntityLinkRole } from './entities/entity-application-link.entity';
import { PhoneEntity } from './entities/phone.entity';
import {
  detectMobileOperator,
  formatPhoneDisplay,
  getIdentifierTypeLabel,
  isCardLikeFieldKey,
  isLinkableIdentifierType,
  isPhoneLikeFieldKey,
  normalizeIdentifierValue,
  normalizePhoneDigits,
} from './utils/identifier-normalizer.util';

const VALID_ENTITY_ROLES: ReadonlySet<string> = new Set([
  'VICTIM',
  'SUSPECT',
  'DROPPER',
  'TRANSIT',
  'WITNESS',
  'RELATED',
]);

interface NormalizedSuspectRow {
  field_key: string;
  field_label: string;
  value: string;
  note?: string;
}

@Injectable()
export class IntelligenceSyncService {
  private readonly logger = new Logger(IntelligenceSyncService.name);
  private syncAllInFlight: Promise<{
    syncedCitizens: number;
    syncedApplications: number;
  }> | null = null;
  private readonly syncingApps = new Map<string, Promise<void>>();

  constructor(
    @InjectRepository(PhoneEntity)
    private readonly phoneRepo: Repository<PhoneEntity>,
    @InjectRepository(DigitalIdentifierEntity)
    private readonly identifierRepo: Repository<DigitalIdentifierEntity>,
    @InjectRepository(EntityApplicationLink)
    private readonly linkRepo: Repository<EntityApplicationLink>,
    @InjectRepository(Citizen)
    private readonly citizenRepo: Repository<Citizen>,
    @InjectRepository(Card)
    private readonly cardRepo: Repository<Card>,
    @InjectRepository(Bank)
    private readonly bankRepo: Repository<Bank>,
    @InjectRepository(Application)
    private readonly appRepo: Repository<Application>,
    @InjectRepository(Transfer)
    private readonly transferRepo: Repository<Transfer>,
    @Optional()
    @InjectRepository(SuspectFieldConfig)
    private readonly suspectFieldRepo?: Repository<SuspectFieldConfig>,
    @Optional()
    @InjectRepository(DetectedCrime)
    private readonly detectedCrimeRepo?: Repository<DetectedCrime>,
    @Optional()
    @InjectRepository(CardPhone)
    private readonly cardPhoneRepo?: Repository<CardPhone>,
  ) {}

  /**
   * Tizimdagi barcha mavjud Fuqaro va Arizalarni master jadvallarga dublikatsiz sinxronlash.
   * Bir vaqtda bir nechta sinxronizatsiya so'rovi kelganda bitta mutex orqali boshqariladi.
   */
  async syncAllExistingData(): Promise<{
    syncedCitizens: number;
    syncedApplications: number;
  }> {
    if (this.syncAllInFlight) {
      return this.syncAllInFlight;
    }

    this.syncAllInFlight = (async () => {
      const citizens = await this.citizenRepo.find();
      for (const cit of citizens) {
        await this.syncCitizenEntity(cit);
      }

      const apps = await this.appRepo.find({
        where: { is_deleted: false },
        select: { id: true },
      });

      for (const a of apps) {
        await this.syncApplicationById(a.id);
      }

      this.logger.log(
        `Intelligence Sync yakunlandi: ${citizens.length} ta fuqaro, ${apps.length} ta ariza indekslandi.`,
      );

      return {
        syncedCitizens: citizens.length,
        syncedApplications: apps.length,
      };
    })().finally(() => {
      this.syncAllInFlight = null;
    });

    return this.syncAllInFlight;
  }

  /**
   * Telefon raqamini master 'phones' jadvalida topish yoki yaratish (dublikatsiz)
   */
  async upsertPhone(
    rawPhone: string,
    opts?: {
      citizenId?: string | null;
      isPrimary?: boolean;
      label?: string | null;
      notes?: string | null;
    },
  ): Promise<PhoneEntity | null> {
    const clean = normalizePhoneDigits(rawPhone);
    if (clean.length < 7) return null;

    let phone = await this.phoneRepo.findOne({ where: { phone_number: clean } });
    if (!phone) {
      phone = this.phoneRepo.create({
        phone_number: clean,
        formatted_number: formatPhoneDisplay(clean),
        operator: detectMobileOperator(clean),
        citizen_id: opts?.citizenId || null,
        is_primary: opts?.isPrimary ?? false,
        label: opts?.label || null,
        notes: opts?.notes || null,
      });
      try {
        return await this.phoneRepo.save(phone);
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          phone = await this.phoneRepo.findOne({ where: { phone_number: clean } });
          if (phone) return phone;
        }
        throw err;
      }
    }

    let changed = false;
    if (opts?.citizenId && !phone.citizen_id) {
      phone.citizen_id = opts.citizenId;
      changed = true;
    }
    if (opts?.isPrimary && phone.citizen_id === opts.citizenId && !phone.is_primary) {
      phone.is_primary = true;
      changed = true;
    }
    if (opts?.label && !phone.label) {
      phone.label = opts.label;
      changed = true;
    }
    if (opts?.notes && !phone.notes) {
      phone.notes = opts.notes;
      changed = true;
    }
    if (!phone.operator) {
      phone.operator = detectMobileOperator(clean);
      changed = true;
    }

    if (changed) {
      phone = await this.phoneRepo.save(phone);
    }
    return phone;
  }

  /**
   * Raqamli identifikatorni (Telegram, IP, Kripto, IMEI va h.k.) master jadvalda topish yoki yaratish
   */
  async upsertDigitalIdentifier(
    type: string,
    rawValue: string,
    opts?: {
      typeLabel?: string | null;
      citizenId?: string | null;
      notes?: string | null;
    },
  ): Promise<DigitalIdentifierEntity | null> {
    const cleanType = (type || 'other_info').trim().toLowerCase();
    const normalized = normalizeIdentifierValue(cleanType, rawValue);
    if (!normalized || normalized.length < 2) return null;

    let ident = await this.identifierRepo.findOne({
      where: { type: cleanType, normalized_value: normalized },
    });

    if (!ident) {
      ident = this.identifierRepo.create({
        type: cleanType,
        type_label: getIdentifierTypeLabel(cleanType, opts?.typeLabel),
        raw_value: rawValue.trim(),
        normalized_value: normalized,
        citizen_id: opts?.citizenId || null,
        notes: opts?.notes || null,
      });
      try {
        return await this.identifierRepo.save(ident);
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          ident = await this.identifierRepo.findOne({
            where: { type: cleanType, normalized_value: normalized },
          });
          if (ident) return ident;
        }
        throw err;
      }
    }

    let changed = false;
    if (opts?.citizenId && !ident.citizen_id) {
      ident.citizen_id = opts.citizenId;
      changed = true;
    }
    if (opts?.notes && !ident.notes) {
      ident.notes = opts.notes;
      changed = true;
    }
    if (changed) {
      ident = await this.identifierRepo.save(ident);
    }
    return ident;
  }

  /**
   * Kartani master 'cards' jadvalida topish yoki yaratish
   */
  async upsertCard(
    rawCardNumber: string,
    opts?: {
      citizenId?: string | null;
      fullName?: string | null;
      expireDate?: string | null;
      bankId?: string | null;
      /** Yashirin kartani yaratishga faqat aniq (qo'lda) bog'lash chaqiruvlarida ruxsat; fon sinxronlarida yo'q */
      allowMasked?: boolean;
    },
  ): Promise<Card | null> {
    // Faqat aniq 16 raqam (haqiqiy karta) yoki yashirin (niqoblangan) karta qabul qilinadi
    const input = classifyCardInput(rawCardNumber);
    if (input.kind === 'masked') {
      if (!opts?.allowMasked) return null;
      // Yashirin karta: global unikal emas; bir xil fuqaro uchun mavjud qator qayta ishlatiladi
      if (opts?.citizenId) {
        const sameMasked = await this.cardRepo.findOne({
          where: { masked_number: input.masked, citizen_id: opts.citizenId },
        });
        if (sameMasked && !sameMasked.card_number) return sameMasked;
      }
      return this.cardRepo.save(
        this.cardRepo.create({
          card_number: null,
          masked_number: input.masked,
          citizen_id: opts?.citizenId || null,
          full_name: opts?.fullName || null,
          expire_date: opts?.expireDate || null,
          bank_id: opts?.bankId || null,
        }),
      );
    }
    if (input.kind !== 'full' || !input.cardNumber) return null;
    const clean = input.cardNumber;

    let card = await this.cardRepo.findOne({ where: { card_number: clean } });
    if (!card) {
      card = this.cardRepo.create({
        card_number: clean,
        citizen_id: opts?.citizenId || null,
        full_name: opts?.fullName || null,
        expire_date: opts?.expireDate || null,
        bank_id: opts?.bankId || null,
      });
      try {
        return await this.cardRepo.save(card);
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          card = await this.cardRepo.findOne({ where: { card_number: clean } });
          if (card) return card;
        }
        throw err;
      }
    }

    let changed = false;
    if (opts?.citizenId && !card.citizen_id) {
      let isFraudCard = false;
      if (this.cardRepo.manager?.query) {
        try {
          const rows: Array<{ is_fraud: boolean }> = await this.cardRepo.manager.query(
            `SELECT (
               EXISTS (SELECT 1 FROM transfers WHERE receiver_card_id = $1)
               OR EXISTS (
                 SELECT 1 FROM entity_application_links
                 WHERE card_id = $1 AND role IN ('DROPPER', 'SUSPECT', 'TRANSIT')
               )
             ) AS is_fraud`,
            [card.id],
          );
          isFraudCard = Boolean(rows?.[0]?.is_fraud);
        } catch {
          isFraudCard = false;
        }
      }
      if (!isFraudCard) {
        card.citizen_id = opts.citizenId;
        changed = true;
      }
    }
    if (opts?.fullName && !card.full_name) {
      card.full_name = opts.fullName;
      changed = true;
    }
    if (opts?.expireDate && !card.expire_date) {
      card.expire_date = opts.expireDate;
      changed = true;
    }
    if (opts?.bankId && !card.bank_id) {
      card.bank_id = opts.bankId;
      changed = true;
    }
    if (changed) {
      card = await this.cardRepo.save(card);
    }
    return card;
  }

  async syncCitizenById(citizenId: string): Promise<void> {
    const citizen = await this.citizenRepo.findOne({ where: { id: citizenId } });
    if (citizen) {
      await this.syncCitizenEntity(citizen);
    }
  }

  async syncCitizenEntity(citizen: Citizen): Promise<void> {
    const newClean = citizen.phone_number ? normalizePhoneDigits(citizen.phone_number) : '';
    if (typeof this.phoneRepo.find === 'function') {
      const prevPrimaries = await this.phoneRepo.find({
        where: { citizen_id: citizen.id, is_primary: true },
      });
      for (const prev of prevPrimaries) {
        if (prev.phone_number !== newClean) {
          prev.is_primary = false;
          await this.phoneRepo.save(prev);
        }
      }
    }
    if (newClean.length >= 7) {
      await this.upsertPhone(newClean, {
        citizenId: citizen.id,
        isPrimary: true,
        label: 'Asosiy telefon raqami',
      });
    }
  }

  private extractSuspectRows(suspectTree: unknown): NormalizedSuspectRow[] {
    if (!suspectTree || !Array.isArray(suspectTree)) return [];
    const rows: NormalizedSuspectRow[] = [];

    for (const item of suspectTree) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;

      if (obj.field_key !== undefined || (obj.value !== undefined && !obj.children)) {
        const val = typeof obj.value === 'string' ? obj.value.trim() : '';
        if (val) {
          rows.push({
            field_key: typeof obj.field_key === 'string' ? obj.field_key : 'other_info',
            field_label:
              typeof obj.field_label === 'string'
                ? obj.field_label
                : typeof obj.label === 'string'
                  ? obj.label
                  : 'Gumonlanuvchi belgisi',
            value: val,
            note: typeof obj.note === 'string' ? obj.note : undefined,
          });
        }
      } else if (Array.isArray(obj.children)) {
        const walk = (nodes: unknown[], path: string[] = []) => {
          for (const n of nodes) {
            if (!n || typeof n !== 'object') continue;
            const nodeObj = n as Record<string, unknown>;
            const rawText =
              typeof nodeObj.label === 'string'
                ? nodeObj.label
                : typeof nodeObj.value === 'string'
                  ? nodeObj.value
                  : '';
            const text = rawText.trim();
            const nextPath = text ? [...path, text] : path;
            if (Array.isArray(nodeObj.children) && nodeObj.children.length > 0) {
              walk(nodeObj.children, nextPath);
            } else if (text) {
              const pathStr = nextPath.join(' ').toLowerCase();
              let inferredKey = 'other_info';
              if (pathStr.includes('telegram') && pathStr.includes('id'))
                inferredKey = 'telegram_id';
              else if (pathStr.includes('telegram') || text.startsWith('@'))
                inferredKey = 'telegram_username';
              else if (pathStr.includes('telefon') || pathStr.includes('phone'))
                inferredKey = 'phone_number';
              else if (pathStr.includes('karta') || pathStr.includes('card'))
                inferredKey = 'card_number';
              else if (pathStr.includes('instagram')) inferredKey = 'instagram_username';
              else if (pathStr.includes('ip')) inferredKey = 'ip_address';
              else if (pathStr.includes('kripto') || pathStr.includes('wallet'))
                inferredKey = 'crypto_wallet';

              rows.push({
                field_key: inferredKey,
                field_label: path[0] || 'Gumonlanuvchi',
                value: text,
                note: nextPath.join(' ➔ '),
              });
            }
          }
        };
        walk([obj]);
      }
    }

    return rows;
  }

  private inferCustomFieldRole(
    label?: string | null,
    explicitRole?: string | null,
  ): EntityLinkRole {
    const cleanExplicit = (explicitRole || '').trim().toUpperCase();
    if (cleanExplicit && VALID_ENTITY_ROLES.has(cleanExplicit)) {
      return cleanExplicit as EntityLinkRole;
    }
    const l = (label || '').toLowerCase();
    if (
      l.includes('gumon') ||
      l.includes('firibgar') ||
      l.includes('aybdor') ||
      l.includes('sherik') ||
      l.includes('shubha') ||
      l.includes('гумон') ||
      l.includes('фирибгар') ||
      l.includes('айбдор') ||
      l.includes('шерик') ||
      l.includes('шубҳа') ||
      l.includes('suspect')
    ) {
      return 'SUSPECT';
    }
    if (
      l.includes('dropper') ||
      l.includes('qabul qiluvchi') ||
      l.includes('karta egasi') ||
      l.includes('дроппер') ||
      l.includes('қабул қилувчи') ||
      l.includes('карта эгаси')
    ) {
      return 'DROPPER';
    }
    if (
      l.includes('tranzit') ||
      l.includes('vositachi') ||
      l.includes('транзит') ||
      l.includes('воситачи')
    ) {
      return 'TRANSIT';
    }
    if (
      l.includes('guvoh') ||
      l.includes('гувоҳ') ||
      l.includes('гувох') ||
      l.includes('witness')
    ) {
      return 'WITNESS';
    }
    if (
      l.includes('jabrlanuvchi') ||
      l.includes('arizachi') ||
      l.includes('жабрланувчи') ||
      l.includes('аризачи') ||
      l.includes('victim')
    ) {
      return 'VICTIM';
    }
    return 'RELATED';
  }

  private async getNonLinkableFieldKeys(): Promise<Set<string>> {
    const blocked = new Set<string>(['telegram_bio', 'other_info']);
    if (!this.suspectFieldRepo || typeof this.suspectFieldRepo.find !== 'function') {
      return blocked;
    }
    try {
      const nonLinkable = await this.suspectFieldRepo.find({
        where: { is_linkable: false },
        select: { key: true },
      });
      for (const cfg of nonLinkable) {
        if (cfg.key) blocked.add(cfg.key.toLowerCase().trim());
      }
    } catch {
      // Fallback: built-in NON_LINKABLE_IDENTIFIER_TYPES yetarli
    }
    return blocked;
  }

  async syncApplicationsByCardId(cardId: string): Promise<void> {
    if (!cardId || !this.linkRepo?.manager?.query) return;
    try {
      const rows: Array<{ app_id: string }> = await this.linkRepo.manager.query(
        `SELECT DISTINCT app_id FROM (
           SELECT id AS app_id FROM applications WHERE card_id = $1::uuid AND is_deleted = false
           UNION
           SELECT application_id AS app_id FROM transfers
             WHERE (sender_card_id = $1::uuid OR receiver_card_id = $1::uuid OR card_id = $1::uuid)
               AND application_id IS NOT NULL
           UNION
           SELECT a.id AS app_id FROM applications a
             INNER JOIN transfers t ON t.id = a.transfer_id
             WHERE (t.sender_card_id = $1::uuid OR t.receiver_card_id = $1::uuid OR t.card_id = $1::uuid)
               AND a.is_deleted = false
           UNION
           SELECT application_id AS app_id FROM application_custom_fields
             WHERE card_id = $1::uuid AND application_id IS NOT NULL
           UNION
           SELECT application_id AS app_id FROM entity_application_links
             WHERE card_id = $1::uuid
         ) sub WHERE app_id IS NOT NULL`,
        [cardId],
      );
      for (const r of rows) {
        await this.syncApplicationById(r.app_id);
      }
    } catch (err) {
      this.logger.warn(
        `syncApplicationsByCardId(${cardId}) xatolik: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async syncApplicationsByCitizenId(citizenId: string): Promise<void> {
    if (!citizenId || !this.linkRepo?.manager?.query) return;
    try {
      const rows: Array<{ app_id: string }> = await this.linkRepo.manager.query(
        `SELECT DISTINCT app_id FROM (
           SELECT id AS app_id FROM applications WHERE citizen_id = $1::uuid AND is_deleted = false
           UNION
           SELECT application_id AS app_id FROM application_custom_fields
             WHERE citizen_id = $1::uuid AND application_id IS NOT NULL
           UNION
           SELECT application_id AS app_id FROM entity_application_links
             WHERE citizen_id = $1::uuid
         ) sub WHERE app_id IS NOT NULL`,
        [citizenId],
      );
      for (const r of rows) {
        await this.syncApplicationById(r.app_id);
      }
    } catch (err) {
      this.logger.warn(
        `syncApplicationsByCitizenId(${citizenId}) xatolik: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async syncApplicationsByPhoneId(phoneId: string): Promise<void> {
    if (!phoneId || !this.linkRepo?.manager?.query) return;
    try {
      const rows: Array<{ app_id: string }> = await this.linkRepo.manager.query(
        `SELECT DISTINCT application_id AS app_id FROM entity_application_links WHERE phone_id = $1::uuid`,
        [phoneId],
      );
      for (const r of rows) {
        await this.syncApplicationById(r.app_id);
      }
    } catch (err) {
      this.logger.warn(
        `syncApplicationsByPhoneId(${phoneId}) xatolik: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async syncApplicationsByIdentifierId(identifierId: string): Promise<void> {
    if (!identifierId || !this.linkRepo?.manager?.query) return;
    try {
      const rows: Array<{ app_id: string }> = await this.linkRepo.manager.query(
        `SELECT DISTINCT application_id AS app_id FROM entity_application_links WHERE identifier_id = $1::uuid`,
        [identifierId],
      );
      for (const r of rows) {
        await this.syncApplicationById(r.app_id);
      }
    } catch (err) {
      this.logger.warn(
        `syncApplicationsByIdentifierId(${identifierId}) xatolik: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Arizaning barcha bog'langan ob'ektlarini 'entity_application_links' va master jadvallarga sinxronlash.
   * Bir vaqtdagi chaqiruvlar bitta per-app mutex orqali ketma-ket bajariladi va
   * tranzaksiya + ON CONFLICT DO NOTHING bilan MANUAL_OFFICER / CONFIRMED_MATCH bilan kolliziya bermaydi.
   */
  private readonly pendingResyncApps = new Set<string>();

  async syncApplicationById(applicationId: string): Promise<void> {
    const existing = this.syncingApps.get(applicationId);
    if (existing) {
      this.pendingResyncApps.add(applicationId);
      return existing;
    }

    const promise = (async () => {
      try {
        await this.performSyncApplicationById(applicationId);
        while (this.pendingResyncApps.delete(applicationId)) {
          await this.performSyncApplicationById(applicationId);
        }
      } finally {
        this.syncingApps.delete(applicationId);
      }
    })();
    this.syncingApps.set(applicationId, promise);
    return promise;
  }

  private async performSyncApplicationById(applicationId: string): Promise<void> {
    const app = await this.appRepo.findOne({
      where: { id: applicationId },
      relations: {
        citizen: true,
        card: true,
        transfer: {
          sender_card: true,
          receiver_card: true,
          receiver_identifier: true,
          card: true,
          custom_fields: { card: true, citizen: true },
        },
        custom_fields: {
          citizen: true,
          card: true,
          transfer: {
            sender_card: true,
            receiver_card: true,
            receiver_identifier: true,
          },
        },
      },
    });

    if (!app) return;

    if (app.is_deleted) {
      await this.linkRepo.delete({ application_id: app.id });
      return;
    }

    const newLinks: Array<{
      application_id: string;
      citizen_id: string | null;
      card_id: string | null;
      phone_id: string | null;
      identifier_id: string | null;
      role: EntityLinkRole;
      source: 'AUTO_SYNC';
      note: string | null;
    }> = [];
    const seenKeys = new Set<string>();

    const pushLink = (partial: {
      citizen_id?: string | null;
      card_id?: string | null;
      phone_id?: string | null;
      identifier_id?: string | null;
      role: EntityLinkRole;
      note?: string | null;
    }) => {
      const key = `${partial.citizen_id || ''}|${partial.card_id || ''}|${partial.phone_id || ''}|${partial.identifier_id || ''}|${partial.role}`;
      if (seenKeys.has(key)) return;
      seenKeys.add(key);

      newLinks.push({
        application_id: app.id,
        citizen_id: partial.citizen_id || null,
        card_id: partial.card_id || null,
        phone_id: partial.phone_id || null,
        identifier_id: partial.identifier_id || null,
        role: partial.role,
        source: 'AUTO_SYNC',
        note: partial.note ? partial.note.slice(0, 255) : null,
      });
    };

    // 1. Asosiy Jabrlanuvchi Fuqaro va uning telefoni
    if (app.citizen) {
      await this.syncCitizenEntity(app.citizen);
      pushLink({
        citizen_id: app.citizen.id,
        role: 'VICTIM',
        note: 'Asosiy arizachi / jabrlanuvchi',
      });

      if (app.citizen.phone_number) {
        const ph = await this.upsertPhone(app.citizen.phone_number, {
          citizenId: app.citizen.id,
          isPrimary: true,
        });
        if (ph) {
          pushLink({
            phone_id: ph.id,
            citizen_id: app.citizen.id,
            role: 'VICTIM',
            note: 'Jabrlanuvchi telefon raqami',
          });
        }
      }
    }

    // 2. Asosiy Karta
    if (app.card) {
      pushLink({
        card_id: app.card.id,
        citizen_id: app.card.citizen_id || app.citizen_id || null,
        role: 'VICTIM',
        note: 'Jabrlanuvchi plastik kartasi',
      });
    }

    // 3. Asosiy va bog'langan O'tkazmalar
    const appTransfers: Transfer[] = [];
    if (app.transfer) appTransfers.push(app.transfer);

    const cfTransferIds = new Set<string>(
      (Array.isArray(app.custom_fields) ? app.custom_fields : [])
        .map((cf) => cf.transfer?.id)
        .filter((id): id is string => Boolean(id)),
    );

    const extraAppTransfers = await this.transferRepo.find({
      where: { application_id: app.id },
      relations: { sender_card: true, receiver_card: true, receiver_identifier: true, card: true },
    });
    for (const et of extraAppTransfers) {
      // Custom-field transfers are processed in section 4 with their explicit cfRole (avoid duplicate conflicting roles)
      if (cfTransferIds.has(et.id)) continue;
      if (!appTransfers.some((t) => t.id === et.id)) {
        appTransfers.push(et);
      }
    }

    for (const tr of appTransfers) {
      const isTransit = Boolean(tr.is_transit);
      if (tr.sender_card) {
        pushLink({
          card_id: tr.sender_card.id,
          citizen_id: tr.sender_card.citizen_id || null,
          role: isTransit ? 'TRANSIT' : 'VICTIM',
          note: isTransit
            ? 'Tranzit (keyingi bosqich joʻnatuvchi) karta'
            : 'Pul yechilgan (joʻnatuvchi) karta',
        });
        if (isTransit && tr.sender_card.citizen_id) {
          pushLink({
            citizen_id: tr.sender_card.citizen_id,
            card_id: tr.sender_card.id,
            role: 'TRANSIT',
            note: 'Tranzit karta egasi',
          });
        }
      }
      if (tr.receiver_card) {
        const receiverRole: EntityLinkRole = isTransit ? 'TRANSIT' : 'DROPPER';
        pushLink({
          card_id: tr.receiver_card.id,
          citizen_id: tr.receiver_card.citizen_id || null,
          role: receiverRole,
          note: isTransit
            ? 'Tranzit qabul qiluvchi karta'
            : 'Pul tushgan (qabul qiluvchi / dropper) karta',
        });
        if (tr.receiver_card.citizen_id) {
          pushLink({
            citizen_id: tr.receiver_card.citizen_id,
            card_id: tr.receiver_card.id,
            role: receiverRole,
            note: isTransit ? 'Tranzit karta egasi' : 'Qabul qiluvchi karta egasi (Dropper)',
          });
        }
      }
      if (tr.receiver_identifier) {
        pushLink({
          identifier_id: tr.receiver_identifier.id,
          citizen_id: tr.receiver_identifier.citizen_id || null,
          role: isTransit ? 'TRANSIT' : 'DROPPER',
          note: tr.destination_label || 'Oʻtkazma qabul qiluvchi raqamli manzil',
        });
      }
    }

    // 4. Custom Fields
    if (Array.isArray(app.custom_fields)) {
      for (const cf of app.custom_fields) {
        const cfRole = this.inferCustomFieldRole(cf.label, cf.entity_role);
        if (cf.citizen) {
          await this.syncCitizenEntity(cf.citizen);
          pushLink({
            citizen_id: cf.citizen.id,
            role: cfRole,
            note: cf.label || 'Qoʻshimcha shaxs',
          });
          if (cf.citizen.phone_number) {
            const ph = await this.upsertPhone(cf.citizen.phone_number, {
              citizenId: cf.citizen.id,
            });
            if (ph) {
              pushLink({
                phone_id: ph.id,
                citizen_id: cf.citizen.id,
                role: cfRole,
                note: cf.label || null,
              });
            }
          }
        }
        if (cf.card) {
          pushLink({
            card_id: cf.card.id,
            citizen_id: cf.card.citizen_id || null,
            role: cfRole,
            note: cf.label || 'Qoʻshimcha karta',
          });
        }
        if (cf.transfer) {
          const isCfTransit = Boolean(cf.transfer.is_transit) || cfRole === 'TRANSIT';
          const senderRole: EntityLinkRole = isCfTransit ? 'TRANSIT' : 'VICTIM';
          const receiverRole: EntityLinkRole = isCfTransit ? 'TRANSIT' : 'DROPPER';

          if (cf.transfer.sender_card) {
            pushLink({
              card_id: cf.transfer.sender_card.id,
              citizen_id: cf.transfer.sender_card.citizen_id || null,
              role: senderRole,
              note: isCfTransit
                ? cf.label || 'Tranzit (keyingi bosqich joʻnatuvchi) karta'
                : cf.label || 'Qoʻshimcha oʻtkazma joʻnatuvchisi',
            });
          }
          if (cf.transfer.receiver_card) {
            pushLink({
              card_id: cf.transfer.receiver_card.id,
              citizen_id: cf.transfer.receiver_card.citizen_id || null,
              role: receiverRole,
              note: isCfTransit
                ? cf.label || 'Tranzit qabul qiluvchi karta'
                : cf.label || 'Qoʻshimcha oʻtkazma qabul qiluvchisi',
            });
            if (cf.transfer.receiver_card.citizen_id) {
              pushLink({
                citizen_id: cf.transfer.receiver_card.citizen_id,
                card_id: cf.transfer.receiver_card.id,
                role: receiverRole,
                note: isCfTransit ? 'Tranzit karta egasi' : 'Qoʻshimcha qabul qiluvchi karta egasi',
              });
            }
          }
          if (cf.transfer.receiver_identifier) {
            pushLink({
              identifier_id: cf.transfer.receiver_identifier.id,
              citizen_id: cf.transfer.receiver_identifier.citizen_id || null,
              role: receiverRole,
              note: cf.transfer.destination_label || cf.label || 'Qoʻshimcha chiqish manzili',
            });
          }
        }
      }
    }

    // 5. Suspect Tree (Gumonlanuvchi belgilari: Tel, WhatsApp, Karta, Telegram, Phishing URL, APK, IP, Kripto, IMEI va h.k.)
    const nonLinkableKeys = await this.getNonLinkableFieldKeys();
    const suspectRows = this.extractSuspectRows(app.suspect_tree);
    for (const row of suspectRows) {
      const key = row.field_key.toLowerCase().trim();
      if (nonLinkableKeys.has(key) || !isLinkableIdentifierType(key)) {
        // Erkin izoh/tavsif maydonlari (telegram_bio, other_info) yolg'on bog'liqlik bermasligi uchun indekslanmaydi
        continue;
      }

      if (isPhoneLikeFieldKey(key)) {
        const ph = await this.upsertPhone(row.value, {
          label: key.includes('whatsapp')
            ? 'Gumonlanuvchi WhatsApp raqami'
            : 'Gumonlanuvchi raqami',
          notes: row.note || null,
        });
        if (ph) {
          pushLink({
            phone_id: ph.id,
            citizen_id: ph.citizen_id || null,
            role: 'SUSPECT',
            note: row.note || row.field_label || 'Gumonlanuvchi telefoni',
          });
          if (ph.citizen_id) {
            pushLink({
              citizen_id: ph.citizen_id,
              phone_id: ph.id,
              role: 'SUSPECT',
              note: `Gumonlanuvchi telefoni (${ph.formatted_number || ph.phone_number}) egasi`,
            });
          }
        }
      } else if (isCardLikeFieldKey(key)) {
        const crd = await this.upsertCard(row.value);
        if (crd) {
          pushLink({
            card_id: crd.id,
            citizen_id: crd.citizen_id || null,
            role: 'SUSPECT',
            note: row.note || row.field_label || 'Gumonlanuvchi kartasi',
          });
          if (crd.citizen_id) {
            pushLink({
              citizen_id: crd.citizen_id,
              card_id: crd.id,
              role: 'SUSPECT',
              note: `Gumonlanuvchi kartasi (${crd.masked_number || crd.card_number}) egasi`,
            });
          }
        }
      } else {
        const ident = await this.upsertDigitalIdentifier(key, row.value, {
          typeLabel: row.field_label,
          notes: row.note || null,
        });
        if (ident) {
          pushLink({
            identifier_id: ident.id,
            citizen_id: ident.citizen_id || null,
            role: 'SUSPECT',
            note: row.note || row.field_label,
          });
          if (ident.citizen_id) {
            pushLink({
              citizen_id: ident.citizen_id,
              identifier_id: ident.id,
              role: 'SUSPECT',
              note: `${ident.type_label || ident.type}: ${ident.raw_value} egasi`,
            });
          }
        }
      }
    }

    // 6. Arizadagi kartalarga bog'langan telefon raqamlar (card_phones) va ularning egalari
    if (this.cardPhoneRepo && typeof this.cardPhoneRepo.find === 'function') {
      const cardRoleMap = new Map<string, EntityLinkRole>();
      for (const l of newLinks) {
        if (l.card_id && !cardRoleMap.has(l.card_id)) {
          cardRoleMap.set(l.card_id, l.role);
        }
      }
      const linkedCardIds = Array.from(cardRoleMap.keys());
      if (linkedCardIds.length > 0) {
        const cardPhones = await this.cardPhoneRepo.find({
          where: { card_id: In(linkedCardIds) },
          relations: { phone: true },
        });
        for (const cp of cardPhones) {
          if (!cp.phone) continue;
          const role = cardRoleMap.get(cp.card_id) || 'RELATED';
          pushLink({
            phone_id: cp.phone.id,
            citizen_id: cp.phone.citizen_id || null,
            card_id: cp.card_id,
            role,
            note: 'Kartaga bogʻlangan telefon raqam',
          });
          if (cp.phone.citizen_id) {
            pushLink({
              citizen_id: cp.phone.citizen_id,
              phone_id: cp.phone.id,
              role,
              note: 'Kartaga bogʻlangan telefon raqam egasi',
            });
          }
        }
      }
    }

    // Tranzaksiya ichida eski AUTO_SYNC hamda arizadan olib tashlangan (eskirgan) CONFIRMED_MATCH yozuvlarini tozalaymiz
    // (MANUAL_OFFICER va hali ham amalda bo'lgan CONFIRMED_MATCH yozuvlari saqlanib qoladi)
    const activeCardIds = new Set(
      newLinks.map((l) => l.card_id).filter((id): id is string => Boolean(id)),
    );
    const activePhoneIds = new Set(
      newLinks.map((l) => l.phone_id).filter((id): id is string => Boolean(id)),
    );
    const activeIdentIds = new Set(
      newLinks.map((l) => l.identifier_id).filter((id): id is string => Boolean(id)),
    );

    await this.linkRepo.manager.transaction(async (manager) => {
      await manager.delete(EntityApplicationLink, {
        application_id: app.id,
        source: 'AUTO_SYNC',
      });

      if (typeof manager.find === 'function') {
        const confirmedLinks = await manager.find(EntityApplicationLink, {
          where: { application_id: app.id, source: 'CONFIRMED_MATCH' },
        });
        for (const cl of confirmedLinks) {
          const isStale =
            (Boolean(cl.card_id) && !activeCardIds.has(cl.card_id!)) ||
            (Boolean(cl.phone_id) && !activePhoneIds.has(cl.phone_id!)) ||
            (Boolean(cl.identifier_id) && !activeIdentIds.has(cl.identifier_id!));
          if (isStale) {
            await manager.delete(EntityApplicationLink, { id: cl.id });
          }
        }
      }

      if (newLinks.length > 0) {
        await manager
          .createQueryBuilder()
          .insert()
          .into(EntityApplicationLink)
          .values(newLinks)
          .orIgnore()
          .execute();
      }
    });
  }

  /**
   * Aniqlangan jinoyat (DetectedCrime) dagi gumonlanuvchilar, suspect_tree va ashyoviy dalillarni
   * ('cards', 'phones', 'digital_identifiers') yagona master jadvallarga dublikatsiz sinxronlash.
   */
  async syncDetectedCrimeById(crimeId: string): Promise<void> {
    if (!crimeId || !this.detectedCrimeRepo) return;
    const dc = await this.detectedCrimeRepo.findOne({
      where: { id: crimeId },
      relations: {
        suspects: { citizen: true },
        evidences: true,
      },
    });
    if (!dc || dc.is_deleted) return;

    for (const s of dc.suspects || []) {
      if (s.citizen) {
        await this.syncCitizenEntity(s.citizen);
      }
    }

    const nonLinkableKeys = await this.getNonLinkableFieldKeys();
    const suspectRows = this.extractSuspectRows(dc.suspect_tree);
    for (const row of suspectRows) {
      const key = row.field_key.toLowerCase().trim();
      if (nonLinkableKeys.has(key) || !isLinkableIdentifierType(key)) continue;
      if (isPhoneLikeFieldKey(key)) {
        await this.upsertPhone(row.value, {
          label: 'Aniqlangan jinoyatdagi gumonlanuvchi raqami',
          notes: row.note || dc.case_number || null,
        });
      } else if (isCardLikeFieldKey(key)) {
        await this.upsertCard(row.value);
      } else {
        await this.upsertDigitalIdentifier(key, row.value, {
          typeLabel: row.field_label,
          notes: row.note || dc.case_number || null,
        });
      }
    }

    if (dc.channel_or_source_url?.trim()) {
      const rawUrl = dc.channel_or_source_url.trim();
      const lowerUrl = rawUrl.toLowerCase();
      const urlType =
        lowerUrl.includes('t.me/') || lowerUrl.includes('telegram') || rawUrl.startsWith('@')
          ? 'telegram_channel'
          : lowerUrl.includes('instagram.com')
            ? 'instagram_username'
            : lowerUrl.includes('tiktok.com')
              ? 'tiktok_username'
              : 'website_domain';
      await this.upsertDigitalIdentifier(urlType, rawUrl, {
        notes: dc.case_number ? `Manba: ${dc.case_number}` : dc.title,
      });
    }

    for (const ev of dc.evidences || []) {
      const val = ev.identifier_value?.trim();
      if (!val) continue;
      const ownerCitId = ev.seized_from_citizen_id || null;
      if (ev.evidence_type === 'BANK_CARD') {
        await this.upsertCard(val, { citizenId: ownerCitId });
      } else if (ev.evidence_type === 'PHONE' || ev.evidence_type === 'SIM_CARD') {
        const digits = val.replace(/\D/g, '');
        if (digits.length === 15 && !digits.startsWith('998')) {
          await this.upsertDigitalIdentifier('imei', digits, {
            typeLabel: 'IMEI Kod',
            citizenId: ownerCitId,
            notes: ev.title,
          });
        } else {
          await this.upsertPhone(val, {
            citizenId: ownerCitId,
            label: ev.title || 'Ashyoviy dalil telefoni',
            notes: ev.notes || dc.case_number || null,
          });
        }
      } else if (ev.evidence_type === 'CRYPTO_WALLET') {
        await this.upsertDigitalIdentifier('crypto_wallet', val, {
          typeLabel: 'Kripto-hamyon',
          citizenId: ownerCitId,
          notes: ev.title,
        });
      }
    }
  }
}

import * as crypto from 'node:crypto';

import { ConflictException, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';

import { CrimeMethod } from '../applications/crimes/methods/crime-method.entity';
import { Card } from '../applications/transfers/cards/card.entity';
import { AuditService } from '../audit/audit.service';
import { getAuditContext, runInheritingContext } from '../audit/audit-context';
import {
  loadDetectedLinks,
  resolveSolved,
  syncDetectedLinks,
} from '../detected-crimes/detected-link.util';
import { Investigator } from '../detected-crimes/entities/investigator.entity';
import { parseInvestigatorRawLabel } from '../detected-crimes/investigators.service';
import { PhoneEntity } from '../intelligence/entities/phone.entity';
import {
  detectMobileOperator,
  formatPhoneDisplay,
} from '../intelligence/utils/identifier-normalizer.util';
import {
  analyzeCriminalCaseFabula,
  buildCriminalCaseSearchLatin,
  deriveProceduralStageAndSolved,
  detectCardTypeFromNumber,
  type ExtractedCardMention,
  reconcileProceduralStageWithSolved,
} from './criminal-cases.utils';
import { findVictimCitizenId } from './criminal-cases-victim.util';
import { CriminalCase } from './entities/criminal-case.entity';
import { CriminalCaseCard } from './entities/criminal-case-card.entity';
import { CriminalCasePhone } from './entities/criminal-case-phone.entity';

export interface ReanalyzeCriminalCasesResult {
  totalAnalyzed: number;
  solvedCount: number;
  withDamageCount: number;
  withMethodCount: number;
  withVictimCount: number;
  linkedCardsCount: number;
  linkedPhonesCount: number;
  cleanedInvestigatorsCount: number;
  removedBogusInvestigatorsCount: number;
  dataQualityWarningsCount: number;
}

function maskCardNumber(digits: string): string {
  if (digits.length !== 16) return digits;
  return `${digits.slice(0, 4)} ${digits.slice(4, 6)}** **** ${digits.slice(12)}`;
}

@Injectable()
export class CriminalCasesEnrichmentService {
  private readonly logger = new Logger(CriminalCasesEnrichmentService.name);
  private isReanalyzing = false;

  constructor(
    @InjectRepository(CriminalCase)
    private readonly criminalCaseRepo: Repository<CriminalCase>,
    @InjectRepository(CriminalCaseCard)
    private readonly caseCardRepo: Repository<CriminalCaseCard>,
    @InjectRepository(CriminalCasePhone)
    private readonly casePhoneRepo: Repository<CriminalCasePhone>,
    @InjectRepository(Card)
    private readonly cardRepo: Repository<Card>,
    @InjectRepository(PhoneEntity)
    private readonly phoneRepo: Repository<PhoneEntity>,
    @InjectRepository(CrimeMethod)
    private readonly crimeMethodRepo: Repository<CrimeMethod>,
    @InjectRepository(Investigator)
    private readonly investigatorRepo: Repository<Investigator>,
    private readonly dataSource: DataSource,
    @Optional()
    private readonly auditService?: AuditService,
  ) {}

  async getCrimeMethodCodeMap(): Promise<Map<string, string>> {
    const methods = await this.crimeMethodRepo.find({ where: { is_active: true } });
    const map = new Map<string, string>();
    for (const m of methods) {
      if (m.code?.trim()) {
        map.set(m.code.trim().toLowerCase(), m.id);
      }
    }
    return map;
  }

  /**
   * 1 yoki bir nechta jinoyat ishi uchun fabuladan ajratilgan kartalar va telefonlarni
   * yagona master `cards` va `phones` jadvallariga dublikatsiz saqlaydi hamda
   * `criminal_case_cards` / `criminal_case_phones` orqali bog'laydi.
   */
  async syncCardsAndPhonesForCases(
    entries: Array<{
      criminalCaseId: string;
      cards: ExtractedCardMention[];
      phoneNumbers: string[];
    }>,
  ): Promise<{ linkedCardsCount: number; linkedPhonesCount: number }> {
    if (entries.length === 0) {
      return { linkedCardsCount: 0, linkedPhonesCount: 0 };
    }

    const allCardNums = new Set<string>();
    const allPhoneNums = new Set<string>();
    for (const e of entries) {
      for (const c of e.cards) allCardNums.add(c.cardNumber);
      for (const p of e.phoneNumbers) allPhoneNums.add(p);
    }

    let linkedCardsCount = 0;
    let linkedPhonesCount = 0;

    // 1. Master `cards` upsert + `criminal_case_cards` bog'lash
    if (allCardNums.size > 0) {
      const cardList = Array.from(allCardNums);
      const CHUNK = 500;
      for (let i = 0; i < cardList.length; i += CHUNK) {
        const chunk = cardList.slice(i, i + CHUNK);
        const values: unknown[] = [];
        const placeholders: string[] = [];
        chunk.forEach((num, idx) => {
          const base = idx * 4;
          placeholders.push(`($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4})`);
          values.push(crypto.randomUUID(), num, maskCardNumber(num), detectCardTypeFromNumber(num));
        });
        await this.dataSource.query(
          `INSERT INTO "cards" ("id", "card_number", "masked_number", "card_type")
           VALUES ${placeholders.join(', ')}
           ON CONFLICT ("card_number") WHERE "card_number" IS NOT NULL AND "card_number" <> '' DO NOTHING`,
          values,
        );
      }

      // Mavjud va yangi kartalarning ID xaritasini olamiz
      const cardIdMap = new Map<string, string>();
      for (let i = 0; i < cardList.length; i += CHUNK) {
        const chunk = cardList.slice(i, i + CHUNK);
        const rows = await this.cardRepo.find({
          where: { card_number: In(chunk) },
          select: { id: true, card_number: true },
        });
        for (const r of rows) {
          if (r.card_number) cardIdMap.set(r.card_number, r.id);
        }
      }

      const pairMap = new Map<string, { ccId: string; cardId: string; role: string }>();
      for (const e of entries) {
        for (const c of e.cards) {
          const cardId = cardIdMap.get(c.cardNumber);
          if (!cardId) continue;
          const key = `${e.criminalCaseId}:${cardId}`;
          const prev = pairMap.get(key);
          if (!prev) {
            pairMap.set(key, { ccId: e.criminalCaseId, cardId, role: c.role });
          } else if (prev.role === 'UNKNOWN' && c.role !== 'UNKNOWN') {
            prev.role = c.role;
          }
        }
      }
      const pairRows = Array.from(pairMap.values());

      for (let i = 0; i < pairRows.length; i += CHUNK) {
        const chunk = pairRows.slice(i, i + CHUNK);
        const values: unknown[] = [];
        const placeholders: string[] = [];
        chunk.forEach((row, idx) => {
          const base = idx * 4;
          placeholders.push(`($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, 'FABULA')`);
          values.push(crypto.randomUUID(), row.ccId, row.cardId, row.role);
        });
        await this.dataSource.query(
          `INSERT INTO "criminal_case_cards" ("id", "criminal_case_id", "card_id", "role", "source")
           VALUES ${placeholders.join(', ')}
           ON CONFLICT ("criminal_case_id", "card_id") DO UPDATE
           SET "role" = CASE
             WHEN "criminal_case_cards"."role" = 'UNKNOWN' AND EXCLUDED."role" <> 'UNKNOWN'
               THEN EXCLUDED."role"
             ELSE "criminal_case_cards"."role"
           END`,
          values,
        );
        linkedCardsCount += chunk.length;
      }
    }

    // 2. Master `phones` upsert + `criminal_case_phones` bog'lash
    if (allPhoneNums.size > 0) {
      const phoneList = Array.from(allPhoneNums);
      const CHUNK = 500;
      for (let i = 0; i < phoneList.length; i += CHUNK) {
        const chunk = phoneList.slice(i, i + CHUNK);
        const values: unknown[] = [];
        const placeholders: string[] = [];
        chunk.forEach((num, idx) => {
          const base = idx * 4;
          placeholders.push(`($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4})`);
          values.push(
            crypto.randomUUID(),
            num,
            formatPhoneDisplay(num) || null,
            detectMobileOperator(num),
          );
        });
        await this.dataSource.query(
          `INSERT INTO "phones" ("id", "phone_number", "formatted_number", "operator")
           VALUES ${placeholders.join(', ')}
           ON CONFLICT ("phone_number") DO NOTHING`,
          values,
        );
      }

      const phoneIdMap = new Map<string, string>();
      for (let i = 0; i < phoneList.length; i += CHUNK) {
        const chunk = phoneList.slice(i, i + CHUNK);
        const rows = await this.phoneRepo.find({
          where: { phone_number: In(chunk) },
          select: { id: true, phone_number: true },
        });
        for (const r of rows) {
          phoneIdMap.set(r.phone_number, r.id);
        }
      }

      const phonePairMap = new Map<string, { ccId: string; phoneId: string }>();
      for (const e of entries) {
        for (const p of e.phoneNumbers) {
          const phoneId = phoneIdMap.get(p);
          if (phoneId) {
            phonePairMap.set(`${e.criminalCaseId}:${phoneId}`, {
              ccId: e.criminalCaseId,
              phoneId,
            });
          }
        }
      }
      const phonePairs = Array.from(phonePairMap.values());

      for (let i = 0; i < phonePairs.length; i += CHUNK) {
        const chunk = phonePairs.slice(i, i + CHUNK);
        const values: unknown[] = [];
        const placeholders: string[] = [];
        chunk.forEach((row, idx) => {
          const base = idx * 3;
          placeholders.push(`($${base + 1}, $${base + 2}, $${base + 3}, 'UNKNOWN', 'FABULA')`);
          values.push(crypto.randomUUID(), row.ccId, row.phoneId);
        });
        await this.dataSource.query(
          `INSERT INTO "criminal_case_phones" ("id", "criminal_case_id", "phone_id", "role", "source")
           VALUES ${placeholders.join(', ')}
           ON CONFLICT ("criminal_case_id", "phone_id") DO NOTHING`,
          values,
        );
        linkedPhonesCount += chunk.length;
      }
    }

    return { linkedCardsCount, linkedPhonesCount };
  }

  /**
   * `investigators` jadvalidagi lavozim qo'shilib qolgan F.I.O larni tozalaydi,
   * dublikatlarni birlashtiradi va `"Surishtiruvchi"` kabi shaxs nomi yo'q yozuvlarni olib tashlaydi.
   */
  async cleanInvestigators(): Promise<{ cleanedCount: number; removedBogusCount: number }> {
    const all = await this.investigatorRepo.find({ order: { created_at: 'ASC' } });
    let cleanedCount = 0;
    let removedBogusCount = 0;

    // Kanonik F.I.O (lowercase) -> saqlanib qoladigan Investigator ID
    const canonicalByLower = new Map<string, Investigator>();

    for (const inv of all) {
      const parsed = parseInvestigatorRawLabel(inv.full_name || '');

      // 1) Faqat umumiy lavozim (masalan "Surishtiruvchi") -> FK larni NULL qilib o'chiramiz
      if (!parsed.fullName) {
        await this.dataSource.query(
          `UPDATE "criminal_cases" SET "investigator_id" = NULL WHERE "investigator_id" = $1`,
          [inv.id],
        );
        await this.investigatorRepo.delete(inv.id);
        removedBogusCount++;
        continue;
      }

      const key = `${inv.investigating_organ_id || ''}::${inv.district_id || ''}::${parsed.fullName.toLowerCase()}`;
      const existingCanon = canonicalByLower.get(key);

      if (existingCanon && existingCanon.id !== inv.id) {
        // Dublikat tergovchini kanonik yozuvga birlashtiramiz
        await this.dataSource.query(
          `UPDATE "criminal_cases" SET "investigator_id" = $1 WHERE "investigator_id" = $2`,
          [existingCanon.id, inv.id],
        );
        if (!existingCanon.position && (inv.position || parsed.position)) {
          existingCanon.position = inv.position || parsed.position;
          await this.investigatorRepo.save(existingCanon);
        }
        await this.investigatorRepo.delete(inv.id);
        cleanedCount++;
        continue;
      }

      if (parsed.fullName !== inv.full_name || (!inv.position && parsed.position)) {
        inv.full_name = parsed.fullName;
        if (!inv.position && parsed.position) {
          inv.position = parsed.position;
        }
        await this.investigatorRepo.save(inv);
        cleanedCount++;
      }

      canonicalByLower.set(key, inv);
    }

    return { cleanedCount, removedBogusCount };
  }

  /**
   * Bir xil karta 3+ ta turli jabrlanuvchining ishida VICTIM sifatida takrorlansa
   * (masalan tergovchining copy-paste xatosi) ma'lumot sifati ogohlantirishini belgilaydi.
   */
  async refreshDataQualityWarnings(): Promise<number> {
    return this.dataSource.transaction(async (manager) => {
      await manager.query(`
        UPDATE "criminal_cases"
        SET "has_data_quality_warning" = false, "data_quality_notes" = NULL
        WHERE "is_deleted" = false AND "has_data_quality_warning" = true;
      `);

      const flagged = await manager.query<Array<{ id: string }>>(`
        WITH suspect_copy_paste AS (
          SELECT
            ccc.card_id,
            c.card_number,
            COUNT(DISTINCT cc.id) AS case_cnt,
            COUNT(DISTINCT COALESCE(NULLIF(LOWER(TRIM(cc.victim_full_name)), ''), cc.id::text)) AS victim_cnt
          FROM "criminal_case_cards" ccc
          JOIN "criminal_cases" cc ON cc.id = ccc.criminal_case_id AND cc.is_deleted = false
          JOIN "cards" c ON c.id = ccc.card_id
          WHERE ccc.role IN ('VICTIM', 'UNKNOWN')
          GROUP BY ccc.card_id, c.card_number
          HAVING COUNT(DISTINCT cc.id) >= 3
             AND COUNT(DISTINCT COALESCE(NULLIF(LOWER(TRIM(cc.victim_full_name)), ''), cc.id::text)) >= 3
        ),
        targets AS (
          SELECT
            ccc.criminal_case_id,
            STRING_AGG(DISTINCT (scp.card_number || ' (' || scp.case_cnt || ' ta ishda)'), ', ') AS note
          FROM "criminal_case_cards" ccc
          JOIN suspect_copy_paste scp ON scp.card_id = ccc.card_id
          GROUP BY ccc.criminal_case_id
        )
        UPDATE "criminal_cases" cc
        SET
          "has_data_quality_warning" = true,
          "data_quality_notes" = LEFT('Karta bir nechta jabrlanuvchida takrorlangan (copy-paste tekshiruvi): ' || t.note, 255)
        FROM targets t
        WHERE cc.id = t.criminal_case_id AND cc.is_deleted = false
        RETURNING cc.id;
      `);

      return flagged.length;
    });
  }

  /**
   * Bazadagi barcha faol `criminal_cases` yozuvlarini qayta tahlil qilib boyitadi:
   * - Tergovchilar tozalanadi
   * - Protsessual bosqich va `is_solved` yangilanadi
   * - Zarar summasi, `crime_method_id`, platforma, jabrlanuvchi F.I.O/tug'ilgan sana, `102/112` ajratiladi
   * - Master `cards` va `phones` jadvallariga M:N bog'lanadi
   * - Copy-paste / ma'lumot sifati anomaliyalari belgilanadi
   */
  /** HTTP orqali boshlangan, lekin fonda ishlaydigan ish: source=JOB, foydalanuvchi va request_id saqlanadi. */
  async reanalyzeAll(): Promise<ReanalyzeCriminalCasesResult> {
    return runInheritingContext('JOB', async () => {
      const startedAt = Date.now();
      try {
        const result = await this.reanalyzeAllInner();
        await this.logReanalyzeSummary('COMPLETED', startedAt, result, null);
        return result;
      } catch (err) {
        await this.logReanalyzeSummary(
          'FAILED',
          startedAt,
          null,
          err instanceof Error ? err.message : String(err),
        );
        throw err;
      }
    });
  }

  private async logReanalyzeSummary(
    status: 'COMPLETED' | 'FAILED',
    startedAt: number,
    result: ReanalyzeCriminalCasesResult | null,
    error: string | null,
  ): Promise<void> {
    if (!this.auditService) return;
    const ctx = getAuditContext();
    await this.auditService.logJobSummary({
      job_type: 'criminal_cases_reanalyze',
      job_id: ctx?.request_id ?? crypto.randomUUID(),
      source: 'JOB',
      status,
      user: ctx ? { sub: ctx.user_id, username: ctx.username, role: ctx.role } : null,
      counts: result
        ? {
            analyzed: result.totalAnalyzed,
            cards: result.linkedCardsCount,
            phones: result.linkedPhonesCount,
          }
        : {},
      error,
      duration_ms: Date.now() - startedAt,
    });
  }

  private async reanalyzeAllInner(): Promise<ReanalyzeCriminalCasesResult> {
    if (this.isReanalyzing) {
      throw new ConflictException('Qayta tahlil qilish jarayoni allaqachon ketmoqda');
    }
    this.isReanalyzing = true;
    try {
      this.logger.log('Qo‘zg‘atilgan jinoyatlarni to‘liq qayta tahlil qilish boshlandi...');

      const { cleanedCount, removedBogusCount } = await this.cleanInvestigators();
      const methodMap = await this.getCrimeMethodCodeMap();

      const totalRowRes = await this.criminalCaseRepo.count({ where: { is_deleted: false } });
      const BATCH = 500;

      let totalAnalyzed = 0;
      let solvedCount = 0;
      let withDamageCount = 0;
      let withMethodCount = 0;
      let withVictimCount = 0;
      let linkedCardsCount = 0;
      let linkedPhonesCount = 0;

      const detectedLinks = await loadDetectedLinks(this.dataSource.manager);

      for (let offset = 0; offset < totalRowRes; offset += BATCH) {
        const batch = await this.criminalCaseRepo.find({
          where: { is_deleted: false },
          relations: {
            crime: true,
            district: true,
            neighborhood: true,
            investigating_organ: true,
            investigator: true,
          },
          order: { id: 'ASC' },
          skip: offset,
          take: BATCH,
        });
        if (batch.length === 0) break;

        const syncEntries: Array<{
          criminalCaseId: string;
          cards: ExtractedCardMention[];
          phoneNumbers: string[];
        }> = [];

        const toSave: CriminalCase[] = [];

        for (const cc of batch) {
          const { proceduralStage, isSolved } = deriveProceduralStageAndSolved({
            solvedRaw: cc.solved_raw,
            investigationResult: cc.investigation_result,
            cardApprovalStatus: cc.card_approval_status,
          });

          const insights = analyzeCriminalCaseFabula(
            cc.fabula,
            cc.crime?.article || cc.crime_article_raw,
          );

          cc.procedural_stage = proceduralStage;
          // Hodim yoki modda bo'yicha qo'yilgan belgini qayta tahlil o'zgartirmaydi
          const link = detectedLinks.get(cc.id);
          if (link?.source === 'STAFF' && !link.active) {
            cc.procedural_stage = reconcileProceduralStageWithSolved(proceduralStage, false);
            cc.is_solved = false;
          } else {
            cc.is_solved = resolveSolved(isSolved, link).isSolved;
          }
          cc.extracted_card_numbers = insights.cardNumbers;
          cc.extracted_phone_numbers = insights.phoneNumbers;
          cc.damage_amount =
            insights.damageAmount !== null ? insights.damageAmount.toFixed(2) : cc.damage_amount;
          cc.damage_currency =
            insights.damageAmount !== null ? insights.damageCurrency : cc.damage_currency || 'UZS';
          cc.crime_method_id = insights.crimeMethodCode
            ? methodMap.get(insights.crimeMethodCode.toLowerCase()) || cc.crime_method_id
            : cc.crime_method_id;
          cc.platform = insights.platform || cc.platform;
          cc.appeal_channel = insights.appealChannel || cc.appeal_channel;
          cc.appeal_number_raw = insights.appealNumberRaw || cc.appeal_number_raw;
          const prevVictimName = cc.victim_full_name;
          const prevVictimBirth = cc.victim_birth_date;
          cc.victim_full_name = insights.victimFullName || cc.victim_full_name;
          cc.victim_birth_date = insights.victimBirthDate || cc.victim_birth_date;
          // Ism/sana o'zgargan bo'lsa eski bog'lanish yaroqsiz: import kabi qayta moslanadi (topilmasa NULL)
          if (
            !cc.victim_citizen_id ||
            prevVictimName !== cc.victim_full_name ||
            prevVictimBirth !== cc.victim_birth_date
          ) {
            cc.victim_citizen_id = await findVictimCitizenId(
              this.criminalCaseRepo.manager,
              cc.victim_full_name,
              cc.victim_birth_date,
            );
          }
          cc.fabula_search_latin = buildCriminalCaseSearchLatin({
            case_number: cc.case_number,
            external_stat_id: cc.external_stat_id,
            previous_case_numbers: cc.previous_case_numbers,
            fabula: cc.fabula,
            investigator_raw: cc.investigator_raw,
            investigator_name: cc.investigator?.full_name,
            organ_name: cc.investigating_organ?.name,
            district_name: cc.district?.name,
            neighborhood_name: cc.neighborhood?.name,
            crime_article: cc.crime?.article || cc.crime_article_raw,
            officer_notes: cc.officer_notes,
            victim_full_name: cc.victim_full_name,
            appeal_number_raw: cc.appeal_number_raw,
          });

          toSave.push(cc);
          if (insights.cards.length > 0 || insights.phoneNumbers.length > 0) {
            syncEntries.push({
              criminalCaseId: cc.id,
              cards: insights.cards,
              phoneNumbers: insights.phoneNumbers,
            });
          }

          totalAnalyzed++;
          if (cc.is_solved) solvedCount++;
          if (cc.damage_amount !== null) withDamageCount++;
          if (cc.crime_method_id) withMethodCount++;
          if (cc.victim_full_name) withVictimCount++;
        }

        // Relation ob'ektlarini tozalab tezda saqlaymiz (cascade xatolarini oldini olish uchun)
        await this.criminalCaseRepo.save(
          toSave.map((c) => ({
            id: c.id,
            procedural_stage: c.procedural_stage,
            is_solved: c.is_solved,
            extracted_card_numbers: c.extracted_card_numbers,
            extracted_phone_numbers: c.extracted_phone_numbers,
            damage_amount: c.damage_amount,
            damage_currency: c.damage_currency,
            crime_method_id: c.crime_method_id,
            platform: c.platform,
            appeal_channel: c.appeal_channel,
            appeal_number_raw: c.appeal_number_raw,
            victim_full_name: c.victim_full_name,
            victim_birth_date: c.victim_birth_date,
            fabula_search_latin: c.fabula_search_latin,
          })),
          { chunk: 100 },
        );
        await syncDetectedLinks(
          this.dataSource.manager,
          toSave.map((c) => c.id),
          'REPORT',
        );

        const synced = await this.syncCardsAndPhonesForCases(syncEntries);
        linkedCardsCount += synced.linkedCardsCount;
        linkedPhonesCount += synced.linkedPhonesCount;
      }

      const dataQualityWarningsCount = await this.refreshDataQualityWarnings();

      const summary: ReanalyzeCriminalCasesResult = {
        totalAnalyzed,
        solvedCount,
        withDamageCount,
        withMethodCount,
        withVictimCount,
        linkedCardsCount,
        linkedPhonesCount,
        cleanedInvestigatorsCount: cleanedCount,
        removedBogusInvestigatorsCount: removedBogusCount,
        dataQualityWarningsCount,
      };

      this.logger.log(`Qayta tahlil yakunlandi: ${JSON.stringify(summary)}`);
      return summary;
    } finally {
      this.isReanalyzing = false;
    }
  }
}

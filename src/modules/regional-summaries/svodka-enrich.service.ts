import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import PizZip from 'pizzip';
import type { Repository } from 'typeorm';

import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { getAllowedDistrictIds } from '../../common/utils/district-scope.util';
import type { ReportScript } from '../appeals-report/appeals-report.util';
import { User } from '../users/user.entity';
import { RegionalSummariesService, type SummaryAuditCtx } from './regional-summaries.service';
import {
  bodyBlocks,
  buildAppealsSectionXml,
  convertTextsToLatin,
  districtKeyFromName,
  type EnrichCandidate,
  enrichDocumentXml,
  type EnrichStats,
  matchNumber,
  type NumberMatch,
  parseItSection,
  type SvodkaEntry,
} from './svodka-enrich.util';

/**
 * Raqam prefiksi -> tuman: tizimdagi arizalarda shu prefiks bilan eng ko'p uchragan tuman.
 * ("M0110401" -> Qarshi sh.). Svodkadagi tuman sarlavhasini prefiksga aylantirish uchun.
 */
const PREFIX_DISTRICTS_SQL = `
SELECT DISTINCT ON (pre) pre, d.name AS district
FROM (
  SELECT split_part(application_number, '/', 1) AS pre, district_id, count(*) AS n
  FROM applications
  WHERE is_deleted = false AND district_id IS NOT NULL AND application_number LIKE '%/%'
  GROUP BY 1, 2
) t
JOIN districts d ON d.id = t.district_id
ORDER BY pre, n DESC
`;

/** Svodkadagi E-raqamlarga mos (shu yildagi) barcha arizalar, har qanday prefiks bilan */
const CANDIDATES_SQL = `
SELECT
  a.application_number,
  split_part(a.application_number, '/', 1) AS prefix,
  ltrim(substring(a.application_number FROM '-([0-9]+)$'), '0') AS number,
  c.full_name AS citizen_name,
  COALESCE((
    SELECT json_agg(DISTINCT cd.card_number) FROM transfers t
    JOIN cards cd ON cd.id IN (t.sender_card_id, t.receiver_card_id, t.card_id)
    WHERE t.application_id = a.id AND cd.card_number IS NOT NULL
  ), '[]'::json) AS cards,
  cm.name AS crime_method,
  cr.title AS crime_title,
  a.repeat_type,
  oc.name AS occupation,
  ocat.name AS occupation_category,
  wp.name AS workplace,
  COALESCE(NULLIF(trim(a.work_position), ''), NULLIF(trim(c.work_position), '')) AS work_position,
  a.officer_notes,
  aw.name AS awareness,
  a.awareness_note,
  COALESCE((
    SELECT sum(t.amount) FROM transfers t
    WHERE t.application_id = a.id AND t.is_transit = false AND t.parent_transfer_id IS NULL
      AND COALESCE(t.currency, 'UZS') = 'UZS'
  ), 0) + COALESCE((
    SELECT sum(x.amount) FROM application_damages x
    WHERE x.application_id = a.id AND COALESCE(x.currency, 'UZS') = 'UZS'
  ), 0) AS damage_uzs,
  (
    SELECT string_agg(to_char(s.total, 'FM999999999990.00') || ' ' || s.currency, ' + ')
    FROM (
      SELECT currency, sum(amount) AS total FROM (
        SELECT t.currency, t.amount FROM transfers t
        WHERE t.application_id = a.id AND t.is_transit = false AND t.parent_transfer_id IS NULL
        UNION ALL
        SELECT x.currency, x.amount FROM application_damages x WHERE x.application_id = a.id
      ) u
      WHERE COALESCE(currency, 'UZS') <> 'UZS' AND amount IS NOT NULL
      GROUP BY currency
    ) s
  ) AS damage_other
FROM applications a
LEFT JOIN citizens c ON c.id = a.citizen_id
LEFT JOIN crime_methods cm ON cm.id = a.crime_method_id
LEFT JOIN crimes cr ON cr.id = a.crime_id
LEFT JOIN occupations oc ON oc.id = c.occupation_id
LEFT JOIN occupation_categories ocat ON ocat.id = c.occupation_category_id
LEFT JOIN workplaces wp ON wp.id = COALESCE(a.workplace_id, c.workplace_id)
LEFT JOIN awareness_statuses aw ON aw.id = a.awareness_status_id
WHERE a.is_deleted = false
  AND a.application_number LIKE '%/' || $1 || '-%'
  AND ltrim(substring(a.application_number FROM '-([0-9]+)$'), '0') = ANY($2::text[])
  AND ($3::uuid[] IS NULL OR a.district_id = ANY($3::uuid[]))
`;

type RawCandidate = Omit<EnrichCandidate, 'damage_uzs'> & { damage_uzs: string | number | null };

export interface EnrichedFile {
  buffer: Buffer;
  fileName: string;
  stats: EnrichStats;
}

@Injectable()
export class SvodkaEnrichService {
  constructor(
    private readonly summaries: RegionalSummariesService,
    @InjectRepository(User)
    private readonly usersRepo: Repository<User>,
  ) {}

  /**
   * part='appeals' — faqat IT murojaatlari bo'limi: sarlavha, sana va tizim jadvali
   * ("Мурожаатлар" hujjati bilan bir xil), keyin arizalar; aks holda to'liq svodka (o'zgarishsiz). Ikkalasida ham arizalar ostiga maydonlar qo'shiladi.
   */
  buildEnrichedFile(
    id: string,
    scriptRaw: string | undefined,
    partRaw: string | undefined,
    user: JwtAccessPayload,
    ctx: SummaryAuditCtx,
  ): Promise<EnrichedFile> {
    return this.build(id, partRaw === 'appeals' ? 'it-only' : 'full', scriptRaw, user, ctx);
  }

  /**
   * "Мурожаатлар" hujjati: shu sanadagi svodkadan faqat IT murojaatlari bo'limi
   * (asl ko'rinishda) + tepada jadval + har bir ariza ostida maydonlar.
   */
  async buildAppealsFile(
    date: string | undefined,
    scriptRaw: string | undefined,
    user: JwtAccessPayload,
    ctx: SummaryAuditCtx,
  ): Promise<EnrichedFile> {
    const id = await this.summaries.findLatestIdByDate(date || '', user);
    if (!id) {
      throw new NotFoundException('Bu sanaga viloyat svodkasi yuklanmagan');
    }
    return this.build(id, 'section', scriptRaw, user, ctx);
  }

  private async build(
    id: string,
    mode: 'full' | 'it-only' | 'section',
    scriptRaw: string | undefined,
    user: JwtAccessPayload,
    ctx: SummaryAuditCtx,
  ): Promise<EnrichedFile> {
    const script: ReportScript = scriptRaw === 'lotin' ? 'lotin' : 'krill';
    const { summary, buffer } = await this.summaries.loadCurrentFileBuffer(id, user);

    let zip: PizZip;
    try {
      zip = new PizZip(buffer);
    } catch {
      throw new BadRequestException('Svodka faylini o‘qib bo‘lmadi (.docx buzilgan)');
    }
    const docFile = zip.file('word/document.xml');
    if (!docFile) throw new BadRequestException('Svodka faylida word/document.xml topilmadi');
    const xml = docFile.asText();

    const section = parseItSection(bodyBlocks(xml));
    if (!section) {
      throw new BadRequestException(
        '“Ахборот технологиялари орқали содир этилган жиноят бўйича мурожаатлар” bo‘limi topilmadi',
      );
    }

    const matches = await this.matchEntries(section.entries, summary.summary_date, user);
    const date = String(summary.summary_date).slice(0, 10);
    const result =
      mode === 'full'
        ? enrichDocumentXml(xml, section, matches, script)
        : buildAppealsSectionXml(xml, section, matches, script, date);
    zip.file('word/document.xml', result.xml);
    if (script === 'lotin') this.convertOtherParts(zip);

    await this.summaries.logEnrichedDownload(user, ctx, summary, {
      mode,
      script,
      ...result.stats,
    });

    const dmy = date.split('-').reverse().join('.');
    const base = summary.file_name.replace(/\.docx$/i, '') || summary.title;
    const fileName =
      mode === 'full'
        ? `${base} (${script === 'lotin' ? 'kengaytirilgan, lotin' : 'кенгайтирилган'}).docx`
        : mode === 'it-only'
          ? `${base} (${script === 'lotin' ? 'arizalar, lotin' : 'аризалар'}).docx`
          : `${dmy} ${script === 'lotin' ? 'Murojaatlar' : 'Мурожаатлар'}.docx`;
    return {
      buffer: zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' }),
      fileName,
      stats: result.stats,
    };
  }

  /** Lotin variantida sarlavha/izoh qismlari ham o'giriladi */
  private convertOtherParts(zip: PizZip): void {
    for (const name of Object.keys(zip.files)) {
      if (/^word\/(header|footer|footnotes|endnotes)\d*\.xml$/.test(name)) {
        zip.file(name, convertTextsToLatin(zip.file(name)!.asText()));
      }
    }
  }

  private async matchEntries(
    entries: SvodkaEntry[],
    summaryDate: string,
    user: JwtAccessPayload,
  ): Promise<Map<SvodkaEntry, NumberMatch[]>> {
    const result = new Map<SvodkaEntry, NumberMatch[]>();
    const numbers = [...new Set(entries.flatMap((e) => e.numbers))];
    if (numbers.length === 0) return result;

    const scope = await getAllowedDistrictIds(this.usersRepo, user);
    const year = String(summaryDate).slice(0, 4);
    const manager = this.usersRepo.manager;

    const [prefixRows, rawCandidates] = await Promise.all([
      manager.query<Array<{ pre: string; district: string }>>(PREFIX_DISTRICTS_SQL),
      scope !== null && scope.length === 0
        ? Promise.resolve<RawCandidate[]>([])
        : manager.query<RawCandidate[]>(CANDIDATES_SQL, [year, numbers, scope]),
    ]);

    const prefixesByDistrict = new Map<string, Set<string>>();
    for (const r of prefixRows) {
      const key = districtKeyFromName(r.district);
      if (!prefixesByDistrict.has(key)) prefixesByDistrict.set(key, new Set());
      prefixesByDistrict.get(key)!.add(r.pre);
    }
    const candidates: EnrichCandidate[] = rawCandidates.map((c) => ({
      ...c,
      cards: Array.isArray(c.cards) ? c.cards : [],
      damage_uzs: Number(c.damage_uzs) || 0,
    }));

    for (const e of entries) {
      const expected = prefixesByDistrict.get(e.districtKey) ?? new Set<string>();
      result.set(
        e,
        e.numbers.map((n) => matchNumber(n, e.text, candidates, expected)),
      );
    }
    return result;
  }
}

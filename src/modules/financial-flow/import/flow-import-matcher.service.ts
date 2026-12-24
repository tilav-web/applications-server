import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';

import { formatTitleCase } from '../../../common/utils/name-formatter.util';
import { normalizeTerminalMerchantCode } from '../../../common/utils/terminal-merchant-code.util';
import { normalizeBankAlias } from '../../applications/transfers/banks/bank-alias.entity';
import { TransferRefsResolver } from '../../applications/transfers/transfer-refs.resolver';
import type { FlowDraft, FlowIssue, FlowRegistryRow } from './flow-import.types';
import type { ResolvedFlowEdge } from './flow-import.validator';
import { formatCard } from './parsers/excel-flow.parser';

export interface CardMatchInfo {
  card: string;
  exists: boolean;
  cardId: string | null;
  holderName: string | null;
  bankName: string | null;
  citizenId: string | null;
  citizenName: string | null;
  citizenPinfl: string | null;
  transferCount: number;
  applications: Array<{ id: string; number: string | null }>;
  applicationCount: number;
  phones: string[];
}

export interface BankMatchInfo {
  raw: string;
  bankId: string | null;
  bankName: string | null;
  via: 'alias' | 'name' | 'new';
}

export interface DuplicateCandidate {
  transferId: string;
  amount: number | null;
  at: string | null;
  sender: string | null;
  receiver: string | null;
  terminal: string | null;
  destinationType: string | null;
  destinationLabel: string | null;
  applicationId: string | null;
  applicationNumber: string | null;
  importBatchId: string | null;
  /** Nima uchun o'xshash deb topildi */
  reason: string;
}

export interface EdgeMatch {
  status: 'new' | 'exact' | 'similar';
  exact: DuplicateCandidate | null;
  similar: DuplicateCandidate[];
}

export type OwnerAction =
  'keep-db' | 'link-citizen' | 'create-citizen' | 'holder-name-only' | 'conflict' | 'none';

export interface OwnerMatch {
  card: string;
  action: OwnerAction;
  citizenId: string | null;
  citizenName: string | null;
  message: string | null;
}

export interface RootApplicationSuggestion {
  id: string;
  number: string | null;
  date: string | null;
  citizenName: string | null;
  districtId: string | null;
  districtName: string | null;
  /** Ushbu arizada jabrlanuvchi kartasi qanday uchraydi */
  matchedBy: 'victim-card' | 'transfer-sender';
}

export interface FileImportInfo {
  batchId: string;
  createdAt: string;
  createdBy: string | null;
  transferCount: number | null;
}

export interface FlowMatchResult {
  cards: Record<string, CardMatchInfo>;
  banks: Record<string, BankMatchInfo>;
  edges: Record<string, EdgeMatch>;
  owners: Record<string, OwnerMatch>;
  terminalsKnown: string[];
  merchantsKnown: string[];
  providersKnown: string[];
  rootSuggestions: Record<string, RootApplicationSuggestion[]>;
  fileImported: FileImportInfo | null;
  issues: FlowIssue[];
}

const EXACT_WINDOW_MS = 1_000;
const SIMILAR_WINDOW_MS = 2 * 60_000;
const DATE_TYPO_WINDOW_MS = 400 * 24 * 3600_000;
const TASHKENT_OFFSET_MS = 5 * 3600_000;

/** Toshkent vaqtida "DD.MM.YYYY" */
export function tashkentDate(ms: number): string {
  const d = new Date(ms + TASHKENT_OFFSET_MS).toISOString();
  return `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
}

/**
 * Ikki vaqt soat-daqiqasi bir xil (±1 daqiqa) va sanasining faqat bitta qismi (kun, oy yoki yil)
 * farq qiladi — masalan 22.11.2026 ↔ 22.12.2026. Qo'lda kiritishdagi xatoni ushlash uchun.
 */
export function isDateTypo(a: number, b: number): boolean {
  const da = new Date(a + TASHKENT_OFFSET_MS);
  const db = new Date(b + TASHKENT_OFFSET_MS);
  const clock = (d: Date) => d.getUTCHours() * 60 + d.getUTCMinutes();
  if (Math.abs(clock(da) - clock(db)) > 1) return false;
  const diff = [
    da.getUTCFullYear() !== db.getUTCFullYear(),
    da.getUTCMonth() !== db.getUTCMonth(),
    da.getUTCDate() !== db.getUTCDate(),
  ].filter(Boolean).length;
  return diff === 1;
}

let seq = 0;
function m(partial: Omit<FlowIssue, 'id'>): FlowIssue {
  seq += 1;
  return { id: `m${seq}`, ...partial };
}

function amountClose(a: number | null, b: number | null, ratio: number): boolean {
  if (a === null || b === null) return false;
  if (a === b) return true;
  return Math.abs(a - b) <= Math.max(a, b) * ratio;
}

function shortTime(iso: string | null): string {
  return iso ? iso.slice(0, 19).replace('T', ' ') : '—';
}

/**
 * Draft'ni baza bilan solishtiradi. Faqat O'QIYDI — hech narsa yaratmaydi.
 * Natija hodimga "bazada bor / yangi yaratiladi / ziddiyat" sifatida ko'rsatiladi
 * va commit'da qayta (tranzaksiya ichida) tekshiriladi.
 */
@Injectable()
export class FlowImportMatcherService {
  private readonly refs = new TransferRefsResolver();

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async match(
    draft: FlowDraft,
    edges: ResolvedFlowEdge[],
    manager: EntityManager = this.dataSource.manager,
  ): Promise<FlowMatchResult> {
    seq = 0;
    const issues: FlowIssue[] = [];
    const active = edges.filter((e) => !e.excluded);

    const allCards = new Set<string>();
    for (const e of active) {
      if (e.fromCard?.length === 16) allCards.add(e.fromCard);
      if (e.toCard?.length === 16) allCards.add(e.toCard);
    }
    for (const o of draft.owners) if (o.card.length === 16) allCards.add(o.card);

    const cards = await this.loadCards(manager, [...allCards]);
    const banks = await this.matchBanks(manager, draft);
    const edgeMatches = await this.matchDuplicates(manager, active, cards, draft.registry ?? []);
    const owners = await this.matchOwners(manager, draft, cards, issues);
    const rootSuggestions = await this.suggestApplications(manager, draft.roots);
    const fileImported = await this.findImportedFile(manager, draft.source.sha256);

    const terminals = [
      ...new Set(active.map((e) => normalizeTerminalMerchantCode(e.terminal)).filter(Boolean)),
    ] as string[];
    const merchants = [
      ...new Set(active.map((e) => normalizeTerminalMerchantCode(e.merchantId)).filter(Boolean)),
    ] as string[];
    const terminalsKnown = terminals.length
      ? (
          await manager.query<Array<{ code: string }>>(
            `SELECT code FROM payment_terminals WHERE code = ANY($1)`,
            [terminals],
          )
        ).map((r) => r.code)
      : [];
    const merchantsKnown = merchants.length
      ? (
          await manager.query<Array<{ code: string }>>(
            `SELECT code FROM merchants WHERE code = ANY($1)`,
            [merchants],
          )
        ).map((r) => r.code)
      : [];
    const providerNames = [...new Set(active.map((e) => e.provider).filter(Boolean))] as string[];
    const providersKnown: string[] = [];
    if (providerNames.length) {
      const rows = await manager.query<
        Array<{
          name: string | null;
          code: string | null;
        }>
      >(`SELECT name, code FROM payment_providers`);
      const known = new Set(
        rows.flatMap((r) => [r.name?.toLowerCase(), r.code?.toLowerCase()]).filter(Boolean),
      );
      for (const p of providerNames) {
        const code = formatTitleCase(p)
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '_');
        if (known.has(p.toLowerCase()) || known.has(code)) providersKnown.push(p);
      }
    }

    // ── Masalalar ────────────────────────────────────────────────────────────
    if (fileImported) {
      issues.push(
        m({
          severity: 'error',
          code: 'FILE_ALREADY_IMPORTED',
          message: `Bu fayl ${shortTime(fileImported.createdAt)} da${fileImported.createdBy ? ` ${fileImported.createdBy} tomonidan` : ''} allaqachon yuklangan (${fileImported.transferCount ?? '?'} ta o'tkazma). Qayta yuklash uchun avvalgi importni bekor qiling.`,
        }),
      );
    }

    for (const e of active) {
      const em = edgeMatches[e.id];
      if (!em) continue;
      if (em.status === 'exact' && em.exact) {
        issues.push(
          m({
            severity: 'info',
            code: 'DUP_EXACT_DB',
            edgeId: e.id,
            message: em.exact.reason.startsWith('arizadagi')
              ? `${e.sourceRef.row}-qator ${em.exact.applicationNumber ?? ''}-arizadagi o'tkazmaga bog'lanadi (hodim kiritgan)${em.exact.receiver ? '' : ' — qabul qiluvchi karta fayldan yoziladi'}, keyingi zanjir shunga ulanadi`
              : `${e.sourceRef.row}-qator bazada aynan bor${em.exact.applicationNumber ? ` (${em.exact.applicationNumber}-ariza)` : ''}${em.exact.importBatchId ? ', avvalgi importdan' : ''} — qayta yaratilmaydi, mavjud yozuvga bog'lanadi`,
          }),
        );
      } else if (em.status === 'similar') {
        issues.push(
          m({
            severity: 'warning',
            code: 'DUP_SIMILAR_DB',
            edgeId: e.id,
            message: `${e.sourceRef.row}-qator bazadagi ${em.similar.length} ta o'tkazmaga o'xshaydi (${em.similar[0].reason}). Bu o'sha o'tkazmami yoki alohidami?`,
            decision: {
              kind: 'SIMILAR_TRANSFER',
              options: [
                ...em.similar.map((c) => ({
                  value: `SAME:${c.transferId}`,
                  label: `O'sha o'tkazma: ${formatCard(c.sender)} → ${c.receiver ? formatCard(c.receiver) : (c.destinationLabel ?? c.destinationType ?? '—')}, ${c.amount?.toLocaleString('ru-RU') ?? '—'} so'm, ${shortTime(c.at)}${c.applicationNumber ? `, ${c.applicationNumber}-ariza` : ''}`,
                })),
                { value: 'SEPARATE', label: "Alohida o'tkazma — yangi yozuv yaratilsin" },
              ],
            },
          }),
        );
      }
    }

    for (const [raw, b] of Object.entries(banks)) {
      if (b.via === 'new') {
        issues.push(
          m({
            severity: 'warning',
            code: 'BANK_NEW',
            message: `"${raw}" banki bazada topilmadi — yangi bank yaratiladi. Agar bu mavjud bankning boshqa nomi bo'lsa, Ma'lumotnomalar → Banklar bo'limida alias qo'shing.`,
          }),
        );
      }
    }

    // Kartaning boshqa zanjirlarda uchrashi — graf ularni bog'laydi (ma'lumot)
    for (const c of Object.values(cards)) {
      if (c.exists && c.applicationCount > 0) {
        issues.push(
          m({
            severity: 'info',
            code: 'CARD_IN_OTHER_CHAINS',
            card: c.card,
            message: `${formatCard(c.card)} bazada ${c.applicationCount} ta arizada uchraydi (${c.applications
              .slice(0, 3)
              .map((a) => a.number ?? 'raqamsiz')
              .join(', ')}${c.applicationCount > 3 ? ' …' : ''}) — grafda bog'lanadi`,
          }),
        );
      }
    }

    return {
      cards,
      banks,
      edges: edgeMatches,
      owners,
      terminalsKnown,
      merchantsKnown,
      providersKnown,
      rootSuggestions,
      fileImported,
      issues,
    };
  }

  private async loadCards(
    manager: EntityManager,
    numbers: string[],
  ): Promise<Record<string, CardMatchInfo>> {
    const out: Record<string, CardMatchInfo> = {};
    for (const n of numbers) {
      out[n] = {
        card: n,
        exists: false,
        cardId: null,
        holderName: null,
        bankName: null,
        citizenId: null,
        citizenName: null,
        citizenPinfl: null,
        transferCount: 0,
        applications: [],
        applicationCount: 0,
        phones: [],
      };
    }
    if (!numbers.length) return out;
    const rows = await manager.query<
      Array<{
        id: string;
        card_number: string;
        full_name: string | null;
        citizen_id: string | null;
        citizen_name: string | null;
        citizen_pinfl: string | null;
        bank_name: string | null;
        transfer_count: number;
        apps: Array<{ id: string; number: string | null }>;
        phones: string[];
      }>
    >(
      `SELECT c.id, c.card_number, c.full_name, c.citizen_id,
              ci.full_name AS citizen_name, ci.pinfl AS citizen_pinfl, b.name AS bank_name,
              (SELECT count(*)::int FROM transfers t WHERE t.sender_card_id = c.id OR t.receiver_card_id = c.id) AS transfer_count,
              (SELECT coalesce(json_agg(x), '[]') FROM (
                 SELECT DISTINCT a.id, a.application_number AS number
                 FROM applications a
                 WHERE a.is_deleted = false AND (
                   a.card_id = c.id OR EXISTS (
                     SELECT 1 FROM transfers t
                     WHERE t.application_id = a.id AND (t.sender_card_id = c.id OR t.receiver_card_id = c.id)
                   )
                 )
                 LIMIT 20
              ) x) AS apps,
              (SELECT coalesce(array_agg(p.phone_number), '{}') FROM card_phones cp
                 JOIN phones p ON p.id = cp.phone_id WHERE cp.card_id = c.id) AS phones
         FROM cards c
         LEFT JOIN citizens ci ON ci.id = c.citizen_id
         LEFT JOIN banks b ON b.id = c.bank_id
        WHERE c.card_number = ANY($1)`,
      [numbers],
    );
    for (const r of rows) {
      const apps = Array.isArray(r.apps) ? r.apps : [];
      out[r.card_number] = {
        card: r.card_number,
        exists: true,
        cardId: r.id,
        holderName: r.full_name,
        bankName: r.bank_name,
        citizenId: r.citizen_id,
        citizenName: r.citizen_name,
        citizenPinfl: r.citizen_pinfl,
        transferCount: Number(r.transfer_count) || 0,
        applications: apps,
        applicationCount: apps.length,
        phones: Array.isArray(r.phones) ? r.phones : [],
      };
    }
    return out;
  }

  private async matchBanks(
    manager: EntityManager,
    draft: FlowDraft,
  ): Promise<Record<string, BankMatchInfo>> {
    const names = new Set<string>();
    for (const n of draft.nodes) if (n.bank) names.add(n.bank.trim());
    for (const o of draft.owners) if (o.bank) names.add(o.bank.trim());
    const out: Record<string, BankMatchInfo> = {};
    if (!names.size) return out;
    const allBanks = await manager.query<Array<{ id: string; name: string }>>(
      `SELECT id, name FROM banks WHERE name IS NOT NULL`,
    );
    const nameById = new Map(allBanks.map((b) => [b.id, b.name]));
    for (const raw of names) {
      if (!raw) continue;
      const key = normalizeBankAlias(raw);
      const aliasId = await this.refs.findBankIdByAlias(manager, raw);
      if (aliasId) {
        const exactName = allBanks.find((b) => b.name.toLowerCase() === raw.toLowerCase());
        out[raw] = {
          raw,
          bankId: aliasId,
          bankName: nameById.get(aliasId) ?? null,
          via: exactName ? 'name' : 'alias',
        };
        continue;
      }
      const exact = allBanks.find(
        (b) =>
          b.name.toLowerCase() === raw.toLowerCase() || (key && normalizeBankAlias(b.name) === key),
      );
      out[raw] = exact
        ? { raw, bankId: exact.id, bankName: exact.name, via: 'name' }
        : { raw, bankId: null, bankName: null, via: 'new' };
    }
    return out;
  }

  private async matchDuplicates(
    manager: EntityManager,
    edges: ResolvedFlowEdge[],
    cards: Record<string, CardMatchInfo>,
    registry: readonly FlowRegistryRow[] = [],
  ): Promise<Record<string, EdgeMatch>> {
    const out: Record<string, EdgeMatch> = {};
    for (const e of edges) out[e.id] = { status: 'new', exact: null, similar: [] };

    const senderNums = [
      ...new Set(
        edges.map((e) => e.fromCard).filter((c): c is string => Boolean(c && cards[c]?.exists)),
      ),
    ];
    // Excel reyestridagi (jabrlanuvchi aytgan) vaqt — arizadagi yozuv odatda shu vaqt bilan kiritiladi
    const registryTimes = new Map<string, number[]>();
    for (const r of registry) {
      if (!r.matchedEdgeId || !r.at) continue;
      const t = Date.parse(r.at);
      if (Number.isFinite(t))
        registryTimes.set(r.matchedEdgeId, [...(registryTimes.get(r.matchedEdgeId) ?? []), t]);
    }
    const times = [
      ...edges.map((e) => (e.at ? Date.parse(e.at) : NaN)),
      ...[...registryTimes.values()].flat(),
    ].filter((t) => Number.isFinite(t));
    if (!senderNums.length || !times.length) return out;
    const from = new Date(Math.min(...times) - 24 * 3600_000).toISOString();
    const to = new Date(Math.max(...times) + 24 * 3600_000).toISOString();
    // Sanasi xato kiritilgan (masalan, oy) yozuvlar uchun: summa aynan bir xil bo'lsa ±13 oy
    const farFrom = new Date(Math.min(...times) - DATE_TYPO_WINDOW_MS).toISOString();
    const farTo = new Date(Math.max(...times) + DATE_TYPO_WINDOW_MS).toISOString();
    const amounts = [...new Set(edges.map((e) => e.amount).filter((a): a is number => a !== null))];

    const rows = await manager.query<
      Array<{
        id: string;
        amount: number | null;
        transfer_at: Date | string | null;
        destination_type: string | null;
        destination_label: string | null;
        application_id: string | null;
        application_number: string | null;
        import_batch_id: string | null;
        sender: string | null;
        receiver: string | null;
        terminal: string | null;
      }>
    >(
      `SELECT t.id, t.amount::float AS amount, t.transfer_at, t.destination_type, t.destination_label,
              t.application_id, a.application_number, t.import_batch_id,
              sc.card_number AS sender, rc.card_number AS receiver, pt.code AS terminal
         FROM transfers t
         JOIN cards sc ON sc.id = t.sender_card_id
         LEFT JOIN cards rc ON rc.id = t.receiver_card_id
         LEFT JOIN payment_terminals pt ON pt.id = t.payment_terminal_id
         LEFT JOIN applications a ON a.id = t.application_id
        WHERE sc.card_number = ANY($1)
          AND (t.transfer_at BETWEEN $2 AND $3
               OR (t.amount = ANY($4::numeric[]) AND t.transfer_at BETWEEN $5 AND $6))`,
      [senderNums, from, to, amounts, farFrom, farTo],
    );

    const bySender = new Map<string, typeof rows>();
    for (const r of rows) {
      if (!r.sender) continue;
      const list = bySender.get(r.sender) ?? [];
      list.push(r);
      bySender.set(r.sender, list);
    }

    const usedExact = new Set<string>();
    for (const e of edges) {
      if (!e.fromCard || !e.at || e.amount === null) continue;
      const list = bySender.get(e.fromCard);
      if (!list?.length) continue;
      const t = Date.parse(e.at);
      const termCode = normalizeTerminalMerchantCode(e.terminal);
      const sameTarget = (r: (typeof rows)[number]) =>
        e.targetKind === 'CARD'
          ? r.receiver === e.toCard
          : (termCode && r.terminal === termCode) ||
            (!r.receiver && r.destination_type === e.targetKind);

      const toCandidate = (r: (typeof rows)[number], reason: string): DuplicateCandidate => ({
        transferId: r.id,
        amount: r.amount,
        at: r.transfer_at ? new Date(r.transfer_at).toISOString() : null,
        sender: r.sender,
        receiver: r.receiver,
        terminal: r.terminal,
        destinationType: r.destination_type,
        destinationLabel: r.destination_label,
        applicationId: r.application_id,
        applicationNumber: r.application_number,
        importBatchId: r.import_batch_id,
        reason,
      });

      let exact: DuplicateCandidate | null = null;
      const similar: DuplicateCandidate[] = [];
      const altTimes = registryTimes.get(e.id) ?? [];
      for (const r of list) {
        const rt = r.transfer_at ? new Date(r.transfer_at).getTime() : NaN;
        if (!Number.isFinite(rt)) continue;
        const dt = Math.abs(rt - t);
        const target = sameTarget(r);
        // Arizada hodim qo'lda kiritgan birlamchi o'tkazma — oqimning tayanchi: jo'natuvchi va
        // summa bir xil, vaqt ±2 daqiqa (yoki reyestrdagi vaqt bilan), arizada qabul qiluvchi
        // ko'rsatilmagan yoki bir xil — avtomatik bog'lanadi, bo'sh maydonlar fayldan to'ldiriladi
        const dtAlt = Math.min(dt, ...altTimes.map((x) => Math.abs(rt - x)));
        if (
          !exact &&
          !usedExact.has(r.id) &&
          e.depth === 0 &&
          r.application_id &&
          !r.import_batch_id &&
          (target || !r.receiver) &&
          r.amount === e.amount &&
          dtAlt <= SIMILAR_WINDOW_MS
        ) {
          exact = toCandidate(
            r,
            r.receiver
              ? 'arizadagi o‘tkazma'
              : 'arizadagi o‘tkazma — qabul qiluvchi fayldan to‘ldiriladi',
          );
          continue;
        }
        if (
          !exact &&
          !usedExact.has(r.id) &&
          target &&
          r.amount === e.amount &&
          e.atPrecision === 'second' &&
          dt <= EXACT_WINDOW_MS
        ) {
          exact = toCandidate(r, 'aynan bir xil');
          continue;
        }
        if (target && amountClose(r.amount, e.amount, 0.01) && dt <= SIMILAR_WINDOW_MS) {
          similar.push(
            toCandidate(r, `qabul qiluvchi bir xil, vaqt farqi ${Math.round(dt / 1000)} s`),
          );
        } else if (r.amount === e.amount && dt <= SIMILAR_WINDOW_MS) {
          similar.push(
            toCandidate(
              r,
              r.receiver
                ? `summa bir xil, vaqt farqi ${Math.round(dt / 1000)} s, qabul qiluvchi boshqa`
                : `summa va vaqt bir xil, bazada qabul qiluvchi ko‘rsatilmagan`,
            ),
          );
        } else if (
          r.amount === e.amount &&
          dt > 24 * 3600_000 &&
          (target || !r.receiver) &&
          isDateTypo(rt, t)
        ) {
          // Summa va soat bir xil, sananing bitta qismi (kun / oy / yil) farq qiladi —
          // kiritishda xato bo'lishi mumkin; qarorni hodim qabul qiladi
          similar.push(
            toCandidate(
              r,
              `summa va soat bir xil, sana farq qiladi (${tashkentDate(rt)} ↔ ${tashkentDate(t)}) — kiritishda xato bo‘lishi mumkin`,
            ),
          );
        } else if (
          target &&
          r.amount === e.amount &&
          dt <= 24 * 3600_000 &&
          rt % 60_000 === 0 &&
          dt > SIMILAR_WINDOW_MS
        ) {
          // Bazadagi yozuv faqat sana/daqiqa aniqligida kiritilgan bo'lishi mumkin
          similar.push(toCandidate(r, 'summa va qabul qiluvchi bir xil, vaqt aniq emas'));
        }
      }
      if (exact) {
        usedExact.add(exact.transferId);
        out[e.id] = { status: 'exact', exact, similar: [] };
      } else if (similar.length) {
        out[e.id] = { status: 'similar', exact: null, similar: similar.slice(0, 5) };
      }
    }
    return out;
  }

  private async matchOwners(
    manager: EntityManager,
    draft: FlowDraft,
    cards: Record<string, CardMatchInfo>,
    issues: FlowIssue[],
  ): Promise<Record<string, OwnerMatch>> {
    const out: Record<string, OwnerMatch> = {};
    const pinfls = [
      ...new Set(draft.owners.map((o) => o.pinfl).filter((p): p is string => p?.length === 14)),
    ];
    const citizens = pinfls.length
      ? await manager.query<
          Array<{
            id: string;
            full_name: string | null;
            pinfl: string;
          }>
        >(`SELECT id, full_name, pinfl FROM citizens WHERE pinfl = ANY($1)`, [pinfls])
      : [];
    const citizenByPinfl = new Map(citizens.map((c) => [c.pinfl, c]));

    for (const o of draft.owners) {
      const db = cards[o.card];
      const ref = o.sources[0]?.cells[0]?.cell;
      if (o.pinfl && o.pinfl.length !== 14) {
        issues.push(
          m({
            severity: 'warning',
            code: 'PINFL_INVALID',
            card: o.card,
            cell: ref,
            message: `${formatCard(o.card)} egasining JSHSHIRi 14 raqam emas (${o.pinfl}) — e'tiborga olinmaydi`,
          }),
        );
      }
      const pinfl = o.pinfl?.length === 14 ? o.pinfl : null;

      if (db?.citizenId) {
        if (pinfl && db.citizenPinfl && db.citizenPinfl !== pinfl) {
          out[o.card] = {
            card: o.card,
            action: 'conflict',
            citizenId: db.citizenId,
            citizenName: db.citizenName,
            message: `Bazada karta egasi ${db.citizenName ?? '—'} (JSHSHIR ${db.citizenPinfl}), faylda ${o.fullName ?? '—'} (JSHSHIR ${pinfl})`,
          };
          issues.push(
            m({
              severity: 'warning',
              code: 'OWNER_CONFLICT_DB',
              card: o.card,
              cell: ref,
              message: `${formatCard(o.card)}: ${out[o.card].message}. Bazadagi ega o'zgartirilmaydi.`,
            }),
          );
        } else {
          out[o.card] = {
            card: o.card,
            action: 'keep-db',
            citizenId: db.citizenId,
            citizenName: db.citizenName,
            message: null,
          };
        }
        continue;
      }
      if (pinfl) {
        const c = citizenByPinfl.get(pinfl);
        out[o.card] = c
          ? {
              card: o.card,
              action: 'link-citizen',
              citizenId: c.id,
              citizenName: c.full_name,
              message: null,
            }
          : {
              card: o.card,
              action: 'create-citizen',
              citizenId: null,
              citizenName: o.fullName,
              message: null,
            };
        continue;
      }
      out[o.card] = o.fullName
        ? {
            card: o.card,
            action: 'holder-name-only',
            citizenId: null,
            citizenName: o.fullName,
            message: null,
          }
        : { card: o.card, action: 'none', citizenId: null, citizenName: null, message: null };
    }
    return out;
  }

  private async suggestApplications(
    manager: EntityManager,
    roots: string[],
  ): Promise<Record<string, RootApplicationSuggestion[]>> {
    const out: Record<string, RootApplicationSuggestion[]> = {};
    for (const r of roots) out[r] = [];
    if (!roots.length) return out;
    const rows = await manager.query<
      Array<{
        root: string;
        id: string;
        application_number: string | null;
        date: Date | string | null;
        district_id: string | null;
        district_name: string | null;
        citizen_name: string | null;
        matched_by: 'victim-card' | 'transfer-sender';
      }>
    >(
      `SELECT DISTINCT ON (root, a.id) root, a.id, a.application_number, a.date, a.district_id,
              d.name AS district_name, ci.full_name AS citizen_name, matched_by
         FROM (
           SELECT c.card_number AS root, a.id AS app_id, 'victim-card' AS matched_by
             FROM applications a JOIN cards c ON c.id = a.card_id
            WHERE c.card_number = ANY($1) AND a.is_deleted = false
           UNION ALL
           SELECT c.card_number, t.application_id, 'transfer-sender'
             FROM transfers t JOIN cards c ON c.id = t.sender_card_id
            WHERE c.card_number = ANY($1) AND t.application_id IS NOT NULL AND t.is_transit = false
         ) m
         JOIN applications a ON a.id = m.app_id AND a.is_deleted = false
         LEFT JOIN districts d ON d.id = a.district_id
         LEFT JOIN citizens ci ON ci.id = a.citizen_id
        ORDER BY root, a.id, matched_by DESC
        LIMIT 200`,
      [roots],
    );
    for (const r of rows) {
      (out[r.root] ??= []).push({
        id: r.id,
        number: r.application_number,
        date: r.date ? new Date(r.date).toISOString() : null,
        citizenName: r.citizen_name,
        districtId: r.district_id,
        districtName: r.district_name,
        matchedBy: r.matched_by,
      });
    }
    return out;
  }

  private async findImportedFile(
    manager: EntityManager,
    sha256: string,
  ): Promise<FileImportInfo | null> {
    const rows = await manager.query<
      Array<{
        id: string;
        created_at: Date | string;
        stats: Record<string, unknown> | null;
        who: string | null;
      }>
    >(
      `SELECT b.id, b.created_at, b.stats, trim(concat_ws(' ', u.last_name, u.first_name)) AS who
         FROM flow_import_batches b
         LEFT JOIN users u ON u.id = b.created_by
        WHERE b.file_sha256 = $1 AND b.status = 'COMMITTED'
        LIMIT 1`,
      [sha256],
    );
    const r = rows[0];
    if (!r) return null;
    const created = r.stats && typeof r.stats.created === 'number' ? r.stats.created : null;
    return {
      batchId: r.id,
      createdAt: new Date(r.created_at).toISOString(),
      createdBy: r.who || null,
      transferCount: created,
    };
  }
}

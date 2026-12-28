import { randomUUID } from 'node:crypto';

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, type EntityManager, In, Repository } from 'typeorm';

import { runWithUniqueSavepoint } from '../../../common/database/pg-savepoint.util';
import { Role } from '../../../common/enums/role.enum';
import { TransferDestinationType } from '../../../common/enums/transfer-destination-type.enum';
import { TransferStatus } from '../../../common/enums/transfer-status.enum';
import type { JwtAccessPayload } from '../../../common/types/jwt-payload.interface';
import { isDistrictScopedRole } from '../../../common/utils/district-scope.util';
import { formatUzbekName } from '../../../common/utils/name-formatter.util';
import { normalizeUzPhone } from '../../../common/utils/normalization.util';
import { Application } from '../../applications/application.entity';
import { Citizen } from '../../applications/citizens/citizen.entity';
import { clearDamageStatus } from '../../applications/damage-status.util';
import { Bank } from '../../applications/transfers/banks/bank.entity';
import { Card } from '../../applications/transfers/cards/card.entity';
import { Merchant } from '../../applications/transfers/merchants/merchant.entity';
import { PaymentProvider } from '../../applications/transfers/payment_providers/payment_provider.entity';
import { PaymentTerminal } from '../../applications/transfers/terminals/payment-terminal.entity';
import { Transfer } from '../../applications/transfers/transfer.entity';
import { TransferRefsResolver } from '../../applications/transfers/transfer-refs.resolver';
import { captureDirectWrite } from '../../audit/audit-change.capture';
import { IntelligenceSyncService } from '../../intelligence/intelligence-sync.service';
import { MinioService } from '../../minio/minio.service';
import { RedisService } from '../../redis/redis.service';
import { StatisticsCacheService } from '../../redis/statistics-cache.service';
import { User } from '../../users/user.entity';
import { FlowImportBatch, type FlowImportMode } from './entities/flow-import-batch.entity';
import type { FlowDraft, FlowImportUserInput, FlowIssue } from './flow-import.types';
import { applyUserInput, type ResolvedFlowEdge, validateEdges } from './flow-import.validator';
import {
  type CardMatchInfo,
  type EdgeMatch,
  FlowImportMatcherService,
  type FlowMatchResult,
  type OwnerMatch,
  type RootApplicationSuggestion,
} from './flow-import-matcher.service';
import { formatCard, parseExcelFlow } from './parsers/excel-flow.parser';
import { FlowOcrService } from './parsers/pdf/flow-ocr.service';
import { parsePdfFlow, PdfImageError } from './parsers/pdf/pdf-flow.parser';
import { encodePng } from './parsers/pdf/pdf-image.util';

const PREVIEW_TTL_SECONDS = 60 * 60;
const PREVIEW_KEY = (id: string) => `uvd:flow_import_preview:${id}`;
const PAGE_KEY = (id: string, page: number) => `uvd:flow_import_page:${id}:${page}`;
const PDF_MIME = 'application/pdf';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const ADMIN_ROLES: Role[] = [Role.SUPER_ADMIN, Role.ADMIN];

interface CachedPreview {
  draft: FlowDraft;
  ownerSub: string | null;
  minioKey: string | null;
  createdAt: string;
}

export type FlowEdgeStatus = 'new' | 'exists' | 'similar' | 'error' | 'excluded';

export interface FlowEdgeView extends ResolvedFlowEdge {
  status: FlowEdgeStatus;
  match: EdgeMatch | null;
  /** Bog'lanadigan mavjud o'tkazma (aniq nusxa yoki hodim "o'sha o'tkazma" degan) */
  linkTransferId: string | null;
  decision: string | null;
  applicationId: string | null;
  isTransit: boolean;
}

export interface FlowPreviewResult {
  previewId: string;
  expiresAt: string;
  source: FlowDraft['source'];
  sheets: FlowDraft['sheets'];
  /** PDF bo'lsa — sahifalar va bloklar (chap panelda rasm ustiga chiziladi) */
  pdf: FlowDraft['pdf'] | null;
  roots: string[];
  nodes: FlowDraft['nodes'];
  owners: FlowDraft['owners'];
  registry: FlowDraft['registry'];
  edges: FlowEdgeView[];
  cards: Record<string, CardMatchInfo>;
  banks: FlowMatchResult['banks'];
  ownerMatches: Record<string, OwnerMatch>;
  terminalsKnown: string[];
  merchantsKnown: string[];
  providersKnown: string[];
  rootSuggestions: Record<string, RootApplicationSuggestion[]>;
  rootApplications: Record<string, { id: string; number: string | null; canEdit: boolean } | null>;
  fileImported: FlowMatchResult['fileImported'];
  issues: FlowIssue[];
  summary: {
    total: number;
    toCreate: number;
    toLink: number;
    similarPending: number;
    withErrors: number;
    excluded: number;
    warnings: number;
    newCards: number;
    existingCards: number;
    newBanks: number;
    newCitizens: number;
    linkedCitizens: number;
    ownerConflicts: number;
    totalAmount: number;
    applications: number;
  };
  blockers: string[];
  canCommit: boolean;
}

export interface FlowCommitResult {
  batchId: string;
  created: number;
  linked: number;
  excluded: number;
  cardsCreated: number;
  citizensCreated: number;
  applicationIds: string[];
}

/** Bog'langan o'tkazmada fayldan to'ldirilishi mumkin bo'lgan (faqat bo'sh) ustunlar */
const BACKFILL_COLUMNS = [
  'sender_card_id',
  'receiver_card_id',
  'payment_terminal_id',
  'merchant_id',
  'payment_provider_id',
  'parent_transfer_id',
] as const;
type BackfillColumn = (typeof BACKFILL_COLUMNS)[number];
interface BackfillRecord {
  transferId: string;
  fields: Partial<Record<BackfillColumn, string>>;
}

@Injectable()
export class FlowImportService {
  private readonly logger = new Logger(FlowImportService.name);
  private readonly refs = new TransferRefsResolver();
  /** Redis bo'lmagan muhit uchun zaxira kesh */
  private readonly memoryCache = new Map<string, { value: CachedPreview; expires: number }>();
  /** PDF sahifa rasmlari (PNG) — Redis bo'lmasa zaxira */
  private readonly pageCache = new Map<string, { png: Buffer; expires: number }>();

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @InjectRepository(FlowImportBatch) private readonly batchRepo: Repository<FlowImportBatch>,
    @InjectRepository(User) private readonly userRepo: Repository<User>,
    private readonly matcher: FlowImportMatcherService,
    private readonly redis: RedisService,
    private readonly minio: MinioService,
    private readonly syncService: IntelligenceSyncService,
    private readonly statsCache: StatisticsCacheService,
    private readonly ocr: FlowOcrService,
  ) {}

  private async savePage(previewId: string, page: number, png: Buffer): Promise<void> {
    const ok = await this.redis
      .set(PAGE_KEY(previewId, page), png.toString('base64'), PREVIEW_TTL_SECONDS)
      .catch(() => null);
    if (!ok) {
      this.pageCache.set(PAGE_KEY(previewId, page), {
        png,
        expires: Date.now() + PREVIEW_TTL_SECONDS * 1000,
      });
    }
  }

  /** Ko'rib chiqish paytida PDF sahifasining PNG rasmi (faqat preview egasiga) */
  async getPreviewPage(
    previewId: string,
    page: number,
    currentUser?: JwtAccessPayload,
  ): Promise<Buffer> {
    const cached = await this.loadPreview(previewId, currentUser);
    const pages = cached.draft.pdf?.pages.length ?? 0;
    if (!Number.isInteger(page) || page < 0 || page >= pages) {
      throw new NotFoundException('Sahifa topilmadi');
    }
    const raw = await this.redis.get(PAGE_KEY(previewId, page)).catch(() => null);
    if (raw) return Buffer.from(raw, 'base64');
    const mem = this.pageCache.get(PAGE_KEY(previewId, page));
    if (mem && mem.expires > Date.now()) return mem.png;
    throw new NotFoundException('Sahifa rasmi muddati tugagan. Faylni qayta yuklang.');
  }

  private async dropPreview(previewId: string, cached: CachedPreview): Promise<void> {
    await this.dropPreview(previewId, cached);
    for (const p of cached.draft.pdf?.pages ?? []) {
      await this.redis.del(PAGE_KEY(previewId, p.index)).catch(() => 0);
      this.pageCache.delete(PAGE_KEY(previewId, p.index));
    }
  }

  // ── Kesh ──────────────────────────────────────────────────────────────────
  private async savePreview(id: string, value: CachedPreview): Promise<void> {
    const ok = await this.redis
      .set(PREVIEW_KEY(id), JSON.stringify(value), PREVIEW_TTL_SECONDS)
      .catch(() => null);
    if (!ok) {
      this.memoryCache.set(id, { value, expires: Date.now() + PREVIEW_TTL_SECONDS * 1000 });
    }
  }

  private async loadPreview(id: string, currentUser?: JwtAccessPayload): Promise<CachedPreview> {
    if (!/^[0-9a-f-]{36}$/i.test(id))
      throw new BadRequestException("Ko'rib chiqish identifikatori noto'g'ri");
    let value: CachedPreview | null = null;
    const raw = await this.redis.get(PREVIEW_KEY(id)).catch(() => null);
    if (raw) {
      value = JSON.parse(raw) as CachedPreview;
    } else {
      const mem = this.memoryCache.get(id);
      if (mem && mem.expires > Date.now()) value = mem.value;
    }
    if (!value) {
      throw new NotFoundException("Ko'rib chiqish muddati tugagan (1 soat). Faylni qayta yuklang.");
    }
    if (value.ownerSub && currentUser?.sub && value.ownerSub !== currentUser.sub) {
      throw new ForbiddenException('Bu import boshqa hodimga tegishli');
    }
    return value;
  }

  // ── Preview ───────────────────────────────────────────────────────────────
  async preview(
    buffer: Buffer,
    fileName: string,
    input: FlowImportUserInput,
    currentUser?: JwtAccessPayload,
  ): Promise<FlowPreviewResult> {
    const ext = fileName.toLowerCase().split('.').pop();
    if (ext !== 'xlsx' && ext !== 'pdf') {
      throw new BadRequestException('Faqat .xlsx (Excel) yoki .pdf fayl qabul qilinadi');
    }
    let draft: FlowDraft;
    let pngPages: Buffer[] = [];
    if (ext === 'pdf') {
      try {
        const parsed = await parsePdfFlow(buffer, fileName, this.ocr);
        draft = parsed.draft;
        pngPages = parsed.pages.map((p) => encodePng(p));
      } catch (err) {
        if (err instanceof PdfImageError) throw new BadRequestException(err.message);
        this.logger.warn(`PDF o'qilmadi: ${(err as Error).message}`);
        throw new BadRequestException(
          "PDF faylini o'qib bo'lmadi. Fayl buzilmaganini tekshiring yoki qayta eksport qiling.",
        );
      }
    } else {
      try {
        draft = await parseExcelFlow(buffer, fileName);
      } catch (err) {
        this.logger.warn(`Excel o'qilmadi: ${(err as Error).message}`);
        throw new BadRequestException(
          "Excel faylini o'qib bo'lmadi. Faylni Excel'da ochib qayta saqlang.",
        );
      }
    }

    let minioKey: string | null = `flow-imports/${draft.source.sha256}.${ext}`;
    try {
      await this.minio.uploadBuffer(
        buffer,
        minioKey,
        ext === 'pdf' ? PDF_MIME : XLSX_MIME,
        fileName,
      );
    } catch (err) {
      this.logger.warn(`Import fayli MinIO'ga saqlanmadi: ${(err as Error).message}`);
      minioKey = null;
    }

    const previewId = randomUUID();
    const cached: CachedPreview = {
      draft,
      ownerSub: currentUser?.sub ?? null,
      minioKey,
      createdAt: new Date().toISOString(),
    };
    await this.savePreview(previewId, cached);
    for (const [i, png] of pngPages.entries()) await this.savePage(previewId, i, png);
    return this.buildResult(previewId, cached, input, currentUser);
  }

  async revalidate(
    previewId: string,
    input: FlowImportUserInput,
    currentUser?: JwtAccessPayload,
  ): Promise<FlowPreviewResult> {
    const cached = await this.loadPreview(previewId, currentUser);
    return this.buildResult(previewId, cached, input, currentUser);
  }

  private async getPermissionContext(currentUser?: JwtAccessPayload) {
    if (!currentUser)
      return {
        canMutate: true,
        isDistrictOfficer: false,
        assignedDistrictIds: [] as string[],
        userId: null as string | null,
      };
    const u = await this.userRepo.findOne({
      where: { auth_id: currentUser.sub },
      relations: { assigned_districts: true },
    });
    const scoped = isDistrictScopedRole(currentUser.role);
    return {
      canMutate: currentUser.role !== Role.BOSS && currentUser.role !== Role.USER,
      isDistrictOfficer: scoped,
      assignedDistrictIds: scoped ? (u?.assigned_districts?.map((d) => d.id) ?? []) : [],
      userId: u?.id ?? null,
    };
  }

  private async buildResult(
    previewId: string,
    cached: CachedPreview,
    input: FlowImportUserInput,
    currentUser?: JwtAccessPayload,
    manager?: EntityManager,
  ): Promise<FlowPreviewResult> {
    const { draft } = cached;
    const edges = applyUserInput(draft, input);
    const excludedIds = new Set(edges.filter((e) => e.excluded).map((e) => e.id));
    const validation = validateEdges(edges);
    const match = await this.matcher.match(draft, edges, manager);

    // Parser masalalaridan chiqarilgan qatorlarnikini olib tashlash
    const parserIssues = draft.issues.filter((i) => !i.edgeId || !excludedIds.has(i.edgeId));
    const issues: FlowIssue[] = [...parserIssues, ...validation, ...match.issues];

    // Root → ariza (ruxsat bilan)
    const perm = await this.getPermissionContext(currentUser);
    const rootAssignments = input.rootAssignments ?? {};
    const appIds = [
      ...new Set(Object.values(rootAssignments).filter((v): v is string => Boolean(v))),
    ];
    const apps = appIds.length
      ? await (manager ?? this.dataSource.manager).query<
          Array<{ id: string; application_number: string | null; district_id: string | null }>
        >(
          `SELECT id, application_number, district_id FROM applications WHERE id = ANY($1) AND is_deleted = false`,
          [appIds],
        )
      : [];
    const appById = new Map(apps.map((a) => [a.id, a]));
    const rootApplications: FlowPreviewResult['rootApplications'] = {};
    for (const root of draft.roots) {
      const appId = rootAssignments[root] ?? null;
      if (!appId) {
        rootApplications[root] = null;
        continue;
      }
      const app = appById.get(appId);
      if (!app) {
        rootApplications[root] = null;
        issues.push({
          id: `a-missing-${root}`,
          severity: 'error',
          code: 'APPLICATION_FORBIDDEN',
          card: root,
          message: `${formatCard(root)} uchun tanlangan ariza topilmadi yoki o'chirilgan`,
        });
        continue;
      }
      const canEdit =
        perm.canMutate &&
        (!perm.isDistrictOfficer ||
          (app.district_id !== null && perm.assignedDistrictIds.includes(app.district_id)));
      rootApplications[root] = { id: app.id, number: app.application_number, canEdit };
      if (!canEdit) {
        issues.push({
          id: `a-forbidden-${root}`,
          severity: 'error',
          code: 'APPLICATION_FORBIDDEN',
          card: root,
          message: `${app.application_number ?? 'Tanlangan'} ariza sizga biriktirilmagan tumanga tegishli — unga o'tkazma qo'sha olmaysiz`,
        });
      }
      const suggested = (match.rootSuggestions[root] ?? []).some((s) => s.id === app.id);
      if (!suggested) {
        issues.push({
          id: `a-mismatch-${root}`,
          severity: 'warning',
          code: 'ROOT_NOT_IN_APPLICATION',
          card: root,
          message: `${formatCard(root)} kartasi ${app.application_number ?? 'tanlangan'} arizada jabrlanuvchi kartasi sifatida ko'rinmaydi — to'g'ri arizani tanlaganingizni tekshiring`,
        });
      }
    }

    const errorEdgeIds = new Set(
      issues.filter((i) => i.severity === 'error' && i.edgeId).map((i) => i.edgeId as string),
    );
    const decisions = input.decisions ?? {};

    const views: FlowEdgeView[] = edges.map((e) => {
      const em = match.edges[e.id] ?? null;
      const decision = decisions[e.id] ?? null;
      let status: FlowEdgeStatus = 'new';
      let linkTransferId: string | null = null;
      if (e.excluded) status = 'excluded';
      else if (errorEdgeIds.has(e.id)) status = 'error';
      else if (em?.status === 'exact' && em.exact) {
        status = 'exists';
        linkTransferId = em.exact.transferId;
      } else if (em?.status === 'similar') {
        if (
          decision?.startsWith('SAME:') &&
          em.similar.some((c) => `SAME:${c.transferId}` === decision)
        ) {
          status = 'exists';
          linkTransferId = decision.slice(5);
        } else if (decision === 'SEPARATE') {
          status = 'new';
        } else {
          status = 'similar';
        }
      }
      return {
        ...e,
        status,
        match: em,
        linkTransferId,
        decision,
        applicationId: e.rootCard ? (rootApplications[e.rootCard]?.id ?? null) : null,
        isTransit: e.depth > 0,
      };
    });

    const active = views.filter((v) => v.status !== 'excluded');
    const usedCards = new Set<string>();
    for (const v of active) {
      if (v.fromCard) usedCards.add(v.fromCard);
      if (v.toCard) usedCards.add(v.toCard);
    }
    const ownerMatchesUsed = Object.values(match.owners).filter((o) => usedCards.has(o.card));
    const newBanks = Object.values(match.banks).filter((b) => b.via === 'new').length;

    const summary: FlowPreviewResult['summary'] = {
      total: views.length,
      toCreate: active.filter((v) => v.status === 'new').length,
      toLink: active.filter((v) => v.status === 'exists').length,
      similarPending: active.filter((v) => v.status === 'similar').length,
      withErrors: active.filter((v) => v.status === 'error').length,
      excluded: views.length - active.length,
      warnings: issues.filter((i) => i.severity === 'warning').length,
      newCards: [...usedCards].filter((c) => !match.cards[c]?.exists).length,
      existingCards: [...usedCards].filter((c) => match.cards[c]?.exists).length,
      newBanks,
      newCitizens: new Set(
        ownerMatchesUsed
          .filter((o) => o.action === 'create-citizen')
          .map((o) => draft.owners.find((x) => x.card === o.card)?.pinfl ?? o.card),
      ).size,
      linkedCitizens: ownerMatchesUsed.filter((o) => o.action === 'link-citizen').length,
      ownerConflicts: ownerMatchesUsed.filter((o) => o.action === 'conflict').length,
      totalAmount: active
        .filter((v) => v.depth === 0 && v.amount !== null)
        .reduce((s, v) => s + (v.amount ?? 0), 0),
      applications: new Set(
        Object.values(rootApplications)
          .filter(Boolean)
          .map((a) => a!.id),
      ).size,
    };

    const blockers: string[] = [];
    if (match.fileImported) blockers.push('Bu fayl allaqachon yuklangan');
    if (summary.withErrors)
      blockers.push(
        `${summary.withErrors} ta qatorda xato bor — tuzating yoki importdan chiqaring`,
      );
    if (summary.similarPending)
      blockers.push(
        `${summary.similarPending} ta o'xshash o'tkazma bo'yicha qaror qabul qilinmagan`,
      );
    const fatal = issues.filter((i) => i.severity === 'error' && !i.edgeId);
    for (const f of fatal) blockers.push(f.message);
    if (!active.length) blockers.push("Saqlanadigan o'tkazma yo'q");
    if (!perm.canMutate) blockers.push("Sizda ma'lumot kiritish huquqi yo'q");

    return {
      previewId,
      expiresAt: new Date(Date.parse(cached.createdAt) + PREVIEW_TTL_SECONDS * 1000).toISOString(),
      source: draft.source,
      sheets: draft.sheets,
      pdf: draft.pdf ?? null,
      roots: draft.roots,
      nodes: draft.nodes,
      owners: draft.owners,
      registry: draft.registry,
      edges: views,
      cards: match.cards,
      banks: match.banks,
      ownerMatches: match.owners,
      terminalsKnown: match.terminalsKnown,
      merchantsKnown: match.merchantsKnown,
      providersKnown: match.providersKnown,
      rootSuggestions: match.rootSuggestions,
      rootApplications,
      fileImported: match.fileImported,
      issues,
      summary,
      blockers: [...new Set(blockers)],
      canCommit: blockers.length === 0,
    };
  }

  // ── Commit ────────────────────────────────────────────────────────────────
  async commit(
    previewId: string,
    input: FlowImportUserInput,
    currentUser?: JwtAccessPayload,
  ): Promise<FlowCommitResult> {
    const cached = await this.loadPreview(previewId, currentUser);
    const perm = await this.getPermissionContext(currentUser);
    if (!perm.canMutate) throw new ForbiddenException("Sizda ma'lumot kiritish huquqi yo'q");

    const result = await this.dataSource.transaction(async (manager) => {
      // Parallel importlar bir-birining dublikatini ko'rishi uchun ketma-ketlashtiriladi
      await manager.query(`SELECT pg_advisory_xact_lock(hashtext('uvd:flow_import'))`);

      // Tranzaksiya ichida qayta tekshirish (preview'dan keyin baza o'zgargan bo'lishi mumkin)
      const fresh = await this.buildResult(previewId, cached, input, currentUser, manager);
      if (!fresh.canCommit) {
        throw new ConflictException({
          message: `Saqlab bo'lmaydi: ${fresh.blockers.join('; ')}`,
          blockers: fresh.blockers,
        });
      }
      return this.writeImport(manager, cached, fresh, input, perm.userId);
    });

    // Tranzaksiyadan keyin: ariza zararlari va statistika
    for (const appId of result.applicationIds) {
      await this.syncService.syncApplicationById(appId).catch((err: Error) => {
        this.logger.warn(`Ariza ${appId} sinxronlanmadi: ${err.message}`);
      });
    }
    await this.statsCache
      .invalidate(['applications', 'criminal_cases'], { reason: 'flow-import' })
      .catch(() => undefined);
    await this.redis.del(PREVIEW_KEY(previewId)).catch(() => 0);
    this.memoryCache.delete(previewId);
    return result;
  }

  private async writeImport(
    manager: EntityManager,
    cached: CachedPreview,
    fresh: FlowPreviewResult,
    input: FlowImportUserInput,
    userId: string | null,
  ): Promise<FlowCommitResult> {
    const { draft } = cached;
    const cardRepo = manager.getRepository(Card);
    const bankRepo = manager.getRepository(Bank);
    const citizenRepo = manager.getRepository(Citizen);
    const transferRepo = manager.getRepository(Transfer);

    const rootAppIds = [
      ...new Set(
        Object.values(fresh.rootApplications)
          .filter(Boolean)
          .map((a) => a!.id),
      ),
    ];
    const mode: FlowImportMode = rootAppIds.length
      ? 'APPLICATION'
      : input.criminalCaseId
        ? 'CASE'
        : 'FREE';
    const active = fresh.edges.filter((e) => e.status !== 'excluded');

    const batch = await manager.getRepository(FlowImportBatch).save(
      manager.getRepository(FlowImportBatch).create({
        file_name: draft.source.fileName.slice(0, 255),
        file_sha256: draft.source.sha256,
        minio_key: cached.minioKey,
        source_kind: draft.source.kind,
        mode,
        application_id: rootAppIds.length === 1 ? rootAppIds[0] : null,
        criminal_case_id: input.criminalCaseId ?? null,
        status: 'COMMITTED',
        stats: null,
        decisions: {
          edits: (input.edits ?? []).map((ed) => {
            const edge = fresh.edges.find((e) => e.id === ed.edgeId);
            return {
              ...ed,
              original: edge?.edited?.[ed.field] ?? null,
              row: edge?.sourceRef.row ?? null,
            };
          }),
          excludedEdgeIds: input.excludedEdgeIds ?? [],
          decisions: input.decisions ?? {},
          rootAssignments: input.rootAssignments ?? {},
        },
        created_by: userId,
      }),
    );

    // ── Kartalar ─────────────────────────────────────────────────────────────
    const usedCards = new Set<string>();
    for (const e of active) {
      if (e.fromCard) usedCards.add(e.fromCard);
      if (e.targetKind === 'CARD' && e.toCard) usedCards.add(e.toCard);
    }
    const ownerByCard = new Map(draft.owners.map((o) => [o.card, o]));
    const nodeByCard = new Map(draft.nodes.map((n) => [n.card, n]));
    const cardIdByNumber = new Map<string, string>();
    let cardsCreated = 0;
    let citizensCreated = 0;
    const citizenByPinfl = new Map<string, string>();

    for (const number of usedCards) {
      const owner = ownerByCard.get(number);
      const node = nodeByCard.get(number);
      const bankRaw = node?.bank ?? owner?.bank ?? null;
      const bankId = bankRaw
        ? (fresh.banks[bankRaw.trim()]?.bankId ??
          (await this.refs.findOrCreateBankId(bankRepo, bankRaw)))
        : null;
      const existed = fresh.cards[number]?.exists ?? false;
      const cardId = await this.refs.resolveOrUpsertTransferCardId(manager, cardRepo, bankRepo, {
        cardNumber: number,
        bankId,
        fullName: owner?.fullName ?? null,
      });
      if (!cardId) continue;
      cardIdByNumber.set(number, cardId);
      if (!existed) cardsCreated += 1;

      // Karta egasi — bazadagi ega hech qachon ustidan yozilmaydi
      const om = fresh.ownerMatches[number];
      if (owner && om && (om.action === 'link-citizen' || om.action === 'create-citizen')) {
        const card = await cardRepo.findOne({ where: { id: cardId } });
        if (card && !card.citizen_id) {
          let citizenId = owner.pinfl ? (citizenByPinfl.get(owner.pinfl) ?? null) : null;
          if (!citizenId && owner.pinfl) {
            const found = await citizenRepo.findOne({ where: { pinfl: owner.pinfl } });
            if (found) {
              citizenId = found.id;
            } else {
              const created = await runWithUniqueSavepoint(
                manager,
                () =>
                  citizenRepo.save(
                    citizenRepo.create({
                      full_name: owner.fullName ? formatUzbekName(owner.fullName) : null,
                      pinfl: owner.pinfl,
                      phone_number: normalizeUzPhone(owner.phone),
                    }),
                  ),
                () => citizenRepo.findOne({ where: { pinfl: owner.pinfl! } }),
              );
              if (created) {
                citizenId = created.id;
                citizensCreated += 1;
              }
            }
            if (citizenId) citizenByPinfl.set(owner.pinfl, citizenId);
          }
          if (citizenId) {
            card.citizen_id = citizenId;
            delete (card as unknown as Record<string, unknown>).citizen;
            await cardRepo.save(card);
          }
        }
      }
      // Telefon: faqat kartada hali telefon yo'q bo'lsa (mavjud faol raqam o'chirilmaydi)
      if (owner?.phone && !fresh.cards[number]?.phones?.length) {
        await this.refs.attachCardPhoneAndOwner(manager, cardId, {
          phoneNumber: owner.phone,
          linkType: 'SMS_INFORMING',
        });
      }
    }

    // ── O'tkazmalar (ota-birinchi tartibda) ──────────────────────────────────
    const ordered = [...active].sort(
      (a, b) => a.depth - b.depth || a.sourceRef.row - b.sourceRef.row,
    );
    const idMap = new Map<string, string>();
    const terminalRepo = manager.getRepository(PaymentTerminal);
    const merchantRepo = manager.getRepository(Merchant);
    const providerRepo = manager.getRepository(PaymentProvider);
    let created = 0;
    let linked = 0;
    const touchedApps = new Set<string>();
    /** Bog'langan (mavjud) o'tkazmalarda fayldan to'ldirilgan bo'sh maydonlar — bekor qilishda qaytariladi */
    const backfilled: BackfillRecord[] = [];

    for (const e of ordered) {
      if (e.linkTransferId) {
        idMap.set(e.id, e.linkTransferId);
        linked += 1;
        // Mavjud yozuvning faqat bo'sh maydonlari to'ldiriladi (masalan, arizada qabul qiluvchi
        // karta kiritilmagan bo'lsa) — bor qiymat hech qachon ustidan yozilmaydi
        const existing = await transferRepo.findOne({ where: { id: e.linkTransferId } });
        if (existing) {
          const fill: Partial<Record<BackfillColumn, string>> = {};
          const offer = (col: BackfillColumn, value: string | null | undefined) => {
            if (value && !existing[col]) fill[col] = value;
          };
          offer('sender_card_id', e.fromCard ? cardIdByNumber.get(e.fromCard) : null);
          if (e.targetKind === 'CARD' && e.toCard)
            offer('receiver_card_id', cardIdByNumber.get(e.toCard));
          offer(
            'payment_terminal_id',
            await this.refs.findOrCreateCodeEntityId(terminalRepo, e.terminal),
          );
          offer(
            'merchant_id',
            await this.refs.findOrCreateCodeEntityId(merchantRepo, e.merchantId),
          );
          offer(
            'payment_provider_id',
            e.provider
              ? await this.refs.findOrCreatePaymentProviderId(providerRepo, e.provider)
              : null,
          );
          const parent = e.parentId ? idMap.get(e.parentId) : null;
          if (parent !== existing.id) offer('parent_transfer_id', parent);
          if (Object.keys(fill).length) {
            await captureDirectWrite(manager, Transfer, { id: existing.id }, () =>
              transferRepo.update(existing.id, fill),
            );
            backfilled.push({ transferId: existing.id, fields: fill });
            if (existing.application_id) touchedApps.add(existing.application_id);
          }
        }
        continue;
      }
      const at = e.at ? new Date(e.at) : null;
      const [datePart, timePart] = e.at ? e.at.slice(0, 19).split('T') : [null, null];
      const destType =
        e.targetKind === 'CARD'
          ? TransferDestinationType.CARD
          : e.targetKind === 'CASH'
            ? TransferDestinationType.CASH
            : e.targetKind === 'PLATFORM'
              ? TransferDestinationType.PLATFORM
              : e.targetKind === 'CRYPTO'
                ? TransferDestinationType.CRYPTO
                : TransferDestinationType.OTHER;
      const transfer = transferRepo.create({
        amount: e.amount,
        currency: e.currency || 'UZS',
        status: TransferStatus.MUVAFFAQIYATLI,
        transfer_date: datePart,
        transfer_time: timePart,
        transfer_at: at,
        sender_card_id: e.fromCard ? (cardIdByNumber.get(e.fromCard) ?? null) : null,
        receiver_card_id:
          e.targetKind === 'CARD' && e.toCard ? (cardIdByNumber.get(e.toCard) ?? null) : null,
        card_id: e.fromCard ? (cardIdByNumber.get(e.fromCard) ?? null) : null,
        destination_type: destType,
        destination_label:
          e.targetKind === 'CARD'
            ? null
            : ((e.targetLabel ?? e.description ?? null)?.slice(0, 255) ?? null),
        destination_details: {
          source: 'flow_import',
          ...(e.description ? { merchant_name: e.description } : {}),
          ...(e.note ? { note: e.note } : {}),
        },
        payment_terminal_id: await this.refs.findOrCreateCodeEntityId(terminalRepo, e.terminal),
        merchant_id: await this.refs.findOrCreateCodeEntityId(merchantRepo, e.merchantId),
        payment_provider_id: e.provider
          ? await this.refs.findOrCreatePaymentProviderId(providerRepo, e.provider)
          : null,
        application_id: e.applicationId,
        criminal_case_id: input.criminalCaseId ?? null,
        is_transit: e.depth > 0,
        parent_transfer_id: e.parentId ? (idMap.get(e.parentId) ?? null) : null,
        import_batch_id: batch.id,
        source_ref: {
          ...e.sourceRef,
          file: draft.source.fileName,
          ...(Object.keys(e.edited).length ? { edited: e.edited } : {}),
        },
      });
      const saved = await transferRepo.save(transfer);
      idMap.set(e.id, saved.id);
      created += 1;
      if (e.applicationId) touchedApps.add(e.applicationId);
    }

    await clearDamageStatus(manager, [...touchedApps]);

    batch.stats = {
      created,
      linked,
      excluded: fresh.summary.excluded,
      cardsCreated,
      citizensCreated,
      roots: draft.roots.length,
      totalAmount: fresh.summary.totalAmount,
      ...(backfilled.length ? { backfilled: backfilled.length } : {}),
    };
    if (backfilled.length) batch.decisions = { ...(batch.decisions ?? {}), backfilled };
    await manager.getRepository(FlowImportBatch).save(batch);

    return {
      batchId: batch.id,
      created,
      linked,
      excluded: fresh.summary.excluded,
      cardsCreated,
      citizensCreated,
      applicationIds: [...touchedApps],
    };
  }

  // ── Partiyalar ro'yxati va bekor qilish ─────────────────────────────────────
  async listBatches(params: { applicationId?: string; limit?: number }) {
    const limit = Math.min(Math.max(Number(params.limit) || 50, 1), 200);
    const rows = await this.dataSource.query<Array<Record<string, unknown>>>(
      `SELECT b.id, b.file_name, b.source_kind, b.mode, b.status, b.stats, b.created_at,
              b.application_id, a.application_number, b.rolled_back_at,
              trim(concat_ws(' ', u.last_name, u.first_name)) AS created_by_name
         FROM flow_import_batches b
         LEFT JOIN users u ON u.id = b.created_by
         LEFT JOIN applications a ON a.id = b.application_id
        WHERE ($1::uuid IS NULL OR b.application_id = $1::uuid
               OR EXISTS (SELECT 1 FROM transfers t WHERE t.import_batch_id = b.id AND t.application_id = $1::uuid))
        ORDER BY b.created_at DESC
        LIMIT $2`,
      [params.applicationId ?? null, limit],
    );
    return rows;
  }

  async getBatch(id: string) {
    const batch = await this.batchRepo.findOne({ where: { id } });
    if (!batch) throw new NotFoundException('Import topilmadi');
    const transfers = await this.dataSource.query<Array<Record<string, unknown>>>(
      `SELECT t.id, t.amount::float AS amount, t.transfer_at, t.destination_type, t.destination_label,
              t.is_transit, t.parent_transfer_id, t.application_id, a.application_number,
              sc.card_number AS sender, rc.card_number AS receiver, t.source_ref
         FROM transfers t
         LEFT JOIN cards sc ON sc.id = t.sender_card_id
         LEFT JOIN cards rc ON rc.id = t.receiver_card_id
         LEFT JOIN applications a ON a.id = t.application_id
        WHERE t.import_batch_id = $1
        ORDER BY t.transfer_at ASC NULLS LAST`,
      [id],
    );
    return { batch, transfers };
  }

  async rollback(id: string, currentUser?: JwtAccessPayload) {
    const perm = await this.getPermissionContext(currentUser);
    const batch = await this.batchRepo.findOne({ where: { id } });
    if (!batch) throw new NotFoundException('Import topilmadi');
    if (batch.status !== 'COMMITTED')
      throw new BadRequestException('Bu import allaqachon bekor qilingan');
    const isAdmin = currentUser ? ADMIN_ROLES.includes(currentUser.role) : true;
    if (!isAdmin && batch.created_by !== perm.userId) {
      throw new ForbiddenException(
        'Importni faqat uni yuklagan hodim yoki administrator bekor qila oladi',
      );
    }

    const apps = await this.dataSource.transaction(async (manager) => {
      const rows = await manager.query<Array<{ application_id: string }>>(
        `SELECT DISTINCT application_id FROM transfers WHERE import_batch_id = $1 AND application_id IS NOT NULL`,
        [id],
      );
      // Boshqa yozuvlar (arizaning asosiy o'tkazmasi) shu o'tkazmalarga ishora qilsa — uzib qo'yiladi
      await captureDirectWrite(manager, Application, { transfer: { import_batch_id: id } }, () =>
        manager.query(
          `UPDATE applications SET transfer_id = NULL WHERE transfer_id IN (SELECT id FROM transfers WHERE import_batch_id = $1)`,
          [id],
        ),
      );
      // Bog'langan o'tkazmalarga to'ldirilgan maydonlar — hali o'sha qiymatda bo'lsa bo'shatiladi
      const backfilled = (batch.decisions?.backfilled ?? []) as BackfillRecord[];
      const filled = { id: In(backfilled.map((r) => r.transferId)) };
      await captureDirectWrite(manager, Transfer, filled, async () => {
        for (const rec of backfilled) {
          for (const [col, value] of Object.entries(rec.fields)) {
            if (!BACKFILL_COLUMNS.includes(col as BackfillColumn)) continue;
            await manager.query(
              `UPDATE transfers SET "${col}" = NULL WHERE id = $1 AND "${col}" = $2`,
              [rec.transferId, value],
            );
          }
        }
      });
      const deleted = await captureDirectWrite(manager, Transfer, { import_batch_id: id }, () =>
        manager.query<unknown[]>(`DELETE FROM transfers WHERE import_batch_id = $1 RETURNING id`, [
          id,
        ]),
      );
      await manager.update(FlowImportBatch, id, {
        status: 'ROLLED_BACK',
        rolled_back_at: new Date(),
        rolled_back_by: perm.userId,
        stats: {
          ...(batch.stats ?? {}),
          rolledBack: Array.isArray(deleted[0]) ? (deleted[0] as unknown[]).length : deleted.length,
        },
      });
      return rows.map((r) => r.application_id);
    });

    for (const appId of apps) {
      await this.syncService.syncApplicationById(appId).catch(() => undefined);
    }
    await this.statsCache
      .invalidate(['applications', 'criminal_cases'], { reason: 'flow-import-rollback' })
      .catch(() => undefined);
    return { ok: true, applications: apps.length };
  }
}

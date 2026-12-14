import * as crypto from 'node:crypto';

import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThan, Repository } from 'typeorm';

import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { toTashkentYmd } from '../../common/utils/tashkent-date.util';
import { AGENT_TOOLS_CATALOG } from './agent-tools.catalog';
import { TOOL_ROUTER_CATALOG, type ToolRouterCatalogEntry } from './data/tool-router-catalog';
import { type KnowledgeBaseChunk, UZ_LEGAL_KB_ITEMS } from './data/uz-legal-kb';
import type {
  AgentFeedbackQueueQueryDto,
  CreateAgentFeedbackDto,
  ReviewAgentFeedbackDto,
} from './dto/agent-feedback.dto';
import {
  AgentFeedbackLog,
  type AgentFeedbackReviewStatus,
} from './entities/agent-feedback-log.entity';
import { TOOL_ROUTER_SYSTEM_PROMPT } from './prompts/tool-router.prompt';

const RETENTION_DAYS = 180;

/** Share of queries (by hash of the normalized masked query) routed to the gold-test split. */
const GOLD_TEST_PERCENT = 20;

/** Parameters the router model fills in (null when unused); order matches the runtime JSON schema. */
const ROUTER_PARAM_KEYS = [
  'district_name',
  'topic',
  'period',
  'card_number',
  'record_number',
  'resource',
  'latest',
  'edit',
  'page',
  'search_text',
] as const;
type RouterParamValue = string | number | boolean | null;

export type FeedbackExportSplit = 'train' | 'gold-test';

const TOOL_CATALOG_BY_ID: ReadonlyMap<string, ToolRouterCatalogEntry> = new Map(
  TOOL_ROUTER_CATALOG.map((t) => [t.id, t]),
);

export interface KnowledgePackPrototype {
  tool_id: string;
  phrase: string;
}

export interface AgentKnowledgePackResponse {
  version: string;
  sha256: string;
  generated_at: string;
  prototypes_count: number;
  kb_count: number;
  prototypes: KnowledgePackPrototype[];
  knowledge_base: readonly KnowledgeBaseChunk[];
}

/**
 * Strictly scrubs all sensitive operational PII from free-text commands or notes
 * BEFORE persisting to `agent_feedback_logs` so real citizen/card/phone/IP values
 * never enter training tables or exported JSONL datasets.
 */
export function maskPiiForTraining(raw: string): string {
  let s = raw.replace(/\s+/g, ' ').trim();
  if (!s) return '';

  // 1) 16-digit card numbers (grouped or continuous)
  s = s.replace(/(?<!\d)(?:\d{4}[\s-]?){3}\d{4}(?!\d)/g, '<CARD>');
  // 2) 15-digit IMEI (must run BEFORE phone regex so trailing 9 digits aren't matched as phone)
  s = s.replace(/(?<!\d)\d{15}(?!\d)/g, '<IMEI>');
  // 3) 14-digit PINFL (JSHSHIR)
  s = s.replace(/(?<!\d)\d{14}(?!\d)/g, '<PINFL>');
  // 4) Uzbekistan phone numbers (+998 90 123-45-67, 998901234567, 90 123 45 67)
  s = s.replace(
    /(?<!\d)(?:\+?998[\s()-]*)?\d{2}[\s()-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}(?!\d)/g,
    '<PHONE>',
  );
  // 5) Uzbekistan passport series + 7 digits (AA 1234567, AD1234567)
  s = s.replace(/\b[A-Za-z]{2}\s?\d{7}\b/g, '<PASSPORT>');
  // 6) IPv4 addresses
  s = s.replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '<IP>');
  // 7) Case/Application document codes (M0110229/2026-18695, #305, № 124)
  s = s.replace(/\b[A-Za-z]\d{5,}\/\d{4}-\d+\b/g, '<REC_NUM>');
  s = s.replace(/(?:#|№)\s*\d{2,10}\b/g, '<REC_NUM>');
  // 8) UUIDs
  s = s.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<UUID>');

  return s.replace(/\s+/g, ' ').trim().slice(0, 300);
}

/** Keeps only known router params with primitive values; free text is PII-masked. */
function sanitizeRouterParams(raw: unknown): Record<string, RouterParamValue> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const src = raw as Record<string, unknown>;
  const out: Record<string, RouterParamValue> = {};
  for (const key of ROUTER_PARAM_KEYS) {
    const v = src[key];
    if (typeof v === 'string') {
      const masked = maskPiiForTraining(v);
      if (masked) out[key] = masked;
    } else if (typeof v === 'boolean') {
      out[key] = v;
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      out[key] = v;
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

function sanitizeToolIds(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const ids = Array.from(
    new Set(
      raw
        .filter((x): x is string => typeof x === 'string')
        .map((x) => x.trim().slice(0, 80))
        .filter(Boolean),
    ),
  ).slice(0, 32);
  return ids.length > 0 ? ids : null;
}

/** Deterministic split: the same (normalized) query always lands in the same split. */
export function resolveFeedbackSplit(maskedQuery: string): FeedbackExportSplit {
  const norm = maskedQuery.toLowerCase().replace(/\s+/g, ' ').trim();
  const digest = crypto.createHash('sha256').update(norm).digest();
  return digest.readUInt32BE(0) % 100 < GOLD_TEST_PERCENT ? 'gold-test' : 'train';
}

function buildQueryHash(maskedQuery: string, targetToolId: string): string {
  const norm = maskedQuery.toLowerCase().replace(/\s+/g, ' ').trim();
  return crypto.createHash('sha256').update(`${norm}::${targetToolId}`).digest('hex');
}

@Injectable()
export class AgentFeedbackService {
  constructor(
    @InjectRepository(AgentFeedbackLog)
    private readonly feedbackRepo: Repository<AgentFeedbackLog>,
  ) {}

  async recordFeedback(
    dto: CreateAgentFeedbackDto,
    user: JwtAccessPayload,
  ): Promise<{ id: string; review_status: AgentFeedbackReviewStatus; masked_query: string }> {
    const maskedQuery = maskPiiForTraining(dto.query);
    if (maskedQuery.length < 2) {
      throw new BadRequestException('Buyruq matni juda qisqa');
    }

    const routedTool = dto.routed_tool_id.trim().slice(0, 80);
    const correctedTool = dto.corrected_tool_id?.trim()
      ? dto.corrected_tool_id.trim().slice(0, 80)
      : null;
    const maskedNote = dto.user_note?.trim() ? maskPiiForTraining(dto.user_note) : null;

    // Positive feedback (👍) is auto-marked `auto_gold`; negative feedback (👎) enters Admin review queue
    const reviewStatus: AgentFeedbackReviewStatus = dto.rating === 'up' ? 'auto_gold' : 'pending';
    const targetForHash = correctedTool ?? routedTool;
    const queryHash = buildQueryHash(maskedQuery, targetForHash);

    const entity = this.feedbackRepo.create({
      masked_query: maskedQuery,
      query_hash: queryHash,
      routed_tool_id: routedTool,
      routing_mode: dto.routing_mode ?? 'llm',
      confidence: typeof dto.confidence === 'number' ? dto.confidence : null,
      latency_ms: typeof dto.latency_ms === 'number' ? Math.round(dto.latency_ms) : null,
      rating: dto.rating,
      corrected_tool_id: correctedTool,
      masked_user_note: maskedNote,
      review_status: reviewStatus,
      user_role: user.role ?? 'STAFF',
      current_route: dto.current_route?.trim() ? dto.current_route.trim().slice(0, 200) : null,
      candidate_tool_ids: sanitizeToolIds(dto.candidate_tool_ids),
      lang: dto.lang?.trim() ? dto.lang.trim().slice(0, 16) : null,
      prompt_version: dto.prompt_version?.trim() ? dto.prompt_version.trim().slice(0, 32) : null,
      routed_params: sanitizeRouterParams(dto.routed_params),
    });

    const saved = await this.feedbackRepo.save(entity);
    return {
      id: saved.id,
      review_status: saved.review_status,
      masked_query: saved.masked_query,
    };
  }

  async getFeedbackQueue(query: AgentFeedbackQueueQueryDto) {
    const status = query.status ?? 'pending';
    const limit = Math.min(Math.max(Number(query.limit ?? 30), 1), 100);

    const qb = this.feedbackRepo
      .createQueryBuilder('f')
      .orderBy('f.created_at', 'DESC')
      .take(limit);
    if (status !== 'all') {
      qb.where('f.review_status = :status', { status });
    }

    const items = await qb.getMany();
    return {
      total: items.length,
      items: items.map((row) => ({
        id: row.id,
        masked_query: row.masked_query,
        routed_tool_id: row.routed_tool_id,
        routing_mode: row.routing_mode,
        latency_ms: row.latency_ms,
        rating: row.rating,
        corrected_tool_id: row.corrected_tool_id,
        masked_user_note: row.masked_user_note,
        review_status: row.review_status,
        user_role: row.user_role,
        created_at: row.created_at,
        reviewed_at: row.reviewed_at,
      })),
    };
  }

  async reviewFeedback(
    id: string,
    dto: ReviewAgentFeedbackDto,
    admin: JwtAccessPayload,
  ): Promise<{
    id: string;
    review_status: AgentFeedbackReviewStatus;
    corrected_tool_id: string | null;
  }> {
    const row = await this.feedbackRepo.findOne({ where: { id } });
    if (!row) {
      throw new NotFoundException('Feedback yozuvi topilmadi');
    }

    if (dto.review_status === 'approved') {
      const targetTool =
        dto.corrected_tool_id?.trim() || row.corrected_tool_id || row.routed_tool_id;
      if (!targetTool || targetTool === 'none') {
        throw new BadRequestException('Tasdiqlash uchun to‘g‘ri bo‘lim/amal tanlanishi shart');
      }
      row.corrected_tool_id = targetTool.slice(0, 80);
      row.query_hash = buildQueryHash(row.masked_query, row.corrected_tool_id);
    } else if (dto.corrected_tool_id !== undefined) {
      row.corrected_tool_id = dto.corrected_tool_id?.trim() || null;
    }

    row.review_status = dto.review_status;
    row.reviewed_by = admin.username ?? admin.sub;
    row.reviewed_at = new Date();
    await this.feedbackRepo.save(row);

    return {
      id: row.id,
      review_status: row.review_status,
      corrected_tool_id: row.corrected_tool_id,
    };
  }

  async getFeedbackStats() {
    const rows = await this.feedbackRepo.find({
      select: {
        rating: true,
        review_status: true,
        routing_mode: true,
        latency_ms: true,
        routed_tool_id: true,
        corrected_tool_id: true,
      },
      order: { created_at: 'DESC' },
      take: 5000,
    });

    let upCount = 0;
    let downCount = 0;
    let pendingCount = 0;
    let approvedCount = 0;
    let fastPathCount = 0;
    let latencySum = 0;
    let latencyCount = 0;
    const misfireCounts = new Map<string, number>();

    for (const r of rows) {
      if (r.rating === 'up') upCount++;
      else downCount++;

      if (r.review_status === 'pending') pendingCount++;
      if (r.review_status === 'approved') approvedCount++;
      if (r.routing_mode === 'fast_path') fastPathCount++;

      if (typeof r.latency_ms === 'number' && Number.isFinite(r.latency_ms)) {
        latencySum += r.latency_ms;
        latencyCount++;
      }
      if (r.rating === 'down') {
        misfireCounts.set(r.routed_tool_id, (misfireCounts.get(r.routed_tool_id) ?? 0) + 1);
      }
    }

    const total = rows.length;
    const positiveRatePct = total > 0 ? Math.round((upCount / total) * 100) : 100;
    const fastPathRatePct = total > 0 ? Math.round((fastPathCount / total) * 100) : 0;
    const avgLatencyMs = latencyCount > 0 ? Math.round(latencySum / latencyCount) : 0;

    const topMisfiredTools = Array.from(misfireCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([tool_id, count]) => ({ tool_id, count }));

    return {
      total,
      up_count: upCount,
      down_count: downCount,
      positive_rate_pct: positiveRatePct,
      pending_review_count: pendingCount,
      approved_prototypes_count: approvedCount,
      fast_path_rate_pct: fastPathRatePct,
      avg_latency_ms: avgLatencyMs,
      top_misfired_tools: topMisfiredTools,
    };
  }

  /**
   * Exports deduplicated, PII-scrubbed ChatML `.jsonl` lines in the exact format the router model
   * is served with (system prompt + user JSON `{command,current_route,tools}` + assistant JSON).
   * Only `auto_gold` and Super Admin `approved` rows that carry router context
   * (`candidate_tool_ids` + `current_route`) are exported; legacy rows are counted as skipped.
   */
  async exportTrainingJsonl(split: FeedbackExportSplit = 'train'): Promise<{
    filename: string;
    count: number;
    skipped: number;
    split: FeedbackExportSplit;
    content: string;
  }> {
    const rows = await this.feedbackRepo
      .createQueryBuilder('f')
      .where('f.review_status IN (:...statuses)', { statuses: ['approved', 'auto_gold'] })
      .orderBy('f.created_at', 'DESC')
      .take(5000)
      .getMany();

    const seen = new Set<string>();
    const lines: string[] = [];
    let skipped = 0;
    const systemPrompt = `${TOOL_ROUTER_SYSTEM_PROMPT} /no_think`;

    for (const r of rows) {
      const isCorrected =
        r.review_status === 'approved' &&
        Boolean(r.corrected_tool_id) &&
        r.corrected_tool_id !== r.routed_tool_id;
      const targetTool = isCorrected ? (r.corrected_tool_id as string) : r.routed_tool_id;
      if (!targetTool || targetTool === 'none') continue;

      const candidateIds = sanitizeToolIds(r.candidate_tool_ids);
      const currentRoute = r.current_route?.trim();
      if (!candidateIds || !currentRoute) {
        skipped++;
        continue;
      }

      const maskedQuery = maskPiiForTraining(r.masked_query);

      // The correct answer must be among the offered tools. Insert it at a query-derived position
      // (not always last) so the model cannot learn "the appended tool is the answer".
      let toolIds = candidateIds;
      if (!candidateIds.includes(targetTool)) {
        const pos =
          crypto.createHash('sha256').update(maskedQuery).digest().readUInt32BE(0) %
          (candidateIds.length + 1);
        toolIds = [...candidateIds.slice(0, pos), targetTool, ...candidateIds.slice(pos)];
      }
      const tools: Array<{ id: string; title: string; desc: string; route: string | null }> = [];
      let unknownTool = false;
      for (const id of toolIds) {
        const entry = TOOL_CATALOG_BY_ID.get(id);
        if (!entry) {
          unknownTool = true;
          break;
        }
        tools.push({ id: entry.id, title: entry.title, desc: entry.desc, route: entry.route });
      }
      if (unknownTool) {
        skipped++;
        continue;
      }

      if (resolveFeedbackSplit(maskedQuery) !== split) continue;

      const dedupKey = buildQueryHash(maskedQuery, targetTool);
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);

      const params = isCorrected ? null : sanitizeRouterParams(r.routed_params);
      const answer: Record<string, unknown> = {
        tool_id: targetTool,
        reply: (TOOL_CATALOG_BY_ID.get(targetTool)?.title ?? targetTool).slice(0, 160),
      };
      for (const key of ROUTER_PARAM_KEYS) {
        answer[key] = params?.[key] ?? null;
      }

      lines.push(
        JSON.stringify({
          messages: [
            { role: 'system', content: systemPrompt },
            {
              role: 'user',
              content: JSON.stringify({
                command: maskedQuery,
                current_route: currentRoute,
                tools,
              }),
            },
            { role: 'assistant', content: JSON.stringify(answer) },
          ],
        }),
      );
    }

    const today = toTashkentYmd(new Date());
    return {
      filename: `e-cyber-agent-${split}-${today}.jsonl`,
      count: lines.length,
      skipped,
      split,
      content: lines.join('\n'),
    };
  }

  /**
   * Non-PII Auto-Synced Knowledge Pack consumed by Desktop Agents via `If-None-Match` (ETag).
   * Combines Super Admin approved dynamic prototypes + curated Uzbek legal/SLA KB.
   */
  async getKnowledgePack(): Promise<AgentKnowledgePackResponse> {
    const approvedRows = await this.feedbackRepo.find({
      where: { review_status: 'approved' },
      select: {
        masked_query: true,
        corrected_tool_id: true,
        routed_tool_id: true,
      },
      order: { reviewed_at: 'DESC' },
      take: 300,
    });

    const seen = new Set<string>();
    const prototypes: KnowledgePackPrototype[] = [];
    for (const row of approvedRows) {
      const toolId = (row.corrected_tool_id || row.routed_tool_id || '').trim();
      const phrase = row.masked_query.trim();
      if (!toolId || toolId === 'none' || phrase.length < 3) continue;
      const key = `${toolId}::${phrase.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      prototypes.push({ tool_id: toolId, phrase });
    }

    const payloadForHash = JSON.stringify({
      prototypes,
      knowledge_base: UZ_LEGAL_KB_ITEMS,
    });
    const sha256 = crypto.createHash('sha256').update(payloadForHash).digest('hex');
    const version = `kp-${sha256.slice(0, 12)}`;

    return {
      version,
      sha256,
      generated_at: new Date().toISOString().slice(0, 16) + 'Z',
      prototypes_count: prototypes.length,
      kb_count: UZ_LEGAL_KB_ITEMS.length,
      prototypes,
      knowledge_base: UZ_LEGAL_KB_ITEMS,
    };
  }

  /** Retention cleanup for raw feedback logs older than 180 days (keeps DB tiny). */
  async pruneExpiredLogs(days = RETENTION_DAYS): Promise<number> {
    const cutoff = new Date(Date.now() - Math.max(30, days) * 24 * 3600 * 1000);
    const res = await this.feedbackRepo.delete({
      created_at: LessThan(cutoff),
      review_status: 'rejected',
    });
    return res.affected ?? 0;
  }

  /** Human-readable Uzbek tool list for Super Admin dropdown (never forces raw IDs). */
  getHumanToolLabels() {
    return AGENT_TOOLS_CATALOG.map((t) => ({
      tool_id: t.id,
      title: t.description,
    }));
  }
}

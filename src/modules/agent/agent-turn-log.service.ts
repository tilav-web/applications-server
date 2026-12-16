import {
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThan, Repository, type SelectQueryBuilder } from 'typeorm';

import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { tashkentDayEnd, tashkentDayStart } from '../../common/utils/tashkent-date.util';
import type { AgentTurnLogsQueryDto, CreateAgentTurnLogDto } from './dto/agent-turn-log.dto';
import { AgentTurnLog } from './entities/agent-turn-log.entity';

export const AGENT_TURN_LOG_RETENTION_DAYS = 90;
const PRUNE_INTERVAL_MS = 6 * 60 * 60 * 1000;
const PRUNE_FIRST_RUN_DELAY_MS = 60 * 1000;
const LIST_SUMMARY_MAX = 300;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface AgentTurnLogUser {
  id: string;
  full_name: string;
  role: string;
}

type RowWithUser = AgentTurnLog & {
  user?: {
    id: string;
    first_name: string | null;
    last_name: string | null;
    auth?: { username?: string } | null;
  } | null;
};

function mapUser(row: RowWithUser): AgentTurnLogUser | null {
  if (!row.user_id || !row.user) return null;
  const name = [row.user.first_name, row.user.last_name].filter(Boolean).join(' ').trim();
  return {
    id: row.user.id,
    full_name: name || row.user.auth?.username || '',
    role: row.user_role,
  };
}

@Injectable()
export class AgentTurnLogService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AgentTurnLogService.name);
  private pruneTimer: NodeJS.Timeout | null = null;
  private firstRunTimer: NodeJS.Timeout | null = null;

  constructor(
    @InjectRepository(AgentTurnLog)
    private readonly repo: Repository<AgentTurnLog>,
  ) {}

  onModuleInit(): void {
    this.firstRunTimer = setTimeout(() => void this.runPrune(), PRUNE_FIRST_RUN_DELAY_MS);
    this.firstRunTimer.unref();
    this.pruneTimer = setInterval(() => void this.runPrune(), PRUNE_INTERVAL_MS);
    this.pruneTimer.unref();
  }

  onModuleDestroy(): void {
    if (this.firstRunTimer) clearTimeout(this.firstRunTimer);
    if (this.pruneTimer) clearInterval(this.pruneTimer);
    this.firstRunTimer = null;
    this.pruneTimer = null;
  }

  private async runPrune(): Promise<void> {
    try {
      const deleted = await this.pruneExpired();
      this.logger.log(`agent_turn_logs retention: ${deleted} ta eski yozuv o'chirildi`);
    } catch (err) {
      this.logger.error(`agent_turn_logs retention xatosi: ${(err as Error).message}`);
    }
  }

  /** Deletes rows older than the retention window. Returns the deleted count. */
  async pruneExpired(now: Date = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - AGENT_TURN_LOG_RETENTION_DAYS * DAY_MS);
    const res = await this.repo.delete({ created_at: LessThan(cutoff) });
    return res.affected ?? 0;
  }

  /**
   * Single insert, no reads. JWT `sub` is the auth id, so `user_id` is resolved
   * inside the INSERT via sub-select (NULL when the auth has no user profile).
   */
  async record(dto: CreateAgentTurnLogDto, user: JwtAccessPayload): Promise<{ id: string }> {
    const result = await this.repo
      .createQueryBuilder()
      .insert()
      .into(AgentTurnLog)
      .values({
        user_id: () => '(SELECT "id" FROM "users" WHERE "auth_id" = :authId)',
        user_role: String(user.role).slice(0, 32),
        question: dto.question,
        routed_question: dto.routed_question ?? null,
        action: dto.action,
        tool_id: dto.tool_id ?? null,
        params: (dto.params ?? null) as never,
        current_route: dto.current_route ?? null,
        ok: dto.ok,
        error: dto.error ?? null,
        topic: dto.topic ?? null,
        summary: dto.summary ?? null,
        kpis: dto.kpis ?? null,
        highlights: dto.highlights ?? null,
        latency_ms: dto.latency_ms ?? null,
        agent_version: dto.agent_version ?? null,
        source: dto.source ?? null,
      })
      .setParameter('authId', user.sub)
      .returning('id')
      .execute();
    const id = (result.raw as Array<{ id: string }>)[0]?.id;
    return { id };
  }

  applyFilters(
    qb: SelectQueryBuilder<AgentTurnLog>,
    query: AgentTurnLogsQueryDto,
  ): SelectQueryBuilder<AgentTurnLog> {
    if (query.user_id) qb.andWhere('l.user_id = :userId', { userId: query.user_id });
    if (query.tool_id) qb.andWhere('l.tool_id = :toolId', { toolId: query.tool_id });
    if (query.action) qb.andWhere('l.action = :action', { action: query.action });
    if (query.ok) qb.andWhere('l.ok = :ok', { ok: query.ok === 'true' });
    if (query.date_from) {
      qb.andWhere('l.created_at >= :dateFrom', { dateFrom: tashkentDayStart(query.date_from) });
    }
    if (query.date_to) {
      qb.andWhere('l.created_at <= :dateTo', { dateTo: tashkentDayEnd(query.date_to) });
    }
    const q = query.q?.trim();
    if (q) {
      const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
      qb.andWhere(
        `(l.question ILIKE :q OR l.routed_question ILIKE :q OR l.summary ILIKE :q
          OR CONCAT_WS(' ', u.first_name, u.last_name) ILIKE :q OR a.username ILIKE :q)`,
        { q: like },
      );
    }
    return qb;
  }

  async list(query: AgentTurnLogsQueryDto) {
    const page = Math.max(1, Number(query.page ?? 1));
    const limit = Math.min(100, Math.max(1, Number(query.limit ?? 50)));

    const qb = this.repo
      .createQueryBuilder('l')
      .leftJoinAndSelect('l.user', 'u')
      .leftJoinAndSelect('u.auth', 'a')
      .select([
        'l.id',
        'l.created_at',
        'l.user_id',
        'l.user_role',
        'l.question',
        'l.routed_question',
        'l.action',
        'l.tool_id',
        'l.ok',
        'l.error',
        'l.topic',
        'l.summary',
        'l.latency_ms',
        'l.source',
        'l.agent_version',
        'u.id',
        'u.first_name',
        'u.last_name',
        'a.id',
        'a.username',
      ]);
    this.applyFilters(qb, query);
    qb.orderBy('l.created_at', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);

    const [rows, total] = await qb.getManyAndCount();
    return {
      items: rows.map((r) => ({
        id: r.id,
        created_at: r.created_at,
        user: mapUser(r as RowWithUser),
        question: r.question,
        routed_question: r.routed_question,
        action: r.action,
        tool_id: r.tool_id,
        ok: r.ok,
        error: r.error,
        topic: r.topic,
        summary: r.summary ? r.summary.slice(0, LIST_SUMMARY_MAX) : null,
        latency_ms: r.latency_ms,
        source: r.source,
        agent_version: r.agent_version,
      })),
      total,
      page,
      limit,
    };
  }

  async getOne(id: string) {
    const row = await this.repo
      .createQueryBuilder('l')
      .leftJoinAndSelect('l.user', 'u')
      .leftJoinAndSelect('u.auth', 'a')
      .where('l.id = :id', { id })
      .getOne();
    if (!row) throw new NotFoundException('Yozuv topilmadi');
    const { user: _user, user_id: _userId, ...rest } = row as RowWithUser;
    return { ...rest, user: mapUser(row) };
  }
}

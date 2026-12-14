import { BadRequestException } from '@nestjs/common';
import type { Repository } from 'typeorm';

import { Role } from '../../common/enums/role.enum';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import {
  AgentFeedbackService,
  maskPiiForTraining,
  resolveFeedbackSplit,
} from './agent-feedback.service';
import type { AgentFeedbackLog } from './entities/agent-feedback-log.entity';
import { TOOL_ROUTER_SYSTEM_PROMPT } from './prompts/tool-router.prompt';

describe('AgentFeedbackService & PII Masking', () => {
  const staffUser: JwtAccessPayload = {
    sub: 'u-1',
    username: 'xodim1',
    role: Role.STAFF,
    is_root: false,
  };
  const superAdmin: JwtAccessPayload = {
    sub: 'u-sa',
    username: 'admin',
    role: Role.SUPER_ADMIN,
    is_root: true,
  };

  let repo: {
    create: jest.Mock;
    save: jest.Mock;
    find: jest.Mock;
    findOne: jest.Mock;
    delete: jest.Mock;
    createQueryBuilder: jest.Mock;
  };
  let service: AgentFeedbackService;

  beforeEach(() => {
    repo = {
      create: jest.fn((data) => ({ id: 'fb-1', ...data })),
      save: jest.fn((row) => Promise.resolve(row)),
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn(),
      delete: jest.fn().mockResolvedValue({ affected: 0 }),
      createQueryBuilder: jest.fn(),
    };
    service = new AgentFeedbackService(repo as unknown as Repository<AgentFeedbackLog>);
  });

  it('scrubs 100% of cards, phones, PINFL, IMEI, passports, IPs, and case numbers', () => {
    const raw =
      'Karta 8600 1234 5678 9012, tel +998 90 555-44-33, JSHSHIR 31204951234567, IMEI 356938035643809, pasport AD1234567, IP 185.12.34.56, ariza #305 va M0110229/2026-18695';
    const masked = maskPiiForTraining(raw);

    expect(masked).toContain('<CARD>');
    expect(masked).toContain('<PHONE>');
    expect(masked).toContain('<PINFL>');
    expect(masked).toContain('<IMEI>');
    expect(masked).toContain('<PASSPORT>');
    expect(masked).toContain('<IP>');
    expect(masked).toContain('<REC_NUM>');

    expect(masked).not.toContain('8600');
    expect(masked).not.toContain('555');
    expect(masked).not.toContain('31204951234567');
    expect(masked).not.toContain('356938035643809');
    expect(masked).not.toContain('AD1234567');
    expect(masked).not.toContain('185.12.34.56');
    expect(masked).not.toContain('305');
    expect(masked).not.toContain('18695');
  });

  it('stores positive feedback as auto_gold and negative feedback as pending with masked PII', async () => {
    const up = await service.recordFeedback(
      {
        query: 'Karta 9860123456789012 dosyesi',
        routed_tool_id: 'intel.analyze_entity',
        routing_mode: 'fast_path',
        latency_ms: 190,
        rating: 'up',
      },
      staffUser,
    );
    expect(up.review_status).toBe('auto_gold');
    expect(up.masked_query).toBe('Karta <CARD> dosyesi');

    const down = await service.recordFeedback(
      {
        query: 'Chilonzordagi ochilmagan ishlarni ber',
        routed_tool_id: 'detected_crimes.list',
        corrected_tool_id: 'agent.chain',
        user_note: '90 111 22 33 raqamli ish emas, umumiy ro‘yxat',
        rating: 'down',
      },
      staffUser,
    );
    expect(down.review_status).toBe('pending');
    expect(repo.save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        corrected_tool_id: 'agent.chain',
        masked_user_note: expect.stringContaining('<PHONE>'),
      }),
    );
  });

  it('approves pending feedback and includes it in deterministic Knowledge Pack', async () => {
    repo.findOne.mockResolvedValueOnce({
      id: 'fb-2',
      masked_query: 'dropperlar ro‘yxati',
      routed_tool_id: 'intelligence.cards',
      corrected_tool_id: null,
      review_status: 'pending',
    });

    const reviewed = await service.reviewFeedback(
      'fb-2',
      { review_status: 'approved', corrected_tool_id: 'analytics.fraudsters' },
      superAdmin,
    );
    expect(reviewed.review_status).toBe('approved');
    expect(reviewed.corrected_tool_id).toBe('analytics.fraudsters');

    repo.find.mockResolvedValueOnce([
      {
        masked_query: 'dropperlar ro‘yxati',
        corrected_tool_id: 'analytics.fraudsters',
        routed_tool_id: 'intelligence.cards',
      },
      {
        masked_query: 'DROPPERLAR RO‘YXATI',
        corrected_tool_id: 'analytics.fraudsters',
        routed_tool_id: 'intelligence.cards',
      },
    ]);

    const pack = await service.getKnowledgePack();
    expect(pack.prototypes_count).toBe(1);
    expect(pack.kb_count).toBeGreaterThanOrEqual(8);
    expect(pack.version).toMatch(/^kp-[0-9a-f]{12}$/);
    expect(pack.sha256).toHaveLength(64);
  });

  it('rejects empty queries cleanly', async () => {
    await expect(
      service.recordFeedback(
        { query: ' ', routed_tool_id: 'dashboard.open', rating: 'up' },
        staffUser,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  describe('exportTrainingJsonl (router format)', () => {
    function queryFor(split: 'train' | 'gold-test'): string {
      for (let i = 0; i < 500; i++) {
        const q = `bugungi holat ${i}`;
        if (resolveFeedbackSplit(q) === split) return q;
      }
      throw new Error('no query found');
    }

    function row(over: Partial<AgentFeedbackLog>): AgentFeedbackLog {
      return {
        id: 'r',
        masked_query: queryFor('train'),
        query_hash: 'h',
        routed_tool_id: 'analytics.daily_brief',
        review_status: 'auto_gold',
        corrected_tool_id: null,
        current_route: '/applications/3fa85f64-5717-4562-b3fc-2c963f66afa6',
        candidate_tool_ids: ['dashboard.open', 'analytics.daily_brief'],
        routed_params: null,
        created_at: new Date(),
        ...over,
      } as AgentFeedbackLog;
    }

    function mockRows(rows: AgentFeedbackLog[]) {
      const qb = {
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue(rows),
      };
      repo.createQueryBuilder.mockReturnValue(qb);
    }

    it('skips legacy rows without router context and reports the skipped count', async () => {
      mockRows([
        row({ candidate_tool_ids: null }),
        row({ current_route: null }),
        row({ masked_query: queryFor('train') + ' x', candidate_tool_ids: ['unknown.tool'] }),
      ]);
      const out = await service.exportTrainingJsonl('train');
      expect(out.count).toBe(0);
      expect(out.skipped).toBe(3);
      expect(out.content).toBe('');
    });

    it('emits the exact router input/answer format with params and /no_think', async () => {
      mockRows([
        row({
          routed_params: { period: 'today', page: 2, latest: true, bogus: 'x' },
        }),
      ]);
      const out = await service.exportTrainingJsonl('train');
      expect(out.count).toBe(1);
      const parsed = JSON.parse(out.content) as {
        messages: Array<{ role: string; content: string }>;
      };
      expect(parsed.messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant']);
      expect(parsed.messages[0].content).toBe(`${TOOL_ROUTER_SYSTEM_PROMPT} /no_think`);

      const user = JSON.parse(parsed.messages[1].content) as {
        command: string;
        current_route: string;
        tools: Array<{ id: string; title: string; desc: string; route: string | null }>;
      };
      expect(Object.keys(user)).toEqual(['command', 'current_route', 'tools']);
      expect(user.current_route).toContain('3fa85f64-5717-4562-b3fc-2c963f66afa6');
      expect(user.tools.map((t) => t.id)).toEqual(['dashboard.open', 'analytics.daily_brief']);
      expect(Object.keys(user.tools[0])).toEqual(['id', 'title', 'desc', 'route']);
      expect(user.tools[0].route).toBe('/');

      const answer = JSON.parse(parsed.messages[2].content) as Record<string, unknown>;
      expect(answer.tool_id).toBe('analytics.daily_brief');
      expect(typeof answer.reply).toBe('string');
      expect(answer.period).toBe('today');
      expect(answer.page).toBe(2);
      expect(answer.latest).toBe(true);
      expect(answer.district_name).toBeNull();
      expect(answer).not.toHaveProperty('bogus');
      expect(answer).not.toHaveProperty('source');
    });

    it('correction overrides the tool and drops the routed params', async () => {
      mockRows([
        row({
          review_status: 'approved',
          corrected_tool_id: 'dashboard.open',
          routed_params: { period: 'today' },
        }),
      ]);
      const out = await service.exportTrainingJsonl('train');
      const parsed = JSON.parse(out.content) as { messages: Array<{ content: string }> };
      const answer = JSON.parse(parsed.messages[2].content) as Record<string, unknown>;
      expect(answer.tool_id).toBe('dashboard.open');
      expect(answer.period).toBeNull();
    });

    it('masks PII in command and params', async () => {
      mockRows([
        row({
          masked_query: queryFor('train') + ' 8600 1234 5678 9012',
          routed_params: { card_number: '8600123456789012' },
        }),
      ]);
      // masked_query may land in the other split after the suffix; export both and merge
      const train = await service.exportTrainingJsonl('train');
      const gold = await service.exportTrainingJsonl('gold-test');
      const content = train.content + gold.content;
      expect(content).not.toContain('8600');
      expect(content).toContain('<CARD>');
    });

    it('split is deterministic and complementary', async () => {
      const q = queryFor('gold-test');
      expect(resolveFeedbackSplit(q)).toBe('gold-test');
      expect(resolveFeedbackSplit(q.toUpperCase())).toBe('gold-test');
      mockRows([row({ masked_query: q })]);
      expect((await service.exportTrainingJsonl('train')).count).toBe(0);
      expect((await service.exportTrainingJsonl('gold-test')).count).toBe(1);
      expect((await service.exportTrainingJsonl('gold-test')).count).toBe(1);
    });
  });
});

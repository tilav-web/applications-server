import { BadRequestException } from '@nestjs/common';
import type { Repository } from 'typeorm';

import { Role } from '../../common/enums/role.enum';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { AgentFeedbackService, maskPiiForTraining } from './agent-feedback.service';
import type { AgentFeedbackLog } from './entities/agent-feedback-log.entity';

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
});

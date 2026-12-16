import { ROLES_KEY } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/enums/role.enum';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { AgentTurnLogController } from './agent-turn-log.controller';
import { AGENT_TURN_LOG_RETENTION_DAYS, AgentTurnLogService } from './agent-turn-log.service';
import type { CreateAgentTurnLogDto } from './dto/agent-turn-log.dto';

function makeQb() {
  const qb: Record<string, jest.Mock> = {};
  for (const m of [
    'leftJoinAndSelect',
    'select',
    'andWhere',
    'where',
    'orderBy',
    'skip',
    'take',
    'insert',
    'into',
    'values',
    'setParameter',
    'returning',
  ]) {
    qb[m] = jest.fn(() => qb);
  }
  qb.getManyAndCount = jest.fn().mockResolvedValue([[], 0]);
  qb.getOne = jest.fn().mockResolvedValue(null);
  qb.execute = jest.fn().mockResolvedValue({ raw: [{ id: 'log-1' }] });
  return qb;
}

describe('AgentTurnLogService', () => {
  const user: JwtAccessPayload = { sub: 'auth-1', username: 'x', role: Role.STAFF };
  let qb: ReturnType<typeof makeQb>;
  let repo: { createQueryBuilder: jest.Mock; delete: jest.Mock };
  let service: AgentTurnLogService;

  beforeEach(() => {
    qb = makeQb();
    repo = { createQueryBuilder: jest.fn(() => qb), delete: jest.fn() };
    service = new AgentTurnLogService(repo as never);
  });

  it('record maps identity from JWT and returns id', async () => {
    const dto = { question: 'q', action: 'navigate', ok: true } as CreateAgentTurnLogDto;
    await expect(service.record(dto, user)).resolves.toEqual({ id: 'log-1' });
    const values = qb.values.mock.calls[0][0];
    expect(values.user_role).toBe(Role.STAFF);
    expect(typeof values.user_id).toBe('function');
    expect(qb.setParameter).toHaveBeenCalledWith('authId', 'auth-1');
    expect(values.question).toBe('q');
    expect(values.params).toBeNull();
  });

  it('list applies filters, Tashkent day bounds and pagination', async () => {
    await service.list({
      page: 3,
      limit: 20,
      user_id: 'uid',
      tool_id: 't',
      action: 'a',
      ok: 'false',
      date_from: '2026-12-01',
      date_to: '2026-12-02',
      q: '50%',
    });
    const calls = qb.andWhere.mock.calls;
    expect(calls).toEqual(
      expect.arrayContaining([
        ['l.user_id = :userId', { userId: 'uid' }],
        ['l.tool_id = :toolId', { toolId: 't' }],
        ['l.action = :action', { action: 'a' }],
        ['l.ok = :ok', { ok: false }],
        ['l.created_at >= :dateFrom', { dateFrom: new Date('2026-12-01T00:00:00.000+05:00') }],
        ['l.created_at <= :dateTo', { dateTo: new Date('2026-12-02T23:59:59.999+05:00') }],
      ]),
    );
    const qCall = calls.find((c) => String(c[0]).includes('ILIKE'));
    expect(qCall?.[1]).toEqual({ q: '%50\\%%' });
    expect(qb.orderBy).toHaveBeenCalledWith('l.created_at', 'DESC');
    expect(qb.skip).toHaveBeenCalledWith(40);
    expect(qb.take).toHaveBeenCalledWith(20);
  });

  it('list truncates summary and maps user', async () => {
    qb.getManyAndCount.mockResolvedValue([
      [
        {
          id: '1',
          user_id: 'u1',
          user_role: 'STAFF',
          user: { id: 'u1', first_name: 'Ali', last_name: 'Vali' },
          summary: 'x'.repeat(500),
        },
      ],
      1,
    ]);
    const res = await service.list({});
    expect(res.page).toBe(1);
    expect(res.limit).toBe(50);
    expect(res.items[0].summary).toHaveLength(300);
    expect(res.items[0].user).toEqual({ id: 'u1', full_name: 'Ali Vali', role: 'STAFF' });
  });

  it('pruneExpired deletes rows older than the retention cutoff', async () => {
    repo.delete.mockResolvedValue({ affected: 4 });
    const now = new Date('2026-12-16T00:00:00.000Z');
    await expect(service.pruneExpired(now)).resolves.toBe(4);
    const where = repo.delete.mock.calls[0][0];
    const cutoff = where.created_at.value as Date;
    expect(now.getTime() - cutoff.getTime()).toBe(AGENT_TURN_LOG_RETENTION_DAYS * 86400000);
  });
});

describe('AgentTurnLogController roles', () => {
  const handler = (name: keyof AgentTurnLogController) =>
    Object.getOwnPropertyDescriptor(AgentTurnLogController.prototype, name)?.value as object;

  it('GETs are SUPER_ADMIN only, POST open to all authenticated roles', () => {
    expect(Reflect.getMetadata(ROLES_KEY, handler('list'))).toEqual([Role.SUPER_ADMIN]);
    expect(Reflect.getMetadata(ROLES_KEY, handler('getOne'))).toEqual([Role.SUPER_ADMIN]);
    expect(Reflect.getMetadata(ROLES_KEY, handler('record'))).toBeUndefined();
  });
});

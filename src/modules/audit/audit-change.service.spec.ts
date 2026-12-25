import { ForbiddenException, HttpException, NotFoundException } from '@nestjs/common';
import { PassThrough } from 'stream';

import { Role } from '../../common/enums/role.enum';
import { StaffDirectory } from '../../common/utils/staff-identity.util';
import {
  AuditChangeService,
  CHANGES_EXPORT_MAX_ROWS,
  formatTashkentDateTime,
} from './audit-change.service';
import { DisplayNames } from './audit-display.service';

const UUID = '3f2b8c1e-1111-4222-8333-444455556666';
const DISTRICT_A = 'aaaaaaaa-1111-4222-8333-444455556666';
const DISTRICT_B = 'bbbbbbbb-1111-4222-8333-444455556666';

function setup(opts: { allowed: string[]; row?: Record<string, string | null> | null }) {
  const qb = {
    orderBy: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    take: jest.fn().mockReturnThis(),
    getManyAndCount: jest.fn().mockResolvedValue([[{ id: 'c1' }], 1]),
  };
  const changeRepo = { createQueryBuilder: jest.fn().mockReturnValue(qb) };
  const userRepo = {
    findOne: jest
      .fn()
      .mockResolvedValue({ assigned_districts: opts.allowed.map((id) => ({ id })) }),
  };
  const dataSource = {
    query: jest
      .fn()
      .mockResolvedValue(opts.row === null ? [] : [opts.row ?? { district_id: DISTRICT_A }]),
  };
  const service = new AuditChangeService(
    changeRepo as never,
    userRepo as never,
    dataSource as never,
    { load: jest.fn().mockResolvedValue({ describe: () => ({ fields: [] }) }) } as never,
  );
  return { service, qb, dataSource };
}

describe('AuditChangeService.getChanges access control', () => {
  it('global list is SUPER_ADMIN and ADMIN only', async () => {
    const { service } = setup({ allowed: [] });
    await expect(
      service.getChanges({}, { sub: 'u', username: 'x', role: Role.STAFF }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const adm = await service.getChanges({}, { sub: 'u', username: 'x', role: Role.ADMIN });
    expect(adm.items).toHaveLength(1);
    const ok = await service.getChanges({}, { sub: 'u', username: 'x', role: Role.SUPER_ADMIN });
    expect(ok.items).toHaveLength(1);
  });

  it('district officer sees history only for entities in own districts', async () => {
    const own = setup({ allowed: [DISTRICT_A], row: { district_id: DISTRICT_A } });
    const res = await own.service.getChanges(
      { entity_type: 'application', entity_id: UUID },
      { sub: 'u', username: 'x', role: Role.DISTRICT_OFFICER },
    );
    expect(res.meta.total).toBe(1);

    const other = setup({ allowed: [DISTRICT_B], row: { district_id: DISTRICT_A } });
    const denied = await other.service
      .getChanges(
        { entity_type: 'application', entity_id: UUID },
        { sub: 'u', username: 'x', role: Role.DISTRICT_OFFICER },
      )
      .catch((e: unknown) => e);
    // «tumaningiz emas» va «topilmadi» bir xil 404
    expect(denied).toBeInstanceOf(NotFoundException);
    const missing = setup({ allowed: [DISTRICT_A], row: null });
    const notFound = await missing.service
      .getChanges(
        { entity_type: 'application', entity_id: UUID },
        { sub: 'u', username: 'x', role: Role.DISTRICT_OFFICER },
      )
      .catch((e: unknown) => e);
    expect((notFound as Error).message).toBe((denied as Error).message);
  });

  it('unscoped roles can read a record history, entity history ignores other filters', async () => {
    const { service, qb } = setup({ allowed: [] });
    await service.getChanges(
      { entity_type: 'criminal_case', entity_id: UUID, username: 'someone-else' },
      { sub: 'u', username: 'x', role: Role.STAFF },
    );
    const clauses = qb.andWhere.mock.calls.map((c) => c[0] as string);
    expect(clauses.some((c) => c.includes('username'))).toBe(false);
    expect(clauses.some((c) => c.includes('entity_id'))).toBe(true);
  });

  it('non-viewable entity types are admin-only for scoped roles', async () => {
    const { service } = setup({ allowed: [DISTRICT_A] });
    await expect(
      service.getChanges(
        { entity_type: 'user', entity_id: UUID },
        { sub: 'u', username: 'x', role: Role.DISTRICT_OFFICER },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('AuditChangeService.exportChangesToExcel', () => {
  function exportSetup(batches: unknown[][], total: number, lockFree = true) {
    const qb = {
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      getRawOne: jest.fn().mockResolvedValue({ total: String(total) }),
      getMany: jest.fn(),
    };
    batches.forEach((b) => qb.getMany.mockResolvedValueOnce(b));
    qb.getMany.mockResolvedValue([]);
    const redis = {
      getClient: jest.fn().mockReturnValue({}),
      setNx: jest.fn().mockResolvedValue(lockFree),
      del: jest.fn().mockResolvedValue(1),
    };
    const service = new AuditChangeService(
      { createQueryBuilder: jest.fn().mockReturnValue(qb) } as never,
      {} as never,
      {} as never,
      // Haqiqiy nomlash: bo'sh lug'at bilan
      {
        load: () => Promise.resolve(new DisplayNames(new StaffDirectory([]), new Map(), new Map())),
      } as never,
      redis as never,
    );
    const headers: Record<string, string> = {};
    const res = Object.assign(new PassThrough(), {
      setHeader: (k: string, v: string) => {
        headers[k] = v;
      },
    });
    res.resume();
    return { service, qb, headers, res, redis };
  }

  const ADMIN = { sub: 'u', username: 'x', role: Role.ADMIN };

  const rec = (i: number, fields: number) => ({
    id: String(i),
    created_at: new Date('2026-03-04T20:30:00Z'),
    entity_type: 'application',
    entity_id: 'a' + i,
    action: 'UPDATE',
    changes: Object.fromEntries(
      Array.from({ length: fields }, (_, k) => ['f' + k, { old: 'o', new: 'n' }]),
    ),
    username: 'ali',
    role: 'ADMIN',
    request_id: 'req',
    source: 'HTTP',
    summary: '12/3',
  });

  it('is limited to SUPER_ADMIN/ADMIN and streams one row per field with list filters', async () => {
    const { service, qb, headers, res, redis } = exportSetup([[rec(1, 3)]], 3);
    await expect(
      service.exportChangesToExcel({}, { sub: 'u', username: 'x', role: Role.STAFF }, res as never),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await service.exportChangesToExcel(
      { entity_type: 'application', username: 'ali' },
      ADMIN,
      res as never,
    );
    expect(qb.andWhere.mock.calls.map((c) => c[0] as string).join(' ')).toContain('entity_type');
    expect(headers['X-Export-Rows']).toBe('3');
    expect(headers['X-Export-Truncated']).toBe('false');
    expect(redis.del).toHaveBeenCalledTimes(1); // qulf finally da bo'shatiladi
  });

  it('uses keyset paging on (created_at, id) instead of skip/offset', async () => {
    const page = Array.from({ length: 2000 }, (_, i) => rec(i, 1));
    const { service, qb, res } = exportSetup([page, [rec(9999, 1)]], 2001);
    await service.exportChangesToExcel({}, ADMIN, res as never);
    const wheres = qb.andWhere.mock.calls.map((c) => c[0] as string);
    expect(wheres.some((w) => w.includes('c.id) < (:curTs, :curId)'))).toBe(true);
    expect(qb.andWhere.mock.calls.find((c) => String(c[0]).includes(':curId'))![1]).toMatchObject({
      curId: '1999',
    });
  });

  it('decides truncation up front via COUNT and caps at 50k rows', async () => {
    const big = Array.from({ length: 2000 }, (_, i) => rec(i, 3));
    const { service, headers, res } = exportSetup(
      Array.from({ length: 10 }, () => big),
      60_000,
    );
    await service.exportChangesToExcel({}, ADMIN, res as never);
    expect(headers['X-Export-Truncated']).toBe('true');
    expect(headers['X-Export-Rows']).toBe(String(CHANGES_EXPORT_MAX_ROWS));
  }, 120_000);

  it('returns 429 with an Uzbek message when another export of the same user is running', async () => {
    const { service, res, redis } = exportSetup([], 0, false);
    const err = await service
      .exportChangesToExcel({}, ADMIN, res as never)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect((err as HttpException).getStatus()).toBe(429);
    expect((err as HttpException).message).toMatch(/eksport/i);
    expect(redis.del).not.toHaveBeenCalled(); // boshqaning qulfini o'chirmaymiz
  });

  it('formats dates as dd.mm.yyyy HH:mm in Tashkent time', () => {
    expect(formatTashkentDateTime(new Date('2026-03-04T20:30:00Z'))).toBe('05.03.2026 01:30');
  });
});

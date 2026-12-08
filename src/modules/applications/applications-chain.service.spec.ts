import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { Repository } from 'typeorm';

import { ApplicationRepeatType } from '../../common/enums/appeal-classification.enum';
import { Role } from '../../common/enums/role.enum';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import type { User } from '../users/user.entity';
import type { Application } from './application.entity';
import { ApplicationsChainService } from './applications-chain.service';

describe('ApplicationsChainService', () => {
  let service: ApplicationsChainService;
  let appRepo: {
    findOne: jest.Mock;
    find: jest.Mock;
    update: jest.Mock;
    createQueryBuilder: jest.Mock;
  };
  let userRepo: { findOne: jest.Mock };

  beforeEach(() => {
    appRepo = {
      findOne: jest.fn(),
      find: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      createQueryBuilder: jest.fn(),
    };
    userRepo = {
      findOne: jest.fn().mockResolvedValue({
        auth_id: 'officer-1',
        assigned_districts: [{ id: 'dist-a' }],
      }),
    };

    service = new ApplicationsChainService(
      appRepo as unknown as Repository<Application>,
      userRepo as unknown as Repository<User>,
    );
  });

  it('resolves PRIMARY and orphan REPEAT chains cleanly', async () => {
    const primary = await service.resolveApplicationChain(
      appRepo as unknown as Repository<Application>,
      ApplicationRepeatType.PRIMARY,
      'ignored-parent',
    );
    expect(primary).toEqual({
      repeat_type: ApplicationRepeatType.PRIMARY,
      parent_application_id: null,
      root_application_id: null,
      repeat_sequence: 1,
    });

    const orphanRepeat = await service.resolveApplicationChain(
      appRepo as unknown as Repository<Application>,
      ApplicationRepeatType.REPEAT,
      null,
    );
    expect(orphanRepeat).toEqual({
      repeat_type: ApplicationRepeatType.REPEAT,
      parent_application_id: null,
      root_application_id: null,
      repeat_sequence: 2,
    });
  });

  it('enforces missing parent (404), cross-district IDOR (403), and cycle detection (400) in resolveApplicationChain', async () => {
    appRepo.findOne.mockResolvedValueOnce(null);
    await expect(
      service.resolveApplicationChain(
        appRepo as unknown as Repository<Application>,
        ApplicationRepeatType.REPEAT,
        'missing-parent',
      ),
    ).rejects.toThrow(NotFoundException);

    // Cross-district parent rejected for district officer
    appRepo.findOne.mockResolvedValueOnce({
      id: 'parent-other',
      district_id: 'dist-b',
      parent_application_id: null,
      root_application_id: null,
      repeat_sequence: 1,
    });
    await expect(
      service.resolveApplicationChain(
        appRepo as unknown as Repository<Application>,
        ApplicationRepeatType.REPEAT,
        'parent-other',
        'app-cur',
        ['dist-a'],
      ),
    ).rejects.toThrow(ForbiddenException);

    // Cycle: app-cur -> parent-2 -> parent-1 -> app-cur
    appRepo.findOne
      .mockResolvedValueOnce({
        id: 'parent-2',
        district_id: 'dist-a',
        parent_application_id: 'parent-1',
        root_application_id: 'app-cur',
        repeat_sequence: 2,
      })
      .mockResolvedValueOnce({ id: 'parent-1', parent_application_id: 'app-cur' })
      .mockResolvedValueOnce({ id: 'app-cur', parent_application_id: null });

    await expect(
      service.resolveApplicationChain(
        appRepo as unknown as Repository<Application>,
        ApplicationRepeatType.REPEAT,
        'parent-2',
        'app-cur',
        ['dist-a'],
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('computes root_application_id and next repeat_sequence for valid repeat chains', async () => {
    appRepo.findOne.mockResolvedValueOnce({
      id: 'app-2',
      district_id: 'dist-a',
      parent_application_id: 'app-1',
      root_application_id: 'app-1',
      repeat_sequence: 2,
    });
    appRepo.findOne.mockResolvedValueOnce({ id: 'app-1', parent_application_id: null });

    const qb = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getRawOne: jest.fn().mockResolvedValue({ maxSeq: '3' }),
    };
    appRepo.createQueryBuilder.mockReturnValueOnce(qb);

    const res = await service.resolveApplicationChain(
      appRepo as unknown as Repository<Application>,
      ApplicationRepeatType.DUPLICATE,
      'app-2',
      'app-4',
      ['dist-a'],
    );

    expect(res).toEqual({
      repeat_type: ApplicationRepeatType.DUPLICATE,
      parent_application_id: 'app-2',
      root_application_id: 'app-1',
      repeat_sequence: 4,
    });
  });

  it('attaches chain_count to application items and scopes getApplicationChainForCurrent by district', async () => {
    const countQb = {
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      groupBy: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockResolvedValue([{ rootId: 'root-1', cnt: 3 }]),
    };
    appRepo.createQueryBuilder.mockReturnValueOnce(countQb);

    const items = [
      { id: 'root-1', root_application_id: null } as Application,
      { id: 'child-1', root_application_id: 'root-1' } as Application,
      { id: 'solo-1', root_application_id: null } as Application,
    ];
    await service.attachChainCounts(items);
    expect(items[0].chain_count).toBe(3);
    expect(items[1].chain_count).toBe(3);
    expect(items[2].chain_count).toBe(1);

    const chainQb = {
      leftJoinAndSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([
        {
          id: 'root-1',
          application_number: 'A-1',
          created_at: new Date('2026-12-01'),
          repeat_type: ApplicationRepeatType.PRIMARY,
          repeat_sequence: 1,
          status: 'new',
          transfer: { amount: 500000, currency: 'UZS' },
        },
      ]),
    };
    appRepo.createQueryBuilder.mockReturnValueOnce(chainQb);

    const officer: JwtAccessPayload = {
      sub: 'officer-1',
      username: 'off1',
      role: Role.DISTRICT_OFFICER,
    };
    const chain = await service.getApplicationChainForCurrent(
      { id: 'child-1', root_application_id: 'root-1' } as Application,
      officer,
    );
    expect(chain.root_application_id).toBe('root-1');
    expect(chain.total).toBe(1);
    expect(chainQb.andWhere).toHaveBeenCalledWith('app.district_id IN (:...userDistricts)', {
      userDistricts: ['dist-a'],
    });
  });

  it('re-parents direct children when a middle node is deleted, and promotes the earliest descendant when root is deleted', async () => {
    // 1. Middle node deleted -> children re-attached to grandparent
    await service.detachDeletedApplicationFromChain({
      id: 'node-2',
      parent_application_id: 'root-1',
    } as Application);
    expect(appRepo.update).toHaveBeenCalledWith(
      { parent_application_id: 'node-2', is_deleted: false },
      { parent_application_id: 'root-1' },
    );

    appRepo.update.mockClear();

    // 2. Root node deleted -> first descendant becomes new root; others re-rooted
    appRepo.find.mockResolvedValueOnce([
      { id: 'child-1', parent_application_id: 'root-1', repeat_sequence: 2 },
      { id: 'child-2', parent_application_id: 'root-1', repeat_sequence: 3 },
      { id: 'grandchild-1', parent_application_id: 'child-1', repeat_sequence: 4 },
    ]);

    await service.detachDeletedApplicationFromChain({
      id: 'root-1',
      parent_application_id: null,
    } as Application);

    expect(appRepo.update).toHaveBeenNthCalledWith(1, 'child-1', {
      parent_application_id: null,
      root_application_id: null,
      repeat_sequence: 1,
    });
    expect(appRepo.update).toHaveBeenNthCalledWith(2, 'child-2', {
      root_application_id: 'child-1',
      parent_application_id: 'child-1',
    });
    expect(appRepo.update).toHaveBeenNthCalledWith(3, 'grandchild-1', {
      root_application_id: 'child-1',
    });
  });
});

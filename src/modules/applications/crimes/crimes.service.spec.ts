import { BadRequestException } from '@nestjs/common';
import type { Repository } from 'typeorm';

import type { Crime } from './crime.entity';
import { CrimesService } from './crimes.service';

describe('CrimesService', () => {
  let service: CrimesService;
  let repo: {
    count: jest.Mock;
    findOne: jest.Mock;
    findAndCount: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    remove: jest.Mock;
    manager: { query: jest.Mock };
  };

  beforeEach(() => {
    repo = {
      count: jest.fn().mockResolvedValue(0),
      findOne: jest.fn().mockResolvedValue(null),
      findAndCount: jest.fn().mockResolvedValue([[], 0]),
      create: jest.fn((data: Partial<Crime>) => ({ ...data })),
      save: jest.fn((entity: Partial<Crime>) => Promise.resolve({ id: 'crime-1', ...entity })),
      remove: jest.fn().mockResolvedValue(undefined),
      manager: { query: jest.fn().mockResolvedValue([{ cnt: 0 }]) },
    };

    service = new CrimesService(repo as unknown as Repository<Crime>);
  });

  it('seeds default crimes with sequential sort_order when table is empty', async () => {
    repo.count.mockResolvedValueOnce(0);
    await service.onModuleInit();

    expect(repo.create).toHaveBeenCalledTimes(3);
    expect(repo.create).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        article: 'Firibgarlik',
        sort_order: 1,
        description: expect.stringContaining('168-modda'),
      }),
    );
    expect(repo.create).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        article: "O'g'rilik",
        sort_order: 2,
        description: expect.stringContaining('169-modda'),
      }),
    );
    expect(repo.create).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({ article: 'Boshqa', sort_order: 3 }),
    );
  });

  it('backfills empty description on existing Firibgarlik and O‘g‘rilik without overwriting custom text', async () => {
    repo.count.mockResolvedValueOnce(3);
    const firibgarlik = { id: 'c-1', article: 'Firibgarlik', description: null };
    const ogrilik = { id: 'c-2', article: "O'g'rilik", description: 'Maxsus izoh' };
    repo.findOne
      .mockResolvedValueOnce(firibgarlik)
      .mockResolvedValueOnce(ogrilik)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null);

    await service.onModuleInit();

    expect(repo.save).toHaveBeenCalledTimes(1);
    expect(firibgarlik.description).toContain('168-modda');
    expect(ogrilik.description).toBe('Maxsus izoh');
  });

  it('orders findAll results by sort_order ASC then article ASC and scopes APPLICATION by default', async () => {
    const mockItems = [{ id: 'c1', article: 'Firibgarlik', sort_order: 1, scope: 'APPLICATION' }];
    repo.findAndCount.mockResolvedValueOnce([mockItems, 1]);

    const res = await service.findAll(1, 50);

    expect(repo.findAndCount).toHaveBeenCalledWith({
      where: { scope: 'APPLICATION' },
      order: { sort_order: 'ASC', article: 'ASC' },
      skip: 0,
      take: 50,
    });
    expect(res.items).toEqual(mockItems);
    expect(res.meta.total).toBe(1);

    repo.findAndCount.mockResolvedValueOnce([[], 0]);
    await service.findAll(1, 50, undefined, 'CRIMINAL_CODE');
    expect(repo.findAndCount).toHaveBeenLastCalledWith({
      where: { scope: 'CRIMINAL_CODE' },
      order: { sort_order: 'ASC', article: 'ASC' },
      skip: 0,
      take: 50,
    });
  });

  it('persists sort_order on create and defaults to 0 when omitted', async () => {
    await service.create({ article: 'Firibgarlik', sort_order: 3 });
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ article: 'Firibgarlik', sort_order: 3 }),
    );

    await service.create({ article: "O'g'rilik" });
    expect(repo.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ article: "O'g'rilik", sort_order: 0 }),
    );
  });

  it('updates sort_order cleanly without requiring article/title', async () => {
    const existing = {
      id: 'crime-1',
      article: 'Firibgarlik',
      title: 'Firibgarlik',
      sort_order: 5,
    };
    repo.findOne.mockResolvedValueOnce(existing);

    const updated = await service.update('crime-1', { sort_order: 1 });

    expect(updated.sort_order).toBe(1);
    expect(repo.save).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'crime-1', sort_order: 1 }),
    );
  });

  it('rejects empty article when article is explicitly blanked on update', async () => {
    repo.findOne.mockResolvedValueOnce({ id: 'crime-1', article: 'Firibgarlik', sort_order: 1 });
    await expect(service.update('crime-1', { article: '   ' })).rejects.toThrow(
      BadRequestException,
    );
  });
});

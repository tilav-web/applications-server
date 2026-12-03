import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { Repository } from 'typeorm';

import type { ApplicationRowColorItem } from './application-row-color.entity';
import { RowColorsService } from './row-colors.service';

describe('RowColorsService', () => {
  let service: RowColorsService;
  let repo: {
    count: jest.Mock;
    find: jest.Mock;
    findOne: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    remove: jest.Mock;
    manager: { query: jest.Mock };
  };

  beforeEach(() => {
    repo = {
      count: jest.fn().mockResolvedValue(0),
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn((data: Partial<ApplicationRowColorItem>) => ({ ...data })),
      save: jest.fn((entity: Partial<ApplicationRowColorItem>) =>
        Promise.resolve({ id: 'rc-1', ...entity }),
      ),
      remove: jest.fn().mockResolvedValue(undefined),
      manager: { query: jest.fn().mockResolvedValue([{ cnt: 0 }]) },
    };

    service = new RowColorsService(repo as unknown as Repository<ApplicationRowColorItem>);
  });

  it('seeds 6 default row colors with meanings when empty', async () => {
    repo.count.mockResolvedValueOnce(0);
    await service.seedDefaults();
    expect(repo.save).toHaveBeenCalledTimes(6);
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'red',
        name: 'Qizil',
        meaning: 'Shoshilinch / Muhim ariza',
      }),
    );
  });

  it('requires non-empty name and meaning and deduplicates names on create', async () => {
    await expect(service.create({ name: ' ', meaning: 'Test' })).rejects.toThrow(
      BadRequestException,
    );
    await expect(service.create({ name: 'Firuza', meaning: ' ' })).rejects.toThrow(
      BadRequestException,
    );

    repo.findOne.mockResolvedValueOnce({ id: 'existing', name: 'Firuza' });
    await expect(service.create({ name: 'Firuza', meaning: 'Nazorat' })).rejects.toThrow(
      BadRequestException,
    );
  });

  it('creates and updates a row color with normalized uppercase hex', async () => {
    const created = await service.create({
      name: 'Firuza',
      meaning: 'Kiber tahlil uchun',
      hex_color: '#14b8a6',
      sort_order: 7,
    });
    expect(created.hex_color).toBe('#14B8A6');
    expect(created.meaning).toBe('Kiber tahlil uchun');

    repo.findOne.mockResolvedValueOnce({
      id: 'rc-1',
      code: 'firuza',
      name: 'Firuza',
      meaning: 'Kiber tahlil uchun',
      hex_color: '#14B8A6',
      sort_order: 7,
      is_active: true,
    });
    const updated = await service.update('rc-1', { meaning: 'Alohida tahlil' });
    expect(updated.meaning).toBe('Alohida tahlil');
  });

  it('blocks deletion when applications still use the color code', async () => {
    repo.findOne.mockResolvedValueOnce({
      id: 'rc-1',
      code: 'red',
      name: 'Qizil',
      meaning: 'Shoshilinch / Muhim ariza',
    });
    repo.manager.query.mockResolvedValueOnce([{ cnt: 3 }]);

    await expect(service.remove('rc-1')).rejects.toThrow(ConflictException);
    await expect(service.findOne('missing-id')).rejects.toThrow(NotFoundException);
  });
});

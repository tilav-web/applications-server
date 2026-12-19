import type { Repository } from 'typeorm';

import type { SystemSetting } from '../audit/system-setting.entity';
import type { User } from '../users/user.entity';
import { SYSTEM_THEME_KEY, UiThemeService } from './ui-theme.service';

function setup(stored?: string) {
  const rows = new Map<string, string>();
  if (stored !== undefined) rows.set(SYSTEM_THEME_KEY, stored);
  const settingsRepo = {
    findOne: jest.fn(({ where: { key } }: { where: { key: string } }) =>
      Promise.resolve(rows.has(key) ? { key, value: rows.get(key) } : null),
    ),
    save: jest.fn((row: { key: string; value: string }) => {
      rows.set(row.key, row.value);
      return Promise.resolve(row);
    }),
    delete: jest.fn(({ key }: { key: string }) => {
      rows.delete(key);
      return Promise.resolve({ affected: 1 });
    }),
  };
  const qb = {
    update: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    execute: jest.fn().mockResolvedValue({ affected: 7 }),
  };
  const userRepo = { createQueryBuilder: jest.fn(() => qb) };
  const service = new UiThemeService(
    settingsRepo as unknown as Repository<SystemSetting>,
    userRepo as unknown as Repository<User>,
  );
  return { service, rows, qb };
}

describe('UiThemeService', () => {
  it("sozlama yo'q bo'lsa bo'sh obyekt qaytaradi", async () => {
    await expect(setup().service.getSystemTheme()).resolves.toEqual({});
  });

  it("buzilgan JSON va noma'lum kalitlarga chidamli", async () => {
    await expect(setup('{oops').service.getSystemTheme()).resolves.toEqual({});
    await expect(
      setup(JSON.stringify({ accent: 'teal', hacker: 1 })).service.getSystemTheme(),
    ).resolves.toEqual({ accent: 'teal' });
  });

  it('saqlaydi va qaytaradi; apply_to_all hodimlar sozlamasini tozalaydi', async () => {
    const { service, rows, qb } = setup();
    const res = await service.setSystemTheme(
      { accent: 'custom', custom_color: '#FF0000', bg_color: null },
      true,
    );
    expect(res.reset_users).toBe(7);
    expect(qb.execute).toHaveBeenCalled();
    expect(JSON.parse(rows.get(SYSTEM_THEME_KEY) ?? '{}')).toEqual({
      accent: 'custom',
      custom_color: '#FF0000',
      bg_color: null,
    });
    await expect(service.getSystemTheme()).resolves.toMatchObject({ custom_color: '#FF0000' });
  });

  it("apply_to_all bo'lmasa hodimlarga tegmaydi; tozalash ishlaydi", async () => {
    const { service, qb } = setup();
    await service.setSystemTheme({ surface: 'neutral' }, false);
    expect(qb.execute).not.toHaveBeenCalled();
    await service.clearSystemTheme();
    await expect(service.getSystemTheme()).resolves.toEqual({});
  });
});

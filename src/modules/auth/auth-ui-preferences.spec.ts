import { NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { JwtService } from '@nestjs/jwt';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import type { Repository } from 'typeorm';

import type { RedisService } from '../redis/redis.service';
import type { User } from '../users/user.entity';
import type { Auth } from './auth.entity';
import { AuthService } from './auth.service';
import { UpdateUiPreferencesDto } from './dto/update-ui-preferences.dto';

describe('AuthService — UI preferences', () => {
  let service: AuthService;
  let userRepo: { findOne: jest.Mock; update: jest.Mock };

  beforeEach(() => {
    userRepo = {
      findOne: jest.fn(),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    service = new AuthService(
      {} as Repository<Auth>,
      userRepo as unknown as Repository<User>,
      {} as JwtService,
      { get: jest.fn() } as unknown as ConfigService,
      {} as RedisService,
    );
  });

  it('returns stored prefs, or {} when the user has none', async () => {
    userRepo.findOne.mockResolvedValueOnce({ id: 'u1', ui_prefs: { accent: 'teal' } });
    await expect(service.getUiPreferences('a1')).resolves.toEqual({ accent: 'teal' });

    userRepo.findOne.mockResolvedValueOnce(null);
    await expect(service.getUiPreferences('a1')).resolves.toEqual({});
    expect(userRepo.findOne).toHaveBeenCalledWith(
      expect.objectContaining({ where: { auth_id: 'a1' } }),
    );
  });

  it('merges a partial update into existing prefs', async () => {
    userRepo.findOne.mockResolvedValueOnce({
      id: 'u1',
      ui_prefs: { accent: 'teal', surface: 'neutral' },
    });
    const result = await service.updateUiPreferences('a1', {
      accent: 'custom',
      custom_hue: 25,
    });
    expect(result).toEqual({ accent: 'custom', custom_hue: 25, surface: 'neutral' });
    expect(userRepo.update).toHaveBeenCalledWith({ id: 'u1' }, { ui_prefs: result });
  });

  it('ignores keys outside the known set', async () => {
    userRepo.findOne.mockResolvedValueOnce({ id: 'u1', ui_prefs: {} });
    const dto = { surface: 'contrast', role: 'SUPER_ADMIN' } as unknown as UpdateUiPreferencesDto;
    const result = await service.updateUiPreferences('a1', dto);
    expect(result).toEqual({ surface: 'contrast' });
  });

  it('throws when the auth has no user profile', async () => {
    userRepo.findOne.mockResolvedValueOnce(null);
    await expect(service.updateUiPreferences('a1', { accent: 'blue' })).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('UpdateUiPreferencesDto', () => {
  const check = (body: Record<string, unknown>) =>
    validate(plainToInstance(UpdateUiPreferencesDto, body));

  it('accepts valid values', async () => {
    expect(
      await check({
        theme_preference: 'system',
        accent: 'violet',
        custom_hue: 359,
        surface: 'tinted',
      }),
    ).toHaveLength(0);
  });

  it('rejects unknown enum values and out-of-range hue', async () => {
    const errors = await check({
      theme_preference: 'sepia',
      accent: 'red',
      custom_hue: 360,
      surface: 'glass',
    });
    expect(errors.map((e) => e.property).sort()).toEqual(
      ['accent', 'custom_hue', 'surface', 'theme_preference'].sort(),
    );
  });

  it('rejects non-integer hue', async () => {
    expect(await check({ custom_hue: 12.5 })).toHaveLength(1);
  });
});

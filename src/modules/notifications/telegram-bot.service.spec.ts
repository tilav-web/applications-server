import { BadRequestException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { ModuleRef } from '@nestjs/core';
import type { Repository } from 'typeorm';

import type { SystemSetting } from '../audit/system-setting.entity';
import type { User } from '../users/user.entity';
import { TelegramBotService } from './telegram-bot.service';

describe('TelegramBotService', () => {
  let service: TelegramBotService;
  let settingsMap: Map<string, SystemSetting>;
  let settingRepo: { findOne: jest.Mock; create: jest.Mock; save: jest.Mock };
  let userRepo: { findOne: jest.Mock; save: jest.Mock; createQueryBuilder: jest.Mock };
  let fetchSpy: jest.SpyInstance;

  const VALID_TOKEN = '123456789:AAH_valid_test_token_abcdefghijk';

  beforeEach(() => {
    settingsMap = new Map<string, SystemSetting>();
    settingRepo = {
      findOne: jest.fn(({ where }: { where: { key: string } }) =>
        Promise.resolve(settingsMap.get(where.key) ?? null),
      ),
      create: jest.fn((v: Partial<SystemSetting>) => v as SystemSetting),
      save: jest.fn((v: SystemSetting) => {
        settingsMap.set(v.key, v);
        return Promise.resolve(v);
      }),
    };
    userRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      save: jest.fn((u: unknown) => Promise.resolve(u)),
      createQueryBuilder: jest.fn(),
    };

    const configService = {
      get: jest.fn((key: string) =>
        key === 'TELEGRAM_TOKEN_ENCRYPTION_KEY' ? 'test_encryption_secret_32_chars_min' : undefined,
      ),
    } as unknown as ConfigService;

    service = new TelegramBotService(
      settingRepo as unknown as Repository<SystemSetting>,
      userRepo as unknown as Repository<User>,
      { get: jest.fn() } as unknown as ModuleRef,
      configService,
    );

    fetchSpy = jest.spyOn(globalThis, 'fetch');
  });

  afterEach(() => {
    service.onModuleDestroy();
    jest.restoreAllMocks();
  });

  it('escapes HTML characters cleanly', () => {
    expect(service.escapeHtml('<script>a & b</script>')).toBe(
      '&lt;script&gt;a &amp; b&lt;/script&gt;',
    );
    expect(service.escapeHtml('')).toBe('');
  });

  it('rejects malformed tokens and failed getMe responses in configureBot', async () => {
    await expect(service.configureBot('bad-token')).rejects.toThrow(BadRequestException);
    expect(fetchSpy).not.toHaveBeenCalled();

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: false, description: 'Unauthorized' }), { status: 401 }),
    );
    await expect(service.configureBot(VALID_TOKEN)).rejects.toThrow(/Unauthorized/);
  });

  it('encrypts the bot token with AES-256-GCM in DB and masks it in getConfigView', async () => {
    fetchSpy
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            result: { id: 987654, is_bot: true, first_name: 'UVD Alert Bot', username: 'uvd_bot' },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));

    // Pass enabled=false so poll loop does not spin during unit test
    const view = await service.configureBot(VALID_TOKEN, false);
    const storedToken = settingsMap.get('telegram_bot_token')?.value ?? '';

    expect(storedToken.startsWith('enc:v1:')).toBe(true);
    expect(storedToken).not.toContain(VALID_TOKEN);
    expect(view.is_configured).toBe(true);
    expect(view.enabled).toBe(false);
    expect(view.bot_username).toBe('uvd_bot');
    expect(view.token_masked).toBe('123456...hijk');

    // Tampered encrypted token in DB degrades safely to unconfigured instead of crashing
    settingsMap.set('telegram_bot_token', {
      key: 'telegram_bot_token',
      value: 'enc:v1:00:00:deadbeef',
    } as SystemSetting);
    const brokenView = await service.getConfigView();
    expect(brokenView.is_configured).toBe(false);
  });

  it('blocks enabling bot when no token is configured and clears settings on removeBot', async () => {
    await expect(service.toggleBot(true)).rejects.toThrow(BadRequestException);

    settingsMap.set('telegram_bot_token', {
      key: 'telegram_bot_token',
      value: VALID_TOKEN,
    } as SystemSetting);
    const removed = await service.removeBot();
    expect(removed.is_configured).toBe(false);
    expect(removed.enabled).toBe(false);
    expect(settingsMap.get('telegram_bot_token')?.value).toBe('');
  });

  it('sends HTML messages and documents when enabled, and fails safely when disabled or on API error', async () => {
    // Disabled -> returns false without fetch
    expect(await service.sendMessage('10001', '<b>Hi</b>')).toBe(false);
    expect(await service.sendDocument('10001', Buffer.from('x'), 'r.xlsx')).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Enable internal state directly (without starting infinite pollLoop)
    (service as unknown as { activeToken: string; isEnabled: boolean }).activeToken = VALID_TOKEN;
    (service as unknown as { activeToken: string; isEnabled: boolean }).isEnabled = true;

    fetchSpy
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: false, description: 'chat not found' }), { status: 400 }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));

    expect(await service.sendMessage('10001', '<b>Alert</b>')).toBe(true);
    expect(await service.sendMessage('99999', '<b>Alert</b>')).toBe(false);
    expect(
      await service.sendDocument('10001', Buffer.from('excel-bytes'), 'report.xlsx', '<b>Cap</b>'),
    ).toBe(true);
  });

  it('blocks confidential callback_query actions invoked inside non-private group chats', async () => {
    (service as unknown as { activeToken: string; isEnabled: boolean }).activeToken = VALID_TOKEN;
    (service as unknown as { activeToken: string; isEnabled: boolean }).isEnabled = true;

    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));

    await (
      service as unknown as {
        handleCallbackQuery: (cb: Record<string, unknown>) => Promise<void>;
      }
    ).handleCallbackQuery({
      id: 'cb-group-1',
      from: { id: 42 },
      message: { message_id: 1, chat: { id: -10012345, type: 'supergroup' } },
      data: 'svodka_excel',
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('/answerCallbackQuery'),
      expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining('private'),
      }),
    );
    expect(userRepo.findOne).not.toHaveBeenCalled();
  });
});

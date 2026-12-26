import type { Repository } from 'typeorm';

import { Role } from '../../common/enums/role.enum';
import type { Application } from '../applications/application.entity';
import type { SystemSetting } from '../audit/system-setting.entity';
import type { RedisService } from '../redis/redis.service';
import type { ResponsibilityMatchService } from '../responsibilities/responsibility-match.service';
import type { User } from '../users/user.entity';
import type { Notification } from './notification.entity';
import { NotificationsService } from './notifications.service';
import {
  buildCatalogSection,
  RECORD_SECTIONS,
  type RecordSectionsService,
} from './record-sections';
import type { TelegramBotService } from './telegram-bot.service';

const CATALOG = RECORD_SECTIONS.map((s) => buildCatalogSection(s, ['status_id', 'fabula']));

function makeUser(overrides: Partial<User> = {}): User {
  return {
    id: 'user-1',
    auth_id: 'auth-1',
    telegram_chat_id: '10001',
    notification_prefs: null,
    ...overrides,
  } as User;
}

describe('NotificationsService', () => {
  let service: NotificationsService;
  let notifRepo: {
    create: jest.Mock;
    save: jest.Mock;
    findAndCount: jest.Mock;
    count: jest.Mock;
    update: jest.Mock;
  };
  let responsibilityMatch: { findMatches: jest.Mock; findUserIds: jest.Mock };
  let userRepo: {
    find: jest.Mock;
    findBy: jest.Mock;
    findOne: jest.Mock;
    save: jest.Mock;
    createQueryBuilder: jest.Mock;
  };
  let settingRepo: {
    findOne: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
  };
  let applicationRepo: {
    findOne: jest.Mock;
    createQueryBuilder: jest.Mock;
    manager: { query: jest.Mock };
  };
  let telegramBot: {
    escapeHtml: jest.Mock;
    sendMessage: jest.Mock;
    getConfigView: jest.Mock;
  };
  let redisService: {
    getClient: jest.Mock;
    setNx: jest.Mock;
    del: jest.Mock;
  };

  beforeEach(() => {
    notifRepo = {
      create: jest.fn((v: Record<string, unknown>) => v),
      save: jest.fn((v: Record<string, unknown>) => Promise.resolve(v)),
      findAndCount: jest.fn().mockResolvedValue([[], 0]),
      count: jest.fn().mockResolvedValue(0),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    responsibilityMatch = {
      findMatches: jest.fn().mockResolvedValue([]),
      findUserIds: jest.fn().mockResolvedValue([]),
    };
    userRepo = {
      find: jest.fn().mockResolvedValue([]),
      findBy: jest.fn().mockResolvedValue([]),
      findOne: jest.fn(),
      save: jest.fn((v: Record<string, unknown>) => Promise.resolve(v)),
      createQueryBuilder: jest.fn(),
    };
    settingRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn((v: Record<string, unknown>) => v),
      save: jest.fn((v: Record<string, unknown>) => Promise.resolve(v)),
    };
    applicationRepo = {
      findOne: jest.fn(),
      createQueryBuilder: jest.fn(),
      manager: { query: jest.fn() },
    };
    telegramBot = {
      escapeHtml: jest.fn((s: string) => s.replace(/</g, '&lt;').replace(/>/g, '&gt;')),
      sendMessage: jest.fn().mockResolvedValue(true),
      getConfigView: jest.fn().mockResolvedValue({
        enabled: true,
        bot_username: 'uvd_test_bot',
        bot_name: 'UVD Bot',
      }),
    };
    redisService = {
      getClient: jest.fn(() => ({})),
      setNx: jest.fn().mockResolvedValue(true),
      del: jest.fn().mockResolvedValue(undefined),
    };

    service = new NotificationsService(
      notifRepo as unknown as Repository<Notification>,
      userRepo as unknown as Repository<User>,
      settingRepo as unknown as Repository<SystemSetting>,
      applicationRepo as unknown as Repository<Application>,
      telegramBot as unknown as TelegramBotService,
      redisService as unknown as RedisService,
      responsibilityMatch as unknown as ResponsibilityMatchService,
      { getCatalog: () => CATALOG } as unknown as RecordSectionsService,
    );
  });

  afterEach(() => {
    service.onModuleDestroy();
    jest.restoreAllMocks();
  });

  describe('notifyUser preference & Telegram gating', () => {
    it('skips Telegram when user disabled the notification category, but forces Telegram when forceTelegram=true', async () => {
      const user = makeUser({
        notification_prefs: { telegram_enabled: true, high_value: false },
      });

      const saved1 = await service.notifyUser(user, {
        type: 'HIGH_VALUE_ALERT',
        priority: 'CRITICAL',
        title: 'Alert <script>',
        message: 'Body',
      });
      expect(telegramBot.sendMessage).not.toHaveBeenCalled();
      expect(saved1).toBeNull();
      expect(notifRepo.save).not.toHaveBeenCalled();

      const saved2 = await service.notifyUser(user, {
        type: 'HIGH_VALUE_ALERT',
        priority: 'INFO',
        title: 'Test <tag>',
        message: 'Msg',
        forceTelegram: true,
      });
      expect(telegramBot.sendMessage).toHaveBeenCalledWith(
        '10001',
        expect.stringContaining('&lt;tag&gt;'),
        undefined,
      );
      expect(saved2?.sent_to_telegram).toBe(true);
    });

    it('keeps the in-app notification when only Telegram is turned off', async () => {
      const user = makeUser({ notification_prefs: { telegram_enabled: false, sla: true } });
      const saved = await service.notifyUser(user, {
        type: 'SLA_OVERDUE',
        priority: 'CRITICAL',
        title: 'ESKALATSIYA',
        message: 'Body',
      });
      expect(telegramBot.sendMessage).not.toHaveBeenCalled();
      expect(saved).not.toBeNull();
      expect(saved?.sent_to_telegram).toBe(false);
    });

    it('bell and Telegram are independent for each type', async () => {
      const payload = {
        type: 'RECORD_CHANGED',
        channel: 'changed:CRIMINAL_CASE',
        priority: 'INFO',
        title: 'T',
        message: 'M',
      } as const;
      const only = (bell: boolean, telegram: boolean) =>
        makeUser({
          notification_prefs: { channels: { 'changed:CRIMINAL_CASE': { bell, telegram } } },
        });

      await service.notifyUser(only(true, false), payload);
      expect(notifRepo.save).toHaveBeenCalledTimes(1);
      expect(telegramBot.sendMessage).not.toHaveBeenCalled();

      await service.notifyUser(only(false, true), payload);
      expect(notifRepo.save).toHaveBeenCalledTimes(1);
      expect(telegramBot.sendMessage).toHaveBeenCalledTimes(1);

      expect(await service.notifyUser(only(false, false), payload)).toBeNull();
      expect(telegramBot.sendMessage).toHaveBeenCalledTimes(1);
    });

    it('saves to the bell before Telegram, and a failure for one user does not throw', async () => {
      const order: string[] = [];
      notifRepo.save.mockImplementation((v: Record<string, unknown>) => {
        order.push('save');
        return Promise.resolve({ ...v, id: 'n-1' });
      });
      telegramBot.sendMessage.mockImplementation(() => {
        order.push('telegram');
        return Promise.resolve(true);
      });
      const payload = { type: 'SYSTEM', priority: 'INFO', title: 'T', message: 'M' } as const;
      const saved = await service.notifyUser(makeUser(), payload);
      expect(order).toEqual(['save', 'telegram']);
      expect(saved?.sent_to_telegram).toBe(true);
      expect(notifRepo.update).toHaveBeenCalledWith({ id: 'n-1' }, { sent_to_telegram: true });

      notifRepo.save.mockRejectedValueOnce(new Error('db'));
      await expect(service.notifyUser(makeUser(), payload)).resolves.toBeNull();
    });

    it('turning the SLA category off marks its unread backlog as read', async () => {
      const user = makeUser({ notification_prefs: { sla: true } });
      userRepo.findOne.mockResolvedValue(user);
      jest.spyOn(service, 'getMyPreferences').mockResolvedValue({} as never);

      await service.updateMyPreferences('a-1', { sla: false });

      expect(notifRepo.update).toHaveBeenCalledWith(
        expect.objectContaining({ user_id: user.id, is_read: false }),
        expect.objectContaining({ is_read: true }),
      );
      const calls = notifRepo.update.mock.calls as unknown as Array<
        [{ type: { value: string[] } }]
      >;
      const where = calls[0][0];
      expect(where.type.value).toEqual(['SLA_WARNING', 'SLA_OVERDUE']);
    });
  });

  describe('onApplicationCreated', () => {
    it('ignores soft-deleted applications (passes is_deleted: false)', async () => {
      applicationRepo.findOne.mockResolvedValue(null);
      await service.onApplicationCreated('deleted-app-1');

      expect(applicationRepo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'deleted-app-1', is_deleted: false } }),
      );
      expect(notifRepo.save).not.toHaveBeenCalled();
    });

    const app = {
      id: 'app-1',
      application_number: '2026-0100',
      district_id: 'd-A',
      district: { name: 'Qarshi sh.' },
      citizen: { full_name: 'Karimov Ali' },
      crime: { article: '168-modda' },
      crime_method: { name: 'APK' },
      description: 'Zararli APK ilova',
      transfer: {
        amount: 80_000_000,
        receiver_card_id: 'card-fraud-1',
        receiver_card: { card_number: '8600123456789012' },
      },
    };

    it('notifies leaders and only the responsible staff, with the reason and the fields they chose', async () => {
      const boss = makeUser({ id: 'u-boss', auth_id: 'a-boss' });
      const actor = makeUser({ id: 'u-actor', auth_id: 'a-actor' });
      const officer = makeUser({
        id: 'u-off',
        auth_id: 'a-off',
        telegram_chat_id: '777',
        notification_prefs: { app_feed: { fields: ['fabula'] } },
      });
      applicationRepo.findOne.mockResolvedValue(app);
      applicationRepo.createQueryBuilder.mockReturnValue({
        leftJoinAndSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue([app, { id: 'app-0', district: { name: 'Koson' } }]),
      });
      jest.spyOn(service, 'findUsersByRoles').mockResolvedValue([boss]);
      responsibilityMatch.findMatches.mockResolvedValue([
        { record_id: 'app-1', user_id: 'u-actor', reasons: ['Usul: APK'] },
        { record_id: 'app-1', user_id: 'u-off', reasons: ['Usul: APK', 'Modda: 168-modda'] },
      ]);
      userRepo.find.mockResolvedValue([actor, officer]);

      await service.onApplicationCreated('app-1', 'a-actor');

      const saved = (notifRepo.save.mock.calls as Array<[Notification]>).map((c) => c[0]);
      const of = (type: string) => saved.filter((n) => n.type === type);
      expect(of('HIGH_VALUE_ALERT').map((n) => n.user_id)).toEqual(['u-boss']);
      expect(of('NEW_APPLICATION').map((n) => n.user_id)).toEqual(['u-off']);
      expect(of('NEW_APPLICATION')[0].message).toBe(
        'Murojaat №: 2026-0100\nFabula: Zararli APK ilova\nSababi: Usul: APK; Modda: 168-modda',
      );
      expect(
        of('CROSS_CASE_MATCH')
          .map((n) => n.user_id)
          .sort(),
      ).toEqual(['u-actor', 'u-boss', 'u-off']);
      expect(of('CROSS_CASE_MATCH')[0].message).not.toContain('8600123456789012');
    });

    it('sends nothing per record when nobody is responsible', async () => {
      applicationRepo.findOne.mockResolvedValue({ ...app, transfer: { amount: 1000 } });
      await service.onApplicationCreated('app-1');
      expect(notifRepo.save).not.toHaveBeenCalled();
    });
  });

  describe('record updates and imports', () => {
    it('an import produces one summary per responsible person', async () => {
      responsibilityMatch.findMatches.mockResolvedValue([
        { record_id: 'c1', user_id: 'u-1', reasons: [] },
        { record_id: 'c2', user_id: 'u-1', reasons: [] },
        { record_id: 'c2', user_id: 'u-2', reasons: [] },
      ]);
      userRepo.findBy.mockResolvedValue([makeUser({ id: 'u-1' }), makeUser({ id: 'u-2' })]);

      await service.onRecordsImported('CRIMINAL_CASE', ['c1', 'c2', 'c3']);

      const saved = (notifRepo.save.mock.calls as Array<[Notification]>).map((c) => c[0]);
      expect(saved.map((n) => [n.user_id, n.title, n.link_url])).toEqual([
        ['u-1', 'Importda sizga tegishli 2 ta yangi jinoyat ishi', '/criminal-cases?mine=1'],
        ['u-2', 'Importda sizga tegishli 1 ta yangi jinoyat ishi', '/criminal-cases?mine=1'],
      ]);
    });
  });

  it('updateMyPreferences keeps only known message fields', async () => {
    const user = makeUser({ id: 'u-1', notification_prefs: {} });
    userRepo.findOne.mockResolvedValue(user);
    jest.spyOn(service, 'getMyPreferences').mockResolvedValue({} as never);
    await service.updateMyPreferences('a-1', {
      app_feed: { scope: 'selected', fields: ['fabula', 'password', 'phone'] },
    });
    expect(user.notification_prefs.app_feed).toEqual({ fields: ['number', 'phone', 'fabula'] });
  });

  describe('dispatchSlaStageNotification escalation matrix', () => {
    it('goes to the responsible staff; OVERDUE_0H adds BOSS, ESCALATE_24H alerts BOSS+SUPER_ADMIN', async () => {
      const officer = makeUser({ id: 'u-off' });
      const boss = makeUser({ id: 'u-boss' });
      const superAdmin = makeUser({ id: 'u-sa' });
      responsibilityMatch.findMatches.mockResolvedValue([
        { record_id: 'app-sla', user_id: 'u-off', reasons: ['Usul: APK'] },
      ]);
      userRepo.find.mockResolvedValue([officer]);
      jest
        .spyOn(service, 'findUsersByRoles')
        .mockImplementation((roles) =>
          Promise.resolve(roles.includes(Role.SUPER_ADMIN) ? [boss, superAdmin] : [boss]),
        );
      const app = {
        id: 'app-sla',
        application_number: 'AR-1',
        created_by_id: 'u-creator',
        deadline_at: new Date('2026-12-01T12:00:00Z'),
      } as Application;
      const recipientsOf = async (stage: 'WARN_72H' | 'OVERDUE_0H' | 'ESCALATE_24H') => {
        notifRepo.save.mockClear();
        await service.dispatchSlaStageNotification(app, stage);
        return (notifRepo.save.mock.calls as Array<[Notification]>).map((c) => c[0].user_id).sort();
      };

      expect(await recipientsOf('WARN_72H')).toEqual(['u-off']);
      expect(await recipientsOf('OVERDUE_0H')).toEqual(['u-boss', 'u-off']);
      expect(await recipientsOf('ESCALATE_24H')).toEqual(['u-boss', 'u-sa']);
    });
  });

  describe('pagination, preference whitelisting & admin rule sanitization', () => {
    it('clamps bad pagination parameters in getMyNotifications', async () => {
      userRepo.findOne.mockResolvedValue(makeUser({ id: 'u-1' }));
      const res = await service.getMyNotifications('auth-1', 0, 5000);

      expect(notifRepo.findAndCount).toHaveBeenCalledWith(
        expect.objectContaining({ skip: 0, take: 100 }),
      );
      expect(res.meta).toEqual({ total: 0, page: 1, limit: 100, totalPages: 1 });
    });

    it('strips injected unknown/non-boolean keys in updateMyPreferences', async () => {
      const user = makeUser({ id: 'u-1', notification_prefs: undefined });
      jest.spyOn(service, 'getMyPreferences').mockResolvedValue({} as never);
      userRepo.findOne.mockResolvedValue(user);

      await service.updateMyPreferences('auth-1', {
        sla: false,
        high_value: 'yes' as unknown as boolean,
        __injected: true,
      } as unknown as Record<string, boolean>);

      expect(user.notification_prefs).toEqual(
        expect.objectContaining({ sla: false, high_value: true }),
      );
      expect('__injected' in (user.notification_prefs || {})).toBe(false);
    });

    it('ignores NaN/Infinity, clamps bounds, and falls back on empty string setting', async () => {
      settingRepo.findOne.mockImplementation(({ where }: { where: { key: string } }) =>
        where.key === 'notif_sla_days'
          ? Promise.resolve({ key: 'notif_sla_days', value: '   ' })
          : Promise.resolve(null),
      );
      userRepo.createQueryBuilder.mockReturnValue({
        where: jest.fn().mockReturnThis(),
        getCount: jest.fn().mockResolvedValue(3),
      });

      const res = await service.updateAdminRules({
        high_value_threshold: Number.NaN,
        sla_days: 999,
        daily_digest_hour: -4,
      });

      const savedKeys = (
        settingRepo.save.mock.calls as Array<[{ key: string; value: string }]>
      ).map((c) => [c[0].key, c[0].value]);
      // NaN skipped (NOT saved as "NaN"), sla_days clamped to 365, digest hour clamped to 0
      expect(savedKeys).not.toContainEqual(['notif_high_value_threshold', 'NaN']);
      expect(savedKeys).toContainEqual(['notif_sla_days', '365']);
      expect(savedKeys).toContainEqual(['notif_daily_digest_hour', '0']);
      // Empty string '   ' in DB falls back to default 10, NOT 0!
      expect(res.rules.sla_days).toBe(10);
    });
  });

  describe('scheduled daily digest lock recovery', () => {
    it('releases Redis lock if sendDailyDigest fails so next tick can retry', async () => {
      // Mock Tashkent hour === 18
      jest
        .spyOn(
          service as unknown as {
            getTashkentNowParts: () => { dateStr: string; hour: number; startOfDayUtc: Date };
          },
          'getTashkentNowParts',
        )
        .mockReturnValue({
          dateStr: '2026-11-28',
          hour: 18,
          startOfDayUtc: new Date('2026-11-27T19:00:00Z'),
        });
      jest.spyOn(service, 'sendDailyDigest').mockRejectedValueOnce(new Error('DB transient error'));

      await (
        service as unknown as { runScheduledChecks: () => Promise<void> }
      ).runScheduledChecks();

      expect(redisService.setNx).toHaveBeenCalledWith(
        'notif:daily_digest_lock:2026-11-28',
        '1',
        23 * 3600,
      );
      expect(redisService.del).toHaveBeenCalledWith('notif:daily_digest_lock:2026-11-28');
    });
  });
});

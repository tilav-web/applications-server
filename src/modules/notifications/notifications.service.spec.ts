import type { Repository } from 'typeorm';

import { Role } from '../../common/enums/role.enum';
import type { Application } from '../applications/application.entity';
import type { SystemSetting } from '../audit/system-setting.entity';
import type { RedisService } from '../redis/redis.service';
import type { User } from '../users/user.entity';
import type { Notification } from './notification.entity';
import { NotificationsService } from './notifications.service';
import type { TelegramBotService } from './telegram-bot.service';

function makeUser(overrides: Partial<User> = {}): User {
  return {
    id: 'user-1',
    auth_id: 'auth-1',
    telegram_chat_id: '10001',
    notification_prefs: null,
    ...overrides,
  } as User;
}

const UUID_168 = '11111111-2222-4333-8444-555555555555';

describe('NotificationsService', () => {
  let service: NotificationsService;
  let notifRepo: {
    create: jest.Mock;
    save: jest.Mock;
    findAndCount: jest.Mock;
    count: jest.Mock;
    update: jest.Mock;
  };
  let userRepo: {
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
    userRepo = {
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

    it('dispatches HIGH_VALUE_ALERT, NEW_APPLICATION (skipping actor), and batched deduplicated CROSS_CASE_MATCH', async () => {
      const boss = makeUser({ id: 'u-boss', auth_id: 'a-boss' });
      const officerA = makeUser({ id: 'u-off-a', auth_id: 'a-off-a' }); // actor -> skipped in NEW_APPLICATION
      const officerB = makeUser({ id: 'u-off-b', auth_id: 'a-off-b' });

      applicationRepo.findOne.mockResolvedValue({
        id: 'app-1',
        application_number: '2026-0100',
        district_id: 'd-A',
        district: { name: 'Qarshi sh.' },
        citizen: { full_name: 'Karimov Ali' },
        crime: { article: '168-modda' },
        transfer: {
          amount: 80_000_000,
          receiver_card_id: 'card-fraud-1',
          receiver_card: { card_number: '8600123456789012' },
        },
      });

      const appQb = {
        leftJoinAndSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue([
          { id: 'app-1', district_id: 'd-A', district: { name: 'Qarshi sh.' } },
          { id: 'app-0', district_id: 'd-B', district: { name: 'Shahrisabz' } },
        ]),
      };
      applicationRepo.createQueryBuilder.mockReturnValue(appQb);

      const recordedUserQbs: Array<{
        whereCalls: unknown[][];
        andWhereCalls: unknown[][];
      }> = [];
      const userResponses = [
        [boss], // HIGH_VALUE_ALERT
        [officerA, officerB], // NEW_APPLICATION for d-A
        [], // "Ariza xabarlari" qoidasini sozlagan hodimlar
        [boss], // CROSS_CASE boss/admins
        [officerA, officerB], // CROSS_CASE batched officers for ['d-A', 'd-B']
      ];
      userRepo.createQueryBuilder.mockImplementation(() => {
        const rec = { whereCalls: [] as unknown[][], andWhereCalls: [] as unknown[][] };
        recordedUserQbs.push(rec);
        const batch = userResponses.shift() ?? [];
        const qbObj: Record<string, jest.Mock> = {
          innerJoinAndSelect: jest.fn().mockReturnThis(),
          leftJoinAndSelect: jest.fn().mockReturnThis(),
          innerJoin: jest.fn().mockReturnThis(),
          where: jest.fn((...args: unknown[]) => {
            rec.whereCalls.push(args);
            return qbObj;
          }),
          andWhere: jest.fn((...args: unknown[]) => {
            rec.andWhereCalls.push(args);
            return qbObj;
          }),
          getMany: jest.fn().mockResolvedValue(batch),
        };
        return qbObj;
      });

      await service.onApplicationCreated('app-1', 'a-off-a');

      // Real findUsersByRoles executed: batched district lookup uses IN (:...districtIds) with ['d-A', 'd-B']
      expect(recordedUserQbs).toHaveLength(5);
      expect(recordedUserQbs[4].whereCalls[0]).toEqual([
        'auth.role IN (:...roles)',
        { roles: [Role.DISTRICT_OFFICER] },
      ]);
      expect(recordedUserQbs[4].andWhereCalls[0]).toEqual([
        'districts.id IN (:...districtIds)',
        { districtIds: ['d-A', 'd-B'] },
      ]);

      const savedNotifs = (notifRepo.save.mock.calls as Array<[Notification]>).map((c) => c[0]);
      // 1 HIGH_VALUE (boss) + 1 NEW_APPLICATION (officerB only; officerA skipped) + 3 CROSS_CASE (boss, officerA, officerB)
      expect(savedNotifs).toHaveLength(5);
      expect(savedNotifs.filter((n) => n.type === 'NEW_APPLICATION').map((n) => n.user_id)).toEqual(
        ['u-off-b'],
      );
      const crossCase = savedNotifs.find((n) => n.type === 'CROSS_CASE_MATCH');
      expect(crossCase?.message).not.toContain('8600123456789012'); // card number masked!
    });

    it('sends CRIME_METHOD_ASSIGNED (with structured Telegram HTML) only to assigned officers and skips generic district spam for them', async () => {
      const assignedOfficer = makeUser({
        id: 'u-method',
        auth_id: 'a-method',
        telegram_chat_id: '777111',
        assigned_crime_methods: [{ id: 'cm-apk', name: 'APK' }] as never,
      });
      const otherMethodOfficer = makeUser({
        id: 'u-other-method',
        auth_id: 'a-other-method',
        telegram_chat_id: '777222',
        assigned_crime_methods: [{ id: 'cm-online', name: 'Onlayn savdo' }] as never,
      });
      const plainDistrictOfficer = makeUser({
        id: 'u-plain',
        auth_id: 'a-plain',
        assigned_crime_methods: [],
      });

      applicationRepo.findOne.mockResolvedValue({
        id: 'app-apk',
        application_number: 'M0110232/2026-9999',
        district_id: 'd-A',
        district: { name: 'Qarshi sh.' },
        citizen: { full_name: 'Karimov Ali', phone_number: '+998901234567' },
        crime: { article: "O'g'rilik" },
        crime_method_id: 'cm-apk',
        crime_method: { id: 'cm-apk', name: 'APK' },
        description: 'Zararli APK ilova orqali pul yechilgan',
        transfer: { amount: 4_500_000, receiver_card_id: null },
        damages: [],
      });

      const methodAndRoleResponses = [
        [assignedOfficer], // findUsersByCrimeMethod('cm-apk')
        [assignedOfficer, otherMethodOfficer, plainDistrictOfficer], // findUsersByRoles([DISTRICT_OFFICER], 'd-A')
        [], // findAppFeedUsers()
      ];
      userRepo.createQueryBuilder.mockImplementation(() => {
        const batch = methodAndRoleResponses.shift() ?? [];
        const qbObj = {
          innerJoinAndSelect: jest.fn().mockReturnThis(),
          leftJoinAndSelect: jest.fn().mockReturnThis(),
          innerJoin: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          andWhere: jest.fn().mockReturnThis(),
          getMany: jest.fn().mockResolvedValue(batch),
        };
        return qbObj;
      });

      await service.onApplicationCreated('app-apk', 'a-creator');

      const savedNotifs = (notifRepo.save.mock.calls as Array<[Notification]>).map((c) => c[0]);
      // assignedOfficer -> CRIME_METHOD_ASSIGNED only; plainDistrictOfficer -> NEW_APPLICATION only; otherMethodOfficer -> NONE!
      expect(savedNotifs).toHaveLength(2);
      const methodNotif = savedNotifs.find((n) => n.type === 'CRIME_METHOD_ASSIGNED');
      expect(methodNotif?.user_id).toBe('u-method');
      expect(methodNotif?.title).toBe('Yangi ariza — APK');
      expect(methodNotif?.message).toContain('M0110232/2026-9999');
      expect(methodNotif?.message).toContain("Jinoyat: O'g'rilik");
      expect(methodNotif?.message).toContain('Usul: APK');
      expect(methodNotif?.message).toContain('Qarshi sh.');
      expect(methodNotif?.message).not.toContain('Karimov Ali');
      expect(methodNotif?.message).not.toContain('Zararli APK');
      expect(methodNotif?.sent_to_telegram).toBe(true);
      expect(telegramBot.sendMessage).toHaveBeenCalledWith(
        '777111',
        expect.stringContaining('<code>M0110232/2026-9999</code>'),
        undefined,
      );
      const sentHtml = String(telegramBot.sendMessage.mock.calls[0]?.[1] || '');
      expect(sentHtml).toContain('Usul:');
      expect(sentHtml).toContain('Hudud:');
      expect(sentHtml).toContain('Zarar:');
      expect(sentHtml).not.toContain('Arizachi');
      expect(sentHtml).not.toContain('Karimov Ali');
      expect(sentHtml).not.toContain('Qisqacha');

      const districtNotif = savedNotifs.find((n) => n.type === 'NEW_APPLICATION');
      expect(districtNotif?.user_id).toBe('u-plain');
    });
  });

  describe('app_feed — hodimning o‘z "Ariza xabarlari" qoidasi', () => {
    const app = {
      id: 'app-f',
      application_number: 'A-77',
      district_id: 'd-A',
      district: { name: 'Qarshi sh.' },
      citizen: { full_name: 'Karimov Ali', phone_number: '+998901234567' },
      crime_id: 'c-168',
      crime: { article: '168-modda' },
      crime_method_id: 'cm-apk',
      crime_method: { id: 'cm-apk', name: 'APK' },
      description: 'Zararli APK ilova orqali pul yechilgan',
      transfer: { amount: 1_000_000, receiver_card_id: null },
      damages: [],
    };
    const qbReturning = (batches: unknown[][]) => () => {
      const batch = batches.shift() ?? [];
      const qbObj = {
        innerJoinAndSelect: jest.fn().mockReturnThis(),
        leftJoinAndSelect: jest.fn().mockReturnThis(),
        innerJoin: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue(batch),
      };
      return qbObj;
    };
    const saved = () => (notifRepo.save.mock.calls as Array<[Notification]>).map((c) => c[0]);

    it('method officer who also chose "all" gets ONE message, with the fields they picked', async () => {
      const officer = makeUser({
        id: 'u-1',
        auth_id: 'a-1',
        telegram_chat_id: '111',
        auth: { role: Role.ADMIN } as never,
        assigned_crime_methods: [{ id: 'cm-apk', name: 'APK' }] as never,
        notification_prefs: {
          app_feed: { scope: 'all', fields: ['applicant', 'fabula'] },
        },
      });
      applicationRepo.findOne.mockResolvedValue(app);
      userRepo.createQueryBuilder.mockImplementation(
        qbReturning([[officer], [officer], [officer]]),
      );

      await service.onApplicationCreated('app-f', 'someone-else');

      expect(saved()).toHaveLength(1);
      expect(saved()[0].type).toBe('CRIME_METHOD_ASSIGNED');
      // Ariza raqami har doim + tanlanganlar; tanlanmagani (hudud) yo'q
      expect(saved()[0].message).toBe(
        'Ariza №: A-77\nArizachi: Karimov Ali\nFabula: Zararli APK ilova orqali pul yechilgan',
      );
      const html = String(telegramBot.sendMessage.mock.calls[0]?.[1] || '');
      expect(html).toContain('<i>Zararli APK ilova orqali pul yechilgan</i>');
      expect(html).not.toContain('Hudud');
    });

    it('"selected" crime type reaches a boss; district-scoped "all" stays inside own district', async () => {
      const boss = makeUser({
        id: 'u-boss',
        auth_id: 'a-boss',
        auth: { role: Role.BOSS } as never,
        notification_prefs: { app_feed: { scope: 'selected', crime_ids: [UUID_168] } },
      });
      const otherDistrict = makeUser({
        id: 'u-off',
        auth_id: 'a-off',
        auth: { role: Role.DISTRICT_OFFICER } as never,
        assigned_districts: [{ id: 'd-B' }] as never,
        notification_prefs: { app_feed: { scope: 'all' } },
      });
      applicationRepo.findOne.mockResolvedValue({ ...app, crime_id: UUID_168 });
      // usul mas'ullari yo'q, tuman mas'ullari yo'q, qoidasi borlar: boss + boshqa tuman hodimi
      userRepo.createQueryBuilder.mockImplementation(qbReturning([[], [], [boss, otherDistrict]]));

      await service.onApplicationCreated('app-f', 'someone-else');

      expect(saved().map((n) => [n.user_id, n.type])).toEqual([['u-boss', 'NEW_APPLICATION']]);
    });

    it('district officer who switched to "selected" no longer gets every district application', async () => {
      const officer = makeUser({
        id: 'u-d',
        auth_id: 'a-d',
        auth: { role: Role.DISTRICT_OFFICER } as never,
        assigned_districts: [{ id: 'd-A' }] as never,
        assigned_crime_methods: [],
        notification_prefs: { app_feed: { scope: 'selected', crime_method_ids: [UUID_168] } },
      });
      applicationRepo.findOne.mockResolvedValue({
        ...app,
        crime_method_id: null,
        crime_method: null,
      });
      userRepo.createQueryBuilder.mockImplementation(qbReturning([[officer], [officer]]));

      await service.onApplicationCreated('app-f', 'someone-else');

      expect(saved()).toHaveLength(0);
    });

    it('staff picks their own crime methods (only active ones are kept)', async () => {
      const user = makeUser({ id: 'u-1', assigned_crime_methods: [] as never });
      userRepo.findOne.mockResolvedValue(user);
      const findBy = jest.fn().mockResolvedValue([{ id: UUID_168, name: 'APK' }]);
      (userRepo as unknown as { manager: unknown }).manager = {
        getRepository: () => ({ findBy }),
      };
      await service.updateMyCrimeMethods('a-1', [UUID_168, UUID_168]);
      expect(findBy).toHaveBeenCalledWith(expect.objectContaining({ is_active: true }));
      expect(user.assigned_crime_methods).toEqual([{ id: UUID_168, name: 'APK' }]);

      await service.updateMyCrimeMethods('a-1', []);
      expect(user.assigned_crime_methods).toEqual([]);
    });

    it('updateMyPreferences cleans the app_feed rule', async () => {
      const user = makeUser({ id: 'u-1', notification_prefs: {} });
      userRepo.findOne.mockResolvedValue(user);
      await service.updateMyPreferences('a-1', {
        app_feed: {
          scope: 'selected',
          crime_ids: [UUID_168, 'not-a-uuid', UUID_168],
          fields: ['fabula', 'password', 'phone'],
        },
      });
      expect(user.notification_prefs.app_feed).toEqual({
        scope: 'selected',
        crime_ids: [UUID_168],
        crime_method_ids: [],
        fields: ['number', 'phone', 'fabula'],
      });
    });
  });

  describe('dispatchSlaStageNotification escalation matrix', () => {
    it('routes WARN_72H to officers+creator, OVERDUE_0H adds BOSS, and ESCALATE_24H alerts BOSS+SUPER_ADMIN', async () => {
      const officer = makeUser({ id: 'u-off' });
      const creator = makeUser({ id: 'u-creator' });
      const boss = makeUser({ id: 'u-boss' });
      const superAdmin = makeUser({ id: 'u-sa' });

      userRepo.findOne.mockResolvedValue(creator);
      userRepo.createQueryBuilder.mockImplementation(() => {
        let queriedRoles: Role[] = [];
        const qbObj: Record<string, jest.Mock> = {
          innerJoinAndSelect: jest.fn().mockReturnThis(),
          leftJoinAndSelect: jest.fn().mockReturnThis(),
          innerJoin: jest.fn().mockReturnThis(),
          where: jest.fn((_sql: string, params?: { roles?: Role[] }) => {
            if (params?.roles) queriedRoles = params.roles;
            return qbObj;
          }),
          andWhere: jest.fn().mockReturnThis(),
          getMany: jest.fn(() => {
            if (queriedRoles.includes(Role.DISTRICT_OFFICER)) return Promise.resolve([officer]);
            if (queriedRoles.includes(Role.SUPER_ADMIN)) return Promise.resolve([boss, superAdmin]);
            if (queriedRoles.includes(Role.BOSS)) return Promise.resolve([boss]);
            return Promise.resolve([]);
          }),
        };
        return qbObj;
      });

      const app = {
        id: 'app-sla',
        application_number: 'AR-1',
        district_id: 'd-1',
        district: { name: 'Qarshi' },
        created_by_id: 'u-creator',
        deadline_at: new Date('2026-12-01T12:00:00Z'),
      } as Application;

      await service.dispatchSlaStageNotification(app, 'WARN_72H');
      let saved = (notifRepo.save.mock.calls as Array<[Notification]>).map((c) => c[0]);
      expect(saved.map((n) => n.user_id).sort()).toEqual(['u-creator', 'u-off']);
      expect(saved[0].type).toBe('SLA_WARNING');

      notifRepo.save.mockClear();
      await service.dispatchSlaStageNotification(app, 'OVERDUE_0H');
      saved = (notifRepo.save.mock.calls as Array<[Notification]>).map((c) => c[0]);
      expect(saved.map((n) => n.user_id).sort()).toEqual(['u-boss', 'u-creator', 'u-off']);
      expect(saved[0].type).toBe('SLA_OVERDUE');
      expect(saved[0].priority).toBe('CRITICAL');

      notifRepo.save.mockClear();
      await service.dispatchSlaStageNotification(app, 'ESCALATE_24H');
      saved = (notifRepo.save.mock.calls as Array<[Notification]>).map((c) => c[0]);
      expect(saved.map((n) => n.user_id).sort()).toEqual(['u-boss', 'u-sa']);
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

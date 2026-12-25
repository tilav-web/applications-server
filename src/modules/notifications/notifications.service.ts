import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as crypto from 'crypto';
import { In, Repository } from 'typeorm';

import { Role } from '../../common/enums/role.enum';
import {
  isDistrictScopedRole,
  maskCardNumberForAlert,
} from '../../common/utils/district-scope.util';
import { normalizePagination } from '../../common/utils/pagination.util';
import { Application } from '../applications/application.entity';
import { runAsSystem } from '../audit/audit-context';
import { SystemSetting } from '../audit/system-setting.entity';
import { CriminalCase } from '../criminal-cases/entities/criminal-case.entity';
import { DetectedCrime } from '../detected-crimes/entities/detected-crime.entity';
import { RedisService } from '../redis/redis.service';
import { formatSum, type ResponsibilityEntityType } from '../responsibilities/responsibility.types';
import { ResponsibilityMatchService } from '../responsibilities/responsibility-match.service';
import { UserResponsibility } from '../responsibilities/user-responsibility.entity';
import { User } from '../users/user.entity';
import {
  type AppFeedPrefs,
  type AppSnapshot,
  DEFAULT_APP_FEED,
  FABULA_MAX,
  normalizeAppFeed,
  renderAppHtml,
  renderAppText,
} from './app-feed.util';
import {
  Notification,
  type NotificationPriority,
  type NotificationType,
} from './notification.entity';
import { TelegramBotService } from './telegram-bot.service';

export interface NotificationPrefs {
  telegram_enabled: boolean;
  high_value: boolean;
  cross_case: boolean;
  sla: boolean;
  new_application: boolean;
  new_criminal_case: boolean;
  new_detected_crime: boolean;
  status_changed: boolean;
  daily_digest: boolean;
  security: boolean;
  /** Yangi murojaat xabarida qaysi ma'lumotlar bo'lishi */
  app_feed: AppFeedPrefs;
}

type BoolPrefKey = Exclude<keyof NotificationPrefs, 'app_feed'>;

const DEFAULT_PREFS: NotificationPrefs = {
  telegram_enabled: true,
  high_value: true,
  cross_case: true,
  sla: true,
  new_application: true,
  new_criminal_case: true,
  new_detected_crime: true,
  status_changed: true,
  daily_digest: true,
  security: true,
  app_feed: DEFAULT_APP_FEED,
};

const BOOL_PREF_KEYS = (Object.keys(DEFAULT_PREFS) as Array<keyof NotificationPrefs>).filter(
  (k): k is BoolPrefKey => k !== 'app_feed',
);

/** Notification types each per-category preference controls. */
const PREF_TYPES = {
  high_value: ['HIGH_VALUE_ALERT'],
  cross_case: ['CROSS_CASE_MATCH'],
  sla: ['SLA_WARNING', 'SLA_OVERDUE'],
  // CRIME_METHOD_ASSIGNED — eski xabarlar turi (endi yuborilmaydi)
  new_application: ['NEW_APPLICATION', 'CRIME_METHOD_ASSIGNED'],
  new_criminal_case: ['NEW_CRIMINAL_CASE'],
  new_detected_crime: ['NEW_DETECTED_CRIME'],
  status_changed: ['STATUS_CHANGED'],
  daily_digest: ['DAILY_DIGEST'],
  security: ['SECURITY_ALERT'],
} satisfies Partial<Record<BoolPrefKey, NotificationType[]>>;

interface DigestStats {
  total: number;
  resolved: number;
  loss: string | null;
  cases: number;
  detected: number;
  overdue: number;
  top_districts: string | null;
}

/** Muddati o'tgan, hali yopilmagan murojaat (a — applications, s — application_statuses) */
const OVERDUE_APP_SQL = `a.is_deleted = false AND a.deadline_at IS NOT NULL AND a.deadline_at < NOW()
  AND a.closed_at IS NULL AND COALESCE(s.category::text, '') <> 'CLOSED'
  AND a.status::text NOT IN ('HAL_QILINDI', 'RAD_ETILDI')`;

@Injectable()
export class NotificationsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(NotificationsService.name);
  private schedulerTimer: ReturnType<typeof setInterval> | null = null;
  private lastDigestDate = '';

  constructor(
    @InjectRepository(Notification)
    private readonly notifRepo: Repository<Notification>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    @InjectRepository(SystemSetting)
    private readonly settingRepo: Repository<SystemSetting>,
    @InjectRepository(Application)
    private readonly applicationRepo: Repository<Application>,
    private readonly telegramBot: TelegramBotService,
    private readonly redisService: RedisService,
    private readonly responsibilityMatch: ResponsibilityMatchService,
  ) {}

  onModuleInit(): void {
    if (process.env.DISABLE_BACKGROUND_JOBS === 'true') return;
    // Har 15 daqiqada kunlik svodka va SLA muddatlarini tekshiradi
    this.schedulerTimer = setInterval(
      () => {
        void runAsSystem('SYSTEM_SCHEDULER', () => this.runScheduledChecks());
      },
      15 * 60 * 1000,
    );
    this.schedulerTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.schedulerTimer) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
  }

  private async getSettingNumber(key: string, fallback: number): Promise<number> {
    const row = await this.settingRepo.findOne({ where: { key } });
    const raw = row?.value?.trim();
    const parsed = raw ? Number(raw) : NaN;
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
  }

  private async getSettingBool(key: string, fallback: boolean): Promise<boolean> {
    const row = await this.settingRepo.findOne({ where: { key } });
    if (!row) return fallback;
    return row.value === 'true';
  }

  private async setSetting(key: string, value: string, description?: string): Promise<void> {
    const existing = await this.settingRepo.findOne({ where: { key } });
    if (existing) {
      existing.value = value;
      await this.settingRepo.save(existing);
    } else {
      await this.settingRepo.save(
        this.settingRepo.create({ key, value, description: description || null }),
      );
    }
  }

  private mergePrefs(raw?: Record<string, unknown> | null): NotificationPrefs {
    const out: NotificationPrefs = { ...DEFAULT_PREFS, app_feed: normalizeAppFeed(raw?.app_feed) };
    for (const k of BOOL_PREF_KEYS) if (typeof raw?.[k] === 'boolean') out[k] = raw[k];
    return out;
  }

  private shouldSendTelegramForType(type: NotificationType, prefs: NotificationPrefs): boolean {
    return prefs.telegram_enabled && this.isCategoryEnabled(type, prefs);
  }

  /** The user's per-category switch governs both the in-app bell and Telegram. */
  private isCategoryEnabled(type: NotificationType, prefs: NotificationPrefs): boolean {
    switch (type) {
      case 'HIGH_VALUE_ALERT':
        return prefs.high_value;
      case 'CROSS_CASE_MATCH':
        return prefs.cross_case;
      case 'SLA_WARNING':
      case 'SLA_OVERDUE':
        return prefs.sla;
      case 'NEW_APPLICATION':
        return prefs.new_application;
      case 'NEW_CRIMINAL_CASE':
        return prefs.new_criminal_case;
      case 'NEW_DETECTED_CRIME':
        return prefs.new_detected_crime;
      case 'STATUS_CHANGED':
        return prefs.status_changed;
      case 'DAILY_DIGEST':
        return prefs.daily_digest;
      case 'SECURITY_ALERT':
        return prefs.security;
      default:
        return true;
    }
  }

  private formatTelegramHtml(
    priority: NotificationPriority,
    title: string,
    message: string,
  ): string {
    const icon = priority === 'CRITICAL' ? '🚨' : priority === 'WARNING' ? '⚠️' : 'ℹ️';
    return `${icon} <b>${this.telegramBot.escapeHtml(title)}</b>\n\n${this.telegramBot.escapeHtml(message)}`;
  }

  async notifyUser(
    user: User,
    payload: {
      type: NotificationType;
      priority: NotificationPriority;
      title: string;
      message: string;
      link_url?: string | null;
      metadata?: Record<string, unknown> | null;
      forceTelegram?: boolean;
      telegramReplyMarkup?: Record<string, unknown>;
      /** Tayyor Telegram HTML (hodim tanlagan maydonlar bilan) */
      telegramHtml?: string;
    },
  ): Promise<Notification | null> {
    const prefs = this.mergePrefs(user.notification_prefs);
    if (!payload.forceTelegram && !this.isCategoryEnabled(payload.type, prefs)) {
      return null;
    }
    let sentToTelegram = false;

    if (
      user.telegram_chat_id &&
      (payload.forceTelegram || this.shouldSendTelegramForType(payload.type, prefs))
    ) {
      const html =
        payload.telegramHtml ??
        this.formatTelegramHtml(payload.priority, payload.title, payload.message);
      sentToTelegram = await this.telegramBot.sendMessage(
        user.telegram_chat_id,
        html,
        payload.telegramReplyMarkup,
      );
    }

    const entity = this.notifRepo.create({
      user_id: user.id,
      type: payload.type,
      priority: payload.priority,
      title: payload.title,
      message: payload.message,
      link_url: payload.link_url || null,
      metadata: payload.metadata || null,
      sent_to_telegram: sentToTelegram,
    });

    return this.notifRepo.save(entity);
  }

  async findUsersByRoles(roles: Role[], districtId?: string | string[] | null): Promise<User[]> {
    if (roles.length === 0) return [];
    const qb = this.userRepo
      .createQueryBuilder('user')
      .innerJoinAndSelect('user.auth', 'auth')
      .leftJoinAndSelect('user.assigned_districts', 'districts')
      .where('auth.role IN (:...roles)', { roles });

    if (Array.isArray(districtId)) {
      if (districtId.length === 0) return [];
      qb.andWhere('districts.id IN (:...districtIds)', { districtIds: districtId });
    } else if (districtId) {
      qb.andWhere('districts.id = :districtId', { districtId });
    }

    return qb.getMany();
  }

  /** Yozuv tegishli bo'lgan hodimlar (mas'uliyat bo'yicha) va sabablari; amalni bajargan hodim chiqariladi */
  private async findResponsible(
    kind: ResponsibilityEntityType,
    recordId: string,
    actorAuthId?: string,
  ): Promise<Array<{ user: User; reasons: string[] }>> {
    const matches = await this.responsibilityMatch.findMatches(kind, [recordId]);
    if (matches.length === 0) return [];
    const users = await this.userRepo.find({
      where: { id: In(matches.map((m) => m.user_id)) },
      relations: { auth: true },
    });
    const byId = new Map(users.map((u) => [u.id, u]));
    return matches.flatMap(({ user_id, reasons }) => {
      const user = byId.get(user_id);
      return user && (!actorAuthId || user.auth_id !== actorAuthId) ? [{ user, reasons }] : [];
    });
  }

  private computeApplicationLossAmount(app: Application): number {
    let total = Number(app.transfer?.amount || 0);
    if (!Number.isFinite(total)) total = 0;
    if (Array.isArray(app.damages)) {
      for (const d of app.damages) {
        const cur = String(d.currency || 'UZS').toUpperCase();
        if (cur === 'UZS') {
          const val = Number(d.amount || 0);
          if (Number.isFinite(val)) total += val;
        }
      }
    }
    return total;
  }

  /** Xabar uchun arizaning barcha mumkin bo'lgan qiymatlari (hodim qaysilarini ko'rishini tanlaydi) */
  private buildAppSnapshot(app: Application): AppSnapshot {
    const amount = this.computeApplicationLossAmount(app);
    const article = app.crime?.article?.trim() || '';
    const crimeTitle = app.crime?.title?.trim() || '';
    const date = app.date ? new Date(app.date) : null;
    const fabula = app.description?.replace(/\s+/g, ' ').trim() || '';
    const card =
      app.transfer?.receiver_card?.card_number || app.transfer?.receiver_card?.masked_number;
    return {
      number: app.application_number || 'Raqamsiz',
      date:
        date && !Number.isNaN(date.getTime())
          ? new Intl.DateTimeFormat('ru-RU', {
              timeZone: 'Asia/Tashkent',
              day: '2-digit',
              month: '2-digit',
              year: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
            }).format(date)
          : '',
      applicant: app.citizen?.full_name?.trim() || '',
      phone: app.citizen?.phone_number?.trim() || '',
      district: app.district?.name || '',
      mahalla: app.citizen?.neighborhood?.name || '',
      crime:
        article && crimeTitle && article !== crimeTitle
          ? `${article} — ${crimeTitle}`
          : article || crimeTitle,
      method: app.crime_method?.name?.trim() || '',
      amount: amount > 0 ? `${new Intl.NumberFormat('uz-UZ').format(Math.round(amount))} UZS` : '',
      cards: card ? maskCardNumberForAlert(card) : '',
      status: app.application_status?.name || '',
      fabula: fabula.length > FABULA_MAX ? `${fabula.slice(0, FABULA_MAX - 1)}…` : fabula,
    };
  }

  /** Yangi (yoki endi tegishli bo'lgan) murojaat: har bir mas'ul hodimga bitta xabar, sababi bilan */
  private async notifyResponsibleOfApplication(
    app: Application,
    recipients: Array<{ user: User; reasons: string[] }>,
    updated: boolean,
  ): Promise<void> {
    const snap = this.buildAppSnapshot(app);
    const title = `${updated ? 'Sizga tegishli bo‘ldi: murojaat' : 'Yangi murojaat:'} № ${snap.number}${snap.district ? ` (${snap.district})` : ''}`;
    for (const { user, reasons } of recipients) {
      const { fields } = this.mergePrefs(user.notification_prefs).app_feed;
      const why = reasons.join('; ');
      await this.notifyUser(user, {
        type: 'NEW_APPLICATION',
        priority: 'WARNING',
        title,
        message: `${renderAppText(snap, fields)}\nSababi: ${why}`,
        telegramHtml: `${renderAppHtml('🆕', title, snap, fields, (v) => this.telegramBot.escapeHtml(v))}\n\n🎯 <b>Sababi:</b> ${this.telegramBot.escapeHtml(why)}`,
        link_url: `/applications/${app.id}`,
        metadata: { application_id: app.id, application_number: snap.number, reasons },
      });
    }
  }

  private loadApplicationForNotice(id: string): Promise<Application | null> {
    return this.applicationRepo.findOne({
      where: { id, is_deleted: false },
      relations: {
        district: true,
        citizen: { neighborhood: true },
        crime: true,
        crime_method: true,
        damages: true,
        application_status: true,
        transfer: { receiver_card: true },
      },
    });
  }

  /** Jinoyat ishi / aniqlangan jinoyat haqida xabar matni */
  private async loadCrimeRecordNotice(
    kind: 'CRIMINAL_CASE' | 'DETECTED_CRIME',
    id: string,
  ): Promise<{ number: string; message: string; link: string } | null> {
    const manager = this.applicationRepo.manager;
    const relations = { crime: true, crime_method: true, district: true } as const;
    const record =
      kind === 'CRIMINAL_CASE'
        ? await manager
            .getRepository(CriminalCase)
            .findOne({ where: { id, is_deleted: false }, relations })
        : await manager
            .getRepository(DetectedCrime)
            .findOne({ where: { id, is_deleted: false }, relations });
    if (!record) return null;
    const amount = Number(
      ('damage_amount' in record ? record.damage_amount : record.estimated_damage) || 0,
    );
    const lines = [
      'title' in record && record.title ? `Sarlavha: ${record.title}` : '',
      record.crime?.article ? `Modda: ${record.crime.article}` : '',
      record.crime_method?.name ? `Usul: ${record.crime_method.name}` : '',
      record.district?.name ? `Hudud: ${record.district.name}` : '',
      amount > 0 ? `Zarar: ${formatSum(amount)}` : '',
    ];
    return {
      number: record.case_number || 'Raqamsiz',
      message: lines.filter(Boolean).join('\n'),
      link: `/${kind === 'CRIMINAL_CASE' ? 'criminal-cases' : 'detected-crimes'}/${id}`,
    };
  }

  private async notifyResponsible(
    kind: ResponsibilityEntityType,
    id: string,
    recipients: Array<{ user: User; reasons: string[] }>,
    updated: boolean,
  ): Promise<void> {
    if (recipients.length === 0) return;
    if (kind === 'APPLICATION') {
      const app = await this.loadApplicationForNotice(id);
      if (app) await this.notifyResponsibleOfApplication(app, recipients, updated);
      return;
    }
    const notice = await this.loadCrimeRecordNotice(kind, id);
    if (!notice) return;
    const label = kind === 'CRIMINAL_CASE' ? 'jinoyat ishi' : 'aniqlangan jinoyat';
    for (const { user, reasons } of recipients) {
      await this.notifyUser(user, {
        type: kind === 'CRIMINAL_CASE' ? 'NEW_CRIMINAL_CASE' : 'NEW_DETECTED_CRIME',
        priority: 'WARNING',
        title: `${updated ? 'Sizga tegishli bo‘ldi:' : 'Yangi'} ${label} № ${notice.number}`,
        message: [notice.message, `Sababi: ${reasons.join('; ')}`].filter(Boolean).join('\n'),
        link_url: notice.link,
        metadata: { record_id: id, entity_type: kind, reasons },
      });
    }
  }

  /** Yangi jinoyat ishi yoki aniqlangan jinoyat qo'lda kiritilganda */
  async onRecordCreated(
    kind: 'CRIMINAL_CASE' | 'DETECTED_CRIME',
    id: string,
    actorAuthId?: string,
  ): Promise<void> {
    try {
      await this.notifyResponsible(
        kind,
        id,
        await this.findResponsible(kind, id, actorAuthId),
        false,
      );
    } catch (err) {
      this.logger.warn(`onRecordCreated (${kind}) xatosi: ${(err as Error).message}`);
    }
  }

  /** Tahrirdan oldin: yozuv hozir kimlarga tegishli (`onRecordUpdated` ga beriladi) */
  async responsibleBefore(kind: ResponsibilityEntityType, id: string): Promise<string[] | null> {
    try {
      return await this.responsibilityMatch.findUserIds(kind, id);
    } catch (err) {
      this.logger.warn(`responsibleBefore (${kind}) xatosi: ${(err as Error).message}`);
      return null;
    }
  }

  /** Tahrirdan keyin: faqat yozuv ENDI tegishli bo'lib qolgan hodimlarga xabar */
  async onRecordUpdated(
    kind: ResponsibilityEntityType,
    id: string,
    before: string[] | null,
    actorAuthId?: string,
  ): Promise<void> {
    if (!before) return;
    try {
      const known = new Set(before);
      const recipients = (await this.findResponsible(kind, id, actorAuthId)).filter(
        ({ user }) => !known.has(user.id),
      );
      await this.notifyResponsible(kind, id, recipients, true);
    } catch (err) {
      this.logger.warn(`onRecordUpdated (${kind}) xatosi: ${(err as Error).message}`);
    }
  }

  /** Excel import: har hodimga o'ziga tegishli yangi yozuvlar soni bilan BITTA xabar */
  async onRecordsImported(kind: ResponsibilityEntityType, ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    try {
      const counts = new Map<string, number>();
      for (const m of await this.responsibilityMatch.findMatches(kind, ids)) {
        counts.set(m.user_id, (counts.get(m.user_id) ?? 0) + 1);
      }
      if (counts.size === 0) return;
      const meta = {
        APPLICATION: ['NEW_APPLICATION', 'murojaat', '/applications'],
        CRIMINAL_CASE: ['NEW_CRIMINAL_CASE', 'jinoyat ishi', '/criminal-cases'],
        DETECTED_CRIME: ['NEW_DETECTED_CRIME', 'aniqlangan jinoyat', '/detected-crimes'],
      } as const;
      const [type, label, path] = meta[kind];
      const users = await this.userRepo.findBy({ id: In([...counts.keys()]) });
      for (const user of users) {
        const count = counts.get(user.id) ?? 0;
        await this.notifyUser(user, {
          type,
          priority: 'WARNING',
          title: `Importda sizga tegishli ${count} ta yangi ${label}`,
          message: `Excel fayldan ${ids.length} ta yangi yozuv kiritildi, shundan ${count} tasi mas’uliyatingizga tegishli.`,
          link_url: `${path}?mine=1`,
          metadata: { entity_type: kind, imported: ids.length, count },
        });
      }
    } catch (err) {
      this.logger.warn(`onRecordsImported (${kind}) xatosi: ${(err as Error).message}`);
    }
  }

  /**
   * 1. Yangi ariza yaratilganda:
   * - Yirik zarar (High-Value) -> BOSS + SUPER_ADMIN
   * - Murojaat mas'uliyatiga mos keladigan hodimlar -> NEW_APPLICATION
   * - Takroriy firibgar kartasi (Cross-Case Match) -> BOSS + tegishli mas'ullar
   */
  async onApplicationCreated(appId: string, actorAuthId?: string): Promise<void> {
    try {
      const app = await this.loadApplicationForNotice(appId);
      if (!app) return;

      const appNum = app.application_number || 'Raqamsiz';
      const districtName = app.district?.name || 'Noma‘lum tuman';
      const citizenName = app.citizen?.full_name?.trim() || 'Noma‘lum fuqaro';
      const amount = this.computeApplicationLossAmount(app);
      const formattedAmount =
        amount > 0 ? `${new Intl.NumberFormat('uz-UZ').format(Math.round(amount))} UZS` : '0 UZS';

      // A. Yirik zararli ariza (High-Value Alert -> BOSS + SUPER_ADMIN)
      const threshold = await this.getSettingNumber('notif_high_value_threshold', 50_000_000);
      if (threshold > 0 && amount >= threshold) {
        const recipients = await this.findUsersByRoles([Role.BOSS, Role.SUPER_ADMIN]);
        for (const u of recipients) {
          await this.notifyUser(u, {
            type: 'HIGH_VALUE_ALERT',
            priority: 'CRITICAL',
            title: `Yirik zararli ariza: ${formattedAmount}`,
            message: `№ ${appNum} | Hudud: ${districtName}\nArizachi: ${citizenName}\nZarar summasi: ${formattedAmount}`,
            link_url: `/applications/${app.id}`,
            metadata: { application_id: app.id, amount },
          });
        }
      }

      // B. Mas'ul hodimlar — har biriga bitta xabar, hodim tanlagan maydonlar bilan
      const responsible = await this.findResponsible('APPLICATION', app.id);
      await this.notifyResponsibleOfApplication(
        app,
        responsible.filter(({ user }) => !actorAuthId || user.auth_id !== actorAuthId),
        false,
      );

      // C. Takroriy firibgar kartasi (Cross-Case / Cross-District Match)
      const receiverCardId = app.transfer?.receiver_card_id;
      if (receiverCardId) {
        const matchedApps = await this.applicationRepo
          .createQueryBuilder('a')
          .leftJoinAndSelect('a.transfer', 'tr')
          .leftJoinAndSelect('a.district', 'dist')
          .where('a.is_deleted = false')
          .andWhere('tr.receiver_card_id = :cardId', { cardId: receiverCardId })
          .getMany();

        if (matchedApps.length >= 2) {
          const cardNum = maskCardNumberForAlert(
            app.transfer?.receiver_card?.masked_number || app.transfer?.receiver_card?.card_number,
          );
          const districts = Array.from(
            new Set(matchedApps.map((m) => m.district?.name).filter(Boolean)),
          );
          const bossAndAdmins = await this.findUsersByRoles([Role.BOSS, Role.SUPER_ADMIN]);
          const uniqueUsers = new Map<string, User>();
          [...bossAndAdmins, ...responsible.map((r) => r.user)].forEach((u) =>
            uniqueUsers.set(u.id, u),
          );

          for (const u of uniqueUsers.values()) {
            await this.notifyUser(u, {
              type: 'CROSS_CASE_MATCH',
              priority: 'CRITICAL',
              title: `Takroriy firibgar kartasi aniqlandi (${matchedApps.length} ta ariza)`,
              message: `Karta: ${cardNum}\nYangi ariza: № ${appNum} (${districtName})\nBarcha hududlar: ${districts.join(', ') || districtName}`,
              link_url: `/cards/${receiverCardId}`,
              metadata: {
                card_id: receiverCardId,
                application_id: app.id,
                matches_count: matchedApps.length,
              },
            });
          }
        }
      }
    } catch (err) {
      this.logger.warn(`onApplicationCreated xatosi: ${(err as Error).message}`);
    }
  }

  /**
   * 2. Ariza holati o'zgartirilganda
   */
  async onApplicationStatusChanged(
    appId: string,
    newStatusLabel: string,
    actorAuthId?: string,
  ): Promise<void> {
    try {
      const app = await this.applicationRepo.findOne({
        where: { id: appId, is_deleted: false },
        relations: { district: true, crime_method: true },
      });
      if (!app) return;

      for (const { user: officer } of await this.findResponsible(
        'APPLICATION',
        app.id,
        actorAuthId,
      )) {
        await this.notifyUser(officer, {
          type: 'STATUS_CHANGED',
          priority: 'INFO',
          title: `Ariza holati o'zgardi: № ${app.application_number || 'Raqamsiz'}`,
          message: `Hudud: ${app.district?.name || '—'}${app.crime_method?.name ? `\nUsul: ${app.crime_method.name}` : ''}\nYangi holat: ${newStatusLabel}`,
          link_url: `/applications/${app.id}`,
          metadata: { application_id: app.id, status: newStatusLabel },
        });
      }
    } catch (err) {
      this.logger.warn(`onApplicationStatusChanged xatosi: ${(err as Error).message}`);
    }
  }

  /**
   * 3. Xavfsizlik signali (CrowdSec / IP bloklash -> SUPER_ADMIN)
   */
  async onSecurityAlert(
    title: string,
    message: string,
    metadata?: Record<string, unknown>,
  ): Promise<void> {
    try {
      const admins = await this.findUsersByRoles([Role.SUPER_ADMIN]);
      for (const admin of admins) {
        await this.notifyUser(admin, {
          type: 'SECURITY_ALERT',
          priority: 'CRITICAL',
          title,
          message,
          link_url: '/audit',
          metadata: metadata || null,
        });
      }
    } catch (err) {
      this.logger.warn(`onSecurityAlert xatosi: ${(err as Error).message}`);
    }
  }

  private getTashkentNowParts(): { dateStr: string; hour: number; startOfDayUtc: Date } {
    // O'zbekiston vaqti: UTC+5 (DST yo'q)
    const nowUtcMs = Date.now();
    const uzOffsetMs = 5 * 60 * 60 * 1000;
    const uzDate = new Date(nowUtcMs + uzOffsetMs);
    const yyyy = uzDate.getUTCFullYear();
    const mm = String(uzDate.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(uzDate.getUTCDate()).padStart(2, '0');
    const hour = uzDate.getUTCHours();
    const startOfDayUtc = new Date(
      Date.UTC(yyyy, uzDate.getUTCMonth(), uzDate.getUTCDate()) - uzOffsetMs,
    );
    return { dateStr: `${yyyy}-${mm}-${dd}`, hour, startOfDayUtc };
  }

  /** Svodka raqamlari: `districtIds` null — butun tizim, aks holda faqat shu tumanlar */
  private async computeDigestStats(
    startOfDay: Date,
    districtIds: string[] | null,
  ): Promise<DigestStats> {
    const rows: DigestStats[] = await this.applicationRepo.manager.query(
      `WITH today AS (
         SELECT a.id, a.transfer_id, a.district_id,
                UPPER(COALESCE(a.repeat_type::text, 'PRIMARY')) = 'DUPLICATE' AS is_duplicate,
                (a.status::text = 'HAL_QILINDI' OR COALESCE(s.category::text, '') = 'CLOSED') AS is_resolved
         FROM applications a LEFT JOIN application_statuses s ON s.id = a.status_id
         WHERE a.is_deleted = false AND a.created_at >= $1
           AND ($2::uuid[] IS NULL OR a.district_id = ANY($2::uuid[]))
       )
       SELECT
         (SELECT COUNT(*)::int FROM today) AS total,
         (SELECT COUNT(*)::int FROM today WHERE is_resolved) AS resolved,
         (SELECT COALESCE(SUM(t.amount), 0) FROM transfers t
           WHERE (t.currency IS NULL OR UPPER(t.currency) = 'UZS') AND COALESCE(t.is_transit, false) = false
             AND (t.application_id IN (SELECT id FROM today WHERE NOT is_duplicate)
               OR t.id IN (SELECT transfer_id FROM today WHERE NOT is_duplicate AND transfer_id IS NOT NULL)))
         + (SELECT COALESCE(SUM(d.amount), 0) FROM application_damages d
           WHERE d.application_id IN (SELECT id FROM today WHERE NOT is_duplicate)
             AND (d.currency IS NULL OR UPPER(d.currency) = 'UZS')) AS loss,
         (SELECT COUNT(*)::int FROM criminal_cases c WHERE c.is_deleted = false AND c.created_at >= $1
           AND ($2::uuid[] IS NULL OR c.district_id = ANY($2::uuid[]) OR c.cyber_district_id = ANY($2::uuid[]))) AS cases,
         (SELECT COUNT(*)::int FROM detected_crimes d WHERE d.is_deleted = false AND d.created_at >= $1
           AND ($2::uuid[] IS NULL OR d.district_id = ANY($2::uuid[]))) AS detected,
         (SELECT COUNT(*)::int FROM applications a LEFT JOIN application_statuses s ON s.id = a.status_id
           WHERE ${OVERDUE_APP_SQL}
             AND ($2::uuid[] IS NULL OR a.district_id = ANY($2::uuid[]))) AS overdue,
         (SELECT string_agg(name || ' (' || cnt || ')', ', ' ORDER BY cnt DESC, name) FROM (
           SELECT COALESCE(di.name, 'Noma''lum') AS name, COUNT(*) AS cnt
           FROM today LEFT JOIN districts di ON di.id = today.district_id
           GROUP BY 1 ORDER BY cnt DESC, name LIMIT 3) top) AS top_districts`,
      [startOfDay, districtIds],
    );
    return rows[0];
  }

  /** Har hodim uchun: bugun qo'shilgan va muddati o'tgan O'ZIGA TEGISHLI yozuvlar soni */
  private async computeMineCounts(
    startOfDay: Date,
  ): Promise<Map<string, { fresh: number; overdue: number }>> {
    const manager = this.applicationRepo.manager;
    const idsOf = async (sql: string, params: unknown[] = []): Promise<string[]> =>
      (await manager.query<Array<{ id: string }>>(sql, params)).map((r) => r.id);
    const todayIds = (table: string) =>
      idsOf(`SELECT id FROM ${table} WHERE is_deleted = false AND created_at >= $1`, [startOfDay]);
    const [apps, cases, detected, overdueApps, overdueDetected] = await Promise.all([
      todayIds('applications'),
      todayIds('criminal_cases'),
      todayIds('detected_crimes'),
      idsOf(
        `SELECT a.id FROM applications a LEFT JOIN application_statuses s ON s.id = a.status_id WHERE ${OVERDUE_APP_SQL}`,
      ),
      idsOf(
        `SELECT id FROM detected_crimes WHERE is_deleted = false AND closed_at IS NULL AND deadline_at < NOW()`,
      ),
    ]);
    const out = new Map<string, { fresh: number; overdue: number }>();
    const add = async (
      kind: ResponsibilityEntityType,
      ids: string[],
      field: 'fresh' | 'overdue',
    ) => {
      for (const { user_id } of await this.responsibilityMatch.findMatches(kind, ids)) {
        const row = out.get(user_id) ?? { fresh: 0, overdue: 0 };
        row[field]++;
        out.set(user_id, row);
      }
    };
    await add('APPLICATION', apps, 'fresh');
    await add('CRIMINAL_CASE', cases, 'fresh');
    await add('DETECTED_CRIME', detected, 'fresh');
    await add('APPLICATION', overdueApps, 'overdue');
    await add('DETECTED_CRIME', overdueDetected, 'overdue');
    return out;
  }

  /**
   * 4. Kunlik svodka — BARCHA hodimlarga, har kimga o'z roli doirasida: rahbariyat va viloyat rollari
   * butun tizimni, tuman hodimlari biriktirilgan tumanlarini ko'radi. Bir xil doira bir marta hisoblanadi.
   * Excel (butun viloyat) tugmasi faqat BOSS va SUPER_ADMIN da.
   */
  async sendDailyDigest(): Promise<{ sentCount: number }> {
    const { dateStr, startOfDayUtc } = this.getTashkentNowParts();
    const [recipients, mine] = await Promise.all([
      this.findUsersByRoles(Object.values(Role)),
      this.computeMineCounts(startOfDayUtc),
    ]);
    // Avval hamma hisoblanadi, keyin yuboriladi: hisobdagi xato yarim yuborilgan svodka qoldirmaydi
    const plan: Array<{ u: User; scopeKey: string }> = [];
    const statsByScope = new Map<string, DigestStats>();
    for (const u of recipients) {
      const districtIds = isDistrictScopedRole(u.auth?.role)
        ? (u.assigned_districts ?? []).map((d) => d.id).sort()
        : null;
      // Tuman biriktirilmagan tuman hodimi hech narsa ko'ra olmaydi — svodkasi ham yo'q
      if (districtIds?.length === 0) continue;
      const scopeKey = districtIds ? districtIds.join(',') : 'ALL';
      if (!statsByScope.has(scopeKey)) {
        statsByScope.set(scopeKey, await this.computeDigestStats(startOfDayUtc, districtIds));
      }
      plan.push({ u, scopeKey });
    }

    let sentCount = 0;
    for (const { u, scopeKey } of plan) {
      const stats = statsByScope.get(scopeKey)!;
      const role = u.auth?.role;
      const own = mine.get(u.id);
      const loss = Number(stats.loss || 0);
      const isLeader = role === Role.BOSS || role === Role.SUPER_ADMIN;
      const message = [
        `Sana: ${dateStr}`,
        `Bugungi murojaatlar: ${stats.total} ta (Yopilgan: ${stats.resolved} ta)`,
        `Qo‘zg‘atilgan jinoyatlar: ${stats.cases} ta`,
        `Aniqlangan jinoyatlar: ${stats.detected} ta`,
        `Umumiy zarar: ${formatSum(loss)}`,
        stats.overdue > 0 ? `Muddati o‘tgan murojaatlar: ${stats.overdue} ta` : '',
        stats.top_districts ? `Faol hududlar: ${stats.top_districts}` : '',
        own
          ? `Sizga tegishli: ${own.fresh} ta yangi${own.overdue > 0 ? `, ${own.overdue} tasining muddati o‘tgan` : ''}`
          : '',
      ]
        .filter(Boolean)
        .join('\n');

      try {
        const sent = await this.notifyUser(u, {
          type: 'DAILY_DIGEST',
          priority: stats.overdue > 0 ? 'WARNING' : 'INFO',
          title: `Kunlik Svodka (${dateStr})`,
          message,
          link_url: isLeader ? `/reports?tab=matrix&date=${dateStr}` : '/applications',
          metadata: {
            date: dateStr,
            totalCount: stats.total,
            resolvedCount: stats.resolved,
            todayCriminalCaseCount: stats.cases,
            todayDetectedCount: stats.detected,
            overdueSlaCount: stats.overdue,
            totalLoss: loss,
            ...(isLeader && { excelExportType: 'operational_matrix' }),
          },
          telegramReplyMarkup: isLeader
            ? {
                inline_keyboard: [
                  [
                    {
                      text: `📊 Excel svodkani yuklab olish (${dateStr})`,
                      callback_data: `svodka_excel:${dateStr}`,
                    },
                  ],
                ],
              }
            : undefined,
        });
        if (sent) sentCount++;
      } catch (err) {
        // Bitta hodimdagi xato qolganlarning svodkasini to'xtatmaydi (va qayta yuborishga olib kelmaydi)
        this.logger.warn(`Svodka yuborilmadi (${u.id}): ${(err as Error).message}`);
      }
    }
    return { sentCount };
  }

  /**
   * 5. BullMQ SLA bosqichi ishga tushganda bosqichma-bosqich eskalatsiya yuborish
   */
  async dispatchSlaStageNotification(
    app: Application,
    stage: 'WARN_72H' | 'URGENT_24H' | 'OVERDUE_0H' | 'ESCALATE_24H',
  ): Promise<void> {
    try {
      const appNum = app.application_number || 'Raqamsiz';
      const districtName = app.district?.name || 'Noma‘lum tuman';
      const statusName = app.application_status?.name || app.status || 'Jarayonda';
      const deadlineStr = app.deadline_at
        ? new Date(app.deadline_at).toLocaleString('uz-UZ', {
            day: '2-digit',
            month: '2-digit',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          })
        : '—';

      const recipientMap = new Map<string, User>();
      const addUsers = (list: User[]) => {
        for (const u of list) recipientMap.set(u.id, u);
      };

      const responsible =
        stage === 'ESCALATE_24H'
          ? []
          : (await this.findResponsible('APPLICATION', app.id)).map((r) => r.user);

      let type: NotificationType = 'SLA_WARNING';
      let priority: NotificationPriority = 'WARNING';
      let title = '';
      let message = '';

      if (stage === 'WARN_72H') {
        addUsers(responsible);
        type = 'SLA_WARNING';
        priority = 'WARNING';
        title = `Muddat yaqinlashmoqda: Ariza № ${appNum}`;
        message = `Hudud: ${districtName}\nHolat: ${statusName}\nProtsessual muddat: ${deadlineStr}\nMuddat tugashidan oldin qaror qabul qiling yoki JPK 329-m. bo‘yicha uzaytiring.`;
      } else if (stage === 'URGENT_24H') {
        addUsers(responsible);
        type = 'SLA_WARNING';
        priority = 'WARNING';
        title = `Shoshilinch! 24 soat qoldi: Ariza № ${appNum}`;
        message = `Hudud: ${districtName}\nHolat: ${statusName}\nMuddat tugash vaqti: ${deadlineStr}\nIltimos, zudlik bilan choralar ko‘ring.`;
      } else if (stage === 'OVERDUE_0H') {
        addUsers(responsible);
        addUsers(await this.findUsersByRoles([Role.BOSS]));
        type = 'SLA_OVERDUE';
        priority = 'CRITICAL';
        title = `Muddat tugadi (Kechikish): Ariza № ${appNum}`;
        message = `Hudud: ${districtName}\nHolat: ${statusName}\nBelgilangan muddat (${deadlineStr}) yakunlandi! Rahbar nazoratiga o‘tkazildi.`;
      } else {
        addUsers(await this.findUsersByRoles([Role.BOSS, Role.SUPER_ADMIN]));
        type = 'SLA_OVERDUE';
        priority = 'CRITICAL';
        title = `ESKALATSIYA (Muddati o‘tgan): Ariza № ${appNum}`;
        message = `Hudud: ${districtName}\nHolat: ${statusName}\nMuddat: ${deadlineStr} dan beri yopilmagan! Zudlik bilan rahbar va administrator nazorati talab etiladi.`;
      }

      for (const u of recipientMap.values()) {
        await this.notifyUser(u, {
          type,
          priority,
          title,
          message,
          link_url: `/applications/${app.id}`,
          metadata: { application_id: app.id, stage, deadline_at: app.deadline_at },
        });
      }
    } catch (err) {
      this.logger.warn(`dispatchSlaStageNotification xatosi: ${(err as Error).message}`);
      throw err;
    }
  }

  /**
   * 6. Muddat uzaytirilganda BOSS va tuman mas'ullariga xabar
   */
  async onDeadlineExtended(
    app: Application,
    newDeadline: Date,
    reason: string,
    actorAuthId?: string,
  ): Promise<void> {
    try {
      const appNum = app.application_number || 'Raqamsiz';
      const districtName = app.district?.name || 'Noma‘lum tuman';
      const dateStr = newDeadline.toLocaleDateString('uz-UZ');
      const bosses = await this.findUsersByRoles([Role.BOSS]);
      const officers = (await this.findResponsible('APPLICATION', app.id)).map((r) => r.user);

      const unique = new Map<string, User>();
      [...bosses, ...officers].forEach((u) => {
        if (!actorAuthId || u.auth_id !== actorAuthId) unique.set(u.id, u);
      });

      for (const u of unique.values()) {
        await this.notifyUser(u, {
          type: 'STATUS_CHANGED',
          priority: 'INFO',
          title: `Muddat uzaytirildi: Ariza № ${appNum}`,
          message: `Hudud: ${districtName}\nYangi muddat: ${dateStr}\nAsos: ${reason}`,
          link_url: `/applications/${app.id}`,
          metadata: { application_id: app.id, new_deadline: newDeadline.toISOString() },
        });
      }
    } catch (err) {
      this.logger.warn(`onDeadlineExtended xatosi: ${(err as Error).message}`);
    }
  }

  /**
   * 7. Aniqlangan jinoyat (DetectedCrime) uchun BullMQ SLA bosqichi eskalatsiyasi
   */
  async dispatchDetectedCrimeSlaNotification(
    dc: DetectedCrime,
    stage: 'WARN_72H' | 'URGENT_24H' | 'OVERDUE_0H' | 'ESCALATE_24H',
  ): Promise<void> {
    try {
      const code = dc.case_number || 'Kodsiz';
      const districtName = dc.district?.name || 'Noma‘lum tuman';
      const statusName = dc.application_status?.name || 'Jarayonda';
      const deadlineStr = dc.deadline_at
        ? new Date(dc.deadline_at).toLocaleString('uz-UZ', {
            day: '2-digit',
            month: '2-digit',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          })
        : '—';

      const recipientMap = new Map<string, User>();
      const addUsers = (list: User[]) => {
        for (const u of list) recipientMap.set(u.id, u);
      };

      const responsible =
        stage === 'ESCALATE_24H'
          ? []
          : (await this.findResponsible('DETECTED_CRIME', dc.id)).map((r) => r.user);

      let type: NotificationType = 'SLA_WARNING';
      let priority: NotificationPriority = 'WARNING';
      let title = '';
      let message = '';

      if (stage === 'WARN_72H') {
        addUsers(responsible);
        type = 'SLA_WARNING';
        priority = 'WARNING';
        title = `Muddat yaqinlashmoqda: Aniqlangan jinoyat ${code}`;
        message = `Sarlavha: ${dc.title}\nHudud: ${districtName}\nHolat: ${statusName}\nProtsessual muddat: ${deadlineStr}`;
      } else if (stage === 'URGENT_24H') {
        addUsers(responsible);
        type = 'SLA_WARNING';
        priority = 'WARNING';
        title = `Shoshilinch! 24 soat qoldi: Aniqlangan jinoyat ${code}`;
        message = `Sarlavha: ${dc.title}\nHudud: ${districtName}\nMuddat tugash vaqti: ${deadlineStr}`;
      } else if (stage === 'OVERDUE_0H') {
        addUsers(responsible);
        addUsers(await this.findUsersByRoles([Role.BOSS]));
        type = 'SLA_OVERDUE';
        priority = 'CRITICAL';
        title = `Muddat tugadi (Kechikish): Aniqlangan jinoyat ${code}`;
        message = `Sarlavha: ${dc.title}\nHudud: ${districtName}\nBelgilangan muddat (${deadlineStr}) yakunlandi! Rahbar nazoratiga o‘tkazildi.`;
      } else {
        addUsers(await this.findUsersByRoles([Role.BOSS, Role.SUPER_ADMIN]));
        type = 'SLA_OVERDUE';
        priority = 'CRITICAL';
        title = `ESKALATSIYA (Muddati o‘tgan): Aniqlangan jinoyat ${code}`;
        message = `Sarlavha: ${dc.title}\nHudud: ${districtName}\nMuddat: ${deadlineStr} dan beri yopilmagan!`;
      }

      for (const u of recipientMap.values()) {
        await this.notifyUser(u, {
          type,
          priority,
          title,
          message,
          link_url: `/detected-crimes/${dc.id}`,
          metadata: { detected_crime_id: dc.id, stage, deadline_at: dc.deadline_at },
        });
      }
    } catch (err) {
      this.logger.warn(`dispatchDetectedCrimeSlaNotification xatosi: ${(err as Error).message}`);
      throw err;
    }
  }

  async onDetectedCrimeDeadlineExtended(
    dc: DetectedCrime,
    newDeadline: Date,
    reason: string,
    actorAuthId?: string,
  ): Promise<void> {
    try {
      const code = dc.case_number || 'Kodsiz';
      const districtName = dc.district?.name || 'Noma‘lum tuman';
      const dateStr = newDeadline.toLocaleDateString('uz-UZ');
      const bosses = await this.findUsersByRoles([Role.BOSS]);
      const officers = (await this.findResponsible('DETECTED_CRIME', dc.id)).map((r) => r.user);

      const unique = new Map<string, User>();
      [...bosses, ...officers].forEach((u) => {
        if (!actorAuthId || u.auth_id !== actorAuthId) unique.set(u.id, u);
      });

      for (const u of unique.values()) {
        await this.notifyUser(u, {
          type: 'STATUS_CHANGED',
          priority: 'INFO',
          title: `Muddat uzaytirildi: Aniqlangan jinoyat ${code}`,
          message: `Sarlavha: ${dc.title}\nHudud: ${districtName}\nYangi muddat: ${dateStr}\nAsos: ${reason}`,
          link_url: `/detected-crimes/${dc.id}`,
          metadata: { detected_crime_id: dc.id, new_deadline: newDeadline.toISOString() },
        });
      }
    } catch (err) {
      this.logger.warn(`onDetectedCrimeDeadlineExtended xatosi: ${(err as Error).message}`);
    }
  }

  private async runScheduledChecks(): Promise<void> {
    try {
      const { dateStr: todayKey, hour: uzHour } = this.getTashkentNowParts();

      // 1. Kunlik svodka (O'zbekiston vaqti bilan, Redis distributed lock bilan dublikatsiz)
      const digestEnabled = await this.getSettingBool('notif_daily_digest_enabled', true);
      const digestHour = await this.getSettingNumber('notif_daily_digest_hour', 18);
      if (digestEnabled && uzHour === digestHour && this.lastDigestDate !== todayKey) {
        const lockKey = `notif:daily_digest_lock:${todayKey}`;
        const hasRedis = Boolean(this.redisService.getClient());
        const acquired = hasRedis ? await this.redisService.setNx(lockKey, '1', 23 * 3600) : true;
        if (!acquired) {
          this.lastDigestDate = todayKey;
          return;
        }
        try {
          await this.sendDailyDigest();
          this.lastDigestDate = todayKey;
        } catch (digestErr) {
          if (hasRedis) {
            await this.redisService.del(lockKey).catch(() => {});
          }
          throw digestErr;
        }
      }

      // 2. SLA muddat nazorati endi BullMQ (SlaQueueService) delayed joblari orqali sekundigacha aniq ishlaydi
    } catch (err) {
      this.logger.warn(`Scheduled notification check xatosi: ${(err as Error).message}`);
    }
  }

  // ===== USER ENDPOINTS =====

  async getMyNotifications(authId: string, page = 1, limit = 20, unreadOnly = false) {
    const { page: safePage, limit: safeLimit } = normalizePagination(page, limit, 20, 100);
    const user = await this.userRepo.findOne({ where: { auth_id: authId } });
    if (!user) {
      return {
        items: [],
        unreadCount: 0,
        meta: { total: 0, page: safePage, limit: safeLimit, totalPages: 1 },
      };
    }

    const where = unreadOnly ? { user_id: user.id, is_read: false } : { user_id: user.id };
    const [items, total] = await this.notifRepo.findAndCount({
      where,
      order: { created_at: 'DESC' },
      take: safeLimit,
      skip: (safePage - 1) * safeLimit,
    });

    const unreadCount = await this.notifRepo.count({
      where: { user_id: user.id, is_read: false },
    });

    return {
      items,
      unreadCount,
      meta: {
        total,
        page: safePage,
        limit: safeLimit,
        totalPages: Math.ceil(total / safeLimit) || 1,
      },
    };
  }

  async markAsRead(authId: string, notifId: string) {
    const user = await this.userRepo.findOne({ where: { auth_id: authId } });
    if (!user) return { success: false };

    await this.notifRepo.update(
      { id: notifId, user_id: user.id },
      { is_read: true, read_at: new Date() },
    );
    return { success: true };
  }

  async markAllAsRead(authId: string) {
    const user = await this.userRepo.findOne({ where: { auth_id: authId } });
    if (!user) return { success: false };

    await this.notifRepo.update(
      { user_id: user.id, is_read: false },
      { is_read: true, read_at: new Date() },
    );
    return { success: true };
  }

  async getMyPreferences(authId: string) {
    const user = await this.userRepo.findOne({
      where: { auth_id: authId },
      relations: { assigned_districts: true, auth: true },
    });
    const methodRows = user
      ? await this.userRepo.manager.getRepository(UserResponsibility).find({
          where: { user_id: user.id, entity_type: 'APPLICATION', criterion: 'CRIME_METHOD' },
          relations: { crime_method: { crimes: true } },
        })
      : [];
    const bot = await this.telegramBot.getConfigView();
    // Huquq: tuman rollari faqat o'z tumanlari arizalari haqida xabar oladi (null — butun viloyat)
    const districtScope =
      user && isDistrictScopedRole(user.auth?.role)
        ? (user.assigned_districts ?? []).map((d) => d.name)
        : null;
    return {
      telegram_connected: Boolean(user?.telegram_chat_id),
      telegram_username: user?.telegram_username || null,
      telegram_first_name: user?.telegram_first_name || null,
      bot_available: bot.enabled && Boolean(bot.bot_username),
      bot_username: bot.bot_username,
      bot_name: bot.bot_name,
      prefs: this.mergePrefs(user?.notification_prefs),
      district_scope: districtScope,
      // Eski mijozlar uchun; to'liq mas'uliyat — GET /responsibilities/me
      assigned_crime_methods: methodRows.flatMap(({ crime_method: m }) =>
        m
          ? {
              id: m.id,
              name: m.name,
              group_name: m.group_name,
              crimes: m.crimes?.map((c) => ({ id: c.id, article: c.article })) || [],
            }
          : [],
      ),
    };
  }

  async updateMyPreferences(
    authId: string,
    prefs: Partial<Record<BoolPrefKey, boolean>> & { app_feed?: unknown },
  ) {
    const user = await this.userRepo.findOne({ where: { auth_id: authId } });
    if (!user) return { success: false };

    const merged = this.mergePrefs(user.notification_prefs);
    for (const key of BOOL_PREF_KEYS) {
      if (typeof prefs[key] === 'boolean') {
        merged[key] = prefs[key];
      }
    }
    if (prefs.app_feed !== undefined) merged.app_feed = normalizeAppFeed(prefs.app_feed);
    const before = this.mergePrefs(user.notification_prefs);
    user.notification_prefs = { ...merged };
    await this.userRepo.save(user);

    // Turning a category off also clears its unread backlog from the bell.
    const silencedTypes = (Object.keys(PREF_TYPES) as Array<keyof typeof PREF_TYPES>)
      .filter((key) => before[key] && !merged[key])
      .flatMap((key) => PREF_TYPES[key]);
    if (silencedTypes.length > 0) {
      await this.notifRepo.update(
        { user_id: user.id, is_read: false, type: In(silencedTypes) },
        { is_read: true, read_at: new Date() },
      );
    }
    return this.getMyPreferences(authId);
  }

  async generateTelegramLink(authId: string) {
    const bot = await this.telegramBot.getConfigView();
    if (!bot.enabled || !bot.bot_username) {
      return {
        available: false,
        message: 'Telegram Bot hali Super Admin tomonidan sozlanmagan',
      };
    }

    const user = await this.userRepo.findOne({ where: { auth_id: authId } });
    if (!user) {
      return { available: false, message: 'Foydalanuvchi profili topilmadi' };
    }

    const token = crypto.randomBytes(16).toString('hex');
    user.telegram_link_token = token;
    user.telegram_link_expires_at = new Date(Date.now() + 15 * 60 * 1000);
    await this.userRepo.save(user);

    return {
      available: true,
      deep_link: `https://t.me/${bot.bot_username}?start=${token}`,
      bot_username: bot.bot_username,
      expires_in_minutes: 15,
    };
  }

  async unlinkTelegram(authId: string) {
    const user = await this.userRepo.findOne({ where: { auth_id: authId } });
    if (!user) return { success: false };

    user.telegram_chat_id = null;
    user.telegram_username = null;
    user.telegram_first_name = null;
    user.telegram_link_token = null;
    user.telegram_link_expires_at = null;
    await this.userRepo.save(user);
    return { success: true };
  }

  async sendTestNotification(authId: string) {
    const user = await this.userRepo.findOne({ where: { auth_id: authId } });
    if (!user) return { success: false, sentToTelegram: false };

    const notif = await this.notifyUser(user, {
      type: 'SYSTEM',
      priority: 'INFO',
      title: 'Sinov bildirishnomasi',
      message: 'Tizim va Telegram Bot bildirishnomalari muvaffaqiyatli ishlayapti!',
      link_url: '/profile',
      forceTelegram: true,
    });
    return { success: true, sentToTelegram: notif?.sent_to_telegram ?? false };
  }

  // ===== SUPER ADMIN SETTINGS =====

  async getAdminSettings() {
    const bot = await this.telegramBot.getConfigView();
    const highValueThreshold = await this.getSettingNumber(
      'notif_high_value_threshold',
      50_000_000,
    );
    const slaDays = await this.getSettingNumber('notif_sla_days', 10);
    const slaWarnHoursBefore = await this.getSettingNumber('sla_warn_hours_before', 72);
    const slaUrgentHoursBefore = await this.getSettingNumber('sla_urgent_hours_before', 24);
    const slaEscalateHoursAfter = await this.getSettingNumber('sla_escalate_hours_after', 24);
    const slaMaxExtensionDays = await this.getSettingNumber('sla_max_extension_days', 30);
    const dailyDigestEnabled = await this.getSettingBool('notif_daily_digest_enabled', true);
    const dailyDigestHour = await this.getSettingNumber('notif_daily_digest_hour', 18);

    const linkedUsersCount = await this.userRepo
      .createQueryBuilder('u')
      .where('u.telegram_chat_id IS NOT NULL')
      .getCount();

    return {
      bot,
      linkedUsersCount,
      rules: {
        high_value_threshold: highValueThreshold,
        sla_days: slaDays,
        sla_warn_hours_before: slaWarnHoursBefore,
        sla_urgent_hours_before: slaUrgentHoursBefore,
        sla_escalate_hours_after: slaEscalateHoursAfter,
        sla_max_extension_days: slaMaxExtensionDays,
        daily_digest_enabled: dailyDigestEnabled,
        daily_digest_hour: dailyDigestHour,
      },
    };
  }

  async updateAdminRules(dto: {
    high_value_threshold?: number;
    sla_days?: number;
    sla_warn_hours_before?: number;
    sla_urgent_hours_before?: number;
    sla_escalate_hours_after?: number;
    sla_max_extension_days?: number;
    daily_digest_enabled?: boolean;
    daily_digest_hour?: number;
  }) {
    if (
      dto.high_value_threshold !== undefined &&
      Number.isFinite(Number(dto.high_value_threshold))
    ) {
      await this.setSetting(
        'notif_high_value_threshold',
        String(Math.max(0, Math.round(Number(dto.high_value_threshold)))),
      );
    }
    if (dto.sla_days !== undefined && Number.isFinite(Number(dto.sla_days))) {
      await this.setSetting(
        'notif_sla_days',
        String(Math.max(1, Math.min(365, Math.round(Number(dto.sla_days))))),
      );
    }
    if (
      dto.sla_warn_hours_before !== undefined &&
      Number.isFinite(Number(dto.sla_warn_hours_before))
    ) {
      await this.setSetting(
        'sla_warn_hours_before',
        String(Math.max(0, Math.min(720, Math.round(Number(dto.sla_warn_hours_before))))),
      );
    }
    if (
      dto.sla_urgent_hours_before !== undefined &&
      Number.isFinite(Number(dto.sla_urgent_hours_before))
    ) {
      await this.setSetting(
        'sla_urgent_hours_before',
        String(Math.max(0, Math.min(720, Math.round(Number(dto.sla_urgent_hours_before))))),
      );
    }
    if (
      dto.sla_escalate_hours_after !== undefined &&
      Number.isFinite(Number(dto.sla_escalate_hours_after))
    ) {
      await this.setSetting(
        'sla_escalate_hours_after',
        String(Math.max(0, Math.min(720, Math.round(Number(dto.sla_escalate_hours_after))))),
      );
    }
    if (
      dto.sla_max_extension_days !== undefined &&
      Number.isFinite(Number(dto.sla_max_extension_days))
    ) {
      await this.setSetting(
        'sla_max_extension_days',
        String(Math.max(1, Math.min(365, Math.round(Number(dto.sla_max_extension_days))))),
      );
    }
    if (dto.daily_digest_enabled !== undefined) {
      await this.setSetting(
        'notif_daily_digest_enabled',
        dto.daily_digest_enabled ? 'true' : 'false',
      );
    }
    if (dto.daily_digest_hour !== undefined && Number.isFinite(Number(dto.daily_digest_hour))) {
      await this.setSetting(
        'notif_daily_digest_hour',
        String(Math.max(0, Math.min(23, Math.round(Number(dto.daily_digest_hour))))),
      );
    }
    return this.getAdminSettings();
  }
}

import {
  BadRequestException,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ModuleRef } from '@nestjs/core';
import { InjectRepository } from '@nestjs/typeorm';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';
import { Repository } from 'typeorm';

import { Role } from '../../common/enums/role.enum';
import { ApplicationsReportsService } from '../applications/reports/applications-reports.service';
import { SystemSetting } from '../audit/system-setting.entity';
import { User } from '../users/user.entity';

const TELEGRAM_TOKEN_PATTERN = /^\d+:[A-Za-z0-9_-]{20,}$/;
const ENCRYPTED_TOKEN_PREFIX = 'enc:v1:';
const SVODKA_COOLDOWN_MS = 15_000;

interface TelegramGetMeResponse {
  ok: boolean;
  description?: string;
  result?: {
    id: number;
    is_bot: boolean;
    first_name: string;
    username?: string;
  };
}

interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    chat: { id: number; type: string; username?: string; first_name?: string };
    from?: { id: number; username?: string; first_name?: string; last_name?: string };
    text?: string;
  };
  callback_query?: {
    id: string;
    from: { id: number; username?: string; first_name?: string; last_name?: string };
    message?: {
      message_id: number;
      chat: { id: number; type: string };
    };
    data?: string;
  };
}

export interface TelegramBotConfigView {
  is_configured: boolean;
  enabled: boolean;
  polling_active: boolean;
  bot_id: string | null;
  bot_username: string | null;
  bot_name: string | null;
  token_masked: string | null;
}

const MAX_RETRY_AFTER_SEC = 60;

@Injectable()
export class TelegramBotService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TelegramBotService.name);
  private activeToken: string | null = null;
  private isEnabled = false;
  private isPolling = false;
  private pollGeneration = 0;
  private pollAbortController: AbortController | null = null;
  private lastUpdateId = 0;
  private readonly svodkaCooldowns = new Map<string, number>();

  constructor(
    @InjectRepository(SystemSetting)
    private readonly settingRepo: Repository<SystemSetting>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly moduleRef: ModuleRef,
    private readonly configService: ConfigService,
  ) {}

  private getEncryptionKey(): Buffer {
    const rawSecret =
      this.configService.get<string>('TELEGRAM_TOKEN_ENCRYPTION_KEY') ||
      this.configService.get<string>('JWT_ACCESS_SECRET') ||
      'uvd_access_token_secret_key_2026';
    return createHash('sha256').update(rawSecret).digest();
  }

  private encryptToken(plain: string): string {
    if (!plain) return '';
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.getEncryptionKey(), iv);
    const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${ENCRYPTED_TOKEN_PREFIX}${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
  }

  private decryptToken(stored: string): string {
    const trimmed = (stored || '').trim();
    if (!trimmed) return '';
    if (!trimmed.startsWith(ENCRYPTED_TOKEN_PREFIX)) {
      // Eski shifrlanmagan tokenlar bilan moslik (backward compatibility)
      return trimmed;
    }
    try {
      const parts = trimmed.slice(ENCRYPTED_TOKEN_PREFIX.length).split(':');
      if (parts.length !== 3) return '';
      const [ivHex, tagHex, dataHex] = parts;
      const decipher = createDecipheriv(
        'aes-256-gcm',
        this.getEncryptionKey(),
        Buffer.from(ivHex, 'hex'),
      );
      decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
      const decrypted = Buffer.concat([
        decipher.update(Buffer.from(dataHex, 'hex')),
        decipher.final(),
      ]);
      return decrypted.toString('utf8');
    } catch {
      this.logger.warn('Telegram bot tokenini deshifrlashda xatolik yuz berdi');
      return '';
    }
  }

  async onModuleInit(): Promise<void> {
    if (process.env.DISABLE_TELEGRAM_POLLING === 'true') return;
    try {
      await this.reloadFromSettings();
    } catch (err) {
      this.logger.warn(`Telegram bot init skipped: ${(err as Error).message}`);
    }
  }

  onModuleDestroy(): void {
    this.stopPolling();
  }

  private async getSetting(key: string): Promise<string> {
    const row = await this.settingRepo.findOne({ where: { key } });
    return row?.value || '';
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

  async reloadFromSettings(): Promise<void> {
    const rawStored = await this.getSetting('telegram_bot_token');
    const token = this.decryptToken(rawStored);
    const enabled = (await this.getSetting('telegram_bot_enabled')) === 'true';

    this.activeToken = token || null;
    this.isEnabled = Boolean(token && enabled);

    this.stopPolling();
    if (this.isEnabled && this.activeToken) {
      this.startPolling();
    }
  }

  async getConfigView(): Promise<TelegramBotConfigView> {
    const token = this.decryptToken(await this.getSetting('telegram_bot_token'));
    const enabled = (await this.getSetting('telegram_bot_enabled')) === 'true';
    const botId = (await this.getSetting('telegram_bot_id')).trim() || null;
    const botUsername = (await this.getSetting('telegram_bot_username')).trim() || null;
    const botName = (await this.getSetting('telegram_bot_name')).trim() || null;

    let masked: string | null = null;
    if (token.length > 10) {
      masked = `${token.slice(0, 6)}...${token.slice(-4)}`;
    } else if (token.length > 0) {
      masked = '****';
    }

    return {
      is_configured: Boolean(token),
      enabled: Boolean(token && enabled),
      polling_active: this.isPolling,
      bot_id: botId,
      bot_username: botUsername,
      bot_name: botName,
      token_masked: masked,
    };
  }

  /**
   * Super Admin token kiritganda: Telegram API (getMe) orqali tekshiradi,
   * bot ma'lumotlarini avtomatik bazaga saqlaydi va botni faollashtiradi.
   */
  async configureBot(token: string, enabled = true): Promise<TelegramBotConfigView> {
    const cleanToken = (token || '').trim();
    if (!cleanToken || !TELEGRAM_TOKEN_PATTERN.test(cleanToken)) {
      throw new BadRequestException(
        "Telegram Bot tokeni formati noto'g'ri (masalan: 123456789:AAH...)",
      );
    }

    let meData: TelegramGetMeResponse;
    try {
      const resp = await fetch(`https://api.telegram.org/bot${cleanToken}/getMe`, {
        signal: AbortSignal.timeout(10000),
      });
      meData = (await resp.json()) as TelegramGetMeResponse;
    } catch (err) {
      throw new BadRequestException(
        `Telegram serveriga ulanib bo'lmadi: ${(err as Error).message}`,
      );
    }

    if (!meData?.ok || !meData.result) {
      throw new BadRequestException(
        `Telegram Bot tokeni noto'g'ri: ${meData?.description || 'Unauthorized'}`,
      );
    }

    const bot = meData.result;
    await this.setSetting(
      'telegram_bot_token',
      this.encryptToken(cleanToken),
      'Telegram Bot API token (AES-256-GCM)',
    );
    await this.setSetting(
      'telegram_bot_enabled',
      enabled ? 'true' : 'false',
      'Telegram Bot faol holati',
    );
    await this.setSetting('telegram_bot_id', String(bot.id), 'Telegram Bot ID');
    await this.setSetting('telegram_bot_username', bot.username || '', 'Telegram Bot username');
    await this.setSetting('telegram_bot_name', bot.first_name || '', 'Telegram Bot nomi');

    // Webhook mavjud bo'lsa o'chirib, long-pollingga tayyorlaymiz
    try {
      await fetch(`https://api.telegram.org/bot${cleanToken}/deleteWebhook`, {
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      // ignore
    }

    await this.reloadFromSettings();
    this.logger.log(
      `Telegram Bot sozlandi va faollashtirildi: @${bot.username} (${bot.first_name})`,
    );
    return this.getConfigView();
  }

  async toggleBot(enabled: boolean): Promise<TelegramBotConfigView> {
    const token = (await this.getSetting('telegram_bot_token')).trim();
    if (enabled && !token) {
      throw new BadRequestException('Avval Telegram Bot tokenini kiriting');
    }
    await this.setSetting('telegram_bot_enabled', enabled ? 'true' : 'false');
    await this.reloadFromSettings();
    return this.getConfigView();
  }

  async removeBot(): Promise<TelegramBotConfigView> {
    this.stopPolling();
    await this.setSetting('telegram_bot_token', '');
    await this.setSetting('telegram_bot_enabled', 'false');
    await this.setSetting('telegram_bot_id', '');
    await this.setSetting('telegram_bot_username', '');
    await this.setSetting('telegram_bot_name', '');
    this.activeToken = null;
    this.isEnabled = false;
    return this.getConfigView();
  }

  async sendMessage(
    chatId: string,
    htmlText: string,
    replyMarkup?: Record<string, unknown>,
    isRetry = false,
  ): Promise<boolean> {
    if (!this.isEnabled || !this.activeToken || !chatId) {
      return false;
    }

    try {
      const bodyPayload: Record<string, unknown> = {
        chat_id: chatId,
        text: htmlText,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      };
      if (replyMarkup) {
        bodyPayload.reply_markup = replyMarkup;
      }

      const resp = await fetch(`https://api.telegram.org/bot${this.activeToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyPayload),
        signal: AbortSignal.timeout(10000),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        description?: string;
        error_code?: number;
        parameters?: { retry_after?: number };
      };
      if (!data.ok) {
        // Limitdan oshildi: Telegram aytgan vaqtdan keyin bir marta qayta uriniladi
        const wait = data.parameters?.retry_after;
        if (data.error_code === 429 && wait && wait <= MAX_RETRY_AFTER_SEC && !isRetry) {
          await new Promise((resolve) => setTimeout(resolve, wait * 1000));
          return this.sendMessage(chatId, htmlText, replyMarkup, true);
        }
        this.logger.warn(`Telegram sendMessage xatosi (chat=${chatId}): ${data.description}`);
        return false;
      }
      return true;
    } catch (err) {
      this.logger.warn(`Telegram sendMessage tarmoq xatosi: ${(err as Error).message}`);
      return false;
    }
  }

  async answerCallbackQuery(
    callbackQueryId: string,
    text?: string,
    showAlert = false,
  ): Promise<void> {
    if (!this.activeToken || !callbackQueryId) return;
    try {
      await fetch(`https://api.telegram.org/bot${this.activeToken}/answerCallbackQuery`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          callback_query_id: callbackQueryId,
          text,
          show_alert: showAlert,
        }),
        signal: AbortSignal.timeout(10000),
      });
    } catch {
      // ignore
    }
  }

  async sendDocument(
    chatId: string,
    buffer: Buffer,
    filename: string,
    captionHtml?: string,
  ): Promise<boolean> {
    if (!this.isEnabled || !this.activeToken || !chatId) {
      return false;
    }
    try {
      const form = new FormData();
      form.append('chat_id', chatId);
      if (captionHtml) {
        form.append('caption', captionHtml);
        form.append('parse_mode', 'HTML');
      }
      const bytes = new Uint8Array(buffer);
      const blob = new Blob([bytes], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      form.append('document', blob, filename);

      const resp = await fetch(`https://api.telegram.org/bot${this.activeToken}/sendDocument`, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(30000),
      });
      const data = (await resp.json()) as { ok?: boolean; description?: string };
      if (!data.ok) {
        this.logger.warn(`Telegram sendDocument xatosi (chat=${chatId}): ${data.description}`);
        return false;
      }
      return true;
    } catch (err) {
      this.logger.warn(`Telegram sendDocument tarmoq xatosi: ${(err as Error).message}`);
      return false;
    }
  }

  private startPolling(): void {
    if (this.isPolling || !this.activeToken) return;
    this.isPolling = true;
    const gen = ++this.pollGeneration;
    this.logger.log('Telegram Bot long-polling ishga tushirildi');
    void this.pollLoop(gen);
  }

  private stopPolling(): void {
    this.isPolling = false;
    this.pollGeneration++;
    if (this.pollAbortController) {
      this.pollAbortController.abort();
      this.pollAbortController = null;
    }
  }

  private async pollLoop(generation: number): Promise<void> {
    while (this.isPolling && this.activeToken && this.pollGeneration === generation) {
      try {
        this.pollAbortController = new AbortController();
        const timeoutSignal = AbortSignal.timeout(35_000);
        const combinedSignal = AbortSignal.any([this.pollAbortController.signal, timeoutSignal]);
        const url = `https://api.telegram.org/bot${this.activeToken}/getUpdates?timeout=25&offset=${this.lastUpdateId + 1}&allowed_updates=["message","callback_query"]`;
        const resp = await fetch(url, { signal: combinedSignal });
        const data = (await resp.json()) as { ok?: boolean; result?: TelegramUpdate[] };

        if (this.pollGeneration !== generation) break;

        if (data.ok && Array.isArray(data.result)) {
          for (const upd of data.result) {
            if (upd.update_id > this.lastUpdateId) {
              this.lastUpdateId = upd.update_id;
            }
            await this.handleUpdate(upd);
          }
        } else {
          await new Promise((r) => setTimeout(r, 4000));
        }
      } catch (err) {
        if (
          (err as Error).name === 'AbortError' ||
          !this.isPolling ||
          this.pollGeneration !== generation
        ) {
          break;
        }
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
  }

  private async handleCallbackQuery(
    cb: NonNullable<TelegramUpdate['callback_query']>,
  ): Promise<void> {
    const data = (cb.data || '').trim();
    // Xavfsizlik: faqat shaxsiy (private) chat va cb.from.id bo'yicha tekshiramiz (guruh chatlar bloklanadi)
    const chatType = cb.message?.chat?.type;
    if (chatType && chatType !== 'private') {
      await this.answerCallbackQuery(
        cb.id,
        'Maxfiy hisobotlar faqat shaxsiy (private) chatda yuklab olinadi',
        true,
      );
      return;
    }

    const actorChatId = String(cb.from.id);

    if (data.startsWith('svodka_excel:')) {
      const dateStr = data.slice('svodka_excel:'.length).trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        await this.answerCallbackQuery(cb.id, "Sana formati noto'g'ri", true);
        return;
      }

      const now = Date.now();
      const lastReq = this.svodkaCooldowns.get(actorChatId) || 0;
      if (now - lastReq < SVODKA_COOLDOWN_MS) {
        await this.answerCallbackQuery(
          cb.id,
          'Iltimos, keyingi svodka so‘rovi uchun 15 soniya kuting',
          true,
        );
        return;
      }

      const user = await this.userRepo.findOne({
        where: { telegram_chat_id: actorChatId },
        relations: { auth: true },
      });
      const role = user?.auth?.role;
      if (!user || (role !== Role.BOSS && role !== Role.SUPER_ADMIN)) {
        await this.answerCallbackQuery(
          cb.id,
          'Sizda kunlik svodkani yuklab olish huquqi mavjud emas',
          true,
        );
        return;
      }

      this.svodkaCooldowns.set(actorChatId, now);
      await this.answerCallbackQuery(cb.id, '⏳ Excel svodka tayyorlanmoqda...');

      try {
        const reportsService = this.moduleRef.get(ApplicationsReportsService, { strict: false });
        const workbook = await reportsService.exportOperationalMatrixExcel({ date: dateStr });
        const arrayBuf = await workbook.xlsx.writeBuffer();
        const buffer = Buffer.from(arrayBuf);
        const filename = `Viloyat_Tezkor_Svodkasi_${dateStr}.xlsx`;

        const sent = await this.sendDocument(
          actorChatId,
          buffer,
          filename,
          `📊 <b>Viloyat Tezkor Svodkasi</b>\n📅 Sana: <code>${dateStr}</code>\n⚡ So'rov asosida (on-demand) generatsiya qilindi`,
        );

        if (!sent) {
          await this.sendMessage(
            actorChatId,
            `❌ Excel svodkani yuborishda xatolik yuz berdi (${dateStr}).`,
          );
        }
      } catch (err) {
        this.logger.error(`Telegram svodka_excel xatosi (${dateStr}):`, err);
        await this.sendMessage(
          actorChatId,
          `❌ Excel svodka generatsiya qilishda ichki xatolik yuz berdi. Iltimos, birozdan so'ng qayta urinib ko'ring.`,
        );
      }
      return;
    }

    await this.answerCallbackQuery(cb.id);
  }

  private async handleUpdate(upd: TelegramUpdate): Promise<void> {
    if (upd.callback_query) {
      await this.handleCallbackQuery(upd.callback_query);
      return;
    }

    const msg = upd.message;
    if (!msg?.text || !msg.chat?.id) return;

    const chatId = String(msg.chat.id);
    const text = msg.text.trim();

    if (text.startsWith('/start')) {
      // Xavfsizlik: guruh/kanal chatlariga xodim hisobini bog'lash qat'iyan taqiqlanadi
      if (msg.chat.type !== 'private') {
        await this.sendMessage(
          chatId,
          '⛔ Xavfsizlik sababli botni faqat shaxsiy (private) chatda ulash mumkin.',
        );
        return;
      }

      const parts = text.split(/\s+/);
      const token = parts[1]?.trim();

      if (!token) {
        await this.sendMessage(
          chatId,
          `👋 <b>E-cyber — Bildirishnoma Boti</b>\n\n` +
            `Hisobingizni ulash uchun tizimdagi <b>Mening Profilim</b> sahifasiga kirib, <b>"Telegramni ulash"</b> tugmasini bosing.`,
        );
        return;
      }

      const user = await this.userRepo.findOne({
        where: { telegram_link_token: token },
        relations: { auth: true },
      });

      if (!user) {
        await this.sendMessage(
          chatId,
          `❌ Bog'lash kodi noto'g'ri yoki allaqachon ishlatilgan. Tizimdan yangi havola oling.`,
        );
        return;
      }

      if (user.telegram_link_expires_at && user.telegram_link_expires_at.getTime() < Date.now()) {
        user.telegram_link_token = null;
        user.telegram_link_expires_at = null;
        await this.userRepo.save(user);
        await this.sendMessage(
          chatId,
          `⏳ Bog'lash havolasining muddati tugagan. Tizimdan yangi havola yarating.`,
        );
        return;
      }

      // 1:1 bog'lanish: ushbu Telegram chat avval boshqa foydalanuvchiga ulangan bo'lsa, uzib qo'yamiz
      await this.userRepo
        .createQueryBuilder()
        .update(User)
        .set({ telegram_chat_id: null, telegram_username: null, telegram_first_name: null })
        .where('telegram_chat_id = :chatId AND id != :userId', { chatId, userId: user.id })
        .execute();

      user.telegram_chat_id = chatId;
      user.telegram_username = msg.from?.username || msg.chat.username || null;
      user.telegram_first_name = msg.from?.first_name || msg.chat.first_name || null;
      user.telegram_link_token = null;
      user.telegram_link_expires_at = null;
      await this.userRepo.save(user);

      const fullName =
        [user.last_name, user.first_name].filter(Boolean).join(' ') ||
        user.auth?.username ||
        'Xodim';
      await this.sendMessage(
        chatId,
        `✅ <b>Muvaffaqiyatli ulandi!</b>\n\n` +
          `👤 Xodim: <b>${this.escapeHtml(fullName)}</b>\n` +
          `🛡 Rol: <code>${user.auth?.role || 'STAFF'}</code>\n\n` +
          `Endi muhim bildirishnomalar ushbu Telegram chatga avtomatik kelib turadi.`,
      );
      return;
    }

    if (text === '/status') {
      const user = await this.userRepo.findOne({
        where: { telegram_chat_id: chatId },
        relations: { auth: true },
      });
      if (user) {
        await this.sendMessage(
          chatId,
          `✅ Hisobingiz ulangan: <b>@${this.escapeHtml(user.auth?.username || '')}</b> (<code>${user.auth?.role || ''}</code>)`,
        );
      } else {
        await this.sendMessage(
          chatId,
          `ℹ️ Ushbu Telegram hisob tizimga ulanmagan. Tizimdagi <b>Mening Profilim</b> sahifasidan ulang.`,
        );
      }
    }
  }

  public escapeHtml(text: string): string {
    return (text || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
}

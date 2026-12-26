import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/enums/role.enum';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { ResponsibilitiesService } from '../responsibilities/responsibilities.service';
import {
  ConfigureTelegramBotDto,
  ToggleTelegramBotDto,
  UpdateAdminRulesDto,
  UpdateMyCrimeMethodsDto,
  UpdateNotificationPrefsDto,
} from './dto/notifications.dto';
import { NotificationsService } from './notifications.service';
import { SlaQueueService } from './sla-queue.service';
import { TelegramBotService } from './telegram-bot.service';

@Controller('notifications')
@UseGuards(JwtAuthGuard, RolesGuard)
export class NotificationsController {
  constructor(
    private readonly notificationsService: NotificationsService,
    private readonly telegramBotService: TelegramBotService,
    private readonly slaQueueService: SlaQueueService,
    private readonly responsibilities: ResponsibilitiesService,
  ) {}

  @Get()
  getMine(
    @CurrentUser() user: JwtAccessPayload,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('unreadOnly') unreadOnly?: string,
  ) {
    return this.notificationsService.getMyNotifications(
      user.sub,
      Number(page) || 1,
      Math.min(Number(limit) || 20, 50),
      unreadOnly === 'true' || unreadOnly === '1',
    );
  }

  @Patch(':id/read')
  markRead(@CurrentUser() user: JwtAccessPayload, @Param('id', ParseUUIDPipe) id: string) {
    return this.notificationsService.markAsRead(user.sub, id);
  }

  @Post('read-all')
  markAllRead(@CurrentUser() user: JwtAccessPayload) {
    return this.notificationsService.markAllAsRead(user.sub);
  }

  @Get('preferences')
  getPreferences(@CurrentUser() user: JwtAccessPayload) {
    return this.notificationsService.getMyPreferences(user.sub);
  }

  @Get('catalog')
  getCatalog() {
    return this.notificationsService.getCatalog();
  }

  @Patch('preferences')
  updatePreferences(
    @CurrentUser() user: JwtAccessPayload,
    @Body() body: UpdateNotificationPrefsDto,
  ) {
    return this.notificationsService.updateMyPreferences(user.sub, body);
  }

  /** Eski mijozlar uchun: murojaatlar bo'yicha usullar. Yangi mijoz `PUT /responsibilities/me` ni ishlatadi */
  @Put('preferences/crime-methods')
  async updateMyCrimeMethods(
    @CurrentUser() user: JwtAccessPayload,
    @Body() body: UpdateMyCrimeMethodsDto,
  ) {
    await this.responsibilities.replaceApplicationMethods(
      user.sub,
      body.crime_method_ids,
      user.sub,
      'SELF',
    );
    return this.notificationsService.getMyPreferences(user.sub);
  }

  @Post('telegram/link-token')
  generateTelegramLink(@CurrentUser() user: JwtAccessPayload) {
    return this.notificationsService.generateTelegramLink(user.sub);
  }

  @Delete('telegram/unlink')
  unlinkTelegram(@CurrentUser() user: JwtAccessPayload) {
    return this.notificationsService.unlinkTelegram(user.sub);
  }

  @Post('test')
  sendTest(@CurrentUser() user: JwtAccessPayload) {
    return this.notificationsService.sendTestNotification(user.sub);
  }

  // ===== SUPER ADMIN ENDPOINTS =====

  @Get('admin/settings')
  @Roles(Role.SUPER_ADMIN)
  async getAdminSettings() {
    const [settings, queue] = await Promise.all([
      this.notificationsService.getAdminSettings(),
      this.slaQueueService.getQueueHealth(),
    ]);
    return { ...settings, queue };
  }

  @Patch('admin/settings')
  @Roles(Role.SUPER_ADMIN)
  async updateAdminRules(@Body() body: UpdateAdminRulesDto) {
    const updated = await this.notificationsService.updateAdminRules(body);
    if (
      body.sla_warn_hours_before !== undefined ||
      body.sla_urgent_hours_before !== undefined ||
      body.sla_escalate_hours_after !== undefined
    ) {
      void this.slaQueueService.reconcileAllOpenApplications();
    }
    const queue = await this.slaQueueService.getQueueHealth();
    return { ...updated, queue };
  }

  @Post('admin/sla/reconcile')
  @Roles(Role.SUPER_ADMIN)
  reconcileSlaQueue() {
    return this.slaQueueService.reconcileAllOpenApplications();
  }

  @Post('admin/telegram/configure')
  @Roles(Role.SUPER_ADMIN)
  configureTelegramBot(@Body() body: ConfigureTelegramBotDto) {
    return this.telegramBotService.configureBot(body.token, body.enabled ?? true);
  }

  @Post('admin/telegram/toggle')
  @Roles(Role.SUPER_ADMIN)
  toggleTelegramBot(@Body() body: ToggleTelegramBotDto) {
    return this.telegramBotService.toggleBot(Boolean(body.enabled));
  }

  @Delete('admin/telegram')
  @Roles(Role.SUPER_ADMIN)
  removeTelegramBot() {
    return this.telegramBotService.removeBot();
  }

  @Post('admin/digest/send-now')
  @Roles(Role.SUPER_ADMIN)
  sendDigestNow() {
    return this.notificationsService.sendDailyDigest();
  }
}

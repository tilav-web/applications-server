import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/enums/role.enum';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { type AuditLogQuery, AuditService } from './audit.service';
import { AuditChangeService } from './audit-change.service';
import { BlockIpDto, UpdateAuditSettingsDto } from './dto/audit.dto';
import { EntityChangesQueryDto, RecordHistoryQueryDto } from './dto/audit-changes.dto';
import { RecordHistoryService } from './record-history.service';

@Controller('audit')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.SUPER_ADMIN)
export class AuditController {
  constructor(
    private readonly auditService: AuditService,
    private readonly changeService: AuditChangeService,
    private readonly historyService: RecordHistoryService,
  ) {}

  @Get('logs')
  getLogs(@Query() query: AuditLogQuery) {
    return this.auditService.getLogs(query);
  }

  /**
   * O'zgarishlar tarixi. entity_type+entity_id berilsa — yozuv sahifasidagi «Tarix» (tuman huquqi tekshiriladi,
   * barcha autentifikatsiyalangan rollar); aks holda global ro'yxat — faqat SUPER_ADMIN (serviceda tekshiriladi).
   */
  @Get('changes')
  @Roles(
    Role.SUPER_ADMIN,
    Role.ADMIN,
    Role.BOSS,
    Role.STAFF,
    Role.INSPECTOR,
    Role.DISTRICT_OFFICER,
    Role.OPERATOR,
    Role.USER,
  )
  getChanges(@Query() query: EntityChangesQueryDto, @CurrentUser() currentUser: JwtAccessPayload) {
    return this.changeService.getChanges(query, currentUser);
  }

  /** Yozuv sahifasidagi «Tarix»: bitta saqlash — bitta blok, o'tkazma va zararlari bilan. */
  @Get('history')
  @Roles(
    Role.SUPER_ADMIN,
    Role.ADMIN,
    Role.BOSS,
    Role.STAFF,
    Role.INSPECTOR,
    Role.DISTRICT_OFFICER,
    Role.OPERATOR,
    Role.USER,
  )
  getHistory(@Query() query: RecordHistoryQueryDto, @CurrentUser() currentUser: JwtAccessPayload) {
    return this.historyService.getHistory(query, currentUser);
  }

  /** O'zgarishlarni Excel ga eksport (SUPER_ADMIN, ADMIN) — interceptor EXPORT_EXCEL sifatida audit qiladi. */
  @Get('changes/export/excel')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  exportChangesExcel(
    @Query() query: EntityChangesQueryDto,
    @CurrentUser() currentUser: JwtAccessPayload,
    @Res() res: Response,
  ) {
    return this.changeService.exportChangesToExcel(query, currentUser, res);
  }

  @Get('stats')
  getStats() {
    return this.auditService.getStats();
  }

  @Get('export/excel')
  exportExcel(@Query() query: AuditLogQuery, @Res() res: Response) {
    return this.auditService.exportLogsToExcel(query, res);
  }

  @Get('settings')
  getSettings() {
    return this.auditService.getSettings();
  }

  @Patch('settings')
  updateSettings(
    @Body() body: UpdateAuditSettingsDto,
    @CurrentUser() currentUser: JwtAccessPayload,
  ) {
    return this.auditService.updateSettings(body, currentUser);
  }

  @Post('cleanup')
  runCleanup(@CurrentUser() currentUser: JwtAccessPayload) {
    return this.auditService.runRetentionCleanup(currentUser);
  }

  @Get('traffic')
  getTrafficOverview() {
    return this.auditService.getTrafficOverview();
  }

  @Post('traffic/block-ip')
  blockIp(@Body() body: BlockIpDto, @CurrentUser() currentUser: JwtAccessPayload) {
    return this.auditService.blockIp(
      body.ip,
      body.reason || 'Super Admin tomonidan bloklandi',
      body.duration_hours || 24,
      currentUser,
    );
  }

  @Delete('traffic/block-ip/:ip')
  unblockIp(@Param('ip') ip: string, @CurrentUser() currentUser: JwtAccessPayload) {
    return this.auditService.unblockIp(ip, currentUser);
  }
}

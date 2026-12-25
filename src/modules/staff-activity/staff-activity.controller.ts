import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/enums/role.enum';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { toTashkentYmd } from '../../common/utils/tashkent-date.util';
import { RecordRefDto } from '../audit/dto/audit-changes.dto';
import { ActivityPingDto } from './dto/activity-ping.dto';
import {
  StaffExportDto,
  StaffPeriodDto,
  StaffResponsibilityQueryDto,
  StaffTimelineQueryDto,
} from './dto/staff-activity-query.dto';
import { type RecordViewer, RecordViewsService } from './record-views.service';
import { StaffActivityService } from './staff-activity.service';
import { StaffExportService } from './staff-export.service';
import { StaffOverviewService } from './staff-overview.service';
import { StaffResponsibilityService } from './staff-responsibility.service';
import { StaffTimelineService } from './staff-timeline.service';

const xlsx = (file: Buffer, name: string) =>
  new StreamableFile(file, {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    disposition: `attachment; filename="${name}_${toTashkentYmd(new Date())}.xlsx"`,
  });

@Controller('staff-activity')
@UseGuards(JwtAuthGuard, RolesGuard)
export class StaffActivityController {
  constructor(
    private readonly service: StaffActivityService,
    private readonly recordViews: RecordViewsService,
    private readonly overview: StaffOverviewService,
    private readonly timeline: StaffTimelineService,
    private readonly responsibility: StaffResponsibilityService,
    private readonly exporter: StaffExportService,
  ) {}

  /** Hodim oynada ishlayotganini bildiradi (daqiqasiga ko'pi bilan bir marta) */
  @Post('ping')
  @HttpCode(HttpStatus.NO_CONTENT)
  ping(@CurrentUser('sub') authId: string, @Body() dto: ActivityPingDto): Promise<void> {
    return this.service.ping(authId, dto.section);
  }

  /** Yozuvni kim ko'rgani — faqat rahbariyat uchun */
  @Get('record-views')
  @Roles(Role.SUPER_ADMIN, Role.BOSS)
  getRecordViews(@Query() query: RecordRefDto): Promise<RecordViewer[]> {
    return this.recordViews.getViewers(query.entity_type, query.entity_id);
  }

  /** Hamma hodimning davrdagi ishlari */
  @Get('overview')
  @Roles(Role.SUPER_ADMIN, Role.BOSS)
  getOverview(@Query() query: StaffPeriodDto) {
    return this.overview.getOverview(query);
  }

  /** Bitta hodim: ko'rsatkichlar, kunlar, soatlar va bo'limlar. `id` — auth.id */
  @Get('users/:id')
  @Roles(Role.SUPER_ADMIN, Role.BOSS)
  getUser(@Param('id', ParseUUIDPipe) id: string, @Query() query: StaffPeriodDto) {
    return this.overview.getUser(id, query);
  }

  @Get('users/:id/timeline')
  @Roles(Role.SUPER_ADMIN, Role.BOSS)
  getTimeline(@Param('id', ParseUUIDPipe) id: string, @Query() query: StaffTimelineQueryDto) {
    return this.timeline.getTimeline(id, query);
  }

  /** Mas'uliyatiga mos yozuvlar: ochgan, o'zgartirgan, tegmagan */
  @Get('users/:id/responsibility')
  @Roles(Role.SUPER_ADMIN, Role.BOSS)
  getResponsibility(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: StaffResponsibilityQueryDto,
  ) {
    return this.responsibility.getForUser(id, query);
  }

  /** Umumiy jadval Excel'da (POST — ekrandagi hodimlar ro'yxati manzilga sig'maydi) */
  @Post('export/excel')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.SUPER_ADMIN, Role.BOSS)
  async exportOverview(@Body() dto: StaffExportDto): Promise<StreamableFile> {
    return xlsx(await this.exporter.exportOverview(dto), 'hodimlar_faoliyati');
  }

  @Get('users/:id/export/excel')
  @Roles(Role.SUPER_ADMIN, Role.BOSS)
  async exportUser(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: StaffTimelineQueryDto,
  ): Promise<StreamableFile> {
    return xlsx(await this.exporter.exportUser(id, query), 'hodim_faoliyati');
  }
}

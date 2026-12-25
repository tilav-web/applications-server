import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/enums/role.enum';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { RecordRefDto } from '../audit/dto/audit-changes.dto';
import { ActivityPingDto } from './dto/activity-ping.dto';
import { type RecordViewer, RecordViewsService } from './record-views.service';
import { StaffActivityService } from './staff-activity.service';

@Controller('staff-activity')
@UseGuards(JwtAuthGuard, RolesGuard)
export class StaffActivityController {
  constructor(
    private readonly service: StaffActivityService,
    private readonly recordViews: RecordViewsService,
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
}

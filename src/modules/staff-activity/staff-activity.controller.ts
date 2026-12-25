import { Body, Controller, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { ActivityPingDto } from './dto/activity-ping.dto';
import { StaffActivityService } from './staff-activity.service';

@Controller('staff-activity')
@UseGuards(JwtAuthGuard)
export class StaffActivityController {
  constructor(private readonly service: StaffActivityService) {}

  /** Hodim oynada ishlayotganini bildiradi (daqiqasiga ko'pi bilan bir marta) */
  @Post('ping')
  @HttpCode(HttpStatus.NO_CONTENT)
  ping(@CurrentUser('sub') authId: string, @Body() dto: ActivityPingDto): Promise<void> {
    return this.service.ping(authId, dto.section);
  }
}

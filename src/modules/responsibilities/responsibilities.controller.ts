import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, UseGuards } from '@nestjs/common';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/enums/role.enum';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import {
  BulkResponsibilitiesDto,
  SaveMyResponsibilitiesDto,
  SaveResponsibilitiesDto,
} from './dto/responsibility.dto';
import { ResponsibilitiesService } from './responsibilities.service';

@Controller('responsibilities')
@UseGuards(JwtAuthGuard, RolesGuard)
export class ResponsibilitiesController {
  constructor(private readonly service: ResponsibilitiesService) {}

  @Get('me')
  getMine(@CurrentUser() user: JwtAccessPayload) {
    return this.service.getForAuth(user.sub);
  }

  @Put('me')
  saveMine(@CurrentUser() user: JwtAccessPayload, @Body() dto: SaveMyResponsibilitiesDto) {
    return this.service.saveMine(user.sub, dto.items, Boolean(dto.confirm_admin_override));
  }

  @Get('overview')
  @Roles(Role.SUPER_ADMIN)
  getOverview(@CurrentUser() user: JwtAccessPayload) {
    return this.service.getOverview(user);
  }

  @Post('bulk')
  @Roles(Role.SUPER_ADMIN)
  bulk(@CurrentUser() user: JwtAccessPayload, @Body() dto: BulkResponsibilitiesDto) {
    return this.service.bulk(user, dto);
  }

  @Get('users/:id')
  @Roles(Role.SUPER_ADMIN)
  getForUser(@CurrentUser() user: JwtAccessPayload, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.getForUser(user, id);
  }

  @Put('users/:id')
  @Roles(Role.SUPER_ADMIN)
  saveForUser(
    @CurrentUser() user: JwtAccessPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SaveResponsibilitiesDto,
  ) {
    return this.service.saveForUser(user, id, dto.items);
  }
}

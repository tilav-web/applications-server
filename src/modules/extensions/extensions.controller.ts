import { Body, Controller, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/enums/role.enum';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import {
  AdminCreateExtensionDto,
  AdminUpdateExtensionDto,
  UpdateMyExtensionDto,
} from './dto/extensions.dto';
import { ExtensionsService } from './extensions.service';

@Controller('extensions')
@UseGuards(JwtAuthGuard, RolesGuard)
export class ExtensionsController {
  constructor(private readonly extensionsService: ExtensionsService) {}

  @Get('my')
  getMyExtensions(@CurrentUser() user: JwtAccessPayload) {
    return this.extensionsService.getMyExtensions(user.sub, user.role);
  }

  @Patch('my/:code')
  updateMyExtension(
    @CurrentUser() user: JwtAccessPayload,
    @Param('code') code: string,
    @Body() dto: UpdateMyExtensionDto,
  ) {
    return this.extensionsService.updateMyExtension(user.sub, user.role, code, dto);
  }

  @Get('admin')
  @Roles(Role.SUPER_ADMIN)
  listAllForAdmin() {
    return this.extensionsService.listAllForAdmin();
  }

  @Post('admin')
  @Roles(Role.SUPER_ADMIN)
  adminCreateExtension(@Body() dto: AdminCreateExtensionDto) {
    return this.extensionsService.adminCreateExtension(dto);
  }

  @Patch('admin/:code')
  @Roles(Role.SUPER_ADMIN)
  adminUpdateExtension(@Param('code') code: string, @Body() dto: AdminUpdateExtensionDto) {
    return this.extensionsService.adminUpdateExtension(code, dto);
  }
}

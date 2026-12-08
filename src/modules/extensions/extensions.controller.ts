import { Body, Controller, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';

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
export class ExtensionsController {
  constructor(private readonly extensionsService: ExtensionsService) {}

  /**
   * Public read-only release metadata for desktop bridge auto-update checks (no user data/secrets).
   */
  @Get('public/:code/release')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  getPublicRelease(@Param('code') code: string) {
    return this.extensionsService.getPublicRelease(code);
  }

  @Get('my')
  @UseGuards(JwtAuthGuard, RolesGuard)
  getMyExtensions(@CurrentUser() user: JwtAccessPayload) {
    return this.extensionsService.getMyExtensions(user.sub, user.role);
  }

  @Patch('my/:code')
  @UseGuards(JwtAuthGuard, RolesGuard)
  updateMyExtension(
    @CurrentUser() user: JwtAccessPayload,
    @Param('code') code: string,
    @Body() dto: UpdateMyExtensionDto,
  ) {
    return this.extensionsService.updateMyExtension(user.sub, user.role, code, dto);
  }

  @Get('admin')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SUPER_ADMIN)
  listAllForAdmin() {
    return this.extensionsService.listAllForAdmin();
  }

  @Post('admin')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SUPER_ADMIN)
  adminCreateExtension(@Body() dto: AdminCreateExtensionDto) {
    return this.extensionsService.adminCreateExtension(dto);
  }

  @Patch('admin/:code')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SUPER_ADMIN)
  adminUpdateExtension(@Param('code') code: string, @Body() dto: AdminUpdateExtensionDto) {
    return this.extensionsService.adminUpdateExtension(code, dto);
  }
}

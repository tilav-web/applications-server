import { Body, Controller, Delete, Get, Put, Query, UseGuards } from '@nestjs/common';

import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/enums/role.enum';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { UpdateUiPreferencesDto } from './dto/update-ui-preferences.dto';
import { UiThemeService } from './ui-theme.service';

@Controller('auth/ui-theme')
@UseGuards(JwtAuthGuard, RolesGuard)
export class UiThemeController {
  constructor(private readonly uiTheme: UiThemeService) {}

  /** Barcha hodimlar o'qiydi — shaxsiy sozlama bo'lmasa shu qo'llanadi. */
  @Get('system')
  getSystemTheme() {
    return this.uiTheme.getSystemTheme();
  }

  /** `?apply_to_all=true` — barcha hodimlarning shaxsiy ko'rinishini tozalaydi. */
  @Put('system')
  @Roles(Role.SUPER_ADMIN)
  setSystemTheme(@Body() dto: UpdateUiPreferencesDto, @Query('apply_to_all') applyToAll?: string) {
    return this.uiTheme.setSystemTheme(dto, applyToAll === 'true');
  }

  @Delete('system')
  @Roles(Role.SUPER_ADMIN)
  clearSystemTheme() {
    return this.uiTheme.clearSystemTheme();
  }
}

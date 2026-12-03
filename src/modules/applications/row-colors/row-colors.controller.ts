import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';

import { Roles } from '../../../common/decorators/roles.decorator';
import { Role } from '../../../common/enums/role.enum';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { CreateRowColorItemDto, UpdateRowColorItemDto } from './dto/row-color.dto';
import { RowColorsService } from './row-colors.service';

@Controller('row-colors')
@UseGuards(JwtAuthGuard, RolesGuard)
export class RowColorsController {
  constructor(private readonly rowColorsService: RowColorsService) {}

  @Get()
  findAll(@Query('include_inactive') includeInactive?: string) {
    return this.rowColorsService.findAll(includeInactive === 'true');
  }

  @Post()
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.INSPECTOR, Role.STAFF)
  create(@Body() body: CreateRowColorItemDto) {
    return this.rowColorsService.create(body);
  }

  @Patch(':id')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.INSPECTOR, Role.STAFF)
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateRowColorItemDto) {
    return this.rowColorsService.update(id, body);
  }

  @Delete(':id')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.STAFF)
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.rowColorsService.remove(id);
  }
}

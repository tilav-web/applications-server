import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';

import { Roles } from '../../../common/decorators/roles.decorator';
import { Role } from '../../../common/enums/role.enum';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../../common/guards/roles.guard';
import {
  CreateApplicationSourceDto,
  UpdateApplicationSourceDto,
} from './dto/application-source.dto';
import { ApplicationSourcesService } from './sources.service';

@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('application-sources')
export class ApplicationSourcesController {
  constructor(private readonly sourcesService: ApplicationSourcesService) {}

  @Get()
  async getAll(@Query('includeInactive') includeInactive?: string) {
    return this.sourcesService.findAll(includeInactive === 'true');
  }

  @Post()
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.INSPECTOR, Role.STAFF)
  async create(@Body() body: CreateApplicationSourceDto) {
    return this.sourcesService.create(body);
  }

  @Put(':id')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.INSPECTOR, Role.STAFF)
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateApplicationSourceDto) {
    return this.sourcesService.update(id, body);
  }

  @Delete(':id')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.STAFF)
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.sourcesService.remove(id);
  }

  @Post('seed')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.STAFF)
  async seed() {
    await this.sourcesService.seedDefaults();
    return { success: true, message: 'Boshlang‘ich murojaat manbalari saqlandi' };
  }
}

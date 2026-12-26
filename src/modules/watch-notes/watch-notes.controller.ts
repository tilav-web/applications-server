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
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';

import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/enums/role.enum';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import type {
  AuthenticatedRequest,
  JwtAccessPayload,
} from '../../common/types/jwt-payload.interface';
import { ListWatchNotesQueryDto, SaveWatchNoteDto } from './dto/watch-note.dto';
import { WatchNotesService } from './watch-notes.service';

function requireUser(req: AuthenticatedRequest): JwtAccessPayload {
  if (!req.user) throw new UnauthorizedException('Tizimga kirish talab qilinadi');
  return req.user;
}

/** Eslatmalar: faqat viloyat darajasidagi hodimlar (tuman hodimlari ko'rmaydi). */
@Controller('watch-notes')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.BOSS, Role.STAFF, Role.INSPECTOR)
export class WatchNotesController {
  constructor(private readonly service: WatchNotesService) {}

  @Get()
  list(@Query() query: ListWatchNotesQueryDto, @Req() req: AuthenticatedRequest) {
    return this.service.list(query, requireUser(req));
  }

  @Get(':id')
  getOne(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthenticatedRequest) {
    return this.service.getOne(id, requireUser(req));
  }

  @Post()
  create(@Body() dto: SaveWatchNoteDto, @Req() req: AuthenticatedRequest) {
    return this.service.create(dto, requireUser(req));
  }

  @Put(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SaveWatchNoteDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.service.update(id, dto, requireUser(req));
  }

  @Delete(':id')
  remove(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthenticatedRequest) {
    return this.service.remove(id, requireUser(req));
  }
}

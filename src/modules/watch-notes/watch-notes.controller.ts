import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';

import { Roles } from '../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import type {
  AuthenticatedRequest,
  JwtAccessPayload,
} from '../../common/types/jwt-payload.interface';
import { CheckWatchQueryDto, DecideMatchesDto, RecordMatchesQueryDto } from './dto/watch-match.dto';
import { ListWatchNotesQueryDto, SaveWatchNoteDto } from './dto/watch-note.dto';
import { RECORD_MATCH_ROLES, WatchMatchService } from './watch-match.service';
import { WATCH_NOTE_ROLES } from './watch-note.types';
import { WatchNotesService } from './watch-notes.service';

function requireUser(req: AuthenticatedRequest): JwtAccessPayload {
  if (!req.user) throw new UnauthorizedException('Tizimga kirish talab qilinadi');
  return req.user;
}

/** Eslatmalar: faqat viloyat darajasidagi hodimlar (tuman hodimlari ko'rmaydi). */
@Controller('watch-notes')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(...WATCH_NOTE_ROLES)
export class WatchNotesController {
  constructor(
    private readonly service: WatchNotesService,
    private readonly matches: WatchMatchService,
  ) {}

  @Get()
  list(@Query() query: ListWatchNotesQueryDto, @Req() req: AuthenticatedRequest) {
    return this.service.list(query, requireUser(req));
  }

  @Get('check')
  check(@Query() { type, value }: CheckWatchQueryDto) {
    return this.matches.check(type, value);
  }

  @Get('matches')
  @Roles(...RECORD_MATCH_ROLES)
  forRecord(@Query() q: RecordMatchesQueryDto, @Req() req: AuthenticatedRequest) {
    return this.matches.forRecord(q.kind, q.record_id, requireUser(req));
  }

  @Patch(':id/matches')
  @Roles(...RECORD_MATCH_ROLES)
  decide(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DecideMatchesDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.matches.decide(id, dto.ids, dto.status, requireUser(req));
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

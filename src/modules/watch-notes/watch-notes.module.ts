import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AuthModule } from '../auth/auth.module';
import { User } from '../users/user.entity';
import { WatchMatch } from './entities/watch-match.entity';
import { WatchNote } from './entities/watch-note.entity';
import { WatchNoteItem } from './entities/watch-note-item.entity';
import { WatchObject } from './entities/watch-object.entity';
import { WatchMatchInterceptor } from './watch-match.interceptor';
import { WatchMatchService } from './watch-match.service';
import { WatchNotesController } from './watch-notes.controller';
import { WatchNotesService } from './watch-notes.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([WatchNote, WatchNoteItem, WatchObject, WatchMatch, User]),
    AuthModule,
  ],
  controllers: [WatchNotesController],
  providers: [
    WatchNotesService,
    WatchMatchService,
    { provide: APP_INTERCEPTOR, useClass: WatchMatchInterceptor },
  ],
})
export class WatchNotesModule {}

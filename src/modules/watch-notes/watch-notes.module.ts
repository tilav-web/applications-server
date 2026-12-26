import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AuthModule } from '../auth/auth.module';
import { User } from '../users/user.entity';
import { WatchNote } from './entities/watch-note.entity';
import { WatchNoteItem } from './entities/watch-note-item.entity';
import { WatchObject } from './entities/watch-object.entity';
import { WatchNotesController } from './watch-notes.controller';
import { WatchNotesService } from './watch-notes.service';

@Module({
  imports: [TypeOrmModule.forFeature([WatchNote, WatchNoteItem, WatchObject, User]), AuthModule],
  controllers: [WatchNotesController],
  providers: [WatchNotesService],
})
export class WatchNotesModule {}

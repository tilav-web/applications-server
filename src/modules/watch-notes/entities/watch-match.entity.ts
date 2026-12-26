import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

import { BaseEntity } from '../../../common/database/base.entity';
import type { ResponsibilityEntityType } from '../../responsibilities/responsibility.types';
import { User } from '../../users/user.entity';
import type { WatchMatchStatus } from '../watch-note.types';
import { WatchNote } from './watch-note.entity';
import { WatchObject } from './watch-object.entity';

/** Eslatmadagi iz bizning yozuvda uchradi. Har juftlik bitta qator: xabar ham bir marta boradi. */
@Entity('watch_matches')
@Index('UQ_watch_matches_pair', ['note_id', 'object_id', 'record_kind', 'record_id'], {
  unique: true,
})
@Index('IDX_watch_matches_record', ['record_kind', 'record_id'])
export class WatchMatch extends BaseEntity {
  @Column({ name: 'note_id', type: 'uuid' })
  note_id: string;

  @ManyToOne(() => WatchNote, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'note_id' })
  note?: WatchNote;

  @Column({ name: 'object_id', type: 'uuid' })
  object_id: string;

  @ManyToOne(() => WatchObject, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'object_id' })
  object?: WatchObject;

  @Column({ name: 'record_kind', type: 'varchar', length: 20 })
  record_kind: ResponsibilityEntityType;

  @Column({ name: 'record_id', type: 'uuid' })
  record_id: string;

  @Column({ name: 'status', type: 'varchar', length: 20, default: 'NEW' })
  status: WatchMatchStatus;

  @Column({ name: 'decided_by_id', type: 'uuid', nullable: true })
  decided_by_id: string | null;

  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'decided_by_id' })
  decided_by?: User | null;

  @Column({ name: 'decided_at', type: 'timestamp with time zone', nullable: true })
  decided_at: Date | null;
}

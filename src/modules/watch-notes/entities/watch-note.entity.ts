import { Column, DeleteDateColumn, Entity, Index, JoinColumn, ManyToOne, OneToMany } from 'typeorm';

import { BaseEntity } from '../../../common/database/base.entity';
import { Region } from '../../applications/regions/region.entity';
import { User } from '../../users/user.entity';
import type { WatchNoteItem } from './watch-note-item.entity';

/** Hodim eslatmasi: shubhali iz(lar) va nega saqlangani. */
@Entity('watch_notes')
@Index('IDX_watch_notes_created_at', ['created_at'])
@Index('IDX_watch_notes_created_by_id', ['created_by_id'])
export class WatchNote extends BaseEntity {
  @Column({ name: 'reason', type: 'text' })
  reason: string;

  /** Qayerda ro'yxatga olingan */
  @Column({ name: 'region_id', type: 'uuid', nullable: true })
  region_id: string | null;

  @ManyToOne(() => Region, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'region_id' })
  region?: Region | null;

  @Column({ name: 'case_number', type: 'varchar', length: 100, nullable: true })
  case_number: string | null;

  @Column({ name: 'created_by_id', type: 'uuid', nullable: true })
  created_by_id: string | null;

  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'created_by_id' })
  created_by?: User | null;

  @OneToMany('WatchNoteItem', 'note')
  items?: WatchNoteItem[];

  @DeleteDateColumn({ name: 'deleted_at', type: 'timestamp with time zone', nullable: true })
  deleted_at: Date | null;
}

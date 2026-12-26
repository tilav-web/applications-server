import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

import { BaseEntity } from '../../../common/database/base.entity';
import { nullableNumericTransformer } from '../../../common/database/numeric.transformer';
import type { WatchRelation, WatchRole } from '../watch-note.types';
import { WatchNote } from './watch-note.entity';
import { WatchObject } from './watch-object.entity';

/** Eslatma ichidagi bitta tugun: iz yoki shaxs. `parent_id` bo'sh bo'lgani — asosiy iz. */
@Entity('watch_note_items')
@Index('IDX_watch_note_items_note_id', ['note_id'])
@Index('IDX_watch_note_items_object_id', ['object_id'])
export class WatchNoteItem extends BaseEntity {
  @Column({ name: 'note_id', type: 'uuid' })
  note_id: string;

  @ManyToOne(() => WatchNote, (n) => n.items, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'note_id' })
  note?: WatchNote;

  @Column({ name: 'parent_id', type: 'uuid', nullable: true })
  parent_id: string | null;

  @ManyToOne(() => WatchNoteItem, { onDelete: 'CASCADE', nullable: true })
  @JoinColumn({ name: 'parent_id' })
  parent?: WatchNoteItem | null;

  @Column({ name: 'type', type: 'varchar', length: 60 })
  type: string;

  /** Matnli turlarda (shaxs, izoh) bo'sh */
  @Column({ name: 'object_id', type: 'uuid', nullable: true })
  object_id: string | null;

  @ManyToOne(() => WatchObject, { onDelete: 'RESTRICT', nullable: true })
  @JoinColumn({ name: 'object_id' })
  object?: WatchObject | null;

  /** Hodim yozgan ko'rinishda */
  @Column({ name: 'value', type: 'text' })
  value: string;

  @Column({ name: 'role', type: 'varchar', length: 20, nullable: true })
  role: WatchRole | null;

  @Column({ name: 'relation', type: 'varchar', length: 20, default: 'LINK' })
  relation: WatchRelation;

  @Column({
    name: 'amount',
    type: 'numeric',
    precision: 18,
    scale: 2,
    nullable: true,
    transformer: nullableNumericTransformer,
  })
  amount: number | null;

  @Column({ name: 'currency', type: 'varchar', length: 10, nullable: true })
  currency: string | null;

  @Column({ name: 'transferred_on', type: 'date', nullable: true })
  transferred_on: string | null;

  @Column({ name: 'position', type: 'int', default: 0 })
  position: number;
}

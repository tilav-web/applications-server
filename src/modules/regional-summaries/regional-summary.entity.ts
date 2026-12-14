import { Column, DeleteDateColumn, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

import { BaseEntity } from '../../common/database/base.entity';
import { numericTransformer } from '../../common/database/numeric.transformer';
import { User } from '../users/user.entity';

@Entity('regional_summaries')
@Index('IDX_regional_summaries_created_by_id', ['created_by_id'])
@Index('IDX_regional_summaries_summary_date', ['summary_date'])
@Index('IDX_regional_summaries_deleted_at', ['deleted_at'])
export class RegionalSummary extends BaseEntity {
  @Column({ name: 'title', type: 'varchar', length: 255 })
  title: string;

  /** Svodka sanasi (YYYY-MM-DD, Toshkent sanasi) */
  @Column({ name: 'summary_date', type: 'date' })
  summary_date: string;

  @Column({ name: 'current_version', type: 'int', default: 1 })
  current_version: number;

  @Column({ name: 'file_name', type: 'varchar', length: 255 })
  file_name: string;

  @Column({ name: 'size', type: 'bigint', default: 0, transformer: numericTransformer })
  size: number;

  /** ONLYOFFICE hujjat kaliti (har yopilgan tahrir sessiyasidan keyin almashadi) */
  @Column({ name: 'doc_key', type: 'varchar', length: 100, nullable: true })
  doc_key: string | null;

  @Column({ name: 'created_by_id', type: 'uuid', nullable: true })
  created_by_id: string | null;

  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'created_by_id' })
  created_by: User | null;

  @DeleteDateColumn({ name: 'deleted_at', type: 'timestamp with time zone', nullable: true })
  deleted_at: Date | null;
}

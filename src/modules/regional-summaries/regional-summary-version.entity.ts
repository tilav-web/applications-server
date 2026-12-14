import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';

import { numericTransformer } from '../../common/database/numeric.transformer';
import { User } from '../users/user.entity';
import { RegionalSummary } from './regional-summary.entity';

export type RegionalSummaryVersionSource = 'upload' | 'onlyoffice';

@Entity('regional_summary_versions')
@Unique('UQ_regional_summary_versions_summary_version', ['summary_id', 'version'])
@Index('IDX_regional_summary_versions_summary_id', ['summary_id'])
export class RegionalSummaryVersion {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'summary_id', type: 'uuid' })
  summary_id: string;

  @ManyToOne(() => RegionalSummary, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'summary_id' })
  summary: RegionalSummary;

  @Column({ name: 'version', type: 'int' })
  version: number;

  @Column({ name: 'file_key', type: 'varchar', length: 500 })
  file_key: string;

  @Column({ name: 'size', type: 'bigint', default: 0, transformer: numericTransformer })
  size: number;

  /** SHA-256 of the file bytes; used to skip identical consecutive OnlyOffice saves. */
  @Column({ name: 'content_sha256', type: 'varchar', length: 64, nullable: true })
  content_sha256: string | null;

  @Column({ name: 'source', type: 'varchar', length: 16 })
  source: RegionalSummaryVersionSource;

  @Column({ name: 'edited_by_id', type: 'uuid', nullable: true })
  edited_by_id: string | null;

  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'edited_by_id' })
  edited_by: User | null;

  @CreateDateColumn({
    name: 'created_at',
    type: 'timestamp with time zone',
    default: () => 'CURRENT_TIMESTAMP',
  })
  created_at: Date;
}

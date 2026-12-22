import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

import { BaseEntity } from '../../../../common/database/base.entity';
import { User } from '../../../users/user.entity';

export type FlowImportSourceKind = 'xlsx' | 'pdf';
export type FlowImportMode = 'APPLICATION' | 'CASE' | 'FREE';
export type FlowImportStatus = 'COMMITTED' | 'ROLLED_BACK';

/** Moliyaviy oqimni fayldan yuklashning bitta partiyasi (commit qilingan import). */
@Entity('flow_import_batches')
@Index('IDX_flow_import_batches_created_at', ['created_at'])
export class FlowImportBatch extends BaseEntity {
  @Column({ name: 'file_name', type: 'varchar', length: 255 })
  file_name: string;

  @Column({ name: 'file_sha256', type: 'varchar', length: 64 })
  file_sha256: string;

  @Column({ name: 'minio_key', type: 'varchar', length: 500, nullable: true })
  minio_key: string | null;

  @Column({ name: 'source_kind', type: 'varchar', length: 10 })
  source_kind: FlowImportSourceKind;

  @Column({ name: 'mode', type: 'varchar', length: 20 })
  mode: FlowImportMode;

  @Column({ name: 'application_id', type: 'uuid', nullable: true })
  application_id: string | null;

  @Column({ name: 'criminal_case_id', type: 'uuid', nullable: true })
  criminal_case_id: string | null;

  @Column({ name: 'status', type: 'varchar', length: 20, default: 'COMMITTED' })
  status: FlowImportStatus;

  @Column({ name: 'stats', type: 'jsonb', nullable: true })
  stats: Record<string, unknown> | null;

  /** Hodim qarorlari va tuzatishlari (asl qiymat → yangi qiymat) — audit uchun */
  @Column({ name: 'decisions', type: 'jsonb', nullable: true })
  decisions: Record<string, unknown> | null;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  created_by: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'created_by' })
  creator: User | null;

  @Column({ name: 'rolled_back_by', type: 'uuid', nullable: true })
  rolled_back_by: string | null;

  @Column({ name: 'rolled_back_at', type: 'timestamp with time zone', nullable: true })
  rolled_back_at: Date | null;
}

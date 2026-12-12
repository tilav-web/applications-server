import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

import type { AuditSource } from './audit-context';

export type EntityChangeAction = 'CREATE' | 'UPDATE' | 'DELETE' | 'SOFT_DELETE' | 'RESTORE';

export type EntityChangeMap = Record<string, { old: unknown; new: unknown }>;

/**
 * Yozuvlar darajasidagi o'zgarishlar tarixi: kim, qachon, qaysi maydonni nimadan nimaga o'zgartirdi.
 * Faqat INSERT qilinadi (DB trigger UPDATE ni taqiqlaydi, 365 kundan yangi qatorlarni o'chirishni ham).
 */
@Entity('entity_change_logs')
@Index('IDX_entity_change_logs_entity', ['entity_type', 'entity_id', 'created_at'])
@Index('IDX_entity_change_logs_request', ['request_id'])
@Index('IDX_entity_change_logs_user_created', ['user_id', 'created_at'])
@Index('IDX_entity_change_logs_created_at', ['created_at'])
export class EntityChangeLog {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @CreateDateColumn({ type: 'timestamp with time zone' })
  created_at!: Date;

  @Column({ type: 'varchar', length: 64 })
  entity_type!: string;

  @Column({ type: 'varchar', length: 128 })
  entity_id!: string;

  @Column({ type: 'varchar', length: 16 })
  action!: EntityChangeAction;

  @Column({ type: 'jsonb', nullable: true })
  changes!: EntityChangeMap | null;

  @Column({ type: 'varchar', length: 64, nullable: true })
  user_id!: string | null;

  @Column({ type: 'varchar', length: 128, nullable: true })
  username!: string | null;

  @Column({ type: 'varchar', length: 64, nullable: true })
  role!: string | null;

  @Column({ type: 'varchar', length: 64, nullable: true })
  request_id!: string | null;

  @Column({ type: 'varchar', length: 16, default: 'HTTP' })
  source!: AuditSource;

  @Column({ type: 'varchar', length: 512, nullable: true })
  summary!: string | null;
}

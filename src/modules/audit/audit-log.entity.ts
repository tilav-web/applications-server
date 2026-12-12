import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

export type AuditSeverity = 'INFO' | 'WARNING' | 'CRITICAL';

@Entity('audit_logs')
@Index('IDX_audit_logs_created_at', ['created_at'])
@Index('IDX_audit_logs_user_created', ['user_id', 'created_at'])
@Index('IDX_audit_logs_action', ['action'])
@Index('IDX_audit_logs_entity_type', ['entity_type'])
@Index('IDX_audit_logs_severity', ['severity'])
@Index('IDX_audit_logs_request_id', ['request_id'])
@Index('IDX_audit_logs_entity', ['entity_type', 'entity_id'])
export class AuditLog {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 64, nullable: true })
  user_id!: string | null;

  @Column({ type: 'varchar', length: 128, nullable: true })
  username!: string | null;

  @Column({ type: 'varchar', length: 64, nullable: true })
  role!: string | null;

  @Column({ type: 'varchar', length: 64, default: 'API_REQUEST' })
  action!: string;

  @Column({ type: 'varchar', length: 64, nullable: true })
  entity_type!: string | null;

  @Column({ type: 'varchar', length: 128, nullable: true })
  entity_id!: string | null;

  @Column({ type: 'varchar', length: 512, nullable: true })
  summary!: string | null;

  @Column({ type: 'jsonb', nullable: true })
  details!: Record<string, unknown> | null;

  @Column({ type: 'varchar', length: 16 })
  method!: string;

  @Column({ type: 'varchar', length: 512 })
  path!: string;

  @Column({ type: 'varchar', length: 64, nullable: true })
  ip!: string | null;

  @Column({ type: 'varchar', length: 256, nullable: true })
  user_agent!: string | null;

  @Column({ type: 'int', default: 200 })
  status_code!: number;

  @Column({ type: 'boolean', default: true })
  is_success!: boolean;

  @Column({ type: 'varchar', length: 16, default: 'INFO' })
  severity!: AuditSeverity;

  @Column({ type: 'int', default: 0 })
  duration_ms!: number;

  /** Bir HTTP so'rov / fon ish bilan bog'langan entity_change_logs qatorlarini topish uchun */
  @Column({ type: 'varchar', length: 64, nullable: true })
  request_id!: string | null;

  @Column({ type: 'varchar', length: 16, default: 'HTTP' })
  source!: string;

  @CreateDateColumn({ type: 'timestamp with time zone' })
  created_at!: Date;
}

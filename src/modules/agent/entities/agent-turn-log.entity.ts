import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';

import { User } from '../../users/user.entity';

export interface AgentTurnKpi {
  label: string;
  value: string;
}

/**
 * Audit log of every task an employee gave the local AI agent and the agent's answer.
 * Stores FULL text (no masking); readable by SUPER_ADMIN only; auto-deleted after 90 days.
 */
@Entity('agent_turn_logs')
export class AgentTurnLog {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @CreateDateColumn({ type: 'timestamptz' })
  @Index('IDX_agent_turn_logs_created_at')
  created_at!: Date;

  @Column({ type: 'uuid', nullable: true })
  @Index('IDX_agent_turn_logs_user_id')
  user_id!: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'user_id' })
  user?: User | null;

  @Column({ type: 'varchar', length: 32 })
  user_role!: string;

  @Column({ type: 'text' })
  question!: string;

  @Column({ type: 'text', nullable: true })
  routed_question!: string | null;

  @Column({ type: 'varchar', length: 32 })
  action!: string;

  @Column({ type: 'varchar', length: 80, nullable: true })
  @Index('IDX_agent_turn_logs_tool_id')
  tool_id!: string | null;

  @Column({ type: 'jsonb', nullable: true })
  params!: Record<string, unknown> | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  current_route!: string | null;

  @Column({ type: 'boolean', default: true })
  ok!: boolean;

  @Column({ type: 'text', nullable: true })
  error!: string | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  topic!: string | null;

  @Column({ type: 'text', nullable: true })
  summary!: string | null;

  @Column({ type: 'jsonb', nullable: true })
  kpis!: AgentTurnKpi[] | null;

  @Column({ type: 'jsonb', nullable: true })
  highlights!: string[] | null;

  @Column({ type: 'int', nullable: true })
  latency_ms!: number | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  agent_version!: string | null;

  @Column({ type: 'varchar', length: 16, nullable: true })
  source!: string | null;
}

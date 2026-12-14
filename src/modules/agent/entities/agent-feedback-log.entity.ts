import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export type AgentFeedbackRating = 'up' | 'down';
export type AgentFeedbackReviewStatus = 'auto_gold' | 'pending' | 'approved' | 'rejected';

@Entity('agent_feedback_logs')
@Index('IDX_agent_feedback_logs_review_status', ['review_status', 'created_at'])
export class AgentFeedbackLog {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @CreateDateColumn({ type: 'timestamptz' })
  @Index('IDX_agent_feedback_logs_created_at')
  created_at!: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updated_at!: Date;

  /** Strictly PII-masked employee command text (<CARD>, <PHONE>, <PINFL>, <IP>, etc.). */
  @Column({ type: 'varchar', length: 300 })
  masked_query!: string;

  /** SHA-256 of normalized masked_query + target tool for clean deduplication. */
  @Column({ type: 'varchar', length: 64 })
  @Index('IDX_agent_feedback_logs_query_hash')
  query_hash!: string;

  @Column({ type: 'varchar', length: 80 })
  routed_tool_id!: string;

  @Column({ type: 'varchar', length: 24, default: 'llm' })
  routing_mode!: string;

  @Column({ type: 'real', nullable: true })
  confidence!: number | null;

  @Column({ type: 'int', nullable: true })
  latency_ms!: number | null;

  @Column({ type: 'varchar', length: 8 })
  rating!: AgentFeedbackRating;

  @Column({ type: 'varchar', length: 80, nullable: true })
  corrected_tool_id!: string | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  masked_user_note!: string | null;

  @Column({ type: 'varchar', length: 20, default: 'pending' })
  review_status!: AgentFeedbackReviewStatus;

  @Column({ type: 'varchar', length: 32, default: 'STAFF' })
  user_role!: string;

  @Column({ type: 'varchar', length: 64, nullable: true })
  reviewed_by!: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  reviewed_at!: Date | null;

  /** Page route the command was issued from (UUIDs allowed — not PII). */
  @Column({ type: 'varchar', length: 200, nullable: true })
  current_route!: string | null;

  /** Tool ids the router model was offered (rebuilds the real model input). */
  @Column({ type: 'jsonb', nullable: true })
  candidate_tool_ids!: string[] | null;

  @Column({ type: 'varchar', length: 16, nullable: true })
  lang!: string | null;

  @Column({ type: 'varchar', length: 32, nullable: true })
  prompt_version!: string | null;

  /** Parameters the model chose (district_name, topic, period, ...), PII-masked strings. */
  @Column({ type: 'jsonb', nullable: true })
  routed_params!: Record<string, string | number | boolean | null> | null;
}

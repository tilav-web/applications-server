import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateAgentFeedbackLogsTable1767600000000 implements MigrationInterface {
  name = 'CreateAgentFeedbackLogsTable1767600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_feedback_logs" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "masked_query" character varying(300) NOT NULL,
        "query_hash" character varying(64) NOT NULL,
        "routed_tool_id" character varying(80) NOT NULL,
        "routing_mode" character varying(24) NOT NULL DEFAULT 'llm',
        "confidence" real,
        "latency_ms" integer,
        "rating" character varying(8) NOT NULL,
        "corrected_tool_id" character varying(80),
        "masked_user_note" character varying(300),
        "review_status" character varying(20) NOT NULL DEFAULT 'pending',
        "user_role" character varying(32) NOT NULL DEFAULT 'STAFF',
        "reviewed_by" character varying(64),
        "reviewed_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "PK_agent_feedback_logs_id" PRIMARY KEY ("id")
      );
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_agent_feedback_logs_review_status"
      ON "agent_feedback_logs" ("review_status", "created_at" DESC);
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_agent_feedback_logs_query_hash"
      ON "agent_feedback_logs" ("query_hash");
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_agent_feedback_logs_created_at"
      ON "agent_feedback_logs" ("created_at");
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_agent_feedback_logs_created_at";`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_agent_feedback_logs_query_hash";`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_agent_feedback_logs_review_status";`);
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_feedback_logs";`);
  }
}

import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddRouterContextToAgentFeedbackLogs1768500000000 implements MigrationInterface {
  name = 'AddRouterContextToAgentFeedbackLogs1768500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "agent_feedback_logs"
        ADD COLUMN IF NOT EXISTS "current_route" character varying(200),
        ADD COLUMN IF NOT EXISTS "candidate_tool_ids" jsonb,
        ADD COLUMN IF NOT EXISTS "lang" character varying(16),
        ADD COLUMN IF NOT EXISTS "prompt_version" character varying(32),
        ADD COLUMN IF NOT EXISTS "routed_params" jsonb;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "agent_feedback_logs"
        DROP COLUMN IF EXISTS "routed_params",
        DROP COLUMN IF EXISTS "prompt_version",
        DROP COLUMN IF EXISTS "lang",
        DROP COLUMN IF EXISTS "candidate_tool_ids",
        DROP COLUMN IF EXISTS "current_route";
    `);
  }
}

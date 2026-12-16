import { MigrationInterface, QueryRunner } from 'typeorm';

/** AI agent topshiriqlari va javoblari audit jurnali (faqat SUPER_ADMIN o'qiydi, 90 kun saqlanadi). */
export class CreateAgentTurnLogsTable1768800000000 implements MigrationInterface {
  name = 'CreateAgentTurnLogsTable1768800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_turn_logs" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "user_id" uuid,
        "user_role" character varying(32) NOT NULL,
        "question" text NOT NULL,
        "routed_question" text,
        "action" character varying(32) NOT NULL,
        "tool_id" character varying(80),
        "params" jsonb,
        "current_route" character varying(300),
        "ok" boolean NOT NULL DEFAULT true,
        "error" text,
        "topic" character varying(300),
        "summary" text,
        "kpis" jsonb,
        "highlights" jsonb,
        "latency_ms" integer,
        "agent_version" character varying(20),
        "source" character varying(16),
        CONSTRAINT "PK_agent_turn_logs_id" PRIMARY KEY ("id"),
        CONSTRAINT "FK_agent_turn_logs_user_id" FOREIGN KEY ("user_id")
          REFERENCES "users"("id") ON DELETE SET NULL
      );
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_agent_turn_logs_created_at" ON "agent_turn_logs" ("created_at" DESC);`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_agent_turn_logs_user_id" ON "agent_turn_logs" ("user_id");`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_agent_turn_logs_tool_id" ON "agent_turn_logs" ("tool_id");`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_agent_turn_logs_tool_id";`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_agent_turn_logs_user_id";`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_agent_turn_logs_created_at";`);
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_turn_logs";`);
  }
}

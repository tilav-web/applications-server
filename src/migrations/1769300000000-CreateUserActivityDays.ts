import { MigrationInterface, QueryRunner } from 'typeorm';

/** Hodimning kunlik faol vaqti (Toshkent kuni): har kun uchun bitta qator. */
export class CreateUserActivityDays1769300000000 implements MigrationInterface {
  name = 'CreateUserActivityDays1769300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "user_activity_days" (
        "user_id" uuid NOT NULL,
        "day" date NOT NULL,
        "first_active_at" TIMESTAMP WITH TIME ZONE NOT NULL,
        "last_active_at" TIMESTAMP WITH TIME ZONE NOT NULL,
        "active_minutes" integer NOT NULL DEFAULT 1,
        "sections" jsonb NOT NULL DEFAULT '{}',
        "hours" jsonb NOT NULL DEFAULT '{}',
        CONSTRAINT "PK_user_activity_days" PRIMARY KEY ("user_id", "day"),
        CONSTRAINT "FK_user_activity_days_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE
      );
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_user_activity_days_day" ON "user_activity_days" ("day")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "user_activity_days"`);
  }
}

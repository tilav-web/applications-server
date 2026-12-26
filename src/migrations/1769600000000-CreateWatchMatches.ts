import { MigrationInterface, QueryRunner } from 'typeorm';

/** Eslatmadagi iz viloyat bazasidagi yozuvda uchragani va hodim qarori */
export class CreateWatchMatches1769600000000 implements MigrationInterface {
  name = 'CreateWatchMatches1769600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "watch_matches" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "note_id" uuid NOT NULL,
        "object_id" uuid NOT NULL,
        "record_kind" character varying(20) NOT NULL,
        "record_id" uuid NOT NULL,
        "status" character varying(20) NOT NULL DEFAULT 'NEW',
        "decided_by_id" uuid,
        "decided_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "PK_watch_matches" PRIMARY KEY ("id"),
        CONSTRAINT "FK_watch_matches_note" FOREIGN KEY ("note_id") REFERENCES "watch_notes"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_watch_matches_object" FOREIGN KEY ("object_id") REFERENCES "watch_objects"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_watch_matches_decided_by" FOREIGN KEY ("decided_by_id") REFERENCES "users"("id") ON DELETE SET NULL,
        CONSTRAINT "CHK_watch_matches_kind" CHECK ("record_kind" IN ('APPLICATION', 'CRIMINAL_CASE', 'DETECTED_CRIME')),
        CONSTRAINT "CHK_watch_matches_status" CHECK ("status" IN ('NEW', 'CONFIRMED', 'REJECTED'))
      )`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_watch_matches_pair" ON "watch_matches" ("note_id", "object_id", "record_kind", "record_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_watch_matches_record" ON "watch_matches" ("record_kind", "record_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "watch_matches"`);
  }
}

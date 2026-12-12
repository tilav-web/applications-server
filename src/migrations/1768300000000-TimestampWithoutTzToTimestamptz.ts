import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Entity'larda `timestamp with time zone` deb e'lon qilingan, lekin bazada
 * `timestamp without time zone` bo'lib qolgan ustunlarni tuzatadi.
 *
 * Sabab: server konteyneri TZ=Asia/Tashkent bo'lgach, node-postgres TZ'siz
 * qiymatni mahalliy vaqt deb o'qiydi va audit jurnali vaqti 5 soat oldin ko'rinadi.
 * Qiymatlar Postgres `now()` (sessiya TZ = UTC) bilan yozilgan, shuning uchun UTC deb talqin qilinadi.
 */
const COLUMNS: Array<[string, string]> = [
  ['audit_logs', 'created_at'],
  ['regions', 'created_at'],
  ['regions', 'updated_at'],
];

export class TimestampWithoutTzToTimestamptz1768300000000 implements MigrationInterface {
  name = 'TimestampWithoutTzToTimestamptz1768300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const [table, column] of COLUMNS) {
      await queryRunner.query(`
        DO $$
        BEGIN
          IF EXISTS (
            SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = '${table}'
               AND column_name = '${column}' AND data_type = 'timestamp without time zone'
          ) THEN
            ALTER TABLE "${table}"
              ALTER COLUMN "${column}" TYPE timestamp with time zone
              USING "${column}" AT TIME ZONE 'UTC';
          END IF;
        END $$;
      `);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const [table, column] of COLUMNS) {
      await queryRunner.query(`
        ALTER TABLE "${table}"
          ALTER COLUMN "${column}" TYPE timestamp without time zone
          USING "${column}" AT TIME ZONE 'UTC'
      `);
    }
  }
}

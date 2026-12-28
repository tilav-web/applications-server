import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * `applications.damage_status` — zarar yo'qligi yoki summasi noma'lumligi belgisi.
 * `luhn_is_valid()` — "sifat muammosi: noto'g'ri karta raqami" filtri uchun.
 */
export class AddApplicationDamageStatusAndLuhn1769800000000 implements MigrationInterface {
  name = 'AddApplicationDamageStatusAndLuhn1769800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "applications" ADD COLUMN IF NOT EXISTS "damage_status" character varying(20)`,
    );
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION luhn_is_valid(value text) RETURNS boolean
      LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
        SELECT CASE WHEN value ~ '^[0-9]+$' THEN (
          SELECT SUM(
            CASE
              WHEN i % 2 = 1 THEN d
              WHEN d > 4 THEN d * 2 - 9
              ELSE d * 2
            END
          ) % 10 = 0
          FROM (
            SELECT i, substr(reverse(value), i, 1)::int AS d
            FROM generate_series(1, length(value)) AS i
          ) AS digits
        ) ELSE false END
      $$
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP FUNCTION IF EXISTS luhn_is_valid(text)`);
    await queryRunner.query(`ALTER TABLE "applications" DROP COLUMN IF EXISTS "damage_status"`);
  }
}

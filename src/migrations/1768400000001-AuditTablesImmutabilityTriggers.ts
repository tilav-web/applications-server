import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * audit_logs va entity_change_logs yaxlitligi:
 *  - UPDATE butunlay taqiqlanadi;
 *  - DELETE faqat 365 kundan eski qatorlar uchun ruxsat etiladi (retention tozalash).
 */
export class AuditTablesImmutabilityTriggers1768400000001 implements MigrationInterface {
  name = 'AuditTablesImmutabilityTriggers1768400000001';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION audit_tables_guard() RETURNS trigger AS $fn$
      BEGIN
        IF TG_OP = 'UPDATE' THEN
          RAISE EXCEPTION 'Audit jadvalidagi (%) yozuvni o''zgartirish taqiqlangan', TG_TABLE_NAME
            USING ERRCODE = '42501';
        END IF;
        IF TG_OP = 'DELETE' THEN
          IF OLD.created_at > now() - interval '365 days' THEN
            RAISE EXCEPTION 'Audit jadvalidagi (%) 365 kundan yangi yozuvni o''chirish taqiqlangan', TG_TABLE_NAME
              USING ERRCODE = '42501';
          END IF;
          RETURN OLD;
        END IF;
        RETURN NULL;
      END;
      $fn$ LANGUAGE plpgsql
    `);

    for (const table of ['audit_logs', 'entity_change_logs']) {
      await queryRunner.query(`DROP TRIGGER IF EXISTS "trg_${table}_guard" ON "${table}"`);
      await queryRunner.query(`
        CREATE TRIGGER "trg_${table}_guard"
        BEFORE UPDATE OR DELETE ON "${table}"
        FOR EACH ROW EXECUTE FUNCTION audit_tables_guard()
      `);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const table of ['audit_logs', 'entity_change_logs']) {
      await queryRunner.query(`DROP TRIGGER IF EXISTS "trg_${table}_guard" ON "${table}"`);
    }
    await queryRunner.query(`DROP FUNCTION IF EXISTS audit_tables_guard()`);
  }
}

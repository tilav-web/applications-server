import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateApplicationRowColorsTable1766200000000 implements MigrationInterface {
  name = 'CreateApplicationRowColorsTable1766200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "application_row_colors" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "code" character varying(40) NOT NULL,
        "name" character varying(120) NOT NULL,
        "meaning" character varying(255) NOT NULL,
        "hex_color" character varying(20) NOT NULL DEFAULT '#F59E0B',
        "sort_order" integer NOT NULL DEFAULT 0,
        "is_active" boolean NOT NULL DEFAULT true,
        CONSTRAINT "PK_application_row_colors" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_application_row_colors_code" UNIQUE ("code")
      )
    `);

    await queryRunner.query(`
      ALTER TABLE "applications"
      ALTER COLUMN "row_color" TYPE character varying(40)
    `);

    await queryRunner.query(`
      INSERT INTO "application_row_colors" ("code", "name", "meaning", "hex_color", "sort_order", "is_active")
      VALUES
        ('yellow', 'Sariq', 'Nazoratda / Kutilmoqda', '#F59E0B', 1, true),
        ('red', 'Qizil', 'Shoshilinch / Muhim ariza', '#EF4444', 2, true),
        ('green', 'Yashil', 'Tekshirilgan / Tasdiqlangan', '#10B981', 3, true),
        ('blue', 'Ko‘k', 'Jarayonda / Ishlanmoqda', '#0EA5E9', 4, true),
        ('purple', 'Binafsha', 'Alohida topshiriq', '#A855F7', 5, true),
        ('orange', 'To‘q sariq', 'Muddati yaqinlashgan', '#F97316', 6, true)
      ON CONFLICT ("code") DO NOTHING
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "application_row_colors"`);
  }
}

import { MigrationInterface, QueryRunner } from 'typeorm';

/** [nom, kod, mavjudligini tekshirish andozasi] — nomi boshqacha yozilgan qator dublikat bo'lmasin */
const REGIONS: ReadonlyArray<[string, string, string]> = [
  ["Qoraqalpog'iston Respublikasi", 'QORAQALPOGISTON', '%qoraq_lpo%'],
  ['Andijon viloyati', 'ANDIJON', '%andijon%'],
  ['Buxoro viloyati', 'BUXORO', '%buxoro%'],
  ["Farg'ona viloyati", 'FARGONA', '%farg%ona%'],
  ['Jizzax viloyati', 'JIZZAX', '%jizzax%'],
  ['Namangan viloyati', 'NAMANGAN', '%namangan%'],
  ['Navoiy viloyati', 'NAVOIY', '%navoiy%'],
  ['Samarqand viloyati', 'SAMARQAND', '%samarqand%'],
  ['Sirdaryo viloyati', 'SIRDARYO', '%sirdaryo%'],
  ['Surxondaryo viloyati', 'SURXONDARYO', '%surxondaryo%'],
  ['Toshkent viloyati', 'TOSHKENT_VILOYATI', '%toshkent v%'],
  ['Toshkent shahri', 'TOSHKENT_SHAHRI', '%toshkent sh%'],
  ['Xorazm viloyati', 'XORAZM', '%xorazm%'],
];

/**
 * Eslatmalar (shubhali izlar daftari). Viloyat bazasiga aralashmasligi uchun alohida jadvallar.
 * "Qayerda ro'yxatga olingan" uchun `regions` ga yetishmayotgan viloyatlar qo'shiladi.
 */
export class CreateWatchNotes1769500000000 implements MigrationInterface {
  name = 'CreateWatchNotes1769500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "watch_objects" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "type" character varying(60) NOT NULL,
        "normalized_value" character varying(255) NOT NULL,
        CONSTRAINT "PK_watch_objects" PRIMARY KEY ("id")
      )`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_watch_objects_type_value" ON "watch_objects" ("type", "normalized_value")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_watch_objects_value" ON "watch_objects" ("normalized_value")`,
    );
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "watch_notes" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "reason" text NOT NULL,
        "region_id" uuid,
        "case_number" character varying(100),
        "created_by_id" uuid,
        "deleted_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "PK_watch_notes" PRIMARY KEY ("id"),
        CONSTRAINT "FK_watch_notes_region" FOREIGN KEY ("region_id") REFERENCES "regions"("id") ON DELETE SET NULL,
        CONSTRAINT "FK_watch_notes_author" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL
      )`);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_watch_notes_created_at" ON "watch_notes" ("created_at")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_watch_notes_created_by_id" ON "watch_notes" ("created_by_id")`,
    );
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "watch_note_items" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "note_id" uuid NOT NULL,
        "parent_id" uuid,
        "type" character varying(60) NOT NULL,
        "object_id" uuid,
        "value" text NOT NULL,
        "role" character varying(20),
        "relation" character varying(20) NOT NULL DEFAULT 'LINK',
        "amount" numeric(18,2),
        "currency" character varying(10),
        "transferred_on" date,
        "position" integer NOT NULL DEFAULT 0,
        CONSTRAINT "PK_watch_note_items" PRIMARY KEY ("id"),
        CONSTRAINT "FK_watch_items_note" FOREIGN KEY ("note_id") REFERENCES "watch_notes"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_watch_items_parent" FOREIGN KEY ("parent_id") REFERENCES "watch_note_items"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_watch_items_object" FOREIGN KEY ("object_id") REFERENCES "watch_objects"("id") ON DELETE RESTRICT,
        CONSTRAINT "CHK_watch_items_role" CHECK ("role" IN ('SUSPICIOUS', 'SUSPECT', 'FRAUDSTER', 'VICTIM')),
        CONSTRAINT "CHK_watch_items_relation" CHECK ("relation" IN ('LINK', 'TRANSFER_OUT', 'TRANSFER_IN'))
      )`);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_watch_note_items_note_id" ON "watch_note_items" ("note_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_watch_note_items_object_id" ON "watch_note_items" ("object_id")`,
    );
    for (const region of REGIONS) {
      await queryRunner.query(
        `INSERT INTO "regions" ("name", "code")
         SELECT $1::varchar, $2::varchar
         WHERE NOT EXISTS (SELECT 1 FROM "regions" WHERE "name" ILIKE $3)`,
        region,
      );
    }
  }

  /** Qo'shilgan viloyatlar qoladi: ularga boshqa yozuvlar bog'langan bo'lishi mumkin */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "watch_note_items"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "watch_notes"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "watch_objects"`);
  }
}

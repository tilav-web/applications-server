import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddScopeToCrimes1766700000002 implements MigrationInterface {
  name = 'AddScopeToCrimes1766700000002';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. Bosqich ajratish ustuni:
    //    'APPLICATION'   -> 1-bosqich: Arizalar tezkor jinoyat turlari (Firibgarlik, O'g'rilik, Boshqa va h.k.)
    //    'CRIMINAL_CODE' -> 2-bosqich: Qo'zg'atilgan / Aniqlangan jinoyatlar aniq JK moddalari (168-modda, 169-modda, ...)
    await queryRunner.query(`
      ALTER TABLE "crimes"
        ADD COLUMN IF NOT EXISTS "scope" varchar(30) NOT NULL DEFAULT 'APPLICATION';
    `);

    // 2. Mavjud raqamli JK moddalari (arizalarda ishlatilmayotgan) bo'lsa, CRIMINAL_CODE ga o'tkazish
    await queryRunner.query(`
      UPDATE "crimes" c
      SET "scope" = 'CRIMINAL_CODE'
      WHERE c."article" ~ '^[0-9]+'
        AND NOT EXISTS (
          SELECT 1 FROM "applications" a
          WHERE a."crime_id" = c."id" AND a."is_deleted" = false
        );
    `);

    // 3. Unique indeksni (article, scope) bo'yicha yangilash — ikki bosqich bir-biriga xalaqit bermaydi
    await queryRunner.query(`
      DROP INDEX IF EXISTS "UQ_crimes_article_not_null";
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_crimes_article_scope_not_null"
        ON "crimes" ("article", "scope")
        WHERE "article" IS NOT NULL AND "article" <> '';
      CREATE INDEX IF NOT EXISTS "IDX_crimes_scope"
        ON "crimes" ("scope");
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX IF EXISTS "IDX_crimes_scope";
      DROP INDEX IF EXISTS "UQ_crimes_article_scope_not_null";
      ALTER TABLE "crimes" DROP COLUMN IF EXISTS "scope";
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_crimes_article_not_null"
        ON "crimes" ("article")
        WHERE "article" IS NOT NULL AND "article" <> '';
    `);
  }
}

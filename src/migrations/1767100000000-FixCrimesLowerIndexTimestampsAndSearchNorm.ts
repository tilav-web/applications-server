import type { MigrationInterface, QueryRunner } from 'typeorm';

export class FixCrimesLowerIndexTimestampsAndSearchNorm1767100000000 implements MigrationInterface {
  name = 'FixCrimesLowerIndexTimestampsAndSearchNorm1767100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL statement_timeout = 0;`);

    // 1. Legacy unscoped unique index UQ_crimes_lower_article breaks creating identical article across
    //    APPLICATION vs CRIMINAL_CODE scopes. Recreate it scoped by (LOWER(TRIM(article)), scope).
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_crimes_lower_article";`);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_crimes_lower_article_scope"
      ON "crimes" (LOWER(TRIM("article")), "scope")
      WHERE "article" IS NOT NULL AND TRIM("article") <> '';
    `);

    // 2. Align criminal_case_cards & criminal_case_phones timestamps with BaseEntity (TIMESTAMPTZ)
    await queryRunner.query(`
      ALTER TABLE "criminal_case_cards"
        ALTER COLUMN "created_at" TYPE TIMESTAMPTZ USING "created_at" AT TIME ZONE 'UTC',
        ALTER COLUMN "updated_at" TYPE TIMESTAMPTZ USING "updated_at" AT TIME ZONE 'UTC';
    `);
    await queryRunner.query(`
      ALTER TABLE "criminal_case_phones"
        ALTER COLUMN "created_at" TYPE TIMESTAMPTZ USING "created_at" AT TIME ZONE 'UTC',
        ALTER COLUMN "updated_at" TYPE TIMESTAMPTZ USING "updated_at" AT TIME ZONE 'UTC';
    `);

    // 3. Make uz_search_norm genuinely locale-independent by explicitly lowercasing Cyrillic uppercase
    //    before LOWER(), while keeping 100% identical output to dual-script-search.util.ts.
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION uz_search_norm(input text)
      RETURNS text
      LANGUAGE plpgsql
      IMMUTABLE
      PARALLEL SAFE
      AS $$
      DECLARE
        s text;
      BEGIN
        IF input IS NULL THEN
          RETURN '';
        END IF;

        s := TRANSLATE(
          input,
          'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯЎҚҒҲ',
          'абвгдеёжзийклмнопрстуфхцчшщъыьэюяўқғҳ'
        );
        s := LOWER(s);

        s := REPLACE(s, 'ш', 'sh');
        s := REPLACE(s, 'щ', 'sh');
        s := REPLACE(s, 'ч', 'ch');
        s := REPLACE(s, 'ё', 'yo');
        s := REPLACE(s, 'ю', 'yu');
        s := REPLACE(s, 'я', 'ya');
        s := REPLACE(s, 'ц', 'ts');
        s := REPLACE(s, 'ў', 'o');
        s := REPLACE(s, 'ғ', 'g');

        s := TRANSLATE(
          s,
          'абвгдежзийклмнопрстуфхҳқэы',
          'abvgdejziyklmnoprstufxxqei'
        );

        s := TRANSLATE(s, 'ъь''‘’ʻʼ\`´', '');

        s := REGEXP_REPLACE(s, '(^|[^a-z])ye', '\\1e', 'g');

        s := REPLACE(s, 'sh', chr(1));
        s := REPLACE(s, 'ch', chr(2));
        s := REPLACE(s, 'h', 'x');
        s := REPLACE(s, chr(1), 'sh');
        s := REPLACE(s, chr(2), 'ch');

        s := BTRIM(REGEXP_REPLACE(s, '\\s+', ' ', 'g'));
        RETURN s;
      END;
      $$;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_crimes_lower_article_scope";`);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_crimes_lower_article"
      ON "crimes" (LOWER(TRIM("article")))
      WHERE "article" IS NOT NULL AND TRIM("article") <> '';
    `);
  }
}

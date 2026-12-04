import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddDualScriptSearchFunctionAndIndexes1766700000000 implements MigrationInterface {
  name = 'AddDualScriptSearchFunctionAndIndexes1766700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. pg_trgm kengaytmasini yoqish (ILIKE '%...%' uchun GIN trigram indeks)
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS pg_trgm;`);

    // 2. PostgreSQL IMMUTABLE ikki alifboli yumshoq qidiruv funksiyasi (TS normalizeForDualScriptSearch bilan 1:1)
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

        s := LOWER(input);

        -- 1) Ko'p harfli kirill digraflar va o'zbek maxsus harflari
        s := REPLACE(s, 'ш', 'sh');
        s := REPLACE(s, 'щ', 'sh');
        s := REPLACE(s, 'ч', 'ch');
        s := REPLACE(s, 'ё', 'yo');
        s := REPLACE(s, 'ю', 'yu');
        s := REPLACE(s, 'я', 'ya');
        s := REPLACE(s, 'ц', 'ts');
        s := REPLACE(s, 'ў', 'o');
        s := REPLACE(s, 'ғ', 'g');

        -- 2) Bir harfli kirill -> lotin (х va ҳ ikkalasi ham x ga)
        s := TRANSLATE(
          s,
          'абвгдежзийклмнопрстуфхҳқэы',
          'abvgdejziyklmnoprstufxxqei'
        );

        -- 3) Yumshatish/ayirish belgilari va barcha apostrof turlarini olib tashlash
        s := TRANSLATE(s, E'ъь''‘’ʻʼ\`´', '');

        -- 4) So'z boshidagi "ye" -> "e" (Ешонқудуқ == Yeshonquduq == Eshonquduq)
        s := REGEXP_REPLACE(s, '(^|[^a-z])ye', E'\\1e', 'g');

        -- 5) sh va ch digraflarini himoyalab, qolgan lotin h -> x (Hasanov == Xasanov == Ҳасанов == Хасанов)
        s := REPLACE(s, 'sh', chr(1));
        s := REPLACE(s, 'ch', chr(2));
        s := REPLACE(s, 'h', 'x');
        s := REPLACE(s, chr(1), 'sh');
        s := REPLACE(s, chr(2), 'ch');

        -- 6) Ortiqcha bo'shliqlarni bittaga qisqartirish
        s := BTRIM(REGEXP_REPLACE(s, '\\s+', ' ', 'g'));
        RETURN s;
      END;
      $$;
    `);

    // 3. Asosiy qidiriladigan ustunlarga GIN trigram indekslari
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_citizens_full_name_uz_trgm"
        ON "citizens" USING gin (uz_search_norm("full_name") gin_trgm_ops);
      CREATE INDEX IF NOT EXISTS "IDX_citizens_full_name_uz_exact"
        ON "citizens" (uz_search_norm("full_name"));

      CREATE INDEX IF NOT EXISTS "IDX_applications_description_uz_trgm"
        ON "applications" USING gin (uz_search_norm("description") gin_trgm_ops);
      CREATE INDEX IF NOT EXISTS "IDX_applications_app_number_uz_trgm"
        ON "applications" USING gin (uz_search_norm("application_number") gin_trgm_ops);

      CREATE INDEX IF NOT EXISTS "IDX_criminal_cases_fabula_uz_trgm"
        ON "criminal_cases" USING gin (uz_search_norm("fabula") gin_trgm_ops);
      CREATE INDEX IF NOT EXISTS "IDX_criminal_cases_case_num_uz_trgm"
        ON "criminal_cases" USING gin (uz_search_norm("case_number") gin_trgm_ops);
      CREATE INDEX IF NOT EXISTS "IDX_criminal_cases_victim_uz_trgm"
        ON "criminal_cases" USING gin (uz_search_norm("victim_full_name") gin_trgm_ops);

      CREATE INDEX IF NOT EXISTS "IDX_detected_crimes_title_uz_trgm"
        ON "detected_crimes" USING gin (uz_search_norm("title") gin_trgm_ops);
      CREATE INDEX IF NOT EXISTS "IDX_detected_crimes_desc_uz_trgm"
        ON "detected_crimes" USING gin (uz_search_norm("description") gin_trgm_ops);

      CREATE INDEX IF NOT EXISTS "IDX_cards_full_name_uz_trgm"
        ON "cards" USING gin (uz_search_norm("full_name") gin_trgm_ops);

      CREATE INDEX IF NOT EXISTS "IDX_districts_name_uz_trgm"
        ON "districts" USING gin (uz_search_norm("name") gin_trgm_ops);
      CREATE INDEX IF NOT EXISTS "IDX_neighborhoods_name_uz_trgm"
        ON "neighborhoods" USING gin (uz_search_norm("name") gin_trgm_ops);
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX IF EXISTS "IDX_neighborhoods_name_uz_trgm";
      DROP INDEX IF EXISTS "IDX_districts_name_uz_trgm";
      DROP INDEX IF EXISTS "IDX_cards_full_name_uz_trgm";
      DROP INDEX IF EXISTS "IDX_detected_crimes_desc_uz_trgm";
      DROP INDEX IF EXISTS "IDX_detected_crimes_title_uz_trgm";
      DROP INDEX IF EXISTS "IDX_criminal_cases_victim_uz_trgm";
      DROP INDEX IF EXISTS "IDX_criminal_cases_case_num_uz_trgm";
      DROP INDEX IF EXISTS "IDX_criminal_cases_fabula_uz_trgm";
      DROP INDEX IF EXISTS "IDX_applications_app_number_uz_trgm";
      DROP INDEX IF EXISTS "IDX_applications_description_uz_trgm";
      DROP INDEX IF EXISTS "IDX_citizens_full_name_uz_exact";
      DROP INDEX IF EXISTS "IDX_citizens_full_name_uz_trgm";
      DROP FUNCTION IF EXISTS uz_search_norm(text);
    `);
  }
}

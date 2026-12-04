import { MigrationInterface, QueryRunner } from 'typeorm';

export class FixUzSearchNormYeBackref1766700000001 implements MigrationInterface {
  name = 'FixUzSearchNormYeBackref1766700000001';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // E'\1e' PostgreSQL escape string ichida oktal chr(1) bo'lib ketar edi;
    // oddiy '\1e' backreference ishlatib, indekslarni qayta qurish.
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

    await queryRunner.query(`
      REINDEX INDEX "IDX_citizens_full_name_uz_trgm";
      REINDEX INDEX "IDX_citizens_full_name_uz_exact";
      REINDEX INDEX "IDX_applications_description_uz_trgm";
      REINDEX INDEX "IDX_applications_app_number_uz_trgm";
      REINDEX INDEX "IDX_criminal_cases_fabula_uz_trgm";
      REINDEX INDEX "IDX_criminal_cases_case_num_uz_trgm";
      REINDEX INDEX "IDX_criminal_cases_victim_uz_trgm";
      REINDEX INDEX "IDX_detected_crimes_title_uz_trgm";
      REINDEX INDEX "IDX_detected_crimes_desc_uz_trgm";
      REINDEX INDEX "IDX_cards_full_name_uz_trgm";
      REINDEX INDEX "IDX_districts_name_uz_trgm";
      REINDEX INDEX "IDX_neighborhoods_name_uz_trgm";
    `);
  }

  public async down(_queryRunner: QueryRunner): Promise<void> {
    // No-op: keeping corrected uz_search_norm function
  }
}

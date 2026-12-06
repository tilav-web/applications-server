import { MigrationInterface, QueryRunner } from 'typeorm';

const VOICE_CONFIG_SCHEMA_JSON = JSON.stringify([
  {
    key: 'lang',
    label: 'Nutq tili va alifbo',
    type: 'select',
    options: [
      { value: 'uz-Latn', label: "O'zbekcha (Lotin)" },
      { value: 'uz-Latin-Russian', label: "O'zbekcha + Ruscha (Aralash)" },
      { value: 'uz-Cyrl', label: "O'zbekcha (Kirill)" },
      { value: 'en', label: 'Inglizcha (English)' },
    ],
  },
  {
    key: 'port',
    label: 'Lokal port',
    type: 'number',
    min: 1024,
    max: 65535,
    placeholder: '18490',
  },
]);

export class AddExtensionKindAndSchema1766900100000 implements MigrationInterface {
  name = 'AddExtensionKindAndSchema1766900100000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "extensions"
        ADD COLUMN IF NOT EXISTS "kind" character varying(40) NOT NULL DEFAULT 'local_bridge',
        ADD COLUMN IF NOT EXISTS "config_schema" jsonb NOT NULL DEFAULT '[]'::jsonb;
    `);

    await queryRunner.query(
      `
      UPDATE "extensions"
      SET "kind" = 'local_bridge',
          "config_schema" = $1::jsonb
      WHERE "code" = 'local_voice_bridge'
        AND ("config_schema" IS NULL OR "config_schema" = '[]'::jsonb);
    `,
      [VOICE_CONFIG_SCHEMA_JSON],
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "extensions"
        DROP COLUMN IF EXISTS "config_schema",
        DROP COLUMN IF EXISTS "kind";
    `);
  }
}

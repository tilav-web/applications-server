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

export class CreateExtensionsTables1766900000000 implements MigrationInterface {
  name = 'CreateExtensionsTables1766900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "extensions" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "code" character varying(80) NOT NULL,
        "name" character varying(150) NOT NULL,
        "description" text,
        "kind" character varying(40) NOT NULL DEFAULT 'local_bridge',
        "version" character varying(32) NOT NULL DEFAULT '0.1.0',
        "download_url" character varying(500),
        "is_globally_enabled" boolean NOT NULL DEFAULT true,
        "allowed_roles" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "default_config" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "config_schema" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "sort_order" integer NOT NULL DEFAULT 0,
        CONSTRAINT "PK_extensions_id" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_extensions_code" UNIQUE ("code")
      );
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "user_extensions" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "user_id" uuid NOT NULL,
        "extension_id" uuid NOT NULL,
        "is_enabled" boolean NOT NULL DEFAULT false,
        "user_config" jsonb NOT NULL DEFAULT '{}'::jsonb,
        CONSTRAINT "PK_user_extensions_id" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_user_extensions_user_ext" UNIQUE ("user_id", "extension_id"),
        CONSTRAINT "FK_user_extensions_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_user_extensions_ext" FOREIGN KEY ("extension_id") REFERENCES "extensions"("id") ON DELETE CASCADE
      );
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_user_extensions_user_id" ON "user_extensions" ("user_id");
    `);

    await queryRunner.query(
      `
      INSERT INTO "extensions" (
        "code",
        "name",
        "description",
        "kind",
        "version",
        "download_url",
        "is_globally_enabled",
        "allowed_roles",
        "default_config",
        "config_schema",
        "sort_order"
      )
      VALUES (
        'local_voice_bridge',
        'Ovozli yozish (Local Voice Bridge)',
        'Windows kompyuterda lokal ishlaydigan ovozdan-matnga yordamchi — Fabula va barcha matn maydonlariga real vaqtda yozish uchun.',
        'local_bridge',
        '0.1.0',
        '/downloads/local-voice-bridge.exe',
        true,
        '["SUPER_ADMIN","BOSS","STAFF","DISTRICT_OFFICER","ADMIN","INSPECTOR","OPERATOR","USER"]'::jsonb,
        '{"port":18490,"lang":"uz-Latn"}'::jsonb,
        $1::jsonb,
        10
      )
      ON CONFLICT ("code") DO NOTHING;
    `,
      [VOICE_CONFIG_SCHEMA_JSON],
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_user_extensions_user_id";`);
    await queryRunner.query(`DROP TABLE IF EXISTS "user_extensions";`);
    await queryRunner.query(`DROP TABLE IF EXISTS "extensions";`);
  }
}

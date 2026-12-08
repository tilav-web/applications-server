import * as path from 'node:path';

import { DataSource } from 'typeorm';

export interface IntegrationPgConfig {
  host: string;
  port: number;
  username: string;
  password: string;
  database: string;
}

export interface IntegrationRedisConfig {
  host: string;
  port: number;
  password: string;
}

export function getIntegrationPgConfig(): IntegrationPgConfig {
  const database = process.env.TEST_DB_NAME || process.env.DB_NAME || 'uvd_app_test';
  // Safety guard: refuse to drop/reset any database whose name does not contain "test"
  if (!/test/i.test(database)) {
    throw new Error(
      `Integration test safety guard: database name "${database}" must contain "test" (set TEST_DB_NAME=uvd_app_test).`,
    );
  }
  return {
    host: process.env.TEST_DB_HOST || process.env.DB_HOST || '127.0.0.1',
    port: parseInt(process.env.TEST_DB_PORT || process.env.DB_PORT || '15434', 10),
    username: process.env.TEST_DB_USERNAME || process.env.DB_USERNAME || 'postgres',
    password: process.env.TEST_DB_PASSWORD || process.env.DB_PASSWORD || 'test_pg_pass',
    database,
  };
}

export function getIntegrationRedisConfig(): IntegrationRedisConfig {
  return {
    host: process.env.TEST_REDIS_HOST || process.env.REDIS_HOST || '127.0.0.1',
    port: parseInt(process.env.TEST_REDIS_PORT || process.env.REDIS_PORT || '16379', 10),
    password: process.env.TEST_REDIS_PASSWORD || process.env.REDIS_PASSWORD || 'test_redis_pass',
  };
}

export function createIntegrationDataSource(): DataSource {
  const cfg = getIntegrationPgConfig();
  const srcRoot = path.resolve(__dirname, '..', '..', 'src');
  return new DataSource({
    type: 'postgres',
    host: cfg.host,
    port: cfg.port,
    username: cfg.username,
    password: cfg.password,
    database: cfg.database,
    entities: [path.join(srcRoot, 'modules', '**', '*.entity{.ts,.js}')],
    migrations: [path.join(srcRoot, 'migrations', '*{.ts,.js}')],
    synchronize: false,
    logging: false,
  });
}

export async function resetAndMigrateDatabase(dataSource: DataSource): Promise<void> {
  await dataSource.query('DROP SCHEMA IF EXISTS public CASCADE');
  await dataSource.query('CREATE SCHEMA public');
  await dataSource.query('GRANT ALL ON SCHEMA public TO public');
  await dataSource.runMigrations({ transaction: 'each' });
}

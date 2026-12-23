import { createPool, type PoolOptions } from 'mysql2';
import { join } from 'node:path';
import { DataSourceOptions } from 'typeorm';

/**
 * 每條新連線都先改用 UTC：CURRENT_TIMESTAMP 依連線時區產生，
 * 資料庫主機若使用當地時區，建立與修改時間會差 8 小時。
 */
const utcDriver = {
  createPool(options: PoolOptions) {
    const pool = createPool(options);
    pool.on('connection', (connection) => {
      connection.query("SET time_zone = '+00:00'");
    });
    return pool;
  },
};

/**
 * 依環境變數產生 TypeORM 連線設定。
 * Nest 應用程式與 TypeORM CLI（migration）共用同一份設定，避免兩邊不一致。
 */
export function buildDataSourceOptions(
  env: NodeJS.ProcessEnv = process.env,
): DataSourceOptions {
  return {
    type: 'mariadb',
    connectorPackage: 'mysql2',
    driver: utcDriver,
    host: env.DB_HOST ?? '127.0.0.1',
    port: Number(env.DB_PORT ?? 3306),
    username: env.DB_USER ?? 'worklog',
    password: env.DB_PASSWORD ?? 'worklog',
    database: env.DB_NAME ?? 'worklog',
    charset: 'utf8mb4_unicode_ci',
    // 所有 DATETIME 以 UTC 儲存；業務日期一律使用 DATE（YYYY-MM-DD 字串），不做時區轉換。
    timezone: 'Z',
    dateStrings: ['DATE'],
    entities: [join(__dirname, '..', '**', '*.entity.{ts,js}')],
    migrations: [join(__dirname, '..', 'migrations', '*.{ts,js}')],
    // Schema 只能透過 migration 變更，不允許自動同步。
    synchronize: false,
    migrationsRun: false,
    logging: env.DB_LOGGING === 'true',
  };
}

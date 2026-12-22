import 'reflect-metadata';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { config } from 'dotenv';
import { DataSource } from 'typeorm';
import { configureApp } from '../../src/app-setup';
import { AppModule } from '../../src/app.module';

config({ quiet: true });

/**
 * 以完整 AppModule 建立連到測試資料庫的應用程式，並重建所有資料表。
 *
 * ⚠️ 會清空 DB_TEST_NAME（預設 worklog_test）資料庫。
 */
export async function createTestApp(): Promise<{
  app: NestExpressApplication;
  ds: DataSource;
}> {
  const testDbName = process.env.DB_TEST_NAME ?? 'worklog_test';
  if (!/test/i.test(testDbName)) {
    throw new Error(`拒絕在名稱不含 test 的資料庫執行：${testDbName}`);
  }
  // 連線設定在建立模組時才讀取，必須先切到測試資料庫
  process.env.DB_NAME = testDbName;
  const module = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  const app = module.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.init();
  const ds = app.get(DataSource);
  const [row] = await ds.query<{ db: string }[]>('SELECT DATABASE() AS db');
  if (row.db !== testDbName) throw new Error(`連到非測試資料庫：${row.db}`);
  await ds.dropDatabase();
  await ds.runMigrations();
  return { app, ds };
}

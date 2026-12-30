// 讀取舊系統（MariaDB）的全部資料。連線設定取自 backend/.env，只讀取、不修改。
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

const BACKEND = fileURLToPath(new URL('../../backend/', import.meta.url));
/** 舊系統最後一次的結構更新；較舊時欄位不同，不能直接搬 */
const LAST_MIGRATION = 'OptionalRecordWork1798010000000';

const COLUMNS = {
  work_type: 'id, name, color, created_at, updated_at',
  work: 'id, work_type_id, title, start_date, estimated_duration_days, status, completed_at, created_at, updated_at, deleted_at, version',
  work_output_mode: 'work_id, mode',
  holiday_calendar_version:
    'id, year, source_name, source_url, source_file_name, fetched_at, checksum_sha256, day_count, coverage_start, coverage_end, is_complete, is_active, imported_at',
  holiday_calendar_day: 'version_id, date, is_holiday, note',
  planned_date:
    'id, work_id, date, state, source, holiday_override, unverified_confirmed, calendar_version_id, cancel_reason, cancelled_at, created_at, updated_at',
  daily_record:
    'id, work_id, date, duration_hour, content, version, created_at, updated_at',
};

export async function readLegacy() {
  if (!existsSync(`${BACKEND}node_modules/mysql2`))
    throw new Error('請先在 backend 資料夾執行 npm ci');
  const env = {
    ...(existsSync(`${BACKEND}.env`) &&
      parseEnv(readFileSync(`${BACKEND}.env`, 'utf8'))),
    ...process.env,
  };
  const mysql = createRequire(`${BACKEND}package.json`)('mysql2/promise');
  const source = `${env.DB_HOST ?? '127.0.0.1'}:${env.DB_PORT ?? 3306}/${env.DB_NAME ?? 'worklog'}`;
  const db = await mysql
    .createConnection({
      host: env.DB_HOST ?? '127.0.0.1',
      port: Number(env.DB_PORT ?? 3306),
      user: env.DB_USER ?? 'worklog',
      password: env.DB_PASSWORD ?? 'worklog',
      database: env.DB_NAME ?? 'worklog',
      charset: 'utf8mb4',
      // 日期與時間保持原本的文字，不經過時區換算
      dateStrings: true,
    })
    .catch((e) => {
      throw new Error(
        `連不到舊資料庫 ${source}（${e.code ?? e.message}）。請先在專案根目錄執行 docker compose up -d`,
      );
    });
  try {
    // 全部資料來自同一個時間點
    await db.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
    const [[last]] = await db.query(
      'SELECT name FROM migrations ORDER BY timestamp DESC LIMIT 1',
    );
    if (last?.name !== LAST_MIGRATION)
      throw new Error(
        `舊資料庫的結構不是最新的（${last?.name ?? '沒有紀錄'}）。請先在 backend 資料夾執行 npm run migration:run`,
      );
    const data = {};
    for (const [table, columns] of Object.entries(COLUMNS))
      [data[table]] = await db.query(
        `SELECT ${columns} FROM ${table} ORDER BY 1, 2`,
      );
    const [totals] = await db.query(
      'SELECT date, SUM(duration_hour) * 10 AS tenths FROM daily_record GROUP BY date ORDER BY date',
    );
    data.dayTotals = totals.map((d) => ({
      date: d.date,
      tenths: Number(d.tenths),
    }));
    return { source, data };
  } finally {
    await db.end();
  }
}

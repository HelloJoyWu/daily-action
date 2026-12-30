// quick 版不預先編譯路由，冷啟動的運算時間較少；朋友偶爾才用，冷啟動是常見情況
import { Hono } from 'hono/quick';
import { auth, requireLogin, sameSiteOnly } from './auth.ts';
import { dailyRecords, listByWork } from './daily-records.ts';
import type { Ctx, Env } from './env.ts';
import { AppError, toAppError } from './errors.ts';
import { holidayCalendar } from './holidays.ts';
import { schedule } from './schedule.ts';
import { taiwanToday } from './taiwan-date.ts';
import { workTypes } from './work-types.ts';
import { works } from './works.ts';

export const API_PREFIX = '/api/v1.1';
/** migrations/ 最後一個檔名；資料庫結構較舊時，系統狀態頁會顯示尚未更新 */
export const LATEST_MIGRATION = '0002_session_tag.sql';

async function health(c: Ctx) {
  let database = 'down';
  let pendingMigrations: boolean | null = null;
  try {
    const db = c.get('db');
    const [rows] = await db.read([
      db.prepare('SELECT name FROM d1_migrations ORDER BY id DESC LIMIT 1'),
    ]);
    const applied = rows![0]?.name;
    database = 'up';
    pendingMigrations = applied !== LATEST_MIGRATION;
  } catch (e) {
    if (e instanceof AppError) throw e;
    console.error(e);
  }
  return c.json({
    status: database === 'up' && !pendingMigrations ? 'ok' : 'degraded',
    database,
    pendingMigrations,
    taiwanToday: taiwanToday(c.get('now')),
    apiVersion: 'v1.1',
  });
}

/** 這個執行個體是否還沒處理過請求；量測時用來辨識冷啟動 */
let cold = true;

/** now 只取一次，同一個請求內的判斷不會跨日 */
export function createApp(now: (c: Ctx) => Date = () => new Date()) {
  const app = new Hono<Env>().basePath(API_PREFIX);
  app.use(async (c, next) => {
    c.set('now', now(c));
    if (cold) console.log('cold start');
    cold = false;
    await next();
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Robots-Tag', 'noindex, nofollow');
  });
  app.use(sameSiteOnly);
  app.route('/auth', auth);
  // 以下全部需要登入；新增路由時放在這一行之後
  app.use(requireLogin);
  app.get('/health', health);
  app.route('/work-types', workTypes);
  app.route('/daily-records', dailyRecords);
  app.route('/works', works);
  app.route('/works/:id/schedule', schedule);
  app.get('/works/:id/daily-records', listByWork);
  app.route('/holiday-calendar', holidayCalendar);

  app.notFound((c) =>
    c.json(new AppError(404, 'NOT_FOUND', '找不到請求的資源').body(), 404),
  );
  app.onError((e, c) => {
    const error = toAppError(e);
    if (error.status >= 500) console.error(error.code, e);
    return c.json(error.body(), error.status);
  });
  return app;
}

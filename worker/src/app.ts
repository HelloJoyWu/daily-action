import { Hono } from 'hono';
import { auth, requireLogin, sameSiteOnly } from './auth.ts';
import { dailyRecords, listByWork } from './daily-records.ts';
import type { Ctx, Env } from './env.ts';
import { AppError, toAppError } from './errors.ts';
import { taiwanToday } from './taiwan-date.ts';
import { workTypes } from './work-types.ts';

export const API_PREFIX = '/api/v1.1';
/** migrations/ 最後一個檔名；資料庫結構較舊時，系統狀態頁會顯示尚未更新 */
export const LATEST_MIGRATION = '0001_initial.sql';

async function health(c: Ctx) {
  let database = 'down';
  let pendingMigrations: boolean | null = null;
  try {
    const applied = await c
      .get('db')
      .prepare('SELECT name FROM d1_migrations ORDER BY id DESC LIMIT 1')
      .first<string>('name');
    database = 'up';
    pendingMigrations = applied !== LATEST_MIGRATION;
  } catch (e) {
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

/** now 只取一次，同一個請求內的判斷不會跨日 */
export function createApp(now: (c: Ctx) => Date = () => new Date()) {
  const app = new Hono<Env>().basePath(API_PREFIX);
  app.use(async (c, next) => {
    c.set('now', now(c));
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
  app.get('/works/:id/daily-records', listByWork);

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

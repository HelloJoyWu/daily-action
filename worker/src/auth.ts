import type { MiddlewareHandler } from 'hono';
import { Hono } from 'hono/quick';
import { databaseOf, decoyQuery, type Ctx, type Env } from './env.ts';
import { AppError, validationError } from './errors.ts';
import { ITERATIONS, toHex } from './password-key.ts';
import { loginRequired, SessionDb } from './session-db.ts';
import { bodyOf, queryOf, USER_PARAM, type Rule } from './validation.ts';

/**
 * 登入規則同 CR-2026-12-24-01。登入憑證是簽章過的 cookie：代碼.期限.標記.簽章。
 * 簽章不必查資料庫就能驗證；標記每次設定密碼都會更換，由 SessionDb 在讀寫時核對，
 * 換密碼或停用後舊的登入立刻失效。
 */
const DAY = 86_400_000;
const SESSION_MS = 30 * DAY;
const COOKIE = '__Host-worklog';
/** 給畫面顯示「誰登入中」用，不能用來登入 */
const NAME_COOKIE = 'worklog_user';
/** 請求要說明是替誰送的：一般請求用標頭，下載連結用參數 */
const USER_HEADER = 'x-worklog-user';
const FREE_TRIES = 5;
const MAX_LOCK_MS = 15 * 60_000;

const encoder = new TextEncoder();
let cachedKey: { secret: string; key: Promise<CryptoKey> } | undefined;

async function hmac(env: Env['Bindings'], message: string): Promise<string> {
  const secret = env.SERVER_SECRET;
  if (typeof secret !== 'string' || secret.length < 32) {
    throw new Error('SERVER_SECRET 未設定或太短');
  }
  if (cachedKey?.secret !== secret) {
    cachedKey = {
      secret,
      key: crypto.subtle.importKey(
        'raw',
        encoder.encode(secret),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign'],
      ),
    };
  }
  return toHex(
    await crypto.subtle.sign(
      'HMAC',
      await cachedKey.key,
      encoder.encode(message),
    ),
  );
}

/** 比較時間不因內容而異 */
function same(a: string, b: string): boolean {
  const [x, y] = [encoder.encode(a), encoder.encode(b)];
  return x.byteLength === y.byteLength && crypto.subtle.timingSafeEqual(x, y);
}

const sign = (
  env: Env['Bindings'],
  code: string,
  expires: number,
  tag: string,
) => hmac(env, `session|${code}|${expires}|${tag}`);

function cookie(c: Ctx, name: string): string | undefined {
  return (c.req.header('cookie') ?? '')
    .split(/;\s*/)
    .find((x) => x.startsWith(`${name}=`))
    ?.slice(name.length + 1);
}

async function setLogin(c: Ctx, code: string, tag: string): Promise<void> {
  const expires = c.get('now').getTime() + SESSION_MS;
  const age = `Path=/; Max-Age=${SESSION_MS / 1000}; Secure; SameSite=Lax`;
  const mac = await sign(c.env, code, expires, tag);
  c.header(
    'Set-Cookie',
    `${COOKIE}=${code}.${expires}.${tag}.${mac}; ${age}; HttpOnly`,
    { append: true },
  );
  c.header('Set-Cookie', `${NAME_COOKIE}=${code}; ${age}`, { append: true });
}

/** 登出，或登入已失效。清掉之後，重新整理就會回到登入頁 */
export function clearLogin(c: Ctx): void {
  for (const name of [COOKIE, NAME_COOKIE]) {
    c.header(
      'Set-Cookie',
      `${name}=; Path=/; Max-Age=0; Secure; SameSite=Lax`,
      { append: true },
    );
  }
}

/** 別的網站不能借用已登入的瀏覽器送出資料 */
export const sameSiteOnly: MiddlewareHandler<Env> = async (c, next) => {
  const site = c.req.header('sec-fetch-site');
  const isRead = c.req.method === 'GET' || c.req.method === 'HEAD';
  if (!isRead && site && site !== 'same-origin' && site !== 'none') {
    throw new AppError(403, 'CROSS_SITE', '不接受來自其他網站的操作');
  }
  await next();
};

/** 確認登入憑證，並選定這個人的資料庫。之後的程式拿不到其他人的資料庫 */
export const requireLogin: MiddlewareHandler<Env> = async (c, next) => {
  const now = c.get('now').getTime();
  const [code, expires, tag, mac, extra] = (cookie(c, COOKIE) ?? '').split('.');
  if (
    !code ||
    !expires ||
    !tag ||
    !mac ||
    extra !== undefined ||
    !/^\d{1,15}$/.test(expires) ||
    Number(expires) <= now ||
    !same(mac, await sign(c.env, code, Number(expires), tag))
  ) {
    throw loginRequired();
  }
  const database = databaseOf(c.env, code);
  if (!database) throw loginRequired();

  // 同一個瀏覽器換人登入後，舊分頁送來的內容仍是前一個人的，不能交給現在登入的人
  const claimed = [
    c.req.header(USER_HEADER),
    ...(c.req.queries(USER_PARAM) ?? []),
  ].filter((x) => x !== undefined);
  if (!claimed.length || claimed.some((x) => x !== code)) {
    throw new AppError(
      409,
      'ACCOUNT_CHANGED',
      '這個分頁不是目前登入的人，沒有儲存。請重新載入頁面。',
    );
  }

  const db = new SessionDb(database, tag);
  c.set('db', db);
  await next();
  const { trips, ms, colo } = db.stats;
  c.header('Server-Timing', `db;dur=${ms};desc="${trips}x ${colo}"`);
  // 使用中就順延登入期限，每天最多一次
  // 剛才的讀寫若發現登入已失效，回應是 401，不能順延
  // 改密碼已經換發新的登入，不能再蓋回舊的
  if (
    c.res.status !== 401 &&
    !c.res.headers.has('set-cookie') &&
    Number(expires) - now < SESSION_MS - DAY
  ) {
    await setLogin(c, code, tag);
  }
};

const anyText: Rule<string> = (v) => (typeof v === 'string' ? v : '');
const codeText: Rule<string> = (v) =>
  typeof v === 'string' ? v.trim().toLowerCase().slice(0, 40) : '';

const wrongPassword = () =>
  new AppError(401, 'LOGIN_FAILED', '使用者代碼或密碼不正確。');

/**
 * 不存在的代碼也要像真的一樣會鎖住，外人才分不出來。只記在記憶體、盡力而為，
 * 不寫資料庫，以免亂試就能用完每日寫入額度。
 */
const phantom = new Map<string, { count: number; until: number }>();
const MAX_PHANTOM = 1000;

function phantomLock(code: string, now: number): number {
  const p = phantom.get(code) ?? { count: 0, until: 0 };
  if (p.until > now) return p.until;
  p.count += 1;
  if (p.count >= FREE_TRIES) p.until = now + lockMs(p.count);
  phantom.delete(code);
  phantom.set(code, p);
  if (phantom.size > MAX_PHANTOM) {
    phantom.delete(phantom.keys().next().value as string);
  }
  return 0;
}

const lockMs = (count: number) =>
  Math.min(60_000 * 2 ** (count - FREE_TRIES), MAX_LOCK_MS);

const locked = (until: number, now: number) =>
  new AppError(
    429,
    'LOGIN_LOCKED',
    `輸入錯誤太多次，請 ${Math.ceil((until - now) / 60_000)} 分鐘後再試。`,
  );

/**
 * 比對、計次、鎖定在同一個敘述完成：同時送出大量請求也不能多試。鎖定中不回傳任何列。
 * 比對的是伺服器金鑰算出的值，外人無法從比對時間推測內容。
 */
const attemptOf = (
  prepare: (sql: string) => D1PreparedStatement,
  now: number,
  verifier: string,
) =>
  prepare(
    `UPDATE account SET
       failed_attempts = CASE WHEN verifier = ?4 THEN 0 ELSE failed_attempts + 1 END,
       locked_until = CASE WHEN verifier <> ?4 AND failed_attempts + 1 >= ?2
         THEN ?1 + MIN(60000 << MIN(failed_attempts + 1 - ?2, 10), ?3) ELSE 0 END
     WHERE locked_until <= ?1 RETURNING verifier = ?4 AS ok, session_tag AS tag`,
  ).bind(now, FREE_TRIES, MAX_LOCK_MS, verifier);
const LOCKED_UNTIL = 'SELECT locked_until AS lockedUntil FROM account';

const hex =
  (length: number): Rule<string> =>
  (value, field) => {
    if (
      typeof value !== 'string' ||
      value.length !== length ||
      !/^[0-9a-f]+$/.test(value)
    ) {
      throw validationError({ [field]: ['格式不正確'] });
    }
    return value;
  };

/**
 * 登入中的人自己換密碼，要先證明知道目前的密碼。計次與鎖定和登入共用。
 * 換掉標記後，其他裝置的登入立刻失效；這個瀏覽器換發新的登入。
 */
export async function changePassword(c: Ctx) {
  const { currentKey, salt, key } = await bodyOf(
    c,
    { currentKey: hex(64), salt: hex(32), key: hex(64) },
    1024,
  );
  const now = c.get('now').getTime();
  const db = c.get('db');
  const [current, next] = await Promise.all([
    hmac(c.env, `verifier|${currentKey}`),
    hmac(c.env, `verifier|${key}`),
  ]);
  const tag = toHex(crypto.getRandomValues(new Uint8Array(16)));
  const [attempt, changed, account] = await db.write<{
    ok?: number;
    lockedUntil?: number;
  }>([
    attemptOf((s) => db.prepare(s), now, current),
    db
      .prepare(
        `UPDATE account SET salt = ?3, iterations = ?4, verifier = ?5, session_tag = ?6
         WHERE verifier = ?2 AND locked_until <= ?1 RETURNING 1 AS ok`,
      )
      .bind(now, current, salt, ITERATIONS, next, tag),
    db.prepare(LOCKED_UNTIL),
  ]);
  if (!attempt![0]) throw locked(account![0]!.lockedUntil!, now);
  if (!changed![0]) {
    throw new AppError(422, 'PASSWORD_INCORRECT', '目前的密碼不正確。');
  }
  await setLogin(c, cookie(c, COOKIE)!.split('.')[0]!, tag);
  return c.body(null, 204);
}

export const auth = new Hono<Env>()
  /** 登入前先取得計算金鑰需要的參數。沒有這個帳號時回傳固定的假 salt */
  .get('/salt', async (c) => {
    const { code } = queryOf(c, { code: codeText });
    const db = databaseOf(c.env, code);
    if (!db) await decoyQuery(c.env);
    const row = await db
      ?.prepare('SELECT salt, iterations FROM account')
      .first<{ salt: string; iterations: number }>();
    const fake = (await hmac(c.env, `salt|${code}`)).slice(0, 32);
    return c.json(row ?? { salt: fake, iterations: ITERATIONS });
  })
  .post('/login', async (c) => {
    const { code, key } = await bodyOf(
      c,
      { code: codeText, key: anyText },
      1024,
    );
    const now = c.get('now').getTime();
    // 格式不對的金鑰不可能正確，不必計次
    if (!code || !/^[0-9a-f]{64}$/.test(key)) throw wrongPassword();
    const db = databaseOf(c.env, code);
    if (!db) await decoyQuery(c.env);
    const verifier = await hmac(c.env, `verifier|${key}`);
    const [attempt, account] = db
      ? await db.batch<{ ok?: number; tag?: string; lockedUntil?: number }>([
          attemptOf((x) => db.prepare(x), now, verifier),
          db.prepare(LOCKED_UNTIL),
        ])
      : [];
    const row = attempt?.results[0];
    if (!row) {
      const until = account?.results[0]?.lockedUntil ?? phantomLock(code, now);
      throw until > now ? locked(until, now) : wrongPassword();
    }
    if (!row.ok || !row.tag) throw wrongPassword();
    await setLogin(c, code, row.tag);
    return c.json({ code });
  });

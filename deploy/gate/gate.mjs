// 登入關卡：所有人共用一個網址。用使用者代碼與密碼登入後，只轉到這個人自己的系統。
// 不使用任何外部套件。帳號由 ./worklog 管理，一個代碼一個檔案，內容是密碼雜湊。
import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';
import { hashPassword, passwordProblem, verifyPassword } from './password.mjs';

const DAY = 86_400_000;
const SESSION_MS = 30 * DAY;
const COOKIE = '__Host-worklog';
/** 給畫面顯示「誰登入中」用，不能用來登入 */
const NAME_COOKIE = 'worklog_user';
const CODE = /^[a-z][a-z0-9]{0,19}$/;
const FREE_TRIES = 5;
const MAX_LOCK_MS = 15 * 60_000;
const MAX_WAITING = 10;
/** API 請求要說明是替誰送的：一般請求用標頭，下載連結用參數 */
const USER_HEADER = 'x-worklog-user';
const USER_PARAM = /^worklogUser=/;
/** 只對這一段連線有意義的標頭，不轉送 */
const HOP = ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade'];

export function createGate({ secret, accountsDir, upstream, now = Date.now, maxTracked = 1000 }) {
  if (!secret || secret.length < 32) throw new Error('GATE_SECRET 未設定或太短');
  const failures = new Map();
  const dummy = hashPassword('不存在的使用者也做一次相同的計算');
  let queue = Promise.resolve();
  let waiting = 0;

  const account = (code) => {
    if (!CODE.test(code)) return null;
    try {
      return readFileSync(join(accountsDir, code), 'utf8').trim() || null;
    } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw e;
    }
  };

  // 簽章包含密碼雜湊：換密碼或停用後，舊的登入立刻失效
  const sign = (code, expires, hash) =>
    createHmac('sha256', secret).update(`${code}|${expires}|${hash}`).digest('base64url');
  const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

  const session = (req) => {
    const [code, expires, mac, extra] = (cookie(req, COOKIE) ?? '').split('.');
    if (!mac || extra !== undefined || !/^\d+$/.test(expires) || Number(expires) <= now()) return null;
    const hash = account(code);
    if (!hash || !/^[\w-]+$/.test(mac) || !same(mac, sign(code, expires, hash))) return null;
    return { code, hash, expires: Number(expires), name: cookie(req, NAME_COOKIE) };
  };

  const loginCookies = (code, hash) => {
    const expires = now() + SESSION_MS;
    const age = `Path=/; Max-Age=${SESSION_MS / 1000}; Secure; SameSite=Lax`;
    return [
      `${COOKIE}=${code}.${expires}.${sign(code, expires, hash)}; ${age}; HttpOnly`,
      `${NAME_COOKIE}=${code}; ${age}`,
    ];
  };
  const clearCookies = () =>
    [COOKIE, NAME_COOKIE].map((c) => `${c}=; Path=/; Max-Age=0; Secure; SameSite=Lax`);

  /** 檢查前先計入一次失敗，同時送出大量請求也不能多試 */
  const reserveTry = (code) => {
    const f = failures.get(code) ?? { count: 0, until: 0 };
    if (f.until > now()) return Math.ceil((f.until - now()) / 60_000);
    f.count += 1;
    if (f.count >= FREE_TRIES) {
      f.until = now() + Math.min(60_000 * 2 ** (f.count - FREE_TRIES), MAX_LOCK_MS);
    }
    failures.delete(code);
    failures.set(code, f);
    if (failures.size > maxTracked) {
      // 只丟掉不存在的代碼，真實帳號的次數不會被大量亂試洗掉
      for (const key of failures.keys()) {
        if (key !== code && !account(key)) {
          failures.delete(key);
          break;
        }
      }
    }
    return 0;
  };

  // 密碼計算很耗資源，一次只做一個
  const verify = (password, hash) => {
    const result = queue.then(async () => verifyPassword(password, hash ?? (await dummy)));
    queue = result.catch(() => {});
    return result;
  };

  const login = async (req, res) => {
    const form = new URLSearchParams(await readBody(req, 4096));
    const code = (form.get('code') ?? '').trim().toLowerCase();
    const password = form.get('password') ?? '';
    const fail = (status, message) => sendPage(res, status, loginPage(code, message));
    if (!code || !password) return fail(400, '請輸入使用者代碼和密碼。');
    // 不符合規則的密碼不可能設定成功，不必計算
    if (!CODE.test(code) || passwordProblem(password)) return fail(401, '使用者代碼或密碼不正確。');
    if (waiting >= MAX_WAITING) return fail(503, '目前登入的人太多，請稍後再試。');
    const minutes = reserveTry(code);
    if (minutes) return fail(429, `輸入錯誤太多次，請 ${minutes} 分鐘後再試。`);
    const hash = account(code);
    let ok;
    waiting += 1;
    try {
      ok = await verify(password, hash);
    } finally {
      waiting -= 1;
    }
    // 等待期間可能剛換密碼或停用，以現在的帳號為準
    if (!ok || !hash || account(code) !== hash) {
      console.log(`登入失敗：${code}`);
      return fail(401, '使用者代碼或密碼不正確。');
    }
    failures.delete(code);
    console.log(`登入成功：${code}`);
    res.writeHead(303, { Location: '/', 'Set-Cookie': loginCookies(code, hash), 'Cache-Control': 'no-store' }).end();
  };

  const proxy = (req, res, user, isApi) => {
    // 同一個瀏覽器換人登入後，舊分頁送來的內容仍是前一個人的，不能交給現在登入的人
    const [path, query] = splitUrl(req.url);
    if (isApi) {
      const params = query.filter((p) => USER_PARAM.test(p));
      const claimed = [req.headers[USER_HEADER], ...params.map((p) => p.replace(USER_PARAM, ''))].filter((c) => c !== undefined);
      if (!claimed.length || claimed.some((c) => c !== user.code)) {
        return sendJson(res, 409, 'ACCOUNT_CHANGED', '這個分頁不是目前登入的人，沒有儲存。請重新載入頁面。');
      }
    }
    const rest = query.filter((p) => !USER_PARAM.test(p));
    const target = rest.length ? `${path}?${rest.join('&')}` : path;
    const headers = { ...req.headers };
    for (const h of [...HOP, 'cookie', USER_HEADER]) delete headers[h];
    const unavailable = () => {
      if (res.headersSent) return res.destroy();
      const message = '你的系統暫時沒有回應，請稍後再試。';
      if (isApi) sendJson(res, 502, 'SYSTEM_UNAVAILABLE', message);
      else sendPage(res, 502, messagePage(message));
    };
    const { hostname, port } = upstream(user.code);
    const out = http.request({ hostname, port, method: req.method, path: target, headers }, (reply) => {
      const h = { ...reply.headers };
      for (const name of HOP) delete h[name];
      delete h['set-cookie'];
      if (isApi) h['cache-control'] = 'no-store';
      // 使用中就順延登入期限，每天最多一次
      // 顯示用的 cookie 不見或不符時，開啟頁面就補回來
      const renew = user.expires - now() < SESSION_MS - DAY;
      if (renew || (!isApi && user.name !== user.code)) h['set-cookie'] = loginCookies(user.code, user.hash);
      res.writeHead(reply.statusCode, h);
      reply.on('error', () => res.destroy());
      reply.pipe(res);
    });
    out.setTimeout(120_000, () => out.destroy());
    out.on('error', unavailable);
    res.on('close', () => out.destroy());
    req.pipe(out);
  };

  const handle = async (req, res) => {
    const path = req.url.split('?')[0];
    if (path === '/gate/health') return res.writeHead(200).end('ok');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    const isApi = /^\/api(\/|$)/i.test(path);
    const isRead = req.method === 'GET' || req.method === 'HEAD';
    // 別的網站不能借用已登入的瀏覽器送出資料
    const site = req.headers['sec-fetch-site'];
    if (!isRead && site && site !== 'same-origin' && site !== 'none') {
      return sendJson(res, 403, 'CROSS_SITE', '不接受來自其他網站的操作。');
    }
    if (path === '/login') {
      if (req.method === 'POST') return login(req, res);
      if (isRead) return session(req) ? redirect(res, '/') : sendPage(res, 200, loginPage());
      return sendJson(res, 405, 'METHOD_NOT_ALLOWED', '不支援這個操作。');
    }
    if (path === '/logout') {
      if (req.method !== 'POST') return redirect(res, '/');
      return redirect(res, '/login', clearCookies());
    }
    const user = session(req);
    if (user) return proxy(req, res, user, isApi);
    if (isApi || !isRead) return sendJson(res, 401, 'LOGIN_REQUIRED', '登入已失效，請重新整理頁面再登入。');
    return redirect(res, '/login');
  };

  return http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (e.status !== 413) console.error(e);
      if (res.headersSent) return res.destroy();
      sendPage(res, e.status ?? 500, messagePage('發生錯誤，請稍後再試。'));
    });
  });
}

const cookie = (req, name) =>
  (req.headers.cookie ?? '')
    .split(/;\s*/)
    .find((c) => c.startsWith(`${name}=`))
    ?.slice(name.length + 1);

/** 參數保持原樣，不重新編碼 */
function splitUrl(url) {
  const i = url.indexOf('?');
  return i < 0 ? [url, []] : [url.slice(0, i), url.slice(i + 1).split('&')];
}

function redirect(res, to, cookies) {
  if (cookies) res.setHeader('Set-Cookie', cookies);
  res.writeHead(303, { Location: to, 'Cache-Control': 'no-store' }).end();
}

function sendJson(res, status, code, message) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify({ code, message }));
}

function sendPage(res, status, html) {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  });
  res.end(html);
}

async function readBody(req, limit) {
  let body = '';
  for await (const chunk of req.setEncoding('utf8')) {
    body += chunk;
    if (body.length > limit) throw Object.assign(new Error('內容太長'), { status: 413 });
  }
  return body;
}

const escape = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const page = (title, body) => `<!doctype html>
<html lang="zh-Hant-TW">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}｜日有作為</title>
<style>
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:#f4f6f3;color:#17231d;font:16px/1.5 'Noto Sans TC','PingFang TC','Microsoft JhengHei',system-ui,sans-serif}
main{width:100%;max-width:380px;padding:32px 24px;background:#fff;border:1px solid #d5dcd6;border-radius:8px}
h1{margin:0 0 24px;font-size:28px}
form{display:grid;gap:16px}
label{display:grid;gap:6px;font-weight:500}
input{width:100%;min-height:44px;padding:0 12px;border:1px solid #8a968f;border-radius:6px;font:inherit}
button{min-height:44px;margin-top:8px;border:0;border-radius:6px;background:#12604a;color:#fff;font:inherit;font-weight:500;cursor:pointer}
button:hover{background:#0b4032}
:focus-visible{outline:3px solid #7db8a3;outline-offset:2px}
.error{margin:0 0 16px;color:#b3321f}
</style>
</head>
<body><main><h1>日有作為</h1>${body}</main></body>
</html>`;

const loginPage = (code = '', error = '') =>
  page(
    '登入',
    `${error ? `<p class="error" role="alert">${escape(error)}</p>` : ''}
<form method="post" action="/login">
<label>使用者代碼<input name="code" value="${escape(code)}" required maxlength="40" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false"${code ? '' : ' autofocus'}></label>
<label>密碼<input name="password" type="password" required autocomplete="current-password"${code ? ' autofocus' : ''}></label>
<button>登入</button>
</form>`,
  );

const messagePage = (message) => page('無法使用', `<p class="error" role="alert">${escape(message)}</p><p><a href="/">重新整理</a></p>`);

if (import.meta.main) {
  const server = createGate({
    secret: process.env.GATE_SECRET,
    accountsDir: '/accounts',
    upstream: (code) => ({ hostname: `app-${code}`, port: 3000 }),
  });
  server.listen(8080, () => console.log('登入關卡已啟動'));
  process.on('SIGTERM', () => {
    server.close(() => process.exit(0));
    server.closeIdleConnections();
  });
}

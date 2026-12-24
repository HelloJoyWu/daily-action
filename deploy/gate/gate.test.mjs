// 執行：node --test deploy/gate/gate.test.mjs（需要 Node.js 24.2 以上）
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { createGate } from './gate.mjs';
import { hashPassword } from './password.mjs';

const dir = mkdtempSync(join(tmpdir(), 'gate-'));
const servers = [];
const ports = {};
let clock, base, seen;

const listen = async (server) => {
  servers.push(server.listen(0, '127.0.0.1'));
  await once(server, 'listening');
  return server.address().port;
};
const setPassword = async (code, pw) => writeFileSync(join(dir, code), await hashPassword(pw));
const startGate = async () => {
  const port = await listen(
    createGate({ secret: 's'.repeat(48), accountsDir: dir, now: () => clock, maxTracked: 20, upstream: (c) => ({ hostname: '127.0.0.1', port: ports[c] ?? 1 }) }),
  );
  base = `http://127.0.0.1:${port}`;
};
const call = (path, { cookie, ...init } = {}) =>
  fetch(base + path, { redirect: 'manual', ...init, headers: { ...init.headers, ...(cookie && { cookie }) } });
const login = (code, password) => call('/login', { method: 'POST', body: new URLSearchParams({ code, password }) });
const cookieOf = (res) => res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
const enter = async (code, pw) => {
  const res = await login(code, pw);
  assert.equal(res.status, 303);
  return cookieOf(res);
};

before(async () => {
  for (const code of ['amy', 'ben']) {
    ports[code] = await listen(
      http.createServer(async (req, res) => {
        let body = '';
        for await (const c of req.setEncoding('utf8')) body += c;
        seen.push({ code, url: req.url, method: req.method, headers: req.headers, body });
        res.setHeader('Set-Cookie', 'evil=1');
        res.end(`${code} 的資料`);
      }),
    );
  }
});
beforeEach(async () => {
  clock = 1_800_000_000_000;
  seen = [];
  await setPassword('amy', 'amy-password');
  await setPassword('ben', 'ben-password');
  await startGate();
});
after(() => {
  for (const s of servers) { s.closeAllConnections(); s.close(); }
  rmSync(dir, { recursive: true });
});

test('沒登入：畫面導到登入頁，API 回 401，都不會碰到系統', async () => {
  const page = await call('/daily');
  assert.equal(page.status, 303);
  assert.equal(page.headers.get('location'), '/login');
  const api = await call('/api/v1.1/works');
  assert.equal(api.status, 401);
  assert.equal((await api.json()).code, 'LOGIN_REQUIRED');
  assert.equal((await call('/api/v1.1/works', { method: 'POST', body: '{}' })).status, 401);
  assert.equal(seen.length, 0);
});

test('登入後只到自己的系統，代碼不分大小寫', async () => {
  const amy = await enter(' AMY ', 'amy-password');
  const ben = await enter('ben', 'ben-password');
  assert.equal(await (await call('/api/v1.1/works', { cookie: amy })).text(), 'amy 的資料');
  assert.equal(await (await call('/api/v1.1/works', { cookie: ben })).text(), 'ben 的資料');
});

test('用 A 的密碼進不了 B；改 cookie 的代碼也進不了', async () => {
  assert.equal((await login('ben', 'amy-password')).status, 401);
  const amy = await enter('amy', 'amy-password');
  for (const forged of [amy.replaceAll('amy', 'ben'), amy.replace(/\.\d+\./, '.9999999999999.'), '__Host-worklog=amy', '__Host-worklog=amy.1.', '__Host-worklog=../amy.9999999999999.x', 'worklog_user=amy']) {
    assert.equal((await call('/api/v1.1/works', { cookie: forged })).status, 401, forged);
  }
  assert.equal(seen.length, 0);
});

test('請求原樣轉送，登入 cookie 不會傳給系統，系統也不能設定 cookie', async () => {
  const cookie = await enter('amy', 'amy-password');
  const body = JSON.stringify({ 名稱: '測試'.repeat(200_000) });
  const res = await call('/api/v1.1/works?q=%E5%B7%A5', { cookie, method: 'POST', body, headers: { 'content-type': 'application/json' } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('set-cookie'), null);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(seen[0].url, '/api/v1.1/works?q=%E5%B7%A5');
  assert.ok(seen[0].body === body);
  assert.equal(seen[0].headers.cookie, undefined);
});

test('不存在的代碼與錯的密碼，回應相同', async () => {
  const wrong = await login('amy', 'x');
  const none = await login('zoe', 'x');
  assert.equal(none.status, wrong.status);
  assert.equal((await none.text()).replace('zoe', 'amy'), await wrong.text());
});

test('連續錯 5 次會鎖住，鎖住時正確密碼也不行；時間到可再登入', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await login('amy', 'x')).status, 401);
  assert.equal((await login('amy', 'amy-password')).status, 429);
  assert.equal((await login('ben', 'ben-password')).status, 303, '不影響別人');
  clock += 60_001;
  assert.equal((await login('amy', 'x')).status, 401);
  clock += 60_001;
  assert.equal((await login('amy', 'amy-password')).status, 429, '再錯就鎖更久');
  clock += 60_001;
  assert.equal((await login('amy', 'amy-password')).status, 303);
  assert.equal((await login('amy', 'x')).status, 401, '成功後重新計算');
});

test('同時送出大量猜測，也只能試 5 次', async () => {
  const all = await Promise.all(Array.from({ length: 30 }, () => login('amy', 'x')));
  assert.equal(all.filter((r) => r.status === 401).length, 5);
});

test('大量亂試不存在的代碼，洗不掉真實帳號的鎖定', async () => {
  for (let i = 0; i < 5; i++) await login('amy', 'x');
  for (let i = 0; i < 50; i += 10) await Promise.all(Array.from({ length: 10 }, (_, j) => login(`z${i + j}`, 'x')));
  assert.equal((await login('amy', 'amy-password')).status, 429);
});

test('換密碼或停用後，舊的登入立刻失效', async () => {
  let cookie = await enter('amy', 'amy-password');
  await setPassword('amy', 'new-password');
  assert.equal((await call('/api/x', { cookie })).status, 401);
  cookie = await enter('amy', 'new-password');
  rmSync(join(dir, 'amy'));
  assert.equal((await call('/api/x', { cookie })).status, 401);
  assert.equal((await login('amy', 'new-password')).status, 401);
});

test('30 天沒使用要重新登入，使用中會自動順延', async () => {
  const DAY = 86_400_000;
  const first = await enter('amy', 'amy-password');
  assert.equal((await call('/', { cookie: first })).headers.get('set-cookie'), null);
  clock += 20 * DAY;
  const renewed = cookieOf(await call('/', { cookie: first }));
  clock += 20 * DAY;
  assert.equal((await call('/api/x', { cookie: first })).status, 401);
  assert.equal((await call('/api/x', { cookie: renewed })).status, 200);
});

test('登出清掉 cookie；別的網站不能代為登出或送資料', async () => {
  const cookie = await enter('amy', 'amy-password');
  const cross = { 'sec-fetch-site': 'cross-site' };
  assert.equal((await call('/logout', { cookie, method: 'POST', headers: cross })).status, 403);
  assert.equal((await call('/api/x', { cookie, method: 'POST', headers: cross })).status, 403);
  const out = await call('/logout', { cookie, method: 'POST' });
  assert.equal(out.headers.get('location'), '/login');
  assert.ok(out.headers.getSetCookie().every((c) => c.includes('Max-Age=0')));
});

test('cookie 只走加密連線，且程式讀不到登入憑證', async () => {
  const [main, name] = (await login('amy', 'amy-password')).headers.getSetCookie();
  for (const part of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) assert.ok(main.includes(part), part);
  assert.match(name, /^worklog_user=amy;/);
});

test('輸入內容會跳脫，太長的內容拒絕', async () => {
  const html = await (await login('"><script>', 'x')).text();
  assert.ok(!html.includes('<script>'));
  assert.equal((await login('amy', 'x'.repeat(5000))).status, 413);
});

test('系統沒啟動時，畫面與 API 都有清楚的訊息', async () => {
  await setPassword('cat', 'cat-password');
  const cookie = await enter('cat', 'cat-password');
  assert.equal((await (await call('/api/x', { cookie })).json()).code, 'SYSTEM_UNAVAILABLE');
  const page = await call('/', { cookie });
  assert.equal(page.status, 502);
  assert.match(await page.text(), /暫時沒有回應/);
});

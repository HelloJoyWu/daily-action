// 執行：node --test deploy/gate/gate.test.mjs（需要 Node.js 24.2 以上）
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { createGate } from './gate.mjs';
import { hashPassword, passwordProblem } from './password.mjs';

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
  fetch(base + path, {
    redirect: 'manual',
    ...init,
    // 平常的分頁都會帶上自己的代碼，和 cookie 裡的一致
    headers: { 'x-worklog-user': /worklog_user=(\w+)/.exec(cookie)?.[1] ?? '', ...init.headers, ...(cookie && { cookie }) },
  });
const raw = (path, cookie) => fetch(base + path, { redirect: 'manual', headers: { cookie } });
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
  const wrong = await login('amy', 'wrong-password');
  const none = await login('zoe', 'wrong-password');
  assert.equal(none.status, wrong.status);
  assert.equal((await none.text()).replace('zoe', 'amy'), await wrong.text());
});

test('連續錯 5 次會鎖住，鎖住時正確密碼也不行；時間到可再登入', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await login('amy', 'wrong-password')).status, 401);
  assert.equal((await login('amy', 'amy-password')).status, 429);
  assert.equal((await login('ben', 'ben-password')).status, 303, '不影響別人');
  clock += 60_001;
  assert.equal((await login('amy', 'wrong-password')).status, 401);
  clock += 60_001;
  assert.equal((await login('amy', 'amy-password')).status, 429, '再錯就鎖更久');
  clock += 60_001;
  assert.equal((await login('amy', 'amy-password')).status, 303);
  assert.equal((await login('amy', 'wrong-password')).status, 401, '成功後重新計算');
});

test('同時送出大量猜測，也只能試 5 次', async () => {
  const all = await Promise.all(Array.from({ length: 30 }, () => login('amy', 'wrong-password')));
  assert.equal(all.filter((r) => r.status === 401).length, 5);
});

test('大量亂試不存在的代碼，洗不掉真實帳號的鎖定', async () => {
  for (let i = 0; i < 5; i++) await login('amy', 'wrong-password');
  for (let i = 0; i < 50; i += 10) await Promise.all(Array.from({ length: 10 }, (_, j) => login(`z${i + j}`, 'wrong-password')));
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
  const html = await (await login('"><script>', 'wrong-password')).text();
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

test('換人登入後，舊分頁的讀取、儲存、下載都會擋下，不會碰到任何人的系統', async () => {
  const ben = await enter('ben', 'ben-password');
  const oldTab = { 'x-worklog-user': 'amy' };
  for (const method of ['GET', 'POST', 'PATCH', 'DELETE']) {
    const res = await call('/api/v1.1/daily-records', { cookie: ben, method, headers: oldTab });
    assert.equal(res.status, 409, method);
    assert.equal((await res.json()).code, 'ACCOUNT_CHANGED');
  }
  assert.equal((await raw('/api/v1.1/calendar/export?month=2026-12&worklogUser=amy', ben)).status, 409);
  assert.equal((await raw('/api/v1.1/calendar/export?month=2026-12&worklogUser=ben&worklogUser=amy', ben)).status, 409);
  assert.equal((await raw('/api/v1.1/daily-records', ben)).status, 409, '沒說是誰也不行');
  assert.equal(seen.length, 0);
});

test('下載連結用參數說明是誰，參數與標頭都不會傳給系統', async () => {
  const ben = await enter('ben', 'ben-password');
  assert.equal((await raw('/api/v1.1/calendar/export?month=2026-12&worklogUser=ben', ben)).status, 200);
  assert.equal(seen[0].url, '/api/v1.1/calendar/export?month=2026-12');
  await call('/api/v1.1/works', { cookie: ben });
  assert.equal(seen[1].headers['x-worklog-user'], undefined);
});

test('顯示用的 cookie 不見或被改，重新開頁面就補回來', async () => {
  const [session] = (await enter('amy', 'amy-password')).split('; ');
  for (const cookie of [session, `${session}; worklog_user=ben`]) {
    assert.match((await raw('/daily', cookie)).headers.get('set-cookie'), /worklog_user=amy;/);
  }
});

test('密碼 10～64 個字：中文、全形與補充平面字元都以字計，合法的都能登入', async () => {
  for (const pw of ['a'.repeat(10), 'a'.repeat(64), '密'.repeat(64), '𠮷'.repeat(64), '😀'.repeat(10), 'Ａ'.repeat(64), ' 前後有空白的密碼 ']) {
    assert.equal(passwordProblem(pw), null, pw);
    await setPassword('amy', pw);
    assert.equal((await login('amy', pw)).status, 303, pw);
  }
  for (const pw of ['', 'a'.repeat(9), '𠮷'.repeat(9), 'a'.repeat(65), '𠮷'.repeat(65), 'a'.repeat(9) + '\t', '\uFFFD'.repeat(12)]) {
    assert.ok(passwordProblem(pw), pw);
    await assert.rejects(hashPassword(pw));
    if (pw) assert.equal((await login('amy', pw)).status, 401);
  }
});

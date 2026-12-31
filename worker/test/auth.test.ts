import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  deriveKey,
  ITERATIONS,
  newSalt,
  passwordProblem,
} from '../src/password-key.ts';
import { cookieOf, startApp, type App } from './support/harness.ts';

const DAY = 86_400_000;
const START = Date.parse('2026-12-29T00:00:00.000Z');
let app: App;
const at = (ms: number) => (app.state.now = new Date(START + ms).toISOString());

beforeAll(async () => {
  app = await startApp();
});
afterAll(() => app?.stop());
beforeEach(async () => {
  at(0);
  app.sessions.clear();
  await app.setPassword('amy', 'amy-password');
  await app.setPassword('ben', 'ben-password');
});

/** 所有需要登入的 API。新增 API 時加在這裡 */
const PROTECTED: [method: string, path: string][] = [
  ['GET', '/health'],
  ['GET', '/work-types'],
  ['POST', '/work-types'],
  ['PATCH', '/work-types/x'],
  ['DELETE', '/work-types/x'],
  ['GET', '/daily-records?date=2026-12-01'],
  ['POST', '/daily-records'],
  ['PATCH', '/daily-records/x'],
  ['DELETE', '/daily-records/x'],
  ['GET', '/works'],
  ['POST', '/works'],
  ['GET', '/works/unscheduled'],
  ['GET', '/works/x'],
  ['PATCH', '/works/x'],
  ['PATCH', '/works/x/status'],
  ['DELETE', '/works/x'],
  ['GET', '/works/x/daily-records'],
  ['GET', '/works/x/schedule'],
  ['POST', '/works/x/schedule/preview'],
  ['PUT', '/works/x/schedule'],
  ['GET', '/holiday-calendar/coverage'],
  ['GET', '/holiday-calendar/holidays?year=2026'],
  ['GET', '/holiday-calendar/versions'],
  ['GET', '/profile'],
  ['PATCH', '/profile'],
  ['POST', '/password'],
  ['GET', '/calendar?month=2026-12'],
  ['GET', '/calendar/export?month=2026-12'],
  ['GET', '/not-exist'],
];

describe('登入與隔離', () => {
  it.each(PROTECTED)('AUTH-04：未登入 %s %s 回 401', async (method, path) => {
    const res = await app.send(method, path, { as: null });
    expect([res.status, res.body.code]).toEqual([401, 'LOGIN_REQUIRED']);
  });

  it.each(PROTECTED)(
    'AUTH-05：以 ben 登入卻聲明 amy，%s %s 回 409',
    async (method, path) => {
      for (const headers of [
        { 'x-worklog-user': 'amy' },
        { 'x-worklog-user': '' },
      ]) {
        const res = await app.send(method, path, { as: 'ben', headers });
        expect([res.status, res.body.code]).toEqual([409, 'ACCOUNT_CHANGED']);
      }
    },
  );

  it('AUTH-05：下載連結用參數聲明；兩者矛盾或沒聲明都拒絕', async () => {
    const cookie = await app.enter('ben', 'ben-password');
    const get = async (query: string, headers = {}) =>
      (
        await app.get(`/health${query}`, {
          as: null,
          headers: { cookie, ...headers },
        })
      ).status;
    expect(await get('?worklogUser=ben')).toBe(200);
    expect(await get('?worklogUser=amy')).toBe(409);
    expect(await get('?worklogUser=ben&worklogUser=amy')).toBe(409);
    expect(await get('?worklogUser=amy', { 'x-worklog-user': 'ben' })).toBe(
      409,
    );
    expect(await get('')).toBe(409);
  });

  it('各自的資料庫：amy 建立的資料 ben 看不到', async () => {
    expect(
      (await app.post('/work-types', { name: '艾咪', color: '#112233' }))
        .status,
    ).toBe(201);
    expect((await app.get('/work-types')).body.total).toBe(1);
    expect((await app.get('/work-types', { as: 'ben' })).body.total).toBe(0);
  });

  it('AUTH-01：代碼不分大小寫；用別人的密碼不能登入', async () => {
    expect((await app.login(' AMY ', 'amy-password')).body).toEqual({
      code: 'amy',
    });
    expect((await app.login('ben', 'amy-password')).status).toBe(401);
  });

  it('AUTH-01：不存在、已停用與密碼錯誤，回應無法區分', async () => {
    const salts = [];
    for (const code of ['zoe', 'zoe', 'amy']) {
      const { body } = await app.get(`/auth/salt?code=${code}`, { as: null });
      expect(Object.keys(body).sort()).toEqual(['iterations', 'salt']);
      expect(body.salt).toHaveLength(32);
      salts.push(body.salt);
    }
    expect(salts[0]).toBe(salts[1]);
    await app.query('DELETE FROM account', [], 'ben');
    const replies = [];
    for (const code of ['amy', 'zoe', 'ben']) {
      for (let i = 0; i < 6; i++) {
        const r = await app.login(code, 'wrong-password');
        replies.push([code, i, r.status, r.text]);
      }
    }
    const [amy, zoe, ben] = [0, 6, 12].map((n) =>
      replies.slice(n, n + 6).map((r) => r.slice(1)),
    );
    expect(zoe).toEqual(amy);
    expect(ben).toEqual(amy);
    expect(amy!.map((r) => r[1])).toEqual([401, 401, 401, 401, 401, 429]);
  });

  it.each([
    '__proto__',
    'constructor',
    'SERVER_SECRET',
    'server_secret',
    '../amy',
    "a' OR 1=1",
    '',
  ])('奇怪的代碼 %j 不會出錯，也不能登入', async (code) => {
    expect(
      (
        await app.get(`/auth/salt?code=${encodeURIComponent(code)}`, {
          as: null,
        })
      ).status,
    ).toBe(200);
    const res = await app.post(
      '/auth/login',
      { code, key: 'a'.repeat(64) },
      { as: null },
    );
    expect(res.status).toBe(401);
  });

  it('AUTH-03：竄改代碼、期限、簽章或格式都不能用', async () => {
    const good = await app.enter('amy', 'amy-password');
    const [, code, expires, tag, mac] =
      /__Host-worklog=(\w+)\.(\d+)\.(\w+)\.(\w+)/.exec(good)!;
    const status = async (value: string, user = 'amy') =>
      (
        await app.get('/health', {
          as: null,
          headers: {
            cookie: `__Host-worklog=${value}`,
            'x-worklog-user': user,
          },
        })
      ).status;
    const rest = `${tag}.${mac}`;
    expect(await status(`${code}.${expires}.${rest}`)).toBe(200);
    expect(await status(`ben.${expires}.${rest}`, 'ben')).toBe(401);
    expect(await status(`${code}.${Number(expires) + 1}.${rest}`)).toBe(401);
    for (const bad of [
      '',
      'amy',
      `amy.${expires}`,
      `amy.${expires}.${tag}`,
      `amy.${expires}.${tag}.`,
      `amy.${expires}..${mac}`,
      `amy.${expires}.${mac}`,
      `amy.${expires}.${rest}.x`,
      `amy.${expires}.${'0'.repeat(32)}.${mac}`,
      `amy.${expires}.${tag}.${mac!.slice(1)}`,
      `amy.1e99.${rest}`,
      `amy.-1.${rest}`,
      `AMY.${expires}.${rest}`,
    ]) {
      expect(await status(bad), bad).toBe(401);
    }
  });

  it('AUTH-03：換密碼或停用後，舊的登入立刻失效', async () => {
    const cookie = await app.enter('amy', 'amy-password');
    const status = async () =>
      (
        await app.get('/health', {
          as: null,
          headers: { cookie, 'x-worklog-user': 'amy' },
        })
      ).status;
    expect(await status()).toBe(200);
    await app.setPassword('amy', 'another-password');
    expect(await status()).toBe(401);
    expect((await app.login('amy', 'amy-password')).status).toBe(401);
    await app.query('DELETE FROM account');
    expect(await status()).toBe(401);
  });

  it('AUTH-03：失效後，每一支 API 的正常請求都讀不到也寫不進去', async () => {
    const type = (
      await app.post('/work-types', { name: '原本', color: '#112233' })
    ).body;
    const record = (
      await app.post('/daily-records', {
        date: '2026-12-01',
        durationHours: 1,
        content: '機密內容',
      })
    ).body;
    const calendar = await app.importYear(2026);
    const newWork = {
      workTypeId: type.id,
      title: '機密內容',
      estimatedDurationDays: 1,
      outputModes: ['ADD'],
    };
    const work = `/works/${(await app.post('/works', newWork)).body.id}`;
    const cookie = await app.enter('amy', 'amy-password');
    const tables = () =>
      Promise.all(
        [
          'profile',
          'work_type',
          'work',
          'work_output_mode',
          'planned_date',
          'daily_record',
          'batch_guard',
          'session_guard',
        ].map((t) => app.query(`SELECT * FROM ${t}`)),
      );
    const before = await tables();
    const requests: [string, string, unknown?][] = [
      ['GET', '/health'],
      ['GET', '/work-types'],
      ['POST', '/work-types', { name: '新的', color: '#000000' }],
      ['PATCH', `/work-types/${type.id}`, { name: '改掉' }],
      ['DELETE', `/work-types/${type.id}`],
      ['GET', '/daily-records?date=2026-12-01'],
      [
        'POST',
        '/daily-records',
        { date: '2026-12-02', durationHours: 1, content: 'x' },
      ],
      ['PATCH', `/daily-records/${record.id}`, { version: 1, content: 'x' }],
      ['DELETE', `/daily-records/${record.id}`, { version: 1 }],
      ['GET', '/works'],
      ['POST', '/works', newWork],
      ['GET', '/works/unscheduled'],
      ['GET', work],
      ['PATCH', work, { version: 1, title: 'x', outputModes: ['UPDATE'] }],
      ['PATCH', `${work}/status`, { version: 1, status: 'COMPLETED' }],
      ['DELETE', work, { version: 1 }],
      ['GET', `${work}/daily-records`],
      ['GET', `${work}/schedule`],
      [
        'POST',
        `${work}/schedule/preview`,
        { version: 1, startDate: '2026-12-01', estimatedDurationDays: 1 },
      ],
      [
        'PUT',
        `${work}/schedule`,
        {
          version: 1,
          mode: 'MANUAL',
          dates: [{ date: '2026-12-01' }],
          calendarVersions: [{ year: 2026, versionId: calendar }],
        },
      ],
      ['GET', '/holiday-calendar/coverage'],
      ['GET', '/holiday-calendar/holidays?year=2026'],
      ['GET', '/holiday-calendar/versions'],
      ['GET', '/profile'],
      ['PATCH', '/profile', { displayName: 'x' }],
      [
        'POST',
        '/password',
        {
          currentKey: await app.keyFor('amy', 'amy-password'),
          salt: '0'.repeat(32),
          key: '0'.repeat(64),
        },
      ],
      ['GET', '/calendar?month=2026-12'],
      ['GET', '/calendar/export?month=2026-12'],
    ];
    // 新增 API 時兩份清單要一起更新
    expect(requests).toHaveLength(PROTECTED.length - 1);
    const attempt = async () => {
      for (const [method, path, body] of requests) {
        const res = await app.send(method, path, {
          as: null,
          body,
          headers: { cookie, 'x-worklog-user': 'amy' },
        });
        expect([method, path, res.status, res.body.code]).toEqual([
          method,
          path,
          401,
          'LOGIN_REQUIRED',
        ]);
        expect(res.text).not.toContain('機密內容');
        // 清掉失效的登入，重新整理才會回到登入頁
        expect(res.cookies).toHaveLength(2);
        expect(res.cookies.every((x) => x.includes('Max-Age=0'))).toBe(true);
      }
      expect(await tables()).toEqual(before);
    };
    at(5 * DAY); // 已到順延時間，失效的登入也不能換到新的憑證
    await app.setPassword('amy', 'another-password');
    await attempt();
    await app.query("UPDATE account SET session_tag = ''");
    await attempt();
    await app.query('DELETE FROM account');
    await attempt();
  });

  it('30 天沒使用要重新登入；使用中每天順延一次', async () => {
    const first = await app.login('amy', 'amy-password');
    const use = (cookie: string) =>
      app.get('/health', {
        as: null,
        headers: { cookie, 'x-worklog-user': 'amy' },
      });
    at(DAY / 2);
    expect((await use(cookieOf(first))).cookies).toEqual([]);
    at(20 * DAY);
    const renewed = cookieOf(await use(cookieOf(first)));
    expect(renewed).toContain('__Host-worklog=amy.');
    at(40 * DAY);
    expect((await use(cookieOf(first))).status).toBe(401);
    expect((await use(renewed)).status).toBe(200);
  });

  it('cookie 只走加密連線，程式讀不到登入憑證；登出會清除', async () => {
    const [main, name] = (await app.login('amy', 'amy-password')).cookies;
    for (const part of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/'])
      expect(main).toContain(part);
    expect(main).not.toContain('Domain');
    expect(name).toMatch(/^worklog_user=amy;/);
    expect(name).not.toContain('HttpOnly');
    const out = await app.post('/logout', undefined, { as: null, root: true });
    expect([out.status, out.headers.get('location')]).toEqual([303, '/login']);
    expect(out.cookies).toHaveLength(2);
    expect(out.cookies.every((c) => c.includes('Max-Age=0'))).toBe(true);
  });

  it('別的網站不能代為登入、登出或寫入', async () => {
    const headers = { 'sec-fetch-site': 'cross-site' };
    for (const [path, as, root] of [
      ['/auth/login', null],
      ['/logout', null, true],
      ['/work-types', 'amy'],
    ] as [string, string | null, boolean?][]) {
      const res = await app.post(
        path,
        { name: 'X', color: '#000000' },
        { as, headers, root },
      );
      expect([res.status, res.body.code]).toEqual([403, 'CROSS_SITE']);
    }
  });

  it('所有回應都不快取、不供搜尋引擎收錄，包含錯誤', async () => {
    for (const path of ['/health', '/not-exist', '/daily-records']) {
      const { headers } = await app.get(path);
      expect(headers.get('cache-control')).toBe('no-store');
      expect(headers.get('x-robots-tag')).toContain('noindex');
    }
  });
});

describe('AUTH-02：連續輸錯', () => {
  it('5 次後鎖住，正確密碼也不行；到期後再錯就鎖更久，最多 15 分鐘', async () => {
    const existing = await app.enter('amy', 'amy-password');
    let t = 0;
    for (let i = 0; i < 5; i++)
      expect((await app.login('amy', 'wrong-password')).status).toBe(401);
    for (const minutes of [1, 2, 4, 8, 15, 15]) {
      at(t + minutes * 60_000 - 1);
      expect((await app.login('amy', 'amy-password')).body.code).toBe(
        'LOGIN_LOCKED',
      );
      t += minutes * 60_000;
      at(t);
      expect((await app.login('amy', 'wrong-password')).status).toBe(401);
    }
    expect((await app.login('ben', 'ben-password')).status).toBe(200);
    const used = await app.get('/health', {
      as: null,
      headers: { cookie: existing, 'x-worklog-user': 'amy' },
    });
    expect(used.status).toBe(200);
    at(t + 15 * 60_000);
    expect((await app.login('amy', 'amy-password')).status).toBe(200);
    for (let i = 0; i < 4; i++)
      expect((await app.login('amy', 'wrong-password')).status).toBe(401);
    expect((await app.login('amy', 'amy-password')).status).toBe(200);
  });

  it('同時送出大量猜測，也只有 5 次有效', async () => {
    const key = await app.keyFor('amy', 'wrong-password');
    const all = await Promise.all(
      Array.from({ length: 40 }, () =>
        app.post('/auth/login', { code: 'amy', key }, { as: null }),
      ),
    );
    expect(all.filter((r) => r.status === 401)).toHaveLength(5);
    expect(all.filter((r) => r.status === 429)).toHaveLength(35);
  });
});

describe('自己改密碼', () => {
  const change = async (
    current: string,
    next: string,
    o: { cookie?: string } = {},
  ) => {
    const salt = newSalt();
    const body = {
      currentKey: await app.keyFor('amy', current),
      salt,
      key: await deriveKey(next, salt, ITERATIONS),
    };
    return app.post('/password', body, {
      as: null,
      headers: {
        'x-worklog-user': 'amy',
        cookie: o.cookie ?? (await app.enter('amy', 'amy-password')),
      },
    });
  };
  const works = async (cookie: string) =>
    (
      await app.get('/health', {
        as: null,
        headers: { cookie, 'x-worklog-user': 'amy' },
      })
    ).status === 200;

  it('改完用新密碼登入；這個瀏覽器不必重新登入，其他裝置立刻失效', async () => {
    const [mine, other] = [
      await app.enter('amy', 'amy-password'),
      await app.enter('amy', 'amy-password'),
    ];
    // 登入兩天後：每日順延不能把舊的登入蓋回來
    at(2 * DAY);
    const res = await change('amy-password', '我的新密碼-好記', {
      cookie: mine,
    });
    expect([res.status, res.cookies.length]).toEqual([204, 2]);
    expect(await works(cookieOf(res))).toBe(true);
    expect(await works(mine)).toBe(false);
    expect(await works(other)).toBe(false);
    expect((await app.login('amy', 'amy-password')).status).toBe(401);
    // 測試工具會減少計算次數，這裡要照後端回傳的正式次數
    const { salt, iterations } = (
      await app.get('/auth/salt?code=amy', { as: null })
    ).body;
    expect(iterations).toBe(ITERATIONS);
    const key = await deriveKey('我的新密碼-好記', salt, iterations);
    const login = { code: 'amy', key };
    expect((await app.post('/auth/login', login, { as: null })).status).toBe(
      200,
    );
    expect((await app.login('ben', 'ben-password')).status).toBe(200);
  });

  it('目前的密碼不對：不改變；錯 5 次後正確的也不行，登入也一起鎖住', async () => {
    const cookie = await app.enter('amy', 'amy-password');
    const before = await app.query('SELECT salt, verifier FROM account');
    for (let i = 0; i < 5; i++) {
      const res = await change('wrong-password', 'new-password', { cookie });
      expect([res.status, res.body.code]).toEqual([422, 'PASSWORD_INCORRECT']);
      expect(res.cookies).toEqual([]);
    }
    const res = await change('amy-password', 'new-password', { cookie });
    expect([res.status, res.body.code]).toEqual([429, 'LOGIN_LOCKED']);
    expect((await app.login('amy', 'amy-password')).status).toBe(429);
    expect(await app.query('SELECT salt, verifier FROM account')).toEqual(
      before,
    );
    expect(await works(cookie)).toBe(true);
  });

  it('同時改兩次只有一次成功', async () => {
    const cookie = await app.enter('amy', 'amy-password');
    const all = await Promise.all(
      ['first-password', 'second-password'].map((p) =>
        change('amy-password', p, { cookie }),
      ),
    );
    expect(all.map((r) => r.status).sort()).toEqual([204, 401]);
  });

  it.each([
    {},
    { salt: 'x' },
    { key: 'A'.repeat(64) },
    { key: null },
    { password: 'x' },
  ])('%j 回 400', async (extra) => {
    const good = { currentKey: '0'.repeat(64), salt: '0'.repeat(32) };
    const res = await app.post('/password', { ...good, ...extra });
    expect([res.status, res.body.code]).toEqual([400, 'VALIDATION_ERROR']);
  });

  it('前端的密碼計算與後端完全相同', () => {
    const read = (path: string) =>
      readFileSync(new URL(path, import.meta.url), 'utf8');
    const strip = (s: string) => s.replace(/[\s,]/g, '');
    expect(strip(read('../../frontend/src/app/core/password-key.ts'))).toBe(
      strip(read('../src/password-key.ts')),
    );
  });
});

describe('AUTH-08：密碼規則', () => {
  it.each([
    'a'.repeat(10),
    'a'.repeat(64),
    '密'.repeat(64),
    '𠮷'.repeat(64),
    'Ａ'.repeat(64),
    ' 前後有空白的密碼 ',
  ])('%s 可以設定並登入', async (password) => {
    expect(passwordProblem(password)).toBeNull();
    await app.setPassword('amy', password);
    expect((await app.login('amy', password)).status).toBe(200);
  });
  it.each([
    '',
    'a'.repeat(9),
    '𠮷'.repeat(9),
    'a'.repeat(65),
    '𠮷'.repeat(65),
    'a'.repeat(9) + '\t',
    '\uFFFD'.repeat(12),
  ])('%j 不能設定', (password) =>
    expect(passwordProblem(password)).toBeTruthy(),
  );
  it('正式計算次數可以執行，結果與已知答案相同', async () => {
    // 已知答案由 node:crypto 的 pbkdf2 獨立計算
    const { pbkdf2Sync } = await import('node:crypto');
    const salt = '0123456789abcdef0123456789abcdef';
    expect(await deriveKey('ｐassword-密碼', salt, ITERATIONS)).toBe(
      pbkdf2Sync('password-密碼', salt, ITERATIONS, 32, 'sha256').toString(
        'hex',
      ),
    );
  });
});

import { readdirSync, readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LATEST_MIGRATION } from '../src/app.ts';
import { AppError, toAppError } from '../src/errors.ts';
import { SessionDb } from '../src/session-db.ts';
import { isValidIsoDate, taiwanToday } from '../src/taiwan-date.ts';
import { startApp, type App } from './support/harness.ts';

describe('系統狀態', () => {
  let app: App;
  beforeAll(async () => {
    app = await startApp(['amy']);
  });
  afterAll(() => app?.stop());

  it('正常；資料庫結構較舊時顯示尚未更新', async () => {
    app.state.now = '2026-12-28T16:00:00.000Z';
    expect((await app.get('/health')).body).toEqual({
      status: 'ok',
      database: 'up',
      pendingMigrations: false,
      taiwanToday: '2026-12-29',
      apiVersion: 'v1.1',
    });
    await app.query('DELETE FROM d1_migrations');
    expect((await app.get('/health')).body).toMatchObject({
      status: 'degraded',
      pendingMigrations: true,
    });
  });
});

it('沒有登入標記時不能建立資料庫連線物件', () => {
  expect(() => new SessionDb({} as D1Database, '')).toThrow('登入已失效');
});

it('LATEST_MIGRATION 與 migrations 資料夾一致', () => {
  expect(
    readdirSync(new URL('../migrations', import.meta.url))
      .sort()
      .at(-1),
  ).toBe(LATEST_MIGRATION);
});

it('正式入口不含測試用的時間設定', () => {
  expect(
    readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8'),
  ).not.toContain('x-test-now');
});

it('台灣日期與 Intl 的結果相同', () => {
  const format = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' });
  for (
    let t = Date.UTC(2020, 0, 1);
    t < Date.UTC(2032, 0, 1);
    t += 7 * 3_600_000 + 1
  ) {
    const now = new Date(t);
    if (taiwanToday(now) !== format.format(now))
      throw new Error(now.toISOString());
  }
  expect(taiwanToday(new Date('2026-12-31T15:59:59.999Z'))).toBe('2026-12-31');
  expect(taiwanToday(new Date('2026-12-31T16:00:00.000Z'))).toBe('2027-01-01');
});

it.each([
  ['2024-02-29', true],
  ['2026-02-29', false],
  ['1000-01-01', true],
  ['0999-12-31', false],
  ['9999-12-31', true],
  ['2026-1-1', false],
  ['2026-13-01', false],
  [' 2026-01-01', false],
])('日期 %s 有效：%s', (value, valid) =>
  expect(isValidIsoDate(value)).toBe(valid),
);

describe('錯誤轉換', () => {
  it('資料庫忙碌且確定沒有執行：503，可重試', () => {
    const e = toAppError(
      new Error('D1_ERROR: D1 DB is overloaded. Requests queued for too long.'),
    );
    expect([e.status, e.code]).toEqual([503, 'TRANSACTION_RETRY_REQUIRED']);
  });
  it('連線中斷等無法確定是否寫入的錯誤，不能說「未儲存」', () => {
    const e = toAppError(new Error('D1_ERROR: Network connection lost.'));
    expect(e.status).toBe(500);
    expect(e.message).not.toContain('未儲存');
  });
  it.each([
    [
      "Your account has exceeded D1's free tier daily row read limit. Upgrade to a paid plan or wait until tomorrow (midnight UTC) to continue.",
      503,
      '早上 8 點',
    ],
    [
      'Your account has reached its daily D1 Free tier row write limit.',
      503,
      '早上 8 點',
    ],
    ['Exceeded maximum DB size.', 507, '通知管理者'],
  ])('LIM-01：%s', (message, status, text) => {
    const e = toAppError(new Error(`D1_ERROR: ${message}`));
    expect(e.status).toBe(status);
    expect(e.message).toContain(text);
  });
  it('已知錯誤原樣回傳', () => {
    const known = new AppError(404, 'X', 'x');
    expect(toAppError(known)).toBe(known);
  });
});

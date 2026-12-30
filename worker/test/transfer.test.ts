/** 還原備份與搬移舊資料的 SQL。實際的指令流程另以本機模擬器與真實 MariaDB 驗證 */
import { randomUUID } from 'node:crypto';
import { unstable_splitSqlQuery as splitSql } from 'wrangler';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  backupText,
  COUNTS_SQL,
  importLegacySql,
  literal,
  readTrailer,
  restoreSql,
  TABLES,
  TRIGGERS_SQL,
  type BackupInfo,
  type Counts,
  type Legacy,
  type Row,
  type Table,
} from '../scripts/transfer.ts';
import { startApp, type App } from './support/harness.ts';

let app: App;
let triggers: { name: string; sql: string }[];
const T = '2026-12-23 01:02:03.456';
const ISO = '2026-12-23T01:02:03.456Z';

const all = async () =>
  Object.fromEntries(
    await Promise.all(
      [...TABLES, 'batch_guard'].map(async (t) => [
        t,
        (await app.query<Row>(`SELECT * FROM ${t}`)).sort((a, b) =>
          JSON.stringify(a) < JSON.stringify(b) ? -1 : 1,
        ),
      ]),
    ),
  ) as Record<string, Row[]>;
/** 與 wrangler 相同：拆成敘述後一次送出，全部成功或全部退回 */
const run = (sql: string) => app.batch(splitSql(sql));
const counts = async () => (await app.query<Counts>(COUNTS_SQL))[0]!;

beforeAll(async () => {
  app = await startApp(['amy']);
  triggers = await app.query(TRIGGERS_SQL);
});
afterAll(() => app?.stop());
beforeEach(async () => {
  for (const t of TABLES) await app.query(`DELETE FROM ${t}`);
});
const expectRulesIntact = async () => {
  expect(await app.query(TRIGGERS_SQL)).toEqual(triggers);
  const [date, work] = ['2026-12-01', randomUUID()];
  const res = await app.post('/daily-records', {
    workId: work,
    date,
    durationHours: 1,
    content: 'x',
  });
  expect(res.status).toBe(404);
};

const V = { old: randomUUID(), current: randomUUID() };
const [TYPE, LIVE, GONE] = [randomUUID(), randomUUID(), randomUUID()];
const work = (id: string, extra: Row = {}): Row => ({
  id,
  work_type_id: TYPE,
  title: "It's; 修改\nBOM 😀",
  start_date: null,
  estimated_duration_days: 5,
  status: 'IN_PROGRESS',
  completed_at: null,
  created_at: T,
  updated_at: T,
  deleted_at: null,
  version: 3,
  ...extra,
});
const record = (work_id: string | null, duration_hour: string): Row => ({
  id: randomUUID(),
  work_id,
  date: '2026-12-22',
  duration_hour,
  content: "第一行\n'第二行';-- \\n \\\\ \t\r\n結尾 ",
  version: 2,
  created_at: T,
  updated_at: T,
});
const version = (id: string, checksum: string, is_active: number): Row => ({
  id,
  year: 2026,
  source_name: 's',
  source_url: null,
  source_file_name: 'f',
  fetched_at: T,
  checksum_sha256: checksum,
  day_count: 1,
  coverage_start: '2026-01-01',
  coverage_end: '2026-12-31',
  is_complete: 1,
  is_active,
  imported_at: T,
});
const planned = (calendar_version_id: string | null, extra: Row = {}): Row => ({
  id: randomUUID(),
  work_id: LIVE,
  date: '2026-12-24',
  state: 'ACTIVE',
  source: calendar_version_id ? 'AUTO' : 'MANUAL',
  holiday_override: 0,
  unverified_confirmed: 0,
  calendar_version_id,
  cancel_reason: null,
  cancelled_at: null,
  created_at: T,
  updated_at: T,
  ...extra,
});
/** 含未關聯紀錄、已刪除工作（同一天超過 24 小時）、已取消排程 */
const legacy = (change: Partial<Legacy> = {}): Legacy => ({
  work_type: [
    {
      id: TYPE,
      name: 'Résumé',
      color: '#1e88e5',
      created_at: T,
      updated_at: T,
    },
  ],
  work: [
    work(LIVE),
    work(GONE, {
      deleted_at: T,
      status: 'COMPLETED',
      completed_at: T,
      start_date: '2026-12-01',
    }),
  ],
  work_output_mode: [{ work_id: LIVE, mode: 'ADD' }],
  holiday_calendar_version: [
    version(V.old, 'aaa', 0),
    version(V.current, 'bbb', 1),
  ],
  holiday_calendar_day: [
    { version_id: V.old, date: '2026-01-01', is_holiday: 1, note: '' },
    { version_id: V.current, date: '2026-01-01', is_holiday: 1, note: '' },
  ],
  planned_date: [
    planned(V.old),
    planned(V.current, { date: '2026-12-25' }),
    planned(null, {
      state: 'CANCELLED',
      cancel_reason: 'USER_REMOVED',
      cancelled_at: T,
    }),
  ],
  daily_record: [
    record(LIVE, '23.9'),
    record(null, '0.1'),
    record(GONE, '20.0'),
  ],
  dayTotals: [{ date: '2026-12-22', tenths: 440 }],
  ...change,
});

describe('搬移舊資料', () => {
  it('IMP-01：全部內容搬過去；時間、時數、名稱鍵轉換正確；規則仍有效', async () => {
    const source = legacy();
    const { sql, counts: expected } = importLegacySql(source, [], triggers);
    await run(sql);
    expect(await counts()).toEqual(expected);
    const now = await all();
    expect(now.batch_guard).toEqual([]);
    expect(now.work_type).toEqual([
      {
        id: TYPE,
        name: 'Résumé',
        name_key: 'résumé',
        color: '#1E88E5',
        created_at: ISO,
        updated_at: ISO,
      },
    ]);
    const gone = now.work!.find((w) => w.id === GONE);
    expect(gone).toEqual({
      ...source.work[1],
      completed_at: ISO,
      created_at: ISO,
      updated_at: ISO,
      deleted_at: ISO,
    });
    expect(new Map(now.daily_record!.map((r) => [r.id, r.tenths]))).toEqual(
      new Map([239, 1, 200].map((n, i) => [source.daily_record[i]!.id, n])),
    );
    expect(now.daily_record![0]!.content).toBe(
      "第一行\n'第二行';-- \\n \\\\ \t\r\n結尾 ",
    );
    expect(now.planned_date).toHaveLength(3);
    const day = await app.get('/daily-records?date=2026-12-22');
    expect(day.body).toMatchObject({ totalHours: 24, remainingHours: 0 });
    await expectRulesIntact();
  });

  it('假日：內容相同的沿用新系統的版本，只有舊系統有的才搬', async () => {
    const mine = randomUUID();
    await app.query(
      `INSERT INTO holiday_calendar_version VALUES (?, 2026, 's', NULL, 'f', 't', 'bbb', 1, '2026-01-01', '2026-12-31', 1, 1, 't')`,
      [mine],
    );
    const source = legacy({
      // 舊系統啟用的是 aaa，新系統已啟用 bbb：以新系統為準
      holiday_calendar_version: [
        version(V.old, 'aaa', 1),
        version(V.current, 'bbb', 0),
      ],
    });
    const existing = [{ id: mine, year: 2026, checksum: 'bbb', isActive: 1 }];
    await run(importLegacySql(source, existing, triggers).sql);
    const now = await all();
    expect(
      now
        .holiday_calendar_version!.map((v) => [v.id, v.is_active])
        .sort((a, b) => Number(a[1]) - Number(b[1])),
    ).toEqual([
      [V.old, 0],
      [mine, 1],
    ]);
    expect(now.holiday_calendar_day!.map((d) => d.version_id)).toEqual([V.old]);
    const versionOf = new Map(
      now.planned_date!.map((p) => [p.id, p.calendar_version_id]),
    );
    expect(source.planned_date.map((p) => versionOf.get(p.id!))).toEqual([
      V.old,
      mine,
      null,
    ]);
  });

  it.each<[string, Partial<Legacy>]>([
    [
      '每日時數與舊系統不同',
      { dayTotals: [{ date: '2026-12-22', tenths: 441 }] },
    ],
    ['少了一天', { dayTotals: [] }],
    [
      '可見紀錄單日超過 24 小時',
      {
        daily_record: [record(LIVE, '24.0'), record(null, '0.1')],
        dayTotals: [{ date: '2026-12-22', tenths: 241 }],
      },
    ],
    ['所屬工作不存在', { work: [work(GONE)] }],
    ['有效排程重複', { planned_date: [planned(null), planned(null)] }],
  ])('IMP-02：%s，全部退回且規則仍有效', async (_, change) => {
    const before = await all();
    const { sql } = importLegacySql(legacy(change), [], triggers);
    await expect(run(sql)).rejects.toThrow();
    expect(await all()).toEqual(before);
    await expectRulesIntact();
  });

  it('IMP-02：目標已有資料就停止，不改變', async () => {
    await app.post('/work-types', { name: 'A', color: '#000000' });
    const before = await all();
    await expect(
      run(importLegacySql(legacy(), [], triggers).sql),
    ).rejects.toThrow('batch_guard');
    expect(await all()).toEqual(before);
  });

  it('空的舊系統也能搬；太長或含空字元時先停止', async () => {
    const empty = Object.fromEntries(
      Object.keys(legacy()).map((k) => [k, []]),
    ) as unknown as Legacy;
    // 先設定好名稱再搬移，名稱不受影響
    await app.patch('/profile', { displayName: '小喬' });
    await run(importLegacySql(empty, [], triggers).sql);
    expect((await app.get('/profile')).body.displayName).toBe('小喬');
    const long = { ...record(null, '1.0'), content: '字'.repeat(40_000) };
    expect(() =>
      importLegacySql(legacy({ daily_record: [long] }), [], triggers),
    ).toThrow('太長');
    expect(() => literal('a\0b')).toThrow('空字元');
  });
});

describe('還原備份', () => {
  const dump = async (change: Partial<BackupInfo> = {}) =>
    backupText((await all()) as Record<Table, Row[]>, {
      ...(await info()),
      ...change,
    });
  const info = async () => ({
    code: 'amy',
    createdAt: ISO,
    migration: '0003_profile.sql',
    counts: await counts(),
  });

  it('OPS-03：回到備份時的內容，不影響登入', async () => {
    await run(importLegacySql(legacy(), [], triggers).sql);
    const saved = await all();
    const account = await app.query('SELECT * FROM account');
    const text = await dump();
    await app.query('DELETE FROM daily_record');
    await app.post('/work-types', { name: '之後新增', color: '#000000' });
    await run(restoreSql(text, readTrailer(text), triggers));
    expect(await all()).toEqual(saved);
    expect(await app.query('SELECT * FROM account')).toEqual(account);
    await expectRulesIntact();
  });

  it('個人設定一併還原；沒有這張表的舊備份也能用', async () => {
    await app.patch('/profile', { displayName: '小喬' });
    const text = await dump();
    await app.patch('/profile', { displayName: '改過' });
    await run(restoreSql(text, readTrailer(text), triggers));
    expect((await app.get('/profile')).body.displayName).toBe('小喬');

    const { profile: _, ...older } = (await info()).counts;
    const old = '-- 沒有任何資料';
    await run(
      restoreSql(old, { ...(await info()), counts: older as Counts }, triggers),
    );
    expect(await counts()).toMatchObject({ profile: 0 });
  });

  it('筆數不符或內容有誤時全部退回', async () => {
    await run(importLegacySql(legacy(), [], triggers).sql);
    const good = await info();
    const text = await dump();
    const before = await all();
    const wrong = { ...good, counts: { ...good.counts, daily_record: 9 } };
    await expect(run(restoreSql(text, wrong, triggers))).rejects.toThrow();
    await expect(
      run(restoreSql(`${text}\nINSERT INTO nope VALUES (1);`, good, triggers)),
    ).rejects.toThrow();
    expect(await all()).toEqual(before);
    await expectRulesIntact();
  });

  it('不完整的檔案不接受', () => {
    expect(() => readTrailer('INSERT INTO work VALUES (1);\n')).toThrow(
      '不完整',
    );
    expect(() => readTrailer('')).toThrow('不完整');
  });
});

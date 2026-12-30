/**
 * 移植自 backend 的 holiday-calendar、schema-and-holiday 整合測試與 CSV 單元測試。
 * 假日資料為自製測試資料，不是官方日曆。
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildSyntheticCalendarCsv } from '../scripts/synthetic-calendar.ts';
import {
  CalendarParseError,
  DEFAULT_SOURCE_NAME,
  parseOfficialCalendarCsv,
} from '../src/holiday-csv.ts';
import { expectStatus, startApp, type App } from './support/harness.ts';

let app: App;
beforeAll(async () => {
  app = await startApp(['amy']);
});
afterAll(() => app?.stop());
beforeEach(async () => {
  app.state.now = '2026-12-31T16:00:00.000Z';
  for (const t of ['planned_date', 'work', 'work_type'])
    await app.query(`DELETE FROM ${t}`);
  await app.query('DELETE FROM holiday_calendar_version');
});
const get = (path: string) => app.get(`/holiday-calendar${path}`);
const versions = () =>
  app.query('SELECT * FROM holiday_calendar_version ORDER BY id');

describe('放假日', () => {
  it('缺資料或不完整的年度回 versionId=null', async () => {
    await app.importYear(2028, { omit: ['2028-06-01'] });
    for (const year of [2028, 2029])
      expect((await get(`/holidays?year=${year}`)).body).toEqual({
        year,
        versionId: null,
        holidays: [],
      });
  });

  it('回傳目前版本的放假日與名稱，不含補班週六與平日', async () => {
    await app.importYear(2026, { holidays: { '2026-10-26': '舊' } });
    const current = await app.importYear(2026, {
      holidays: { '2026-12-25': "行憲'紀念日" },
      makeupWorkdays: { '2026-10-31': '補班' },
    });
    const { body } = expectStatus(await get('/holidays?year=2026'), 200);
    expect(body.versionId).toBe(current);
    expect(body.holidays).toContainEqual({
      date: '2026-12-25',
      note: "行憲'紀念日",
    });
    expect(body.holidays).toContainEqual({ date: '2026-12-26', note: '' });
    const dates = body.holidays.map((h: { date: string }) => h.date);
    expect(dates).toEqual([...dates].sort());
    for (const d of ['2026-10-26', '2026-10-31', '2026-12-24'])
      expect(dates).not.toContain(d);
  });

  it.each(['', '?year=', '?year=26', '?year=abc', '?year=2026&x=1'])(
    '%s 回 400',
    async (qs) => {
      const res = await get(`/holidays${qs}`);
      expect([res.status, res.body.code]).toEqual([400, 'VALIDATION_ERROR']);
    },
  );
});

describe('涵蓋年度與匯入紀錄', () => {
  it('依年度排序、去除重複；未指定時為台灣今年', async () => {
    const id = await app.importYear(2027);
    const { body } = await get('/coverage?years=2027,2026,2027');
    expect(body).toEqual([
      {
        year: 2026,
        available: false,
        versionId: null,
        sourceName: null,
        fetchedAt: null,
        checksumSha256: null,
      },
      {
        year: 2027,
        available: true,
        versionId: id,
        sourceName: DEFAULT_SOURCE_NAME,
        fetchedAt: expect.any(String) as string,
        checksumSha256: expect.stringMatching(/^[0-9a-f]{64}$/) as string,
      },
    ]);
    // 台灣已是 2027-01-01，UTC 仍是 2026 年
    expect((await get('/coverage')).body).toMatchObject([{ year: 2027 }]);
    for (const qs of ['abc', '', '1899', '2026,', '3000'])
      expect((await get(`/coverage?years=${qs}`)).status).toBe(400);
  });

  it('列出所有版本，含不完整與已停用', async () => {
    const old = await app.importYear(2026);
    const current = await app.importYear(2026);
    const partial = await app.importYear(2027, { omit: ['2027-12-31'] });
    const { body } = expectStatus(await get('/versions'), 200);
    const flags = new Map(
      body.map((v: Record<string, unknown>) => [
        v.id,
        [v.year, v.isComplete, v.isActive, v.dayCount],
      ]),
    );
    expect(flags).toEqual(
      new Map([
        [old, [2026, true, false, 365]],
        [current, [2026, true, true, 365]],
        [partial, [2027, false, false, 364]],
      ]),
    );
    expect(body.at(-1)).toMatchObject({
      id: partial,
      coverageStart: '2027-01-01',
      coverageEnd: '2027-12-30',
      sourceFileName: "it's.csv",
      sourceUrl: null,
    });
  });
});

describe('匯入', () => {
  it('OPS-05：重複匯入相同檔案沒有任何改變，不會重新啟用舊版本', async () => {
    const csv = buildSyntheticCalendarCsv(2026);
    await app.importCsv(csv);
    const once = await versions();
    await app.importCsv(csv);
    expect(await versions()).toEqual(once);
    await app.importYear(2026);
    const twice = await versions();
    await app.importCsv(csv);
    expect(await versions()).toEqual(twice);
    expect(
      await app.query('SELECT COUNT(*) AS n FROM holiday_calendar_day'),
    ).toEqual([{ n: 730 }]);
  });

  it('新版本取代舊版本，已存排程仍指向原版本', async () => {
    const old = await app.importYear(2026);
    const [type, work] = [randomUUID(), randomUUID()];
    await app.query(
      `INSERT INTO work_type VALUES (?, 'T', 't', '#000000', 't', 't')`,
      [type],
    );
    await app.query(
      `INSERT INTO work (id, work_type_id, title, estimated_duration_days, created_at, updated_at)
       VALUES (?, ?, 'W', 1, 't', 't')`,
      [work, type],
    );
    await app.query(
      `INSERT INTO planned_date (id, work_id, date, source, calendar_version_id, created_at, updated_at)
       VALUES (?, ?, '2026-10-27', 'AUTO', ?, 't', 't')`,
      [randomUUID(), work, old],
    );
    const before = await app.query('SELECT * FROM planned_date');
    await app.importYear(2026, { holidays: { '2026-10-27': '新增' } });
    expect(await app.query('SELECT * FROM planned_date')).toEqual(before);
  });
});

describe('資料庫約束', () => {
  const type = randomUUID();
  const work = randomUUID();
  beforeEach(async () => {
    await app.query(
      `INSERT INTO work_type VALUES (?, 'ECN', 'ecn', '#1E88E5', 't', 't')`,
      [type],
    );
    await insertWork(work, 1);
  });
  const insertWork = (id: string, days: number) =>
    app.query(
      `INSERT INTO work (id, work_type_id, title, estimated_duration_days, created_at, updated_at)
       VALUES (?, ?, 'W', ?, 't', 't')`,
      [id, type, days],
    );
  const plan = (extra: Record<string, unknown> = {}) => {
    const row: Record<string, unknown> = {
      id: randomUUID(),
      work_id: work,
      date: '2026-10-26',
      source: 'MANUAL',
      created_at: 't',
      updated_at: 't',
      ...extra,
    };
    return app.query(
      `INSERT INTO planned_date (${Object.keys(row).join()}) VALUES (${Object.keys(row).map(() => '?')})`,
      Object.values(row),
    );
  };
  const CANCELLED = {
    state: 'CANCELLED',
    cancel_reason: 'WORK_COMPLETED',
    cancelled_at: 't',
  };

  it('同一工作同一天只能有一筆有效排程，取消的可以重複', async () => {
    await plan(CANCELLED);
    await plan(CANCELLED);
    await plan();
    await expect(plan()).rejects.toThrow('UNIQUE');
  });
  it('取消必須有原因與時間；有效的不可有', async () => {
    await expect(plan({ state: 'CANCELLED' })).rejects.toThrow('CHECK');
    await expect(plan({ cancel_reason: 'USER_REMOVED' })).rejects.toThrow(
      'CHECK',
    );
  });
  it('自動排程必須記錄假日資料版本', async () => {
    await expect(plan({ source: 'AUTO' })).rejects.toThrow('CHECK');
  });
  it('預估天數至少 1；使用中的類型不能刪除', async () => {
    await expect(insertWork(randomUUID(), 0)).rejects.toThrow('CHECK');
    await expect(
      app.query('DELETE FROM work_type WHERE id = ?', [type]),
    ).rejects.toThrow('FOREIGN KEY');
  });
  it('每年只能有一份啟用的假日資料', async () => {
    await app.importYear(2026);
    await app.importYear(2026);
    await expect(
      app.query('UPDATE holiday_calendar_version SET is_active = 1'),
    ).rejects.toThrow('UNIQUE');
  });
});

describe('官方 CSV 解析', () => {
  const bytes = (hex: string) => Uint8Array.from(Buffer.from(hex, 'hex'));

  it('解析完整年度（含 BOM、CRLF、20260101 格式）', () => {
    const csv = buildSyntheticCalendarCsv(2026, {
      bom: true,
      holidays: { '2026-01-01': '開國紀念日' },
    });
    const r = parseOfficialCalendarCsv(new TextEncoder().encode(csv));
    expect(r).toMatchObject({
      year: 2026,
      dayCount: 365,
      isComplete: true,
      coverageStart: '2026-01-01',
      coverageEnd: '2026-12-31',
    });
    expect(r.days[0]).toEqual({
      date: '2026-01-01',
      isHoliday: true,
      note: '開國紀念日',
    });
  });

  it('閏年需 366 天才算完整；缺少任何一天即為不完整', () => {
    expect(
      parseOfficialCalendarCsv(buildSyntheticCalendarCsv(2028)),
    ).toMatchObject({ dayCount: 366, isComplete: true });
    expect(
      parseOfficialCalendarCsv(
        buildSyntheticCalendarCsv(2028, { omit: ['2028-02-29'] }),
      ),
    ).toMatchObject({ isComplete: false, missingDateCount: 1 });
    expect(
      parseOfficialCalendarCsv(
        buildSyntheticCalendarCsv(2027, { omit: ['2027-12-31', '2027-06-01'] }),
      ),
    ).toMatchObject({
      isComplete: false,
      missingDateCount: 2,
      coverageEnd: '2027-12-30',
    });
  });

  it('接受 2026/1/2 與 2026-01-05 日期格式', () => {
    const r = parseOfficialCalendarCsv(
      '西元日期,是否放假\n2026/1/2,0\n2026-01-05,0\n',
    );
    expect(r.days.map((d) => d.date)).toEqual(['2026-01-02', '2026-01-05']);
  });

  it('Big5 編碼檔案可解碼', () => {
    // 「西元日期,是否放假」的 Big5 位元組，加上 CRLF 與一筆資料
    const r = parseOfficialCalendarCsv(
      bytes(
        'a6e8a4b8a4e9b4c12cac4fa75fa9f1b0b2' +
          Buffer.from('\r\n20260102,0\r\n').toString('hex'),
      ),
    );
    expect(r.days).toHaveLength(1);
  });

  it.each([
    ['缺少必要欄位', '日期,放假\n20260101,2\n', /找不到必要欄位/],
    ['是否放假代碼不合法', '西元日期,是否放假\n20260101,1\n', /只接受 0/],
    ['無法辨識的日期', '西元日期,是否放假\n1/2/2026,0\n', /無法辨識/],
    ['不存在的日期', '西元日期,是否放假\n20260230,0\n', /不存在的日期/],
    ['日期重複', '西元日期,是否放假\n20260101,2\n20260101,2\n', /重複/],
    ['星期與日期不符', '西元日期,星期,是否放假\n20260101,五,2\n', /應為星期四/],
    ['跨年度', '西元日期,是否放假\n20261231,0\n20270101,2\n', /單一年度/],
    ['空檔案', '', /空的/],
  ])('%s → 拒絕', (_name, csv, message) => {
    expect(() => parseOfficialCalendarCsv(csv)).toThrow(CalendarParseError);
    expect(() => parseOfficialCalendarCsv(csv)).toThrow(message);
  });
});

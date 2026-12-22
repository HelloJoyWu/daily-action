/**
 * 排程 API 整合測試：真實 MariaDB ＋ 完整 AppModule ＋ HTTP。
 * 假日資料為自製測試資料，不是官方日曆。
 *
 * ⚠️ 會清空 DB_TEST_NAME（預設 worklog_test）資料庫。
 */
import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { DataSource } from 'typeorm';
import { API_PREFIX } from '../src/app-setup';
import { HolidayCalendarService } from '../src/holiday/holiday-calendar.service';
import { buildSyntheticCalendarCsv } from '../src/holiday/testing/synthetic-calendar';
import type {
  PlannedDateResponse,
  SaveScheduleResponse,
  SchedulePreviewResponse,
} from '../src/schedule/schedule.dto';
import { createTestApp } from './support/test-app';

let app: NestExpressApplication;
let ds: DataSource;
let holiday: HolidayCalendarService;
let workId: string;
/** 2026 年目前版本 */
let v2026: string;

const http = () => request(app.getHttpServer());
const base = (id = workId) => `/${API_PREFIX}/works/${id}/schedule`;
const preview = (body: object, id = workId) =>
  http()
    .post(`${base(id)}/preview`)
    .send(body);
const put = (body: object, id = workId) => http().put(base(id)).send(body);
const day = (date: string, flags: object = {}) => ({ date, ...flags });
const manual = (
  version: number,
  dates: object[],
  calendarVersions: object[] = [{ year: 2026, versionId: v2026 }],
) => ({ version, mode: 'MANUAL', dates, calendarVersions });
const OVERRIDE = { holidayOverride: true };
const UNVERIFIED = { unverifiedConfirmed: true };
const NO_2028 = [{ year: 2028, versionId: null }];

/** 預覽後把結果原樣送出，模擬「預覽 → 確認 → 儲存」 */
async function autoBody(version: number, startDate: string, days: number) {
  const res = await preview({
    version,
    startDate,
    estimatedDurationDays: days,
  }).expect(200);
  const p = res.body as SchedulePreviewResponse;
  return {
    version,
    mode: 'AUTO',
    startDate,
    estimatedDurationDays: days,
    dates: p.dates.map((date) => ({ date })),
    calendarVersions: p.calendarVersions,
  };
}

let importSeq = 0;
async function importYear(
  year: number,
  options: Parameters<typeof buildSyntheticCalendarCsv>[1] = {},
) {
  // 備註不同，checksum 就不同，每次都是新版本
  const firstDay = `${year}-01-01`;
  const r = await holiday.importCsv({
    content: Buffer.from(
      buildSyntheticCalendarCsv(year, {
        ...options,
        holidays: { [firstDay]: `元旦${importSeq++}`, ...options.holidays },
      }),
    ),
    fileName: `${year}.csv`,
  });
  return r.versionId;
}
const STANDARD_2026 = {
  holidays: { '2026-10-26': '補假' },
  makeupWorkdays: { '2026-10-31': '補班' },
};

async function insertWork() {
  const id = randomUUID();
  await ds.query(
    `INSERT INTO work (id, work_type_id, title, estimated_duration_days, version)
     SELECT ?, id, 'W', 5, 1 FROM work_type LIMIT 1`,
    [id],
  );
  await ds.query(
    `INSERT INTO daily_record (id, work_id, date, duration_hour, content)
     VALUES (UUID(), ?, '2026-10-20', 3.5, '紀錄')`,
    [id],
  );
  return id;
}

const planned = (id = workId) =>
  ds.query<Record<string, unknown>[]>(
    'SELECT * FROM planned_date WHERE work_id = ? ORDER BY date, state, id',
    [id],
  );
const workRow = async (id = workId) =>
  (
    await ds.query<Record<string, unknown>[]>(
      'SELECT * FROM work WHERE id = ?',
      [id],
    )
  )[0];
const records = () => ds.query<object[]>('SELECT * FROM daily_record');
const activeDates = (body: unknown) =>
  (body as SaveScheduleResponse).activePlannedDates.map((p) => p.date);

/** 請求必須失敗，且工作、排程、實際紀錄都沒有改變 */
async function expectRejected(
  send: () => PromiseLike<request.Response>,
  status: number,
  code: string,
) {
  const before = [await workRow(), await planned(), await records()];
  const res = await send();
  expect({ status: res.status, body: res.body as object }).toMatchObject({
    status,
    body: { code },
  });
  expect([await workRow(), await planned(), await records()]).toEqual(before);
  return res.body as { details: Record<string, unknown> };
}

beforeAll(async () => {
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  ({ app, ds } = await createTestApp());
  holiday = app.get(HolidayCalendarService);
  await ds.query(
    `INSERT INTO work_type (id, name, color) VALUES (UUID(), 'ECN', '#1E88E5')`,
  );
});

afterAll(async () => {
  await app?.close();
  jest.restoreAllMocks();
});

beforeEach(async () => {
  for (const t of [
    'daily_record',
    'planned_date',
    'work',
    'holiday_calendar_version',
  ]) {
    await ds.query(`DELETE FROM ${t}`);
  }
  v2026 = await importYear(2026, STANDARD_2026);
  workId = await insertWork();
});

describe('預覽', () => {
  it('PO-10、PO-11：排除週末、補班週六、平日假日；不寫入', async () => {
    const before = [await workRow(), await planned(), await records()];
    const res = await preview({
      version: 1,
      startDate: '2026-10-23',
      estimatedDurationDays: 7,
    }).expect(200);
    expect(res.body).toEqual({
      workId,
      version: 1,
      startDate: '2026-10-23',
      estimatedDurationDays: 7,
      dates: [
        '2026-10-23',
        '2026-10-27',
        '2026-10-28',
        '2026-10-29',
        '2026-10-30',
        '2026-11-02',
        '2026-11-03',
      ],
      retainedDates: [],
      cancelDates: [],
      calendarVersions: [{ year: 2026, versionId: v2026 }],
    });
    expect([await workRow(), await planned(), await records()]).toEqual(before);
  });

  it('PO-12：跨年缺資料整體拒絕並回傳年份；補匯入後可用', async () => {
    const body = {
      version: 1,
      startDate: '2026-12-31',
      estimatedDurationDays: 2,
    };
    const err = await expectRejected(
      () => preview(body),
      422,
      'HOLIDAY_DATA_INCOMPLETE',
    );
    expect(err.details).toEqual({ missingYears: [2027] });
    const v2027 = await importYear(2027);
    const res = await preview(body).expect(200);
    expect(res.body).toMatchObject({
      dates: ['2026-12-31', '2027-01-04'],
      calendarVersions: [
        { year: 2026, versionId: v2026 },
        { year: 2027, versionId: v2027 },
      ],
    });
  });

  it('不完整的年度資料視為缺資料', async () => {
    await importYear(2027, { omit: ['2027-06-01'] });
    await expectRejected(
      () =>
        preview({
          version: 1,
          startDate: '2027-01-04',
          estimatedDurationDays: 1,
        }),
      422,
      'HOLIDAY_DATA_INCOMPLETE',
    );
  });

  it('LIMIT-02：超出 9999-12-31 回 422', async () => {
    await importYear(9999);
    await expectRejected(
      () =>
        preview({
          version: 1,
          startDate: '9999-12-30',
          estimatedDurationDays: 3,
        }),
      422,
      'SCHEDULE_RANGE_EXCEEDED',
    );
  });

  it.each([
    { version: 1, startDate: '2026-10-23' },
    { version: 1, startDate: '2026-02-30', estimatedDurationDays: 1 },
    { version: 1, startDate: null, estimatedDurationDays: 1 },
    { version: 1, startDate: '2026-10-23', estimatedDurationDays: 0 },
    { startDate: '2026-10-23', estimatedDurationDays: 1 },
  ])('%j 回 400', async (body) => {
    await preview(body).expect(400);
  });
});

describe('AUTO 儲存', () => {
  it('預覽結果可直接儲存；記錄來源與版本，不改預估與候選開始日', async () => {
    const res = await put(await autoBody(1, '2026-10-23', 3)).expect(200);
    const body = res.body as SaveScheduleResponse;
    expect(body.activePlannedDates).toEqual(
      ['2026-10-23', '2026-10-27', '2026-10-28'].map((date) => ({
        id: expect.any(String) as string,
        date,
        state: 'ACTIVE',
        source: 'AUTO',
        holidayOverride: false,
        unverifiedConfirmed: false,
        calendarVersionId: v2026,
        cancelReason: null,
        cancelledAt: null,
      })),
    );
    expect(body.work).toMatchObject({
      version: 2,
      estimatedDurationDays: 5,
      startDate: null,
      plannedDateCount: 3,
      hasSchedule: true,
      firstPlannedDate: '2026-10-23',
    });
  });

  it('PLAN-05、06、08：保留起始日前；當天及之後以重算結果取代，與預覽一致', async () => {
    // 起始日前：平日與確認過的週末；之後：會重合的 10/28、不會重合的週六與 11/20
    await put(
      manual(1, [
        day('2026-10-22'),
        day('2026-10-24', OVERRIDE),
        day('2026-10-28'),
        day('2026-10-31', OVERRIDE),
        day('2026-11-20'),
      ]),
    ).expect(200);
    const before = await planned();
    // 換新版本，確認保留列仍指向舊版本
    const newVersion = await importYear(2026, STANDARD_2026);

    const p = (
      await preview({
        version: 2,
        startDate: '2026-10-27',
        estimatedDurationDays: 5,
      }).expect(200)
    ).body as SchedulePreviewResponse;
    expect(p.dates).toEqual([
      '2026-10-27',
      '2026-10-28',
      '2026-10-29',
      '2026-10-30',
      '2026-11-02',
    ]);
    expect(p.retainedDates).toEqual(['2026-10-22', '2026-10-24']);
    expect(p.cancelDates).toEqual([
      { date: '2026-10-31', source: 'MANUAL' },
      { date: '2026-11-20', source: 'MANUAL' },
    ]);
    expect(await planned()).toEqual(before);

    const res = await put(await autoBody(2, '2026-10-27', 5)).expect(200);
    expect(activeDates(res.body)).toEqual([...p.retainedDates, ...p.dates]);
    expect((res.body as SaveScheduleResponse).work).toMatchObject({
      version: 3,
      plannedDateCount: 7,
      estimatedDurationDays: 5,
    });

    const after = await planned();
    const byId = new Map(after.map((r) => [r.id, r]));
    for (const row of before) {
      const now = byId.get(row.id);
      if (p.cancelDates.some((c) => c.date === row.date)) {
        expect(now).toMatchObject({
          state: 'CANCELLED',
          cancel_reason: 'USER_REMOVED',
          cancelled_at: expect.any(Date) as Date,
          source: 'MANUAL',
          calendar_version_id: v2026,
        });
      } else {
        expect(now).toEqual(row); // 每一欄都不變，包含 updated_at
      }
    }
    const inserted = after.filter((r) => !before.some((b) => b.id === r.id));
    expect(inserted.map((r) => r.date)).toEqual([
      '2026-10-27',
      '2026-10-29',
      '2026-10-30',
      '2026-11-02',
    ]);
    expect(
      inserted.every(
        (r) => r.source === 'AUTO' && r.calendar_version_id === newVersion,
      ),
    ).toBe(true);
  });

  it('PLAN-01、07：竄改日期一律 422，不寫入', async () => {
    const body = await autoBody(1, '2026-10-27', 2);
    for (const dates of [
      [],
      body.dates.slice(1),
      [...body.dates, day('2026-11-20')],
      [day('2026-10-22'), ...body.dates],
      [body.dates[0], day('2026-10-31')],
    ]) {
      await expectRejected(
        () => put({ ...body, dates }),
        422,
        'SCHEDULE_PREVIEW_MISMATCH',
      );
    }
  });

  it('PLAN-01：帶旗標或缺參數回 400', async () => {
    const body = await autoBody(1, '2026-10-27', 1);
    for (const change of [
      { dates: [day('2026-10-27', OVERRIDE)] },
      { dates: [day('2026-10-27', UNVERIFIED)] },
      { startDate: undefined },
      { estimatedDurationDays: undefined },
      { calendarVersions: [] },
    ]) {
      await expectRejected(
        () => put({ ...body, ...change }),
        400,
        'VALIDATION_ERROR',
      );
    }
  });

  it('PO-12：缺資料年度不能以 AUTO 儲存', async () => {
    await expectRejected(
      () =>
        put({
          version: 1,
          mode: 'AUTO',
          startDate: '2028-01-03',
          estimatedDurationDays: 1,
          dates: [day('2028-01-03')],
          calendarVersions: NO_2028,
        }),
      422,
      'HOLIDAY_DATA_INCOMPLETE',
    );
  });

  it('TX-04：預覽後換版本，回 409；重新預覽後可存', async () => {
    const body = await autoBody(1, '2026-10-27', 2);
    await importYear(2026, STANDARD_2026);
    const err = await expectRejected(() => put(body), 409, 'CALENDAR_CHANGED');
    expect(err.details).toEqual({ years: [2026] });
    await put(await autoBody(1, '2026-10-27', 2)).expect(200);
  });
});

describe('MANUAL 儲存', () => {
  it('PO-02、PO-04：排 3 天後全部取消，保留歷史與預估', async () => {
    const res = await put(
      manual(1, [day('2026-10-29'), day('2026-10-27'), day('2026-10-28')]),
    ).expect(200);
    expect(activeDates(res.body)).toEqual([
      '2026-10-27',
      '2026-10-28',
      '2026-10-29',
    ]);
    expect((res.body as SaveScheduleResponse).work).toMatchObject({
      estimatedDurationDays: 5,
      plannedDateCount: 3,
      version: 2,
    });

    const cleared = await put(manual(2, [], [])).expect(200);
    expect(cleared.body).toMatchObject({
      work: {
        estimatedDurationDays: 5,
        plannedDateCount: 0,
        hasSchedule: false,
        firstPlannedDate: null,
        version: 3,
      },
      activePlannedDates: [],
    });
    expect((await planned()).map((r) => r.state)).toEqual(
      Array(3).fill('CANCELLED'),
    );
  });

  it.each([
    ['補班週六', '2026-10-31'],
    ['一般週日', '2026-10-25'],
    ['平日假日', '2026-10-26'],
  ])('PO-10、PO-11：%s 未確認 422，確認後可存', async (_, date) => {
    const err = await expectRejected(
      () => put(manual(1, [day('2026-10-27'), day(date)])),
      422,
      'HOLIDAY_OVERRIDE_REQUIRED',
    );
    expect(err.details).toEqual({ dates: [date] });
    const res = await put(manual(1, [day(date, OVERRIDE)])).expect(200);
    expect((res.body as SaveScheduleResponse).activePlannedDates).toMatchObject(
      [
        {
          date,
          source: 'MANUAL',
          holidayOverride: true,
          calendarVersionId: v2026,
        },
      ],
    );
  });

  it('PO-13：缺資料平日需未驗證確認；週末兩種都要', async () => {
    const [weekday, saturday] = ['2028-01-03', '2028-01-08'];
    const save = (...dates: object[]) => put(manual(1, dates, NO_2028));
    const err = await expectRejected(
      () => save(day(weekday), day(saturday)),
      422,
      'UNVERIFIED_CONFIRMATION_REQUIRED',
    );
    expect(err.details).toEqual({ dates: [weekday, saturday] });
    await expectRejected(
      () => save(day(saturday, UNVERIFIED)),
      422,
      'HOLIDAY_OVERRIDE_REQUIRED',
    );
    await expectRejected(
      () => save(day(saturday, OVERRIDE)),
      422,
      'UNVERIFIED_CONFIRMATION_REQUIRED',
    );
    const res = await save(
      day(weekday, UNVERIFIED),
      day(saturday, { ...UNVERIFIED, ...OVERRIDE }),
    ).expect(200);
    expect((res.body as SaveScheduleResponse).activePlannedDates).toMatchObject(
      [
        { calendarVersionId: null, unverifiedConfirmed: true },
        { calendarVersionId: null, holidayOverride: true },
      ],
    );
  });

  it('多餘的確認旗標回 400', async () => {
    for (const body of [
      manual(1, [day('2026-10-27', OVERRIDE)]),
      manual(1, [day('2026-10-27', UNVERIFIED)]),
      manual(1, [day('2028-01-03', { ...UNVERIFIED, ...OVERRIDE })], NO_2028),
    ]) {
      await expectRejected(() => put(body), 400, 'VALIDATION_ERROR');
    }
  });

  it('假日資料版本：未提供回 400，不符回 409', async () => {
    const dates = [day('2026-10-27')];
    await expectRejected(
      () => put(manual(1, dates, [])),
      400,
      'VALIDATION_ERROR',
    );
    for (const versionId of [null, randomUUID()]) {
      await expectRejected(
        () => put(manual(1, dates, [{ year: 2026, versionId }])),
        409,
        'CALENDAR_CHANGED',
      );
    }
  });

  it('PLAN-02：相同內容重送不增加版本與歷史；過期版本 409', async () => {
    await put(manual(1, [day('2026-10-27')])).expect(200);
    const before = [await workRow(), await planned()];
    await put(manual(2, [day('2026-10-27')])).expect(200);
    expect([await workRow(), await planned()]).toEqual(before);
    const err = await expectRejected(
      () => put(manual(1, [])),
      409,
      'VERSION_CONFLICT',
    );
    expect(err.details).toEqual({ currentVersion: 2 });
  });

  it('PLAN-03：取消過的日期重新加入是新的一筆', async () => {
    await put(manual(1, [day('2026-10-27')])).expect(200);
    await put(manual(2, [])).expect(200);
    const [cancelled] = await planned();
    await put(manual(3, [day('2026-10-27')])).expect(200);
    const rows = await planned();
    expect(rows).toHaveLength(2);
    expect(rows).toContainEqual(cancelled);
  });

  it('PLAN-04：換版本後保留的日期不改寫，也不用重新確認', async () => {
    await put(manual(1, [day('2026-10-26', OVERRIDE)])).expect(200);
    const [before] = await planned();
    const next = await importYear(2026, STANDARD_2026);
    await put(
      manual(
        2,
        [day('2026-10-26'), day('2026-10-27')],
        [{ year: 2026, versionId: next }],
      ),
    ).expect(200);
    const rows = await planned();
    expect(rows[0]).toEqual(before);
    expect(rows[1]).toMatchObject({ calendar_version_id: next });
  });

  it('不影響其他工作的排程', async () => {
    const other = await insertWork();
    await put(manual(1, [day('2026-10-27')]), other).expect(200);
    const before = await planned(other);
    await put(manual(1, [day('2026-10-27')])).expect(200);
    await put(manual(2, [])).expect(200);
    expect(await planned(other)).toEqual(before);
  });

  it('LIMIT-01：一次儲存 2000 筆，再全部取消', async () => {
    const versions = await ds.query<object[]>(
      `SELECT year, NULL AS versionId FROM (SELECT 2028 AS year UNION SELECT 2029 UNION SELECT 2030 UNION SELECT 2031 UNION SELECT 2032 UNION SELECT 2033) y`,
    );
    const dates: object[] = [];
    for (let t = Date.UTC(2028, 0, 1); dates.length < 2000; t += 86_400_000) {
      const d = new Date(t);
      const weekend = [0, 6].includes(d.getUTCDay());
      dates.push(
        day(d.toISOString().slice(0, 10), {
          unverifiedConfirmed: true,
          holidayOverride: weekend,
        }),
      );
    }
    const res = await put(manual(1, dates, versions)).expect(200);
    expect(activeDates(res.body)).toHaveLength(2000);
    const cleared = await put(manual(2, [], [])).expect(200);
    expect(activeDates(cleared.body)).toHaveLength(0);
  });

  it.each<[string, object]>([
    ['日期重複', { dates: [day('2026-10-27'), day('2026-10-27')] }],
    ['無效日期', { dates: [day('2026-02-30')] }],
    ['日期為 null', { dates: [null] }],
    ['巢狀陣列', { dates: [[day('2026-10-27')]] }],
    ['日期為字串', { dates: ['2026-10-27'] }],
    ['旗標非布林', { dates: [day('2026-10-27', { holidayOverride: 'true' })] }],
    ['旗標為 null', { dates: [day('2026-10-27', { holidayOverride: null })] }],
    ['缺 dates', { dates: undefined }],
    ['未知 mode', { mode: 'X' }],
    ['MANUAL 帶 startDate', { startDate: '2026-10-27' }],
    [
      '年度重複',
      {
        calendarVersions: [
          { year: 2026, versionId: null },
          { year: 2026, versionId: null },
        ],
      },
    ],
    ['缺 versionId', { calendarVersions: [{ year: 2026 }] }],
    ['未知欄位', { source: 'AUTO' }],
  ])('%s 回 400', async (_, change) => {
    await expectRejected(
      () => put({ ...manual(1, [day('2026-10-27')]), ...change }),
      400,
      'VALIDATION_ERROR',
    );
  });
});

describe('工作狀態限制', () => {
  it('PO-08：已完成的工作不可預覽或儲存（含清空）', async () => {
    const auto = await autoBody(1, '2026-10-27', 1);
    await ds.query(
      `UPDATE work SET status = 'COMPLETED', completed_at = NOW(3) WHERE id = ?`,
      [workId],
    );
    const params = {
      version: 1,
      startDate: '2026-10-27',
      estimatedDurationDays: 1,
    };
    for (const send of [
      () => preview(params),
      () => put(auto),
      () => put(manual(1, [day('2026-10-27')])),
      () => put(manual(1, [])),
    ]) {
      await expectRejected(send, 409, 'WORK_COMPLETED');
    }
    await http().get(base()).expect(200);
  });

  it('已刪除的工作一律 404', async () => {
    await ds.query('UPDATE work SET deleted_at = NOW(3) WHERE id = ?', [
      workId,
    ]);
    await http().get(base()).expect(404);
    await put(manual(1, [])).expect(404);
    await preview({
      version: 1,
      startDate: '2026-10-27',
      estimatedDurationDays: 1,
    }).expect(404);
  });
});

describe('讀取', () => {
  it('預設 ACTIVE，可查 CANCELLED 與 ALL，依日期排序分頁', async () => {
    await put(manual(1, [day('2026-10-27'), day('2026-10-28')])).expect(200);
    await put(manual(2, [day('2026-10-28'), day('2026-10-29')])).expect(200);
    const get = async (qs: string) => {
      const res = await http().get(`${base()}?${qs}`).expect(200);
      const body = res.body as { items: PlannedDateResponse[]; total: number };
      return [body.items.map((p) => p.date.slice(8)), body.total];
    };
    expect(await get('')).toEqual([['28', '29'], 2]);
    expect(await get('state=CANCELLED')).toEqual([['27'], 1]);
    expect(await get('state=ALL')).toEqual([['27', '28', '29'], 3]);
    expect(await get('state=ALL&page=2&pageSize=2')).toEqual([['29'], 3]);
    await http().get(`${base()}?state=X`).expect(400);
  });
});

describe('交易與並行', () => {
  it('TX-03：取消日期後寫入失敗，全部 rollback', async () => {
    await put(manual(1, [day('2026-10-27')])).expect(200);
    await ds.query(
      `CREATE TRIGGER test_fail_insert BEFORE INSERT ON planned_date
       FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'injected'`,
    );
    try {
      await expectRejected(
        () => put(manual(2, [day('2026-10-28')])),
        500,
        'INTERNAL_ERROR',
      );
    } finally {
      await ds.query('DROP TRIGGER test_fail_insert');
    }
  });

  it('TX-06：真實死鎖時 rollback 並回 503', async () => {
    const other = ds.createQueryRunner();
    await other.connect();
    try {
      await other.startTransaction();
      // 先改動較多資料列，讓死鎖時被犧牲的是 API 那一方
      await other.query(
        `UPDATE holiday_calendar_day SET note = 'x' WHERE version_id = ?`,
        [v2026],
      );
      await other.query(
        'UPDATE holiday_calendar_version SET fetched_at = NOW(3) WHERE id = ?',
        [v2026],
      );
      const before = await planned();
      // API 取得 Work 鎖後，等待上面持有的假日版本鎖
      const pending = put(manual(1, [day('2026-10-27')])).then((r) => r);
      await new Promise((r) => setTimeout(r, 500));
      await other.query('SELECT id FROM work WHERE id = ? FOR UPDATE', [
        workId,
      ]);
      const res = await pending;
      expect(res.status).toBe(503);
      expect(res.body).toHaveProperty('code', 'TRANSACTION_RETRY_REQUIRED');
      expect(await planned()).toEqual(before);
    } finally {
      await other.rollbackTransaction();
      await other.release();
    }
    await put(manual(1, [day('2026-10-27')])).expect(200);
  });

  it('等待匯入完成後，讀到的是新版本的假日內容', async () => {
    // 匯入交易先完成寫入但尚未 commit；API 等待後不可沿用舊快照
    await put(manual(1, [day('2026-10-22')])).expect(200);
    const other = ds.createQueryRunner();
    await other.connect();
    const next = randomUUID();
    await other.startTransaction();
    await other.query(
      `INSERT INTO holiday_calendar_version
         (id, year, source_name, source_file_name, fetched_at, checksum_sha256, day_count, coverage_start, coverage_end, is_complete, is_active, imported_at)
       SELECT ?, year, source_name, source_file_name, fetched_at, REPEAT('a', 64), day_count, coverage_start, coverage_end, 1, 0, imported_at
       FROM holiday_calendar_version WHERE id = ?`,
      [next, v2026],
    );
    await other.query(
      `INSERT INTO holiday_calendar_day (version_id, date, is_holiday, note)
       SELECT ?, date, IF(date = '2026-10-27', 1, is_holiday), note
       FROM holiday_calendar_day WHERE version_id = ?`,
      [next, v2026],
    );
    await other.query(
      'UPDATE holiday_calendar_version SET is_active = 0 WHERE id = ?',
      [v2026],
    );
    await other.query(
      'UPDATE holiday_calendar_version SET is_active = 1 WHERE id = ?',
      [next],
    );
    const pending = put(
      manual(
        2,
        [day('2026-10-22'), day('2026-10-27')],
        [{ year: 2026, versionId: next }],
      ),
    ).then((r) => r);
    await new Promise((r) => setTimeout(r, 300));
    await other.commitTransaction();
    await other.release();
    // 新版本把 10/27 列為假日，必須要求確認
    const res = await pending;
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({
      code: 'HOLIDAY_OVERRIDE_REQUIRED',
      details: { dates: ['2026-10-27'] },
    });
  });

  it('TX-05：匯入與 AUTO 儲存同時執行，版本一致', async () => {
    const seen = new Set<number>();
    for (let i = 0; i < 15; i++) {
      const id = await insertWork();
      const [{ versionId }] = await holiday.getCoverage([2026]);
      const body = {
        version: 1,
        mode: 'AUTO',
        startDate: '2026-10-27',
        estimatedDurationDays: 1,
        dates: [day('2026-10-27')],
        calendarVersions: [{ year: 2026, versionId }],
      };
      const [res] = await Promise.all([
        put(body, id),
        importYear(2026, STANDARD_2026).catch(() => null),
      ]);
      seen.add(res.status);
      const rows = await planned(id);
      if (res.status === 200) {
        expect(rows).toMatchObject([{ calendar_version_id: versionId }]);
      } else {
        expect(rows).toEqual([]);
      }
    }
    expect([200, 409, 503]).toEqual(expect.arrayContaining([...seen]));
  });

  it('TX-07：缺資料年度手動排程進行中，該年度的匯入必須等待', async () => {
    // 讓 API 交易在寫入時停留，期間嘗試匯入同一年度
    await ds.query(
      `CREATE TRIGGER test_slow_insert BEFORE INSERT ON planned_date
       FOR EACH ROW SET @slow = SLEEP(2)`,
    );
    let imported = false;
    try {
      const saving = put(
        manual(1, [day('2028-01-03', UNVERIFIED)], NO_2028),
      ).then((r) => r);
      await new Promise((r) => setTimeout(r, 400));
      const importing = importYear(2028).then(() => (imported = true));
      // 匯入單獨執行遠少於 800 ms；此時排程交易仍停在寫入
      await new Promise((r) => setTimeout(r, 800));
      expect(imported).toBe(false);
      expect((await saving).status).toBe(200);
      await importing;
    } finally {
      await ds.query('DROP TRIGGER test_slow_insert');
    }
    // 匯入完成後，仍以「缺資料」新增日期必須被拒絕
    await expectRejected(
      () =>
        put(
          manual(
            2,
            [day('2028-01-03'), day('2028-01-04', UNVERIFIED)],
            NO_2028,
          ),
        ),
      409,
      'CALENDAR_CHANGED',
    );
  });

  it('同版本並行儲存只有一個成功；與刪除並行不會留下錯誤狀態', async () => {
    const res = await Promise.all(
      ['2026-10-27', '2026-10-28', '2026-10-29'].map((d) =>
        put(manual(1, [day(d)])),
      ),
    );
    expect(res.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(await planned()).toHaveLength(1);

    const [saved, deleted] = await Promise.all([
      put(manual(2, [day('2026-11-02')])),
      http().delete(`/${API_PREFIX}/works/${workId}`).send({ version: 2 }),
    ]);
    expect(['200/409', '404/204']).toContain(
      `${saved.status}/${deleted.status}`,
    );
    expect(await workRow()).toMatchObject({ version: 3 });
  });

  it('不同工作可同時排程，互不死鎖', async () => {
    const ids = await Promise.all(Array.from({ length: 8 }, insertWork));
    const res = await Promise.all(
      ids.map((id, i) =>
        put(manual(1, [day('2026-10-27'), day(`2026-11-${10 + (i % 4)}`)]), id),
      ),
    );
    expect(res.map((r) => r.status)).toEqual(Array(8).fill(200));
  });
});

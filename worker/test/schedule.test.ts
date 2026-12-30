/**
 * 移植自 backend/test/schedule.int-spec.ts，並補上強制交錯與 366 天上限。
 * 假日資料為自製測試資料，不是官方日曆。
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  expectStatus,
  startApp,
  type App,
  type Reply,
} from './support/harness.ts';

const NOW = '2026-10-23T02:00:00.000Z';
const TYPE = randomUUID();
let app: App;
let workId: string;
/** 2026 年目前版本 */
let v2026: string;

const base = (id = workId) => `/works/${id}/schedule`;
const preview = (body: object, id?: string) =>
  app.post(`${base(id)}/preview`, body);
const put = (body: object, id?: string) => app.put(base(id), body);
const day = (date: string, flags: object = {}) => ({ date, ...flags });
const manual = (
  version: number,
  dates: object[],
  calendarVersions: object[] = [{ year: 2026, versionId: v2026 }],
) => ({ version, mode: 'MANUAL', dates, calendarVersions });
const OVERRIDE = { holidayOverride: true };
const UNVERIFIED = { unverifiedConfirmed: true };
const NO_2028 = [{ year: 2028, versionId: null }];
const STANDARD_2026 = {
  holidays: { '2026-10-26': '補假' },
  makeupWorkdays: { '2026-10-31': '補班' },
};
const auto = (version: number, startDate: string, days: number) => ({
  version,
  startDate,
  estimatedDurationDays: days,
});

/** 預覽後把結果原樣送出，模擬「預覽 → 確認 → 儲存」 */
async function autoBody(
  version: number,
  startDate: string,
  days: number,
  id?: string,
) {
  const params = auto(version, startDate, days);
  const p = expectStatus(await preview(params, id), 200).body;
  return {
    ...params,
    mode: 'AUTO',
    dates: p.dates.map((date: string) => ({ date })) as object[],
    calendarVersions: p.calendarVersions as object[],
  };
}
async function insertWork() {
  const id = randomUUID();
  await app.query(
    `INSERT INTO work (id, work_type_id, title, estimated_duration_days, created_at, updated_at)
     VALUES (?, ?, 'W', 5, 't', 't')`,
    [id, TYPE],
  );
  await app.query(
    `INSERT INTO daily_record (id, work_id, date, tenths, content, created_at, updated_at)
     VALUES (?, ?, '2026-10-20', 1, '紀錄', 't', 't')`,
    [randomUUID(), id],
  );
  return id;
}
const planned = (id = workId) =>
  app.query(
    'SELECT * FROM planned_date WHERE work_id = ? ORDER BY date, state, id',
    [id],
  );
const workRow = async (id = workId) =>
  (await app.query('SELECT * FROM work WHERE id = ?', [id]))[0]!;
const everything = async () => [
  await workRow(),
  await planned(),
  await app.query('SELECT * FROM daily_record ORDER BY id'),
  await app.query('SELECT * FROM batch_guard'),
  await app.query('SELECT * FROM session_guard'),
];
const activeDates = (r: Reply) =>
  r.body.activePlannedDates.map((p: { date: string }) => p.date) as string[];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 請求必須失敗，且工作、排程、實際紀錄都沒有改變 */
async function expectRejected(
  send: () => Promise<Reply>,
  status: number,
  code: string,
) {
  const before = await everything();
  const res = await send();
  expect([res.status, res.body.code]).toEqual([status, code]);
  expect(await everything()).toEqual(before);
  return res.body;
}

beforeAll(async () => {
  app = await startApp(['amy']);
  await app.query(
    `INSERT INTO work_type VALUES (?, 'ECN', 'ecn', '#1E88E5', 't', 't')`,
    [TYPE],
  );
});
afterAll(() => app?.stop());
beforeEach(async () => {
  app.state.now = NOW;
  app.state.writeDelay = 0;
  for (const t of [
    'daily_record',
    'planned_date',
    'work',
    'holiday_calendar_version',
  ])
    await app.query(`DELETE FROM ${t}`);
  v2026 = await app.importYear(2026, STANDARD_2026);
  workId = await insertWork();
});

describe('預覽', () => {
  it('PO-10、PO-11：排除週末、補班週六、平日假日；不寫入', async () => {
    const before = await everything();
    const res = await preview(auto(1, '2026-10-23', 7));
    expect(expectStatus(res, 200).body).toEqual({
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
    expect(await everything()).toEqual(before);
  });

  it('PO-12：跨年缺資料整體拒絕並回傳年份；補匯入後可用', async () => {
    const body = auto(1, '2026-12-31', 2);
    const err = await expectRejected(
      () => preview(body),
      422,
      'HOLIDAY_DATA_INCOMPLETE',
    );
    expect(err.details).toEqual({ missingYears: [2027] });
    const v2027 = await app.importYear(2027);
    expect(expectStatus(await preview(body), 200).body).toMatchObject({
      dates: ['2026-12-31', '2027-01-04'],
      calendarVersions: [
        { year: 2026, versionId: v2026 },
        { year: 2027, versionId: v2027 },
      ],
    });
  });

  it('在年底剛好排滿時，不要求下一年度的資料', async () => {
    const res = await preview(auto(1, '2026-12-31', 1));
    expect(expectStatus(res, 200).body.dates).toEqual(['2026-12-31']);
  });

  it('不完整的年度資料視為缺資料', async () => {
    await app.importYear(2027, { omit: ['2027-06-01'] });
    await expectRejected(
      () => preview(auto(1, '2027-01-04', 1)),
      422,
      'HOLIDAY_DATA_INCOMPLETE',
    );
  });

  it('超出 9999-12-31 回 422；剛好到最後一天可以', async () => {
    await app.importYear(9999);
    await expectRejected(
      () => preview(auto(1, '9999-12-30', 3)),
      422,
      'SCHEDULE_RANGE_EXCEEDED',
    );
    const res = await preview(auto(1, '9999-12-30', 2));
    expect(res.body.dates).toEqual(['9999-12-30', '9999-12-31']);
  });

  it.each([
    { version: 1, startDate: '2026-10-23' },
    { version: 1, startDate: '2026-02-30', estimatedDurationDays: 1 },
    { version: 1, startDate: null, estimatedDurationDays: 1 },
    { version: 1, startDate: '2026-10-23', estimatedDurationDays: 0 },
    { startDate: '2026-10-23', estimatedDurationDays: 1 },
  ])('%j 回 400', async (body) => {
    expect((await preview(body)).status).toBe(400);
  });

  it('過期版本回 409', async () => {
    await expectRejected(
      () => preview(auto(2, '2026-10-23', 1)),
      409,
      'VERSION_CONFLICT',
    );
  });
});

describe('AUTO 儲存', () => {
  it('預覽結果可直接儲存；記錄來源與版本，不改預估與候選開始日', async () => {
    const res = await put(await autoBody(1, '2026-10-23', 3));
    const { body } = expectStatus(res, 200);
    expect(body.activePlannedDates).toEqual(
      ['2026-10-23', '2026-10-27', '2026-10-28'].map((date) => ({
        id: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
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
      updatedAt: NOW,
    });
  });

  it('PLAN-05、06、08：保留起始日前；當天及之後以重算結果取代，與預覽一致', async () => {
    // 起始日前：平日與確認過的週末；之後：會重合的 10/28、不會重合的週六與 11/20
    expectStatus(
      await put(
        manual(1, [
          day('2026-10-22'),
          day('2026-10-24', OVERRIDE),
          day('2026-10-28'),
          day('2026-10-31', OVERRIDE),
          day('2026-11-20'),
        ]),
      ),
      200,
    );
    const before = await planned();
    // 換新版本，確認保留列仍指向舊版本
    const newVersion = await app.importYear(2026, STANDARD_2026);
    app.state.now = '2026-10-23T03:00:00.000Z';
    const p = expectStatus(await preview(auto(2, '2026-10-27', 5)), 200).body;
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

    const res = await put(await autoBody(2, '2026-10-27', 5));
    expect(activeDates(res)).toEqual([...p.retainedDates, ...p.dates]);
    expect(res.body.work).toMatchObject({
      version: 3,
      plannedDateCount: 7,
      estimatedDurationDays: 5,
    });
    const after = await planned();
    const byId = new Map(after.map((r) => [r.id, r]));
    for (const row of before) {
      const cancelled = p.cancelDates.some(
        (c: { date: string }) => c.date === row.date,
      );
      // 沒有取消的每一欄都不變，包含 updated_at
      expect(byId.get(row.id)).toEqual(
        cancelled
          ? {
              ...row,
              state: 'CANCELLED',
              cancel_reason: 'USER_REMOVED',
              cancelled_at: app.state.now,
              updated_at: app.state.now,
            }
          : row,
      );
    }
    const inserted = after.filter((r) => !before.some((b) => b.id === r.id));
    expect(
      inserted.map((r) => [r.date, r.source, r.calendar_version_id]),
    ).toEqual(
      ['2026-10-27', '2026-10-29', '2026-10-30', '2026-11-02'].map((d) => [
        d,
        'AUTO',
        newVersion,
      ]),
    );
  });

  it('PLAN-01、07：竄改日期一律 422，不寫入', async () => {
    const body = await autoBody(1, '2026-10-27', 2);
    for (const dates of [
      [],
      body.dates.slice(1),
      [...body.dates, day('2026-11-20')],
      [day('2026-10-22'), ...body.dates],
      [body.dates[0], day('2026-10-31')],
    ])
      await expectRejected(
        () => put({ ...body, dates }),
        422,
        'SCHEDULE_PREVIEW_MISMATCH',
      );
  });

  it('PLAN-01：帶旗標或缺參數回 400', async () => {
    const body = await autoBody(1, '2026-10-27', 1);
    for (const change of [
      { dates: [day('2026-10-27', OVERRIDE)] },
      { dates: [day('2026-10-27', UNVERIFIED)] },
      { startDate: undefined },
      { estimatedDurationDays: undefined },
      { calendarVersions: [] },
    ])
      await expectRejected(
        () => put({ ...body, ...change }),
        400,
        'VALIDATION_ERROR',
      );
  });

  it('PO-12：缺資料年度不能以 AUTO 儲存', async () => {
    await expectRejected(
      () =>
        put({
          ...auto(1, '2028-01-03', 1),
          mode: 'AUTO',
          dates: [day('2028-01-03')],
          calendarVersions: NO_2028,
        }),
      422,
      'HOLIDAY_DATA_INCOMPLETE',
    );
  });

  it('預覽後換版本，回 409；重新預覽後可存', async () => {
    const body = await autoBody(1, '2026-10-27', 2);
    await app.importYear(2026, STANDARD_2026);
    const err = await expectRejected(() => put(body), 409, 'CALENDAR_CHANGED');
    expect(err.details).toEqual({ years: [2026] });
    expectStatus(await put(await autoBody(1, '2026-10-27', 2)), 200);
  });
});

describe('MANUAL 儲存', () => {
  it('PO-02、PO-04：排 3 天後全部取消，保留歷史與預估', async () => {
    const res = await put(
      manual(1, [day('2026-10-29'), day('2026-10-27'), day('2026-10-28')]),
    );
    expect(activeDates(expectStatus(res, 200))).toEqual([
      '2026-10-27',
      '2026-10-28',
      '2026-10-29',
    ]);
    expect(res.body.work).toMatchObject({
      estimatedDurationDays: 5,
      plannedDateCount: 3,
      version: 2,
    });
    const cleared = await put(manual(2, [], []));
    expect(expectStatus(cleared, 200).body).toMatchObject({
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
    const res = await put(manual(1, [day(date, OVERRIDE)]));
    expect(expectStatus(res, 200).body.activePlannedDates).toMatchObject([
      {
        date,
        source: 'MANUAL',
        holidayOverride: true,
        calendarVersionId: v2026,
      },
    ]);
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
    );
    expect(expectStatus(res, 200).body.activePlannedDates).toMatchObject([
      { calendarVersionId: null, unverifiedConfirmed: true },
      { calendarVersionId: null, holidayOverride: true },
    ]);
  });

  it('多餘的確認旗標回 400', async () => {
    for (const body of [
      manual(1, [day('2026-10-27', OVERRIDE)]),
      manual(1, [day('2026-10-27', UNVERIFIED)]),
      manual(1, [day('2028-01-03', { ...UNVERIFIED, ...OVERRIDE })], NO_2028),
    ])
      await expectRejected(() => put(body), 400, 'VALIDATION_ERROR');
  });

  it('假日資料版本：未提供回 400，不符回 409；編號大小寫視為相同', async () => {
    const dates = [day('2026-10-27')];
    await expectRejected(
      () => put(manual(1, dates, [])),
      400,
      'VALIDATION_ERROR',
    );
    for (const versionId of [null, randomUUID()])
      await expectRejected(
        () => put(manual(1, dates, [{ year: 2026, versionId }])),
        409,
        'CALENDAR_CHANGED',
      );
    const upper = [{ year: 2026, versionId: v2026.toUpperCase() }];
    expectStatus(await put(manual(1, dates, upper)), 200);
  });

  it('沒有用到的年度版本不符，不影響儲存', async () => {
    const versions = [
      { year: 2026, versionId: v2026 },
      { year: 2027, versionId: randomUUID() },
    ];
    expectStatus(await put(manual(1, [day('2026-10-27')], versions)), 200);
  });

  it('PLAN-02：相同內容重送不增加版本與歷史；過期版本 409', async () => {
    await put(manual(1, [day('2026-10-27')]));
    const before = await everything();
    const again = await put(manual(2, [day('2026-10-27')]));
    expect(expectStatus(again, 200).body.work.version).toBe(2);
    expect(activeDates(again)).toEqual(['2026-10-27']);
    expect(await everything()).toEqual(before);
    const err = await expectRejected(
      () => put(manual(1, [])),
      409,
      'VERSION_CONFLICT',
    );
    expect(err.details).toEqual({ currentVersion: 2 });
  });

  it('PLAN-03：取消過的日期重新加入是新的一筆', async () => {
    await put(manual(1, [day('2026-10-27')]));
    await put(manual(2, []));
    const [cancelled] = await planned();
    expectStatus(await put(manual(3, [day('2026-10-27')])), 200);
    const rows = await planned();
    expect(rows).toHaveLength(2);
    expect(rows).toContainEqual(cancelled);
  });

  it('PLAN-04：換版本後保留的日期不改寫，也不用重新確認', async () => {
    await put(manual(1, [day('2026-10-26', OVERRIDE)]));
    const [before] = await planned();
    const next = await app.importYear(2026, STANDARD_2026);
    const versions = [{ year: 2026, versionId: next }];
    const dates = [day('2026-10-26'), day('2026-10-27')];
    expectStatus(await put(manual(2, dates, versions)), 200);
    const rows = await planned();
    expect(rows[0]).toEqual(before);
    expect(rows[1]).toMatchObject({ calendar_version_id: next });
  });

  it('不影響其他工作的排程', async () => {
    const other = await insertWork();
    await put(manual(1, [day('2026-10-27')]), other);
    const before = await planned(other);
    await put(manual(1, [day('2026-10-27')]));
    expectStatus(await put(manual(2, [])), 200);
    expect(await planned(other)).toEqual(before);
  });

  it.each<[string, object, string]>([
    ['日期重複', { dates: [day('2026-10-27'), day('2026-10-27')] }, 'dates'],
    [
      '無效日期',
      { dates: [day('2026-10-27'), day('2026-02-30')] },
      'dates.1.date',
    ],
    ['日期為 null', { dates: [null] }, 'dates'],
    ['巢狀陣列', { dates: [[day('2026-10-27')]] }, 'dates'],
    ['日期為字串', { dates: ['2026-10-27'] }, 'dates'],
    [
      '旗標非布林',
      { dates: [day('2026-10-27', { holidayOverride: 'true' })] },
      'dates.0.holidayOverride',
    ],
    [
      '旗標為 null',
      { dates: [day('2026-10-27', { holidayOverride: null })] },
      'dates.0.holidayOverride',
    ],
    ['項目有未知欄位', { dates: [day('2026-10-27', { x: 1 })] }, 'dates.0.x'],
    ['缺 dates', { dates: undefined }, 'dates'],
    ['未知 mode', { mode: 'X' }, 'mode'],
    ['MANUAL 帶 startDate', { startDate: '2026-10-27' }, 'startDate'],
    [
      '年度重複',
      {
        calendarVersions: [
          { year: 2026, versionId: null },
          { year: 2026, versionId: null },
        ],
      },
      'calendarVersions',
    ],
    [
      '缺 versionId',
      { calendarVersions: [{ year: 2026 }] },
      'calendarVersions.0.versionId',
    ],
    ['未知欄位', { source: 'AUTO' }, 'source'],
  ])('%s 回 400', async (_, change, field) => {
    const err = await expectRejected(
      () => put({ ...manual(1, [day('2026-10-27')]), ...change }),
      400,
      'VALIDATION_ERROR',
    );
    expect(Object.keys(err.details.fields)).toEqual([field]);
  });
});

describe('M4-D2、CPU-04：一項工作最多 366 天', () => {
  const YEARS = [2027, 2028, 2029, 2030].map((year) => ({
    year,
    versionId: null,
  }));
  const range = (count: number) =>
    Array.from({ length: count }, (_, i) => {
      const d = new Date(Date.UTC(2028, 0, 1) + i * 86_400_000);
      return day(d.toISOString().slice(0, 10), {
        ...UNVERIFIED,
        holidayOverride: [0, 6].includes(d.getUTCDay()),
      });
    });

  it('手動：366 天可以存、再全部取消；367 天明確拒絕', async () => {
    await expectRejected(
      () => put(manual(1, range(367), YEARS)),
      422,
      'SCHEDULE_TOO_LONG',
    );
    const res = await put(manual(1, range(366), YEARS));
    expect(activeDates(expectStatus(res, 200))).toHaveLength(366);
    const cleared = await put(manual(2, [], []));
    expect(activeDates(expectStatus(cleared, 200))).toEqual([]);
  });

  it('自動：366 天可以預覽並儲存，跨 3 個年度；367 天明確拒絕', async () => {
    await app.importYear(2027);
    await app.importYear(2028);
    const body = await autoBody(1, '2026-12-31', 366);
    expect(body.calendarVersions).toHaveLength(3);
    expect(body.dates).toHaveLength(366);
    const res = await put(body);
    expect(activeDates(expectStatus(res, 200))).toEqual(
      body.dates.map((d) => (d as { date: string }).date),
    );
    const err = await expectRejected(
      () => preview(auto(2, '2026-12-31', 367)),
      422,
      'SCHEDULE_TOO_LONG',
    );
    expect(err.message).toContain('366');
  });

  it('自動：連同起始日前保留的日期超過 366 天時，預覽與儲存都拒絕', async () => {
    await app.importYear(2027);
    await app.importYear(2028);
    expectStatus(await put(manual(1, [day('2026-10-27')])), 200);
    expect((await preview(auto(2, '2026-12-31', 365))).status).toBe(200);
    await expectRejected(
      () => preview(auto(2, '2026-12-31', 366)),
      422,
      'SCHEDULE_TOO_LONG',
    );
    const other = await insertWork();
    const body = await autoBody(1, '2026-12-31', 366, other);
    await expectRejected(
      () => put({ ...body, version: 2 }),
      422,
      'SCHEDULE_TOO_LONG',
    );
  });
});

describe('工作狀態限制', () => {
  it('PO-08：已完成的工作不可預覽或儲存（含清空），仍可讀取', async () => {
    const body = await autoBody(1, '2026-10-27', 1);
    await app.query(
      `UPDATE work SET status = 'COMPLETED', completed_at = 't' WHERE id = ?`,
      [workId],
    );
    for (const send of [
      () => preview(auto(1, '2026-10-27', 1)),
      () => put(body),
      () => put(manual(1, [day('2026-10-27')])),
      () => put(manual(1, [])),
    ])
      await expectRejected(send, 409, 'WORK_COMPLETED');
    expect((await app.get(base())).status).toBe(200);
  });

  it('已刪除的工作一律 404', async () => {
    await app.query(`UPDATE work SET deleted_at = 't' WHERE id = ?`, [workId]);
    for (const send of [
      () => app.get(base()),
      () => put(manual(1, [])),
      () => preview(auto(1, '2026-10-27', 1)),
    ])
      await expectRejected(send, 404, 'WORK_NOT_FOUND');
  });
});

it('讀取：預設 ACTIVE，可查 CANCELLED 與 ALL，依日期排序分頁', async () => {
  await put(manual(1, [day('2026-10-27'), day('2026-10-28')]));
  await put(manual(2, [day('2026-10-28'), day('2026-10-29')]));
  const get = async (qs: string) => {
    const { body } = expectStatus(await app.get(`${base()}?${qs}`), 200);
    return [
      body.items.map((p: { date: string }) => p.date.slice(8)),
      body.total,
    ];
  };
  expect(await get('')).toEqual([['28', '29'], 2]);
  expect(await get('state=CANCELLED')).toEqual([['27'], 1]);
  expect(await get('state=ALL')).toEqual([['27', '28', '29'], 3]);
  expect(await get('state=ALL&page=2&pageSize=2')).toEqual([['29'], 3]);
  expect((await app.get(`${base()}?state=X`)).status).toBe(400);
});

describe('交易與並行', () => {
  it.each([
    ['新增日期', 'BEFORE INSERT ON planned_date'],
    ['取消日期', 'BEFORE UPDATE ON planned_date'],
    ['更新工作', 'BEFORE UPDATE ON work'],
    ['清空檢查用資料', 'BEFORE DELETE ON batch_guard'],
  ])('TX-07：%s失敗，全部退回', async (_, event) => {
    await put(manual(1, [day('2026-10-27')]));
    await app.query(
      `CREATE TRIGGER test_fail ${event} BEGIN SELECT RAISE(ABORT, 'injected'); END`,
    );
    try {
      await expectRejected(
        () => put(manual(2, [day('2026-10-28')])),
        500,
        'INTERNAL_ERROR',
      );
    } finally {
      await app.query('DROP TRIGGER test_fail');
    }
  });

  /** 儲存在讀取之後停住，期間執行 interfere，再讓它寫入 */
  async function interrupt(body: object, interfere: () => Promise<unknown>) {
    app.state.writeDelay = 250;
    const saving = put(body);
    await sleep(100);
    app.state.writeDelay = 0;
    await interfere();
    const before = await everything();
    const res = await saving;
    expect(await everything()).toEqual(before);
    return [res.status, res.body.code];
  }

  it('TX-05：儲存途中匯入新的假日資料', async () => {
    const importing = () => app.importYear(2026, STANDARD_2026);
    const changed = [409, 'CALENDAR_CHANGED'];
    expect(
      await interrupt(await autoBody(1, '2026-10-27', 1), importing),
    ).toEqual(changed);
    v2026 = (await app.get('/holiday-calendar/holidays?year=2026')).body
      .versionId;
    expect(await interrupt(manual(1, [day('2026-10-27')]), importing)).toEqual(
      changed,
    );
  });

  it('TX-05：以「缺資料」儲存的途中，該年度匯入了資料', async () => {
    expect(
      await interrupt(manual(1, [day('2028-01-03', UNVERIFIED)], NO_2028), () =>
        app.importYear(2028),
      ),
    ).toEqual([409, 'CALENDAR_CHANGED']);
  });

  it('TX-03、TX-06：儲存途中工作被修改、完成、刪除', async () => {
    const body = manual(1, [day('2026-10-27')]);
    const work = `/works/${workId}`;
    expect(
      await interrupt(body, () => app.patch(work, { version: 1, title: 'B' })),
    ).toEqual([409, 'VERSION_CONFLICT']);
    expect(
      await interrupt({ ...body, version: 2 }, () =>
        app.patch(`${work}/status`, { version: 2, status: 'COMPLETED' }),
      ),
    ).toEqual([409, 'VERSION_CONFLICT']);
    await app.patch(`${work}/status`, { version: 3, status: 'IN_PROGRESS' });
    expect(
      await interrupt({ ...body, version: 4 }, () =>
        app.del(work, { version: 4 }),
      ),
    ).toEqual([404, 'WORK_NOT_FOUND']);
  });

  it('儲存途中登入失效，不寫入', async () => {
    expect(
      await interrupt(manual(1, [day('2026-10-27')]), () =>
        app.setPassword('amy', 'another-password'),
      ),
    ).toEqual([401, 'LOGIN_REQUIRED']);
    await app.setPassword('amy', 'amy-password');
    app.sessions.clear();
  });

  it('TX-03：同版本並行儲存只有一個成功', async () => {
    app.state.writeDelay = 60;
    const all = await Promise.all(
      ['2026-10-27', '2026-10-28', '2026-10-29'].map((d) =>
        put(manual(1, [day(d)])),
      ),
    );
    expect(all.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(await planned()).toHaveLength(1);
  });

  it('不同工作可同時排程', async () => {
    const ids = await Promise.all(Array.from({ length: 8 }, insertWork));
    const all = await Promise.all(
      ids.map((id, i) =>
        put(manual(1, [day('2026-10-27'), day(`2026-11-${10 + (i % 4)}`)]), id),
      ),
    );
    expect(all.map((r) => r.status)).toEqual(Array(8).fill(200));
  });
});

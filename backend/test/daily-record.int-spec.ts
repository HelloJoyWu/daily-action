/**
 * 每日工作紀錄 API 整合測試：真實 MariaDB ＋ 完整 AppModule ＋ HTTP。
 *
 * ⚠️ 會清空 DB_TEST_NAME（預設 worklog_test）資料庫。
 */
import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { DataSource } from 'typeorm';
import { API_PREFIX } from '../src/app-setup';
import { Clock } from '../src/common/clock';
import type {
  DailyRecordResponse,
  DayResponse,
  WorkRecordsResponse,
} from '../src/daily-record/daily-record.dto';
import { createTestApp, undoThrough } from './support/test-app';

const URL = `/${API_PREFIX}/daily-records`;
const TODAY = '2026-10-23';
/** 台灣 10/23 23:59:59，下一刻就跨日 */
const BEFORE_MIDNIGHT = '2026-10-23T15:59:59.000Z';
const AFTER_MIDNIGHT = '2026-10-23T16:00:00.000Z';

let app: NestExpressApplication;
let ds: DataSource;
let now: string;
let workId: string;

const http = () => request(app.getHttpServer());
const body = (extra: object = {}) => ({
  workId,
  date: TODAY,
  durationHours: 1,
  content: '內容',
  ...extra,
});
const post = (extra: object = {}) => http().post(URL).send(body(extra));
const patch = (id: string, change: object) =>
  http().patch(`${URL}/${id}`).send(change);
const del = (id: string, version: number) =>
  http().delete(`${URL}/${id}`).send({ version });
const create = async (extra: object = {}) =>
  (await post(extra).expect(201)).body as DailyRecordResponse;
const day = async (date = TODAY) =>
  (await http().get(`${URL}?date=${date}`).expect(200)).body as DayResponse;

async function insertWork(title = 'W') {
  const id = randomUUID();
  await ds.query(
    `INSERT INTO work (id, work_type_id, title, estimated_duration_days, version)
     SELECT ?, id, ?, 5, 1 FROM work_type LIMIT 1`,
    [id, title],
  );
  return id;
}
const deleteWork = (id: string) =>
  http().delete(`/${API_PREFIX}/works/${id}`).send({ version: 1 });
const plan = (id: string, date: string, cancelled = false) =>
  ds.query(
    `INSERT INTO planned_date (id, work_id, date, source, state, cancel_reason, cancelled_at)
     VALUES (UUID(), ?, ?, 'MANUAL', ?, ?, ?)`,
    [
      id,
      date,
      cancelled ? 'CANCELLED' : 'ACTIVE',
      cancelled ? 'USER_REMOVED' : null,
      cancelled ? '2026-10-01 00:00:00' : null,
    ],
  );
const rows = (table: string) =>
  ds.query<Record<string, unknown>[]>(`SELECT * FROM ${table} ORDER BY id`);
const snapshot = async () => ({
  records: await rows('daily_record'),
  planned: await rows('planned_date'),
  works: await rows('work'),
});
const maxDayTotal = async () => {
  const [row] = await ds.query<{ max: string | null }[]>(
    `SELECT MAX(s) AS max FROM (
       SELECT SUM(r.duration_hour) AS s FROM daily_record r
       JOIN work w ON w.id = r.work_id WHERE w.deleted_at IS NULL GROUP BY r.date) t`,
  );
  return Number(row.max);
};

/** 請求必須失敗，且紀錄、排程、工作都沒有改變 */
async function expectRejected(
  send: () => PromiseLike<request.Response>,
  status: number,
  code: string,
) {
  const before = await snapshot();
  const res = await send();
  expect({ status: res.status, body: res.body as object }).toMatchObject({
    status,
    body: { code },
  });
  expect(await snapshot()).toEqual(before);
  return res.body as { details: Record<string, unknown> };
}

beforeAll(async () => {
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  ({ app, ds } = await createTestApp());
  jest.spyOn(app.get(Clock), 'now').mockImplementation(() => new Date(now));
  await ds.query(
    `INSERT INTO work_type (id, name, color) VALUES (UUID(), 'ECN', '#1E88E5')`,
  );
});

afterAll(async () => {
  await app?.close();
  jest.restoreAllMocks();
});

beforeEach(async () => {
  now = BEFORE_MIDNIGHT;
  for (const t of ['daily_record', 'planned_date', 'work', 'work_day']) {
    await ds.query(`DELETE FROM ${t}`);
  }
  workId = await insertWork();
});

describe('新增', () => {
  it('REC-01、REC-03：沒有排程的日期可填；內容去空白、保留換行；工作與排程不變', async () => {
    await plan(workId, '2026-10-20');
    const before = await snapshot();
    const record = await create({
      durationHours: 1.5,
      content: ' 第一行\n第二行 \n',
    });
    expect(record).toEqual({
      id: expect.any(String) as string,
      workId,
      date: TODAY,
      durationHours: 1.5,
      content: '第一行\n第二行',
      version: 1,
      createdAt: expect.any(String) as string,
      updatedAt: expect.any(String) as string,
    });
    const after = await snapshot();
    expect(after.works).toEqual(before.works);
    expect(after.planned).toEqual(before.planned);
  });

  it('REC-02：同工作同日可多筆', async () => {
    await create({ content: 'A' });
    await create({ content: 'B' });
    expect((await day()).items.map((r) => r.content)).toEqual(['A', 'B']);
  });

  it('REC-04：已完成的工作可新增、修改，狀態不變', async () => {
    await ds.query(
      `UPDATE work SET status = 'COMPLETED', completed_at = '2026-10-22 01:00:00' WHERE id = ?`,
      [workId],
    );
    const before = await rows('work');
    const record = await create();
    await patch(record.id, { version: 1, durationHours: 2 }).expect(200);
    expect(await rows('work')).toEqual(before);
  });

  it('REC-05：內容 16000 字可存，16001 字拒絕', async () => {
    const record = await create({ content: '😀'.repeat(16000) });
    expect([...record.content]).toHaveLength(16000);
    await expectRejected(
      () => post({ content: '😀'.repeat(16001) }),
      400,
      'VALIDATION_ERROR',
    );
  });

  it.each([0.1, 0.3, 1.5, 23.9, 24])('HOUR-01：%s 小時可存', async (h) => {
    expect((await create({ durationHours: h })).durationHours).toBe(h);
  });

  it.each<[string, unknown]>([
    ['durationHours', 0],
    ['durationHours', -1],
    ['durationHours', 0.05],
    ['durationHours', 0.25],
    ['durationHours', 24.1],
    ['durationHours', '1.5'],
    ['durationHours', null],
    ['durationHours', undefined],
    ['content', ' \n '],
    ['content', null],
    ['content', undefined],
    ['date', '2026-02-29'],
    ['date', undefined],
    ['workId', 'abc'],
    ['version', 1],
  ])('HOUR-01、REC-05、DATE-03：%s=%j 回 400', async (field, value) => {
    const err = await expectRejected(
      () => post({ [field]: value }),
      400,
      'VALIDATION_ERROR',
    );
    expect(err.details.fields).toHaveProperty(field);
  });

  it('工作不存在或已刪除回 404', async () => {
    await expectRejected(
      () => post({ workId: randomUUID() }),
      404,
      'WORK_NOT_FOUND',
    );
    await deleteWork(workId).expect(204);
    await expectRejected(() => post(), 404, 'WORK_NOT_FOUND');
  });
});

describe('日期限制', () => {
  it('DATE-01：以台灣日期判斷，跨午夜後才能填次日', async () => {
    const tomorrow = { date: '2026-10-24' };
    const err = await expectRejected(
      () => post(tomorrow),
      422,
      'FUTURE_DATE_NOT_ALLOWED',
    );
    expect(err.details).toEqual({ today: TODAY });
    now = AFTER_MIDNIGHT;
    await create(tomorrow);
  });

  it('DATE-02：不能改到未來', async () => {
    const { id } = await create();
    await expectRejected(
      () => patch(id, { version: 1, date: '2026-10-24' }),
      422,
      'FUTURE_DATE_NOT_ALLOWED',
    );
  });

  it('DATE-03：閏日與很久以前的日期可以補填', async () => {
    await create({ date: '2024-02-29' });
    await create({ date: '2020-01-01' });
  });
});

describe('單日 24 小時上限', () => {
  it('HOUR-02：0.1 小時累加 240 筆恰好 24，第 241 筆拒絕', async () => {
    for (let i = 0; i < 240; i++) await create({ durationHours: 0.1 });
    expect(await day()).toMatchObject({ totalHours: 24, remainingHours: 0 });
    await expectRejected(
      () => post({ durationHours: 0.1 }),
      422,
      'DAILY_HOURS_EXCEEDED',
    );
  });

  it('HOUR-03：跨工作合計，錯誤附已填與剩餘時數', async () => {
    await create({ durationHours: 20.5 });
    const other = await insertWork();
    const err = await expectRejected(
      () => post({ workId: other, durationHours: 3.6 }),
      422,
      'DAILY_HOURS_EXCEEDED',
    );
    expect(err.details).toEqual({
      date: TODAY,
      recordedHours: 20.5,
      remainingHours: 3.5,
    });
    await create({ workId: other, durationHours: 3.5 });
    // 其他日期不受影響
    await create({ date: '2026-10-22', durationHours: 24 });
  });

  it('TC11-HOUR-003：12+12 → 11+12 → 13+12 拒絕', async () => {
    const a = await create({ durationHours: 12 });
    await create({ durationHours: 12 });
    expect((await day()).totalHours).toBe(24);
    await patch(a.id, { version: 1, durationHours: 11 }).expect(200);
    expect((await day()).totalHours).toBe(23);
    const err = await expectRejected(
      () => patch(a.id, { version: 2, durationHours: 13 }),
      422,
      'DAILY_HOURS_EXCEEDED',
    );
    expect(err.details).toMatchObject({
      recordedHours: 12,
      remainingHours: 12,
    });
    expect((await day()).totalHours).toBe(23);
  });

  it('HOUR-04：滿額時仍可改內容，不重複計算本筆', async () => {
    const a = await create({ durationHours: 24 });
    const res = await patch(a.id, {
      version: 1,
      durationHours: 24,
      content: 'B',
    }).expect(200);
    expect(res.body).toMatchObject({ content: 'B', version: 2 });
  });

  it('HOUR-05：已刪除工作的時數不計入', async () => {
    await create({ durationHours: 24 });
    const other = await insertWork();
    await expectRejected(
      () => post({ workId: other }),
      422,
      'DAILY_HOURS_EXCEEDED',
    );
    await deleteWork(workId).expect(204);
    await create({ workId: other, durationHours: 24 });
    expect(await day()).toMatchObject({
      totalHours: 24,
      items: [{ workId: other }],
    });
    expect(await rows('daily_record')).toHaveLength(2);
  });

  it('HOUR-06：換日期檢查新日期', async () => {
    await create({ date: '2026-10-22', durationHours: 24 });
    const a = await create({ durationHours: 2 });
    await expectRejected(
      () => patch(a.id, { version: 1, date: '2026-10-22' }),
      422,
      'DAILY_HOURS_EXCEEDED',
    );
    await patch(a.id, { version: 1, date: '2026-10-21' }).expect(200);
    expect((await day()).totalHours).toBe(0);
    expect((await day('2026-10-21')).totalHours).toBe(2);
  });
});

describe('修改與刪除', () => {
  it('只改提供的欄位；updatedAt 不早於 createdAt', async () => {
    const a = await create();
    const res = await patch(a.id, { version: 1, content: ' B ' }).expect(200);
    const after = res.body as DailyRecordResponse;
    expect(after).toEqual({
      ...a,
      content: 'B',
      version: 2,
      updatedAt: expect.any(String) as string,
    });
    expect(after.updatedAt >= after.createdAt).toBe(true);
  });

  it('VER-01：過期版本 409；相同內容不增加版本', async () => {
    const a = await create();
    const same = await patch(a.id, {
      version: 1,
      durationHours: 1,
      content: '內容',
    }).expect(200);
    expect(same.body).toEqual(a);
    await patch(a.id, { version: 1, content: 'B' }).expect(200);
    for (const send of [
      () => patch(a.id, { version: 1, content: 'C' }),
      () => del(a.id, 1),
    ]) {
      const err = await expectRejected(send, 409, 'VERSION_CONFLICT');
      expect(err.details).toEqual({ currentVersion: 2 });
    }
  });

  it.each([
    { version: 1 },
    { content: 'B' },
    { version: 1, content: null },
    { version: 1, date: null },
    { version: 1, durationHours: 0.25 },
    { version: 1, id: 'x' },
  ])('%j 回 400', async (change) => {
    const a = await create();
    await expectRejected(() => patch(a.id, change), 400, 'VALIDATION_ERROR');
  });

  it('MOVE-01：可改到其他工作；目標不存在或已刪除回 404', async () => {
    const a = await create();
    const other = await insertWork();
    const gone = await insertWork();
    await deleteWork(gone).expect(204);
    for (const target of [gone, randomUUID()]) {
      await expectRejected(
        () => patch(a.id, { version: 1, workId: target }),
        404,
        'WORK_NOT_FOUND',
      );
    }
    const res = await patch(a.id, { version: 1, workId: other }).expect(200);
    expect(res.body).toMatchObject({ workId: other, version: 2 });
  });

  it('DEL-01：刪除後時數釋出；再刪 404', async () => {
    const a = await create({ durationHours: 24 });
    await del(a.id, 1).expect(204);
    expect(await day()).toMatchObject({ totalHours: 0, items: [] });
    await expectRejected(() => del(a.id, 1), 404, 'DAILY_RECORD_NOT_FOUND');
    await create({ durationHours: 24 });
  });

  it('DEL-02：所屬工作已刪除時，修改與刪除回 404，原列保留', async () => {
    const a = await create();
    const other = await insertWork();
    await deleteWork(workId).expect(204);
    for (const send of [
      () => patch(a.id, { version: 1, content: 'B' }),
      () => patch(a.id, { version: 1, workId: other }),
      () => del(a.id, 1),
    ]) {
      await expectRejected(send, 404, 'DAILY_RECORD_NOT_FOUND');
    }
    await http()
      .get(`/${API_PREFIX}/works/${workId}/daily-records`)
      .expect(404);
  });

  it('不存在 404、非 UUID 400', async () => {
    await patch(randomUUID(), { version: 1, content: 'B' }).expect(404);
    await patch('abc', { version: 1, content: 'B' }).expect(400);
    await http().delete(`${URL}/abc`).send({ version: 1 }).expect(400);
  });
});

describe('查詢', () => {
  it('VIEW-01：單日檢視只含未刪除工作與有效排程', async () => {
    const [planned, cancelled, gone] = [
      await insertWork('有排程'),
      await insertWork('已取消'),
      await insertWork('已刪除'),
    ];
    await plan(planned, TODAY);
    await plan(planned, '2026-10-22');
    await plan(cancelled, TODAY, true);
    await plan(gone, TODAY);
    await create({ workId: gone });
    await create({ workId: cancelled, durationHours: 2.5 });
    await create({ date: '2026-10-22' });
    await deleteWork(gone).expect(204);

    const view = await day();
    expect(view).toMatchObject({
      date: TODAY,
      totalHours: 2.5,
      remainingHours: 21.5,
    });
    expect(view.items).toHaveLength(1);
    expect(view.items[0].work).toEqual({
      id: cancelled,
      title: '已取消',
      status: 'IN_PROGRESS',
      workTypeId: expect.any(String) as string,
    });
    expect(view.plannedWorks.map((w) => w.title)).toEqual(['有排程']);
  });

  it('未來日期可查詢但沒有紀錄；日期缺少或無效回 400', async () => {
    await plan(workId, '2026-11-02');
    expect(await day('2026-11-02')).toMatchObject({
      items: [],
      plannedWorks: [{ id: workId }],
    });
    for (const qs of [
      '',
      '?date=',
      '?date=2026-02-30',
      '?date=2026-10-23&x=1',
    ]) {
      await http()
        .get(URL + qs)
        .expect(400);
    }
  });

  it('VIEW-02：依工作查詢，日期新到舊；總時數不限本頁', async () => {
    for (const [date, h] of [
      ['2026-10-20', 0.1],
      ['2026-10-22', 0.2],
      ['2026-10-21', 0.3],
    ]) {
      await create({ date, durationHours: h });
    }
    await create({ workId: await insertWork() });
    const get = async (qs: string) =>
      (
        await http()
          .get(`/${API_PREFIX}/works/${workId}/daily-records?${qs}`)
          .expect(200)
      ).body as WorkRecordsResponse;
    const first = await get('pageSize=2');
    expect(first.items.map((r) => r.date)).toEqual([
      '2026-10-22',
      '2026-10-21',
    ]);
    expect(first).toMatchObject({ total: 3, totalHours: 0.6 });
    expect((await get('page=2&pageSize=2')).totalHours).toBe(0.6);
  });

  it('沒有紀錄的工作總時數為 0', async () => {
    await http()
      .get(`/${API_PREFIX}/works/${workId}/daily-records`)
      .expect(200, {
        items: [],
        page: 1,
        pageSize: 20,
        total: 0,
        totalHours: 0,
      });
  });
});

describe('交易與並行', () => {
  it('TX-01：同一天 8 個請求各 8 小時，恰好 3 個成功', async () => {
    for (let round = 0; round < 5; round++) {
      await ds.query('DELETE FROM daily_record');
      await ds.query('DELETE FROM work_day');
      const others = [workId, await insertWork(), await insertWork()];
      const res = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          post({ workId: others[i % 3], durationHours: 8 }),
        ),
      );
      expect(res.map((r) => r.status).sort()).toEqual([
        201, 201, 201, 422, 422, 422, 422, 422,
      ]);
      expect(await maxDayTotal()).toBe(24);
    }
  });

  it('TX-02：並行搬移日期與改時數，任何一天不超過 24', async () => {
    const seen = new Set<number>();
    for (let round = 0; round < 8; round++) {
      await ds.query('DELETE FROM daily_record');
      await ds.query('DELETE FROM work_day');
      const records: DailyRecordResponse[] = [];
      for (let i = 0; i < 12; i++) {
        records.push(
          await create({ date: `2026-10-${10 + (i % 6)}`, durationHours: 8 }),
        );
      }
      const res = await Promise.all(
        records.map((r, i) =>
          patch(r.id, {
            version: 1,
            date: `2026-10-${10 + ((i * 5 + round) % 6)}`,
            durationHours: [4, 8, 12][(i + round) % 3],
          }),
        ),
      );
      res.forEach((r) => seen.add(r.status));
      expect(await maxDayTotal()).toBeLessThanOrEqual(24);
    }
    // 事先建立日期列後不應再死鎖
    expect([200, 422]).toEqual(expect.arrayContaining([...seen]));
  });

  it('TX-03：新增紀錄與刪除工作同時發生', async () => {
    for (let i = 0; i < 20; i++) {
      const id = await insertWork();
      const requests = [
        post({ workId: id, durationHours: 0.1 }),
        deleteWork(id),
      ];
      if (i % 2) requests.reverse();
      const res = await Promise.all(requests);
      if (i % 2) res.reverse();
      expect(res[1].status).toBe(204);
      const [{ n }] = await ds.query<{ n: string }[]>(
        'SELECT COUNT(*) AS n FROM daily_record WHERE work_id = ?',
        [id],
      );
      // 成功代表寫入時工作仍存在；失敗則不得留下紀錄
      expect([res[0].status, Number(n)]).toEqual(
        res[0].status === 201 ? [201, 1] : [404, 0],
      );
    }
  });

  it('TX-03：紀錄寫入進行中，刪除工作必須等待', async () => {
    // 讓 API 交易在寫入時停留，期間嘗試刪除同一個工作
    await ds.query(
      `CREATE TRIGGER test_slow_insert BEFORE INSERT ON daily_record
       FOR EACH ROW SET @slow = SLEEP(1.5)`,
    );
    let deleted = false;
    try {
      const saving = post().then((r) => r);
      await new Promise((r) => setTimeout(r, 300));
      const deleting = deleteWork(workId).then((r) => {
        deleted = true;
        return r;
      });
      // 刪除單獨執行遠少於 700 ms；此時紀錄的交易仍停在寫入
      await new Promise((r) => setTimeout(r, 700));
      expect(deleted).toBe(false);
      expect((await saving).status).toBe(201);
      expect((await deleting).status).toBe(204);
    } finally {
      await ds.query('DROP TRIGGER test_slow_insert');
    }
  });

  it('TX-04：寫入失敗時整筆 rollback', async () => {
    const a = await create();
    await ds.query(
      `CREATE TRIGGER test_fail_update BEFORE UPDATE ON daily_record
       FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'injected'`,
    );
    try {
      await expectRejected(
        () => patch(a.id, { version: 1, durationHours: 2 }),
        500,
        'INTERNAL_ERROR',
      );
    } finally {
      await ds.query('DROP TRIGGER test_fail_update');
    }
  });

  it('同版本並行修改只有一個成功', async () => {
    const a = await create();
    const res = await Promise.all(
      ['A', 'B', 'C'].map((content) => patch(a.id, { version: 1, content })),
    );
    expect(res.map((r) => r.status).sort()).toEqual([200, 409, 409]);
  });
});

describe('MIG-01：DailyRecordHours migration', () => {
  const insertOld = (hours: number) =>
    ds.query(
      `INSERT INTO daily_record (id, work_id, date, duration_hour, content) VALUES (UUID(), ?, ?, ?, 'x')`,
      [workId, TODAY, hours],
    );

  it('保留既有工時並回填日期；有小數 2 位時停止且不改資料', async () => {
    await undoThrough(ds, 'DailyRecordHours1797990000000');
    try {
      await insertOld(1.5);
      await insertOld(0.25);
      const before = await rows('daily_record');
      await expect(ds.runMigrations()).rejects.toThrow(/超過小數 1 位.*0\.25/);
      expect(await rows('daily_record')).toEqual(before);
      await ds.query('DELETE FROM daily_record WHERE duration_hour = 0.25');
    } finally {
      await ds.runMigrations();
    }
    expect(await rows('daily_record')).toMatchObject([
      { duration_hour: '1.5', version: 1 },
    ]);
    // 回填日期後，既有紀錄可以直接修改
    const [{ id }] = (await day()).items;
    await patch(id, { version: 1, durationHours: 2 }).expect(200);
  });
});

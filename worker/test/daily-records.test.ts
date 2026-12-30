/**
 * 移植自 backend/test/daily-record.int-spec.ts 與 unlinked-record.int-spec.ts 的每日紀錄部分。
 * 刪除工作的 API 屬於 M4-2，這裡先直接更新資料庫；完成後改用 API。
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  expectStatus,
  startApp,
  type App,
  type Reply,
} from './support/harness.ts';

const URL = '/daily-records';
const TODAY = '2026-10-23';
/** 台灣 10/23 23:59:59，下一刻就跨日 */
const BEFORE_MIDNIGHT = '2026-10-23T15:59:59.000Z';
const AFTER_MIDNIGHT = '2026-10-23T16:00:00.000Z';
const TYPE = randomUUID();

let app: App;
let workId: string;
let workCount = 0;

const post = (extra: object = {}) =>
  app.post(URL, {
    workId,
    date: TODAY,
    durationHours: 1,
    content: '內容',
    ...extra,
  });
const patch = (id: string, change: unknown) =>
  app.patch(`${URL}/${id}`, change);
const del = (id: string, version: number) =>
  app.del(`${URL}/${id}`, { version });
const create = async (extra: object = {}) =>
  expectStatus(await post(extra), 201).body;
const day = async (date = TODAY) =>
  expectStatus(await app.get(`${URL}?date=${date}`), 200).body;
const ofWork = async (id: string, qs = '') =>
  expectStatus(await app.get(`/works/${id}/daily-records?${qs}`), 200).body;

async function insertWork(title = 'W') {
  const id = randomUUID();
  await app.query(
    `INSERT INTO work (id, work_type_id, title, estimated_duration_days, created_at, updated_at)
     VALUES (?1, ?2, ?3, 5, ?4, ?4)`,
    [
      id,
      TYPE,
      title,
      new Date(Date.UTC(2026, 0, 1) + workCount++).toISOString(),
    ],
  );
  return id;
}
const deleteWork = (id: string) =>
  app.del(`/works/${id}`, { version: 1 }).then((r) => expectStatus(r, 204));
const plan = (id: string, date: string, cancelled = false) =>
  app.query(
    `INSERT INTO planned_date (id, work_id, date, source, state, cancel_reason, cancelled_at, created_at, updated_at)
     VALUES (?1, ?2, ?3, 'MANUAL', ?4, ?5, ?6, 't', 't')`,
    [
      randomUUID(),
      id,
      date,
      cancelled ? 'CANCELLED' : 'ACTIVE',
      cancelled ? 'USER_REMOVED' : null,
      cancelled ? 't' : null,
    ],
  );
const rows = (table: string) => app.query(`SELECT * FROM ${table} ORDER BY id`);
const snapshot = async () => [
  await rows('daily_record'),
  await rows('planned_date'),
  await rows('work'),
  await app.query('SELECT * FROM batch_guard'),
  await app.query('SELECT * FROM session_guard'),
];
/** 直接從資料庫加總，不經過被測程式 */
const maxDayTotal = async () =>
  ((
    await app.query<{ max: number | null }>(
      `SELECT MAX(s) AS max FROM (SELECT SUM(r.tenths) AS s FROM daily_record r
       LEFT JOIN work w ON w.id = r.work_id WHERE w.deleted_at IS NULL GROUP BY r.date)`,
    )
  )[0]!.max ?? 0) / 10;
const statuses = (all: Reply[]) => all.map((r) => r.status).sort();

/** 請求必須失敗，且紀錄、排程、工作都沒有改變 */
async function expectRejected(
  send: () => Promise<Reply>,
  status: number,
  code: string,
) {
  const before = await snapshot();
  const res = await send();
  expect([res.status, res.body.code]).toEqual([status, code]);
  expect(await snapshot()).toEqual(before);
  return res.body;
}

beforeAll(async () => {
  app = await startApp();
  await app.query(
    `INSERT INTO work_type VALUES (?, 'ECN', 'ecn', '#1E88E5', 't', 't')`,
    [TYPE],
  );
});
afterAll(() => app?.stop());
beforeEach(async () => {
  app.state.now = BEFORE_MIDNIGHT;
  app.state.writeDelay = 0;
  for (const t of ['daily_record', 'planned_date', 'work'])
    await app.query(`DELETE FROM ${t}`);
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
      id: expect.any(String),
      workId,
      date: TODAY,
      durationHours: 1.5,
      content: '第一行\n第二行',
      version: 1,
      createdAt: BEFORE_MIDNIGHT,
      updatedAt: BEFORE_MIDNIGHT,
    });
    expect((await snapshot()).slice(1)).toEqual(before.slice(1));
  });

  it('REC-02：同工作同日可多筆，依建立順序', async () => {
    await create({ content: 'A' });
    app.state.now = '2026-10-23T15:59:59.001Z';
    await create({ content: 'B' });
    expect((await day()).items.map((r: any) => r.content)).toEqual(['A', 'B']);
  });

  it('REC-04：已完成的工作可新增、修改，狀態不變', async () => {
    await app.query(
      `UPDATE work SET status = 'COMPLETED', completed_at = 't' WHERE id = ?`,
      [workId],
    );
    const before = await rows('work');
    const record = await create();
    expectStatus(await patch(record.id, { version: 1, durationHours: 2 }), 200);
    expect(await rows('work')).toEqual(before);
  });

  it('REC-05：內容 16000 字可存，16001 字拒絕；內容超過 1 MB 回 413', async () => {
    const record = await create({ content: '😀'.repeat(16000) });
    expect([...record.content]).toHaveLength(16000);
    await expectRejected(
      () => post({ content: '😀'.repeat(16001) }),
      400,
      'VALIDATION_ERROR',
    );
    await expectRejected(
      () => post({ content: 'a'.repeat(1024 * 1024) }),
      413,
      'PAYLOAD_TOO_LARGE',
    );
  });

  it.each([0.1, 0.3, 1.5, 2.3, 23.9, 24])('HOUR-01：%s 小時可存', async (h) => {
    expect((await create({ durationHours: h })).durationHours).toBe(h);
    expect((await day()).totalHours).toBe(h);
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
    ['workId', ''],
    ['workId', 0],
    ['workId', false],
    ['version', 1],
    ['__proto__x', 1],
  ])('HOUR-01、REC-05、DATE-03：%s=%j 回 400', async (field, value) => {
    const err = await expectRejected(
      () => post({ [field]: value }),
      400,
      'VALIDATION_ERROR',
    );
    expect(err.details.fields).toHaveProperty(field);
  });

  it('body 不是 JSON、不是物件、含 __proto__ 都回 400', async () => {
    for (const raw of [
      '',
      '[]',
      'null',
      '1',
      '{',
      '{"__proto__":{"date":"2026-10-23"}}',
    ]) {
      await expectRejected(
        () => app.send('POST', URL, { raw }),
        400,
        'VALIDATION_ERROR',
      );
    }
    const headers = { 'content-type': 'text/plain' };
    await expectRejected(
      () => app.send('POST', URL, { raw: '{}', headers }),
      400,
      'VALIDATION_ERROR',
    );
  });

  it('工作不存在或已刪除回 404；同時是未來日期時仍先說明工作不存在', async () => {
    await expectRejected(
      () => post({ workId: randomUUID() }),
      404,
      'WORK_NOT_FOUND',
    );
    await expectRejected(
      () => post({ workId: randomUUID(), date: '2026-10-24' }),
      404,
      'WORK_NOT_FOUND',
    );
    await deleteWork(workId);
    await expectRejected(() => post(), 404, 'WORK_NOT_FOUND');
  });

  it('大寫的工作編號視為相同', async () => {
    expect((await create({ workId: workId.toUpperCase() })).workId).toBe(
      workId,
    );
  });

  it.each([{ workId: null }, { workId: undefined }])(
    'CR REC-01、API-01：沒有任何工作時可新增 %j',
    async (extra) => {
      await app.query('DELETE FROM work');
      const record = await create(extra);
      expect(record).toMatchObject({ workId: null, version: 1 });
      expect(await day()).toMatchObject({
        totalHours: 1,
        remainingHours: 23,
        items: [{ id: record.id, workId: null, work: null }],
        plannedWorks: [],
      });
      expect(await rows('work')).toEqual([]);
    },
  );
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
    await expectRejected(
      () => post({ ...tomorrow, workId: null }),
      422,
      'FUTURE_DATE_NOT_ALLOWED',
    );
    app.state.now = AFTER_MIDNIGHT;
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
  it('HOUR-02、TX-02：0.1 小時累加 240 筆恰好 24，第 241 筆拒絕', async () => {
    const all = await Promise.all(
      Array.from({ length: 240 }, () => post({ durationHours: 0.1 })),
    );
    expect(new Set(statuses(all))).toEqual(new Set([201]));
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
    await create({ date: '2026-10-22', durationHours: 24 });
  });

  it('TC11-HOUR-003：12+12 → 11+12 → 13+12 拒絕', async () => {
    const a = await create({ durationHours: 12 });
    await create({ durationHours: 12 });
    expect((await day()).totalHours).toBe(24);
    expectStatus(await patch(a.id, { version: 1, durationHours: 11 }), 200);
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
  });

  it('HOUR-04：滿額時仍可改內容，不重複計算本筆', async () => {
    const a = await create({ durationHours: 24 });
    const res = expectStatus(
      await patch(a.id, { version: 1, durationHours: 24, content: 'B' }),
      200,
    );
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
    await deleteWork(workId);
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
    expectStatus(await patch(a.id, { version: 1, date: '2026-10-21' }), 200);
    expect((await day()).totalHours).toBe(0);
    expect((await day('2026-10-21')).totalHours).toBe(2);
  });

  it('CR SUM-01：關聯 20＋未關聯 4 後，再加 0.1 被拒絕；滿額仍可只改關聯', async () => {
    await create({ durationHours: 20 });
    const { id } = await create({ workId: null, durationHours: 4 });
    for (const extra of [{ workId: null }, { workId: await insertWork() }]) {
      await expectRejected(
        () => post({ ...extra, durationHours: 0.1 }),
        422,
        'DAILY_HOURS_EXCEEDED',
      );
    }
    await expectRejected(
      () => patch(id, { version: 1, durationHours: 4.1 }),
      422,
      'DAILY_HOURS_EXCEEDED',
    );
    expectStatus(
      await patch(id, { version: 1, workId: await insertWork() }),
      200,
    );
  });
});

describe('修改與刪除', () => {
  it('只改提供的欄位；更新時間改變、建立時間不變', async () => {
    const a = await create();
    app.state.now = AFTER_MIDNIGHT;
    const { body } = expectStatus(
      await patch(a.id, { version: 1, content: ' B ' }),
      200,
    );
    expect(body).toEqual({
      ...a,
      content: 'B',
      version: 2,
      updatedAt: AFTER_MIDNIGHT,
    });
  });

  it('VER-01：過期版本 409；相同內容不增加版本', async () => {
    const a = await create();
    const same = expectStatus(
      await patch(a.id, { version: 1, durationHours: 1, content: '內容' }),
      200,
    );
    expect(same.body).toEqual(a);
    expectStatus(await patch(a.id, { version: 1, content: 'B' }), 200);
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
    { version: 1, durationHours: null },
    { version: 1, durationHours: 0.25 },
    { version: 1, workId: '' },
    { version: 0, content: 'B' },
    { version: '1', content: 'B' },
    { version: 1, id: 'x' },
  ])('%j 回 400', async (change) => {
    const a = await create();
    await expectRejected(() => patch(a.id, change), 400, 'VALIDATION_ERROR');
  });

  it('MOVE-01：可改到其他工作；目標不存在或已刪除回 404', async () => {
    const a = await create();
    const [other, gone] = [await insertWork(), await insertWork()];
    await deleteWork(gone);
    for (const target of [gone, randomUUID()]) {
      await expectRejected(
        () => patch(a.id, { version: 1, workId: target }),
        404,
        'WORK_NOT_FOUND',
      );
    }
    const res = expectStatus(
      await patch(a.id, { version: 1, workId: other }),
      200,
    );
    expect(res.body).toMatchObject({ workId: other, version: 2 });
  });

  it('CR API-02：建立、更換、解除關聯，只改關聯；未提供代表不變', async () => {
    const [a, b] = [await insertWork('A'), await insertWork('B')];
    const record = await create({ workId: null, durationHours: 1.5 });
    let version = 1;
    for (const target of [a, b, null]) {
      const { body } = expectStatus(
        await patch(record.id, { version, workId: target }),
        200,
      );
      version++;
      expect(body).toEqual({ ...record, workId: target, version });
      expect((await day()).items[0].work?.id ?? null).toBe(target);
      for (const id of [a, b]) {
        const list = await ofWork(id);
        expect([list.total, list.totalHours]).toEqual(
          id === target ? [1, 1.5] : [0, 0],
        );
      }
    }
    expectStatus(await patch(record.id, { version, workId: a }), 200);
    const kept = await patch(record.id, {
      version: version + 1,
      content: '新',
    });
    expect(kept.body).toMatchObject({ workId: a, content: '新' });
  });

  it('CR API-03：重送相同 null 不增版；過期版本拒絕', async () => {
    const { id } = await create({ workId: null });
    expect((await patch(id, { version: 1, workId: null })).body.version).toBe(
      1,
    );
    expectStatus(await patch(id, { version: 1, content: '新' }), 200);
    await expectRejected(
      () => patch(id, { version: 1, workId: null }),
      409,
      'VERSION_CONFLICT',
    );
  });

  it('DEL-01：刪除後時數釋出；再刪 404', async () => {
    const a = await create({ durationHours: 24 });
    expectStatus(await del(a.id, 1), 204);
    expect(await day()).toMatchObject({ totalHours: 0, items: [] });
    await expectRejected(() => del(a.id, 1), 404, 'DAILY_RECORD_NOT_FOUND');
    await create({ durationHours: 24 });
  });

  it('DEL-02：所屬工作已刪除時，修改、解除關聯與刪除回 404，原列保留', async () => {
    const a = await create();
    const other = await insertWork();
    await deleteWork(workId);
    for (const send of [
      () => patch(a.id, { version: 1, content: 'B' }),
      () => patch(a.id, { version: 1, workId: other }),
      () => patch(a.id, { version: 1, workId: null }),
      () => del(a.id, 1),
    ]) {
      await expectRejected(send, 404, 'DAILY_RECORD_NOT_FOUND');
    }
    expectStatus(await app.get(`/works/${workId}/daily-records`), 404);
  });

  it('不存在 404、非 UUID 400', async () => {
    expectStatus(await patch(randomUUID(), { version: 1, content: 'B' }), 404);
    expectStatus(await patch('abc', { version: 1, content: 'B' }), 400);
    expectStatus(await del('abc', 1), 400);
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
    await deleteWork(gone);
    const view = await day();
    expect(view).toMatchObject({
      date: TODAY,
      totalHours: 2.5,
      remainingHours: 21.5,
    });
    expect(view.items).toHaveLength(1);
    const summary = (id: string, title: string) => ({
      id,
      title,
      status: 'IN_PROGRESS',
      workTypeId: TYPE,
    });
    expect(view.items[0].work).toEqual(summary(cancelled, '已取消'));
    expect(view.plannedWorks).toEqual([summary(planned, '有排程')]);
    expect(Object.keys(view.items[0]).sort()).toEqual([
      'content',
      'createdAt',
      'date',
      'durationHours',
      'id',
      'updatedAt',
      'version',
      'work',
      'workId',
    ]);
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
      '?date=2026-10-23&date=2026-10-22',
    ]) {
      expectStatus(await app.get(URL + qs), 400);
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
    await create({ workId: null });
    const first = await ofWork(workId, 'pageSize=2');
    expect(first.items.map((r: any) => r.date)).toEqual([
      '2026-10-22',
      '2026-10-21',
    ]);
    expect(first).toMatchObject({ total: 3, totalHours: 0.6 });
    expect(await ofWork(workId, 'page=2&pageSize=2')).toMatchObject({
      totalHours: 0.6,
      items: [{ date: '2026-10-20' }],
    });
  });

  it('沒有紀錄的工作總時數為 0', async () => {
    expect(await ofWork(workId)).toEqual({
      items: [],
      page: 1,
      pageSize: 20,
      total: 0,
      totalHours: 0,
    });
  });
});

describe('交易與並行', () => {
  it('TX-01：同一天 8 個請求各 8 小時，恰好 3 個成功（含未關聯）', async () => {
    for (let round = 0; round < 5; round++) {
      await app.query('DELETE FROM daily_record');
      const targets = [workId, await insertWork(), null];
      const all = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          post({ workId: targets[i % 3], durationHours: 8 }),
        ),
      );
      expect(statuses(all)).toEqual([201, 201, 201, 422, 422, 422, 422, 422]);
      expect(await maxDayTotal()).toBe(24);
    }
  });

  it('TX-01：並行搬移日期、改時數、改關聯與刪除工作，任何一天不超過 24', async () => {
    const seen = new Set<number>();
    for (let round = 0; round < 10; round++) {
      await app.query('DELETE FROM daily_record');
      const gone = await insertWork();
      const records = [];
      for (let i = 0; i < 12; i++) {
        records.push(
          await create({
            workId: [null, workId, gone][i % 3],
            date: `2026-10-${10 + (i % 6)}`,
            durationHours: 8,
          }),
        );
      }
      const [, ...all] = await Promise.all([
        deleteWork(gone),
        ...records.map((r, i) =>
          patch(r.id, {
            version: 1,
            date: `2026-10-${10 + ((i * 5 + round) % 6)}`,
            durationHours: [4, 8, 12][(i + round) % 3],
            workId: [gone, null, workId][(i + round) % 3],
          }),
        ),
      ]);
      all.forEach((r) => seen.add(r.status));
      expect(await maxDayTotal()).toBeLessThanOrEqual(24);
      // 成功的回應必須與資料庫一致，失敗的必須維持原樣
      for (const [i, r] of all.entries()) {
        const [row] = await app.query(
          'SELECT version, tenths FROM daily_record WHERE id = ?',
          [records[i].id],
        );
        expect(row).toEqual(
          r.status === 200
            ? { version: 2, tenths: r.body.durationHours * 10 }
            : { version: 1, tenths: 80 },
        );
      }
    }
    expect([200, 404, 422]).toEqual(expect.arrayContaining([...seen]));
    expect(seen).toContain(200);
  });

  it('TX-04：新增、關聯紀錄與刪除工作交錯，兩種先後順序都發生過且結果一致', async () => {
    const outcomes = { create: new Set<number>(), link: new Set<number>() };
    const later = (ms: number) =>
      new Promise((r) => setTimeout(r, Math.max(0, ms)));
    for (let i = 0; i < 60; i++) {
      const id = await insertWork();
      const free = await create({ workId: null, durationHours: 0.1 });
      // 相對時間由「刪除先送出」逐步移到「紀錄先送出」，涵蓋寫入前、寫入中、寫入後
      const offset = (i % 30) - 15;
      const [created, linked] = await Promise.all([
        later(-offset).then(() => post({ workId: id, durationHours: 0.1 })),
        later(-offset).then(() => patch(free.id, { version: 1, workId: id })),
        later(offset).then(() => deleteWork(id)),
      ]);
      const saved = await app.query<{ id: string }>(
        'SELECT id FROM daily_record WHERE work_id = ?',
        [id],
      );
      const expected = [
        ...(created.status === 201 ? [created.body.id] : []),
        ...(linked.status === 200 ? [free.id] : []),
      ];
      expect(saved.map((r) => r.id).sort()).toEqual(expected.sort());
      outcomes.create.add(created.status);
      outcomes.link.add(linked.status);
    }
    expect(outcomes.create).toEqual(new Set([201, 404]));
    expect(outcomes.link).toEqual(new Set([200, 404]));
  });

  it('TX-03：同版本並行修改只有一個成功；並行刪除也是', async () => {
    const a = await create();
    // 每個請求都先讀到版本 1，才開始寫入
    app.state.writeDelay = 100;
    const all = await Promise.all(
      ['A', 'B', 'C', 'D'].map((content) =>
        patch(a.id, { version: 1, content }),
      ),
    );
    expect(statuses(all)).toEqual([200, 409, 409, 409]);
    const winner = all.find((r) => r.status === 200)!;
    expect((await day()).items[0]).toMatchObject({
      version: 2,
      content: winner.body.content,
    });
    for (const r of all.filter((x) => x.status === 409)) {
      expect(r.body).toMatchObject({
        code: 'VERSION_CONFLICT',
        details: { currentVersion: 2 },
      });
    }
    expect(statuses(await Promise.all([del(a.id, 2), del(a.id, 2)]))).toEqual([
      204, 404,
    ]);
  });

  it('TX-03：讀取之後、寫入之前，紀錄被刪除或所屬工作被刪除', async () => {
    app.state.writeDelay = 150;
    const other = await insertWork();
    for (const [change, interfere, code] of [
      [
        { content: 'B' },
        (id: string) =>
          app.query('DELETE FROM daily_record WHERE id = ?', [id]),
        'DAILY_RECORD_NOT_FOUND',
      ],
      [{ content: 'B' }, () => deleteWork(workId), 'DAILY_RECORD_NOT_FOUND'],
      [{ workId: other }, () => deleteWork(other), 'WORK_NOT_FOUND'],
    ] as const) {
      await app.query('DELETE FROM daily_record');
      await app.query('UPDATE work SET deleted_at = NULL');
      const a = await create();
      const saving = patch(a.id, { version: 1, ...change });
      await new Promise((r) => setTimeout(r, 75));
      app.state.writeDelay = 0; // 只延遲修改，不延遲刪除
      await interfere(a.id);
      app.state.writeDelay = 150;
      const before = await rows('daily_record');
      const res = await saving;
      expect([res.status, res.body.code]).toEqual([404, code]);
      expect(await rows('daily_record')).toEqual(before);
    }
  });

  it('TX-07：寫入失敗時不留下任何改變，不透露內部訊息', async () => {
    const a = await create();
    await app.query(
      `CREATE TRIGGER test_fail AFTER UPDATE ON daily_record BEGIN SELECT RAISE(ABORT, 'injected'); END`,
    );
    try {
      const err = await expectRejected(
        () => patch(a.id, { version: 1, durationHours: 2 }),
        500,
        'INTERNAL_ERROR',
      );
      expect(JSON.stringify(err)).not.toContain('injected');
    } finally {
      await app.query('DROP TRIGGER test_fail');
    }
  });
});

it('常用操作只和資料庫來回一次', async () => {
  const trips = (r: Reply) =>
    /desc="(\d+)x/.exec(r.headers.get('server-timing') ?? '')?.[1];
  const created = await post();
  const { id } = created.body;
  const all = [
    created,
    await app.get(`${URL}?date=${TODAY}`),
    await app.get(`/works/${workId}/daily-records`),
    await patch(id, { version: 1, durationHours: 2, workId: null }),
    await patch(id, { version: 1, content: '過期' }),
    await del(id, 2),
  ];
  expect(all.map((r) => r.status)).toEqual([201, 200, 200, 200, 409, 204]);
  expect(all.map(trips)).toEqual(['1', '1', '1', '1', '1', '1']);
});

describe('資料庫本身的保護：不經過 API 也不能違反規則', () => {
  const insert = (tenths: number, work: string | null) =>
    app.query(
      `INSERT INTO daily_record (id, work_id, date, tenths, content, created_at, updated_at) VALUES (?, ?, ?, ?, 'x', 't', 't')`,
      [randomUUID(), work, TODAY, tenths],
    );
  it('單日上限、已刪除工作、時數範圍', async () => {
    await insert(200, null);
    await expect(insert(41, workId)).rejects.toThrow('DAILY_HOURS_EXCEEDED');
    await expect(insert(0, null)).rejects.toThrow('CHECK');
    await deleteWork(workId);
    await expect(insert(1, workId)).rejects.toThrow('WORK_NOT_FOUND');
    await expect(insert(1, randomUUID())).rejects.toThrow('WORK_NOT_FOUND');
    expect(await rows('daily_record')).toHaveLength(1);
  });
});

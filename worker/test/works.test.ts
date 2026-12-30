/** 移植自 backend/test 的 work、work-status 整合測試，並補上強制交錯的案例 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  expectStatus,
  startApp,
  type App,
  type Reply,
} from './support/harness.ts';

/** 台灣時間 2026-10-23 23:59:59.500，UTC 仍是同一天下午 */
const BEFORE_MIDNIGHT = '2026-10-23T15:59:59.500Z';
/** 台灣時間 2026-10-24 00:00，UTC 仍是 10/23 */
const AFTER_MIDNIGHT = '2026-10-23T16:00:00.000Z';
const LATER = '2026-10-23T15:59:59.900Z';
const ANY = expect.any(String) as string;

let app: App;
let typeId: string;

const valid = (extra: object = {}) => ({
  workTypeId: typeId,
  title: '修改 BOM',
  estimatedDurationDays: 5,
  outputModes: ['ADD'],
  ...extra,
});
const post = (body: object) => app.post('/works', body);
const patch = (id: string, body: object) => app.patch(`/works/${id}`, body);
const del = (id: string, body?: object) => app.del(`/works/${id}`, body);
const setStatus = (id: string, version: number, status: string) =>
  app.patch(`/works/${id}/status`, { version, status });
/** 以缺假日資料的手動方式儲存，日期皆為平日 */
const save = (id: string, version: number, dates: string[]) =>
  app.put(`/works/${id}/schedule`, {
    version,
    mode: 'MANUAL',
    dates: dates.map((date) => ({ date, unverifiedConfirmed: true })),
    calendarVersions: [{ year: 2026, versionId: null }],
  });

async function insertType(name: string) {
  const id = randomUUID();
  await app.query(
    `INSERT INTO work_type VALUES (?1, ?2, ?3, '#1E88E5', 't', 't')`,
    [id, name, name.toLowerCase()],
  );
  return id;
}
/** 建立工作與一筆實際紀錄；有提供日期時一併排程 */
async function create(extra: object = {}, dates: string[] = []) {
  let work = expectStatus(await post(valid(extra)), 201).body;
  if (dates.length)
    work = expectStatus(await save(work.id, 1, dates), 200).body.work;
  await app.query(
    `INSERT INTO daily_record (id, work_id, date, tenths, content, created_at, updated_at)
     VALUES (?, ?, '2026-10-22', 1, '紀錄', 't', 't')`,
    [randomUUID(), work.id],
  );
  return work;
}
const insertPlanned = (workId: string, date: string) =>
  app.query(
    `INSERT INTO planned_date (id, work_id, date, source, created_at, updated_at)
     VALUES (?, ?, ?, 'MANUAL', 't', 't')`,
    [randomUUID(), workId, date],
  );
const rows = (table: string) => app.query(`SELECT * FROM ${table} ORDER BY 1`);
const planned = (id: string) =>
  app.query('SELECT * FROM planned_date WHERE work_id = ? ORDER BY date, id', [
    id,
  ]);
const workRow = async (id: string) =>
  (await app.query('SELECT * FROM work WHERE id = ?', [id]))[0]!;
/** 排程與實際紀錄的完整內容，用來確認「一欄都沒變」 */
const children = async () => [
  await rows('planned_date'),
  await rows('daily_record'),
];
const everything = async () => [
  ...(await children()),
  await rows('work'),
  await rows('work_output_mode'),
  await rows('batch_guard'),
  await rows('session_guard'),
];
const statuses = (all: Reply[]) => all.map((r) => r.status).sort();
const unscheduled = async (qs = '') => {
  const { body } = expectStatus(await app.get(`/works/unscheduled${qs}`), 200);
  return {
    ids: body.items.map((w: { id: string }) => w.id) as string[],
    total: body.total as number,
  };
};

/** 請求必須失敗，且所有資料都沒有改變 */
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
});
afterAll(() => app?.stop());
beforeEach(async () => {
  app.state.now = BEFORE_MIDNIGHT;
  app.state.writeDelay = 0;
  for (const t of ['daily_record', 'planned_date', 'work', 'work_type'])
    await app.query(`DELETE FROM ${t}`);
  typeId = await insertType('ECN');
});

describe('建立', () => {
  it('PO-01：沒有候選開始日也能建立，且不產生排程', async () => {
    const res = expectStatus(await post(valid({ title: '  修改 BOM ' })), 201);
    expect(res.body).toEqual({
      id: ANY,
      workTypeId: typeId,
      title: '修改 BOM',
      estimatedDurationDays: 5,
      startDate: null,
      status: 'IN_PROGRESS',
      completedAt: null,
      outputModes: ['ADD'],
      version: 1,
      plannedDateCount: 0,
      hasSchedule: false,
      firstPlannedDate: null,
      createdAt: BEFORE_MIDNIGHT,
      updatedAt: BEFORE_MIDNIGHT,
    });
    expect(await rows('planned_date')).toEqual([]);
  });

  it.each([[['ADD']], [['UPDATE']], [['UPDATE', 'ADD']]])(
    'A3：%j 可以建立',
    async (outputModes) => {
      const res = await post(valid({ outputModes }));
      expect(res.body.outputModes).toEqual([...outputModes].sort());
    },
  );

  it.each([[[]], [['ADD', 'ADD']], [['X']], ['ADD'], [null], [undefined]])(
    'A3：outputModes=%j 回 400，不寫入',
    async (outputModes) => {
      const err = await expectRejected(
        () => post(valid({ outputModes })),
        400,
        'VALIDATION_ERROR',
      );
      expect(err).toHaveProperty('details.fields.outputModes');
    },
  );

  it.each([1, 65535])('A4：預估 %d 天可以建立', async (days) => {
    const res = await post(valid({ estimatedDurationDays: days }));
    expect([res.status, res.body.estimatedDurationDays]).toEqual([201, days]);
  });

  it.each([undefined, null, 0, -1, 1.5, '5', 65536])(
    'A4：預估 %j 回 400，不寫入',
    async (estimatedDurationDays) => {
      const err = await expectRejected(
        () => post(valid({ estimatedDurationDays })),
        400,
        'VALIDATION_ERROR',
      );
      expect(err).toHaveProperty('details.fields.estimatedDurationDays');
    },
  );

  it.each([
    ['title', ' '],
    ['title', '字'.repeat(201)],
    ['startDate', '2026-02-29'],
    ['startDate', '2026-1-1'],
    ['startDate', '2026-12-22T00:00:00Z'],
    ['workTypeId', 'abc'],
    ['status', 'COMPLETED'],
    ['plannedDateCount', 3],
  ])('%s=%j 回 400', async (field, value) => {
    const err = await expectRejected(
      () => post(valid({ [field]: value })),
      400,
      'VALIDATION_ERROR',
    );
    expect(err).toHaveProperty(`details.fields.${field}`);
  });

  it('候選開始日不受時區影響；200 個 emoji 標題可存', async () => {
    const res = await post(
      valid({ startDate: '2028-02-29', title: '😀'.repeat(200) }),
    );
    expect(res.body).toMatchObject({
      startDate: '2028-02-29',
      title: '😀'.repeat(200),
    });
  });

  it('工作類型不存在回 404，不寫入；編號大小寫視為相同', async () => {
    await expectRejected(
      () => post(valid({ workTypeId: randomUUID() })),
      404,
      'WORK_TYPE_NOT_FOUND',
    );
    const res = await post(valid({ workTypeId: typeId.toUpperCase() }));
    expect([res.status, res.body.workTypeId]).toEqual([201, typeId]);
  });
});

describe('讀取', () => {
  it('排程統計只計 ACTIVE（含過去），firstPlannedDate 取最早一天', async () => {
    const { id } = await create({ startDate: '2026-12-30' }, [
      '2026-12-01',
      '2026-12-21',
      '2026-12-22',
    ]);
    await save(id, 2, ['2026-12-21', '2026-12-22']);
    const res = expectStatus(await app.get(`/works/${id}`), 200);
    expect(res.body).toMatchObject({
      startDate: '2026-12-30',
      plannedDateCount: 2,
      hasSchedule: true,
      firstPlannedDate: '2026-12-21',
    });
    expect((await app.get('/works')).body).toEqual({
      items: [res.body],
      page: 1,
      pageSize: 20,
      total: 1,
    });
  });

  it('依建立時間新到舊排序、分頁', async () => {
    const ids: string[] = [];
    for (let i = 1; i <= 3; i++) {
      app.state.now = `2026-10-0${i}T00:00:00.000Z`;
      ids.unshift((await create()).id);
    }
    const page = async (n: number) => {
      const { body } = await app.get(`/works?page=${n}&pageSize=2`);
      return [body.items.map((w: { id: string }) => w.id), body.total];
    };
    expect(await page(1)).toEqual([ids.slice(0, 2), 3]);
    expect(await page(2)).toEqual([ids.slice(2), 3]);
    expect(await page(9)).toEqual([[], 3]);
  });

  it('可依狀態與類型篩選', async () => {
    const other = await insertType('RFQ');
    const a = await create();
    const b = await create({ workTypeId: other });
    await setStatus(a.id, 1, 'COMPLETED');
    const idsOf = async (qs: string) => {
      const { body } = expectStatus(await app.get(`/works?${qs}`), 200);
      const ids = body.items.map((w: { id: string }) => w.id) as string[];
      expect(body.total).toBe(ids.length);
      return ids;
    };
    expect(await idsOf('status=COMPLETED')).toEqual([a.id]);
    expect(await idsOf('status=IN_PROGRESS')).toEqual([b.id]);
    expect(await idsOf(`workTypeId=${other}`)).toEqual([b.id]);
    expect(await idsOf(`workTypeId=${other}&status=COMPLETED`)).toEqual([]);
    for (const qs of ['status=DONE', 'workTypeId=abc', 'x=1', 'pageSize=101'])
      expect((await app.get(`/works?${qs}`)).status).toBe(400);
  });
});

describe('修改', () => {
  it('PO-03：修改所有基本資料，排程與實際紀錄一欄不變', async () => {
    const work = await create({}, ['2026-12-21', '2026-12-22']);
    const before = await children();
    const other = await insertType('RFQ');
    app.state.now = LATER;
    const change = {
      workTypeId: other,
      title: '新標題',
      estimatedDurationDays: 9,
      outputModes: ['UPDATE'],
      startDate: '2027-01-04',
    };
    const res = await patch(work.id, { version: 2, ...change });
    expect(expectStatus(res, 200).body).toEqual({
      ...work,
      ...change,
      version: 3,
      updatedAt: LATER,
    });
    expect(await children()).toEqual(before);
  });

  it.each([
    ['只改類型', { workTypeId: 'RFQ' }],
    ['只改標題', { title: 'B' }],
    ['只改天數', { estimatedDurationDays: 6 }],
    ['增加輸出性質', { outputModes: ['ADD', 'UPDATE'] }],
    ['更換輸出性質', { outputModes: ['UPDATE'] }],
    ['更換候選開始日', { startDate: '2027-01-05' }],
    ['清空候選開始日', { startDate: null }],
  ])('%s：其餘不變，version 恰好加 1', async (_, given) => {
    const change =
      'workTypeId' in given ? { workTypeId: await insertType('RFQ') } : given;
    const work = await create({ startDate: '2027-01-04' });
    app.state.now = LATER;
    const res = await patch(work.id, { version: 1, ...change });
    const expected = { ...work, ...change, version: 2, updatedAt: LATER };
    expect(expectStatus(res, 200).body).toEqual(expected);
    expect((await app.get(`/works/${work.id}`)).body).toEqual(expected);
  });

  it('減少輸出性質也算改變', async () => {
    const work = await create({ outputModes: ['ADD', 'UPDATE'] });
    const res = await patch(work.id, { version: 1, outputModes: ['ADD'] });
    expect(res.body).toMatchObject({ outputModes: ['ADD'], version: 2 });
  });

  it('內容完全相同時不增加 version', async () => {
    const work = await create({ outputModes: ['ADD', 'UPDATE'] });
    const before = await everything();
    app.state.now = LATER;
    const res = await patch(work.id, {
      version: 1,
      workTypeId: work.workTypeId,
      title: work.title,
      estimatedDurationDays: 5,
      outputModes: ['UPDATE', 'ADD'],
      startDate: null,
    });
    expect(expectStatus(res, 200).body).toEqual(work);
    expect(await everything()).toEqual(before);
  });

  it('EDIT-01：已完成的工作可改基本資料，狀態與排程不變', async () => {
    const work = await create({}, ['2026-10-22']);
    await setStatus(work.id, 2, 'COMPLETED');
    const before = await children();
    const res = await patch(work.id, {
      version: 3,
      title: 'B',
      outputModes: ['UPDATE'],
    });
    expect(expectStatus(res, 200).body).toMatchObject({
      title: 'B',
      version: 4,
      status: 'COMPLETED',
      completedAt: BEFORE_MIDNIGHT,
    });
    expect(await children()).toEqual(before);
  });

  it('過期 version 回 409 並附目前版本，不寫入（含輸出性質）', async () => {
    const work = await create();
    await patch(work.id, { version: 1, title: 'B' });
    for (const version of [1, 3]) {
      const err = await expectRejected(
        () => patch(work.id, { version, title: 'C', outputModes: ['UPDATE'] }),
        409,
        'VERSION_CONFLICT',
      );
      expect(err.details).toEqual({ currentVersion: 2 });
    }
  });

  it('TX-03：同 version 並行修改只有一個成功', async () => {
    const work = await create();
    app.state.writeDelay = 50;
    const all = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        patch(work.id, {
          version: 1,
          title: `T${i}`,
          outputModes: i % 2 ? ['UPDATE'] : ['ADD', 'UPDATE'],
        }),
      ),
    );
    expect(statuses(all)).toEqual([200, 409, 409, 409, 409, 409]);
    const winner = all.find((r) => r.status === 200)!;
    expect((await app.get(`/works/${work.id}`)).body).toEqual(winner.body);
  });

  it('工作類型不存在：輸出性質也一併退回', async () => {
    const work = await create();
    await expectRejected(
      () =>
        patch(work.id, {
          version: 1,
          outputModes: ['UPDATE'],
          workTypeId: randomUUID(),
        }),
      404,
      'WORK_TYPE_NOT_FOUND',
    );
  });

  it.each([
    { version: 1 },
    { title: 'B' },
    { version: '1', title: 'B' },
    { version: 1, title: null },
    { version: 1, outputModes: [] },
    { version: 1, estimatedDurationDays: null },
    { version: 1, status: 'COMPLETED' },
  ])('%j 回 400', async (body) => {
    const work = await create();
    await expectRejected(() => patch(work.id, body), 400, 'VALIDATION_ERROR');
  });
});

describe('刪除', () => {
  it('A7：軟刪除保留排程與實際紀錄；之後讀取與寫入都回 404', async () => {
    const work = await create({}, ['2026-12-21']);
    const before = await children();
    expect((await del(work.id, { version: 2 })).status).toBe(204);
    expect(await workRow(work.id)).toMatchObject({
      deleted_at: BEFORE_MIDNIGHT,
      version: 3,
    });
    expect(await children()).toEqual(before);
    for (const send of [
      () => app.get(`/works/${work.id}`),
      () => app.get(`/works/${work.id}/schedule`),
      () => patch(work.id, { version: 3, title: 'B' }),
      () => setStatus(work.id, 3, 'COMPLETED'),
      () => save(work.id, 3, []),
      () => del(work.id, { version: 3 }),
    ])
      await expectRejected(send, 404, 'WORK_NOT_FOUND');
    expect((await app.get('/works')).body).toMatchObject({
      items: [],
      total: 0,
    });
    // 已刪除工作的紀錄不計入當天時數
    const day = await app.get('/daily-records?date=2026-10-22');
    expect(day.body).toMatchObject({ totalHours: 0, items: [] });
  });

  it('過期 version 回 409、缺 version 回 400，都不刪除', async () => {
    const work = await create();
    await expectRejected(
      () => del(work.id, { version: 9 }),
      409,
      'VERSION_CONFLICT',
    );
    await expectRejected(() => del(work.id), 400, 'VALIDATION_ERROR');
  });

  it('A2-C：刪除類型與新增工作同時發生，不產生孤兒', async () => {
    const seen = new Set<string>();
    for (let i = 0; i < 30; i++) {
      const t = await insertType(`T${i}`);
      const requests = [
        () => post(valid({ workTypeId: t })),
        () => app.del(`/work-types/${t}`),
      ];
      if (i % 2) requests.reverse();
      const res = await Promise.all(requests.map((send) => send()));
      if (i % 2) res.reverse();
      seen.add(res.map((r) => r.status).join('/'));
    }
    expect(['201/409', '404/204']).toEqual(expect.arrayContaining([...seen]));
    expect(
      await app.query(
        'SELECT id FROM work WHERE work_type_id NOT IN (SELECT id FROM work_type)',
      ),
    ).toEqual([]);
  });
});

describe('完成', () => {
  it('PO-06：只取消台灣今日之後的日期；其他資料一欄不變', async () => {
    const work = await create({}, ['2026-10-22', '2026-10-23', '2026-10-26']);
    const other = await create({}, ['2026-10-26']);
    const [before, otherBefore] = [
      await planned(work.id),
      await planned(other.id),
    ];
    const records = await rows('daily_record');
    app.state.now = LATER;
    const res = await setStatus(work.id, 2, 'COMPLETED');
    expect(expectStatus(res, 200).body).toEqual({
      ...work,
      status: 'COMPLETED',
      completedAt: LATER,
      version: 3,
      plannedDateCount: 2,
      updatedAt: LATER,
    });
    expect(await planned(work.id)).toEqual([
      before[0],
      before[1],
      {
        ...before[2],
        state: 'CANCELLED',
        cancel_reason: 'WORK_COMPLETED',
        cancelled_at: LATER,
        updated_at: LATER,
      },
    ]);
    expect(await planned(other.id)).toEqual(otherBefore);
    expect(await rows('daily_record')).toEqual(records);
  });

  it.each([
    ['台灣 23:59', BEFORE_MIDNIGHT, 'CANCELLED'],
    ['台灣 00:00', AFTER_MIDNIGHT, 'ACTIVE'],
  ])('PO-06：以台灣日期判斷「今天」（%s）', async (_, at, state) => {
    const work = await create();
    await insertPlanned(work.id, '2026-10-24');
    app.state.now = at;
    expectStatus(await setStatus(work.id, 1, 'COMPLETED'), 200);
    expect((await planned(work.id))[0]!.state).toBe(state);
  });

  it('PO-07：同狀態重送不變更，跨台灣午夜也不再次取消；過期版本 409', async () => {
    const work = await create({}, ['2026-10-23', '2026-10-26']);
    await setStatus(work.id, 2, 'COMPLETED');
    // 模擬完成後仍有未來 ACTIVE 的資料，確認重送不會再執行取消
    await insertPlanned(work.id, '2026-11-02');
    const before = await everything();
    app.state.now = AFTER_MIDNIGHT;
    const again = await setStatus(work.id, 3, 'COMPLETED');
    expect(expectStatus(again, 200).body).toMatchObject({
      version: 3,
      completedAt: BEFORE_MIDNIGHT,
    });
    expect(await everything()).toEqual(before);
    const err = await expectRejected(
      () => setStatus(work.id, 2, 'COMPLETED'),
      409,
      'VERSION_CONFLICT',
    );
    expect(err.details).toEqual({ currentVersion: 3 });
  });

  it('PO-08：完成後不可改排程，重新開啟後可以', async () => {
    const work = await create();
    await setStatus(work.id, 1, 'COMPLETED');
    await expectRejected(
      () => save(work.id, 2, ['2026-10-27']),
      409,
      'WORK_COMPLETED',
    );
    expectStatus(await setStatus(work.id, 2, 'IN_PROGRESS'), 200);
    expectStatus(await save(work.id, 3, ['2026-10-27']), 200);
  });
});

describe('重新開啟', () => {
  it('PO-09：清空 completedAt，不恢復已取消的日期', async () => {
    const work = await create({}, ['2026-10-23', '2026-10-26']);
    await setStatus(work.id, 2, 'COMPLETED');
    const before = await planned(work.id);
    const res = await setStatus(work.id, 3, 'IN_PROGRESS');
    expect(expectStatus(res, 200).body).toMatchObject({
      status: 'IN_PROGRESS',
      completedAt: null,
      version: 4,
      plannedDateCount: 1,
    });
    expect(await planned(work.id)).toEqual(before);
  });

  it('PO-14：全流程中實際紀錄不變，每次寫入 version 恰好加 1', async () => {
    const { id, ...work } = await create({ startDate: '2026-10-20' }, [
      '2026-10-22',
    ]);
    const before = await rows('daily_record');
    let version = work.version as number;
    const step = async (send: () => Promise<Reply>) => {
      const { body } = expectStatus(await send(), 200);
      const next = body.work ?? body;
      expect(next).toMatchObject({
        version: version + 1,
        startDate: '2026-10-20',
      });
      expect(await rows('daily_record')).toEqual(before);
      version = next.version;
    };
    await step(() => save(id, version, ['2026-10-22', '2026-10-26']));
    await step(() => save(id, version, ['2026-10-26', '2026-10-27']));
    await step(() => setStatus(id, version, 'COMPLETED'));
    await step(() => patch(id, { version, title: 'B' }));
    await step(() => patch(id, { version, outputModes: ['UPDATE'] }));
    await step(() => setStatus(id, version, 'IN_PROGRESS'));
    expect((await del(id, { version })).status).toBe(204);
    expect((await workRow(id)).version).toBe(version + 1);
    expect(await rows('daily_record')).toEqual(before);
  });
});

describe('輸入與不存在', () => {
  it.each([
    {},
    { version: 1 },
    { status: 'COMPLETED' },
    { version: 1, status: 'DONE' },
    { version: 1, status: null },
    { version: 1, status: 'COMPLETED', completedAt: '2026-10-01' },
  ])('%j 回 400', async (body) => {
    const work = await create();
    const res = await app.patch(`/works/${work.id}/status`, body);
    expect(res.status).toBe(400);
  });

  it('不存在的工作回 404', async () => {
    const id = randomUUID();
    for (const send of [
      () => app.get(`/works/${id}`),
      () => patch(id, { version: 1, title: 'B' }),
      () => setStatus(id, 1, 'COMPLETED'),
      () => del(id, { version: 1 }),
      () => save(id, 1, []),
    ])
      await expectRejected(send, 404, 'WORK_NOT_FOUND');
  });

  it.each([
    ['GET', ''],
    ['PATCH', ''],
    ['DELETE', ''],
    ['PATCH', '/status'],
    ['GET', '/schedule'],
    ['PUT', '/schedule'],
    ['POST', '/schedule/preview'],
  ])('VALID-01：%s /works/abc%s 回統一格式 400', async (method, path) => {
    const res = await app.send(method, `/works/abc${path}`);
    expect([res.status, res.body.code]).toEqual([400, 'VALIDATION_ERROR']);
  });
});

describe('未排程清單', () => {
  it('PO-01、PO-04、PO-05：建立即列入；排程後移出；只有過去日期不列入；清空後回來', async () => {
    const work = await create();
    expect(await unscheduled()).toEqual({ ids: [work.id], total: 1 });
    await save(work.id, 1, ['2026-10-01']);
    expect(await unscheduled()).toEqual({ ids: [], total: 0 });
    const cleared = await save(work.id, 2, []);
    expect(cleared.body).toMatchObject({ work: { estimatedDurationDays: 5 } });
    expect(await unscheduled()).toEqual({ ids: [work.id], total: 1 });
  });

  it('LIST-01、REG-01：只含未刪除、進行中、零 ACTIVE；不含未關聯紀錄', async () => {
    const plain = await create();
    const allCancelled = await create({}, ['2026-10-27']);
    await save(allCancelled.id, 2, []);
    await create({}, ['2026-10-01']); // 只有過去
    await create({}, ['2026-10-01', '2026-10-27']);
    const completed = await create();
    await setStatus(completed.id, 1, 'COMPLETED');
    const deleted = await create();
    await del(deleted.id, { version: 1 });
    await app.post('/daily-records', {
      date: '2026-10-22',
      durationHours: 1,
      content: '未關聯',
    });
    const { ids, total } = await unscheduled();
    expect(ids.sort()).toEqual([plain.id, allCancelled.id].sort());
    expect(total).toBe(2);
  });

  it('依建立時間新到舊排序、分頁', async () => {
    const ids: string[] = [];
    for (let i = 1; i <= 3; i++) {
      app.state.now = `2026-10-0${i}T00:00:00.000Z`;
      ids.unshift((await create()).id);
    }
    expect(await unscheduled('?pageSize=2')).toEqual({
      ids: ids.slice(0, 2),
      total: 3,
    });
    expect(await unscheduled('?page=2&pageSize=2')).toEqual({
      ids: ids.slice(2),
      total: 3,
    });
    expect((await app.get('/works/unscheduled?status=X')).status).toBe(400);
  });
});

describe('TX-06：完成與排程、刪除同時發生', () => {
  it('同版本只有一個成功，完成後沒有未來的有效排程；兩種結果都發生過', async () => {
    const seen = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const work = await create({}, ['2026-10-26']);
      // 排程在讀取後停留，讓完成有機會插入
      app.state.writeDelay = i % 2 ? 60 : 0;
      const saving = save(work.id, 2, ['2026-10-26', '2026-10-27']);
      if (i % 2) await new Promise((r) => setTimeout(r, 20));
      app.state.writeDelay = i % 2 ? 0 : 60;
      const all = await Promise.all([
        setStatus(work.id, 2, 'COMPLETED'),
        saving,
      ]);
      app.state.writeDelay = 0;
      expect(statuses(all)).toEqual([200, 409]);
      const { status } = await workRow(work.id);
      seen.add(String(status));
      const active = (await planned(work.id)).filter(
        (p) => p.state === 'ACTIVE',
      );
      expect(active).toHaveLength(status === 'COMPLETED' ? 0 : 2);
    }
    expect([...seen].sort()).toEqual(['COMPLETED', 'IN_PROGRESS']);
  });

  it('完成與刪除', async () => {
    app.state.writeDelay = 0;
    for (let i = 0; i < 10; i++) {
      const work = await create({}, ['2026-10-26']);
      const [done, deleted] = await Promise.all([
        setStatus(work.id, 2, 'COMPLETED'),
        del(work.id, { version: 2 }),
      ]);
      expect(['200/409', '404/204']).toContain(
        `${done.status}/${deleted.status}`,
      );
      expect((await workRow(work.id)).version).toBe(3);
    }
  });
});

describe('TX-07：批次中每一個敘述分別失敗，全部退回', () => {
  const FAIL = "BEGIN SELECT RAISE(ABORT, 'injected'); END";
  it.each([
    ['修改：更新工作', 'BEFORE UPDATE ON work', 'patch'],
    ['修改：刪除輸出性質', 'BEFORE DELETE ON work_output_mode', 'patch'],
    ['修改：新增輸出性質', 'BEFORE INSERT ON work_output_mode', 'patch'],
    ['修改：清空檢查用資料', 'BEFORE DELETE ON batch_guard', 'patch'],
    ['完成：取消排程', 'BEFORE UPDATE ON planned_date', 'complete'],
    ['完成：更新工作', 'BEFORE UPDATE ON work', 'complete'],
    ['建立：新增輸出性質', 'BEFORE INSERT ON work_output_mode', 'create'],
  ])('%s', async (_, event, action) => {
    const work = await create({}, ['2026-10-26']);
    await app.query(`CREATE TRIGGER test_fail ${event} ${FAIL}`);
    try {
      await expectRejected(
        () =>
          action === 'patch'
            ? patch(work.id, {
                version: 2,
                title: 'B',
                outputModes: ['UPDATE'],
              })
            : action === 'complete'
              ? setStatus(work.id, 2, 'COMPLETED')
              : post(valid()),
        500,
        'INTERNAL_ERROR',
      );
    } finally {
      await app.query('DROP TRIGGER test_fail');
    }
  });
});

/**
 * CR-2026-12-23-01：未關聯工作的每日紀錄。真實 MariaDB ＋ 完整 AppModule ＋ HTTP。
 *
 * ⚠️ 會清空 DB_TEST_NAME（預設 worklog_test）資料庫。
 */
import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { DataSource } from 'typeorm';
import { API_PREFIX } from '../src/app-setup';
import type { CalendarResponse } from '../src/calendar/calendar.dto';
import { Clock } from '../src/common/clock';
import type {
  DailyRecordResponse,
  DayResponse,
  WorkRecordsResponse,
} from '../src/daily-record/daily-record.dto';
import { createTestApp, undoThrough } from './support/test-app';

const API = `/${API_PREFIX}`;
const URL = `${API}/daily-records`;
/** 台灣 2026-10-23（週五） */
const TODAY = '2026-10-23';

let app: NestExpressApplication;
let ds: DataSource;
let types: string[];

const http = () => request(app.getHttpServer());
const post = (extra: object = {}) =>
  http()
    .post(URL)
    .send({ date: TODAY, durationHours: 1, content: '內容', ...extra });
const patch = (id: string, change: object) =>
  http().patch(`${URL}/${id}`).send(change);
const create = async (extra: object = {}) =>
  (await post(extra).expect(201)).body as DailyRecordResponse;
const day = async (date = TODAY) =>
  (await http().get(`${URL}?date=${date}`).expect(200)).body as DayResponse;
const calendar = async (month = '2026-10') =>
  (await http().get(`${API}/calendar?month=${month}`).expect(200))
    .body as CalendarResponse;
const ofWork = async (id: string) =>
  (await http().get(`${API}/works/${id}/daily-records`).expect(200))
    .body as WorkRecordsResponse;
const csv = async () =>
  (await http().get(`${API}/calendar/export?month=2026-10`).expect(200)).text;
const deleteWork = (id: string) =>
  http().delete(`${API}/works/${id}`).send({ version: 1 });
const rows = (table: string) =>
  ds.query<Record<string, unknown>[]>(`SELECT * FROM ${table} ORDER BY id`);

let workCount = 0;
/** 建立時間依序遞增，排序才不會受同一毫秒建立影響 */
async function insertWork(title = 'W', type = 0) {
  const id = randomUUID();
  await ds.query(
    `INSERT INTO work (id, work_type_id, title, estimated_duration_days, version, created_at)
     VALUES (?, ?, ?, 5, 1, '2026-01-01' + INTERVAL ? SECOND)`,
    [id, types[type], title, workCount++],
  );
  return id;
}

/** 請求必須失敗，且紀錄與工作都沒有改變 */
async function expectRejected(
  send: () => PromiseLike<request.Response>,
  status: number,
  code: string,
) {
  const before = [await rows('daily_record'), await rows('work')];
  const res = await send();
  expect({ status: res.status, body: res.body as object }).toMatchObject({
    status,
    body: { code },
  });
  expect([await rows('daily_record'), await rows('work')]).toEqual(before);
}

/** 契約規定的加總關係；0.1 小時為單位比較，避免浮點誤差 */
async function expectConsistent() {
  const sum = (hours: number[]) =>
    hours.reduce((n, h) => n + Math.round(h * 10), 0);
  const c = await calendar();
  expect(sum([c.totalHours])).toBe(sum(c.days.map((d) => d.totalHours)));
  expect(sum([c.totalHours])).toBe(
    sum([...c.typeHours.map((t) => t.hours), c.unlinkedHours]),
  );
  for (const d of c.days) {
    expect(sum([d.totalHours])).toBe(
      sum([...d.recordedWorks.map((r) => r.hours), d.unlinkedHours]),
    );
    const view = await day(d.date);
    expect([view.totalHours, view.items.length]).toEqual([
      d.totalHours,
      d.recordCount,
    ]);
  }
  return c;
}

beforeAll(async () => {
  ({ app, ds } = await createTestApp());
  jest
    .spyOn(app.get(Clock), 'now')
    .mockImplementation(() => new Date('2026-10-23T02:00:00.000Z'));
  types = [randomUUID(), randomUUID()].sort();
  await ds.query(
    `INSERT INTO work_type (id, name, color) VALUES (?, 'ECN', '#1E88E5'), (?, 'BOM', '#C77700')`,
    types,
  );
});

afterAll(async () => {
  await app?.close();
  jest.restoreAllMocks();
});

beforeEach(async () => {
  for (const t of ['daily_record', 'planned_date', 'work', 'work_day']) {
    await ds.query(`DELETE FROM ${t}`);
  }
});

describe('新增', () => {
  it.each([{}, { workId: null }])(
    'REC-01、API-01：沒有任何工作時可新增 %j',
    async (extra) => {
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

  it('API-01：空字串、無效 UUID、不存在與已刪除的工作都拒絕', async () => {
    const gone = await insertWork();
    await deleteWork(gone).expect(204);
    for (const workId of ['', 'abc', 0, false]) {
      await expectRejected(() => post({ workId }), 400, 'VALIDATION_ERROR');
    }
    for (const workId of [gone, randomUUID()]) {
      await expectRejected(() => post({ workId }), 404, 'WORK_NOT_FOUND');
    }
  });

  it('REC-02：內容、精度與未來日期的規則不變', async () => {
    await create({ durationHours: 0.1 });
    for (const bad of [{ content: ' ' }, { durationHours: 0.25 }]) {
      await expectRejected(() => post(bad), 400, 'VALIDATION_ERROR');
    }
    await expectRejected(
      () => post({ date: '2026-10-24' }),
      422,
      'FUTURE_DATE_NOT_ALLOWED',
    );
  });
});

describe('修改與刪除', () => {
  it('API-02、SUM-05：建立、更換、解除關聯，只改關聯與統計', async () => {
    const [a, b] = [await insertWork('A'), await insertWork('B', 1)];
    const record = await create({ durationHours: 1.5 });
    const steps: [string | null, object[]][] = [
      [a, [{ workTypeId: types[0], hours: 1.5 }]],
      [b, [{ workTypeId: types[1], hours: 1.5 }]],
      [null, []],
    ];
    let version = 1;
    for (const [workId, typeHours] of steps) {
      const res = await patch(record.id, { version, workId }).expect(200);
      version++;
      const updated = res.body as DailyRecordResponse;
      expect(updated).toEqual({
        ...record,
        workId,
        version,
        updatedAt: updated.updatedAt,
      });
      expect((await day()).items[0].work?.id ?? null).toBe(workId);
      for (const id of [a, b]) {
        const list = await ofWork(id);
        expect([list.total, list.totalHours]).toEqual(
          id === workId ? [1, 1.5] : [0, 0],
        );
      }
      const c = await expectConsistent();
      expect(c).toMatchObject({
        totalHours: 1.5,
        unlinkedHours: workId ? 0 : 1.5,
        typeHours,
      });
    }
  });

  it('API-02：未提供 workId 代表不變；其他欄位不接受 null', async () => {
    const work = await insertWork();
    const record = await create({ workId: work });
    const res = await patch(record.id, { version: 1, content: '新' });
    expect(res.body).toMatchObject({ workId: work, content: '新', version: 2 });
    for (const field of ['date', 'durationHours', 'content']) {
      await expectRejected(
        () => patch(record.id, { version: 2, [field]: null }),
        400,
        'VALIDATION_ERROR',
      );
    }
    await expectRejected(
      () => patch(record.id, { version: 2, workId: '' }),
      400,
      'VALIDATION_ERROR',
    );
    await expectRejected(
      () => patch(record.id, { version: 2, workId: randomUUID() }),
      404,
      'WORK_NOT_FOUND',
    );
  });

  it('API-03：重送相同 null 不增版；過期版本拒絕', async () => {
    const { id } = await create();
    const same = await patch(id, { version: 1, workId: null }).expect(200);
    expect(same.body).toMatchObject({ version: 1 });
    await patch(id, { version: 1, content: '新' }).expect(200);
    await expectRejected(
      () => patch(id, { version: 1, workId: null }),
      409,
      'VERSION_CONFLICT',
    );
    await expectRejected(
      () => http().delete(`${URL}/${id}`).send({ version: 1 }),
      409,
      'VERSION_CONFLICT',
    );
  });

  it('REC-03：改日、改時數、刪除後，新舊日期與月曆同步', async () => {
    const { id } = await create({ durationHours: 2 });
    await patch(id, { version: 1, date: '2026-10-22' }).expect(200);
    expect((await day()).totalHours).toBe(0);
    await patch(id, { version: 2, durationHours: 3.5 }).expect(200);
    expect(await day('2026-10-22')).toMatchObject({ remainingHours: 20.5 });
    expect((await expectConsistent()).days).toHaveLength(1);
    await http().delete(`${URL}/${id}`).send({ version: 3 }).expect(204);
    expect((await calendar()).days).toEqual([]);
  });
});

describe('單日上限', () => {
  it('SUM-01：關聯 20＋未關聯 4 後，再加 0.1 被拒絕', async () => {
    await create({ workId: await insertWork(), durationHours: 20 });
    const { id } = await create({ durationHours: 4 });
    for (const extra of [{}, { workId: await insertWork() }]) {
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
    // 滿額時仍可只改關聯
    await patch(id, { version: 1, workId: await insertWork() }).expect(200);
  });

  it('SUM-02：並行新增關聯與未關聯，恰好 24 小時', async () => {
    for (let round = 0; round < 5; round++) {
      await ds.query('DELETE FROM daily_record');
      await ds.query('DELETE FROM work_day');
      const work = await insertWork();
      const res = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          post({ workId: i % 2 ? work : null, durationHours: 8 }),
        ),
      );
      expect(res.map((r) => r.status).sort()).toEqual([
        201, 201, 201, 422, 422, 422, 422, 422,
      ]);
      expect((await expectConsistent()).totalHours).toBe(24);
    }
  });

  it('SUM-03：並行換日、關聯、解除與刪除工作', async () => {
    const seen = new Set<number>();
    for (let round = 0; round < 10; round++) {
      await ds.query('DELETE FROM daily_record');
      await ds.query('DELETE FROM work_day');
      const [kept, gone] = [await insertWork(), await insertWork()];
      const records: DailyRecordResponse[] = [];
      for (let i = 0; i < 9; i++) {
        records.push(
          await create({
            workId: [null, kept, gone][i % 3],
            date: `2026-10-${10 + Math.floor(i / 3)}`,
            durationHours: 8,
          }),
        );
      }
      const [deleted, ...res] = await Promise.all([
        deleteWork(gone),
        ...records.map((r, i) =>
          patch(r.id, {
            version: 1,
            workId: [gone, null, kept][(i + round) % 3],
            date: `2026-10-${10 + ((i * 2 + round) % 3)}`,
          }),
        ),
      ]);
      expect(deleted.status).toBe(204);
      res.forEach((r) => seen.add(r.status));
      const c = await expectConsistent();
      for (const d of c.days) expect(d.totalHours).toBeLessThanOrEqual(24);
      expect(c.works.map((w) => w.id)).not.toContain(gone);
    }
    // 只會成功、工作或紀錄已不存在、超過上限；不應死鎖
    expect([200, 404, 422]).toEqual(expect.arrayContaining([...seen]));
  });
});

describe('月曆、已刪除工作與匯出', () => {
  it('SUM-04：混合多種類型與未關聯，逐筆計數', async () => {
    const [a, b] = [await insertWork('A'), await insertWork('B', 1)];
    await create({ workId: a, date: '2026-10-20', durationHours: 0.1 });
    await create({ workId: a, date: '2026-10-20', durationHours: 0.2 });
    await create({ workId: b, date: '2026-10-20', durationHours: 2 });
    await create({ date: '2026-10-20', durationHours: 0.3 });
    await create({ date: '2026-10-21', durationHours: 0.7 });
    const c = await expectConsistent();
    expect(c).toEqual({
      month: '2026-10',
      totalHours: 3.3,
      unlinkedHours: 1,
      works: [
        expect.objectContaining({ id: a }),
        expect.objectContaining({ id: b }),
      ],
      days: [
        {
          date: '2026-10-20',
          plannedWorkIds: [],
          totalHours: 2.6,
          recordCount: 4,
          unlinkedHours: 0.3,
          recordedWorks: [
            { workId: a, hours: 0.3 },
            { workId: b, hours: 2 },
          ],
        },
        {
          date: '2026-10-21',
          plannedWorkIds: [],
          totalHours: 0.7,
          recordCount: 1,
          unlinkedHours: 0.7,
          recordedWorks: [],
        },
      ],
      typeHours: [
        { workTypeId: types[1], hours: 2 },
        { workTypeId: types[0], hours: 0.3 },
      ],
    });
  });

  it('DEL-01：已刪除工作的紀錄維持隱藏，不會變成未關聯', async () => {
    const work = await insertWork('已刪除');
    const hidden = await create({ workId: work, durationHours: 20 });
    const visible = await create({ durationHours: 1, content: '看得到' });
    await deleteWork(work).expect(204);
    expect((await day()).items.map((r) => r.id)).toEqual([visible.id]);
    expect(await expectConsistent()).toMatchObject({
      totalHours: 1,
      unlinkedHours: 1,
      days: [{ recordCount: 1, unlinkedHours: 1 }],
    });
    const text = await csv();
    expect(text.trim().split('\r\n')).toHaveLength(2);
    expect(text).toContain('看得到');
    await expectRejected(
      () => patch(hidden.id, { version: 1, workId: null }),
      404,
      'DAILY_RECORD_NOT_FOUND',
    );
    // 隱藏的 20 小時不佔上限
    await patch(visible.id, { version: 1, durationHours: 24 }).expect(200);
  });

  it('CSV-01：未關聯紀錄的名稱固定、類型空白', async () => {
    const work = await insertWork('A');
    await create({ workId: work, durationHours: 2 });
    await create({ durationHours: 0.5, content: '- 說明,"引號"\n第二行' });
    expect(await csv()).toBe(
      '\uFEFF日期,工作,工作類型,時數,工作內容\r\n' +
        '2026-10-23,A,ECN,2,內容\r\n' +
        `2026-10-23,未關聯工作,,0.5,"'- 說明,""引號""\n第二行"\r\n`,
    );
  });

  it('REG-01：未關聯紀錄不出現在未排程區與任何工作', async () => {
    const work = await insertWork();
    await create();
    const res = await http().get(`${API}/works/unscheduled`).expect(200);
    expect((res.body as { total: number }).total).toBe(1);
    expect((await ofWork(work)).total).toBe(0);
  });
});

describe('migration', () => {
  const NAME = 'OptionalRecordWork1798010000000';

  it('DB-01、DB-02：升級保留資料與外鍵；有未關聯紀錄時停止回復', async () => {
    const work = await insertWork();
    const linked = await create({ workId: work });
    await undoThrough(ds, NAME);
    try {
      const before = await rows('daily_record');
      await ds.runMigrations();
      expect(await rows('daily_record')).toEqual(before);
      await expect(
        ds.query('UPDATE daily_record SET work_id = UUID() WHERE id = ?', [
          linked.id,
        ]),
      ).rejects.toThrow(/foreign key/i);

      const unlinked = await create();
      const mixed = await rows('daily_record');
      await expect(ds.undoLastMigration()).rejects.toThrow(
        new RegExp(`1 筆未關聯.*${unlinked.id}`),
      );
      expect(await rows('daily_record')).toEqual(mixed);
      await create(); // 停止後仍可使用

      await ds.query('DELETE FROM daily_record WHERE work_id IS NULL');
      await undoThrough(ds, NAME);
      expect(await rows('daily_record')).toEqual(before);
      await expect(
        ds.query('UPDATE daily_record SET work_id = NULL'),
      ).rejects.toThrow();
    } finally {
      await ds.runMigrations();
    }
    expect((await day()).items).toMatchObject([{ workId: work }]);
  });
});

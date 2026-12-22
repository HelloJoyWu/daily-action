/**
 * 完成、重新開啟與未排程清單整合測試：真實 MariaDB ＋ 完整 AppModule ＋ HTTP。
 *
 * ⚠️ 會清空 DB_TEST_NAME（預設 worklog_test）資料庫。
 */
import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { DataSource } from 'typeorm';
import { API_PREFIX } from '../src/app-setup';
import { Clock } from '../src/common/clock';
import type { WorkResponse } from '../src/work/work.dto';
import { createTestApp } from './support/test-app';

const URL = `/${API_PREFIX}/works`;
/** 台灣時間 2026-10-23 23:59:59.500，UTC 仍是同一天下午 */
const BEFORE_MIDNIGHT = '2026-10-23T15:59:59.500Z';
/** 台灣時間 2026-10-24 00:00，UTC 仍是 10/23 */
const AFTER_MIDNIGHT = '2026-10-23T16:00:00.000Z';

let app: NestExpressApplication;
let ds: DataSource;
let typeId: string;
let now: string;

const http = () => request(app.getHttpServer());
const setStatus = (id: string, version: number, status: string) =>
  http().patch(`${URL}/${id}/status`).send({ version, status });
/** 以缺假日資料的手動方式儲存，日期皆為平日 */
const save = (id: string, version: number, dates: string[]) =>
  http()
    .put(`${URL}/${id}/schedule`)
    .send({
      version,
      mode: 'MANUAL',
      dates: dates.map((date) => ({ date, unverifiedConfirmed: true })),
      calendarVersions: [{ year: 2026, versionId: null }],
    });

async function create(dates: string[] = []) {
  const res = await http()
    .post(URL)
    .send({
      workTypeId: typeId,
      title: 'W',
      estimatedDurationDays: 5,
      outputModes: ['ADD'],
      startDate: '2026-10-20',
    })
    .expect(201);
  let work = res.body as WorkResponse;
  if (dates.length) {
    const saved = await save(work.id, work.version, dates).expect(200);
    work = (saved.body as { work: WorkResponse }).work;
  }
  await ds.query(
    `INSERT INTO daily_record (id, work_id, date, duration_hour, content)
     VALUES (UUID(), ?, '2026-10-22', 3.5, '紀錄')`,
    [work.id],
  );
  return work;
}
const planned = (id: string) =>
  ds.query<Record<string, unknown>[]>(
    'SELECT * FROM planned_date WHERE work_id = ? ORDER BY date, id',
    [id],
  );
const states = async (id: string) =>
  (await planned(id)).map((r) => [r.date, r.state, r.cancel_reason]);
const workRow = (id: string) =>
  ds.query<object[]>('SELECT * FROM work WHERE id = ?', [id]);
const records = () =>
  ds.query<object[]>('SELECT * FROM daily_record ORDER BY id');
const unscheduled = async (qs = '') => {
  const res = await http().get(`${URL}/unscheduled${qs}`).expect(200);
  const body = res.body as { items: WorkResponse[]; total: number };
  return { ids: body.items.map((w) => w.id), total: body.total };
};

beforeAll(async () => {
  ({ app, ds } = await createTestApp());
  jest.spyOn(app.get(Clock), 'now').mockImplementation(() => new Date(now));
  typeId = randomUUID();
  await ds.query(
    `INSERT INTO work_type (id, name, color) VALUES (?, 'ECN', '#1E88E5')`,
    [typeId],
  );
});

afterAll(async () => {
  await app?.close();
  jest.restoreAllMocks();
});

beforeEach(async () => {
  now = BEFORE_MIDNIGHT;
  for (const t of ['daily_record', 'planned_date', 'work']) {
    await ds.query(`DELETE FROM ${t}`);
  }
});

describe('完成', () => {
  it('PO-06：只取消台灣今日之後的日期；其他資料一欄不變', async () => {
    const work = await create(['2026-10-22', '2026-10-23', '2026-10-26']);
    const before = await planned(work.id);
    const recordsBefore = await records();
    const res = await setStatus(work.id, 2, 'COMPLETED').expect(200);
    expect(res.body).toEqual({
      ...work,
      status: 'COMPLETED',
      completedAt: BEFORE_MIDNIGHT,
      version: 3,
      plannedDateCount: 2,
      updatedAt: expect.any(String) as string,
    });
    const after = await planned(work.id);
    expect(after.slice(0, 2)).toEqual(before.slice(0, 2));
    expect(after[2]).toEqual({
      ...before[2],
      state: 'CANCELLED',
      cancel_reason: 'WORK_COMPLETED',
      cancelled_at: new Date(BEFORE_MIDNIGHT),
      active_date: null,
      updated_at: expect.any(Date) as Date,
    });
    expect(await records()).toEqual(recordsBefore);
  });

  it.each([
    ['台灣 23:59', BEFORE_MIDNIGHT, 'CANCELLED'],
    ['台灣 00:00', AFTER_MIDNIGHT, 'ACTIVE'],
  ])('PO-06：以台灣日期判斷「今天」（%s）', async (_, at, state) => {
    const work = await create();
    await ds.query(
      `INSERT INTO planned_date (id, work_id, date, source) VALUES (UUID(), ?, '2026-10-24', 'MANUAL')`,
      [work.id],
    );
    now = at;
    await setStatus(work.id, 1, 'COMPLETED').expect(200);
    expect((await planned(work.id))[0].state).toBe(state);
  });

  it('PO-07：同狀態重送不變更，跨台灣午夜也不再次取消；過期版本 409', async () => {
    const work = await create(['2026-10-23', '2026-10-26']);
    await setStatus(work.id, 2, 'COMPLETED').expect(200);
    // 模擬完成後仍有未來 ACTIVE 的資料，確認重送不會再執行取消
    await ds.query(
      `INSERT INTO planned_date (id, work_id, date, source) VALUES (UUID(), ?, '2026-11-02', 'MANUAL')`,
      [work.id],
    );
    const before = [await workRow(work.id), await planned(work.id)];
    now = AFTER_MIDNIGHT;
    const again = await setStatus(work.id, 3, 'COMPLETED').expect(200);
    expect(again.body).toMatchObject({
      version: 3,
      completedAt: BEFORE_MIDNIGHT,
    });
    const stale = await setStatus(work.id, 2, 'COMPLETED');
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { currentVersion: 3 },
    });
    expect([await workRow(work.id), await planned(work.id)]).toEqual(before);
  });

  it('PO-08：完成後不可改排程，重新開啟後可以', async () => {
    const work = await create();
    await setStatus(work.id, 1, 'COMPLETED').expect(200);
    const res = await save(work.id, 2, ['2026-10-27']);
    expect(res.status).toBe(409);
    expect(res.body).toHaveProperty('code', 'WORK_COMPLETED');
    await setStatus(work.id, 2, 'IN_PROGRESS').expect(200);
    await save(work.id, 3, ['2026-10-27']).expect(200);
  });
});

describe('重新開啟', () => {
  it('PO-09：清空 completedAt，不恢復已取消的日期', async () => {
    const work = await create(['2026-10-23', '2026-10-26']);
    await setStatus(work.id, 2, 'COMPLETED').expect(200);
    const before = await planned(work.id);
    const res = await setStatus(work.id, 3, 'IN_PROGRESS').expect(200);
    expect(res.body).toMatchObject({
      status: 'IN_PROGRESS',
      completedAt: null,
      version: 4,
      plannedDateCount: 1,
    });
    expect(await planned(work.id)).toEqual(before);
  });

  it('PO-14、TX-08：全流程中實際紀錄不變，每次寫入 version 恰好加 1', async () => {
    const work = await create(['2026-10-22']);
    const before = await records();
    let version = work.version;
    const step = async (send: () => PromiseLike<request.Response>) => {
      const res = await send();
      expect(res.status).toBe(200);
      const body = res.body as WorkResponse & { work?: WorkResponse };
      const next = body.work ?? body;
      expect(next.version).toBe(version + 1);
      expect(next).toMatchObject({ startDate: '2026-10-20' });
      expect(await records()).toEqual(before);
      version = next.version;
    };
    const patch = (body: object) =>
      http()
        .patch(`${URL}/${work.id}`)
        .send({ version, ...body });
    await step(() => save(work.id, version, ['2026-10-22', '2026-10-26']));
    await step(() => save(work.id, version, ['2026-10-26', '2026-10-27']));
    await step(() => setStatus(work.id, version, 'COMPLETED'));
    await step(() => patch({ title: 'B' }));
    await step(() => patch({ outputModes: ['UPDATE'] }));
    await step(() => setStatus(work.id, version, 'IN_PROGRESS'));
    await http().delete(`${URL}/${work.id}`).send({ version }).expect(204);
    expect(await workRow(work.id)).toMatchObject([{ version: version + 1 }]);
    expect(await records()).toEqual(before);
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
    await http().patch(`${URL}/${work.id}/status`).send(body).expect(400);
  });

  it('不存在或已刪除回 404', async () => {
    await setStatus(randomUUID(), 1, 'COMPLETED').expect(404);
    const work = await create();
    await http().delete(`${URL}/${work.id}`).send({ version: 1 }).expect(204);
    await setStatus(work.id, 2, 'COMPLETED').expect(404);
  });

  it.each([
    ['get', ''],
    ['patch', ''],
    ['delete', ''],
    ['patch', '/status'],
    ['get', '/schedule'],
    ['put', '/schedule'],
    ['post', '/schedule/preview'],
  ] as const)('VALID-01：%s /works/abc%s 回統一格式 400', async (m, path) => {
    const res = await http()[m](`${URL}/abc${path}`);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});

describe('未排程清單', () => {
  it('PO-01、PO-04、PO-05：建立即列入；排程後移出；只有過去日期不列入；清空後回來', async () => {
    const work = await create();
    expect(await unscheduled()).toEqual({ ids: [work.id], total: 1 });
    await save(work.id, 1, ['2026-10-01']).expect(200);
    expect(await unscheduled()).toEqual({ ids: [], total: 0 });
    const cleared = await save(work.id, 2, []).expect(200);
    expect(cleared.body).toMatchObject({ work: { estimatedDurationDays: 5 } });
    expect(await unscheduled()).toEqual({ ids: [work.id], total: 1 });
  });

  it('LIST-01：只含未刪除、進行中、零 ACTIVE', async () => {
    const plain = await create();
    const allCancelled = await create(['2026-10-27']);
    await save(allCancelled.id, 2, []).expect(200);
    await create(['2026-10-01']); // 只有過去
    await create(['2026-10-01', '2026-10-27']);
    const completed = await create();
    await setStatus(completed.id, 1, 'COMPLETED').expect(200);
    const deleted = await create();
    await http()
      .delete(`${URL}/${deleted.id}`)
      .send({ version: 1 })
      .expect(204);
    const { ids, total } = await unscheduled();
    expect(ids.sort()).toEqual([plain.id, allCancelled.id].sort());
    expect(total).toBe(2);
  });

  it('依建立時間新到舊排序、分頁', async () => {
    const ids: string[] = [];
    for (let i = 1; i <= 3; i++) {
      const { id } = await create();
      await ds.query('UPDATE work SET created_at = ? WHERE id = ?', [
        `2026-10-0${i} 00:00:00`,
        id,
      ]);
      ids.unshift(id);
    }
    expect(await unscheduled('?pageSize=2')).toEqual({
      ids: ids.slice(0, 2),
      total: 3,
    });
    expect(await unscheduled('?page=2&pageSize=2')).toEqual({
      ids: ids.slice(2),
      total: 3,
    });
    await http().get(`${URL}/unscheduled?status=COMPLETED`).expect(400);
  });
});

describe('TX-02：完成與排程、刪除同時發生', () => {
  it('同版本只有一個成功，完成後沒有未來的有效排程', async () => {
    const seen = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const work = await create(['2026-10-26']);
      const requests = [
        setStatus(work.id, 2, 'COMPLETED'),
        save(work.id, 2, ['2026-10-26', '2026-10-27']),
      ];
      if (i % 2) requests.reverse();
      const res = await Promise.all(requests);
      expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
      const [row] = (await workRow(work.id)) as { status: string }[];
      seen.add(row.status);
      const active = (await states(work.id)).filter((s) => s[1] === 'ACTIVE');
      expect(active).toHaveLength(row.status === 'COMPLETED' ? 0 : 2);
    }
    expect(['COMPLETED', 'IN_PROGRESS']).toEqual(
      expect.arrayContaining([...seen]),
    );
  });

  it('完成與刪除', async () => {
    for (let i = 0; i < 10; i++) {
      const work = await create(['2026-10-26']);
      const [done, deleted] = await Promise.all([
        setStatus(work.id, 2, 'COMPLETED'),
        http().delete(`${URL}/${work.id}`).send({ version: 2 }),
      ]);
      expect(['200/409', '404/204']).toContain(
        `${done.status}/${deleted.status}`,
      );
      expect(await workRow(work.id)).toMatchObject([{ version: 3 }]);
    }
  });

  it('多個工作同時完成，互不死鎖', async () => {
    const works = [];
    for (let i = 0; i < 8; i++) {
      works.push(await create(['2026-10-23', '2026-10-26', '2026-10-27']));
    }
    const res = await Promise.all(
      works.map((w) => setStatus(w.id, 2, 'COMPLETED')),
    );
    expect(res.map((r) => r.status)).toEqual(Array(8).fill(200));
  });
});

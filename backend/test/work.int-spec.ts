/**
 * 工作 API 整合測試：真實 MariaDB ＋ 完整 AppModule ＋ HTTP。
 *
 * ⚠️ 會清空 DB_TEST_NAME（預設 worklog_test）資料庫。
 */
import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { DataSource } from 'typeorm';
import { API_PREFIX } from '../src/app-setup';
import type { WorkResponse } from '../src/work/work.dto';
import { createTestApp } from './support/test-app';

const URL = `/${API_PREFIX}/works`;
let app: NestExpressApplication;
let ds: DataSource;
let typeId: string;

const http = () => request(app.getHttpServer());
const valid = (extra: object = {}) => ({
  workTypeId: typeId,
  title: '修改 BOM',
  estimatedDurationDays: 5,
  outputModes: ['ADD'],
  ...extra,
});
const post = (body: object) => http().post(URL).send(body);
const patch = (id: string, body: object) =>
  http().patch(`${URL}/${id}`).send(body);
const del = (id: string, body: object) =>
  http().delete(`${URL}/${id}`).send(body);
const create = async (extra: object = {}) =>
  (await post(valid(extra)).expect(201)).body as WorkResponse;

async function insertType(name: string) {
  const id = randomUUID();
  await ds.query(
    `INSERT INTO work_type (id, name, color) VALUES (?, ?, '#1E88E5')`,
    [id, name],
  );
  return id;
}

/** 直接寫入排程與實際紀錄（API 屬後續步驟） */
async function seedChildren(workId: string) {
  for (const [date, state] of [
    ['2026-12-22', 'ACTIVE'],
    ['2026-12-21', 'ACTIVE'],
    ['2026-12-01', 'CANCELLED'],
  ]) {
    const cancelled = state === 'CANCELLED';
    await ds.query(
      `INSERT INTO planned_date (id, work_id, date, state, source, cancel_reason, cancelled_at)
       VALUES (UUID(), ?, ?, ?, 'MANUAL', ?, ?)`,
      [
        workId,
        date,
        state,
        cancelled ? 'USER_REMOVED' : null,
        cancelled ? '2026-12-02 00:00:00' : null,
      ],
    );
  }
  await ds.query(
    `INSERT INTO daily_record (id, work_id, date, duration_hour, content)
     VALUES (UUID(), ?, '2026-12-21', 3.5, '紀錄')`,
    [workId],
  );
}

/** 排程與實際紀錄的完整內容，用來確認「一欄都沒變」 */
const snapshotChildren = async () => ({
  planned: await ds.query<object[]>('SELECT * FROM planned_date ORDER BY id'),
  records: await ds.query<object[]>('SELECT * FROM daily_record ORDER BY id'),
});

const countWorks = async () => {
  const [row] = await ds.query<{ n: string }[]>(
    'SELECT COUNT(*) AS n FROM work',
  );
  return Number(row.n);
};

beforeAll(async () => {
  ({ app, ds } = await createTestApp());
});

afterAll(async () => {
  await app?.close();
});

beforeEach(async () => {
  for (const t of ['daily_record', 'planned_date', 'work', 'work_type']) {
    await ds.query(`DELETE FROM ${t}`);
  }
  typeId = await insertType('ECN');
});

describe('建立', () => {
  it('PO-01：沒有候選開始日也能建立，且不產生排程', async () => {
    const work = await create({ title: '  修改 BOM ' });
    expect(work).toEqual({
      id: expect.any(String) as string,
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
      createdAt: expect.any(String) as string,
      updatedAt: expect.any(String) as string,
    });
    expect((await snapshotChildren()).planned).toEqual([]);
  });

  it.each([[['ADD']], [['UPDATE']], [['UPDATE', 'ADD']]])(
    'A3：%j 可以建立',
    async (outputModes) => {
      const work = await create({ outputModes });
      expect(work.outputModes).toEqual([...outputModes].sort());
    },
  );

  it.each([[[]], [['ADD', 'ADD']], [['X']], ['ADD'], [null], [undefined]])(
    'A3：outputModes=%j 回 400，不寫入',
    async (outputModes) => {
      const res = await post(valid({ outputModes }));
      expect(res.status).toBe(400);
      expect(res.body).toHaveProperty('details.fields.outputModes');
      expect(await countWorks()).toBe(0);
    },
  );

  it.each([1, 65535])('A4：預估 %d 天可以建立', async (days) => {
    const work = await create({ estimatedDurationDays: days });
    expect(work.estimatedDurationDays).toBe(days);
  });

  it.each([undefined, null, 0, -1, 1.5, '5', 65536])(
    'A4：預估 %j 回 400，不寫入',
    async (estimatedDurationDays) => {
      const res = await post(valid({ estimatedDurationDays }));
      expect(res.status).toBe(400);
      expect(res.body).toHaveProperty('details.fields.estimatedDurationDays');
      expect(await countWorks()).toBe(0);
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
    const res = await post(valid({ [field]: value }));
    expect(res.status).toBe(400);
    expect(res.body).toHaveProperty(`details.fields.${field}`);
  });

  it('候選開始日不受時區影響；200 個 emoji 標題可存', async () => {
    const work = await create({
      startDate: '2028-02-29',
      title: '😀'.repeat(200),
    });
    expect(work.startDate).toBe('2028-02-29');
    expect(work.title).toBe('😀'.repeat(200));
  });

  it('工作類型不存在回 404，不寫入', async () => {
    const res = await post(valid({ workTypeId: randomUUID() }));
    expect(res.status).toBe(404);
    expect(res.body).toHaveProperty('code', 'WORK_TYPE_NOT_FOUND');
    expect(await countWorks()).toBe(0);
  });
});

describe('讀取', () => {
  it('排程統計只計 ACTIVE（含過去），firstPlannedDate 取最早一天', async () => {
    const { id } = await create({ startDate: '2026-12-30' });
    await seedChildren(id);
    const res = await http().get(`${URL}/${id}`).expect(200);
    expect(res.body).toMatchObject({
      startDate: '2026-12-30',
      plannedDateCount: 2,
      hasSchedule: true,
      firstPlannedDate: '2026-12-21',
    });
    const list = await http().get(URL).expect(200);
    expect((list.body as { items: object[] }).items).toEqual([res.body]);
  });

  it('依建立時間新到舊排序、分頁', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const { id } = await create();
      await ds.query('UPDATE work SET created_at = ? WHERE id = ?', [
        `2026-12-0${i + 1} 00:00:00`,
        id,
      ]);
      ids.unshift(id);
    }
    const res = await http().get(`${URL}?page=1&pageSize=2`).expect(200);
    const body = res.body as { items: WorkResponse[]; total: number };
    expect(body.items.map((w) => w.id)).toEqual(ids.slice(0, 2));
    expect(body.total).toBe(3);
  });

  it('可依狀態與類型篩選', async () => {
    const other = await insertType('RFQ');
    const a = await create();
    const b = await create({ workTypeId: other });
    await ds.query(`UPDATE work SET status = 'COMPLETED' WHERE id = ?`, [a.id]);
    const idsOf = async (qs: string) =>
      (
        (await http().get(`${URL}?${qs}`).expect(200)).body as {
          items: WorkResponse[];
        }
      ).items.map((w) => w.id);
    expect(await idsOf('status=COMPLETED')).toEqual([a.id]);
    expect(await idsOf('status=IN_PROGRESS')).toEqual([b.id]);
    expect(await idsOf(`workTypeId=${other}`)).toEqual([b.id]);
    expect(await idsOf(`workTypeId=${other}&status=COMPLETED`)).toEqual([]);
    await http().get(`${URL}?status=DONE`).expect(400);
    await http().get(`${URL}?workTypeId=abc`).expect(400);
  });
});

describe('修改', () => {
  it('PO-03：修改所有基本資料，排程與實際紀錄一欄不變', async () => {
    const work = await create();
    await seedChildren(work.id);
    const before = await snapshotChildren();
    const other = await insertType('RFQ');
    const res = await patch(work.id, {
      version: 1,
      workTypeId: other,
      title: '新標題',
      estimatedDurationDays: 9,
      outputModes: ['UPDATE'],
      startDate: '2027-01-04',
    }).expect(200);
    expect(res.body).toMatchObject({
      workTypeId: other,
      title: '新標題',
      estimatedDurationDays: 9,
      outputModes: ['UPDATE'],
      startDate: '2027-01-04',
      version: 2,
      plannedDateCount: 2,
    });
    const { createdAt, updatedAt } = res.body as Record<string, string>;
    expect(updatedAt >= createdAt).toBe(true);
    expect(await snapshotChildren()).toEqual(before);
  });

  it.each([
    ['只改標題', { title: 'B' }],
    ['只改輸出性質', { outputModes: ['ADD', 'UPDATE'] }],
    ['清空候選開始日', { startDate: null }],
  ])('%s：其餘不變，version 恰好加 1', async (_, change) => {
    const work = await create({ startDate: '2027-01-04' });
    const res = await patch(work.id, { version: 1, ...change }).expect(200);
    expect(res.body).toEqual({
      ...work,
      ...change,
      version: 2,
      updatedAt: expect.any(String) as string,
    });
  });

  it('內容完全相同時不增加 version', async () => {
    const work = await create({ outputModes: ['ADD', 'UPDATE'] });
    const res = await patch(work.id, {
      version: 1,
      title: work.title,
      outputModes: ['UPDATE', 'ADD'],
    }).expect(200);
    expect(res.body).toEqual(work);
  });

  it('EDIT-01：已完成的工作可改基本資料，狀態與排程不變', async () => {
    const work = await create();
    await seedChildren(work.id);
    await ds.query(
      `UPDATE work SET status = 'COMPLETED', completed_at = '2026-12-22 01:02:03.456' WHERE id = ?`,
      [work.id],
    );
    const before = await snapshotChildren();
    const res = await patch(work.id, {
      version: 1,
      title: 'B',
      estimatedDurationDays: 6,
      outputModes: ['UPDATE'],
      startDate: '2027-01-04',
    }).expect(200);
    expect(res.body).toMatchObject({
      title: 'B',
      version: 2,
      status: 'COMPLETED',
      completedAt: '2026-12-22T01:02:03.456Z',
    });
    expect(await snapshotChildren()).toEqual(before);
  });

  it('過期 version 回 409 並附目前版本，不寫入', async () => {
    const work = await create();
    await patch(work.id, { version: 1, title: 'B' }).expect(200);
    const res = await patch(work.id, { version: 1, title: 'C' });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { currentVersion: 2 },
    });
    const now = await http().get(`${URL}/${work.id}`);
    expect(now.body).toMatchObject({ title: 'B', version: 2 });
  });

  it('TX-01：同 version 並行修改只有一個成功', async () => {
    const work = await create();
    const res = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        patch(work.id, { version: 1, title: `T${i}` }),
      ),
    );
    expect(res.map((r) => r.status).sort()).toEqual([
      200, 409, 409, 409, 409, 409,
    ]);
    const winner = res.find((r) => r.status === 200);
    const now = await http().get(`${URL}/${work.id}`);
    expect(now.body).toEqual(winner?.body);
  });

  it('輸出性質已替換後 UPDATE 失敗，整筆 rollback', async () => {
    const work = await create();
    const res = await patch(work.id, {
      version: 1,
      outputModes: ['UPDATE'],
      workTypeId: randomUUID(),
    });
    expect(res.status).toBe(404);
    expect(res.body).toHaveProperty('code', 'WORK_TYPE_NOT_FOUND');
    const now = await http().get(`${URL}/${work.id}`);
    expect(now.body).toEqual(work);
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
    await patch(work.id, body).expect(400);
  });
});

describe('刪除', () => {
  it('A7：軟刪除保留排程與實際紀錄；之後讀取與寫入都回 404', async () => {
    const work = await create();
    await seedChildren(work.id);
    const before = await snapshotChildren();
    await del(work.id, { version: 1 }).expect(204);

    const [row] = await ds.query<{ deleted: number; version: number }[]>(
      'SELECT deleted_at IS NOT NULL AS deleted, version FROM work WHERE id = ?',
      [work.id],
    );
    expect({ ...row, deleted: Number(row.deleted) }).toEqual({
      deleted: 1,
      version: 2,
    });
    expect(await snapshotChildren()).toEqual(before);

    await http().get(`${URL}/${work.id}`).expect(404);
    await patch(work.id, { version: 2, title: 'B' }).expect(404);
    const again = await del(work.id, { version: 2 });
    expect(again.status).toBe(404);
    expect(again.body).toHaveProperty('code', 'WORK_NOT_FOUND');
    const list = await http().get(URL);
    expect(list.body).toMatchObject({ items: [], total: 0 });
  });

  it('過期 version 回 409、缺 version 回 400，都不刪除', async () => {
    const work = await create();
    await del(work.id, { version: 9 }).expect(409);
    await http().delete(`${URL}/${work.id}`).expect(400);
    await http().get(`${URL}/${work.id}`).expect(200);
  });
});

describe('A2-C：刪除類型與新增工作同時發生', () => {
  it('不產生孤兒引用，回應符合契約', async () => {
    const seen = new Set<string>();
    for (let i = 0; i < 30; i++) {
      const t = await insertType(`T${i}`);
      const requests = [
        post(valid({ workTypeId: t })),
        http().delete(`/${API_PREFIX}/work-types/${t}`),
      ];
      if (i % 2) requests.reverse();
      const res = await Promise.all(requests);
      if (i % 2) res.reverse();
      const [created, removed] = res.map((r) => r.status);
      seen.add(`${created}/${removed}`);
    }
    // 工作先成立則類型不可刪；類型先刪則工作建立失敗；死鎖時其中一方可重試
    const allowed = ['201/409', '404/204', '201/503', '503/204'];
    expect(allowed).toEqual(expect.arrayContaining([...seen]));
    const orphans = await ds.query<object[]>(
      `SELECT w.id FROM work w LEFT JOIN work_type t ON t.id = w.work_type_id WHERE t.id IS NULL`,
    );
    expect(orphans).toEqual([]);
  });
});

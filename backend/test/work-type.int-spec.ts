/**
 * 工作類型 API 整合測試：真實 MariaDB ＋ 完整 AppModule ＋ HTTP。
 *
 * ⚠️ 會清空 DB_TEST_NAME（預設 worklog_test）資料庫。
 */
import 'reflect-metadata';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { config } from 'dotenv';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { API_PREFIX, configureApp } from '../src/app-setup';
import { AppModule } from '../src/app.module';
import type { WorkTypeResponse } from '../src/work-type/work-type.dto';

config({ quiet: true });

const testDbName = process.env.DB_TEST_NAME ?? 'worklog_test';
if (!/test/i.test(testDbName)) {
  throw new Error(`拒絕在名稱不含 test 的資料庫執行：${testDbName}`);
}

const URL = `/${API_PREFIX}/work-types`;
const COLOR = '#1E88E5';
let app: NestExpressApplication;
let ds: DataSource;

const http = () => request(app.getHttpServer());
const post = (body: object) => http().post(URL).send(body);
const create = async (name: string, color = COLOR) => {
  const res = await post({ name, color }).expect(201);
  return res.body as WorkTypeResponse;
};
const count = async () => {
  const [row] = await ds.query<{ n: string }[]>(
    'SELECT COUNT(*) AS n FROM work_type',
  );
  return Number(row.n);
};
async function insertWork(typeId: string, deleted = false) {
  const id = randomUUID();
  await ds.query(
    `INSERT INTO work (id, work_type_id, title, estimated_duration_days, version, deleted_at)
     VALUES (?, ?, '修改 BOM', 5, 1, ?)`,
    [id, typeId, deleted ? '2026-12-01 00:00:00' : null],
  );
  return id;
}

beforeAll(async () => {
  // 連線設定在建立模組時才讀取，必須先切到測試資料庫
  process.env.DB_NAME = testDbName;
  const module = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  app = module.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.init();
  ds = app.get(DataSource);
  const [row] = await ds.query<{ db: string }[]>('SELECT DATABASE() AS db');
  if (row.db !== testDbName) throw new Error(`連到非測試資料庫：${row.db}`);
  await ds.dropDatabase();
  await ds.runMigrations();
});

afterAll(async () => {
  await app?.close();
});

beforeEach(async () => {
  await ds.query('DELETE FROM work');
  await ds.query('DELETE FROM work_type');
});

describe('建立', () => {
  it('回傳 DTO；名稱去空白、顏色轉大寫', async () => {
    const res = await post({ name: '  ECN ', color: '#1e88e5' }).expect(201);
    const body = res.body as WorkTypeResponse;
    expect(Object.keys(body).sort()).toEqual([
      'color',
      'createdAt',
      'id',
      'name',
      'updatedAt',
    ]);
    expect(body).toMatchObject({ name: 'ECN', color: '#1E88E5' });
    expect(body.createdAt).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/);
    expect(
      Math.abs(Date.now() - Date.parse(body.createdAt as never)),
    ).toBeLessThan(60_000);
  });

  it('A1：ECN 與 " ecn " 視為重複，失敗不寫入', async () => {
    await create('ECN');
    const res = await post({ name: ' ecn ', color: COLOR });
    expect(res.status).toBe(409);
    expect(res.body).toHaveProperty('code', 'WORK_TYPE_NAME_CONFLICT');
    expect(await count()).toBe(1);
  });

  it.each([
    ['ECN', 'ＥＣＮ'],
    ['Resume', 'Résumé'],
    ['工作😀', '工作😁'],
    ['𠮷', '𡈽'],
  ])('A1-U：%s 與 %s 可以並存', async (a, b) => {
    await create(a);
    await create(b);
    expect(await count()).toBe(2);
  });

  it('A1-C：並行建立同名只有一筆成功', async () => {
    const res = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        post({ name: i % 2 ? 'RFQ' : 'rfq', color: COLOR }),
      ),
    );
    expect(res.map((r) => r.status).sort()).toEqual([
      201, 409, 409, 409, 409, 409, 409, 409,
    ]);
    expect(await count()).toBe(1);
  });

  it('長度以碼點計算：50 個 emoji 可存，51 個拒絕', async () => {
    expect((await create('😀'.repeat(50))).name).toBe('😀'.repeat(50));
    await post({ name: '😀'.repeat(51), color: COLOR }).expect(400);
  });

  it.each<[string, unknown, string]>([
    ['空白名稱', { name: ' \u3000 ', color: COLOR }, 'name'],
    ['名稱非字串', { name: 1, color: COLOR }, 'name'],
    ['缺名稱', { color: COLOR }, 'name'],
    ['顏色格式', { name: 'A', color: 'red' }, 'color'],
    ['未知欄位', { name: 'A', color: COLOR, id: 'x' }, 'id'],
  ])('%s 回 400 並指出欄位', async (_, body, field) => {
    const res = await post(body as object);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(
      Object.keys((res.body as { details: { fields: object } }).details.fields),
    ).toContain(field);
    expect(await count()).toBe(0);
  });
});

describe('body 不是物件', () => {
  it.each(['[]', `[{"name":"A","color":"${COLOR}"}]`, 'null', '1', '"x"', ''])(
    '%s 回 400，不寫入',
    async (raw) => {
      const res = await http()
        .post(URL)
        .set('Content-Type', 'application/json')
        .send(raw);
      expect(res.status).toBe(400);
      expect(res.body).toHaveProperty('code', 'VALIDATION_ERROR');
      expect(await count()).toBe(0);
    },
  );
});

describe('清單', () => {
  it('依名稱排序並分頁', async () => {
    for (const n of ['C', 'A', 'B']) await create(n);
    const first = await http().get(`${URL}?page=1&pageSize=2`).expect(200);
    expect(first.body).toMatchObject({
      items: [{ name: 'A' }, { name: 'B' }],
      page: 1,
      pageSize: 2,
      total: 3,
    });
    const second = await http().get(`${URL}?page=2&pageSize=2`).expect(200);
    expect(second.body).toMatchObject({ items: [{ name: 'C' }], total: 3 });
  });

  it('預設 page=1、pageSize=20；超出頁數回空清單', async () => {
    await http()
      .get(URL)
      .expect(200, { items: [], page: 1, pageSize: 20, total: 0 });
    await http().get(`${URL}?page=${Number.MAX_SAFE_INTEGER}`).expect(200);
  });

  it.each(['page=0', 'page=1.5', 'page=abc', 'page=', 'pageSize=101', 'x=1'])(
    '?%s 回 400',
    async (qs) => {
      await http().get(`${URL}?${qs}`).expect(400);
    },
  );
});

describe('修改', () => {
  it('只改提供的欄位；可只改自己名稱的大小寫', async () => {
    const t = await create('ECN');
    const res = await http()
      .patch(`${URL}/${t.id}`)
      .send({ name: ' ecn ' })
      .expect(200);
    expect(res.body).toMatchObject({ id: t.id, name: 'ecn', color: COLOR });
  });

  it('A1：改成其他類型的名稱回 409，原值不變', async () => {
    await create('ECN');
    const t = await create('RFQ');
    const res = await http()
      .patch(`${URL}/${t.id}`)
      .send({ name: 'Ecn', color: '#000000' });
    expect(res.status).toBe(409);
    expect(res.body).toHaveProperty('code', 'WORK_TYPE_NAME_CONFLICT');
    const [row] = await ds.query<object[]>(
      'SELECT name, color FROM work_type WHERE id = ?',
      [t.id],
    );
    expect(row).toEqual({ name: 'RFQ', color: COLOR });
  });

  it.each([{}, { name: null }, { color: null }, { name: ' ' }])(
    '%j 回 400',
    async (body) => {
      const t = await create('ECN');
      await http().patch(`${URL}/${t.id}`).send(body).expect(400);
    },
  );

  it('不存在回 404，非 UUID 回 400', async () => {
    const res = await http()
      .patch(`${URL}/${randomUUID()}`)
      .send({ name: 'A' });
    expect(res.status).toBe(404);
    expect(res.body).toHaveProperty('code', 'WORK_TYPE_NOT_FOUND');
    await http().patch(`${URL}/abc`).send({ name: 'A' }).expect(400);
  });
});

describe('刪除', () => {
  it('未使用可刪除；再刪一次回 404', async () => {
    const t = await create('ECN');
    await http().delete(`${URL}/${t.id}`).expect(204);
    await http().delete(`${URL}/${t.id}`).expect(404);
  });

  it.each([
    ['一般工作', false],
    ['已軟刪除的工作', true],
  ])('A2：被%s引用時回 409，資料不變', async (_, deleted) => {
    const t = await create('ECN');
    const workId = await insertWork(t.id, deleted);
    const res = await http().delete(`${URL}/${t.id}`);
    expect(res.status).toBe(409);
    expect(res.body).toHaveProperty('code', 'WORK_TYPE_IN_USE');
    const [work] = await ds.query<object[]>(
      'SELECT work_type_id AS typeId FROM work WHERE id = ?',
      [workId],
    );
    expect(work).toEqual({ typeId: t.id });
    expect(await count()).toBe(1);
  });
});

describe('WorkTypeNameKey migration', () => {
  it('既有名稱前後含空白時拒絕執行，不改寫資料', async () => {
    await ds.undoLastMigration();
    try {
      await ds.query(
        `INSERT INTO work_type (id, name, color) VALUES (UUID(), ' ECN', '#000000')`,
      );
      await expect(ds.runMigrations()).rejects.toThrow(/前後含空白/);
      const rows = await ds.query<object[]>('SELECT name FROM work_type');
      expect(rows).toEqual([{ name: ' ECN' }]);
    } finally {
      await ds.query('DELETE FROM work_type');
      await ds.runMigrations();
    }
  });
});

/** 移植自 backend/test/work-type.int-spec.ts。舊資料庫升級的案例不適用（M4 為全新結構） */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { expectStatus, startApp, type App } from './support/harness.ts';

const URL = '/work-types';
const COLOR = '#1E88E5';
let app: App;

const post = (body: unknown) => app.post(URL, body);
const create = async (name: string, color = COLOR) =>
  expectStatus(await post({ name, color }), 201).body;
const count = async () =>
  (await app.query<{ n: number }>('SELECT COUNT(*) AS n FROM work_type'))[0]!.n;
async function insertWork(typeId: string, deleted = false) {
  const id = randomUUID();
  await app.query(
    `INSERT INTO work (id, work_type_id, title, estimated_duration_days, created_at, updated_at, deleted_at)
     VALUES (?1, ?2, '修改 BOM', 5, 't', 't', ?3)`,
    [id, typeId, deleted ? 't' : null],
  );
  return id;
}

beforeAll(async () => {
  app = await startApp();
});
afterAll(() => app?.stop());
beforeEach(async () => {
  await app.query('DELETE FROM work');
  await app.query('DELETE FROM work_type');
});

describe('建立', () => {
  it('回傳 DTO；名稱去空白、顏色轉大寫', async () => {
    const res = expectStatus(
      await post({ name: '  ECN ', color: '#1e88e5' }),
      201,
    );
    const body = res.body;
    expect(Object.keys(body).sort()).toEqual([
      'color',
      'createdAt',
      'id',
      'name',
      'updatedAt',
    ]);
    expect(body).toMatchObject({ name: 'ECN', color: '#1E88E5' });
    expect(body.createdAt).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/);
    expect(Math.abs(Date.now() - Date.parse(body.createdAt))).toBeLessThan(
      60_000,
    );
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
    expectStatus(await post({ name: '😀'.repeat(51), color: COLOR }), 400);
  });

  it.each<[string, unknown, string]>([
    ['空白名稱', { name: ' \u3000 ', color: COLOR }, 'name'],
    ['名稱非字串', { name: 1, color: COLOR }, 'name'],
    ['缺名稱', { color: COLOR }, 'name'],
    ['顏色格式', { name: 'A', color: 'red' }, 'color'],
    ['未知欄位', { name: 'A', color: COLOR, id: 'x' }, 'id'],
  ])('%s 回 400 並指出欄位', async (_, body, field) => {
    const res = await post(body);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(Object.keys(res.body.details.fields)).toContain(field);
    expect(await count()).toBe(0);
  });
});

describe('body 不是物件', () => {
  it.each(['[]', `[{"name":"A","color":"${COLOR}"}]`, 'null', '1', '"x"', ''])(
    '%s 回 400，不寫入',
    async (raw) => {
      const res = await app.send('POST', URL, { raw });
      expect(res.status).toBe(400);
      expect(res.body).toHaveProperty('code', 'VALIDATION_ERROR');
      expect(await count()).toBe(0);
    },
  );
});

describe('清單', () => {
  it('依名稱排序並分頁', async () => {
    for (const n of ['C', 'A', 'B']) await create(n);
    const first = expectStatus(await app.get(`${URL}?page=1&pageSize=2`), 200);
    expect(first.body).toMatchObject({
      items: [{ name: 'A' }, { name: 'B' }],
      page: 1,
      pageSize: 2,
      total: 3,
    });
    const second = expectStatus(await app.get(`${URL}?page=2&pageSize=2`), 200);
    expect(second.body).toMatchObject({ items: [{ name: 'C' }], total: 3 });
  });

  it('預設 page=1、pageSize=20；超出頁數回空清單', async () => {
    expect(expectStatus(await app.get(URL), 200).body).toEqual({
      items: [],
      page: 1,
      pageSize: 20,
      total: 0,
    });
    expectStatus(await app.get(`${URL}?page=${Number.MAX_SAFE_INTEGER}`), 200);
  });

  it.each(['page=0', 'page=1.5', 'page=abc', 'page=', 'pageSize=101', 'x=1'])(
    '?%s 回 400',
    async (qs) => {
      expectStatus(await app.get(`${URL}?${qs}`), 400);
    },
  );
});

describe('修改', () => {
  it('只改提供的欄位；可只改自己名稱的大小寫', async () => {
    const t = await create('ECN');
    const res = expectStatus(
      await app.patch(`${URL}/${t.id}`, { name: ' ecn ' }),
      200,
    );
    expect(res.body).toMatchObject({ id: t.id, name: 'ecn', color: COLOR });
    const { createdAt, updatedAt } = res.body as Record<string, string>;
    expect(updatedAt >= createdAt).toBe(true);
  });

  it('A1：改成其他類型的名稱回 409，原值不變', async () => {
    await create('ECN');
    const t = await create('RFQ');
    const res = await app.patch(`${URL}/${t.id}`, {
      name: 'Ecn',
      color: '#000000',
    });
    expect(res.status).toBe(409);
    expect(res.body).toHaveProperty('code', 'WORK_TYPE_NAME_CONFLICT');
    const [row] = await app.query(
      'SELECT name, color FROM work_type WHERE id = ?',
      [t.id],
    );
    expect(row).toEqual({ name: 'RFQ', color: COLOR });
  });

  it.each([{}, { name: null }, { color: null }, { name: ' ' }])(
    '%j 回 400',
    async (body) => {
      const t = await create('ECN');
      expectStatus(await app.patch(`${URL}/${t.id}`, body), 400);
    },
  );

  it('不存在回 404，非 UUID 回 400', async () => {
    const res = await app.patch(`${URL}/${randomUUID()}`, { name: 'A' });
    expect(res.status).toBe(404);
    expect(res.body).toHaveProperty('code', 'WORK_TYPE_NOT_FOUND');
    expectStatus(await app.patch(`${URL}/abc`, { name: 'A' }), 400);
  });
});

describe('刪除', () => {
  it('未使用可刪除；再刪一次回 404', async () => {
    const t = await create('ECN');
    expectStatus(await app.del(`${URL}/${t.id}`), 204);
    expectStatus(await app.del(`${URL}/${t.id}`), 404);
  });

  it.each([
    ['一般工作', false],
    ['已軟刪除的工作', true],
  ])('A2：被%s引用時回 409，資料不變', async (_, deleted) => {
    const t = await create('ECN');
    const workId = await insertWork(t.id, deleted);
    const res = await app.del(`${URL}/${t.id}`);
    expect(res.status).toBe(409);
    expect(res.body).toHaveProperty('code', 'WORK_TYPE_IN_USE');
    const [work] = await app.query(
      'SELECT work_type_id AS typeId FROM work WHERE id = ?',
      [workId],
    );
    expect(work).toEqual({ typeId: t.id });
    expect(await count()).toBe(1);
  });
});

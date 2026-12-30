import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { expectStatus, startApp, type App } from './support/harness.ts';

let app: App;
beforeAll(async () => {
  app = await startApp(['amy', 'ben']);
});
afterAll(() => app?.stop());
beforeEach(async () => {
  await app.query('DELETE FROM profile');
});
const patch = (body: object) => app.patch('/profile', body);
const get = async (as = 'amy') =>
  expectStatus(await app.get('/profile', { as }), 200).body;
const EMPTY = { displayName: null, avatar: null };

it('沒有設定時都是空的', async () => {
  expect(await get()).toEqual(EMPTY);
});

it('可以改名稱、清除；名稱與頭像互不影響；只影響自己', async () => {
  const named = expectStatus(await patch({ displayName: '  小喬 😀 ' }), 200);
  expect(named.body).toEqual({ ...EMPTY, displayName: '小喬 😀' });
  await patch({ avatar: 'cat-1' });
  expect(await get()).toEqual({
    displayName: '小喬 😀',
    avatar: 'cat-1',
  });
  expect(await get('ben')).toEqual(EMPTY);
  await patch({ displayName: null });
  expect(await get()).toEqual({ ...EMPTY, avatar: 'cat-1' });
  expect(await app.query('SELECT id FROM profile')).toEqual([{ id: 1 }]);
});

it('換密碼後名稱還在', async () => {
  await patch({ displayName: '小喬' });
  await app.setPassword('amy', 'another-password');
  await app.setPassword('amy', 'amy-password');
  app.sessions.clear();
  expect((await get()).displayName).toBe('小喬');
});

it('名稱最多 20 個字，emoji 算一個字', async () => {
  expect((await patch({ displayName: '😀'.repeat(20) })).status).toBe(200);
});

it.each([
  {},
  { displayName: '' },
  { displayName: '  ' },
  { displayName: '字'.repeat(21) },
  { displayName: 1 },
  { avatar: '../x' },
  { avatar: '' },
  { code: 'ben' },
])('%j 回 400，不改變', async (body) => {
  await patch({ displayName: '小喬' });
  expect((await patch(body)).status).toBe(400);
  expect((await get()).displayName).toBe('小喬');
});

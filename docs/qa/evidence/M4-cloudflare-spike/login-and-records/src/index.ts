import { Hono } from 'hono';
type Env = { SECRET: string; [k: string]: any };
const app = new Hono<{ Bindings: Env; Variables: { db: any; code: string } }>();
const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
const hmac = async (secret: string, msg: string) =>
  hex(await crypto.subtle.sign('HMAC', await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']), enc.encode(msg)));
const CODE = /^[a-z][a-z0-9]{0,19}$/;
const dbOf = (env: Env, code: string) => (CODE.test(code) && env['DB_' + code.toUpperCase()]) || null;
const same = (a: string, b: string) => { let d = a.length ^ b.length; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ (b.charCodeAt(i) || 0); return d === 0; };

// 不存在的代碼也回一個固定的假 salt，外人分不出代碼是否存在
app.get('/login/salt', async (c) => {
  const code = c.req.query('code') ?? '';
  const row = await dbOf(c.env, code)?.prepare('SELECT salt FROM account').first();
  return c.json({ salt: row?.salt ?? (await hmac(c.env.SECRET, 'salt|' + code)).slice(0, 32) });
});
app.post('/login', async (c) => {
  const { code, key } = await c.req.json();
  const db = dbOf(c.env, code), now = Date.now();
  if (!db || !/^[0-9a-f]{64}$/.test(key)) return c.json({ code: 'BAD' }, 401);
  // 先計次再比對，單一敘述完成；同時大量猜測也不能多試
  const row = await db.prepare(`UPDATE account SET fails = fails + 1,
      locked_until = CASE WHEN fails + 1 >= 5 THEN ?1 + MIN(60000 * (1 << MIN(fails - 4, 10)), 900000) ELSE 0 END
      WHERE locked_until <= ?1 RETURNING verifier`).bind(now).first();
  if (!row) return c.json({ code: 'LOCKED' }, 429);
  if (!same(await hmac(c.env.SECRET, 'v|' + key), row.verifier)) return c.json({ code: 'BAD' }, 401);
  await db.prepare('UPDATE account SET fails = 0, locked_until = 0').run();
  const exp = now + 30 * 86400000;
  c.header('Set-Cookie', `s=${code}.${exp}.${await hmac(c.env.SECRET, code + '|' + exp + '|' + row.verifier)}; Path=/; HttpOnly; Secure; SameSite=Lax`);
  return c.json({ ok: true });
});
app.use('/api/*', async (c, next) => {
  const [code, exp, mac] = (/(?:^|; )s=([^;]+)/.exec(c.req.header('cookie') ?? '')?.[1] ?? '').split('.');
  const db = dbOf(c.env, code ?? '');
  const row = db && Number(exp) > Date.now() && (await db.prepare('SELECT verifier FROM account').first());
  if (!row || !same(await hmac(c.env.SECRET, code + '|' + exp + '|' + row.verifier), mac ?? '')) return c.json({ code: 'LOGIN_REQUIRED' }, 401);
  if (c.req.header('x-worklog-user') !== code) return c.json({ code: 'ACCOUNT_CHANGED' }, 409);
  c.set('db', db); c.set('code', code);
  await next();
});
const fail = (c: any, e: any) => {
  const m = String(e?.message) + String(e?.cause?.message ?? '');
  if (m.includes('DAILY_HOURS_EXCEEDED')) return c.json({ code: 'DAILY_HOURS_EXCEEDED' }, 422);
  if (m.includes('WORK_NOT_FOUND')) return c.json({ code: 'WORK_NOT_FOUND' }, 404);
  throw e;
};
app.post('/api/records', async (c) => {
  const b = await c.req.json(), id = crypto.randomUUID();
  try { await c.get('db').prepare('INSERT INTO daily_record (id, work_id, date, tenths, content) VALUES (?,?,?,?,?)').bind(id, b.workId ?? null, b.date, Math.round(b.hours * 10), b.content).run(); }
  catch (e) { return fail(c, e); }
  return c.json({ id }, 201);
});
app.patch('/api/records/:id', async (c) => {
  const b = await c.req.json();
  try {
    const r = await c.get('db').prepare('UPDATE daily_record SET date = COALESCE(?,date), tenths = COALESCE(?,tenths), version = version + 1 WHERE id = ? AND version = ? RETURNING version')
      .bind(b.date ?? null, b.hours ? Math.round(b.hours * 10) : null, c.req.param('id'), b.version).first();
    return r ? c.json(r) : c.json({ code: 'VERSION_CONFLICT' }, 409);
  } catch (e) { return fail(c, e); }
});
app.delete('/api/works/:id', async (c) => { await c.get('db').prepare("UPDATE work SET deleted_at = 'x' WHERE id = ? AND deleted_at IS NULL").bind(c.req.param('id')).run(); return c.body(null, 204); });
app.get('/api/day/:date', async (c) => c.json((await c.get('db').prepare('SELECT r.id, r.tenths, r.version, r.content, r.work_id FROM daily_record r LEFT JOIN work w ON w.id=r.work_id WHERE date = ? AND w.deleted_at IS NULL').bind(c.req.param('date')).all()).results));
app.get('/api/range', async (c) => c.json((await c.get('db').prepare('SELECT * FROM daily_record').all()).results));
app.get('/noop', (c) => c.text('ok'));
app.post('/server-kdf', async (c) => { // 對照組：在伺服器上做一般的密碼計算
  const k = await crypto.subtle.importKey('raw', enc.encode('password-abc'), 'PBKDF2', false, ['deriveBits']);
  return c.text(hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode('salt'), iterations: 100000 }, k, 256)).slice(0, 4));
});
export default app;

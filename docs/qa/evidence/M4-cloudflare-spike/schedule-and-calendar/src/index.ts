import { Hono } from 'hono';
const app = new Hono<{ Bindings: any }>();
app.get('/noop', (c) => c.text('ok'));
app.put('/schedule/:id', async (c) => {
  const id = c.req.param('id'), { version, dates, calId } = await c.req.json(), db = c.env.DB;
  const [w, act, cal, hol] = await db.batch([
    db.prepare('SELECT * FROM work WHERE id = ? AND deleted_at IS NULL').bind(id),
    db.prepare("SELECT id, date FROM planned WHERE work_id = ? AND state = 'ACTIVE'").bind(id),
    db.prepare('SELECT id FROM cal WHERE year = 2026 AND is_active = 1'),
    db.prepare('SELECT date FROM cal_day WHERE cal_id = ? AND is_holiday = 1').bind(calId)]);
  if (!w.results[0]) return c.json({ code: 'WORK_NOT_FOUND' }, 404);
  if (w.results[0].version !== version) return c.json({ code: 'VERSION_CONFLICT' }, 409);
  if (c.req.query('slow')) await new Promise((r) => setTimeout(r, 150)); // 讓別人有機會插隊
  const target = new Set(dates), have = new Set(act.results.map((p: any) => p.date));
  const add = dates.filter((d: string) => !have.has(d)).map((d: string) => ({ id: crypto.randomUUID(), d }));
  const del = act.results.filter((p: any) => !target.has(p.date)).map((p: any) => p.id);
  try {
    await db.batch([
      db.prepare("INSERT INTO guard SELECT 'VERSION_CONFLICT', EXISTS(SELECT 1 FROM work WHERE id = ? AND version = ? AND deleted_at IS NULL AND status = 'IN_PROGRESS')").bind(id, version),
      db.prepare("INSERT INTO guard SELECT 'CALENDAR_CHANGED', EXISTS(SELECT 1 FROM cal WHERE id = ? AND is_active = 1)").bind(calId),
      db.prepare("UPDATE planned SET state = 'CANCELLED' WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(del)),
      db.prepare("INSERT INTO planned (id, work_id, date, cal_id) SELECT value->>'id', ?, value->>'d', ? FROM json_each(?)").bind(id, calId, JSON.stringify(add)),
      db.prepare('UPDATE work SET version = version + 1 WHERE id = ?').bind(id),
      db.prepare('DELETE FROM guard')]);
  } catch (e: any) { if (String(e.message).includes('guard_failed')) return c.json({ code: 'CONFLICT' }, 409); throw e; }
  return c.json({ ok: true });
});
app.post('/cal/:id', async (c) => { const db = c.env.DB; await db.batch([db.prepare('UPDATE cal SET is_active = 0'), db.prepare('INSERT INTO cal VALUES (?, 2026, 1)').bind(c.req.param('id'))]); return c.text('ok'); });
app.get('/state/:id', async (c) => { const db = c.env.DB; const r = await db.batch([db.prepare('SELECT version FROM work WHERE id=?').bind(c.req.param('id')), db.prepare("SELECT COUNT(*) n FROM planned WHERE work_id=? AND state='ACTIVE'").bind(c.req.param('id')), db.prepare('SELECT COUNT(*) n FROM guard')]); return c.json([r[0].results[0].version, r[1].results[0].n, r[2].results[0].n]); });
app.get('/calendar', async (c) => {
  const db = c.env.DB, a = '2026-12-01', b = '2026-12-31';
  const [p, r, ws] = await db.batch([
    db.prepare("SELECT p.date, p.work_id FROM planned p JOIN work w ON w.id = p.work_id WHERE p.date BETWEEN ? AND ? AND p.state = 'ACTIVE' AND w.deleted_at IS NULL").bind(a, b),
    db.prepare('SELECT r.date, r.work_id, w.type_id, SUM(r.tenths) t, COUNT(*) n FROM daily_record r LEFT JOIN work w ON w.id = r.work_id WHERE r.date BETWEEN ? AND ? AND w.deleted_at IS NULL GROUP BY r.date, r.work_id').bind(a, b),
    db.prepare("SELECT id, title, status, type_id, version FROM work WHERE deleted_at IS NULL AND id IN (SELECT work_id FROM planned WHERE date BETWEEN ?1 AND ?2 AND state='ACTIVE' UNION SELECT work_id FROM daily_record WHERE date BETWEEN ?1 AND ?2) ORDER BY created_at, id").bind(a, b)]);
  const days: any = {}; const day = (d: string) => (days[d] ??= { date: d, plannedWorkIds: [], recordedWorks: [], total: 0, recordCount: 0 });
  for (const x of p.results) day(x.date).plannedWorkIds.push(x.work_id);
  for (const x of r.results) { const d = day(x.date); d.total += x.t; d.recordCount += x.n; if (x.work_id) d.recordedWorks.push({ workId: x.work_id, hours: x.t / 10 }); }
  return c.json({ works: ws.results, days: Object.values(days) });
});
export default app;

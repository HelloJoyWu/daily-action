import { Hono } from 'hono/quick';
import type { Ctx, Env } from './env.ts';
import { toCsv } from './records-csv.ts';
import { month, queryOf } from './validation.ts';

interface CalendarDay {
  date: string;
  /** 當天有有效排程的工作；與 recordedWorks 互不推算 */
  plannedWorkIds: string[];
  totalHours: number;
  /** 可見紀錄的筆數，不是工作數 */
  recordCount: number;
  /** 未關聯工作的時數，已包含在 totalHours */
  unlinkedHours: number;
  /** 不含未關聯的紀錄；同工作同日的多筆紀錄合併計算 */
  recordedWorks: { workId: string; hours: number }[];
}

/** 該月第一天與最後一天 */
function monthOf(c: Ctx) {
  const value = queryOf(c, { month }).month;
  const [year, m] = value.split('-').map(Number);
  const last = new Date(Date.UTC(year!, m!, 0)).getUTCDate();
  return { month: value, from: `${value}-01`, to: `${value}-${last}` };
}

const PLANNED = `FROM planned_date p JOIN work w ON w.id = p.work_id
  WHERE p.date BETWEEN ?1 AND ?2 AND p.state = 'ACTIVE' AND w.deleted_at IS NULL`;
/** 可見的紀錄：未關聯，或所屬工作未刪除 */
const RECORDS = `FROM daily_record r LEFT JOIN work w ON w.id = r.work_id
  WHERE r.date BETWEEN ?1 AND ?2 AND w.deleted_at IS NULL`;

export const calendar = new Hono<Env>()
  .get('/', async (c) => {
    const { month, from, to } = monthOf(c);
    const db = c.get('db');
    // 同工作同日的加總由資料庫完成，減少這裡的運算
    const [works, planned, records] = await db.read<unknown>([
      db
        .prepare(
          `SELECT id, title, status, work_type_id AS workTypeId, version FROM work
           WHERE id IN (SELECT p.work_id ${PLANNED} UNION SELECT r.work_id ${RECORDS})
           ORDER BY created_at, id`,
        )
        .bind(from, to),
      db
        .prepare(
          `SELECT p.date, p.work_id AS workId ${PLANNED} ORDER BY p.date, w.created_at, w.id`,
        )
        .bind(from, to),
      db
        .prepare(
          `SELECT r.date, r.work_id AS workId, w.work_type_id AS workTypeId,
             SUM(r.tenths) AS tenths, COUNT(*) AS count
           ${RECORDS} GROUP BY r.date, r.work_id ORDER BY r.date, w.created_at, w.id`,
        )
        .bind(from, to),
    ]);

    const days = new Map<string, CalendarDay>();
    const dayOf = (date: string): CalendarDay => {
      let day = days.get(date);
      if (!day) {
        day = {
          date,
          plannedWorkIds: [],
          totalHours: 0,
          recordCount: 0,
          unlinkedHours: 0,
          recordedWorks: [],
        };
        days.set(date, day);
      }
      return day;
    };
    for (const p of planned as { date: string; workId: string }[]) {
      dayOf(p.date).plannedWorkIds.push(p.workId);
    }
    // 時數一律以 0.1 小時為單位的整數累加，最後才換算
    const types = new Map<string, number>();
    let [total, unlinked] = [0, 0];
    for (const r of records as {
      date: string;
      workId: string | null;
      workTypeId: string | null;
      tenths: number;
      count: number;
    }[]) {
      const day = dayOf(r.date);
      total += r.tenths;
      day.totalHours += r.tenths;
      day.recordCount += r.count;
      if (r.workId && r.workTypeId) {
        day.recordedWorks.push({ workId: r.workId, hours: r.tenths / 10 });
        types.set(r.workTypeId, (types.get(r.workTypeId) ?? 0) + r.tenths);
      } else {
        unlinked += r.tenths;
        day.unlinkedHours = r.tenths / 10;
      }
    }
    for (const day of days.values()) day.totalHours /= 10;
    return c.json({
      month,
      totalHours: total / 10,
      unlinkedHours: unlinked / 10,
      /** version 供畫面調整排程時使用 */
      works,
      /** 只列有排程或有紀錄的日期 */
      days: [...days.values()].sort((a, b) => (a.date < b.date ? -1 : 1)),
      typeHours: [...types]
        .sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1))
        .map(([workTypeId, tenths]) => ({ workTypeId, hours: tenths / 10 })),
    });
  })
  /** 當月紀錄，一筆一列 */
  .get('/export', async (c) => {
    const { month, from, to } = monthOf(c);
    const db = c.get('db');
    const [rows] = await db.read<{
      date: string;
      title: string | null;
      type: string | null;
      tenths: number;
      content: string;
    }>([
      db
        .prepare(
          `SELECT r.date, w.title, t.name AS type, r.tenths, r.content
           FROM daily_record r LEFT JOIN work w ON w.id = r.work_id
           LEFT JOIN work_type t ON t.id = w.work_type_id
           WHERE r.date BETWEEN ?1 AND ?2 AND w.deleted_at IS NULL
           ORDER BY r.date, r.created_at, r.id`,
        )
        .bind(from, to),
    ]);
    const csv = toCsv([
      ['日期', '工作', '工作類型', '時數', '工作內容'],
      ...rows!.map((r) => [
        r.date,
        r.title ?? '未關聯工作',
        r.type ?? '',
        r.tenths / 10,
        r.content,
      ]),
    ]);
    return c.body(csv, 200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="work-records-${month}.csv"`,
    });
  });

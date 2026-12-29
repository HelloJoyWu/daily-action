import { Hono } from 'hono';
import type { Ctx, Env } from './env.ts';
import {
  AppError,
  messageOf,
  validationError,
  versionConflict,
  workNotFound,
} from './errors.ts';
import { taiwanToday } from './taiwan-date.ts';
import {
  bodyOf,
  date,
  hours,
  idOf,
  MAX_DAY_HOURS,
  nullable,
  offsetOf,
  optional,
  pageRules,
  queryOf,
  text,
  uuid,
  version,
} from './validation.ts';

const MAX_CONTENT_LENGTH = 16_000;
const MAX_TENTHS = MAX_DAY_HOURS * 10;

interface RecordRow {
  id: string;
  workId: string | null;
  date: string;
  tenths: number;
  content: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}
interface WorkRow {
  id: string;
  title: string;
  status: string;
  workTypeId: string;
}

const COLUMNS = `r.id, r.work_id AS workId, r.date, r.tenths, r.content, r.version,
  r.created_at AS createdAt, r.updated_at AS updatedAt`;
const WORK_COLUMNS = 'w.id, w.title, w.status, w.work_type_id AS workTypeId';

/** 可見的紀錄：未關聯，或所屬工作未刪除。w 為 LEFT JOIN 的工作；外鍵保證工作一定存在 */
const VISIBLE = 'w.deleted_at IS NULL';
/** 同樣的條件，用在不能 JOIN 的 UPDATE、DELETE */
const VISIBLE_SELF = `NOT EXISTS (SELECT 1 FROM work w
  WHERE w.id = daily_record.work_id AND w.deleted_at IS NOT NULL)`;

const toResponse = ({ tenths, ...r }: RecordRow) => ({
  id: r.id,
  workId: r.workId,
  date: r.date,
  durationHours: tenths / 10,
  content: r.content,
  version: r.version,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});

const notFound = () =>
  new AppError(404, 'DAILY_RECORD_NOT_FOUND', '找不到這筆工作紀錄');

const findRecord = (db: D1Database, id: string) =>
  db
    .prepare(
      `SELECT ${COLUMNS} FROM daily_record r LEFT JOIN work w ON w.id = r.work_id
       WHERE r.id = ? AND ${VISIBLE}`,
    )
    .bind(id)
    .first<RecordRow>();

const workExists = async (db: D1Database, id: string) =>
  (await db
    .prepare('SELECT 1 FROM work WHERE id = ? AND deleted_at IS NULL')
    .bind(id)
    .first()) !== null;

function assertNotFuture(c: Ctx, day: string): void {
  const today = taiwanToday(c.get('now'));
  if (day > today) {
    throw new AppError(
      422,
      'FUTURE_DATE_NOT_ALLOWED',
      '工作紀錄不能填未來的日期',
      {
        today,
      },
    );
  }
}

/** 將資料庫觸發器的錯誤轉成說明；時數在退回後重新查詢，不含本筆 */
async function translate(
  db: D1Database,
  e: unknown,
  day: string,
  excludeId: string,
): Promise<unknown> {
  const message = messageOf(e);
  if (message.includes('WORK_NOT_FOUND')) return workNotFound();
  if (!message.includes('DAILY_HOURS_EXCEEDED')) return e;
  const recorded =
    (await db
      .prepare(
        `SELECT SUM(r.tenths) AS n FROM daily_record r LEFT JOIN work w ON w.id = r.work_id
         WHERE r.date = ? AND r.id <> ? AND ${VISIBLE}`,
      )
      .bind(day, excludeId)
      .first<number>('n')) ?? 0;
  const [recordedHours, remainingHours] = [
    recorded / 10,
    (MAX_TENTHS - recorded) / 10,
  ];
  return new AppError(
    422,
    'DAILY_HOURS_EXCEEDED',
    `${day} 已填 ${recordedHours} 小時，最多還能填 ${remainingHours} 小時`,
    { date: day, recordedHours, remainingHours },
  );
}

/** 沒有改到任何一列時，說明是已不存在還是版本過期 */
async function explainMiss(db: D1Database, id: string): Promise<AppError> {
  const current = await findRecord(db, id);
  return current ? versionConflict('這筆紀錄', current.version) : notFound();
}

export const dailyRecords = new Hono<Env>()
  .get('/', async (c) => {
    const { date: day } = queryOf(c, { date });
    const db = c.get('db');
    const [records, planned] = await db.batch([
      db
        .prepare(
          `SELECT ${COLUMNS}, w.title, w.status, w.work_type_id AS workTypeId
           FROM daily_record r LEFT JOIN work w ON w.id = r.work_id
           WHERE r.date = ? AND ${VISIBLE} ORDER BY r.created_at, r.id`,
        )
        .bind(day),
      db
        .prepare(
          `SELECT ${WORK_COLUMNS} FROM planned_date p JOIN work w ON w.id = p.work_id
           WHERE p.date = ? AND p.state = 'ACTIVE' AND w.deleted_at IS NULL
           ORDER BY w.created_at, w.id`,
        )
        .bind(day),
    ]);
    const rows = records!.results as (RecordRow & Omit<WorkRow, 'id'>)[];
    const total = rows.reduce((n, r) => n + r.tenths, 0);
    return c.json({
      date: day,
      totalHours: total / 10,
      remainingHours: (MAX_TENTHS - total) / 10,
      items: rows.map((r) => ({
        ...toResponse(r),
        work: r.workId && {
          id: r.workId,
          title: r.title,
          status: r.status,
          workTypeId: r.workTypeId,
        },
      })),
      plannedWorks: planned!.results,
    });
  })
  .post('/', async (c) => {
    const dto = await bodyOf(c, {
      workId: optional(nullable(uuid)),
      date,
      durationHours: hours,
      content: text(MAX_CONTENT_LENGTH),
    });
    const db = c.get('db');
    const workId = dto.workId ?? null;
    try {
      assertNotFuture(c, dto.date);
    } catch (e) {
      // 兩個問題同時存在時，先說明工作不存在
      throw workId && !(await workExists(db, workId)) ? workNotFound() : e;
    }
    const id = crypto.randomUUID();
    try {
      const row = await db
        .prepare(
          `INSERT INTO daily_record AS r (id, work_id, date, tenths, content, created_at, updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6) RETURNING ${COLUMNS.replaceAll('r.', '')}`,
        )
        .bind(
          id,
          workId,
          dto.date,
          dto.durationHours,
          dto.content,
          c.get('now').toISOString(),
        )
        .first<RecordRow>();
      return c.json(toResponse(row!), 201);
    } catch (e) {
      throw await translate(db, e, dto.date, id);
    }
  })
  .patch('/:id', async (c) => {
    const id = idOf(c);
    const { version: expected, ...change } = await bodyOf(c, {
      version,
      workId: optional(nullable(uuid)),
      date: optional(date),
      durationHours: optional(hours),
      content: optional(text(MAX_CONTENT_LENGTH)),
    });
    if (Object.values(change).every((v) => v === undefined)) {
      throw validationError({ body: ['至少提供一個要修改的欄位'] });
    }
    const db = c.get('db');
    const current = await findRecord(db, id);
    if (!current) throw notFound();
    if (current.version !== expected) {
      throw versionConflict('這筆紀錄', current.version);
    }
    const next = {
      workId: change.workId === undefined ? current.workId : change.workId,
      date: change.date ?? current.date,
      tenths: change.durationHours ?? current.tenths,
      content: change.content ?? current.content,
    };
    if (
      next.workId !== current.workId &&
      next.workId &&
      !(await workExists(db, next.workId))
    ) {
      throw workNotFound();
    }
    if (
      Object.entries(next).every(
        ([k, v]) => v === current[k as keyof RecordRow],
      )
    ) {
      return c.json(toResponse(current));
    }
    if (next.date !== current.date) assertNotFuture(c, next.date);

    let row: RecordRow | null;
    try {
      // 上面的檢查只為了說明原因；是否真的寫入由版本條件與觸發器決定
      row = await db
        .prepare(
          `UPDATE daily_record SET work_id = ?3, date = ?4, tenths = ?5, content = ?6,
             version = version + 1, updated_at = ?7
           WHERE id = ?1 AND version = ?2 AND ${VISIBLE_SELF}
           RETURNING ${COLUMNS.replaceAll('r.', '')}`,
        )
        .bind(
          id,
          expected,
          next.workId,
          next.date,
          next.tenths,
          next.content,
          c.get('now').toISOString(),
        )
        .first<RecordRow>();
    } catch (e) {
      throw await translate(db, e, next.date, id);
    }
    if (!row) throw await explainMiss(db, id);
    return c.json(toResponse(row));
  })
  .delete('/:id', async (c) => {
    const id = idOf(c);
    const { version: expected } = await bodyOf(c, { version });
    const db = c.get('db');
    const row = await db
      .prepare(
        `DELETE FROM daily_record WHERE id = ? AND version = ? AND ${VISIBLE_SELF} RETURNING id`,
      )
      .bind(id, expected)
      .first();
    if (!row) throw await explainMiss(db, id);
    return c.body(null, 204);
  });

/** GET /works/:id/daily-records */
export async function listByWork(c: Ctx) {
  const id = idOf(c);
  const query = queryOf(c, pageRules);
  const db = c.get('db');
  const [work, items, summary] = await db.batch<Record<string, unknown>>([
    db
      .prepare('SELECT 1 FROM work WHERE id = ? AND deleted_at IS NULL')
      .bind(id),
    db
      .prepare(
        `SELECT ${COLUMNS} FROM daily_record r WHERE r.work_id = ?
         ORDER BY r.date DESC, r.created_at DESC, r.id LIMIT ? OFFSET ?`,
      )
      .bind(id, query.pageSize, offsetOf(query)),
    db
      .prepare(
        'SELECT COUNT(*) AS total, COALESCE(SUM(tenths), 0) AS tenths FROM daily_record WHERE work_id = ?',
      )
      .bind(id),
  ]);
  if (!work!.results.length) throw workNotFound();
  const { total, tenths } = summary!.results[0]!;
  return c.json({
    items: (items!.results as unknown as RecordRow[]).map(toResponse),
    ...query,
    total,
    totalHours: Number(tenths) / 10,
  });
}

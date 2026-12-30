import { Hono } from 'hono/quick';
import type { Ctx, Env } from './env.ts';
import {
  AppError,
  messageOf,
  validationError,
  versionConflict,
  workNotFound,
} from './errors.ts';
import type { SessionDb } from './session-db.ts';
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

const findRecord = (db: SessionDb, id: string) =>
  db
    .prepare(
      `SELECT ${COLUMNS} FROM daily_record r LEFT JOIN work w ON w.id = r.work_id
       WHERE r.id = ? AND ${VISIBLE}`,
    )
    .bind(id);

const findWork = (db: SessionDb, id: string | null) =>
  db
    .prepare('SELECT id FROM work WHERE id = ? AND deleted_at IS NULL')
    .bind(id);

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
  db: SessionDb,
  e: unknown,
  id: string,
  newDate?: string,
): Promise<unknown> {
  const message = messageOf(e);
  if (message.includes('WORK_NOT_FOUND')) return workNotFound();
  if (!message.includes('DAILY_HOURS_EXCEEDED')) return e;
  // 沒有改日期時，日期就是這筆紀錄原本的日期
  const [rows] = await db.read<{ day: string; tenths: number }>([
    db
      .prepare(
        `WITH target AS (SELECT COALESCE(?2, (SELECT date FROM daily_record WHERE id = ?1)) AS day)
         SELECT day, (
           SELECT COALESCE(SUM(r.tenths), 0) FROM daily_record r LEFT JOIN work w ON w.id = r.work_id
           WHERE r.date = day AND r.id <> ?1 AND ${VISIBLE}
         ) AS tenths FROM target`,
      )
      .bind(id, newDate ?? null),
  ]);
  const { day, tenths } = rows![0]!;
  const [recordedHours, remainingHours] = [
    tenths / 10,
    (MAX_TENTHS - tenths) / 10,
  ];
  return new AppError(
    422,
    'DAILY_HOURS_EXCEEDED',
    `${day} 已填 ${recordedHours} 小時，最多還能填 ${remainingHours} 小時`,
    { date: day, recordedHours, remainingHours },
  );
}

/** 找不到、所屬工作已刪除、版本過期時拋出錯誤 */
function assertCurrent(
  row: RecordRow | undefined,
  expected: number,
): RecordRow {
  if (!row) throw notFound();
  if (row.version !== expected) {
    throw versionConflict('這筆紀錄', row.version);
  }
  return row;
}

export const dailyRecords = new Hono<Env>()
  .get('/', async (c) => {
    const { date: day } = queryOf(c, { date });
    const db = c.get('db');
    const [records, planned] = await db.read([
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
    const rows = records as unknown as (RecordRow & Omit<WorkRow, 'id'>)[];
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
      plannedWorks: planned,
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
      const [work] = await db.read([findWork(db, workId)]);
      throw workId && !work!.length ? workNotFound() : e;
    }
    const id = crypto.randomUUID();
    try {
      const [rows] = await db.write<RecordRow>([
        db
          .prepare(
            `INSERT INTO daily_record (id, work_id, date, tenths, content, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6) RETURNING ${COLUMNS.replaceAll('r.', '')}`,
          )
          .bind(
            id,
            workId,
            dto.date,
            dto.durationHours,
            dto.content,
            c.get('now').toISOString(),
          ),
      ]);
      return c.json(toResponse(rows![0]!), 201);
    } catch (e) {
      throw await translate(db, e, id, dto.date);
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
    try {
      if (change.date) assertNotFuture(c, change.date);
    } catch (e) {
      // 先說明紀錄或工作的問題，最後才是日期
      const [record, work] = await db.read([
        findRecord(db, id),
        findWork(db, change.workId ?? null),
      ]);
      const current = assertCurrent(
        record![0] as unknown as RecordRow | undefined,
        expected,
      );
      if (change.workId && change.workId !== current.workId && !work!.length) {
        throw workNotFound();
      }
      throw e;
    }

    let updated: RecordRow[] | undefined;
    let current: RecordRow[] | undefined;
    try {
      // 未提供的欄位維持原值；全部相同時不寫入、不增版。
      // 版本、工作是否存在、單日上限都在寫入的同時判斷
      [updated, current] = await db.write<RecordRow>([
        db
          .prepare(
            `UPDATE daily_record SET
               work_id = CASE WHEN ?3 THEN ?4 ELSE work_id END,
               date = COALESCE(?5, date), tenths = COALESCE(?6, tenths),
               content = COALESCE(?7, content), version = version + 1, updated_at = ?8
             WHERE id = ?1 AND version = ?2 AND ${VISIBLE_SELF} AND (
               (?3 AND work_id IS NOT ?4) OR date <> COALESCE(?5, date)
               OR tenths <> COALESCE(?6, tenths) OR content <> COALESCE(?7, content))
             RETURNING ${COLUMNS.replaceAll('r.', '')}`,
          )
          .bind(
            id,
            expected,
            change.workId === undefined ? 0 : 1,
            change.workId ?? null,
            change.date ?? null,
            change.durationHours ?? null,
            change.content ?? null,
            c.get('now').toISOString(),
          ),
        findRecord(db, id),
      ]);
    } catch (e) {
      throw await translate(db, e, id, change.date);
    }
    return c.json(
      toResponse(updated![0] ?? assertCurrent(current![0], expected)),
    );
  })
  .delete('/:id', async (c) => {
    const id = idOf(c);
    const { version: expected } = await bodyOf(c, { version });
    const db = c.get('db');
    const [deleted, current] = await db.write<RecordRow>([
      db
        .prepare(
          `DELETE FROM daily_record WHERE id = ? AND version = ? AND ${VISIBLE_SELF} RETURNING id`,
        )
        .bind(id, expected),
      findRecord(db, id),
    ]);
    if (!deleted![0]) assertCurrent(current![0], expected);
    return c.body(null, 204);
  });

/** GET /works/:id/daily-records */
export async function listByWork(c: Ctx) {
  const id = idOf(c);
  const query = queryOf(c, pageRules);
  const db = c.get('db');
  const [work, items, summary] = await db.read([
    findWork(db, id),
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
  if (!work!.length) throw workNotFound();
  const { total, tenths } = summary![0]!;
  return c.json({
    items: (items as unknown as RecordRow[]).map(toResponse),
    ...query,
    total,
    totalHours: Number(tenths) / 10,
  });
}

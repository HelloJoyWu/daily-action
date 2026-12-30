import { Hono } from 'hono/quick';
import type { Env } from './env.ts';
import {
  AppError,
  messageOf,
  validationError,
  versionConflict,
  workNotFound,
  workTypeNotFound,
} from './errors.ts';
import type { SessionDb } from './session-db.ts';
import { taiwanToday } from './taiwan-date.ts';
import {
  bodyOf,
  date,
  idOf,
  int,
  nullable,
  offsetOf,
  oneOf,
  optional,
  pageRules,
  queryOf,
  someOf,
  text,
  uuid,
  version,
} from './validation.ts';

/** 沿用 Docker 版資料庫欄位的上限；與單次排程上限不同 */
export const estimatedDays = int(1, 65_535);
const status = oneOf('IN_PROGRESS', 'COMPLETED');
const outputModes = someOf('ADD', 'UPDATE');

export interface WorkRow {
  id: string;
  workTypeId: string;
  title: string;
  estimatedDurationDays: number;
  startDate: string | null;
  status: 'IN_PROGRESS' | 'COMPLETED';
  completedAt: string | null;
  /** 以逗號分隔 */
  outputModes: string | null;
  version: number;
  plannedDateCount: number;
  firstPlannedDate: string | null;
  createdAt: string;
  updatedAt: string;
}

const COLUMNS = `w.id, w.work_type_id AS workTypeId, w.title,
  w.estimated_duration_days AS estimatedDurationDays, w.start_date AS startDate,
  w.status, w.completed_at AS completedAt,
  (SELECT group_concat(m.mode) FROM work_output_mode m WHERE m.work_id = w.id) AS outputModes,
  w.version,
  (SELECT COUNT(*) FROM planned_date p WHERE p.work_id = w.id AND p.state = 'ACTIVE') AS plannedDateCount,
  (SELECT MIN(p.date) FROM planned_date p WHERE p.work_id = w.id AND p.state = 'ACTIVE') AS firstPlannedDate,
  w.created_at AS createdAt, w.updated_at AS updatedAt`;

export const toWorkResponse = (w: WorkRow) => ({
  id: w.id,
  workTypeId: w.workTypeId,
  title: w.title,
  estimatedDurationDays: w.estimatedDurationDays,
  startDate: w.startDate,
  status: w.status,
  completedAt: w.completedAt,
  outputModes: w.outputModes?.split(',').sort() ?? [],
  version: w.version,
  plannedDateCount: w.plannedDateCount,
  hasSchedule: w.plannedDateCount > 0,
  firstPlannedDate: w.firstPlannedDate,
  createdAt: w.createdAt,
  updatedAt: w.updatedAt,
});

export const selectWork = (db: SessionDb, id: string) =>
  db
    .prepare(
      `SELECT ${COLUMNS} FROM work w WHERE w.id = ? AND w.deleted_at IS NULL`,
    )
    .bind(id);

/** 不存在（含已刪除）回 404，版本過期回 409 */
export function assertVersion(
  work: WorkRow | undefined,
  expected: number,
): WorkRow {
  if (!work) throw workNotFound();
  if (work.version !== expected) {
    throw versionConflict('這項工作', work.version);
  }
  return work;
}

/** 整批寫入的第一步：工作已被刪除或版本不同就整批退回 */
const requireVersion = (db: SessionDb, id: string, expected: number) =>
  db
    .prepare(
      `INSERT INTO batch_guard SELECT EXISTS (
         SELECT 1 FROM work WHERE id = ? AND version = ? AND deleted_at IS NULL)`,
    )
    .bind(id, expected);
export const clearGuard = (db: SessionDb) =>
  db.prepare('DELETE FROM batch_guard');
export const isGuardFailure = (e: unknown) =>
  messageOf(e).includes('batch_guard_failed');

/** 重新讀取後仍找不到原因時才會用到；整批已退回，可以放心重試 */
export const retryRequired = () =>
  new AppError(
    503,
    'TRANSACTION_RETRY_REQUIRED',
    '資料正被其他操作使用，本次變更未儲存，請重試',
  );

/** 寫入被退回後，說明真正的原因 */
async function explain(
  db: SessionDb,
  e: unknown,
  id: string,
  expected: number,
): Promise<unknown> {
  // 工作類型是否存在由外鍵判斷，避免檢查後、寫入前被刪除
  if (messageOf(e).includes('FOREIGN KEY constraint failed')) {
    return workTypeNotFound();
  }
  if (!isGuardFailure(e)) return e;
  const [rows] = await db.read<WorkRow>([selectWork(db, id)]);
  assertVersion(rows![0], expected);
  return retryRequired();
}

/** 新到舊；where 只能是程式內的固定文字 */
async function page(
  db: SessionDb,
  query: { page: number; pageSize: number },
  where: string,
  args: unknown[] = [],
) {
  const [items, count] = await db.read([
    db
      .prepare(
        `SELECT ${COLUMNS} FROM work w WHERE w.deleted_at IS NULL AND ${where}
         ORDER BY w.created_at DESC, w.id LIMIT ? OFFSET ?`,
      )
      .bind(...args, query.pageSize, offsetOf(query)),
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM work w WHERE w.deleted_at IS NULL AND ${where}`,
      )
      .bind(...args),
  ]);
  return {
    items: (items as unknown as WorkRow[]).map(toWorkResponse),
    page: query.page,
    pageSize: query.pageSize,
    total: count![0]!.n,
  };
}

export const works = new Hono<Env>()
  .get('/', async (c) => {
    const query = queryOf(c, {
      ...pageRules,
      status: optional(status),
      workTypeId: optional(uuid),
    });
    const filters: [string, unknown][] = [
      ['w.status = ?', query.status],
      ['w.work_type_id = ?', query.workTypeId],
    ];
    const used = filters.filter(([, value]) => value !== undefined);
    return c.json(
      await page(
        c.get('db'),
        query,
        ['TRUE', ...used.map(([sql]) => sql)].join(' AND '),
        used.map(([, value]) => value),
      ),
    );
  })
  .post('/', async (c) => {
    const dto = await bodyOf(c, {
      workTypeId: uuid,
      title: text(200),
      estimatedDurationDays: estimatedDays,
      outputModes,
      startDate: optional(nullable(date)),
    });
    const db = c.get('db');
    const id = crypto.randomUUID();
    try {
      const results = await db.write<WorkRow>([
        db
          .prepare(
            `INSERT INTO work (id, work_type_id, title, start_date, estimated_duration_days, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)`,
          )
          .bind(
            id,
            dto.workTypeId,
            dto.title,
            dto.startDate ?? null,
            dto.estimatedDurationDays,
            c.get('now').toISOString(),
          ),
        db
          .prepare(
            'INSERT INTO work_output_mode (work_id, mode) SELECT ?, value FROM json_each(?)',
          )
          .bind(id, JSON.stringify(dto.outputModes)),
        selectWork(db, id),
      ]);
      return c.json(toWorkResponse(results[2]![0]!), 201);
    } catch (e) {
      throw await explain(db, e, id, 1);
    }
  })
  /** 進行中且沒有任何有效排程；只有過去日期也算已排程（DEC-03c）。必須在 /:id 之前 */
  .get('/unscheduled', async (c) =>
    c.json(
      await page(
        c.get('db'),
        queryOf(c, pageRules),
        `w.status = 'IN_PROGRESS' AND NOT EXISTS (
           SELECT 1 FROM planned_date p WHERE p.work_id = w.id AND p.state = 'ACTIVE')`,
      ),
    ),
  )
  .get('/:id', async (c) => {
    const db = c.get('db');
    const [rows] = await db.read<WorkRow>([selectWork(db, idOf(c))]);
    if (!rows![0]) throw workNotFound();
    return c.json(toWorkResponse(rows![0]));
  })
  /** 只修改基本資料，已完成的工作也可以；不會新增、移動或取消任何排程 */
  .patch('/:id', async (c) => {
    const id = idOf(c);
    const { version: expected, ...change } = await bodyOf(c, {
      version,
      workTypeId: optional(uuid),
      title: optional(text(200)),
      estimatedDurationDays: optional(estimatedDays),
      outputModes: optional(outputModes),
      startDate: optional(nullable(date)),
    });
    if (Object.values(change).every((v) => v === undefined)) {
      throw validationError({ body: ['至少提供一個要修改的欄位'] });
    }
    const db = c.get('db');
    const modes = change.outputModes && JSON.stringify(change.outputModes);
    try {
      const results = await db.write<WorkRow>([
        requireVersion(db, id, expected),
        // 未提供的欄位維持原值；全部相同時不寫入、不增版。
        // 要在更換輸出性質之前執行，才能判斷輸出性質有沒有改變
        db
          .prepare(
            `UPDATE work SET
               work_type_id = COALESCE(?2, work_type_id), title = COALESCE(?3, title),
               estimated_duration_days = COALESCE(?4, estimated_duration_days),
               start_date = CASE WHEN ?5 THEN ?6 ELSE start_date END,
               version = version + 1, updated_at = ?8
             WHERE id = ?1 AND (
               work_type_id <> COALESCE(?2, work_type_id) OR title <> COALESCE(?3, title)
               OR estimated_duration_days <> COALESCE(?4, estimated_duration_days)
               OR (?5 AND start_date IS NOT ?6)
               OR (?7 IS NOT NULL AND (
                 EXISTS (SELECT mode FROM work_output_mode WHERE work_id = ?1
                         EXCEPT SELECT value FROM json_each(?7))
                 OR EXISTS (SELECT value FROM json_each(?7)
                            EXCEPT SELECT mode FROM work_output_mode WHERE work_id = ?1))))`,
          )
          .bind(
            id,
            change.workTypeId ?? null,
            change.title ?? null,
            change.estimatedDurationDays ?? null,
            change.startDate === undefined ? 0 : 1,
            change.startDate ?? null,
            modes ?? null,
            c.get('now').toISOString(),
          ),
        ...(modes
          ? [
              db
                .prepare(
                  `DELETE FROM work_output_mode WHERE work_id = ?
                   AND mode NOT IN (SELECT value FROM json_each(?))`,
                )
                .bind(id, modes),
              db
                .prepare(
                  `INSERT OR IGNORE INTO work_output_mode (work_id, mode)
                   SELECT ?, value FROM json_each(?)`,
                )
                .bind(id, modes),
            ]
          : []),
        clearGuard(db),
        selectWork(db, id),
      ]);
      return c.json(toWorkResponse(results.at(-1)![0]!));
    } catch (e) {
      throw await explain(db, e, id, expected);
    }
  })
  /**
   * 完成：取消台灣今日之後的有效排程，今天與過去保留（DEC-02）。
   * 重新開啟：只改狀態，不恢復已取消的日期（DEC-03d）。
   * 狀態相同時不做任何變更，即使日期已跨日也不會再次取消。
   */
  .patch('/:id/status', async (c) => {
    const id = idOf(c);
    const { version: expected, status: next } = await bodyOf(c, {
      version,
      status,
    });
    const db = c.get('db');
    const now = c.get('now');
    try {
      const results = await db.write<WorkRow>([
        requireVersion(db, id, expected),
        // 要在改變狀態之前執行，才能判斷狀態有沒有改變
        db
          .prepare(
            `UPDATE planned_date SET state = 'CANCELLED', cancel_reason = 'WORK_COMPLETED',
               cancelled_at = ?2, updated_at = ?2
             WHERE work_id = ?1 AND state = 'ACTIVE' AND date > ?3 AND ?4 = 'COMPLETED'
               AND EXISTS (SELECT 1 FROM work WHERE id = ?1 AND status <> ?4)`,
          )
          .bind(id, now.toISOString(), taiwanToday(now), next),
        db
          .prepare(
            `UPDATE work SET status = ?2, version = version + 1, updated_at = ?3,
               completed_at = CASE ?2 WHEN 'COMPLETED' THEN ?3 END
             WHERE id = ?1 AND status <> ?2`,
          )
          .bind(id, next, now.toISOString()),
        clearGuard(db),
        selectWork(db, id),
      ]);
      return c.json(toWorkResponse(results.at(-1)![0]!));
    } catch (e) {
      throw await explain(db, e, id, expected);
    }
  })
  /** 軟刪除：排程與實際紀錄都不動 */
  .delete('/:id', async (c) => {
    const id = idOf(c);
    const { version: expected } = await bodyOf(c, { version });
    const db = c.get('db');
    const [deleted, current] = await db.write<WorkRow>([
      db
        .prepare(
          `UPDATE work SET deleted_at = ?3, updated_at = ?3, version = version + 1
           WHERE id = ?1 AND version = ?2 AND deleted_at IS NULL RETURNING id`,
        )
        .bind(id, expected, c.get('now').toISOString()),
      selectWork(db, id),
    ]);
    if (!deleted![0]) assertVersion(current![0], expected);
    return c.body(null, 204);
  });

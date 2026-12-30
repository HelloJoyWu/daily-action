import { Hono } from 'hono/quick';
import type { Env } from './env.ts';
import { AppError, messageOf, validationError } from './errors.ts';
import {
  bodyOf,
  color,
  idOf,
  offsetOf,
  optional,
  pageRules,
  queryOf,
  text,
} from './validation.ts';

const COLUMNS =
  'id, name, color, created_at AS createdAt, updated_at AS updatedAt';

const notFound = () =>
  new AppError(404, 'WORK_TYPE_NOT_FOUND', '找不到這個工作類型');

/** 重複名稱與使用中不可刪除都由資料庫約束判斷，避免兩個請求同時通過檢查 */
function translate(e: unknown): unknown {
  const message = messageOf(e);
  if (message.includes('UNIQUE constraint failed: work_type.name_key')) {
    return new AppError(
      409,
      'WORK_TYPE_NAME_CONFLICT',
      '已有相同名稱的工作類型（不分大小寫）',
    );
  }
  if (message.includes('FOREIGN KEY constraint failed')) {
    return new AppError(
      409,
      'WORK_TYPE_IN_USE',
      '已有工作使用這個類型，無法刪除',
    );
  }
  return e;
}

export const workTypes = new Hono<Env>()
  .get('/', async (c) => {
    const query = queryOf(c, pageRules);
    const db = c.get('db');
    const [items, count] = await db.read([
      db
        .prepare(
          `SELECT ${COLUMNS} FROM work_type ORDER BY name_key, id LIMIT ? OFFSET ?`,
        )
        .bind(query.pageSize, offsetOf(query)),
      db.prepare('SELECT COUNT(*) AS n FROM work_type'),
    ]);
    return c.json({ items, ...query, total: count![0]!.n });
  })
  .post('/', async (c) => {
    const { name, color: hex } = await bodyOf(c, { name: text(50), color });
    const db = c.get('db');
    const now = c.get('now').toISOString();
    try {
      const [rows] = await db.write([
        db
          .prepare(
            `INSERT INTO work_type (id, name, name_key, color, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?5) RETURNING ${COLUMNS}`,
          )
          .bind(crypto.randomUUID(), name, name.toLowerCase(), hex, now),
      ]);
      return c.json(rows![0], 201);
    } catch (e) {
      throw translate(e);
    }
  })
  .patch('/:id', async (c) => {
    const id = idOf(c);
    const change = await bodyOf(c, {
      name: optional(text(50)),
      color: optional(color),
    });
    if (change.name === undefined && change.color === undefined) {
      throw validationError({ body: ['name、color 至少提供一項'] });
    }
    const db = c.get('db');
    try {
      const [rows] = await db.write([
        db
          .prepare(
            `UPDATE work_type SET name = COALESCE(?2, name), name_key = COALESCE(?3, name_key),
               color = COALESCE(?4, color), updated_at = ?5
             WHERE id = ?1 RETURNING ${COLUMNS}`,
          )
          .bind(
            id,
            change.name ?? null,
            change.name?.toLowerCase() ?? null,
            change.color ?? null,
            c.get('now').toISOString(),
          ),
      ]);
      if (!rows![0]) throw notFound();
      return c.json(rows![0]);
    } catch (e) {
      throw translate(e);
    }
  })
  .delete('/:id', async (c) => {
    const id = idOf(c);
    const db = c.get('db');
    try {
      const [rows] = await db.write([
        db.prepare('DELETE FROM work_type WHERE id = ? RETURNING id').bind(id),
      ]);
      if (!rows![0]) throw notFound();
    } catch (e) {
      throw translate(e);
    }
    return c.body(null, 204);
  });

import { Hono } from 'hono/quick';
import type { Env } from './env.ts';
import { validationError } from './errors.ts';
import type { SessionDb } from './session-db.ts';
import { avatarId, bodyOf, nullable, optional, text } from './validation.ts';

interface Profile {
  displayName: string | null;
  avatar: string | null;
}

const select = (db: SessionDb) =>
  db.prepare('SELECT display_name AS displayName, avatar FROM profile');
const toResponse = (rows: Profile[]) => ({
  displayName: rows[0]?.displayName ?? null,
  avatar: rows[0]?.avatar ?? null,
});

/** 自己的顯示名稱與頭像，只影響畫面。最後一次修改為準，不檢查版本 */
export const profile = new Hono<Env>()
  .get('/', async (c) => {
    const db = c.get('db');
    const [rows] = await db.read<Profile>([select(db)]);
    return c.json(toResponse(rows!));
  })
  /** 未提供的欄位維持原值；null 代表清除 */
  .patch('/', async (c) => {
    const { displayName, avatar } = await bodyOf(c, {
      displayName: optional(nullable(text(20))),
      avatar: optional(nullable(avatarId)),
    });
    if (displayName === undefined && avatar === undefined) {
      throw validationError({ body: ['至少提供一個要修改的欄位'] });
    }
    const db = c.get('db');
    const results = await db.write<Profile>([
      db
        .prepare(
          `INSERT INTO profile (id, display_name, avatar, updated_at) VALUES (1, ?1, ?2, ?5)
           ON CONFLICT (id) DO UPDATE SET
             display_name = CASE WHEN ?3 THEN ?1 ELSE display_name END,
             avatar = CASE WHEN ?4 THEN ?2 ELSE avatar END, updated_at = ?5`,
        )
        .bind(
          displayName ?? null,
          avatar ?? null,
          Number(displayName !== undefined),
          Number(avatar !== undefined),
          c.get('now').toISOString(),
        ),
      select(db),
    ]);
    return c.json(toResponse(results[1]!));
  });

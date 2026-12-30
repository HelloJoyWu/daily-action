import type { Context } from 'hono';
import type { SessionDb } from './session-db.ts';

/** 每個人的資料庫綁定名稱為 DB_<大寫代碼>，由 scripts/cloud.mjs 產生 */
export type Env = {
  Bindings: Record<string, unknown> & { SERVER_SECRET: string };
  Variables: { db: SessionDb; now: Date };
};
export type Ctx = Context<Env>;

const CODE = /^[a-z][a-z0-9]{0,19}$/;

export function databaseOf(
  env: Env['Bindings'],
  code: string,
): D1Database | null {
  const name = `DB_${code.toUpperCase()}`;
  if (!CODE.test(code) || !Object.hasOwn(env, name)) return null;
  return env[name] as D1Database;
}

/** 代碼不存在時也查一次任一資料庫，回應時間才不會透露代碼是否存在 */
export async function decoyQuery(env: Env['Bindings']): Promise<void> {
  const name = Object.keys(env).find((k) => k.startsWith('DB_'));
  if (name) await (env[name] as D1Database).prepare('SELECT 1').first();
}

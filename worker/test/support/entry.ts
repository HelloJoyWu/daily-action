// 只給測試用的入口。正式版入口是 src/index.ts，不含以下功能：
//   x-test-now          指定目前時間
//   x-test-write-delay  讀取之後、寫入之前等待的毫秒數，讓並行請求一定會交錯
import { createApp } from '../../src/app.ts';

const app = createApp(
  (c) => new Date(c.req.header('x-test-now') ?? Date.now()),
);

const isWrite = (sql: string) => /^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

function slowWrites(db: D1Database, ms: number): D1Database {
  const writes = new WeakSet<D1PreparedStatement>();
  const track = (
    s: D1PreparedStatement,
    write: boolean,
  ): D1PreparedStatement => {
    if (!write) return s;
    writes.add(s);
    const bind = s.bind.bind(s);
    s.bind = (...args) => track(bind(...args), true);
    for (const name of ['first', 'run', 'all'] as const) {
      const run = s[name].bind(s) as (...args: unknown[]) => Promise<unknown>;
      Object.assign(s, {
        [name]: async (...args: unknown[]) => {
          await pause(ms);
          return run(...args);
        },
      });
    }
    return s;
  };
  return {
    prepare: (sql: string) => track(db.prepare(sql), isWrite(sql)),
    batch: async (statements: D1PreparedStatement[]) => {
      if (statements.some((s) => writes.has(s))) await pause(ms);
      return db.batch(statements);
    },
  } as unknown as D1Database;
}

export default {
  fetch(req: Request, env: Record<string, unknown>, ctx: ExecutionContext) {
    const ms = Number(req.headers.get('x-test-write-delay') ?? 0);
    const wrapped = Object.fromEntries(
      Object.entries(env).map(([k, v]) => [
        k,
        ms && k.startsWith('DB_') ? slowWrites(v as D1Database, ms) : v,
      ]),
    );
    return app.fetch(req, wrapped as never, ctx);
  },
};

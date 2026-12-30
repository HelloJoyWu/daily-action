import { AppError, messageOf } from './errors.ts';

export const loginRequired = () =>
  new AppError(401, 'LOGIN_REQUIRED', '登入已失效，請重新整理頁面再登入。');

/**
 * 已登入者的資料庫。登入是否仍有效（沒有換密碼、沒有停用）與實際的讀寫在同一趟完成，
 * 不通過就拿不到結果、也不會寫入。API 只會拿到這個物件，不會拿到原始的資料庫。
 */
export class SessionDb {
  /** 供 Server-Timing 顯示：來回次數、等待毫秒數、資料庫所在機房 */
  readonly stats = { trips: 0, ms: 0, colo: '' };
  readonly #db: D1Database;
  readonly #tag: string;

  constructor(db: D1Database, tag: string) {
    // 尚未設定過密碼的帳號，標記是空字串，不能當成有效的登入
    if (!tag) throw loginRequired();
    this.#db = db;
    this.#tag = tag;
  }

  prepare(sql: string): D1PreparedStatement {
    return this.#db.prepare(sql);
  }

  /** 只讀。所有敘述讀到同一個時間點的資料 */
  async read<T = Record<string, unknown>>(
    statements: D1PreparedStatement[],
  ): Promise<T[][]> {
    const [account, ...results] = await this.#batch<T>([
      this.#db.prepare('SELECT session_tag AS tag FROM account'),
      ...statements,
    ]);
    if ((account?.[0] as { tag?: string } | undefined)?.tag !== this.#tag) {
      throw loginRequired();
    }
    return results;
  }

  /** 依序執行，全部成功或全部退回 */
  async write<T = Record<string, unknown>>(
    statements: D1PreparedStatement[],
  ): Promise<T[][]> {
    try {
      const results = await this.#batch<T>([
        this.#db
          .prepare(
            'INSERT INTO session_guard SELECT EXISTS (SELECT 1 FROM account WHERE session_tag = ?)',
          )
          .bind(this.#tag),
        ...statements,
        this.#db.prepare('DELETE FROM session_guard'),
      ]);
      return results.slice(1, -1);
    } catch (e) {
      throw messageOf(e).includes('session_guard_failed') ? loginRequired() : e;
    }
  }

  async #batch<T>(statements: D1PreparedStatement[]): Promise<T[][]> {
    const start = performance.now();
    this.stats.trips += 1;
    try {
      const results = await this.#db.batch<T>(statements);
      const meta = results[0]?.meta as { served_by_colo?: string } | undefined;
      this.stats.colo = meta?.served_by_colo ?? '';
      return results.map((r) => r.results);
    } finally {
      this.stats.ms += performance.now() - start;
    }
  }
}

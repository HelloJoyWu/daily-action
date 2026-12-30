/** 在 workerd（Cloudflare 的執行環境）與真實 D1 模擬器上，以 HTTP 測試完整程式 */
import { build } from 'esbuild';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { createHmac, randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { unstable_splitSqlQuery as splitSql } from 'wrangler';
import {
  buildSyntheticCalendarCsv,
  type CalendarOptions,
} from '../../scripts/synthetic-calendar.ts';
import { importSql } from '../../src/holiday-csv.ts';
import { deriveKey } from '../../src/password-key.ts';

export const API = '/api/v1.1';
export const SECRET = 'test-secret-0123456789-0123456789-abcdef';
const MIGRATIONS = new URL('../../migrations/', import.meta.url);
/** 測試用少量計算，正式值見 src/password-key.ts */
const ITERATIONS = 1000;

export type Row = Record<string, unknown>;
export interface Reply<T = any> {
  status: number;
  body: T;
  text: string;
  headers: Headers;
  cookies: string[];
}
interface Options {
  body?: unknown;
  raw?: string;
  headers?: Record<string, string>;
  /** 不加 API 前綴 */
  root?: boolean;
  /** 以誰的身分送出；null 代表未登入 */
  as?: string | null;
}

export async function startApp(codes = ['amy', 'ben']) {
  const bundle = await build({
    entryPoints: [new URL('./entry.ts', import.meta.url).pathname],
    bundle: true,
    format: 'esm',
    write: false,
    target: 'es2024',
  });
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: bundle.outputFiles[0]!.text,
      compatibilityDate: '2026-08-04',
      d1Databases: codes.map((c) => `DB_${c.toUpperCase()}`),
      bindings: { SERVER_SECRET: SECRET },
      // 測試刻意觸發的伺服器錯誤不印出來
      handleStructuredLogs: () => undefined,
    }),
  );
  const db = (code = codes[0]!) =>
    mf.getD1Database(
      `DB_${code.toUpperCase()}`,
    ) as unknown as Promise<D1Database>;

  const query = async <T = Row>(
    sql: string,
    args: unknown[] = [],
    code?: string,
  ) =>
    (
      await (
        await db(code)
      )
        .prepare(sql)
        .bind(...args)
        .all<T>()
    ).results;

  for (const code of codes) {
    await query(
      'CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE)',
      [],
      code,
    );
    for (const name of readdirSync(MIGRATIONS).sort()) {
      const d1 = await db(code);
      await d1.batch(
        splitSql(readFileSync(new URL(name, MIGRATIONS), 'utf8')).map((s) =>
          d1.prepare(s),
        ),
      );
      await query('INSERT INTO d1_migrations (name) VALUES (?)', [name], code);
    }
    await setPassword(code, `${code}-password`);
  }

  async function setPassword(code: string, password: string) {
    const salt = code.padEnd(32, '0');
    const key = await deriveKey(password, salt, ITERATIONS);
    const verifier = createHmac('sha256', SECRET)
      .update(`verifier|${key}`)
      .digest('hex');
    await query(
      `INSERT OR REPLACE INTO account (id, salt, iterations, verifier, session_tag)
       VALUES (1, ?, ?, ?, ?)`,
      [salt, ITERATIONS, verifier, randomBytes(16).toString('hex')],
      code,
    );
  }

  async function batch(statements: string[], code?: string) {
    const d1 = await db(code);
    await d1.batch(statements.map((x) => d1.prepare(x)));
  }

  let importSeq = 0;
  /** 匯入自製的假日資料。每次備註不同，因此都是新版本 */
  async function importYear(
    year: number,
    options: CalendarOptions = {},
    code = codes[0]!,
  ) {
    const csv = buildSyntheticCalendarCsv(year, {
      ...options,
      holidays: {
        [`${year}-01-01`]: `元旦${importSeq++}`,
        ...options.holidays,
      },
    });
    return importCsv(csv, code);
  }
  async function importCsv(csv: string, code = codes[0]!) {
    const { versionId, sql } = await importSql({
      content: new TextEncoder().encode(csv),
      fileName: `it's.csv`,
    });
    await batch(sql, code);
    return versionId;
  }

  const state = {
    now: undefined as string | undefined,
    writeDelay: 0,
  };
  const sessions = new Map<string, string>();

  async function send<T = any>(
    method: string,
    path: string,
    { body, raw, headers = {}, as = codes[0]!, root }: Options = {},
  ): Promise<Reply<T>> {
    if (as && !sessions.has(as))
      sessions.set(as, await enter(as, `${as}-password`));
    const res = await mf.dispatchFetch(
      `http://localhost${root ? '' : API}${path}`,
      {
        method,
        redirect: 'manual',
        headers: {
          ...(state.now && { 'x-test-now': state.now }),
          ...(state.writeDelay && {
            'x-test-write-delay': String(state.writeDelay),
          }),
          ...(as && { cookie: sessions.get(as)!, 'x-worklog-user': as }),
          ...((body !== undefined || raw !== undefined) && {
            'content-type': 'application/json',
          }),
          ...headers,
        },
        body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
      },
    );
    // res.text() 會去掉檔頭的 BOM，這裡要保留才能檢查
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(
      await res.arrayBuffer(),
    );
    const isJson = res.headers.get('content-type')?.includes('json');
    return {
      status: res.status,
      body: (isJson ? JSON.parse(text) : undefined) as T,
      text,
      headers: res.headers as unknown as Headers,
      cookies: res.headers.getSetCookie(),
    };
  }

  const keyFor = async (code: string, password: string) => {
    const { body } = await send('GET', `/auth/salt?code=${code}`, { as: null });
    return deriveKey(
      password,
      body.salt,
      Math.min(body.iterations, ITERATIONS),
    );
  };
  const login = async (code: string, password: string) =>
    send('POST', '/auth/login', {
      as: null,
      body: { code, key: await keyFor(code, password) },
    });
  /** 登入並回傳之後要帶的 cookie */
  async function enter(code: string, password: string) {
    const res = await login(code, password);
    if (res.status !== 200) throw new Error(`登入失敗：${res.text}`);
    return cookieOf(res);
  }

  return {
    state,
    sessions,
    query,
    send,
    login,
    enter,
    keyFor,
    setPassword,
    batch,
    importYear,
    importCsv,
    get: <T = any>(path: string, o?: Options) => send<T>('GET', path, o),
    post: <T = any>(path: string, body: unknown, o?: Options) =>
      send<T>('POST', path, { body, ...o }),
    patch: <T = any>(path: string, body: unknown, o?: Options) =>
      send<T>('PATCH', path, { body, ...o }),
    put: <T = any>(path: string, body: unknown, o?: Options) =>
      send<T>('PUT', path, { body, ...o }),
    del: <T = any>(path: string, body?: unknown, o?: Options) =>
      send<T>('DELETE', path, { body, ...o }),
    stop: () => mf.dispose(),
  };
}
export type App = Awaited<ReturnType<typeof startApp>>;

export const cookieOf = (r: Reply) =>
  r.cookies.map((c) => c.split(';')[0]).join('; ');

export function expectStatus<T>(r: Reply<T>, status: number): Reply<T> {
  if (r.status !== status)
    throw new Error(`預期 ${status}，收到 ${r.status}：${r.text}`);
  return r;
}

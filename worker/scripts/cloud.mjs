#!/usr/bin/env node
// Cloudflare 版管理指令，在自己的電腦執行。說明見 worker/README.md。
import { spawn, spawnSync } from 'node:child_process';
import { createHmac, randomBytes, randomInt } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { importSql } from '../src/holiday-csv.ts';
import {
  deriveKey,
  isCode,
  ITERATIONS,
  passwordProblem,
} from '../src/password-key.ts';
import { buildSite } from './build-site.mjs';
import { buildSyntheticCalendarCsv } from './synthetic-calendar.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
/** 只在這台電腦的模擬器執行，不需要 Cloudflare 帳號 */
const local = args[0] === '--local' && Boolean(args.shift());
const [command, code, extra] = args;
/** 代碼與資料庫編號、伺服器金鑰。不進 Git */
const DIR = `${ROOT}.cloud/${local ? 'local' : 'remote'}/`;
const CONFIG = `${DIR}wrangler.json`;
const MAX_PEOPLE = 10;

/** 只要求用得到的權限。wrangler 預設還會要求帳單、DNS、寄信等，這裡都不需要 */
const SCOPES = [
  'account:read',
  'user:read',
  'workers_scripts:write',
  'workers_tail:read',
  'd1:write',
];

class Stop extends Error {}
const stop = (message) => {
  throw new Stop(message);
};
const readJson = (name, fallback) =>
  existsSync(DIR + name)
    ? JSON.parse(readFileSync(DIR + name, 'utf8'))
    : fallback;
/** 先寫暫存檔再改名，中斷時不會留下寫一半的檔案 */
function writeJson(name, value) {
  mkdirSync(DIR, { recursive: true, mode: 0o700 });
  writeFileSync(`${DIR}${name}.tmp`, JSON.stringify(value, null, 2) + '\n', {
    mode: 0o600,
  });
  renameSync(`${DIR}${name}.tmp`, DIR + name);
}

const people = () => readJson('people.json', {});
function secret() {
  const saved = readJson('secret.json');
  if (saved) return saved.SERVER_SECRET;
  // 換掉金鑰，所有人的密碼都會失效
  if (Object.keys(people()).length) {
    stop(
      `找不到 ${DIR}secret.json。請從備份取回；重新產生會讓所有人的密碼失效`,
    );
  }
  writeJson('secret.json', { SERVER_SECRET: randomBytes(32).toString('hex') });
  return secret();
}

function writeConfig(list = people()) {
  const base = JSON.parse(readFileSync(`${ROOT}wrangler.base.json`, 'utf8'));
  writeJson('wrangler.json', {
    ...base,
    main: '../../src/index.ts',
    ...(local && { vars: { SERVER_SECRET: secret() } }),
    d1_databases: Object.entries(list).map(([name, { databaseId }]) => ({
      binding: `DB_${name.toUpperCase()}`,
      database_name: databaseName(name),
      database_id: databaseId,
      migrations_dir: '../../migrations',
    })),
  });
}
const databaseName = (name) => `worklog-${name}`;

function wrangler(argv, { capture = false, env = {} } = {}) {
  const r = spawnSync('npx', ['wrangler', ...argv], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    env: {
      ...process.env,
      WRANGLER_SEND_METRICS: 'false',
      ...(capture && { CI: '1' }),
      ...env,
    },
  });
  if (r.status !== 0) {
    stop(
      `wrangler ${argv.slice(0, 3).join(' ')} 失敗\n${capture ? r.stdout + r.stderr : ''}`,
    );
  }
  return r.stdout;
}
/** 對一個人的資料庫執行 */
const target = () => [
  '--config',
  CONFIG,
  ...(local ? ['--local', '--persist-to', `${DIR}state`] : ['--remote']),
];

function sql(name, statement) {
  const file = `${DIR}statement.sql`;
  writeFileSync(file, statement, { mode: 0o600 });
  try {
    return wrangler(
      [
        'd1',
        'execute',
        databaseName(name),
        ...target(),
        '--file',
        file,
        '--yes',
      ],
      {
        capture: true,
      },
    );
  } finally {
    rmSync(file, { force: true });
  }
}

function needPerson() {
  if (!Object.hasOwn(people(), code ?? ''))
    stop(`找不到使用者：${code ?? '（未指定）'}`);
}

function findDatabase(name) {
  const text = wrangler(['d1', 'list', '--json'], { capture: true });
  const list = JSON.parse(text.slice(text.indexOf('[')));
  return list.find((d) => d.name === databaseName(name))?.uuid;
}

async function deploy() {
  secret();
  writeConfig();
  // 先確認畫面能建置，失敗時什麼都還沒改
  console.log('建置畫面…');
  await buildSite(`${DIR}site`).catch((e) => stop(e.message));
  // 先更新所有資料庫；任何一個失敗就停在這裡，不更新程式
  for (const name of Object.keys(people())) {
    console.log(`更新 ${name} 的資料庫結構`);
    wrangler(['d1', 'migrations', 'apply', databaseName(name), ...target()], {
      capture: true,
    });
  }
  if (local) return;
  const output = `${DIR}deploy-output.json`;
  rmSync(output, { force: true });
  wrangler(
    ['deploy', '--config', CONFIG, '--secrets-file', `${DIR}secret.json`],
    { env: { WRANGLER_OUTPUT_FILE_PATH: output } },
  );
  // wrangler 逐行寫入 JSON，記下公開網址供 trial 使用
  const url = readFileSync(output, 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => JSON.parse(line).targets ?? [])
    .map((t) => /https:\/\/[\w.-]+\.workers\.dev/.exec(t)?.[0])
    .find(Boolean);
  if (url) writeJson('url.json', { url });
}

/** 建立資料庫並記下編號；已經有就不動 */
function ensureDatabase(name) {
  const list = people();
  secret();
  if (list[name]) return;
  if (Object.keys(list).length >= MAX_PEOPLE) {
    stop(`最多 ${MAX_PEOPLE} 個人（Cloudflare 免費版的資料庫數量）`);
  }
  let databaseId = local ? `local-${name}` : findDatabase(name);
  if (!databaseId) {
    writeConfig();
    wrangler(['d1', 'create', databaseName(name), '--location', 'apac'], {
      capture: true,
    });
    databaseId =
      findDatabase(name) ?? stop('建立資料庫後找不到它，請重新執行一次');
  }
  writeJson('people.json', { ...list, [name]: { databaseId, ready: false } });
}

/** 去掉容易看錯的 0、1、i、l、o */
function randomPassword() {
  const letters = 'abcdefghjkmnpqrstuvwxyz23456789';
  const pick = () =>
    Array.from({ length: 4 }, () => letters[randomInt(letters.length)]).join(
      '',
    );
  return [pick(), pick(), pick(), pick()].join('-');
}

function ask(question) {
  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: process.stdin.isTTY,
  });
  return new Promise((resolve) => {
    let answered = false;
    rl.question(question, (answer) => {
      answered = true;
      rl.close();
      console.log();
      resolve(answer);
    });
    // 輸入時不顯示密碼
    rl._writeToOutput = () => {};
    rl.on('close', () => answered || resolve(''));
  });
}

async function savePassword(name, password, { quiet = false } = {}) {
  const problem = passwordProblem(password);
  if (problem) stop(`${problem}。沒有變更`);
  const salt = randomBytes(16).toString('hex');
  const key = await deriveKey(password, salt, ITERATIONS);
  const verifier = createHmac('sha256', secret())
    .update(`verifier|${key}`)
    .digest('hex');
  // 全部都是程式產生的十六進位文字或整數
  sql(
    name,
    `INSERT OR REPLACE INTO account (id, salt, iterations, verifier, session_tag) VALUES (1, '${salt}', ${ITERATIONS}, '${verifier}', '${randomBytes(16).toString('hex')}');`,
  );
  if (quiet) return;
  console.log(
    `\n把這兩項和網址傳給 ${name}：\n  使用者代碼：${name}\n  密碼：${password}\n密碼只顯示這一次。忘記時執行 npm run cloud -- password ${name}`,
  );
}

const commands = {
  async add() {
    if (!isCode(code ?? ''))
      stop('代碼只能用小寫英文與數字，以英文開頭，最多 20 個字');
    // 上次建立到一半的可以重跑；已完成的不能，避免意外換掉密碼
    if (people()[code]?.ready) stop(`${code} 已經存在`);
    await ensureDatabase(code);
    await deploy();
    // 最後才設定密碼：在這之前都不能登入
    await savePassword(code, randomPassword());
    writeJson('people.json', {
      ...people(),
      [code]: { ...people()[code], ready: true },
    });
  },
  async password() {
    needPerson();
    console.log(
      `設定 ${code} 的新密碼，10～64 個字。直接按 Enter 會自動產生。`,
    );
    writeConfig();
    await savePassword(code, (await ask('新密碼：')) || randomPassword());
    writeJson('people.json', {
      ...people(),
      [code]: { ...people()[code], ready: true },
    });
  },
  disable() {
    needPerson();
    writeConfig();
    sql(code, 'DELETE FROM account;');
    console.log(
      `${code} 已停用，立刻無法使用。資料都還在；要恢復時執行 npm run cloud -- password ${code}`,
    );
  },
  async deploy() {
    if (!Object.keys(people()).length) stop('還沒有任何使用者，請先執行 add');
    await deploy();
  },
  list() {
    const list = Object.entries(people());
    if (!list.length) console.log('還沒有任何使用者');
    for (const [name, { ready }] of list)
      console.log(
        `${name}　${ready ? '已建立' : '建立到一半，請再執行一次 add'}`,
      );
  },
  dev() {
    if (!local) stop('dev 只能搭配 --local');
    if (!existsSync(`${DIR}site`)) stop('請先執行 add 或 deploy');
    writeConfig();
    wrangler([
      'dev',
      '--config',
      CONFIG,
      '--persist-to',
      `${DIR}state`,
      '--port',
      '8787',
    ]);
  },
  async measure() {
    needPerson();
    if (!extra) stop('請在代碼後面加上網址');
    await measure(code, await ask(`${code} 的密碼：`), extra);
  },
  /** 一次做完：登入 Cloudflare、部署、量測，結果存成檔案。量測帳號最後停用 */
  async trial() {
    const name = 'trial';
    if (!local && !loggedIn()) {
      console.log('接下來會開啟瀏覽器，請登入 Cloudflare 並按 Allow。');
      wrangler(['login', '--scopes', ...SCOPES]);
      if (!loggedIn()) stop('還沒有登入 Cloudflare，請重新執行一次');
    }
    const base = local ? (code ?? stop('請加上網址')) : undefined;
    await ensureDatabase(name);
    await deploy();
    const url =
      base ?? readJson('url.json')?.url ?? stop('部署完成，但沒有取得網址');
    const password = randomPassword();
    try {
      // 上次中斷時留下的資料
      sql(name, CLEAR_WORKS);
      // 自製的假日資料，只供計算 366 天排程，不是官方日曆
      for (const year of [1900, 1901]) {
        const { sql: statements } = await importSql({
          content: new TextEncoder().encode(buildSyntheticCalendarCsv(year)),
          fileName: '量測用.csv',
          sourceName: '量測用，不是官方資料',
        });
        sql(name, statements.join('\n'));
      }
      sql(name, SAMPLE_MONTH);
      await savePassword(name, password, { quiet: true });
      await untilReady(url, name);
      await measure(name, password, url, { works: true });
    } finally {
      sql(name, `DELETE FROM account; ${CLEAR_WORKS}`);
      console.log('\n量測用的帳號已停用');
    }
  },
};

/** 量測帳號專用：刪除工作只是標記，因此直接清空 */
const CLEAR_WORKS =
  'DELETE FROM planned_date; DELETE FROM work_output_mode; DELETE FROM daily_record; DELETE FROM work; DELETE FROM work_type;';

/** CPU-02：1902 年 3 月，20 個工作、400 筆排程、370 筆紀錄 */
const SAMPLE_MONTH = `
INSERT INTO work_type VALUES ('sample', '月曆量測', '月曆量測', '#1E88E5', 't', 't');
WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 19)
INSERT INTO work (id, work_type_id, title, estimated_duration_days, created_at, updated_at)
SELECT 'w' || i, 'sample', '月曆量測用的工作 ' || i, 20, printf('1902-01-01T00:00:%02d.000Z', i), 't' FROM n;
WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 399)
INSERT INTO planned_date (id, work_id, date, source, created_at, updated_at)
SELECT 'p' || i, 'w' || (i / 20), printf('1902-03-%02d', 1 + (i % 20) + (i / 20) % 12), 'MANUAL', 't', 't' FROM n;
WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 369)
INSERT INTO daily_record (id, work_id, date, tenths, content, created_at, updated_at)
SELECT 'r' || i, CASE WHEN i % 10 THEN 'w' || (i % 20) END, printf('1902-03-%02d', 1 + i % 31), 1,
  replace(hex(zeroblob(50)), '00', '內容'), 't', 't' FROM n;`;

const loggedIn = () =>
  spawnSync('npx', ['wrangler', 'whoami', '--json'], {
    cwd: ROOT,
    stdio: 'ignore',
  }).status === 0;

/** 新網址要過一段時間才會生效 */
async function untilReady(url, name) {
  console.log(`等待 ${url} 生效，最多 5 分鐘…`);
  for (let i = 0; i < 60; i++) {
    const ok = await fetch(`${url}/api/v1.1/auth/salt?code=${name}`).then(
      (r) => r.ok,
      () => false,
    );
    if (ok) return;
    await wait(5000);
  }
  stop('網址 5 分鐘內沒有生效，請稍後再執行一次');
}

/** 閒置測試：真正的 Cloudflare 才有意義 */
const [IDLE_ROUNDS, IDLE_MS] = local ? [3, 0] : [6, 2 * 60_000];

/** 編號不同的同一種操作合併計算。Cloudflare 的紀錄會把編號換成 REDACTED */
const operation = (method, path) =>
  `${method} ${path.replace(/\?.*/, '').replace(/[0-9a-f-]{36}|REDACTED/, ':id')}`;

const percentile = (values, p) =>
  values.toSorted((a, b) => a - b)[
    Math.min(values.length - 1, Math.ceil(values.length * p) - 1)
  ];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** 重複執行常用操作，回報運算時間與錯誤。過程中新增的紀錄最後會刪除。works：另外量測工作與排程，會留下資料，只能用在量測帳號 */
async function measure(code, password, url, { works = false } = {}) {
  const base = `${new URL(url).origin}/api/v1.1`;
  const lines = [`時間：${new Date().toISOString()}　網址：${base}`];
  const print = (...parts) => {
    console.log(...parts);
    lines.push(parts.join(' '));
  };
  const COUNT = 100;
  const cpu = new Map();
  const problems = new Map();
  let tail;
  if (!local) {
    tail = spawn(
      'npx',
      ['wrangler', 'tail', '--config', CONFIG, '--format', 'json'],
      { cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'] },
    );
    let buffer = '';
    tail.stdout.on('data', (chunk) => {
      buffer += chunk;
      // 每筆事件是一個獨立的 JSON 物件，結尾的 } 單獨在行首
      for (
        let i;
        (i = buffer.indexOf('\n}\n')) >= 0;
        buffer = buffer.slice(i + 3)
      ) {
        try {
          const e = JSON.parse(buffer.slice(0, i + 2));
          const { method, url } = e.event?.request ?? {};
          if (!url) continue;
          const isCold = JSON.stringify(e.logs ?? []).includes('cold start');
          const name = `${isCold ? '【冷啟動】' : ''}${operation(method, new URL(url).pathname.replace('/api/v1.1', ''))}`;
          if (typeof e.cpuTime === 'number')
            cpu.set(name, [...(cpu.get(name) ?? []), e.cpuTime]);
          if (e.outcome !== 'ok')
            problems.set(
              `${name} ${e.outcome}`,
              (problems.get(`${name} ${e.outcome}`) ?? 0) + 1,
            );
        } catch {
          problems.set(
            '無法解析的事件',
            (problems.get('無法解析的事件') ?? 0) + 1,
          );
        }
      }
    });
    console.log('等待連上 Cloudflare 的即時紀錄…');
    await wait(8000);
  }

  const wall = new Map();
  /** 其中等待資料庫的時間，由伺服器回報 */
  const database = new Map();
  let databaseColo = '';
  let cookie = '';
  async function call(method, path, body, expected, note = '') {
    const start = performance.now();
    const res = await fetch(base + path, {
      method,
      headers: {
        'x-worklog-user': code,
        cookie,
        ...(body && { 'content-type': 'application/json' }),
      },
      body: body && JSON.stringify(body),
    });
    const text = await res.text();
    const name = `${note}${operation(method, path)}`;
    wall.set(name, [...(wall.get(name) ?? []), performance.now() - start]);
    const timing = /dur=([\d.]+);desc="(\d+)x (\w*)"/.exec(
      res.headers.get('server-timing') ?? '',
    );
    if (timing) {
      const key = `${name}（來回 ${timing[2]} 次）`;
      database.set(key, [...(database.get(key) ?? []), Number(timing[1])]);
      databaseColo = timing[3] || databaseColo;
    }
    if (res.status !== expected)
      stop(
        `${name} 預期 ${expected}，收到 ${res.status}：${text.slice(0, 300)}`,
      );
    if (res.headers.getSetCookie().length)
      cookie = res.headers
        .getSetCookie()
        .map((c) => c.split(';')[0])
        .join('; ');
    return res.headers.get('content-type')?.includes('json')
      ? JSON.parse(text)
      : text;
  }

  // 只到最近的 Cloudflare 機房、不執行程式的時間，是所有操作的下限
  let colo = '';
  for (let i = 0; i < 20 && !local; i++) {
    const start = performance.now();
    const text = await fetch(new URL('/cdn-cgi/trace', base)).then(
      (x) => x.text(),
      () => '',
    );
    colo = /^colo=(\w+)/m.exec(text)?.[1] ?? colo;
    wall.set('到 Cloudflare 機房', [
      ...(wall.get('到 Cloudflare 機房') ?? []),
      performance.now() - start,
    ]);
  }

  // 登入頁是靜態檔案，不執行程式
  for (let i = 0; i < 20; i++) {
    const start = performance.now();
    await fetch(new URL('/login', base)).then((x) => x.text());
    wall.set('登入頁', [
      ...(wall.get('登入頁') ?? []),
      performance.now() - start,
    ]);
  }

  const created = [];
  try {
    const { salt, iterations } = await call(
      'GET',
      `/auth/salt?code=${code}`,
      undefined,
      200,
    );
    const key = await deriveKey(password, salt, iterations);
    for (let i = 0; i < COUNT; i++)
      await call('POST', '/auth/login', { code, key }, 200);
    // 1900 年 1 月：不影響真正的紀錄。每天 10 筆，接近實際使用
    const day = (i) =>
      `1900-01-${String(1 + Math.floor(i / 10)).padStart(2, '0')}`;
    for (let i = 0; i < COUNT; i++)
      created.push(
        await call(
          'POST',
          '/daily-records',
          {
            date: day(i),
            durationHours: 0.1,
            content: '量測用紀錄'.repeat(20),
          },
          201,
        ),
      );
    for (let i = 0; i < COUNT; i++)
      await call('GET', `/daily-records?date=${day(i)}`, undefined, 200);
    for (const [i, r] of created.entries())
      created[i] = await call(
        'PATCH',
        `/daily-records/${r.id}`,
        { version: r.version, durationHours: 0.2 },
        200,
      );
    for (let i = 0; i < COUNT; i++)
      await call('GET', '/work-types', undefined, 200);
    const preview = works && (await measureWorks(call));
    const month = works ? '1902-03' : '1900-01';
    const openCalendar = (note = '') =>
      call('GET', `/calendar?month=${month}`, undefined, 200, note);
    for (let i = 0; i < COUNT; i++) await openCalendar();
    for (let i = 0; i < 30; i++)
      await call('GET', `/calendar/export?month=${month}`, undefined, 200);
    // 朋友不會一直使用，閒置後第一次打開才是常見情況
    for (let i = 0; i < IDLE_ROUNDS; i++) {
      console.log(
        `閒置測試 ${i + 1}/${IDLE_ROUNDS}，等待 ${IDLE_MS / 60_000} 分鐘…`,
      );
      await wait(IDLE_MS);
      // 打開網址時第一個看到的是月曆
      if (preview && i % 3 === 2) await preview('【閒置後第一次】');
      else await openCalendar('【閒置後第一次】');
    }
  } finally {
    while (created.length) {
      const r = created.at(-1);
      // Node.js 對帶內容的 DELETE 每次都重新連線，回應時間會比瀏覽器長
      await call(
        'DELETE',
        `/daily-records/${r.id}`,
        { version: r.version },
        204,
      );
      created.pop();
    }
  }
  if (tail) {
    await wait(8000);
    tail.kill();
  }

  const show = (title, map) => {
    print(`\n${title}（毫秒）\n中位數　第 99 百分位　最大　次數　操作`);
    for (const [name, v] of map)
      print(
        [percentile(v, 0.5), percentile(v, 0.99), Math.max(...v)]
          .map((n) => n.toFixed(1))
          .join('　'),
        `　${v.length}　${name}`,
      );
  };
  if (colo || databaseColo)
    print(
      `\n連到的機房：${colo || '不明'}　資料庫所在機房：${databaseColo || '不明'}`,
    );
  show('從這台電腦量到的回應時間', wall);
  print('（DELETE 含每次重新連線的時間，瀏覽器不會）');
  show('其中等待資料庫的時間', database);
  if (tail) {
    show('Cloudflare 回報的運算時間，免費版上限 10', cpu);
    print(
      '\n異常：',
      problems.size ? JSON.stringify(Object.fromEntries(problems)) : '沒有',
    );
    if (!cpu.size) print('沒有收到運算時間，這次量測不能用來判斷是否通過');
  }
  writeFileSync(`${DIR}measure.txt`, lines.join('\n') + '\n', { mode: 0o600 });
  console.log(`\n結果已存到 ${DIR}measure.txt`);
}

/** 工作與 366 天排程。每次儲存約寫入數千列，次數不能太多，免費版每天上限 10 萬列 */
async function measureWorks(call) {
  const type = await call(
    'POST',
    '/work-types',
    { name: '量測用', color: '#1E88E5' },
    201,
  );
  const list = [];
  for (let i = 0; i < 30; i++)
    list.push(
      await call(
        'POST',
        '/works',
        {
          workTypeId: type.id,
          title: `量測用工作 ${i}`,
          estimatedDurationDays: 366,
          outputModes: ['ADD', 'UPDATE'],
        },
        201,
      ),
    );
  for (const [i, w] of list.entries())
    list[i] = await call(
      'PATCH',
      `/works/${w.id}`,
      { version: w.version, title: '改過的標題', outputModes: ['ADD'] },
      200,
    );
  for (let i = 0; i < 50; i++) await call('GET', '/works', undefined, 200);
  for (let i = 0; i < 50; i++)
    await call('GET', '/works/unscheduled', undefined, 200);
  for (let i = 0; i < 50; i++)
    await call('GET', '/holiday-calendar/holidays?year=1900', undefined, 200);

  let work = list[0];
  const params = () => ({
    version: work.version,
    startDate: '1900-01-01',
    estimatedDurationDays: 366,
  });
  const preview = (note = '') =>
    call(
      'POST',
      `/works/${work.id}/schedule/preview`,
      params(),
      200,
      `${note}366 天 `,
    );
  for (let i = 0; i < 50; i++) await preview();
  const save = async (body, note) => {
    ({ work } = await call(
      'PUT',
      `/works/${work.id}/schedule`,
      { version: work.version, ...body },
      200,
      note,
    ));
  };
  for (let i = 0; i < 8; i++) {
    const p = await preview();
    await save(
      {
        ...params(),
        mode: 'AUTO',
        dates: p.dates.map((date) => ({ date })),
        calendarVersions: p.calendarVersions,
      },
      '366 天 ',
    );
    await call('GET', `/works/${work.id}/schedule`, undefined, 200);
    await save({ mode: 'MANUAL', dates: [], calendarVersions: [] }, '清空 ');
  }
  for (const w of list.slice(1))
    await call(
      'PATCH',
      `/works/${w.id}/status`,
      { version: w.version, status: 'COMPLETED' },
      200,
    );
  return preview;
}

if (!Object.hasOwn(commands, command ?? '')) {
  console.log(`用法：npm run cloud -- [--local] <指令>
  add <代碼>             新增一個人：建立資料庫、部署、產生密碼。中途失敗可以重跑
  password <代碼>        換密碼（忘記、外流、恢復已停用的人）
  disable <代碼>         停用，立刻無法登入，資料保留
  list                   列出所有人
  deploy                 更新所有資料庫結構，再更新程式
  trial                  一次做完登入 Cloudflare、部署與量測，結果存成檔案
  measure <代碼> <網址>  重複執行常用操作，回報運算時間
  dev                    在這台電腦啟動（只能搭配 --local）
加上 --local 只在這台電腦的模擬器執行，不需要 Cloudflare 帳號`);
  process.exit(command ? 1 : 0);
}
try {
  await commands[command]();
} catch (e) {
  if (!(e instanceof Stop)) throw e;
  console.error(`錯誤：${e.message}`);
  process.exitCode = 1;
}

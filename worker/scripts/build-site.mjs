// 組合要上傳的畫面檔案：Angular 畫面＋登入頁。
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { fileURLToPath } from 'node:url';

const SITE = fileURLToPath(new URL('../site/', import.meta.url));
const FRONTEND = fileURLToPath(new URL('../../frontend/', import.meta.url));

/** 沒有登入就到登入頁。資料由 API 保護，這裡只是帶路 */
const REQUIRE_LOGIN = `<script>/(?:^|;\\s*)worklog_user=/.test(document.cookie)||location.replace('/login')</script>`;

/** 失敗時拋出可以直接顯示的說明 */
export async function buildSite(output) {
  if (!existsSync(`${FRONTEND}node_modules`)) {
    throw new Error('請先在 frontend 資料夾執行 npm ci');
  }
  const r = spawnSync('npx', ['ng', 'build'], {
    cwd: FRONTEND,
    encoding: 'utf8',
    env: { ...process.env, NG_CLI_ANALYTICS: 'false', CI: '1' },
  });
  if (r.status !== 0) throw new Error(`畫面建置失敗\n${r.stdout}${r.stderr}`);

  rmSync(output, { recursive: true, force: true });
  cpSync(`${FRONTEND}dist/frontend/browser`, output, { recursive: true });
  const index = readFileSync(`${output}/index.html`, 'utf8');
  if (index.split('<head>').length !== 2) {
    throw new Error('index.html 的格式不符預期，無法加入登入檢查');
  }
  writeFileSync(
    `${output}/index.html`,
    index.replace('<head>', () => `<head>${REQUIRE_LOGIN}`),
  );
  for (const name of ['login.html', '_headers']) {
    cpSync(SITE + name, `${output}/${name}`);
  }
  await build({
    entryPoints: [`${SITE}login.ts`],
    outfile: `${output}/login.js`,
    bundle: true,
    minify: true,
    format: 'iife',
    target: 'es2022',
  });
}

/** 登入頁。密碼只在這個頁面計算成金鑰，不會送出 */
import { deriveKey, isCode, passwordProblem } from '../src/password-key.ts';

const AUTH = '/api/v1.1/auth';
const WRONG = '使用者代碼或密碼不正確。';
const OFFLINE = '連線失敗，請確認網路後再試一次。';

const find = <T extends Element>(selector: string) =>
  document.querySelector<T>(selector)!;
const form = find<HTMLFormElement>('form');
const code = find<HTMLInputElement>('#code');
const password = find<HTMLInputElement>('#password');
const button = find<HTMLButtonElement>('button');
const error = find<HTMLElement>('.error');

function setBusy(busy: boolean) {
  button.disabled = busy;
  button.textContent = busy ? '登入中…' : '登入';
}

/** 失敗時拋出要顯示的文字 */
async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(AUTH + path, init).catch(() => {
    throw OFFLINE;
  });
  const body = (await res.json().catch(() => null)) as
    (T & { message?: string }) | null;
  if (!res.ok || !body) {
    throw body?.message ?? '暫時無法登入，請稍後再試。';
  }
  return body;
}

async function login(name: string, secret: string) {
  if (!name || !secret) throw '請輸入使用者代碼和密碼。';
  // 不符合規則的密碼不可能設定成功，不必計算
  if (!isCode(name) || passwordProblem(secret)) throw WRONG;
  const { salt, iterations } = await request<{
    salt: string;
    iterations: number;
  }>(`/salt?code=${name}`);
  const key = await deriveKey(secret, salt, iterations);
  await request('/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code: name, key }),
  });
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (button.disabled) return;
  setBusy(true);
  error.textContent = '';
  login(code.value.trim().toLowerCase(), password.value).then(
    () => {
      password.value = '';
      location.replace('/');
    },
    (e: unknown) => {
      error.textContent =
        typeof e === 'string'
          ? e
          : '這個瀏覽器無法登入，請更新或換一個瀏覽器。';
      setBusy(false);
      password.focus();
    },
  );
});

// 按上一頁回來時，瀏覽器可能保留離開前的畫面
addEventListener('pageshow', () => {
  if (/(?:^|;\s*)worklog_user=/.test(document.cookie)) location.replace('/');
  else setBusy(false);
});

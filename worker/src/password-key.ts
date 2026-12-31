/**
 * 密碼規則與金鑰計算。登入頁、設定頁與管理指令（Node.js）使用相同的內容；
 * frontend/src/app/core/password-key.ts 是同一份副本，由測試確認一致。
 * 伺服器只收到計算後的金鑰，不會收到密碼。
 */

/** 新密碼用的隨機值 */
export const newSalt = () => toHex(crypto.getRandomValues(new Uint8Array(16)));

/** 使用者代碼 */
export const isCode = (code: string) => /^[a-z][a-z0-9]{0,19}$/.test(code);

export const MIN_LENGTH = 10;
export const MAX_LENGTH = 64;
/** 最耗時的計算在使用者裝置上進行，不受 Workers 運算時間限制 */
export const ITERATIONS = 600_000;

const normalize = (password: string) => password.normalize('NFKC');

/** 回傳不能使用的原因；可以使用時回傳 null。字數以正規化後的字元計 */
export function passwordProblem(password: string): string | null {
  const length = [...normalize(password)].length;
  if (length < MIN_LENGTH) return `密碼至少要 ${MIN_LENGTH} 個字`;
  if (length > MAX_LENGTH) return `密碼最多 ${MAX_LENGTH} 個字`;
  if (/\p{Cc}|\p{Cs}|\uFFFD/u.test(password)) return '密碼含有無法輸入的字元';
  return null;
}

export const toHex = (bytes: ArrayBuffer | Uint8Array): string =>
  Array.from(new Uint8Array(bytes), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');

/** 由密碼計算登入用的金鑰（64 個十六進位字元） */
export async function deriveKey(
  password: string,
  salt: string,
  iterations: number,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(normalize(password)),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: new TextEncoder().encode(salt),
      iterations,
    },
    key,
    256,
  );
  return toHex(bits);
}

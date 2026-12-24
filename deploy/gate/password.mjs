// 密碼雜湊。直接執行時從標準輸入讀密碼，輸出可存檔的雜湊：
//   printf %s "密碼" | node password.mjs
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

/** 管理指令與登入檢查共用同一份規則。字數以正規化後的字元計，中文與表情符號都算 1 個字 */
export const MIN_LENGTH = 10;
export const MAX_LENGTH = 64;

const normalize = (password) => password.normalize('NFKC');

/** 回傳不能使用的原因；可以使用時回傳 null */
export function passwordProblem(password) {
  const length = [...normalize(password)].length;
  if (length < MIN_LENGTH) return `密碼至少要 ${MIN_LENGTH} 個字`;
  if (length > MAX_LENGTH) return `密碼最多 ${MAX_LENGTH} 個字`;
  if (/\p{Cc}|\p{Cs}|\uFFFD/u.test(password)) return '密碼含有無法輸入的字元';
  return null;
}

const derive = promisify(scrypt);
const COST = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export async function hashPassword(password) {
  const problem = passwordProblem(password);
  if (problem) throw new Error(problem);
  const salt = randomBytes(16);
  const key = await derive(normalize(password), salt, 32, COST);
  return `${salt.toString('hex')}:${key.toString('hex')}`;
}

export async function verifyPassword(password, stored) {
  const [salt, key] = stored.split(':').map((part) => Buffer.from(part, 'hex'));
  const actual = await derive(normalize(password), salt, 32, COST);
  return key.length === actual.length && timingSafeEqual(key, actual);
}

if (import.meta.main) {
  let input = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) input += chunk;
  const problem = passwordProblem(input);
  if (problem) {
    console.error(problem);
    process.exitCode = 1;
  } else {
    console.log(await hashPassword(input));
  }
}

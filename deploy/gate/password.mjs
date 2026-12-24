// 密碼雜湊。直接執行時從標準輸入讀密碼，輸出可存檔的雜湊：
//   printf %s "密碼" | node password.mjs
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const COST = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await derive(password.normalize('NFKC'), salt, 32, COST);
  return `${salt.toString('hex')}:${key.toString('hex')}`;
}

export async function verifyPassword(password, stored) {
  const [salt, key] = stored.split(':').map((part) => Buffer.from(part, 'hex'));
  const actual = await derive(password.normalize('NFKC'), salt, 32, COST);
  return key.length === actual.length && timingSafeEqual(key, actual);
}

if (import.meta.main) {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  if (!input) throw new Error('沒有收到密碼');
  console.log(await hashPassword(input));
}

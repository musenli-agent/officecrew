// 远程访问的密码以 scrypt hash 保存（绝不在 .env 中以明文保存）。
//
// 格式：scrypt:<log2 N>:<r>:<p>:<盐 base64url>:<hash base64url>。故意不含 "$"：Docker Compose 会
// 在 .env 中插值 "$"。由 `npm run remote:setup`（scripts/remote-setup.ts）生成，登录时校验（http/remote.ts）。
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

export interface PasswordHash {
  logN: number;
  r: number;
  p: number;
  salt: Buffer;
  hash: Buffer;
}

/** 2^15 配合 r=8：约 32 MB，每次尝试几十毫秒；对暴力猜测足够贵，登录时又足够便宜。 */
export const DEFAULT_LOG_N = 15;
const KEY_LEN = 32;
const SALT_LEN = 16;
const HASH_RE = /^scrypt:(\d{1,2}):(\d{1,2}):(\d{1,2}):([A-Za-z0-9_-]{16,}):([A-Za-z0-9_-]{40,})$/;

function maxmem(logN: number, r: number): number {
  // scrypt 使用约 128 * N * r 字节；留出余量，以免超过 Node 的默认上限（32 MB）。
  return 256 * 2 ** logN * r;
}

function derive(password: string, salt: Buffer, logN: number, r: number, p: number): Promise<Buffer> {
  return new Promise((ok, fail) =>
    scrypt(password.normalize('NFC'), salt, KEY_LEN, { N: 2 ** logN, r, p, maxmem: maxmem(logN, r) }, (err, key) => (err ? fail(err) : ok(key))),
  );
}

export async function hashPassword(password: string, logN = DEFAULT_LOG_N): Promise<string> {
  const salt = randomBytes(SALT_LEN);
  const r = 8;
  const p = 1;
  const hash = await derive(password, salt, logN, r, p);
  return `scrypt:${logN}:${r}:${p}:${salt.toString('base64url')}:${hash.toString('base64url')}`;
}

/** 读取 hash；文本格式不符（或参数不合理）时为 undefined。 */
export function parsePasswordHash(value: string | undefined): PasswordHash | undefined {
  const m = HASH_RE.exec(value?.trim() ?? '');
  if (!m) return undefined;
  const [logN, r, p] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (logN < 10 || logN > 20 || r < 1 || r > 32 || p < 1 || p > 16) return undefined;
  const hash = Buffer.from(m[5], 'base64url');
  if (hash.length !== KEY_LEN) return undefined;
  return { logN, r, p, salt: Buffer.from(m[4], 'base64url'), hash };
}

/** 常量时间校验密码（scrypt 总会执行，即使密码为空）。 */
export async function verifyPassword(password: string, stored: PasswordHash): Promise<boolean> {
  const key = await derive(password, stored.salt, stored.logN, stored.r, stored.p);
  return key.length === stored.hash.length && timingSafeEqual(key, stored.hash);
}

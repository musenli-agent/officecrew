// ALTCHA：OfficeCrew World 服务器在注册和发邮件时要求的工作量证明（代替
// captcha）。服务器发送 {algorithm, challenge, salt, maxnumber, signature}；求解方找到满足
// SHA-256(salt + n) = challenge 的数字 n（0..maxnumber），并以 base64 返回 JSON {algorithm, challenge, number, salt, signature, took}
// （ALTCHA 组件的格式）。求解由 OfficeCrew 的本地服务器用暴力搜索完成，无任何依赖。
//
// 搜索分批进行，每批之间把控制权交还事件循环：期间办公室仍能正常响应。
import { createHash } from 'node:crypto';
import type { AltchaChallenge } from '../../shared/world/protocol';

/** `maxnumber` 可接受的上限（超过则拒绝该挑战，以免让机器卡住数分钟）。 */
export const ALTCHA_MAX_NUMBER = 10_000_000;
/** 两次交还事件循环之间每批的尝试次数。 */
const BATCH = 5_000;

/** 校验来自 World 服务器的挑战；若有任何不符合格式之处则返回 undefined。 */
export function parseAltchaChallenge(raw: unknown, maxNumber = ALTCHA_MAX_NUMBER): AltchaChallenge | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const v = raw as Record<string, unknown>;
  if (v.algorithm !== 'SHA-256') return undefined;
  if (typeof v.challenge !== 'string' || !/^[0-9a-f]{64}$/i.test(v.challenge)) return undefined;
  if (typeof v.salt !== 'string' || !v.salt || v.salt.length > 512) return undefined;
  if (typeof v.signature !== 'string' || !v.signature || v.signature.length > 512) return undefined;
  if (!Number.isInteger(v.maxnumber) || (v.maxnumber as number) < 1 || (v.maxnumber as number) > maxNumber) return undefined;
  return { algorithm: 'SHA-256', challenge: v.challenge.toLowerCase(), salt: v.salt, maxnumber: v.maxnumber as number, signature: v.signature };
}

export function altchaHash(salt: string, n: number): string {
  return createHash('sha256').update(salt + n).digest('hex');
}

export interface AltchaSolution {
  number: number;
  /** 搜索耗时（毫秒）。 */
  took: number;
}

/**
 * 找出挑战对应的数字。若 `maxnumber` 以内没有可用的 n（挑战无效）则返回 undefined。可用
 * `signal` 中断（抛出中止原因）。
 */
export async function solveAltcha(
  ch: AltchaChallenge,
  opts: { signal?: AbortSignal; now?: () => number } = {},
): Promise<AltchaSolution | undefined> {
  const now = opts.now ?? Date.now;
  const start = now();
  for (let n = 0; n <= ch.maxnumber; n++) {
    if (altchaHash(ch.salt, n) === ch.challenge) return { number: n, took: Math.max(0, now() - start) };
    if (n % BATCH === BATCH - 1) {
      await new Promise<void>((ok) => setImmediate(ok));
      opts.signal?.throwIfAborted();
    }
  }
  return undefined;
}

/** 注册时 `altcha` 字段格式的解：{algorithm, challenge, number, salt, signature, took} 的 base64。 */
export function encodeAltchaPayload(ch: AltchaChallenge, sol: AltchaSolution): string {
  const payload = { algorithm: ch.algorithm, challenge: ch.challenge, number: sol.number, salt: ch.salt, signature: ch.signature, took: sol.took };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
}

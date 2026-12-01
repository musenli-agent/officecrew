// 在终止或接管某个 PID 之前，先确认它仍然是那个 Claude Code。会话注册表
// （<conta>/sessions/<pid>.json）在崩溃或重启电脑后可能落后，而 PID 可能已被该用户的
// 其他进程复用：这时“终止”就会把信号发给它。
// 比较进程的真实启动时间（操作系统）与注册表中的时间，以及可执行文件的名字。
// 怎么读出这个时间由 server/host 按系统决定。
import { basename } from 'node:path';
import { hostFor } from '../host/host';
import type { ProcInfo } from '../host/proc';

export type { ProcInfo } from '../host/proc';
export { parsePs, parseWindows } from '../host/proc';

/** Claude Code 的会话注册表保存的进程信息。 */
export interface RegisteredProc {
  startedAt?: number;
  procStart?: string;
}

/** 注册表在进程启动后不久写入：真实启动时间最多早 2 分钟（或晚 5 秒，考虑时钟）。 */
const START_BEFORE_MS = 120_000;
const START_AFTER_MS = 5_000;

/** Claude Code 的可执行文件：`claude`、运行 npm 包的 Node/Bun，或带版本号名称的原生二进制。 */
export function looksLikeClaude(name: string): boolean {
  const n = basename(name.trim()).replace(/\.exe$/i, '');
  return /^(claude|node|bun)$/i.test(n) || /^\d+\.\d+\.\d+/.test(n);
}

/** 活着的进程 `info` 是否就是写入 `reg` 的那个？ */
export function sameProcess(reg: RegisteredProc, info: ProcInfo): boolean {
  if (!looksLikeClaude(info.name)) return false;
  // Windows：注册表保存启动时的精确 FILETIME；两者都存在时必须相等。
  if (reg.procStart && info.fileTime && /^\d+$/.test(reg.procStart)) return reg.procStart === info.fileTime;
  if (typeof reg.startedAt !== 'number' || !Number.isFinite(reg.startedAt)) return false;
  return info.startMs >= reg.startedAt - START_BEFORE_MS && info.startMs <= reg.startedAt + START_AFTER_MS;
}

/** 活进程的启动时间和名字（不存在或无法获知时为 undefined）。 */
export function readProcInfo(pid: number, platform: NodeJS.Platform = process.platform): Promise<ProcInfo | undefined> {
  return hostFor(platform).readProc(pid);
}

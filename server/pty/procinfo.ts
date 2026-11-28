// 在终止或接管某个 PID 之前，先确认它仍然是那个 Claude Code。会话注册表
// （<conta>/sessions/<pid>.json）在崩溃或重启电脑后可能落后，而 PID 可能已被该用户的
// 其他进程复用：这时“终止”就会把信号发给它。
// 比较进程的真实启动时间（操作系统）与注册表中的时间，以及可执行文件的名字。
import { execFile } from 'node:child_process';
import { basename } from 'node:path';

export interface ProcInfo {
  /** 进程启动时间，自 1970 年起的毫秒数。 */
  startMs: number;
  /** 可执行文件名（不含目录和扩展名）。 */
  name: string;
  /** Windows 报告的精确启动时间（FILETIME），与 Windows 上注册表中 `procStart` 的格式相同。 */
  fileTime?: string;
}

/** Claude Code 的会话注册表保存的进程信息。 */
export interface RegisteredProc {
  startedAt?: number;
  procStart?: string;
}

/** 1601（FILETIME）与 1970 之间的差值，单位毫秒。 */
const FILETIME_EPOCH_MS = 11_644_473_600_000;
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

function run(file: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string | undefined> {
  return new Promise((ok) => {
    execFile(file, args, { windowsHide: true, timeout: 10_000, env }, (err, stdout) => ok(err ? undefined : String(stdout)));
  });
}

/** 活进程的启动时间和名字（不存在或无法获知时为 undefined）。 */
export async function readProcInfo(pid: number, platform: NodeJS.Platform = process.platform): Promise<ProcInfo | undefined> {
  if (!Number.isSafeInteger(pid) || pid <= 0) return undefined;
  if (platform === 'win32') {
    const out = await run('powershell.exe', [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `$p = Get-Process -Id ${pid} -ErrorAction Stop; $p.StartTime.ToFileTimeUtc(); $p.ProcessName`,
    ]);
    return out === undefined ? undefined : parseWindows(out);
  }
  // macOS 和 Linux：英文 lstart（LC_ALL=C）和可执行文件名。
  const out = await run('ps', ['-o', 'lstart=', '-o', 'comm=', '-p', String(pid)], { ...process.env, LC_ALL: 'C', LANG: 'C' });
  return out === undefined ? undefined : parsePs(out);
}

/** PowerShell 输出：第一行是 FILETIME，第二行是名字。 */
export function parseWindows(out: string): ProcInfo | undefined {
  const [ft, name] = out.trim().split(/\r?\n/).map((s) => s.trim());
  if (!ft || !/^\d+$/.test(ft) || !name) return undefined;
  return { startMs: Number(BigInt(ft) / 10_000n) - FILETIME_EPOCH_MS, name, fileTime: ft };
}

/** ps 输出："Mon Oct 12 22:46:14 2026 /caminho/do/comando"（lstart 总是 5 个字段）。 */
export function parsePs(out: string): ProcInfo | undefined {
  const m = /^\s*(\w{3}\s+\w{3}\s+\d{1,2}\s+\d{1,2}:\d{2}:\d{2}\s+\d{4})\s+(.+?)\s*$/.exec(out.split('\n')[0] ?? '');
  if (!m) return undefined;
  const startMs = Date.parse(m[1]);
  if (!Number.isFinite(startMs)) return undefined;
  return { startMs, name: basename(m[2]) };
}

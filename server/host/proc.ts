// 读取活进程的启动时间和可执行文件名。比较逻辑（是不是注册表里的那个 Claude）留在 pty/procinfo.ts。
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

/** 1601（FILETIME）与 1970 之间的差值，单位毫秒。 */
const FILETIME_EPOCH_MS = 11_644_473_600_000;

function validPid(pid: number): boolean {
  return Number.isSafeInteger(pid) && pid > 0;
}

function run(file: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string | undefined> {
  return new Promise((ok) => {
    execFile(file, args, { windowsHide: true, timeout: 10_000, env }, (err, stdout) => ok(err ? undefined : String(stdout)));
  });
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

/** Windows：PowerShell 的 FILETIME 与进程名。 */
export async function readProcWindows(pid: number): Promise<ProcInfo | undefined> {
  if (!validPid(pid)) return undefined;
  const out = await run('powershell.exe', [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    `$p = Get-Process -Id ${pid} -ErrorAction Stop; $p.StartTime.ToFileTimeUtc(); $p.ProcessName`,
  ]);
  return out === undefined ? undefined : parseWindows(out);
}

/** macOS 和 Linux：英文 lstart（LC_ALL=C）和可执行文件名。 */
export async function readProcPs(pid: number): Promise<ProcInfo | undefined> {
  if (!validPid(pid)) return undefined;
  const out = await run('ps', ['-o', 'lstart=', '-o', 'comm=', '-p', String(pid)], { ...process.env, LC_ALL: 'C', LANG: 'C' });
  return out === undefined ? undefined : parsePs(out);
}

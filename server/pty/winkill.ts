// Windows：终止在另一个终端中打开的 Claude Code 会话，而不让那个终端“变脏”。
// Claude Code 会开启终端的各种模式（鼠标、焦点、扩展键盘、win32-input-mode、括号粘贴、
// 备用屏幕），正常退出时会关闭它们。被强制终止（TerminateProcess）时没人关，
// Windows Terminal 就会开始把鼠标/焦点事件当作文本发给 shell。
// 因此用一个 PowerShell 辅助脚本连接到该会话的控制台（AttachConsole），终止进程，并向
// 该控制台写入关闭这些模式的序列，同时把控制台的输入模式恢复为正常。
// 终止之前，辅助脚本会确认 PID 仍是同一个进程（精确启动时间，FILETIME）：被其他程序
// 复用的 PID 不会被终止。
import { execFile } from 'node:child_process';
import { tr } from '../../shared/i18n';

/** 关闭 Claude Code 开启的那些：鼠标、焦点、粘贴、键盘（kitty 和 win32-input）、备用屏幕。 */
export const TERMINAL_RESET =
  '\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?1004l\x1b[?2004l\x1b[?2031l\x1b[?9001l\x1b[<u\x1b[>4;0m\x1b[?25h\x1b[0m\r\n';

function script(pid: number, fileTime: string): string {
  const reset = [...TERMINAL_RESET].map((c) => `[char]${c.charCodeAt(0)}`).join('+');
  return `
$ErrorActionPreference = 'Stop'
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class OfficeCrewConsole {
  [DllImport("kernel32.dll")] public static extern bool FreeConsole();
  [DllImport("kernel32.dll")] public static extern bool AttachConsole(uint pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr CreateFileW(string n, uint a, uint s, IntPtr sec, uint d, uint f, IntPtr t);
  [DllImport("kernel32.dll")] public static extern bool GetConsoleMode(IntPtr h, out uint m);
  [DllImport("kernel32.dll")] public static extern bool SetConsoleMode(IntPtr h, uint m);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern bool WriteConsoleW(IntPtr h, string s, uint n, out uint w, IntPtr r);
  [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);
}
"@
$target = Get-Process -Id ${pid} -ErrorAction SilentlyContinue
if (-not $target -or $target.StartTime.ToFileTimeUtc() -ne ${fileTime}) { exit 4 }
[OfficeCrewConsole]::FreeConsole() | Out-Null
$attached = [OfficeCrewConsole]::AttachConsole(${pid})
Stop-Process -Id ${pid} -Force
if (-not $attached) { exit 3 }
for ($i = 0; $i -lt 30 -and (Get-Process -Id ${pid} -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Milliseconds 100 }
Start-Sleep -Milliseconds 150
$out = [OfficeCrewConsole]::CreateFileW('CONOUT$', ([uint32]3221225472), 3, [IntPtr]::Zero, 3, 0, [IntPtr]::Zero)
$m = 0
if ([OfficeCrewConsole]::GetConsoleMode($out, [ref]$m)) { [OfficeCrewConsole]::SetConsoleMode($out, $m -bor 4) | Out-Null }
$s = ${reset}
$w = 0
[OfficeCrewConsole]::WriteConsoleW($out, $s, $s.Length, [ref]$w, [IntPtr]::Zero) | Out-Null
[OfficeCrewConsole]::CloseHandle($out) | Out-Null
$in = [OfficeCrewConsole]::CreateFileW('CONIN$', ([uint32]3221225472), 3, [IntPtr]::Zero, 3, 0, [IntPtr]::Zero)
if ([OfficeCrewConsole]::GetConsoleMode($in, [ref]$m)) {
  # 关闭 VT 输入（0x200），并启用处理、行输入和回显：shell 恢复接收普通按键。
  [OfficeCrewConsole]::SetConsoleMode($in, (($m -band (-bnot 0x200)) -bor 0x7)) | Out-Null
}
[OfficeCrewConsole]::CloseHandle($in) | Out-Null
[OfficeCrewConsole]::FreeConsole() | Out-Null
`;
}

/**
 * 终止 `pid`（仅当它仍然起始于 `fileTime`）并清理它的终端模式。如果辅助脚本在终止之前
 * 失败，就直接终止，前提是 `stillSame` 再次确认是同一个进程（终端可能会像以前一样
 * 残留已开启的模式）。
 */
export function killWithConsoleReset(pid: number, fileTime: string, stillSame: () => Promise<boolean>, timeoutMs = 15_000): Promise<void> {
  if (!Number.isSafeInteger(pid) || pid <= 0) return Promise.reject(new Error(tr('pid inválido')));
  if (!/^\d+$/.test(fileTime)) return Promise.reject(new Error(tr('início do processo desconhecido')));
  const encoded = Buffer.from(script(pid, fileTime), 'utf16le').toString('base64');
  return new Promise((ok, fail) => {
    execFile(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: timeoutMs },
      (err) => {
        if ((err as { code?: unknown } | null)?.code === 4) return fail(new Error(tr('o processo não é mais aquela sessão')));
        void stillSame()
          .then((same) => {
            if (same) process.kill(pid);
          })
          .catch(() => undefined)
          .finally(ok);
      },
    );
  });
}

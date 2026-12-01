// 原始命令所用的 shell，与 Claude Code 运行 statusline 的那个相同。
// 非 Windows：true（Node 用 /bin/sh）。Windows：Git Bash 的路径；找不到则 true（Node 用 cmd.exe）。
// 绝不用 PATH 里的 `bash`，那可能是 WSL 的。statusline-tap.mjs 走同目录的 shell.cjs。
import { statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

export function originalShell(platform: string = process.platform, env: NodeJS.ProcessEnv = process.env): string | true {
  if (platform !== 'win32') return true;
  const explicit = (env.CLAUDE_CODE_GIT_BASH_PATH ?? '').trim();
  if (explicit && isFile(explicit)) return explicit;
  for (const dir of (env.PATH ?? '').split(';')) {
    if (!dir || !isAbsolute(dir) || !isFile(join(dir, 'git.exe'))) continue;
    // git.exe 在 <Git>\cmd（Windows PATH 中的那个）或 <Git>\mingw64\bin（Git Bash PATH 中的那个）。
    const bash = [resolve(dir, '..', 'bin', 'bash.exe'), resolve(dir, '..', '..', 'bin', 'bash.exe')].find(isFile);
    if (bash) return bash;
  }
  return true;
}

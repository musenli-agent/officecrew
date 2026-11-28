// 本机上 Claude Code 的 `claude` 在哪里。用于交互式终端（pty/manager.ts）、
// 新建 agent（spawn/spawn.ts）以及 host 辅助程序（scripts/codex-bridge.ts）。纯 Node、无依赖。
import { accessSync, constants, statSync } from 'node:fs';
import { extname, resolve } from 'node:path';

/** 文件存在且可执行（Windows 上只需存在：那里没有可执行权限的概念）。 */
export function isExecutableFile(file: string, platform: NodeJS.Platform = process.platform): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    if (platform !== 'win32') accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** 在 PATH 里查找可执行文件（Windows 上，如果名字没有扩展名，也会加上 PATHEXT 里的扩展名）。 */
export function findExecutable(name: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | undefined {
  const sep = platform === 'win32' ? ';' : ':';
  const exts =
    platform === 'win32' && !extname(name) ? ['.exe', ...(env.PATHEXT ?? '.COM;.CMD;.BAT').split(';').filter(Boolean).map((e) => e.toLowerCase())] : [''];
  const dirs = (env.PATH ?? env.Path ?? '').split(sep).filter(Boolean);
  for (const dir of dirs) {
    for (const ext of exts) {
      const file = resolve(dir, name + ext);
      if (isExecutableFile(file, platform)) return file;
    }
  }
  return undefined;
}

/**
 * Claude Code 的可执行文件：OFFICECREW_CLAUDE_BIN（一个路径，或者在
 * PATH 里查找的名字），否则用 PATH 里的 `claude`。找不到时为 undefined。
 */
export function claudeBinFrom(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | undefined {
  const set = env.OFFICECREW_CLAUDE_BIN?.trim();
  if (!set) return findExecutable('claude', env, platform);
  return /[\\/]/.test(set) ? resolve(set) : findExecutable(set, env, platform);
}

/** 能真正跑起来的 `claude`：claudeBinFrom 的结果，前提是文件存在且可执行。 */
export function runnableClaudeBin(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | undefined {
  const bin = claudeBinFrom(env, platform);
  return bin && isExecutableFile(bin, platform) ? bin : undefined;
}

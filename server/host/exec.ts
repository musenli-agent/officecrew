// 在 PATH 里找可执行文件。Windows 不看执行位，并按 PATHEXT 补扩展名。
import { accessSync, constants, statSync } from 'node:fs';
import { extname, resolve } from 'node:path';

export function fileIsExecutable(file: string, requireBit: boolean): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    if (requireBit) accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function findOnPath(
  name: string,
  env: NodeJS.ProcessEnv,
  opts: { sep: string; exts: string[]; executable: (file: string) => boolean },
): string | undefined {
  const dirs = (env.PATH ?? env.Path ?? '').split(opts.sep).filter(Boolean);
  for (const dir of dirs) {
    for (const ext of opts.exts) {
      const file = resolve(dir, name + ext);
      if (opts.executable(file)) return file;
    }
  }
  return undefined;
}

/** Windows：名字没有扩展名时，先试 .exe，再试 PATHEXT。 */
export function winPathExts(name: string, env: NodeJS.ProcessEnv): string[] {
  if (extname(name)) return [''];
  return ['.exe', ...(env.PATHEXT ?? '.COM;.CMD;.BAT').split(';').filter(Boolean).map((e) => e.toLowerCase())];
}

// WorkBuddy / TRAE / 豆包的 CLI：只有独立数据目录才单独建账号（避免和桌面版重复员工）。
// 账号名如「WorkBuddy CLI」。目录可用 OFFICECREW_*_CLI_DIR 覆盖。
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { expandDesktopPath } from '../host/paths';

export type DesktopCliKind = 'workbuddy' | 'trae' | 'doubao';

export const CLI_ACCOUNTS: Record<DesktopCliKind, { id: string; name: string; short: string; color: string }> = {
  workbuddy: { id: '.workbuddy-cli', name: 'WorkBuddy CLI', short: 'B', color: '#3cb86a' },
  trae: { id: '.trae-cli', name: 'TRAE CLI', short: 'A', color: '#8a63e8' },
  doubao: { id: 'doubao-cli', name: '豆包 CLI', short: 'O', color: '#e05a90' },
};

const BINS: Record<DesktopCliKind, readonly string[]> = {
  workbuddy: ['workbuddy', 'workbuddy-cli'],
  trae: ['trae', 'trae-cli', 'trae-agent'],
  doubao: ['doubao', 'doubao-cli', 'doubao-agent'],
};

const ENV_DIR: Record<DesktopCliKind, string> = {
  workbuddy: 'OFFICECREW_WORKBUDDY_CLI_DIR',
  trae: 'OFFICECREW_TRAE_CLI_DIR',
  doubao: 'OFFICECREW_DOUBAO_CLI_DIR',
};

export function binOnPath(names: readonly string[], env: NodeJS.ProcessEnv = process.env, platform = process.platform): boolean {
  const path = env.PATH ?? env.Path ?? '';
  const sep = platform === 'win32' ? ';' : ':';
  const ext = platform === 'win32' ? ['.exe', '.cmd', ''] : [''];
  for (const dir of path.split(sep)) {
    if (!dir) continue;
    for (const name of names) {
      for (const e of ext) {
        if (existsSync(join(dir, name + e))) return true;
      }
    }
  }
  return false;
}

export function desktopCliPresent(kind: DesktopCliKind, env: NodeJS.ProcessEnv = process.env, platform = process.platform): boolean {
  return binOnPath(BINS[kind], env, platform);
}

function sameDir(a: string, b: string): boolean {
  try {
    return resolve(a) === resolve(b);
  } catch {
    return a === b;
  }
}

function looksCliRoot(kind: DesktopCliKind, root: string): boolean {
  if (!existsSync(root)) return false;
  if (kind === 'workbuddy') return existsSync(join(root, 'projects'));
  if (kind === 'trae') return existsSync(join(root, 'memory')) || existsSync(join(root, 'projects'));
  return true;
}

/** 与桌面版不同的 CLI 数据根；没有独立目录就不注册，以免复制同一批员工。 */
export function discoverDesktopCliDir(
  kind: DesktopCliKind,
  env: NodeJS.ProcessEnv = process.env,
  home = env.HOME || env.USERPROFILE || homedir(),
  desktopDir?: string,
): string | undefined {
  const override = env[ENV_DIR[kind]]?.trim();
  const defaults: Record<DesktopCliKind, string[]> = {
    workbuddy: [join(home, '.workbuddy-cli')],
    trae: [join(home, '.trae-cli'), join(home, '.trae')],
    doubao: [join(home, '.doubao-cli')],
  };
  const candidates = override
    ? [expandDesktopPath(override, env, home)]
    : defaults[kind].map((p) => expandDesktopPath(p, env, home));
  for (const dir of candidates) {
    if (!looksCliRoot(kind, dir)) continue;
    if (desktopDir && sameDir(dir, desktopDir)) continue;
    return dir;
  }
  return undefined;
}

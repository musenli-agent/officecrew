// 各系统的主目录与应用配置根。路径字符串本身（反斜杠、盘符）仍在 shared/paths.ts：
// 一台 Mac 上也可能读到 Windows 录下来的路径。
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/** 展开 `~`、`$HOME`、`%USERPROFILE%`、`%APPDATA%` 和 `%LOCALAPPDATA%`，返回绝对路径。 */
export function expandDesktopPath(
  p: string,
  env: NodeJS.ProcessEnv,
  home: string = env.HOME || env.USERPROFILE || homedir(),
): string {
  const appData = env.APPDATA || (home ? join(home, 'AppData', 'Roaming') : '');
  const localAppData = env.LOCALAPPDATA || (home ? join(home, 'AppData', 'Local') : '');
  const expanded = p
    .trim()
    .replace(/^~(?=[\\/]|$)/, home)
    .replace(/\$\{HOME\}|\$HOME\b/g, home)
    .replace(/%USERPROFILE%/gi, home)
    .replace(/%APPDATA%/gi, appData)
    .replace(/%LOCALAPPDATA%/gi, localAppData);
  return resolve(expanded);
}

export function hostHome(env: NodeJS.ProcessEnv): string {
  return env.HOME || env.USERPROFILE || homedir();
}

/** macOS：~/Library/Application Support。 */
export function macConfigRoot(_env: NodeJS.ProcessEnv, home: string): string {
  return join(home, 'Library', 'Application Support');
}

/** Windows：%APPDATA%，否则 ~/AppData/Roaming。 */
export function winConfigRoot(env: NodeJS.ProcessEnv, home: string): string {
  return env.APPDATA?.trim() || join(home, 'AppData', 'Roaming');
}

/** Linux 以及其他 Unix：XDG_CONFIG_HOME，否则 ~/.config。 */
export function xdgConfigRoot(env: NodeJS.ProcessEnv, home: string): string {
  const xdg = env.XDG_CONFIG_HOME?.trim();
  return xdg ? resolve(expandDesktopPath(xdg, env, home)) : join(home, '.config');
}

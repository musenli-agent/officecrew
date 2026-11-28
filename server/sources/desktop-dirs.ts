// TRAE CN 和豆包工作的数据目录探测：按平台给出候选路径，环境变量可覆盖。
// 之前的写法把 macOS 的 ~/Library/Application Support 写死在 index.ts，换到 Linux 或 Windows
// 就静默失效（existsSync 为 false，数据源不注册）。这里集中处理三平台的常见布局。
//
// 探测顺序：环境变量覆盖 > 平台候选（含 XDG_CONFIG_HOME）。调用方用 firstExisting 取第一个
// 真实存在的目录；没有命中就返回 undefined，不注册数据源——和之前的行为一致。
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export type DesktopPlatform = 'darwin' | 'linux' | 'win32' | (string & {});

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

/** 应用配置根目录：macOS 的 Application Support、Linux 的 XDG_CONFIG_HOME、Windows 的 APPDATA。 */
export function configRoot(platform: DesktopPlatform, env: NodeJS.ProcessEnv, home: string): string {
  if (platform === 'darwin') return join(home, 'Library', 'Application Support');
  if (platform === 'win32') return env.APPDATA?.trim() || join(home, 'AppData', 'Roaming');
  const xdg = env.XDG_CONFIG_HOME?.trim();
  return xdg ? resolve(expandDesktopPath(xdg, env, home)) : join(home, '.config');
}

/** 命令行覆盖（逗号分隔，取第一段）或候选列表；覆盖优先。 */
function candidates(override: string | undefined, defaults: string[], env: NodeJS.ProcessEnv, home: string): string[] {
  const raw = override?.trim();
  if (raw) return [expandDesktopPath(raw, env, home)];
  return defaults.map((p) => expandDesktopPath(p, env, home));
}

/** 取第一个实际存在的目录，否则 undefined。 */
export function firstExisting(paths: readonly string[]): string | undefined {
  return paths.find((p) => existsSync(p));
}

export interface DesktopDirs {
  trae: string | undefined;
  traeWorkspaces: string | undefined;
  traeEvents: string;
  doubao: string | undefined;
}

/**
 * TRAE CN 与豆包工作在本机的数据目录。
 *
 * - TRAE 的主目录（~/.trae-cn）跨平台一致，但工作区元数据（workspaceStorage）按应用配置根目录走；
 * - 豆包（Chromium 系）的数据目录按应用配置根目录走，profile 位于其下的 Default / Profile N。
 *
 * 环境变量（在 project cwd 之外指定路径，便于自定义安装或多机同步）：
 *   OFFICECREW_TRAE_DIR           TRAE 主目录（默认 ~/.trae-cn）
 *   OFFICECREW_TRAE_WORKSPACES    workspaceStorage（默认各平台应用配置下的 Trae CN/User/workspaceStorage）
 *   OFFICECREW_DOUBAO_DIR         豆包工作数据目录（默认各平台应用配置下的 DoubaoWork）
 */
export function discoverDesktopDirs(
  env: NodeJS.ProcessEnv = process.env,
  platform: DesktopPlatform = process.platform,
  home: string = env.HOME || env.USERPROFILE || homedir(),
  cwd: string = process.cwd(),
): DesktopDirs {
  const root = configRoot(platform, env, home);
  const trae = firstExisting(candidates(env.OFFICECREW_TRAE_DIR, [join(home, '.trae-cn')], env, home));
  const traeWorkspaces = firstExisting(candidates(
    env.OFFICECREW_TRAE_WORKSPACES,
    [join(root, 'Trae CN', 'User', 'workspaceStorage'), join(root, 'Trae', 'User', 'workspaceStorage')],
    env,
    home,
  ));
  const doubao = firstExisting(candidates(
    env.OFFICECREW_DOUBAO_DIR,
    [join(root, 'DoubaoWork'), join(root, 'doubao', 'DoubaoWork')],
    env,
    home,
  ));
  return { trae, traeWorkspaces, traeEvents: join(cwd, '.trae', 'office-events'), doubao };
}

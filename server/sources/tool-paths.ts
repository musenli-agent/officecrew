// 各 AI 工具数据目录：自动发现 + 环境变量 + ~/.officecrew/paths.json。
//
// 优先级：环境变量 > paths.json > 主目录下一层的常见文件夹。不扫整盘，也不申请额外权限。
// 设置页 PUT /api/paths 写的就是这份文件；Docker / 脚本仍可用 OFFICECREW_* 覆盖。
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileAtomicSync } from '../fs-write';
import { expandDesktopPath } from '../host/paths';
import { discoverClaudeDirs } from '../accounts/detect';
import { discoverCodexDirs } from './codex/accounts';
import { discoverCursorDir } from './cursor-source';
import { discoverDesktopDirs, firstExisting, type DesktopPlatform } from './desktop-dirs';

export const PATHS_FILE = 'paths.json';

export interface ToolPathFile {
  claudeDirs?: string[];
  codexDirs?: string[];
  workbuddyDir?: string;
  traeDir?: string;
  traeWorkspaces?: string;
  traeEvents?: string;
  doubaoDir?: string;
  deepseekDir?: string;
  cursorDir?: string;
}

const LIST_KEYS = ['claudeDirs', 'codexDirs'] as const;
const STRING_KEYS = ['workbuddyDir', 'traeDir', 'traeWorkspaces', 'traeEvents', 'doubaoDir', 'deepseekDir', 'cursorDir'] as const;

const ENV_FOR: Record<keyof ToolPathFile, string> = {
  claudeDirs: 'OFFICECREW_CLAUDE_DIRS',
  codexDirs: 'OFFICECREW_CODEX_DIRS',
  workbuddyDir: 'OFFICECREW_WORKBUDDY_DIR',
  traeDir: 'OFFICECREW_TRAE_DIR',
  traeWorkspaces: 'OFFICECREW_TRAE_WORKSPACES',
  traeEvents: 'OFFICECREW_TRAE_EVENTS',
  doubaoDir: 'OFFICECREW_DOUBAO_DIR',
  deepseekDir: 'OFFICECREW_DEEPSEEK_DIR',
  cursorDir: 'OFFICECREW_CURSOR_DIR',
};

export function pathsFile(dataDir: string): string {
  return join(dataDir, PATHS_FILE);
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function strList(v: unknown): string[] | undefined {
  if (typeof v === 'string') {
    const list = v.split(',').map((s) => s.trim()).filter(Boolean);
    return list.length ? list : undefined;
  }
  if (!Array.isArray(v)) return undefined;
  const list = v.map((x) => str(x)).filter((x): x is string => !!x);
  return list.length ? list : undefined;
}

/** 把 JSON / 设置页提交的对象收成可写入的覆盖项；空值表示回到自动发现。 */
export function parseToolPathFile(raw: unknown): ToolPathFile {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const o = raw as Record<string, unknown>;
  const file: ToolPathFile = {};
  const claude = strList(o.claudeDirs);
  const codex = strList(o.codexDirs);
  if (claude) file.claudeDirs = claude;
  if (codex) file.codexDirs = codex;
  for (const key of STRING_KEYS) {
    const v = str(o[key]);
    if (v) file[key] = v;
  }
  return file;
}

export function readToolPathFile(dataDir: string): ToolPathFile {
  try {
    return parseToolPathFile(JSON.parse(readFileSync(pathsFile(dataDir), 'utf8')));
  } catch {
    return {};
  }
}

export function writeToolPathFile(dataDir: string, file: ToolPathFile): void {
  writeFileAtomicSync(pathsFile(dataDir), `${JSON.stringify(parseToolPathFile(file), null, 2)}\n`);
}

/** 仅在对应环境变量未设置时，把 paths.json 填进一份 env 副本。 */
export function applyToolPathFile(env: NodeJS.ProcessEnv, file: ToolPathFile): NodeJS.ProcessEnv {
  const next = { ...env };
  const setIfFree = (key: keyof ToolPathFile, value: string | undefined) => {
    if (!value) return;
    const name = ENV_FOR[key];
    if (next[name]?.trim()) return;
    next[name] = value;
  };
  setIfFree('claudeDirs', file.claudeDirs?.join(','));
  setIfFree('codexDirs', file.codexDirs?.join(','));
  for (const key of STRING_KEYS) setIfFree(key, file[key]);
  return next;
}

/** WorkBuddy 数据根：要有 projects/ 才注册。OFFICECREW_WORKBUDDY_DIR 或 paths.json 可改默认 ~/.workbuddy。 */
export function discoverWorkbuddyDir(
  env: NodeJS.ProcessEnv = process.env,
  home: string = env.HOME || env.USERPROFILE || '',
): string | undefined {
  const raw = env.OFFICECREW_WORKBUDDY_DIR?.trim();
  const root = raw ? expandDesktopPath(raw, env, home) : join(home, '.workbuddy');
  return existsSync(join(root, 'projects')) ? root : undefined;
}

/** DeepSeek Harness 数据根：要有 sessions/ 才注册。OFFICECREW_DEEPSEEK_DIR > DSH_HOME > ~/.dsh。 */
export function discoverDeepseekDir(
  env: NodeJS.ProcessEnv = process.env,
  home: string = env.HOME || env.USERPROFILE || '',
): string | undefined {
  const raw = env.OFFICECREW_DEEPSEEK_DIR?.trim() || env.DSH_HOME?.trim();
  const root = raw ? expandDesktopPath(raw, env, home) : join(home, '.dsh');
  return existsSync(join(root, 'sessions')) ? root : undefined;
}

export interface ToolPathStatus {
  file: ToolPathFile;
  resolved: {
    claudeDirs: string[];
    codexDirs: string[];
    workbuddyDir?: string;
    traeDir?: string;
    traeWorkspaces?: string;
    traeEvents: string;
    doubaoDir?: string;
    deepseekDir?: string;
    cursorDir?: string;
  };
  exists: {
    claudeDirs: boolean[];
    codexDirs: boolean[];
    workbuddyDir: boolean;
    traeDir: boolean;
    traeWorkspaces: boolean;
    traeEvents: boolean;
    doubaoDir: boolean;
    deepseekDir: boolean;
    cursorDir: boolean;
  };
  envLocked: Record<keyof ToolPathFile, boolean>;
}

export function inspectToolPaths(opts: {
  env?: NodeJS.ProcessEnv;
  home: string;
  dataDir: string;
  platform?: DesktopPlatform;
  cwd?: string;
}): ToolPathStatus {
  const env = opts.env ?? process.env;
  const file = readToolPathFile(opts.dataDir);
  const merged = applyToolPathFile(env, file);
  const claudeDirs = discoverClaudeDirs(merged, opts.home);
  const codexDirs = discoverCodexDirs(merged, opts.home);
  const desktop = discoverDesktopDirs(merged, opts.platform, opts.home, opts.cwd, opts.dataDir);
  const workbuddyDir = discoverWorkbuddyDir(merged, opts.home);
  const deepseekDir = discoverDeepseekDir(merged, opts.home);
  const cursorDir = discoverCursorDir(merged, opts.home);
  const envLocked = {} as ToolPathStatus['envLocked'];
  for (const key of [...LIST_KEYS, ...STRING_KEYS]) {
    envLocked[key] = !!env[ENV_FOR[key]]?.trim();
  }
  return {
    file,
    resolved: {
      claudeDirs,
      codexDirs,
      workbuddyDir,
      traeDir: desktop.trae,
      traeWorkspaces: desktop.traeWorkspaces,
      traeEvents: desktop.traeEvents,
      doubaoDir: desktop.doubao,
      deepseekDir,
      cursorDir,
    },
    exists: {
      claudeDirs: claudeDirs.map((p) => existsSync(p)),
      codexDirs: codexDirs.map((p) => existsSync(p)),
      workbuddyDir: !!workbuddyDir,
      traeDir: !!desktop.trae,
      traeWorkspaces: !!desktop.traeWorkspaces,
      traeEvents: existsSync(desktop.traeEvents),
      doubaoDir: !!desktop.doubao,
      deepseekDir: !!deepseekDir,
      cursorDir: !!cursorDir,
    },
    envLocked,
  };
}

export { ENV_FOR };

// “新建 agent”中建议的文件夹：你最近工作过的项目，点一下就能选择，而不用
// 记路径。它们来自会话历史（所有账号和工具的 transcript 的 `cwd`）以及办公室的
// 房间。agent 的 worktree（<project>/.claude/worktrees/<name>）算作该项目；临时文件夹
// （以及 Claude 应用的 scratch-workspaces）被排除在外。纯 Node：只做合并和排序（读取 transcript 的是
// sources/history.ts）。
import { isAbsolutePath, slash } from '../path-key';

export interface SpawnFolder {
  /** Claude 应用所在电脑上的绝对路径。 */
  path: string;
  /** 短名称（路径的最后一段）。 */
  name: string;
  /** 最近活动时间（epoch ms；0 = 只有房间，没有时间）。 */
  lastAt: number;
  /** 此文件夹中最近的会话数。 */
  sessions: number;
}

export const FOLDERS_LIMIT = 15;

const TEMP = /^(\/private)?\/(tmp|var\/folders|var\/tmp)(\/|$)|^\/[^/]+\/AppData\/Local\/Temp(\/|$)/i;
/** Claude 桌面应用为没有项目的会话创建的临时文件夹。 */
const SCRATCH = /\/Application Support\/Claude\/scratch-workspaces\//;
const WORKTREE = /^(.*?)\/\.(claude|codex)\/worktrees\/[^/]+(\/.*)?$/;

/** 会话路径对应的项目文件夹（worktree 归为项目；临时或相对路径 = undefined）。 */
export function projectFolder(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const p = slash(raw.trim()).replace(/\/+$/, '');
  if (!p || !isAbsolutePath(p) || TEMP.test(p) || SCRATCH.test(p)) return undefined;
  const wt = WORKTREE.exec(p);
  return wt ? wt[1] || undefined : p;
}

/** 把会话和房间合并为唯一文件夹，按活动从新到旧排序。 */
export function recentFolders(
  sessions: ReadonlyArray<{ project?: string; lastAt: number }>,
  rooms: ReadonlyArray<{ path?: string; lastAt?: number }>,
  limit = FOLDERS_LIMIT,
): SpawnFolder[] {
  const byPath = new Map<string, SpawnFolder>();
  const add = (raw: string | undefined, lastAt: number, session: boolean) => {
    const path = projectFolder(raw);
    if (!path) return;
    const cur = byPath.get(path);
    if (cur) {
      cur.lastAt = Math.max(cur.lastAt, lastAt);
      if (session) cur.sessions++;
    } else byPath.set(path, { path, name: path.split(/[\\/]/).pop() || path, lastAt, sessions: session ? 1 : 0 });
  };
  for (const s of sessions) add(s.project, s.lastAt, true);
  for (const r of rooms) add(r.path, r.lastAt ?? 0, false);
  return [...byPath.values()].sort((a, b) => b.lastAt - a.lastAt || a.path.localeCompare(b.path)).slice(0, limit);
}

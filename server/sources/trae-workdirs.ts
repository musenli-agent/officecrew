// 回合快照（trae-turns.ts）说明会话存在，但不说它在哪个文件夹工作：没有 `cwd` 的会话
// 就没有房间。TRAE 把每条执行的命令写入 `<ai-agent>/command-execution/<id>/execution.json`，其中带
// `ownerHash`（会话 id 的 sha256）和 `cwd`：会话在最近窗口内执行命令最多的文件夹就是它的
// 房间。不存在的文件夹和 TRAE 自身的数据文件夹被排除（它们不是项目）。
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, readdir, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { insideDir } from '../path-key';

interface FolderCount {
  count: number;
  at: number;
}

/** 在 TRAE 的数据目录（`ModularData/ai-agent`）内，`cwd` 属于内部命令，而不是某个项目。 */
function inside(root: string, path: string): boolean {
  return insideDir(path, root);
}

/**
 * 会话 id -> 它工作过的文件夹。`ignore` = TRAE 数据根（内部命令在那里运行）；
 * `cutoff` = 最近窗口，单位 ms（与回合的窗口相同）。
 */
export async function recentTraeWorkdirs(
  root: string,
  sessions: Iterable<string>,
  cutoff: number,
  ignore: string,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const wanted = new Map<string, string>();
  for (const session of sessions) wanted.set(createHash('sha256').update(session).digest('hex'), session);
  if (!wanted.size) return out;

  const counts = new Map<string, Map<string, FolderCount>>();
  for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory()) continue;
    const file = join(root, entry.name, 'execution.json');
    const info = await stat(file).catch(() => undefined);
    if (!info?.isFile() || info.size > 64 * 1024 || info.mtimeMs < cutoff) continue;
    let row: { ownerHash?: unknown; cwd?: unknown };
    try {
      row = JSON.parse(await readFile(file, 'utf8'));
    } catch {
      continue;
    }
    const session = typeof row.ownerHash === 'string' ? wanted.get(row.ownerHash) : undefined;
    const cwd = typeof row.cwd === 'string' ? row.cwd : '';
    if (!session || !isAbsolute(cwd) || inside(ignore, cwd) || !existsSync(cwd)) continue;
    let byFolder = counts.get(session);
    if (!byFolder) counts.set(session, (byFolder = new Map()));
    const prev = byFolder.get(cwd);
    if (prev) {
      prev.count++;
      prev.at = Math.max(prev.at, info.mtimeMs);
    } else byFolder.set(cwd, { count: 1, at: info.mtimeMs });
  }

  for (const [session, byFolder] of counts) {
    let best: string | undefined;
    let bestCount = 0;
    let bestAt = 0;
    for (const [cwd, c] of byFolder) {
      // 命令多的胜出；平局归最后使用过的文件夹。
      if (c.count > bestCount || (c.count === bestCount && c.at > bestAt)) {
        best = cwd;
        bestCount = c.count;
        bestAt = c.at;
      }
    }
    if (best) out.set(session, best);
  }
  return out;
}

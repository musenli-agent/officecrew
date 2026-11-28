import { readdir, lstat } from 'node:fs/promises';
import { join } from 'node:path';

export interface TraeTurn {
  updatedAt: number;
  status: 'idle' | 'working';
}

/** 目录名用于标识会话；宽松的 tag 名用于标识轮次边界。
 * 只读取文件元数据。Git 对象里可能包含用户文件，这里用不到。
 */
export async function recentTraeTurns(root: string, cutoff: number) {
  const sessions = new Map<string, TraeTurn>();
  const dirs = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const dir of dirs) {
    if (!dir.isDirectory() || !/^[a-f\d]{24}$/i.test(dir.name)) continue;
    const tags = join(root, dir.name, 'v2', '.git', 'refs', 'tags');
    const entries = await readdir(tags, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const match = /^(before|after)-chat-turn-[a-f\d]+$/i.exec(entry.name);
      if (!entry.isFile() || !match) continue;
      const stat = await lstat(join(tags, entry.name)).catch(() => undefined);
      if (!stat?.isFile() || stat.mtimeMs < cutoff) continue;
      const status = match[1] === 'after' ? 'idle' : 'working';
      const prev = sessions.get(dir.name);
      if (!prev || stat.mtimeMs > prev.updatedAt || (stat.mtimeMs === prev.updatedAt && status === 'idle')) {
        sessions.set(dir.name, { updatedAt: stat.mtimeMs, status });
      }
    }
  }
  return sessions;
}

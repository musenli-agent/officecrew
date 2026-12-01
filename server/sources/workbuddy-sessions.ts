// WorkBuddy 只在数据库里标记已删除的对话（`sessions.deleted_at`）：transcript 仍留在磁盘上，
// 看起来像打开的会话（agent“在休息”），直到 30 分钟的 transcript 窗口过期。
// 数据库缺失、没有 `node:sqlite` 或无法读取 = 空集合：来源回到之前的行为。
import { dirname, join } from 'node:path';
import { pathKey } from '../path-key';

export async function deletedWorkBuddySessions(dbPath: string): Promise<Set<string>> {
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const rows = db.prepare('SELECT id FROM sessions WHERE deleted_at > 0').all();
      const out = new Set<string>();
      for (const row of rows) if (typeof row.id === 'string') out.add(row.id);
      return out;
    } finally {
      db.close();
    }
  } catch {
    return new Set();
  }
}

/** 可比较的路径：统一分隔符并去掉末尾斜杠（transcript 的 `cwd` 和数据库并不总是一致）。 */
function key(path: string): string {
  return pathKey(path);
}

/**
 * WorkBuddy 让每个对话在自己的目录（`~/WorkBuddy/spaces/2026_11_29_00-15-19`）中运行，但用户看到
 * 的名字在 `spaces` 表中。这里输出“对话目录 -> 房间”的映射：空间存在时用它的主目录
 * （那才是真正的项目）；不存在时用空间目录加上它的名字。
 * 数据库缺失、没有 `node:sqlite` 或无法读取 = 空映射（房间仍然是原始路径）。
 */
export async function workBuddySpaceRooms(dbPath: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const rows = db.prepare('SELECT name, primary_folder_path, create_folder_path FROM spaces WHERE deleted_at IS NULL OR deleted_at <= 0').all();
      for (const row of rows) {
        const folder = typeof row.create_folder_path === 'string' ? row.create_folder_path.trim() : '';
        const primary = typeof row.primary_folder_path === 'string' ? row.primary_folder_path.trim() : '';
        const name = typeof row.name === 'string' ? row.name.trim() : '';
        if (!folder && !primary) continue;
        const room = primary || (name && folder ? join(dirname(folder), name) : folder);
        if (!room) continue;
        if (folder) out.set(key(folder), room);
        if (primary) out.set(key(primary), room);
      }
    } finally {
      db.close();
    }
  } catch {
    // 没有数据库/`node:sqlite`：每个对话都保留原始路径。
  }
  return out;
}

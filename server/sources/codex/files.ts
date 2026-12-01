// 来源会读取的 Codex 目录（CODEX_HOME）中的文件：rollout（sessions/AAAA/MM/DD/ 和
// archived_sessions/）以及已加载 thread 的锁（thread-writer-locks/<thread>.lock）。只读：不创建
// 任何东西，锁只按**存在**判断（用 flock 打开会占住锁并破坏 Codex）。
// auth.json、config.toml、history.jsonl、shell_snapshots/、logs 和各 SQLite 永不打开。
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createCodexState, metaFromLine, parseRolloutLine, type RolloutMeta } from './rollout';

/** rollout-<AAAA-MM-DDThh-mm-ss>-<thread>[_<rollout>].jsonl[.zst]（`_<rollout>` 来自被回退的 thread）。 */
const ROLLOUT_FILE = /^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:_[0-9a-f-]{36})?\.jsonl(\.zst)?$/i;
const LOCK_FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.lock$/i;

export const SESSIONS_DIR = 'sessions';
export const ARCHIVED_DIR = 'archived_sessions';
export const LOCKS_DIR = 'thread-writer-locks';

/** 从文件名得到 thread 和压缩信息；undefined = 不是 rollout。 */
export function parseRolloutName(name: string): { threadId: string; compressed: boolean } | undefined {
  const m = ROLLOUT_FILE.exec(name);
  return m ? { threadId: m[1].toLowerCase(), compressed: !!m[2] } : undefined;
}

function listDir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/**
 * 带 rollout 的目录：sessions/AAAA/MM/DD 的各天（从新到旧：目录就是对话的**创建**日期）
 * 以及最后的 archived_sessions/。
 */
export function rolloutDirs(home: string): string[] {
  const out: string[] = [];
  const desc = (names: string[], re: RegExp) => names.filter((n) => re.test(n)).sort((a, b) => b.localeCompare(a));
  const sessions = join(home, SESSIONS_DIR);
  for (const y of desc(listDir(sessions), /^\d{4}$/)) {
    for (const m of desc(listDir(join(sessions, y)), /^\d{2}$/)) {
      for (const d of desc(listDir(join(sessions, y, m)), /^\d{2}$/)) out.push(join(sessions, y, m, d));
    }
  }
  out.push(join(home, ARCHIVED_DIR));
  return out;
}

export interface LockInfo {
  threadId: string;
  /** 锁的创建时间（Codex 从不写它：mtime 就是它被创建的时刻）。 */
  createdAt: number;
}

/**
 * 当前已加载 thread 的锁；null = 目录不存在（Codex 版本没有锁，或 Docker 中未挂载）。`.coordination.lock`
 * 及其他任何文件都不纳入。
 */
export function readLocks(home: string): Map<string, LockInfo> | null {
  const dir = join(home, LOCKS_DIR);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return null;
  }
  const out = new Map<string, LockInfo>();
  for (const name of names) {
    const m = LOCK_FILE.exec(name);
    if (!m) continue;
    try {
      const st = statSync(join(dir, name));
      const born = st.birthtimeMs > 0 ? Math.min(st.birthtimeMs, st.mtimeMs) : st.mtimeMs;
      out.set(m[1].toLowerCase(), { threadId: m[1].toLowerCase(), createdAt: born });
    } catch {
      // 在列表和 stat 之间消失了
    }
  }
  return out;
}

interface Found {
  path: string;
  mtimeMs: number;
}

/**
 * 每个 thread 的 rollout 在哪里（按文件名中的 id 查找），带缓存。恢复的 thread 仍留在旧文件
 * 中（目录是创建时的那个），所以查找会扫描各日期目录；被回退的 thread 有多个文件，以最后
 * 修改的为准。最近几天的目录每 2 秒复查一次，完整扫描最多每 30 秒一次。
 */
export class RolloutIndex {
  private paths = new Map<string, Found>();
  /** 只有压缩后的 rollout（.jsonl.zst）的 thread：暂时还读不了。 */
  private compressedOnly = new Set<string>();
  private lastRecentScan = -Infinity;
  private lastFullScan = -Infinity;

  constructor(
    readonly home: string,
    private readonly now: () => number = Date.now,
  ) {}

  /** 该 thread 的 rollout 路径（未压缩）；undefined = 还不存在（或没找到）。 */
  find(threadId: string): string | undefined {
    const id = threadId.toLowerCase();
    const hit = this.paths.get(id);
    if (hit && !existsSync(hit.path)) this.paths.delete(id);
    const now = this.now();
    if (now - this.lastRecentScan >= 2_000) {
      this.lastRecentScan = now;
      this.scan(rolloutDirs(this.home).slice(0, 2));
    }
    if (now - this.lastFullScan >= 30_000) this.scanAll();
    return this.paths.get(id)?.path;
  }

  /** 该 thread 只有压缩后的 rollout（.zst）。 */
  isCompressedOnly(threadId: string): boolean {
    return this.compressedOnly.has(threadId.toLowerCase()) && !this.paths.has(threadId.toLowerCase());
  }

  /** 告知 rollout 在哪里（例如某个 hook 的 `transcript_path`，已校验）。 */
  hint(threadId: string, path: string): void {
    try {
      this.paths.set(threadId.toLowerCase(), { path, mtimeMs: statSync(path).mtimeMs });
    } catch {
      // 还不存在
    }
  }

  /** 完整扫描（不做 stat，除非要为一个有多个文件的 thread 打破平局）。 */
  scanAll(): void {
    this.lastFullScan = this.lastRecentScan = this.now();
    this.scan(rolloutDirs(this.home));
  }

  private scan(dirs: string[]): void {
    for (const dir of dirs) {
      for (const name of listDir(dir)) {
        const r = parseRolloutName(name);
        if (!r) continue;
        if (r.compressed) {
          this.compressedOnly.add(r.threadId);
          continue;
        }
        const path = join(dir, name);
        const prev = this.paths.get(r.threadId);
        if (prev?.path === path) continue;
        let mtimeMs = 0;
        try {
          mtimeMs = statSync(path).mtimeMs;
        } catch {
          continue;
        }
        if (prev) {
          try {
            prev.mtimeMs = statSync(prev.path).mtimeMs;
          } catch {
            prev.mtimeMs = -Infinity;
          }
        }
        if (!prev || mtimeMs >= prev.mtimeMs) this.paths.set(r.threadId, { path, mtimeMs });
      }
    }
  }

  /**
   * 最近 `maxAgeMs` 内修改过的 rollout（逐个 stat）：无锁模式下的存在性。顺便更新
   * 路径缓存。
   */
  recentlyModified(maxAgeMs: number): Array<{ threadId: string; path: string; mtimeMs: number }> {
    const now = this.now();
    const out = new Map<string, { threadId: string; path: string; mtimeMs: number }>();
    for (const dir of rolloutDirs(this.home)) {
      for (const name of listDir(dir)) {
        const r = parseRolloutName(name);
        if (!r || r.compressed) continue;
        const path = join(dir, name);
        let mtimeMs: number;
        try {
          mtimeMs = statSync(path).mtimeMs;
        } catch {
          continue;
        }
        const prev = this.paths.get(r.threadId);
        if (!prev || mtimeMs >= prev.mtimeMs) this.paths.set(r.threadId, { path, mtimeMs });
        if (now - mtimeMs > maxAgeMs) continue;
        const cur = out.get(r.threadId);
        if (!cur || mtimeMs > cur.mtimeMs) out.set(r.threadId, { threadId: r.threadId, path, mtimeMs });
      }
    }
    this.lastFullScan = this.lastRecentScan = now;
    return [...out.values()];
  }
}

// ------------------------------------------------------------------ rollout 开头

/** 为定位第 1 行末尾最多往回读多少（session_meta 带着基础指令：几十 KB）。 */
export const META_MAX_BYTES = 4 * 1024 * 1024;
/** session_meta 之后为找第一条指令（标题）而读取的一段。 */
export const HEAD_SCAN_BYTES = 256 * 1024;

export interface RolloutHead {
  meta?: RolloutMeta;
  /** 第一条指令（已遮掩并截断）。 */
  title?: string;
  firstAt?: number;
}

/** 从 `start` 读取 `length` 字节（同步）。 */
function readRange(fd: number, start: number, length: number): Buffer {
  const buf = Buffer.alloc(Math.max(0, length));
  const n = length > 0 ? readSync(fd, buf, 0, length, start) : 0;
  return buf.subarray(0, n);
}

/**
 * rollout 的开头：session_meta（第 1 行）和第一条指令。打开长会话时读取的末尾窗口
 * 里两者都没有。
 */
export function readRolloutHead(path: string): RolloutHead {
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch {
    return {};
  }
  try {
    const chunks: Buffer[] = [];
    let pos = 0;
    let nl = -1;
    while (pos < META_MAX_BYTES) {
      const chunk = readRange(fd, pos, 64 * 1024);
      if (!chunk.length) break;
      const i = chunk.indexOf(0x0a);
      if (i !== -1) {
        chunks.push(chunk.subarray(0, i));
        nl = pos + i;
        break;
      }
      chunks.push(chunk);
      pos += chunk.length;
    }
    const first = Buffer.concat(chunks).toString('utf8');
    const head: RolloutHead = {};
    const meta = metaFromLine(first);
    if (meta) {
      head.meta = meta;
      if (meta.startedAt !== undefined) head.firstAt = meta.startedAt;
    }
    if (nl < 0) return head;
    const rest = readRange(fd, nl + 1, HEAD_SCAN_BYTES).toString('utf8').split('\n');
    rest.pop(); // 最后一行可能已被截断
    const state = createCodexState(meta);
    const ctx = { idPrefix: '', now: 0, activities: false };
    for (const line of rest) {
      if (!line.trim()) continue;
      parseRolloutLine(state, line, ctx);
      if (state.title !== undefined) break;
    }
    if (state.title) head.title = state.title;
    if (head.firstAt === undefined && state.firstAt !== undefined) head.firstAt = state.firstAt;
    return head;
  } catch {
    return {};
  } finally {
    closeSync(fd);
  }
}

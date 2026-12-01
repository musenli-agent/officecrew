// Codex 的终端历史（HistoryProvider 'codex'，见 sources/source.ts）：每个 Codex 账号最近的
// 对话（打开或已结束），从 sessions/AAAA/MM/DD/ 和 archived_sessions/ 中最近 7 天内修改过的
// rollout 列出。每个文件只读开头（session_meta：项目；以及第一条指令：标题）和末尾（最后一条
// 活动），并在 mtime 和大小不变期间缓存。
// 子 agent 和内部 thread（guardian、审查……）与 Claude Code 的子 agent 一样不纳入。
import { readdirSync, realpathSync, statSync } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import type { RecentSession } from '../../../shared/types';
import { errMsg, log } from '../../log';
import { HISTORY_LIMIT, HISTORY_MAX_AGE_MS } from '../history';
import type { HistoryRange } from '../history-range';
import type { HistoryProvider, HistoryResolveResult } from '../source';
import { encodeCwd } from '../watcher';
import { parseRolloutName, rolloutDirs } from './files';
import { createCodexState, isThreadId, metaFromLine, parseRolloutLine, type RolloutMeta } from './rollout';
import { createCodexTerminalParser } from './terminal';
import { tr } from '../../../shared/i18n';

/** 每个 rollout 读取的开头（session_meta 一般能装下；否则继续多读，直到 META_MAX）。 */
const HEAD_BYTES = 64 * 1024;
const META_MAX = 1024 * 1024;
/** session_meta 之后用于查找第一条指令的一段。 */
const PROMPT_BYTES = 128 * 1024;
const TAIL_BYTES = 64 * 1024;
const READ_CONCURRENCY = 8;

export interface CodexHistoryAccount {
  id: string;
  /** 本进程读取的 Codex 目录（在 Docker 中是挂载的）。 */
  dir: string;
}

export interface CodexHistoryOptions {
  accounts: () => readonly CodexHistoryAccount[];
  /** 会话的主 agent（如果它仍在办公室中打开）。 */
  openAgentOf: (account: string, sessionId: string) => string | undefined;
  now?: () => number;
  maxAgeMs?: number;
  limit?: number;
}

/** rollout 的开头和结尾关于这段对话所说的一切。 */
export interface RolloutSummary {
  meta?: RolloutMeta;
  title?: string;
  firstAt?: number;
  lastAt?: number;
}

interface Candidate {
  account: string;
  threadId: string;
  path: string;
  dir: string;
  mtimeMs: number;
  size: number;
}

export class CodexHistory implements HistoryProvider {
  readonly provider = 'codex' as const;
  private cache = new Map<string, { mtimeMs: number; size: number; summary: RolloutSummary }>();
  private readonly now: () => number;
  private readonly maxAgeMs: number;
  private readonly limit: number;

  constructor(private readonly opts: CodexHistoryOptions) {
    this.now = opts.now ?? Date.now;
    this.maxAgeMs = opts.maxAgeMs ?? HISTORY_MAX_AGE_MS;
    this.limit = opts.limit ?? HISTORY_LIMIT;
  }

  hasAccount(account: string): boolean {
    return this.opts.accounts().some((a) => a.id === account);
  }

  async list(range?: HistoryRange): Promise<RecentSession[]> {
    const now = this.now();
    const window = range ?? { since: now - this.maxAgeMs, until: now + 24 * 3600_000, days: 7 };
    const all: Candidate[] = [];
    for (const acc of this.opts.accounts()) all.push(...(await this.candidates(acc, window.since, window.until)));
    all.sort((a, b) => b.mtimeMs - a.mtimeMs);
    const picked = all.slice(0, this.limit);
    const summaries = await mapLimit(picked, READ_CONCURRENCY, (c) => this.summaryOf(c));
    const keep = new Set(picked.map((c) => c.path));
    for (const path of this.cache.keys()) if (!keep.has(path)) this.cache.delete(path);

    const out: RecentSession[] = [];
    picked.forEach((c, i) => {
      const s = summaries[i];
      // 子 agent 和内部 thread 不是你自己的对话。
      if (s.meta?.internal || s.meta?.parentThreadId) return;
      const agentId = this.opts.openAgentOf(c.account, c.threadId);
      if (!agentId && s.firstAt === undefined && s.lastAt === undefined) return;
      const cwd = s.meta?.cwd;
      const r: RecentSession = {
        account: c.account,
        provider: 'codex',
        sessionId: c.threadId,
        projectDir: cwd ? encodeCwd(cwd) : relative(c.dir, join(c.path, '..')) || 'sessions',
        lastAt: s.lastAt ?? c.mtimeMs,
        size: c.size,
        open: !!agentId,
      };
      if (cwd) r.project = cwd;
      if (s.title) r.title = s.title;
      if (s.firstAt !== undefined) r.firstAt = s.firstAt;
      if (agentId) r.agentId = agentId;
      out.push(r);
    });
    return out.sort((a, b) => b.lastAt - a.lastAt);
  }

  /**
   * 账号中 thread `sessionId` 的 rollout，已校验：账号已知、id 是 UUID 格式、文件（解析链接后）
   * 位于账号目录内。只有压缩后的 rollout（.jsonl.zst）还读不了：404。
   */
  resolve(account: string, sessionId: string): HistoryResolveResult {
    if (!isThreadId(sessionId)) return { status: 400, error: tr('会话 ID 无效') };
    const acc = this.opts.accounts().find((a) => a.id === account);
    if (!acc) return { status: 404, error: tr('未知账号｜conta desconhecida') };
    let root: string;
    try {
      root = realpathSync(acc.dir);
    } catch {
      return { status: 404, error: tr('未找到会话') };
    }
    const id = sessionId.toLowerCase();
    let best: { path: string; mtimeMs: number } | undefined;
    let compressed = false;
    for (const dir of rolloutDirs(acc.dir)) {
      let names: string[];
      try {
        names = readdirSync(dir);
      } catch {
        continue;
      }
      for (const name of names) {
        const r = parseRolloutName(name);
        if (!r || r.threadId !== id) continue;
        if (r.compressed) {
          compressed = true;
          continue;
        }
        try {
          const real = realpathSync(join(dir, name));
          // 指向账号目录之外的链接无效。
          if (!real.startsWith(root + sep)) continue;
          const st = statSync(real);
          if (!st.isFile()) continue;
          if (!best || st.mtimeMs > best.mtimeMs) best = { path: real, mtimeMs: st.mtimeMs };
        } catch {
          // 在列表和读取之间消失了
        }
      }
    }
    if (best) return { path: best.path, createParser: createCodexTerminalParser };
    return { status: 404, error: compressed ? tr('会话已由 Codex 压缩（.zst），暂时无法读取') : tr('未找到会话') };
  }

  /** 窗口内修改过的 rollout（每个 thread 一个：最新的那个）。 */
  private async candidates(acc: CodexHistoryAccount, since: number, until: number): Promise<Candidate[]> {
    const byThread = new Map<string, Candidate>();
    for (const dir of rolloutDirs(acc.dir)) {
      let names: string[];
      try {
        names = await readdir(dir);
      } catch {
        continue;
      }
      for (const name of names) {
        const r = parseRolloutName(name);
        if (!r || r.compressed) continue;
        const path = join(dir, name);
        try {
          const st = await stat(path);
          if (!st.isFile() || st.mtimeMs < since || st.mtimeMs > until) continue;
          const prev = byThread.get(r.threadId);
          if (!prev || st.mtimeMs > prev.mtimeMs) byThread.set(r.threadId, { account: acc.id, threadId: r.threadId, path, dir: acc.dir, mtimeMs: st.mtimeMs, size: st.size });
        } catch {
          // 在列表过程中被删除
        }
      }
    }
    return [...byThread.values()];
  }

  private async summaryOf(c: Candidate): Promise<RolloutSummary> {
    const hit = this.cache.get(c.path);
    if (hit && hit.mtimeMs === c.mtimeMs && hit.size === c.size) return hit.summary;
    let summary: RolloutSummary;
    try {
      summary = await readRolloutSummary(c.path, c.size);
    } catch (err) {
      log.warnOnce(`codex-history:${errMsg(err)}`, tr('Codex 历史：无法读取 rollout（{0}）。', [errMsg(err)]));
      summary = {};
    }
    this.cache.set(c.path, { mtimeMs: c.mtimeMs, size: c.size, summary });
    return summary;
  }
}

/** 读取 rollout（大小 `size`）的开头和结尾：session_meta、第一条指令和时间。 */
export async function readRolloutSummary(path: string, size: number): Promise<RolloutSummary> {
  const fh = await open(path, 'r');
  try {
    const read = async (start: number, length: number): Promise<Buffer> => {
      const buf = Buffer.alloc(Math.max(0, Math.min(length, size - start)));
      const { bytesRead } = await fh.read(buf, 0, buf.length, start);
      return buf.subarray(0, bytesRead);
    };
    let head = await read(0, HEAD_BYTES);
    let nl = head.indexOf(0x0a);
    // session_meta 很大（基础指令、工具）：继续多读，直到 META_MAX。
    while (nl === -1 && head.length < Math.min(size, META_MAX)) {
      const more = await read(head.length, HEAD_BYTES * 4);
      if (!more.length) break;
      head = Buffer.concat([head, more]);
      nl = head.indexOf(0x0a);
    }
    const summary: RolloutSummary = {};
    const firstLine = head.toString('utf8', 0, nl === -1 ? head.length : nl);
    const meta = metaFromLine(firstLine);
    if (meta) summary.meta = meta;
    const state = createCodexState(meta);
    const ctx = { idPrefix: '', now: 0, activities: false };
    if (nl !== -1) {
      const after = await read(nl + 1, PROMPT_BYTES);
      const lines = after.toString('utf8').split('\n');
      if (nl + 1 + after.length < size) lines.pop(); // 被截断
      for (const line of lines) {
        if (!line.trim()) continue;
        parseRolloutLine(state, line, ctx);
        if (state.title !== undefined) break;
      }
    }
    const tailStart = Math.max(0, size - TAIL_BYTES);
    const tail = (await read(tailStart, TAIL_BYTES)).toString('utf8').split('\n');
    if (tailStart > 0) tail.shift(); // 被截断
    for (const line of tail) {
      const at = /"timestamp":"([^"]+)"/.exec(line.slice(0, 200))?.[1];
      const ms = at ? Date.parse(at) : NaN;
      if (!Number.isNaN(ms) && (summary.lastAt === undefined || ms > summary.lastAt)) summary.lastAt = ms;
    }
    const first = meta?.startedAt ?? state.firstAt;
    if (first !== undefined) summary.firstAt = first;
    if (summary.lastAt === undefined && state.lastAt !== undefined) summary.lastAt = state.lastAt;
    if (state.title) summary.title = state.title;
    return summary;
  } finally {
    await fh.close();
  }
}

/** 异步 map()，同时最多 `limit` 个任务（保持顺序）。 */
async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

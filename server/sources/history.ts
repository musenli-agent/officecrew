// Claude Code 的终端历史（HistoryProvider 'claude'，见 sources/source.ts）：每个账号最近的会话
// （打开或已结束），从 transcript <config>/projects/<projeto>/<sessionId>.jsonl 列出（在 Docker
// 中，每个账号的 projects/ 目录以只读方式挂载）。每个文件只读开头（项目、第一条活动和第一个
// prompt）和结尾（标题与最后一条活动），绝不读整个文件，并在 mtime 和大小不变期间缓存结果。
// 子 agent（<sessão>/subagents/）不纳入。
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { truncate } from '../../shared/activity';
import type { AgentInfo, RecentSession } from '../../shared/types';
import { errMsg, log } from '../log';
import type { HistoryRange } from './history-range';
import type { HistoryProvider, HistoryResolveResult } from './source';
import { sessionDirOf } from './subagents';
import { createTerminalParser } from './terminal';
import { createTranscriptState, parseLine, titleOf } from './transcript';
import { readCustomTitleFile } from './watcher';
import { tr } from '../../shared/i18n';

/** 列表窗口：transcript 在最近 7 天内修改过的会话。 */
export const HISTORY_DAYS = 7;
export const HISTORY_MAX_AGE_MS = HISTORY_DAYS * 24 * 3600_000;
/** 最多列出的会话数（最新的那些）。 */
export const HISTORY_LIMIT = 150;
/** 读取的文件开头：项目（cwd）、第一条活动和第一个 prompt。 */
export const HEAD_BYTES = 64 * 1024;
/** 读取的文件结尾：Claude Code 每个 turn 都重写标题和最后一个 prompt，所以它们靠近末尾。 */
export const TAIL_BYTES = 64 * 1024;
/** 最后 64 KB 内没有标题（例如文件末尾有巨大的结果）：再在一个更大的片段中找一次。 */
export const TAIL_RETRY_BYTES = 512 * 1024;
/** 同时读取的文件数（列表是异步的：不阻塞办公室的轮询）。 */
const READ_CONCURRENCY = 8;
const TITLE_MAX = 90;

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** 给出会话标题的行（与 transcript.ts 在文件前缀中查找的紧凑格式相同）。 */
const TITLE_MARKERS = ['"type":"custom-title"', '"type":"agent-name"', '"type":"ai-title"', '"type":"last-prompt"'];

/** Claude Code 的会话 id 是 UUID 格式（也是 transcript 的文件名）。 */
export function isSessionId(v: string): boolean {
  return SESSION_ID.test(v);
}

export interface HistoryAccount {
  id: string;
  /** 本进程读取的 config dir（在 Docker 中是挂载进来的路径）。 */
  dir: string;
}

export interface HistoryOptions {
  accounts: () => readonly HistoryAccount[];
  /** 该会话的主 agent（如果它在办公室中仍然打开）。 */
  openAgentOf: (account: string, sessionId: string) => string | undefined;
  now?: () => number;
  maxAgeMs?: number;
  limit?: number;
}

/** transcript 的开头和结尾所说明的会话信息。 */
export interface SessionMeta {
  project?: string;
  title?: string;
  firstAt?: number;
  lastAt?: number;
}

interface Candidate {
  account: string;
  sessionId: string;
  projectDir: string;
  path: string;
  mtimeMs: number;
  size: number;
}

/** resolve() 的结果：transcript 路径（配 Claude Code 的终端 parser）或 HTTP 错误。 */
export type ResolveResult = HistoryResolveResult;

/** 该账号 `sessionId` 会话的主 agent（仍在办公室且未结束）。 */
export function openMainAgent(agents: readonly AgentInfo[], account: string, sessionId: string): string | undefined {
  return agents.find((a) => a.kind === 'main' && a.account === account && a.sessionId === sessionId && a.status !== 'offline')?.id;
}

export class SessionHistory implements HistoryProvider {
  readonly provider = 'claude' as const;
  /** 按路径的元数据，mtime 和大小不变期间有效。 */
  private cache = new Map<string, { mtimeMs: number; size: number; meta: SessionMeta }>();
  private readonly now: () => number;
  private readonly maxAgeMs: number;
  private readonly limit: number;
  /** 自启动以来真正读取过的文件（不走缓存）：仅供测试。 */
  reads = 0;

  constructor(private readonly opts: HistoryOptions) {
    this.now = opts.now ?? Date.now;
    this.maxAgeMs = opts.maxAgeMs ?? HISTORY_MAX_AGE_MS;
    this.limit = opts.limit ?? HISTORY_LIMIT;
  }

  hasAccount(account: string): boolean {
    return this.opts.accounts().some((a) => a.id === account);
  }

  /** 所有账号的最近会话，从最新活动到最旧。 */
  async list(range?: HistoryRange): Promise<RecentSession[]> {
    const now = this.now();
    const window = range ?? { since: now - this.maxAgeMs, until: now + 24 * 3600_000, days: 7 };
    const all: Candidate[] = [];
    for (const acc of this.opts.accounts()) all.push(...(await this.candidates(acc, window.since, window.until)));
    all.sort((a, b) => b.mtimeMs - a.mtimeMs);
    const picked = all.slice(0, this.limit);
    const metas = await mapLimit(picked, READ_CONCURRENCY, (c) => this.metaOf(c));
    // 忘掉已经离开窗口的文件（缓存不会无限增长）。
    const keep = new Set(picked.map((c) => c.path));
    for (const path of this.cache.keys()) if (!keep.has(path)) this.cache.delete(path);

    const out: RecentSession[] = [];
    picked.forEach((c, i) => {
      const meta = metas[i];
      const agentId = this.opts.openAgentOf(c.account, c.sessionId);
      // 没有任何带时间的行（会话开了又关、没有对话）：没有可显示的。
      if (!agentId && meta.firstAt === undefined && meta.lastAt === undefined) return;
      const s: RecentSession = {
        account: c.account,
        sessionId: c.sessionId,
        projectDir: c.projectDir,
        lastAt: meta.lastAt ?? c.mtimeMs,
        size: c.size,
        open: !!agentId,
      };
      if (meta.project) s.project = meta.project;
      if (meta.title) s.title = meta.title;
      if (meta.firstAt !== undefined) s.firstAt = meta.firstAt;
      if (agentId) s.agentId = agentId;
      out.push(s);
    });
    return out.sort((a, b) => b.lastAt - a.lastAt);
  }

  /**
   * 该账号 `sessionId` 会话的 transcript，已校验：账号必须是已知账号之一，id 必须是
   * UUID 格式，且文件（解析链接后）必须位于账号的 projects/ 目录内。
   */
  resolve(account: string, sessionId: string): ResolveResult {
    if (!isSessionId(sessionId)) return { status: 400, error: tr('会话 ID 无效') };
    const acc = this.opts.accounts().find((a) => a.id === account);
    if (!acc) return { status: 404, error: tr('未知账号｜conta desconhecida') };
    const projects = join(acc.dir, 'projects');
    const notFound: ResolveResult = { status: 404, error: tr('未找到会话') };
    let root: string;
    let dirs: string[];
    try {
      root = realpathSync(projects);
      dirs = readdirSync(projects);
    } catch {
      return notFound;
    }
    const name = `${sessionId}.jsonl`;
    for (const d of dirs) {
      const candidate = join(projects, d, name);
      if (!existsSync(candidate)) continue;
      try {
        const real = realpathSync(candidate);
        // projects/ 内指向外部的链接无效。
        if (!real.startsWith(root + sep) || !statSync(real).isFile()) continue;
        return { path: real, createParser: createTerminalParser };
      } catch {
        // 在列表和读取之间消失了
      }
    }
    return notFound;
  }

  /** 窗口内修改过的第一层 transcript（每个会话一个）。 */
  private async candidates(acc: HistoryAccount, since: number, until: number): Promise<Candidate[]> {
    const projects = join(acc.dir, 'projects');
    const out: Candidate[] = [];
    let dirs: string[];
    try {
      dirs = (await readdir(projects, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
    } catch {
      return out; // 账户还没有 projects/（目前）
    }
    for (const projectDir of dirs) {
      let names: string[];
      try {
        names = await readdir(join(projects, projectDir));
      } catch {
        continue;
      }
      for (const name of names) {
        if (!name.endsWith('.jsonl')) continue;
        const sessionId = name.slice(0, -'.jsonl'.length);
        if (!isSessionId(sessionId)) continue;
        const path = join(projects, projectDir, name);
        try {
          const st = await stat(path);
          if (!st.isFile() || st.mtimeMs < since || st.mtimeMs > until) continue;
          out.push({ account: acc.id, sessionId, projectDir, path, mtimeMs: st.mtimeMs, size: st.size });
        } catch {
          // 在列表过程中被删除
        }
      }
    }
    return out;
  }

  private async metaOf(c: Candidate): Promise<SessionMeta> {
    const hit = this.cache.get(c.path);
    if (hit && hit.mtimeMs === c.mtimeMs && hit.size === c.size) return hit.meta;
    let meta: SessionMeta;
    try {
      this.reads++;
      meta = await readSessionMeta(c.path, c.size);
    } catch (err) {
      log.warnOnce(`history:${errMsg(err)}`, tr('会话历史：无法读取会话记录（{0}）。', [errMsg(err)]));
      meta = {};
    }
    this.cache.set(c.path, { mtimeMs: c.mtimeMs, size: c.size, meta });
    return meta;
  }
}

/** 读取 transcript（大小 `size`）的开头和结尾，提取项目、标题和时间。 */
export async function readSessionMeta(path: string, size: number): Promise<SessionMeta> {
  const fh = await open(path, 'r');
  try {
    const read = async (start: number, length: number): Promise<string> => {
      const buf = Buffer.alloc(Math.max(0, length));
      const { bytesRead } = await fh.read(buf, 0, buf.length, start);
      return buf.toString('utf8', 0, bytesRead);
    };
    let head: string[];
    let tail: string[];
    if (size <= HEAD_BYTES + TAIL_BYTES) {
      head = tail = splitLines(await read(0, size), false, false);
    } else {
      // 开头的最后一行和结尾的第一行是被截断的：丢弃它们。
      head = splitLines(await read(0, HEAD_BYTES), false, true);
      tail = splitLines(await read(size - TAIL_BYTES, TAIL_BYTES), true, false);
    }
    const state = createTranscriptState();
    const ctx = { idPrefix: '', now: 0, activities: false };
    for (const line of head) parseLine(state, line, ctx);
    if (tail !== head) for (const line of tail) parseLine(state, line, ctx);
    const meta: SessionMeta = {};
    if (state.firstAt !== undefined) meta.firstAt = state.firstAt;
    if (state.lastAt !== undefined) meta.lastAt = state.lastAt;
    const project = projectOf(head);
    if (project) meta.project = project;

    // 与 watcher 一致：transcript 的 /rename 更有效；会话的 custom-title.json 补上结尾没带来的部分。
    state.customTitle ??= readCustomTitleFile(sessionDirOf(path));
    // 结尾没有带来任何标题行（例如最后是一个巨大的结果）：再往前找一点。
    if (size > HEAD_BYTES + TAIL_BYTES && !tail.some(isTitleLine) && !(state.customTitle ?? state.agentName ?? state.aiTitle)) {
      const len = Math.min(TAIL_RETRY_BYTES, size - HEAD_BYTES);
      for (const line of splitLines(await read(size - len, len), true, false)) if (isTitleLine(line)) parseLine(state, line, ctx);
    }
    const title = titleOf(state) ?? firstPrompt(head);
    if (title) meta.title = title;
    return meta;
  } finally {
    await fh.close();
  }
}

function isTitleLine(line: string): boolean {
  return TITLE_MARKERS.some((m) => line.includes(m));
}

function splitLines(text: string, dropFirst: boolean, dropLast: boolean): string[] {
  const lines = text.split('\n');
  if (dropFirst) lines.shift();
  if (dropLast) lines.pop();
  return lines.map((l) => l.replace(/\r$/, '')).filter((l) => l.trim());
}

/** 第一条带 `cwd` 的行的值（对话行会带上项目目录）。 */
function projectOf(lines: readonly string[]): string | undefined {
  for (const line of lines) {
    if (!line.includes('"cwd"')) continue;
    try {
      const cwd = (JSON.parse(line) as { cwd?: unknown }).cwd;
      if (typeof cwd === 'string' && cwd.trim()) return cwd.trim();
    } catch {
      // 无效行：试下一行
    }
  }
  return undefined;
}

/** transcript 中完全没有标题：用第一个 prompt（已清理，且密钥由终端 parser 遮掩）。 */
function firstPrompt(lines: readonly string[]): string | undefined {
  const parser = createTerminalParser();
  for (const line of lines) {
    let entries;
    try {
      entries = parser.push(line);
    } catch {
      continue;
    }
    const user = entries.find((e) => e.kind === 'user');
    if (user?.kind === 'user' && user.text.trim()) return truncate(user.text, TITLE_MAX);
  }
  return undefined;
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

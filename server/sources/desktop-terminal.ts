// WorkBuddy / TRAE / 豆包 / DeepSeek 的终端对话：把各自磁盘上的会话转成 TerminalEntry。
// WorkBuddy、豆包是 JSONL（FileTail + parser）；TRAE 有 JSONL 用它，没有就读 memory/topics.md，
// 再补上 ModularData/ai-agent/command-execution 里该会话的命令输出（Agent 窗口不写逐句对话）。
// DeepSeek 的标题和回合在 session_projcache 的明文 JSON 里（不解压 zstd）。
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { TerminalEntry } from '../../shared/types';
import { marked, oneLine, prepare, RESULT_MAX, RESULT_MAX_LINES, TEXT_MAX, TITLE_ARG_MAX, type TerminalParser } from './terminal';

type Rec = Record<string, unknown>;
type DesktopKind = 'workbuddy' | 'trae' | 'doubao' | 'cursor';

function rec(v: unknown): Rec | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : undefined;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v : undefined;
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function toMs(v: unknown): number | undefined {
  const n = num(v);
  if (n !== undefined) return n < 1e12 ? n * 1000 : n;
  if (typeof v !== 'string') return undefined;
  const t = Date.parse(v.replace(' ', 'T'));
  return Number.isNaN(t) ? undefined : t;
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const item of content) {
    const o = rec(item);
    if (!o) continue;
    const text = str(o.text) ?? str(o.content);
    if (text) parts.push(text);
  }
  return parts.join('\n');
}

function unwrap(raw: string): string {
  return raw.replace(/<\/?user_query>/gi, '').trim();
}

function speak(kind: 'user' | 'assistant', id: string, at: number, raw: string): TerminalEntry | undefined {
  const text = marked(prepare(unwrap(raw), TEXT_MAX));
  if (!text) return undefined;
  return { kind, id, at, text };
}

class DesktopParser implements TerminalParser {
  private seq = 0;
  private lastAt = 0;

  constructor(private readonly kind: DesktopKind) {}

  push(line: string): TerminalEntry[] {
    const row = rec(JSON.parse(line));
    if (!row) return [];
    const at = toMs(row.timestamp) ?? toMs(row.message_summary_time) ?? (this.lastAt || Date.now());
    this.lastAt = at;
    if (this.kind === 'doubao') return this.doubao(row, at);
    if (this.kind === 'trae') return this.trae(row, at);
    if (this.kind === 'cursor') return this.cursor(row, at);
    return this.workbuddy(row, at);
  }

  private cursor(row: Rec, at: number): TerminalEntry[] {
    const role = row.role === 'user' || row.role === 'assistant' ? row.role : undefined;
    const message = rec(row.message);
    const text = contentText(message?.content) || str(row.content) || contentText(row.content);
    if (!role || !text) return [];
    const e = speak(role, str(row.id) ?? `cursor:${++this.seq}`, at, text);
    return e ? [e] : [];
  }

  private doubao(row: Rec, at: number): TerminalEntry[] {
    const role = row.role === 'user' || row.role === 'assistant' ? row.role : undefined;
    const text = str(row.content);
    if (!role || !text) return [];
    const e = speak(role, str(row.id) ?? `doubao:${++this.seq}`, at, text);
    return e ? [e] : [];
  }

  private trae(row: Rec, at: number): TerminalEntry[] {
    const intent = str(row.intent);
    const outcome = str(row.outcome);
    if (!intent && !outcome) return [];
    const id = str(row.message_id) ?? `trae:${++this.seq}`;
    const out: TerminalEntry[] = [];
    if (intent) {
      const e = speak('user', `${id}:q`, at, intent);
      if (e) out.push(e);
    }
    if (outcome) {
      const e = speak('assistant', `${id}:a`, at + 1, outcome);
      if (e) out.push(e);
    }
    return out;
  }

  private workbuddy(row: Rec, at: number): TerminalEntry[] {
    const type = str(row.type);
    if (type !== 'message') return [];
    const role = row.role === 'user' || row.role === 'assistant' ? row.role : undefined;
    const text = contentText(row.content);
    if (!role || !text) return [];
    const e = speak(role, str(row.id) ?? `wb:${++this.seq}`, at, text);
    return e ? [e] : [];
  }
}

export function createDesktopTerminalParser(kind: DesktopKind): TerminalParser {
  return new DesktopParser(kind);
}

const MEMORY_DAY = /^\d{8}$/;
const TOPIC_HEAD = /^\[session_id:\s*([a-f0-9]+)\s*\|\s*topic_summary_time:\s*([^\]]+)\]/i;
const FILE_MAX = 2 * 1024 * 1024;

function readSmall(path: string): string | undefined {
  let info;
  try {
    info = statSync(path);
  } catch {
    return undefined;
  }
  if (!info.isFile() || !info.size || info.size > FILE_MAX) return undefined;
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

/** `~/.trae-cn/memory/projects/<slug>/YYYYMMDD` 各天目录。 */
function traeMemoryDays(root: string): string[] {
  const projects = join(root, 'memory', 'projects');
  let entries;
  try {
    entries = readdirSync(projects, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const project of entries) {
    if (!project.isDirectory()) continue;
    const dir = join(projects, project.name);
    let days;
    try {
      days = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const day of days) {
      if (day.isDirectory() && MEMORY_DAY.test(day.name)) out.push(join(dir, day.name));
    }
  }
  return out;
}

/**
 * TRAE 本机明文：有 `session_memory_*.jsonl` 就用 intent/outcome；
 * Agent 窗口往往不写 JSONL，只在当天的 `topics.md` 里留会话摘要，
 * 命令结果在 `agentDir/command-execution`（完整逐句对话在 TRAE 加密库里，这里读不到）。
 */
export function traeTerminalEntries(root: string, sessionId: string, agentDir?: string): TerminalEntry[] {
  if (!sessionId) return [];
  const hasMemory = existsSync(join(root, 'memory', 'projects'));
  const jsonl = hasMemory ? traeMemoryJsonl(root, sessionId) : [];
  if (jsonl.length) return jsonl;
  const topics = hasMemory ? traeTopicEntries(root, sessionId) : [];
  const commands = agentDir ? traeCommandEntries(agentDir, sessionId) : [];
  return [...topics, ...commands].sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
}

function traeMemoryJsonl(root: string, sessionId: string): TerminalEntry[] {
  const parser = createDesktopTerminalParser('trae');
  const out: TerminalEntry[] = [];
  const name = `session_memory_${sessionId}.jsonl`;
  for (const day of traeMemoryDays(root)) {
    const text = readSmall(join(day, name));
    if (!text) continue;
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        out.push(...parser.push(line));
      } catch {
        /* 不完整的行 */
      }
    }
  }
  return out;
}

function traeTopicEntries(root: string, sessionId: string): TerminalEntry[] {
  const blocks: Array<{ at: number; text: string; stamp: string }> = [];
  for (const day of traeMemoryDays(root)) {
    const text = readSmall(join(day, 'topics.md'));
    if (!text) continue;
    const parts = text.split(/(?=\[session_id:)/i);
    for (const part of parts) {
      const m = TOPIC_HEAD.exec(part.trim());
      if (!m || m[1].toLowerCase() !== sessionId.toLowerCase()) continue;
      const body = part.slice(m[0].length).trim();
      if (!body) continue;
      const stamp = m[2].trim();
      blocks.push({ at: toMs(stamp) ?? 0, text: body, stamp });
    }
  }
  blocks.sort((a, b) => a.at - b.at || a.stamp.localeCompare(b.stamp));
  const out: TerminalEntry[] = [];
  for (const b of blocks) {
    const e = speak('assistant', `${sessionId}#topic:${b.stamp}`, b.at || Date.now(), b.text);
    if (e) out.push(e);
  }
  return out;
}

const EXEC_JSON_MAX = 64 * 1024;
const EXEC_MAX = 200;
const HEADING = /^=+\s*(.+?)\s*=+\s*$/m;

/**
 * TRAE Agent 把每次 Bash 写到 `command-execution/<id>/`：`execution.json` 的 `ownerHash`
 * 是会话 id 的 sha256，`output.log` 是命令输出。没有命令原文，标题用输出里的 `=== 标题 ===`。
 */
function traeCommandEntries(agentDir: string, sessionId: string): TerminalEntry[] {
  const wanted = createHash('sha256').update(sessionId).digest('hex');
  const root = join(agentDir, 'command-execution');
  let dirs;
  try {
    dirs = readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const rows: Array<{ id: string; at: number; done: number; exit: number | undefined; text: string }> = [];
  for (const dir of dirs) {
    if (!dir.isDirectory()) continue;
    const folder = join(root, dir.name);
    const metaPath = join(folder, 'execution.json');
    let info;
    try {
      info = statSync(metaPath);
    } catch {
      continue;
    }
    if (!info.isFile() || info.size > EXEC_JSON_MAX) continue;
    const row = rec(jsonFile(metaPath));
    if (!row || str(row.ownerHash) !== wanted) continue;
    const text = readSmall(join(folder, 'output.log'));
    if (!text?.trim()) continue;
    const id = str(row.executionId) ?? dir.name;
    const at = num(row.createdAtMs) ?? num(row.startedAtMs) ?? info.mtimeMs;
    const done = num(row.finishedAtMs) ?? at + 1;
    rows.push({ id, at, done, exit: num(row.exitCode), text });
  }
  rows.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  const out: TerminalEntry[] = [];
  for (const row of rows.slice(-EXEC_MAX)) {
    const heading = HEADING.exec(row.text)?.[1]?.trim();
    const shown = heading ? oneLine(heading, TITLE_ARG_MAX, false) : '';
    out.push({ kind: 'tool', id: row.id, at: row.at, tool: 'Bash', title: shown ? `Bash(${shown})` : 'Bash' });
    const prepared = prepare(row.text, RESULT_MAX, RESULT_MAX_LINES);
    if (!prepared.text) continue;
    out.push({
      kind: 'result',
      id: `${row.id}:out`,
      at: row.done,
      toolUseId: row.id,
      text: prepared.text,
      error: row.exit !== undefined && row.exit !== 0,
      truncated: prepared.truncated || undefined,
    });
  }
  return out;
}

function jsonFile(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
}

/**
 * DeepSeek 的回合写在 session_projcache（明文）：prompt / response。
 * 没有这份缓存时返回空列表（终端仍可打开，只是还没有对话）。
 */
export function deepseekTerminalEntries(root: string, sessionId: string): TerminalEntry[] {
  const path = join(root, 'storages', 'session_projcache', 'sessions', `${sessionId}.json`);
  let info;
  try {
    info = statSync(path);
  } catch {
    return [];
  }
  if (!info.isFile() || info.size > 2 * 1024 * 1024) return [];
  let raw: Rec | undefined;
  try {
    raw = rec(JSON.parse(readFileSync(path, 'utf8')));
  } catch {
    return [];
  }
  const title = rec(rec(rec(raw?.record)?.rows)?.title);
  const outline = rec(rec(rec(raw?.record)?.rows)?.turnOutline)?.val;
  const turns = rec(outline)?.turns;
  if (!Array.isArray(turns) || !turns.length) {
    const fallback = str(title?.val);
    return fallback ? [speak('user', `${sessionId}#title`, info.mtimeMs, fallback)].filter((e): e is TerminalEntry => !!e) : [];
  }
  const out: TerminalEntry[] = [];
  const n = turns.length;
  for (let i = 0; i < n; i++) {
    const turn = rec(turns[i]);
    if (!turn) continue;
    const at = info.mtimeMs - (n - 1 - i) * 1000;
    const no = num(turn.turn) ?? i + 1;
    const prompt = str(turn.prompt);
    const response = str(turn.response);
    if (prompt) {
      const e = speak('user', `${sessionId}#t${no}:q`, at, prompt);
      if (e) out.push(e);
    }
    if (response) {
      const e = speak('assistant', `${sessionId}#t${no}:a`, at + 1, response);
      if (e) out.push(e);
    }
  }
  return out;
}

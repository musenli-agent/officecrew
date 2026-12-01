// 豆包工作的对话在磁盘上是明文的（每个 profile 一份）：
//   <profile>/.doubaowork/agent_mode/workspace/.sessions/<会话id>/agents/<agentId>/system/trajectory.jsonl
//   -> {"role":"user"|"assistant","content":"..."}（一行一条）
//   <...>/system/assignment.md -> 每轮需求，带时间戳
// 会话标题、所属项目和项目名在 IndexedDB 的 WAL（chrome_doubaowork-chat_0.indexeddb.leveldb/00000N.log，
// 未压缩）里：会话记录是 "conversation_id" + 长度 + 17 位 id，同一记录后面跟着 "\x04name" + UTF-16LE 的标题；
// 项目记录（schema conversation-list-data-project-v4）里 projectId 后面是项目名，再往后是它名下的会话。
// 读不到（记录已经滚进 .ldb 的压缩块）的标题就用第一条用户消息，再不行留给调用方用 id 兜底。
import { constants } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

/** 一个会话目录就是一次对话：目录名是 17 位的会话 id（和 IndexedDB 里的 conversation_id 一致）。 */
const SESSION_DIR = /^\d{15,20}$/;
const PROFILE_DIR = /^(Default|Profile \d+)$/;
/** 只读文件尾部：对话再长，办公室也只需要最后几条。 */
const TAIL_BYTES = 96 * 1024;
/** 每个会话保留的消息条数（recent 的长度上限）。 */
const MAX_MESSAGES = 12;
/** 标题字段的最大字节数（UTF-16LE，所以是字数的两倍）。 */
const MAX_NAME_BYTES = 120;
/** conversation_id / projectId 之后多远之内找 name（同一条记录里）。 */
const NAME_WINDOW = 400;
/** 单个 WAL 读取上限：超过就整份跳过，别把内存吃掉。 */
const MAX_LOG_BYTES = 16 * 1024 * 1024;

const CONVERSATION_ID = Buffer.from('conversation_id"\x11', 'latin1');
const PROJECT_ID = Buffer.from('projectId"\x11', 'latin1');
const NAME_KEY = Buffer.from('"\x04name', 'latin1');
/** 一条记录的开头：项目记录带会话，列表记录是扁平的（不能拿它的会话去配上一个项目）。 */
const PROJECT_SCHEMA = Buffer.from('conversation-list-data-project-v4', 'latin1');
const OVERALL_SCHEMA = Buffer.from('conversation-list-data-overall-v2', 'latin1');

export interface DoubaoMessage {
  role: 'user' | 'assistant';
  text: string;
}

export interface DoubaoSession {
  /** 17 位的会话 id（目录名）。 */
  id: string;
  /** IndexedDB 里的会话标题，读不到时是第一条用户消息。 */
  title?: string;
  /** 豆包里的项目名（房间按它分），读不到就没有。 */
  project?: string;
  /** 会话目录里最新一次写入（用来在办公室显示工作中/休息中）。 */
  updatedAt: number;
  /** 最后的几条对话，按时间顺序。 */
  messages: DoubaoMessage[];
  /** trajectory.jsonl，终端只读对话用。 */
  path: string;
}

/** 各个 profile 目录（`Default`、`Profile 2`…），豆包工作按窗口分 profile。 */
async function profiles(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  return entries.filter((e) => e.isDirectory() && PROFILE_DIR.test(e.name)).map((e) => join(root, e.name));
}

/** 各个 profile 的聊天库（IndexedDB leveldb）：写入时间就是"最近有没有动静"的来源。 */
async function chatStores(root: string): Promise<string[]> {
  const out: string[] = [];
  for (const profile of await profiles(root)) out.push(join(profile, 'IndexedDB', 'chrome_doubaowork-chat_0.indexeddb.leveldb'));
  return out;
}

/** 最近一次写入聊天库的时间（0 = 从来没写过）。没有会话文件时用它判断"工作中"。 */
export async function doubaoLastWrite(root: string): Promise<number> {
  let newest = 0;
  for (const dir of await chatStores(root)) {
    for (const entry of await readdir(dir).catch(() => [])) {
      const info = await stat(join(dir, entry)).catch(() => undefined);
      if (info?.isFile() && info.mtimeMs > newest) newest = info.mtimeMs;
    }
  }
  return newest;
}

/**
 * 磁盘上还存在、且 `cutoff` 之后有活动的会话，每个一条，带标题、写入时间和最后几条对话。
 *
 * 存在性看两件事：会话目录（含 trajectory）还在，且最近有活动。超过窗口没动静的会话自动离开
 * （调用方目前用 8 小时），之后再写入 trajectory 会再出现；
 * 手动删除会话（目录消失）也会立刻离开。`updatedAt` 交给调用方区分 working/idle。
 * 没有 agent 会话文件的对话（纯聊天、没走过工作台）不会出现在这里。
 */
export async function doubaoSessions(root: string, cutoff: number): Promise<Map<string, DoubaoSession>> {
  const out = new Map<string, DoubaoSession>();
  const { titles, projects } = await doubaoIndex(root);
  for (const profile of await profiles(root)) {
    const dir = join(profile, '.doubaowork', 'agent_mode', 'workspace', '.sessions');
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory() || !SESSION_DIR.test(entry.name)) continue;
      const file = await newestTrajectory(join(dir, entry.name));
      if (!file || file.mtimeMs < cutoff) continue;
      const messages = await readMessages(file.path, file.size).catch(() => []);
      if (!messages.length) continue;
      const first = messages.find((m) => m.role === 'user')?.text;
      const title = titles.get(entry.name) ?? (first ? first.slice(0, 40) : undefined);
      const project = projects.get(entry.name);
      out.set(entry.name, { id: entry.name, title, project, updatedAt: file.mtimeMs, messages, path: file.path });
    }
  }
  return out;
}

/** 会话里最新的那份 trajectory.jsonl（主 agent 和子 agent 各有一份，取最近写的）。 */
async function newestTrajectory(sessionDir: string): Promise<{ path: string; size: number; mtimeMs: number } | undefined> {
  let best: { path: string; size: number; mtimeMs: number } | undefined;
  for (const entry of await readdir(join(sessionDir, 'agents'), { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory()) continue;
    const path = join(sessionDir, 'agents', entry.name, 'system', 'trajectory.jsonl');
    const info = await stat(path).catch(() => undefined);
    if (!info?.isFile() || !info.size) continue;
    if (!best || info.mtimeMs > best.mtimeMs) best = { path, size: info.size, mtimeMs: info.mtimeMs };
  }
  return best;
}

/** 聊天库的索引：会话标题、会话所属的项目（都来自 IndexedDB 的 WAL）。 */
export interface DoubaoIndex {
  /** 会话 id -> 标题。 */
  titles: Map<string, string>;
  /** 会话 id -> 项目名。 */
  projects: Map<string, string>;
}

/**
 * 扫 IndexedDB 的 WAL 得到标题和项目。解析不了就是空表（调用方用第一条用户消息和 App 房间兜底），绝不抛错。
 */
export async function doubaoIndex(root: string): Promise<DoubaoIndex> {
  const index: DoubaoIndex = { titles: new Map(), projects: new Map() };
  for (const dir of await chatStores(root)) {
    for (const name of await readdir(dir).catch(() => [])) {
      if (!name.endsWith('.log')) continue;
      const path = join(dir, name);
      const info = await stat(path).catch(() => undefined);
      if (!info?.isFile() || !info.size || info.size > MAX_LOG_BYTES) continue;
      const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => undefined);
      if (!handle) continue;
      try {
        const buf = await handle.readFile();
        scanTitles(buf, index.titles);
        scanProjects(buf, index.projects);
      } catch {
        // WAL 正在被写：这一轮跳过，下一轮再读。
      } finally {
        await handle.close();
      }
    }
  }
  return index;
}

/** 从 WAL 里抽出 会话 id -> 项目名：项目记录里 projectId 后面是项目名，再往后是它名下的会话。 */
function scanProjects(buf: Buffer, out: Map<string, string>): void {
  for (let at = buf.indexOf(PROJECT_SCHEMA); at !== -1; at = buf.indexOf(PROJECT_SCHEMA, at + 1)) {
    const next = nearestSchema(buf, at + PROJECT_SCHEMA.length);
    scanProjectRecord(buf.subarray(at, next), out);
  }
}

/** 下一条记录的开头（项目记录或扁平列表记录），都没有就是文件末尾。 */
function nearestSchema(buf: Buffer, from: number): number {
  const a = buf.indexOf(PROJECT_SCHEMA, from);
  const b = buf.indexOf(OVERALL_SCHEMA, from);
  const next = [a, b].filter((i) => i !== -1);
  return next.length ? Math.min(...next) : buf.length;
}

function scanProjectRecord(record: Buffer, out: Map<string, string>): void {
  const marks: Array<{ at: number; project?: string; conversation?: string }> = [];
  for (let at = record.indexOf(PROJECT_ID); at !== -1; at = record.indexOf(PROJECT_ID, at + 1)) {
    marks.push({ at, project: nameNear(record, at + PROJECT_ID.length) });
  }
  for (let at = record.indexOf(CONVERSATION_ID); at !== -1; at = record.indexOf(CONVERSATION_ID, at + 1)) {
    const id = record.toString('latin1', at + CONVERSATION_ID.length, at + CONVERSATION_ID.length + 17);
    if (/^\d{17}$/.test(id)) marks.push({ at, conversation: id });
  }
  marks.sort((x, y) => x.at - y.at);
  let project: string | undefined;
  for (const mark of marks) {
    if (mark.project) project = mark.project;
    else if (mark.conversation && project) out.set(mark.conversation, project);
  }
}

/** `id` 字段后面紧跟的 name（项目名或会话标题）。 */
function nameNear(buf: Buffer, idAt: number): string | undefined {
  const nameAt = buf.indexOf(NAME_KEY, idAt);
  if (nameAt === -1 || nameAt - idAt > NAME_WINDOW) return undefined;
  return parseName(buf, nameAt + NAME_KEY.length);
}

/** 从 WAL 里抽出 id -> 标题（后写的记录覆盖先写的，改名后拿到的是新名字）。 */
function scanTitles(buf: Buffer, out: Map<string, string>): void {
  for (let at = buf.indexOf(CONVERSATION_ID); at !== -1; at = buf.indexOf(CONVERSATION_ID, at + 1)) {
    const idAt = at + CONVERSATION_ID.length;
    const id = buf.toString('latin1', idAt, idAt + 17);
    if (!/^\d{17}$/.test(id)) continue;
    const title = nameNear(buf, idAt);
    if (title) out.set(id, title);
  }
}

/** 名字里的乱码特征：控制字符、替换符、CJK 扩展 A、孤立代理项、罕见符号区。 */
const BAD_NAME = /[\u0000-\u001f\ufffd\u2d00-\u303f\u3400-\u4dbf\ud800-\udfff]/;

/** `name` 这个键之后：标记字节之后是字节长度 + UTF-16LE 文本，也可能是 ASCII 文本。 */
function parseName(buf: Buffer, at: number): string | undefined {
  // `at` 由 nameNear 传入，已经指向 NAME_KEY 之后。第一个字节是引号/类型标记（0x22、c…），
  // 不是长度；长度从第二个字节开始找，否则 0x22=34 会伪装成一个合法的偶数长度。
  for (let skip = 1; skip < 4; skip++) {
    const length = buf[at + skip];
    if (length === undefined || length < 2 || length > MAX_NAME_BYTES) continue;
    const start = at + skip + 1;
    if (start + length > buf.length) continue;
    // 中文标题/项目名是偶数长度的 UTF-16LE；乱码（CJK 扩展 A / 孤立代理项）说明偏移错了。
    if (length % 2 === 0) {
      const text = buf.toString('utf16le', start, start + length).trim();
      if (text && !BAD_NAME.test(text)) return text;
    }
    // 短 ASCII 名字（如 bupps-epcc）直接按单字节解：必须全是可打印 ASCII，否则也是错位。
    const ascii = buf.toString('latin1', start, start + length).trim();
    if (ascii && /^[\x20-\x7e]+$/.test(ascii)) return ascii;
  }
  return undefined;
}

/** 读 trajectory.jsonl 的最后几条（尾部读可能截断第一行，解析失败的跳过）。 */
async function readMessages(path: string, size: number): Promise<DoubaoMessage[]> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const length = Math.min(size, TAIL_BYTES);
    const buf = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buf, 0, length, size - length);
    const out: DoubaoMessage[] = [];
    for (const line of buf.toString('utf8', 0, bytesRead).split('\n')) {
      if (!line.trim()) continue;
      let row: { role?: unknown; content?: unknown };
      try {
        row = JSON.parse(line);
      } catch {
        continue;
      }
      if ((row.role !== 'user' && row.role !== 'assistant') || typeof row.content !== 'string') continue;
      const text = row.content.trim();
      if (text) out.push({ role: row.role, text });
    }
    return out.slice(-MAX_MESSAGES);
  } finally {
    await handle.close();
  }
}

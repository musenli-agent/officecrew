// 终端（Server-Sent Events）位于 GET /api/agents/:id/terminal：会话的对话
// （prompt、回复、工具与结果）由 sources/terminal.ts 从 JSONL transcript 重建。
// 命名事件：init | append（`data` 是 shared/types.ts 中 TerminalMessage 的内容）。路由
// （http/app.ts）已经确认该功能已开启、且访问是本地访问。
//
// 每个连接有自己的 FileTail 和自己的 parser（配的是 agent 所属工具的：SourceSet.parserFor；默认是
// Claude Code 的）：连接时读取 transcript 末尾（约 4 MB，最后 500 条记录）并发送 `init`；
// 之后每约 400 ms 轮询一次，把新增内容作为 `append` 发送。
// transcript 被截断/替换（或在同一进程中被 /clear 换掉）= 新建 parser 并重新 `init`。
// demo agent 没有 transcript：虚构对话每约 500 ms 从 demoTerminalEntries 生成。
// DeepSeek 没有 JSONL：用 SnapshotSource 整份重读 entriesOf（projcache 会整文件改写）。
// 历史会话（GET /api/sessions/:conta/:sessionId/terminal，http/sessions.ts）用同一个
// 读取器读取路由已校验过的 transcript，轮询间隔更长（约 2 s）。
import type { IncomingMessage, ServerResponse } from 'node:http';
import { demoTerminalEntries } from '../../shared/demo/terminal';
import type { Activity, AgentInfo, TerminalEntry, TerminalInit } from '../../shared/types';
import { errMsg, log } from '../log';
import type { Office } from '../model/office';
import { FileTail } from '../sources/tail';
import { createTerminalParser, type TerminalParser } from '../sources/terminal';
import { sendJson } from './app';
import { frame } from './sse';
import { tr } from '../../shared/i18n';

/** 同时打开的终端数上限（每个都自行读取 transcript）。 */
export const MAX_STREAMS = 8;
/** 为 `init` 读取 transcript 末尾的多少内容。 */
export const INIT_TAIL_BYTES = 4 * 1024 * 1024;
/** `init` 中发送的条目数（最新的那些）。 */
export const INIT_ENTRIES = 500;
export const POLL_MS = 400;
export const DEMO_POLL_MS = 500;
/** 历史会话：几乎总是已结束（轮询只能捕捉到用 /resume 恢复的情况）。 */
export const SESSION_POLL_MS = 2_000;
const PING_MS = 15_000;
/** 过慢的客户端（积压缓冲超过此值）会被断开；EventSource 会重连。 */
const MAX_BUFFERED = 8 * 1024 * 1024;
/** 每个轮询周期的读取次数（每次最多 8 MB）：其余留到下一次。 */
const READS_PER_POLL = 4;
const MAX_INIT_READS = 64;
/** 演示 agent 的 id 前缀（见 Office.setDemo）。 */
const DEMO_PREFIX = 'demo:';

export interface TerminalOptions {
  office: Office;
  /** 真实 agent 的 transcript 路径（SourceSet.transcriptPathOf）。 */
  transcriptPathOf: (agentId: string) => string | undefined;
  /**
   * 真实 agent 对话的 parser（SourceSet.parserFor）：每次调用都返回一个**新**实例。缺失或 undefined
   * = createParser。
   */
  parserFor?: (agentId: string) => TerminalParser | undefined;
  /**
   * 没有 JSONL 文件时（DeepSeek 的回合缓存）直接给出对话。undefined = 这个 agent 没有这种来源。
   */
  entriesOf?: (agentId: string) => TerminalEntry[] | undefined;
  /** 默认 parser 的工厂（测试用）；默认：createTerminalParser（Claude Code 的那个）。 */
  createParser?: () => TerminalParser;
  /** demo agent 的虚构对话（测试用）；默认：demoTerminalEntries。 */
  demoEntries?: (agent: AgentInfo, history: Activity[]) => TerminalEntry[];
  maxStreams?: number;
  initTailBytes?: number;
  initEntries?: number;
  pollMs?: number;
  demoPollMs?: number;
  sessionPollMs?: number;
  pingMs?: number;
}

/** 自上次周期以来的变化：`init` 替换全部；`stop` = 已没有可跟踪的内容。 */
interface PollResult {
  init?: TerminalInit;
  append?: TerminalEntry[];
  stop?: boolean;
}

/** 一个连接的对话来源。 */
interface ConversationSource {
  readonly intervalMs: number;
  /** 最近的对话，供 `init` 使用。 */
  load(): TerminalInit;
  poll(): PollResult;
}

/** 把各行交给 parser；导致它抛错的一行会被跳过，不丢失本批其余内容。 */
function parseInto(parser: TerminalParser, lines: readonly string[], out: TerminalEntry[]): void {
  for (const line of lines) {
    let entries: TerminalEntry[];
    try {
      entries = parser.push(line);
    } catch (err) {
      log.warnOnce(`terminal-parse:${errMsg(err)}`, tr('终端：已忽略会话记录行（{0}）。', [errMsg(err)]));
      continue;
    }
    for (const e of entries) out.push(e);
  }
}

/**
 * 真实 agent（或历史会话）：用自有的 FileTail 读取 JSONL transcript。`transcriptPathOf`
 * 告知主 agent 的 transcript 切换（/clear）；在历史会话中它永不变化。
 */
class TranscriptSource implements ConversationSource {
  private tail: FileTail;
  /** 在 load() 中创建，而 load() 总在第一次 poll() 之前执行。 */
  private parser!: TerminalParser;

  constructor(
    private readonly agentId: string,
    path: string,
    private readonly o: Required<Pick<TerminalOptions, 'transcriptPathOf' | 'createParser' | 'initTailBytes' | 'initEntries'>>,
    readonly intervalMs: number,
  ) {
    this.tail = new FileTail(path);
  }

  load(): TerminalInit {
    this.parser = this.o.createParser();
    const offset = this.tail.seekTail(this.o.initTailBytes);
    const keep = this.o.initEntries;
    let entries: TerminalEntry[] = [];
    let dropped = false;
    for (let i = 0; i < MAX_INIT_READS; i++) {
      const r = this.tail.read();
      parseInto(this.parser, r.lines, entries);
      // 顺带丢弃多余部分（transcript 含大量小条目的情况）。
      if (entries.length > keep * 2) {
        entries = entries.slice(-keep);
        dropped = true;
      }
      if (!r.more) break;
    }
    if (entries.length > keep) {
      entries = entries.slice(-keep);
      dropped = true;
    }
    return { agentId: this.agentId, entries, truncated: offset > 0 || dropped };
  }

  poll(): PollResult {
    // 同一进程中的 /clear 或 /resume：主 agent 仍是同一个，但 transcript 换成了另一个。
    const path = this.o.transcriptPathOf(this.agentId);
    if (path && path !== this.tail.path) {
      this.tail = new FileTail(path);
      return { init: this.load() };
    }
    const fresh: TerminalEntry[] = [];
    for (let i = 0; i < READS_PER_POLL; i++) {
      // 文件消失：`missing`，没有行；后续周期继续尝试。
      const r = this.tail.read();
      if (r.reset) return { init: this.load() };
      parseInto(this.parser, r.lines, fresh);
      if (!r.more) break;
    }
    return { append: fresh };
  }
}

/** 整份重读的对话（DeepSeek projcache 会整文件改写，不是 JSONL 追加）。 */
class SnapshotSource implements ConversationSource {
  private fingerprint = '';

  constructor(
    private readonly agentId: string,
    private readonly list: () => TerminalEntry[] | undefined,
    private readonly keep: number,
    readonly intervalMs: number,
  ) {}

  load(): TerminalInit {
    const all = this.list() ?? [];
    this.fingerprint = fingerprintOf(all);
    const entries = all.slice(-this.keep);
    return { agentId: this.agentId, entries, truncated: entries.length < all.length };
  }

  poll(): PollResult {
    const all = this.list();
    if (!all) return { stop: true };
    const next = fingerprintOf(all);
    if (next === this.fingerprint) return {};
    return { init: this.load() };
  }
}

function fingerprintOf(entries: readonly TerminalEntry[]): string {
  return entries.map((e) => `${e.id}\0${'text' in e ? e.text ?? '' : ''}`).join('\n');
}

/** demo agent：由标题和模拟活动构造的虚构对话。 */
class DemoSource implements ConversationSource {
  /** 上次生成列表中的 id（客户端已持有的那些）。 */
  private sent = new Set<string>();

  constructor(
    private readonly agentId: string,
    private readonly o: { office: Office; demoEntries: NonNullable<TerminalOptions['demoEntries']>; initEntries: number },
    readonly intervalMs: number,
  ) {}

  private list(): TerminalEntry[] | undefined {
    const d = this.o.office.detail(this.agentId);
    return d ? this.o.demoEntries(d.agent, d.history) : undefined;
  }

  load(): TerminalInit {
    const all = this.list() ?? [];
    this.sent = new Set(all.map((e) => e.id));
    const entries = all.slice(-this.o.initEntries);
    return { agentId: this.agentId, entries, truncated: entries.length < all.length };
  }

  poll(): PollResult {
    const all = this.list();
    if (!all) return { stop: true };
    const fresh = all.filter((e) => !this.sent.has(e.id));
    this.sent = new Set(all.map((e) => e.id));
    return { append: fresh };
  }
}

interface Stream {
  res: ServerResponse;
  timer: ReturnType<typeof setInterval> | null;
}

export class TerminalStreams {
  private streams = new Set<Stream>();
  private pinger: ReturnType<typeof setInterval> | null = null;
  private readonly createParser: () => TerminalParser;
  private readonly demoEntries: NonNullable<TerminalOptions['demoEntries']>;
  private readonly maxStreams: number;
  private readonly initTailBytes: number;
  private readonly initEntries: number;
  private readonly pollMs: number;
  private readonly demoPollMs: number;
  private readonly sessionPollMs: number;
  private readonly pingMs: number;

  constructor(private readonly opts: TerminalOptions) {
    this.createParser = opts.createParser ?? createTerminalParser;
    this.demoEntries = opts.demoEntries ?? demoTerminalEntries;
    this.maxStreams = opts.maxStreams ?? MAX_STREAMS;
    this.initTailBytes = opts.initTailBytes ?? INIT_TAIL_BYTES;
    this.initEntries = opts.initEntries ?? INIT_ENTRIES;
    this.pollMs = opts.pollMs ?? POLL_MS;
    this.demoPollMs = opts.demoPollMs ?? DEMO_POLL_MS;
    this.sessionPollMs = opts.sessionPollMs ?? SESSION_POLL_MS;
    this.pingMs = opts.pingMs ?? PING_MS;
  }

  get size(): number {
    return this.streams.size;
  }

  stop(): void {
    for (const s of [...this.streams]) {
      this.drop(s);
      s.res.end();
    }
  }

  /**
   * 打开某个 agent 的终端：用最近的对话发送 `init`，之后用新增内容发送 `append`。
   * 在流开始之前，错误以 JSON `{error}` 返回：404（agent 或 transcript 未知）、
   * 429（打开的终端过多）或 500（transcript 无法读取）。
   */
  attach(req: IncomingMessage, res: ServerResponse, agentId: string): void {
    const source = this.sourceFor(agentId);
    if (typeof source === 'string') return sendJson(res, 404, { error: source });
    this.serve(req, res, agentId, source);
  }

  /**
   * 通过 transcript `path` 打开历史会话的对话（路由已校验账号、id 和路径）。
   * `streamId` 会写进 `init`（例如 "session:<conta>:<sessionId>"）；`createParser` 是会话所属工具的
   * （HistorySession.createParser；默认：Claude Code 的那个）。错误与 attach 相同（429/500）。
   */
  attachSession(req: IncomingMessage, res: ServerResponse, streamId: string, path: string, createParser?: () => TerminalParser): void {
    const o = { transcriptPathOf: () => undefined, createParser: createParser ?? this.createParser, initTailBytes: this.initTailBytes, initEntries: this.initEntries };
    this.serve(req, res, streamId, new TranscriptSource(streamId, path, o, this.sessionPollMs));
  }

  /** 终端数上限、`init`，以及已选定来源的 SSE 流。 */
  private serve(req: IncomingMessage, res: ServerResponse, id: string, source: ConversationSource): void {
    if (this.streams.size >= this.maxStreams) {
      return sendJson(res, 429, { error: tr('打开的终端过多（最多 {0} 个），请关闭一个后重试', [this.maxStreams]) });
    }
    let init: TerminalInit;
    try {
      init = source.load();
    } catch (err) {
      log.warnOnce(`terminal-load:${id}:${errMsg(err)}`, tr('{0} 的终端：无法读取会话记录（{1}）。', [id, errMsg(err)]));
      return sendJson(res, 500, { error: tr('无法读取会话记录') });
    }
    req.socket.setTimeout(0);
    req.socket.setNoDelay(true);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 2000\n\n');
    const s: Stream = { res, timer: null };
    this.streams.add(s);
    this.write(s, frame('init', init));
    s.timer = setInterval(() => this.pump(s, source, id), source.intervalMs);
    s.timer.unref?.();
    const drop = () => this.drop(s);
    req.on('close', drop);
    res.on('close', drop);
    res.on('error', drop);
    if (!this.pinger) {
      this.pinger = setInterval(() => {
        for (const c of [...this.streams]) this.write(c, ': ping\n\n');
      }, this.pingMs);
      this.pinger.unref?.();
    }
  }

  /** agent 对话的来源，或 404 的消息。 */
  private sourceFor(agentId: string): ConversationSource | string {
    const office = this.opts.office;
    if (office.has(agentId)) {
      const path = this.opts.transcriptPathOf(agentId);
      if (path) {
        const parserFor = this.opts.parserFor;
        const createParser = parserFor ? () => parserFor(agentId) ?? this.createParser() : this.createParser;
        const o = { transcriptPathOf: this.opts.transcriptPathOf, createParser, initTailBytes: this.initTailBytes, initEntries: this.initEntries };
        return new TranscriptSource(agentId, path, o, this.pollMs);
      }
      const entriesOf = this.opts.entriesOf;
      if (entriesOf && entriesOf(agentId) !== undefined) {
        return new SnapshotSource(agentId, () => entriesOf(agentId), this.initEntries, this.pollMs);
      }
      return tr('未找到智能体会话记录');
    }
    // demo agent 不在 Office 的真实 agent 当中，但 office.detail 能找到它们。
    if (agentId.startsWith(DEMO_PREFIX) && office.detail(agentId)) {
      return new DemoSource(agentId, { office, demoEntries: this.demoEntries, initEntries: this.initEntries }, this.demoPollMs);
    }
    return tr('未找到智能体');
  }

  private pump(s: Stream, source: ConversationSource, agentId: string): void {
    let r: PollResult;
    try {
      r = source.poll();
    } catch (err) {
      // 例如：transcript 没有读取权限。下个周期再试。
      log.warnOnce(`terminal:${agentId}:${errMsg(err)}`, tr('{0} 的终端：{1}', [agentId, errMsg(err)]));
      return;
    }
    if (r.init) this.write(s, frame('init', r.init));
    if (r.append?.length) this.write(s, frame('append', r.append));
    // agent 消失了（demo 被关闭或模拟会话已结束）：流继续保持打开，只发送 ping。
    if (r.stop && s.timer) {
      clearInterval(s.timer);
      s.timer = null;
    }
  }

  private write(s: Stream, chunk: string): void {
    const res = s.res;
    if (res.destroyed || res.writableEnded) return this.drop(s);
    if (res.writableLength > MAX_BUFFERED) {
      this.drop(s);
      res.destroy();
      return;
    }
    res.write(chunk);
  }

  private drop(s: Stream): void {
    if (!this.streams.delete(s)) return;
    if (s.timer) clearInterval(s.timer);
    s.timer = null;
    if (!this.streams.size && this.pinger) {
      clearInterval(this.pinger);
      this.pinger = null;
    }
  }
}

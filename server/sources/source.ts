// agent 来源（每个工具一个：Claude Code、Codex……）以及服务器其余部分对它们的期望。
//
// 每个来源观察自己工具中打开（OPEN）的会话，并喂给 Office（addMain、addActivity……）。服务
// 器通过一个 SourceSet 把所有来源接起来：snapshot（meta.sources）、/api/health、终端和某个
// agent 的 transcript 路径都经过它，无需知道 agent 来自哪个工具。目前只有 Claude Code 的
// （sources/watcher.ts，ClaudeWatcher）；Codex 的按同一契约接入。
//
// 终端历史（最近的会话，打开或已结束）：每个工具一个 HistoryProvider，合在
// HistorySet 中，服务 /api/sessions/* 路由。Claude Code 的是 SessionHistory（sources/history.ts）。
//
// Boot：启动时重建打开会话的来源先调用 office.beginBoot()，之后调用 office.endBoot()，
// 永远成对（放在 `finally` 中，异步 boot 也一样）。Office 会统计 boot 次数：只要有来源
// 还在 boot 就不发通知，feed 会攒着，在最后一个 boot 结束时按时间顺序输出（一个永远不调
// endBoot 的来源会让所有通知都被压住）。
import type { Provider, RecentSession, SourceInfo, TerminalEntry } from '../../shared/types';
import { errMsg, log } from '../log';
import { HISTORY_LIMIT } from './history';
import { defaultHistoryRange, type HistoryRange } from './history-range';
import { createTerminalParser, type TerminalParser } from './terminal';
import { tr } from '../../shared/i18n';

export type { HistoryRange };

/** 一个 agent 来源：观察某个工具的打开会话，并喂给 Office。 */
export interface AgentSource {
  readonly provider: Provider;
  /**
   * Boot（重建打开会话，位于 office.beginBoot/endBoot 之间）以及实时跟踪。同步来源在返回
   * 之前就结束 boot；异步来源返回 promise（失败只会写进日志）。
   */
  start(): void | Promise<void>;
  stop(): void;
  /** 每个被观察的账号一条记录（snapshot 的 meta.sources 和 /api/health）。 */
  sources(): SourceInfo[];
  /** 本来源中存在的某个 agent 的对话文件；agent 不属于它（或还没有文件）时为 undefined。 */
  transcriptPathOf(agentId: string): string | undefined;
  /**
   * 本来源某个 agent 对话的终端 parser：每次调用都返回**新**实例（parser 会保存状态）。
   * 缺失或 undefined = Claude Code 的（createTerminalParser）。
   */
  terminalParser?(agentId: string): TerminalParser | undefined;
  /**
   * 没有 JSONL 文件时（DeepSeek 的 projcache），直接给出终端条目。
   * undefined = 这个来源不管这个 agent；[] = 管，但还没有对话。
   */
  terminalEntries?(agentId: string): TerminalEntry[] | undefined;
}

/** 所有已接入的 agent 来源，统一视为一个。 */
export class SourceSet {
  private readonly list: AgentSource[] = [];

  constructor(sources: readonly AgentSource[] = []) {
    for (const s of sources) this.add(s);
  }

  /** 追加一个来源（在 start() 之前）。 */
  add(source: AgentSource): void {
    this.list.push(source);
  }

  all(): readonly AgentSource[] {
    return this.list;
  }

  /** 某个工具的来源（如果已接入）。 */
  of(provider: Provider): AgentSource | undefined {
    return this.list.find((s) => s.provider === provider);
  }

  /**
   * 按加入顺序接入各来源：同步来源就在这里结束 boot（在 hub 开始广播之前）。一个来源失败
   * 不会影响其他来源：只会写进日志。所有异步来源接入完成后 promise 才会 resolve。
   */
  start(): Promise<void> {
    const pending: Promise<void>[] = [];
    for (const s of this.list) {
      const failed = (err: unknown) => log.error(tr('智能体数据源 {0}：启动失败（{1}）。', [s.provider, errMsg(err)]));
      try {
        const r = s.start();
        if (r) pending.push(r.catch(failed));
      } catch (err) {
        failed(err);
      }
    }
    return Promise.all(pending).then(() => undefined);
  }

  stop(): void {
    for (const s of this.list) {
      try {
        s.stop();
      } catch (err) {
        log.warn(tr('智能体数据源 {0}：停止失败（{1}）。', [s.provider, errMsg(err)]));
      }
    }
  }

  sources(): SourceInfo[] {
    return this.list.flatMap((s) => s.sources());
  }

  /** 某个存在的 agent 的对话文件（第一个认识它的来源）。 */
  transcriptPathOf(agentId: string): string | undefined {
    for (const s of this.list) {
      const path = s.transcriptPathOf(agentId);
      if (path) return path;
    }
    return undefined;
  }

  /**
   * 为某个 agent 的终端提供**新** parser：来自认识它 transcript 的那个来源（transcriptPathOf）；
   * 没有来源、或它没有自己的，就用 Claude Code 的。
   */
  parserFor(agentId: string): TerminalParser {
    const owner = this.list.find((s) => s.transcriptPathOf(agentId) !== undefined);
    return owner?.terminalParser?.(agentId) ?? createTerminalParser();
  }

  /** DeepSeek 这类没有 JSONL 的会话：第一个认这个 agent 的来源给出的条目（[] 也算认）。 */
  entriesOf(agentId: string): TerminalEntry[] | undefined {
    for (const s of this.list) {
      const entries = s.terminalEntries?.(agentId);
      if (entries !== undefined) return entries;
    }
    return undefined;
  }
}

// ------------------------------------------------------------------ 终端历史

/** 找到的历史会话：对话文件，以及用于它的终端 parser。 */
export interface HistorySession {
  path: string;
  /** 每次调用都返回**新** parser（文件被截断或替换时终端会新建一个）。 */
  createParser: () => TerminalParser;
}

/** resolve() 的结果：会话或 HTTP 错误。 */
export type HistoryResolveResult = HistorySession | { status: 400 | 404; error: string };

/** /api/sessions/* 路由所需：单独一个 provider，或 HistorySet。 */
export interface SessionLookup {
  /** 最近的会话，从最新活动到最旧。不传窗口则最近 7 天。 */
  list(range?: HistoryRange): Promise<RecentSession[]>;
  /**
   * 校验并找到该账号的 `sessionId` 会话（绝不允许 path traversal）。绝不抛错：400 = id 无效，
   * 404 = 账号或会话未知。
   */
  resolve(account: string, sessionId: string): HistoryResolveResult;
}

/** 某个工具的历史：它各账号的最近会话。 */
export interface HistoryProvider extends SessionLookup {
  readonly provider: Provider;
  /** 这个账号属于本 provider 吗（HistorySet 会把它的 resolve() 转到这里）。 */
  hasAccount(account: string): boolean;
}

/**
 * 汇总所有工具的历史：各来源的列表（从最新活动到最旧，最多 `limit` 条），
 * 以及每个会话由所属账号的 provider 解析。没有任何 provider 认识的账号交给
 * 第一个（Claude Code 的），返回一贯的错误（id 无效 400，否则 404）。
 */
export class HistorySet implements SessionLookup {
  private readonly list_: HistoryProvider[] = [];

  constructor(
    providers: readonly HistoryProvider[] = [],
    private readonly limit = HISTORY_LIMIT,
  ) {
    for (const p of providers) this.add(p);
  }

  add(provider: HistoryProvider): void {
    this.list_.push(provider);
  }

  /** 一个 provider 失败不会打断其他来源的列表（只写日志）；全部失败时，错误向上抛。 */
  async list(range?: HistoryRange): Promise<RecentSession[]> {
    const window = range ?? defaultHistoryRange(Date.now());
    const results = await Promise.allSettled(this.list_.map((p) => p.list(window)));
    const out: RecentSession[] = [];
    const failures: Array<{ provider: Provider; err: unknown }> = [];
    results.forEach((r, i) => {
      if (r.status === 'fulfilled') out.push(...r.value);
      else failures.push({ provider: this.list_[i].provider, err: r.reason });
    });
    if (failures.length && failures.length === results.length) throw failures[0].err;
    for (const f of failures) {
      log.warnOnce(`history-list:${f.provider}:${errMsg(f.err)}`, tr('会话历史（{0}）：列出会话失败（{1}）。', [f.provider, errMsg(f.err)]));
    }
    return out.sort((a, b) => b.lastAt - a.lastAt).slice(0, this.limit);
  }

  resolve(account: string, sessionId: string): HistoryResolveResult {
    const owner = this.list_.find((p) => p.hasAccount(account)) ?? this.list_[0];
    return owner ? owner.resolve(account, sessionId) : { status: 404, error: tr('未知账号｜conta desconhecida') };
  }
}

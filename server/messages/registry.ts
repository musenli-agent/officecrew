// 通过办公室转发的消息：页面发给代理的消息队列。
//
// 页面在 POST /api/messages 发送；插件 officecrew-mensagens（mod/officecrew-mensagens，每个打开的会话
// 每 2 秒一轮）在 POST /api/mod/inbox 取本会话的消息，把每条都当作使用者亲自输入的内容投递，
// 并在 POST /api/mod/inbox/ack 确认。注册表：
// - 标记每个查询收件箱的会话的在线状态（AgentInfo.canMessage，经由 Office）；
// - 按顺序保存每个代理的消息并跟踪其状态（queued → sent → delivered/failed）；
// - 让无人领取的、会话未确认的、代理已离开的、以及对话已被切换的（/clear、/resume）消息失败：
//   每条消息只对发送时的那个会话有效；
// - 会话确认投递后，给代理加上"通过 OfficeCrew 发送消息"的动态；
// - 对演示代理模拟投递（不会有任何内容真正发到会话）。
// 文字按原样送达会话（它来自使用者本人），且绝不出现在页面的响应中，也不写入日志；
// 只有动态流会带上它的开头部分，且经过遮盖和截断。
//
// Codex 代理没有插件：它们的消息走 Codex 的投递器（`codex queue`，messages/codex.ts），
// 绝不经过收件箱。Node 模式下由服务器自己执行命令（选项 `codex.run`）；在 Docker 中，
// 宿主机的辅助程序（npm run codex:bridge）在 POST /api/codex/bridge/poll 取消息并在
// POST /api/codex/bridge/ack 确认。状态、超时和上限相同；canMessage = 有投递器（Node 模式下的二进制
// 或最近 PRESENCE_MS 内出现过的辅助程序）。`delivered` = 已进入会话的队列（会话空闲时入队）。
import { randomBytes } from 'node:crypto';
import { truncate } from '../../shared/activity';
import { describeMessage, MESSAGE_MAX } from '../../shared/messages';
import type { Activity, AgentInfo, InboxMessage, OutboxMessage } from '../../shared/types';
import { errMsg, log } from '../log';
import type { CodexQueueResult, CodexQueueRunner } from './codex';
import { tr } from '../../shared/i18n';

/** 在此时间之前查询过收件箱的会话：可以接收消息（canMessage）。 */
export const PRESENCE_MS = 10_000;
/** 队列中的消息在此时间内未被会话领取：失败。 */
export const QUEUED_TIMEOUT_MS = 60_000;
/** 已领取的消息在此时间内未被会话确认：失败。 */
export const SENT_TIMEOUT_MS = 30_000;
/** 已结束的消息（无论是否投递成功）会保留这段时间供 GET /api/messages/:id 查询，之后消失。 */
export const KEEP_MS = 10 * 60_000;
/** 向演示代理投递一条消息的模拟耗时。 */
export const DEMO_DELIVERY_MS = 1_000;
export const MAX_TEXT = MESSAGE_MAX;
/** 每个代理尚未结束的消息数上限（再多一条即返回 429）。 */
export const MAX_OPEN = 5;
/** 每轮交给插件的消息数量。 */
export const INBOX_BATCH = 5;

export const ERR_NOT_FETCHED = tr('a sessão não buscou a mensagem: o plugin officecrew-mensagens está instalado e a sessão aberta?');
export const ERR_NOT_CONFIRMED = tr('a sessão não confirmou a entrega');
export const ERR_GONE = tr('o agente saiu do escritório');
export const ERR_REFUSED = tr('a sessão não aceitou a mensagem');
export const ERR_SESSION_CHANGED = tr('a conversa do agente mudou (/clear ou /resume) antes da entrega');
export const ERR_CODEX_UNAVAILABLE =
  tr('não há como entregar ao Codex agora: rode o OfficeCrew fora do Docker com o `codex` no PATH (ou OFFICECREW_CODEX_BIN) ou, no Docker, deixe o npm run codex:bridge rodando no Mac');
export const ERR_CODEX_NOT_FETCHED = tr('o auxiliar do Codex não buscou a mensagem: o npm run codex:bridge está rodando no Mac?');
export const ERR_CODEX_SLOW = tr('o Codex demorou demais com as mensagens anteriores a este agente');
export const ERR_CODEX_NOT_CONFIRMED = tr('o auxiliar do Codex não confirmou a entrega');
export const ERR_CODEX_HOME = tr('a pasta da conta do Codex deste agente é desconhecida');
export const ERR_CODEX_REFUSED = tr('o codex queue não aceitou a mensagem');

const ERROR_MAX = 300;
const ID_MAX = 300;
const ACK_MAX = 50;

/** 注册表用到的 Office 部分（最小接口：便于测试）。 */
export interface OfficeLike {
  get(id: string): AgentInfo | undefined;
  list(): AgentInfo[];
  markDirty(): void;
  addActivity(id: string, activity: Activity, current: boolean): void;
}

/** Codex 的投递器（`codex queue`）。 */
export interface CodexDeliveryOptions {
  /** Node 模式：从这里执行 `codex queue`（Docker 中或没有二进制时缺省：只由宿主机辅助程序投递）。 */
  run?: CodexQueueRunner;
  /** Codex 账号的 CODEX_HOME 目录（宿主机路径：AccountInfo.configDir）。 */
  homeOf: (account: string) => string | undefined;
}

export interface MessageRegistryOptions {
  office: OfficeLike;
  /** 演示代理（Office.demoAgent）：它们只存在于快照中。 */
  demoAgent?: (id: string) => AgentInfo | undefined;
  /** 向演示代理模拟投递（Office.deliverDemoMessage）；false = 它已经离开。 */
  demoDeliver?: (agentId: string, text: string) => boolean;
  /** 发往 Codex 代理的消息；缺省 = 它们不收消息。 */
  codex?: CodexDeliveryOptions;
  now?: () => number;
  /** 内部时钟的间隔（start）。 */
  tickMs?: number;
  presenceMs?: number;
  queuedTimeoutMs?: number;
  sentTimeoutMs?: number;
  keepMs?: number;
  demoDeliveryMs?: number;
}

export type SendResult = { message: OutboxMessage } | { error: 'not-found' | 'too-many' } | { error: 'unavailable'; reason: string };

/** 交给宿主机上 Codex 辅助程序的消息（POST /api/codex/bridge/poll）：由它执行 `codex queue`。 */
export interface CodexBridgeMessage {
  id: string;
  account: string;
  /** 账号的 CODEX_HOME（宿主机上的）。 */
  codexHome: string;
  thread: string;
  /** 按原样输入的文字。 */
  text: string;
}

/** 请求体校验错误（转为 400）。 */
export class InvalidRequest extends Error {}

interface Entry {
  msg: OutboxMessage;
  /** 按原样输入的文字；消息结束时会清空。 */
  text: string;
  /** 投递确认后写入动态流的内容（文字开头部分，经过遮盖和截断）。 */
  activity: ReturnType<typeof describeMessage>;
  /** 发送消息时代理的会话：只有它能收到（对话被切换即失败）。 */
  target: string;
  /** 领取了消息的会话（sent）：只有它能确认投递。 */
  session?: string;
  sentAt?: number;
  /** 发往演示代理的消息：绝不经过收件箱。 */
  demo?: boolean;
  /** 发往 Codex 代理的消息：走 Codex 投递器（'node' = 服务器执行；'bridge' = 辅助程序）。 */
  codex?: true;
  via?: 'node' | 'bridge';
  /** 因缺少确认而失败：迟到的确认仍可修正状态。 */
  late?: boolean;
}

type Rec = Record<string, unknown>;

function rec(v: unknown): Rec | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : undefined;
}

function shortStr(v: unknown, max: number): string | undefined {
  return typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : undefined;
}

/** 仍在办公室中的代理（未离开也未完成）。 */
function present(a: AgentInfo | undefined): a is AgentInfo {
  return !!a && a.status !== 'offline' && a.status !== 'done';
}

const isFinal = (e: Entry) => e.msg.status === 'delivered' || e.msg.status === 'failed';

/**
 * 代理此刻不能收消息的原因（undefined = 可以收）。`reachable`：会话已连接插件（或在
 * Codex 情况下存在投递器）。
 */
function unavailableReason(a: AgentInfo, reachable: boolean): string | undefined {
  if (a.kind !== 'main') return tr('subagentes não recebem mensagens: mande para o agente principal');
  if (!present(a)) return tr('o agente já saiu do escritório');
  if (!reachable) return a.provider === 'codex' ? ERR_CODEX_UNAVAILABLE : tr('a sessão não está com o plugin officecrew-mensagens conectado (npm run mod:install)');
  return undefined;
}

/** POST /api/messages 的请求体：`{agentId, text}`。文字原样保留（也不做 trim）。 */
export function parseSend(raw: unknown): { agentId: string; text: string } {
  const r = rec(raw);
  const agentId = shortStr(r?.agentId, ID_MAX);
  if (!r || !agentId || typeof r.text !== 'string') throw new InvalidRequest('esperado {agentId, text}');
  if (!r.text.trim()) throw new InvalidRequest(tr('a mensagem está vazia'));
  if (r.text.length > MAX_TEXT) throw new InvalidRequest(tr('a mensagem passa de 20.000 caracteres'));
  return { agentId, text: r.text };
}

/** 一次确认的结果（{results: [{id, ok, error?}]}）：只保留有效项，最多 ACK_MAX 条。 */
function ackResults(raw: unknown): Array<{ id: string; ok: boolean; error?: string }> {
  const r = rec(raw);
  if (!r || !Array.isArray(r.results)) return [];
  const out: Array<{ id: string; ok: boolean; error?: string }> = [];
  for (const item of r.results.slice(0, ACK_MAX)) {
    const x = rec(item);
    const id = shortStr(x?.id, ID_MAX);
    if (!x || !id || typeof x.ok !== 'boolean') continue;
    out.push({ id, ok: x.ok, ...(typeof x.error === 'string' && x.error.trim() ? { error: truncate(x.error, ERROR_MAX) } : {}) });
  }
  return out;
}

export class MessageRegistry {
  private messages = new Map<string, Entry>();
  /** 每个主代理的会话最后一次查询收件箱的时间。 */
  private seen = new Map<string, number>();
  /** 宿主机上 Codex 辅助程序最后一次取消息的时间。 */
  private bridgeAt?: number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private seq = 0;
  private readonly now: () => number;
  private readonly presenceMs: number;
  private readonly queuedTimeoutMs: number;
  private readonly sentTimeoutMs: number;
  private readonly keepMs: number;
  private readonly demoDeliveryMs: number;

  constructor(private readonly opts: MessageRegistryOptions) {
    this.now = opts.now ?? Date.now;
    this.presenceMs = opts.presenceMs ?? PRESENCE_MS;
    this.queuedTimeoutMs = opts.queuedTimeoutMs ?? QUEUED_TIMEOUT_MS;
    this.sentTimeoutMs = opts.sentTimeoutMs ?? SENT_TIMEOUT_MS;
    this.keepMs = opts.keepMs ?? KEEP_MS;
    this.demoDeliveryMs = opts.demoDeliveryMs ?? DEMO_DELIVERY_MS;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      try {
        this.tick();
      } catch (err) {
        log.warnOnce(`messages-tick:${errMsg(err)}`, tr('Mensagens: falha no relógio ({0}).', [errMsg(err)]));
      }
    }, this.opts.tickMs ?? 500);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** 保存的消息数量（包括已结束但尚未消失的）。 */
  get size(): number {
    return this.messages.size;
  }

  /**
   * 此刻可以收消息的在场主代理：会话刚刚查询过收件箱的 Claude Code 代理，
   * 以及在有投递器时的 Codex 代理。Office 会把它放进快照。
   */
  reachable(): Set<string> {
    const out = new Set<string>();
    for (const id of this.seen.keys()) if (this.canMessage(id)) out.add(id);
    if (this.codexAvailable()) for (const a of this.opts.office.list()) if (a.provider === 'codex' && a.kind === 'main' && present(a)) out.add(a.id);
    return out;
  }

  canMessage(agentId: string): boolean {
    const a = this.opts.office.get(agentId);
    if (a?.provider === 'codex') return this.codexAvailable() && present(a) && a.kind === 'main';
    const at = this.seen.get(agentId);
    if (at === undefined || this.now() - at >= this.presenceMs) return false;
    return present(a) && a.kind === 'main';
  }

  /** 是否能向 Codex 投递：Node 模式下的二进制，或刚刚出现过的宿主机辅助程序。 */
  codexAvailable(): boolean {
    const c = this.opts.codex;
    return !!c && (!!c.run || this.bridgeRecent());
  }

  /**
   * 来自页面的消息。`{error}`：代理未知（not-found）、不收消息（unavailable，附
   * 原因：子代理、已离开/已完成、会话没有插件或 Codex 没有投递器）或待投递消息过多
   * （too-many）。请求体无效：抛出 InvalidRequest。
   */
  send(raw: unknown): SendResult {
    const { agentId, text } = parseSend(raw);
    const real = this.opts.office.get(agentId);
    const demo = real ? undefined : this.opts.demoAgent?.(agentId);
    const agent = real ?? demo;
    if (!agent) return { error: 'not-found' };
    const reason = unavailableReason(agent, real ? this.canMessage(agentId) : demo!.canMessage === true);
    if (reason) return { error: 'unavailable', reason };
    let open = 0;
    for (const e of this.messages.values()) if (e.msg.agentId === agentId && !isFinal(e)) open++;
    if (open >= MAX_OPEN) return { error: 'too-many' };

    const now = this.now();
    const id = `m-${now.toString(36)}-${++this.seq}-${randomBytes(9).toString('base64url')}`;
    const entry: Entry = { msg: { id, agentId, status: 'queued', createdAt: now, updatedAt: now }, text, activity: describeMessage(text), target: agent.sessionId };
    if (demo) entry.demo = true;
    else if (real?.provider === 'codex') entry.codex = true;
    this.messages.set(id, entry);
    const out = { ...entry.msg };
    if (entry.codex) this.pumpCodex();
    return { message: out };
  }

  /** 某条消息的状态（不含文字），或 undefined。 */
  get(id: string): OutboxMessage | undefined {
    const e = this.messages.get(id);
    return e ? { ...e.msg } : undefined;
  }

  /**
   * 插件的一轮：标记该会话的在线状态，并投递其代理接下来的消息（标记为
   * `sent`）。会话没有已知的主代理：不返回任何消息。请求体无效：抛出 InvalidRequest。
   */
  inbox(raw: unknown): InboxMessage[] {
    const r = rec(raw);
    const session = shortStr(r?.session, ID_MAX);
    if (!r || !session) throw new InvalidRequest('esperado {session, account?}');
    const account = shortStr(r.account, ID_MAX);
    // 该插件属于 Claude Code：Codex 代理绝不会从这里收到消息。
    const agent = this.opts.office
      .list()
      .find((a) => a.kind === 'main' && a.provider !== 'codex' && a.sessionId === session && (!account || a.account === account) && present(a));
    if (!agent) return [];

    const now = this.now();
    const was = this.canMessage(agent.id);
    this.seen.set(agent.id, now);
    // 只有在线状态变化才会改动快照（这轮查询每 2 秒重复一次）。
    if (!was) this.opts.office.markDirty();

    const out: InboxMessage[] = [];
    for (const e of this.messages.values()) {
      if (out.length >= INBOX_BATCH) break;
      if (e.demo || e.codex || e.msg.agentId !== agent.id || e.msg.status !== 'queued' || e.target !== session) continue;
      this.setStatus(e, 'sent', now);
      e.session = session;
      e.sentAt = now;
      out.push({ id: e.msg.id, text: e.text });
    }
    return out;
  }

  /**
   * 插件的确认：`sent` → `delivered`（ok）或 `failed`（附原因）。只有领取该消息的会话
   * 的确认才有效；未知 id 或其他状态一律忽略。迟到的确认（消息已因缺少确认而失败）
   * 仍会修正状态：只有插件知道文字是否真的进入了会话。
   */
  ack(raw: unknown): void {
    const r = rec(raw);
    const session = shortStr(r?.session, ID_MAX);
    if (!r || !session || !Array.isArray(r.results)) throw new InvalidRequest('esperado {session, results: [{id, ok, error?}]}');
    const now = this.now();
    for (const x of ackResults(r)) {
      const e = this.messages.get(x.id);
      if (!e || e.demo || e.codex || e.session !== session) continue;
      if (e.msg.status !== 'sent' && !(e.msg.status === 'failed' && e.late)) continue;
      if (x.ok) this.finish(e, 'delivered', now);
      else this.fail(e, now, x.error ?? ERR_REFUSED);
    }
  }

  /**
   * 宿主机上 Codex 辅助程序的一轮：标记它的在线状态，并按每个代理的顺序把接下来的消息
   * 发给 Codex 代理（标记为 `sent`）（仍有消息在投递中的代理不再发）。Node 模式下
   * 由服务器投递：这里不返回任何内容（避免重复投递）。
   */
  codexPoll(raw: unknown): CodexBridgeMessage[] {
    if (!rec(raw)) throw new InvalidRequest(tr('esperado um objeto JSON ({})'));
    const c = this.opts.codex;
    if (!c) return [];
    const now = this.now();
    const was = this.codexAvailable();
    this.bridgeAt = now;
    if (!was) this.opts.office.markDirty();
    if (c.run) return [];

    const busy = new Set<string>();
    for (const e of this.messages.values()) if (e.codex && e.msg.status === 'sent') busy.add(e.msg.agentId);
    const out: CodexBridgeMessage[] = [];
    for (const e of this.messages.values()) {
      if (out.length >= INBOX_BATCH) break;
      if (!e.codex || e.msg.status !== 'queued' || busy.has(e.msg.agentId)) continue;
      busy.add(e.msg.agentId);
      const target = this.codexTarget(e, now);
      if (!target) continue;
      this.setStatus(e, 'sent', now);
      e.sentAt = now;
      e.via = 'bridge';
      out.push({ id: e.msg.id, account: target.account, codexHome: target.codexHome, thread: target.thread, text: e.text });
    }
    return out;
  }

  /**
   * Codex 辅助程序的确认：`sent` → `delivered`（`codex queue` 已接受）或 `failed`（附原因）。
   * 只对它领取的消息有效；迟到的确认同样会修正状态，与插件一致。请求体无效则抛出异常。
   */
  codexAck(raw: unknown): void {
    const r = rec(raw);
    if (!r || !Array.isArray(r.results)) throw new InvalidRequest('esperado {results: [{id, ok, error?}]}');
    const now = this.now();
    this.bridgeAt = now;
    for (const x of ackResults(r)) {
      const e = this.messages.get(x.id);
      if (!e || !e.codex || e.via !== 'bridge') continue;
      if (e.msg.status !== 'sent' && !(e.msg.status === 'failed' && e.late)) continue;
      if (x.ok) this.finish(e, 'delivered', now);
      else this.fail(e, now, x.error ?? ERR_CODEX_REFUSED);
    }
  }

  /** 时钟：超时、代理离开、演示投递、过期的在线状态以及已结束消息的清理。 */
  tick(): void {
    const now = this.now();
    for (const [id, e] of this.messages) {
      if (isFinal(e)) {
        if (now - e.msg.updatedAt >= this.keepMs) this.messages.delete(id);
        continue;
      }
      if (e.demo) {
        if (!present(this.opts.demoAgent?.(e.msg.agentId))) this.fail(e, now, ERR_GONE);
        else if (now - e.msg.createdAt >= this.demoDeliveryMs) {
          if (this.opts.demoDeliver?.(e.msg.agentId, e.text)) this.finish(e, 'delivered', now);
          else this.fail(e, now, ERR_GONE);
        }
        continue;
      }
      const a = this.opts.office.get(e.msg.agentId);
      if (!present(a)) this.fail(e, now, ERR_GONE);
      else if (e.msg.status === 'queued' && a.sessionId !== e.target) this.fail(e, now, ERR_SESSION_CHANGED);
      else if (e.msg.status === 'queued' && now - e.msg.createdAt >= this.queuedTimeoutMs) {
        this.fail(e, now, !e.codex ? ERR_NOT_FETCHED : this.opts.codex?.run ? ERR_CODEX_SLOW : ERR_CODEX_NOT_FETCHED);
      } else if (e.msg.status === 'sent' && now - (e.sentAt ?? now) >= this.sentTimeoutMs) {
        this.fail(e, now, e.codex ? ERR_CODEX_NOT_CONFIRMED : ERR_NOT_CONFIRMED);
        e.late = true;
      }
    }
    // 过期的在线状态（或代理已离开）：快照重新表示无法发送消息。
    for (const [agentId, at] of this.seen) {
      if (now - at < this.presenceMs && present(this.opts.office.get(agentId))) continue;
      this.seen.delete(agentId);
      this.opts.office.markDirty();
    }
    if (this.bridgeAt !== undefined && now - this.bridgeAt >= this.presenceMs) {
      this.bridgeAt = undefined;
      // Node 模式下没有二进制时，Codex 代理不再收消息。
      if (!this.opts.codex?.run) this.opts.office.markDirty();
    }
    this.pumpCodex();
  }

  // ---------------------------------------------------------------- 内部实现

  private bridgeRecent(): boolean {
    return this.bridgeAt !== undefined && this.now() - this.bridgeAt < this.presenceMs;
  }

  /** 发往 Codex 的消息所需的 thread 和账号目录；缺失时消息失败（并返回 undefined）。 */
  private codexTarget(e: Entry, now: number): { account: string; codexHome: string; thread: string } | undefined {
    const a = this.opts.office.get(e.msg.agentId);
    if (!present(a)) return void this.fail(e, now, ERR_GONE);
    if (a.sessionId !== e.target) return void this.fail(e, now, ERR_SESSION_CHANGED);
    const codexHome = this.opts.codex?.homeOf(a.account);
    if (!codexHome) return void this.fail(e, now, ERR_CODEX_HOME);
    return { account: a.account, codexHome, thread: a.sessionId };
  }

  /**
   * Node 模式：为每个 Codex 代理的下一条消息执行 `codex queue`（每个代理一次一条、按顺序；
   * 上一条结束后才发下一条）。
   */
  private pumpCodex(): void {
    const run = this.opts.codex?.run;
    if (!run) return;
    const busy = new Set<string>();
    for (const e of this.messages.values()) if (e.codex && e.msg.status === 'sent') busy.add(e.msg.agentId);
    const now = this.now();
    for (const e of this.messages.values()) {
      if (!e.codex || e.msg.status !== 'queued' || busy.has(e.msg.agentId)) continue;
      busy.add(e.msg.agentId);
      const target = this.codexTarget(e, now);
      if (!target) continue;
      this.setStatus(e, 'sent', now);
      e.sentAt = now;
      e.via = 'node';
      run({ codexHome: target.codexHome, thread: target.thread, text: e.text }).then(
        (r) => this.codexDone(e, r),
        (err: unknown) => this.codexDone(e, { ok: false, error: errMsg(err) }),
      );
    }
  }

  /** 从本进程执行的 `codex queue` 结束。 */
  private codexDone(e: Entry, r: CodexQueueResult): void {
    if (this.messages.get(e.msg.id) !== e) return;
    if (e.msg.status !== 'sent' && !(e.msg.status === 'failed' && e.late)) return;
    const now = this.now();
    if (r.ok) this.finish(e, 'delivered', now);
    else this.fail(e, now, truncate(r.error, ERROR_MAX) || ERR_CODEX_REFUSED);
    this.pumpCodex();
  }

  private setStatus(e: Entry, status: OutboxMessage['status'], now: number): void {
    e.msg.status = status;
    e.msg.updatedAt = now;
  }

  /** 结束消息：不再需要文字内容。 */
  private finish(e: Entry, status: 'delivered' | 'failed', now: number): void {
    this.setStatus(e, status, now);
    delete e.late;
    if (status === 'delivered') {
      delete e.msg.error;
      // 演示消息发给虚构代理（Office.deliverDemoMessage）。
      if (!e.demo) this.opts.office.addActivity(e.msg.agentId, { id: `${e.msg.agentId}#msg:${e.msg.id}`, at: now, ...e.activity }, false);
    }
    e.text = '';
  }

  private fail(e: Entry, now: number, error: string): void {
    e.msg.error = error;
    this.finish(e, 'failed', now);
  }
}

// 通过办公室应答：待处理权限请求的注册表。
//
// Claude Code 的 PermissionRequest hook（mod/officecrew-permissoes/hooks/permission-hook.mjs，经由插件
// officecrew-permissoes 或 npm run hooks:install）把每个请求发到 POST /api/permissions，并在 GET /api/permissions/:id/wait（long-poll）等待决定。
// 页面在 POST /api/permissions/:id/decision 应答。注册表：
// - 只有当有本地页面打开且会话已知时才接受请求（否则 hook 立即退出，
//   终端照常工作）；
// - 把请求发布到代理上（AgentInfo.permission，经由 Office），并在动态流中提示；
// - 把决定交给 hook（allow/deny，或 AskUserQuestion 的回答），或者不作决定而释放它
//   （"在终端里应答"）；
// - 丢弃孤立请求：hook 超时、hook 已死（没有人在等）、代理
//   已离开，以及已在终端中应答的请求（tool_result 会出现在 transcript 中）。
//
// Codex 使用相同的路由（mod/officecrew-codex/hook.mjs 的 PermissionRequest hook，带 `provider: "codex"` 和
// 请求体中的账号）。区别：代理按 thread（agent_id ?? session_id）在 Codex 代理中匹配；没有
// 建议也没有提问；拒绝只能带原因（不能中断）；不在 transcript 中查找回答（Codex 的
// 终端只在 hook 结束后才请求批准，所以它等待期间那里永远不会给出回答）。
import { randomBytes } from 'node:crypto';
import { describeTool, maskSecrets, truncate } from '../../shared/activity';
import { ANSWER_OTHER_MAX, answerSummary, ASK_TOOL, checkAnswers } from '../../shared/answers';
import type { Activity, AgentInfo, PermissionAnswer, PermissionDecision, PermissionRequestInfo, PermissionSuggestionInfo } from '../../shared/types';
import { errMsg, log } from '../log';
import { toolView } from '../sources/terminal';
import { codexToolView } from './codex';
import { callSignature, scanToolCall } from './transcript';
import { tr } from '../../shared/i18n';

/** hook 默认的等待时长（它会在 `timeout_ms` 中发送自己的值）。 */
export const DEFAULT_TIMEOUT_MS = 300_000;
export const MIN_TIMEOUT_MS = 5_000;
export const MAX_TIMEOUT_MS = 24 * 60 * 60_000;
/** hook 超时之后、请求自动消失之前的宽限时间。 */
export const EXPIRY_GRACE_MS = 5_000;
/** 一次 long-poll 的最长响应时间（随后 hook 会再次询问）。 */
export const WAIT_MAX_MS = 25_000;
/** 超过此时间没有任何 hook 在等待 = hook 已死（被取消、超时、会话中断）。 */
export const ORPHAN_MS = 8_000;
/** 为处于两次等待之间的 hook 保留的决定，供它回来取。 */
export const RESOLVED_KEEP_MS = 30_000;
/** 同一个请求两次检查 transcript 之间的最小间隔。 */
export const SCAN_EVERY_MS = 1_000;
/** 原本在等待（对话框已打开）的主代理超过此时间不再等待：已在终端中应答。 */
export const LEFT_WAITING_MS = 3_000;
export const MAX_PENDING = 32;
/**
 * 长时间等待（OFFICECREW_PERMISSION_TIMEOUT 高于默认值）且超过此时间没有任何可应答的页面，
 * 也没有之后可能接入的手机：请求交回终端（否则它会在无人看得见的地方停留最长 24 小时；
 * 对后台子代理，终端只在 hook 结束后才显示对话框）。
 */
export const UNWATCHED_MS = 5 * 60_000;

const DESTINATIONS = new Set(['session', 'localSettings', 'projectSettings', 'userSettings']);
const MAX_SUGGESTIONS = 4;
const MAX_MESSAGE = 1_000;
const RULE_MAX = 160;
/** `answer` 决定中的回答数（AskUserQuestion 最多 4 个问题）。 */
const MAX_ANSWERS = 4;

/** 注册表用到的 Office 部分（最小接口：便于测试）。 */
export interface OfficeLike {
  get(id: string): AgentInfo | undefined;
  list(): AgentInfo[];
  markDirty(): void;
  addActivity(id: string, activity: Activity, current: boolean, opts?: { feed?: boolean }): void;
  /** "请求权限"或"有一个问题"的通知（与状态里"需要你"的通知做同样的去重）。 */
  noticePermission(id: string, what: string, kind?: 'permission' | 'question'): void;
}

export interface RegistryOptions {
  office: OfficeLike;
  /** 已连接的本地页面数（Hub.localSize）：一个都没有时，请求不会从终端转走。 */
  viewers: () => number;
  /** 尚未打开的页面可能稍后应答（已登录并开启 `permissions` 的手机）。 */
  answerLater?: () => boolean;
  /** 在场代理的 transcript（ClaudeWatcher.transcriptPathOf）。 */
  transcriptPathOf?: (agentId: string) => string | undefined;
  /**
   * Codex hook 请求对应的 Codex 账号（AgentInfo.account），由它发送的 CODEX_HOME 目录确定
   * （hook 计算出的 basename 不认识加了后缀的 id，例如 ".codex~2"）。undefined = 采用 hook 给出的账号。
   */
  codexAccount?: (account: string | undefined, codexHome: string | undefined) => string | undefined;
  /** 对演示的虚构请求作出决定（Office.decideDemoPermission）；true = 它属于演示。 */
  demoDecide?: (id: string, d: PermissionDecision) => boolean;
  /** 演示的虚构请求详情（快照中已包含）。 */
  demoDetail?: (id: string) => PermissionRequestInfo | undefined;
  now?: () => number;
  /** 内部时钟的间隔（start）。 */
  tickMs?: number;
  orphanMs?: number;
  resolvedKeepMs?: number;
  maxPending?: number;
}

export type SkipReason = 'no-viewers' | 'unknown-session' | 'unsupported-tool' | 'too-many';
export type RegisterResult = { id: string; expiresAt: number } | { skip: SkipReason };
export type ReleaseReason = 'terminal' | 'answered' | 'expired' | 'orphan' | 'gone' | 'unwatched' | 'shutdown';

/**
 * hook 一次等待的响应。`answer`：按位置排列的回答（hook 会把它们替换为它从
 * Claude Code 收到的 AskUserQuestion 原始文本）。
 */
export type WaitResult =
  | { status: 'pending' }
  | { status: 'decided'; behavior: 'allow' | 'deny'; message?: string; interrupt?: boolean; suggestion?: number }
  | { status: 'decided'; behavior: 'answer'; answers: PermissionAnswer[] }
  | { status: 'released'; reason: ReleaseReason };

/**
 * invalid = 未知的规则建议；invalid-answer = 与请求类型不匹配的决定（提问只能用
 * `answer` 回答，且只能用它）或与问题不符的回答；unsupported = Codex 不接受
 * （中断或"始终允许"）。
 */
export type DecideResult = 'ok' | 'not-found' | 'conflict' | 'invalid' | 'invalid-answer' | 'unsupported';

/** 来自 hook 的请求体校验错误（转为 400）。 */
export class InvalidRequest extends Error {}

interface Waiter {
  done: (r: WaitResult) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** AskUserQuestion 某个问题的原始格式：用于校验按位置返回的回答。 */
interface AskFormat {
  multiSelect: boolean;
  /** 原始问题有多少个选项（包括 OfficeCrew 不显示的那些）。 */
  options: number;
}

interface Pending {
  /** 完整版本（含 `input`）：GET /api/permissions/:id。 */
  info: PermissionRequestInfo;
  /** Codex 的请求（不在 transcript 中查找回答）。 */
  codex?: boolean;
  /** 提问（AskUserQuestion）：`tool_input.questions` 的格式，按位置（undefined = 输入无效）。 */
  askFormat?: Array<AskFormat | undefined>;
  agentId: string;
  sessionId: string;
  /** hook 的 agent_id（子代理的请求）。 */
  hookAgentId?: string;
  signature: string;
  toolUseId?: string;
  lastScanAt: number;
  /** 会话记录已显示主代理在等待（对话框已在终端中打开）。 */
  sawWaiting?: boolean;
  /** 它从何时起不再等待（在曾经等待之后）。 */
  notWaitingSince?: number;
  waiters: Set<Waiter>;
  /** 从何时起没有 hook 在等待。 */
  idleSince: number;
  outcome?: Exclude<WaitResult, { status: 'pending' }>;
  resolvedAt?: number;
}

type Rec = Record<string, unknown>;

function rec(v: unknown): Rec | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : undefined;
}

function shortStr(v: unknown, max: number): string | undefined {
  return typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : undefined;
}

function isIndex(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0;
}

/** 用 `answer` 回答的请求（AskUserQuestion 的问题；Codex 不会通过 hook 发送它们）。 */
function isQuestion(info: { tool: string; provider?: string }): boolean {
  return info.tool === ASK_TOOL && info.provider !== 'codex';
}

/** Codex 不接受中断，也不接受"始终允许"（它的 hook 只能批准或带原因拒绝）。 */
function unsupportedByCodex(info: PermissionRequestInfo, d: PermissionDecision): boolean {
  return info.provider === 'codex' && (d.interrupt === true || d.suggestion !== undefined);
}

/**
 * 决定与请求类型不匹配：`answer` 只适用于提问，而提问不能在缺少回答的情况下批准
 * （拒绝和"在终端里应答"对两者都适用）。
 */
function wrongKind(info: PermissionRequestInfo, d: PermissionDecision): boolean {
  return d.behavior === 'answer' ? !isQuestion(info) || !info.questions?.length : d.behavior === 'allow' && isQuestion(info);
}

/** AskUserQuestion 各问题的原始格式，按位置。 */
function askFormat(raw: unknown): Array<AskFormat | undefined> {
  if (!Array.isArray(raw)) return [];
  return raw.map((q) => {
    const r = rec(q);
    return r ? { multiSelect: r.multiSelect === true, options: Array.isArray(r.options) ? r.options.length : 0 } : undefined;
  });
}

/** 原始请求中真正的问题（含文本）：它们都必须出现在办公室里，才能在那里回答。 */
function askCount(raw: unknown): number {
  if (!Array.isArray(raw)) return 0;
  return raw.filter((q) => {
    const text = rec(q)?.question;
    return typeof text === 'string' && !!text.trim();
  }).length;
}

/** 回答符合问题的原始格式（选项位置与选择数量）。 */
function fitsFormat(f: AskFormat | undefined, a: PermissionAnswer): boolean {
  if (!f) return false;
  const options = a.options ?? [];
  if (options.some((i) => i >= f.options)) return false;
  return f.multiSelect || options.length + (a.other ? 1 : 0) === 1;
}

/** 仍可接收请求的代理（未离开也未完成）。 */
function present(a: AgentInfo | undefined): a is AgentInfo {
  return !!a && a.status !== 'offline' && a.status !== 'done';
}

/** 由 {toolName, ruleContent} 生成 "Bash(npm test:*)"。 */
function ruleText(raw: unknown): string | undefined {
  const r = rec(raw);
  const tool = shortStr(r?.toolName, 200);
  if (!tool) return undefined;
  const content = typeof r?.ruleContent === 'string' && r.ruleContent.trim() ? r.ruleContent : undefined;
  return truncate(maskSecrets(content ? `${tool}(${content})` : tool), RULE_MAX);
}

/**
 * OfficeCrew 提供的"始终允许"建议：只接受 `behavior: "allow"` 且指向已知目标的 `addRules`。
 * 页面按位置选择，hook 应用它从 Claude Code 收到的原始建议
 * （服务器绝不自行编造规则）。
 */
export function pickSuggestions(raw: unknown): PermissionSuggestionInfo[] {
  if (!Array.isArray(raw)) return [];
  const out: PermissionSuggestionInfo[] = [];
  raw.forEach((s, index) => {
    const r = rec(s);
    if (!r || r.type !== 'addRules' || r.behavior !== 'allow' || typeof r.destination !== 'string' || !DESTINATIONS.has(r.destination)) return;
    const rules = Array.isArray(r.rules) ? r.rules.map(ruleText).filter((x): x is string => !!x) : [];
    if (!rules.length || out.length >= MAX_SUGGESTIONS) return;
    out.push({ index, rules: rules.slice(0, 4), destination: r.destination });
  });
  return out;
}

/**
 * 把待处理请求放进快照中的代理（Office 已克隆的副本）。只要有请求，代理就
 * 显示为 'waiting'——包括后台子代理，它的对话框只在终端中、且要等 hook
 * 应答后才出现（Claude Code 的会话记录并不说明它在等待）。
 */
export function applyPermission(a: AgentInfo, p: PermissionRequestInfo | undefined): AgentInfo {
  if (!p || !present(a)) return a;
  a.permission = p;
  if (a.status !== 'waiting') {
    a.status = 'waiting';
    a.statusSince = p.createdAt;
  }
  a.waitingFor ??= isQuestion(p) ? tr('responder uma pergunta') : p.provider === 'codex' ? tr('aprovar um comando') : tr('aprovar uma permissão');
  return a;
}

/**
 * 校验 hook 的 JSON（与 Claude Code 通过 stdin 交给它的一致，含 hook 的 `timeout_ms`）。Codex 的 hook 还会发送
 * `provider: "codex"`、账号（`account`，CODEX_HOME 的 basename）及其路径（`codexHome`）；在它那里
 * `agent_id` 是子代理的 thread（`session_id` 则是根 thread）。
 */
export function parseHookInput(raw: unknown): {
  provider?: 'codex';
  account?: string;
  codexHome?: string;
  sessionId: string;
  agentId?: string;
  agentType?: string;
  cwd?: string;
  tool: string;
  input: Rec;
  suggestions: unknown;
  timeoutMs: number;
} {
  const r = rec(raw);
  const sessionId = shortStr(r?.session_id, 200);
  const tool = shortStr(r?.tool_name, 200);
  if (!r || !sessionId || !tool) throw new InvalidRequest(tr('esperado o JSON do hook PermissionRequest (session_id e tool_name)'));
  const t = typeof r.timeout_ms === 'number' && Number.isFinite(r.timeout_ms) ? r.timeout_ms : DEFAULT_TIMEOUT_MS;
  const codex = r.provider === 'codex';
  return {
    ...(codex ? { provider: 'codex' as const, account: shortStr(r.account, 200), codexHome: shortStr(r.codexHome, 4_096) } : {}),
    sessionId,
    agentId: shortStr(r.agent_id, 200),
    agentType: shortStr(r.agent_type, 120),
    cwd: shortStr(r.cwd, 4_096),
    tool,
    input: rec(r.tool_input) ?? {},
    suggestions: codex ? undefined : r.permission_suggestions,
    timeoutMs: Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, t)),
  };
}

/**
 * `answer` 决定中的回答：最多 MAX_ANSWERS 条，每条含问题位置、选项位置
 * （互不相同；按升序排列）和/或自由文本（已 trim，最多 ANSWER_OTHER_MAX）。它们是否与请求的问题
 * 匹配，由注册表（decide）来校验。
 */
function parseAnswers(raw: unknown): PermissionAnswer[] | undefined {
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_ANSWERS) return undefined;
  const out: PermissionAnswer[] = [];
  for (const item of raw) {
    const r = rec(item);
    if (!r || !isIndex(r.question)) return undefined;
    const a: PermissionAnswer = { question: r.question };
    if (r.options !== undefined) {
      if (!Array.isArray(r.options) || !r.options.every(isIndex) || new Set(r.options).size !== r.options.length) return undefined;
      if (r.options.length) a.options = (r.options as number[]).slice().sort((x, y) => x - y);
    }
    if (r.other !== undefined) {
      if (typeof r.other !== 'string') return undefined;
      const other = r.other.trim();
      if (other.length > ANSWER_OTHER_MAX) return undefined;
      if (other) a.other = other;
    }
    out.push(a);
  }
  return out;
}

/** 来自页面的决定的请求体。 */
export function parseDecision(raw: unknown): PermissionDecision | undefined {
  const r = rec(raw);
  if (r?.behavior === 'answer') {
    const answers = parseAnswers(r.answers);
    return answers ? { behavior: 'answer', answers } : undefined;
  }
  if (!r || (r.behavior !== 'allow' && r.behavior !== 'deny' && r.behavior !== 'terminal')) return undefined;
  const d: PermissionDecision = { behavior: r.behavior };
  if (r.behavior === 'deny') {
    if (typeof r.message === 'string' && r.message.trim()) d.message = r.message.trim().slice(0, MAX_MESSAGE);
    if (r.interrupt === true) d.interrupt = true;
  }
  if (r.behavior === 'allow' && r.suggestion !== undefined) {
    if (typeof r.suggestion !== 'number' || !Number.isInteger(r.suggestion) || r.suggestion < 0) return undefined;
    d.suggestion = r.suggestion;
  }
  return d;
}

export class PermissionRegistry {
  private pending = new Map<string, Pending>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private seq = 0;
  private readonly now: () => number;
  private readonly orphanMs: number;
  private readonly resolvedKeepMs: number;
  private readonly maxPending: number;
  /** 从何时起没有任何可应答的页面（null = 有）。 */
  private unwatchedSince: number | null = null;

  constructor(private readonly opts: RegistryOptions) {
    this.now = opts.now ?? Date.now;
    this.orphanMs = opts.orphanMs ?? ORPHAN_MS;
    this.resolvedKeepMs = opts.resolvedKeepMs ?? RESOLVED_KEEP_MS;
    this.maxPending = opts.maxPending ?? MAX_PENDING;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      try {
        this.tick();
      } catch (err) {
        log.warnOnce(`permissions-tick:${errMsg(err)}`, tr('Pedidos de permissão: falha no relógio ({0}).', [errMsg(err)]));
      }
    }, this.opts.tickMs ?? 500);
    this.timer.unref?.();
  }

  /** 停止时钟并释放所有正在等待者（hook 会在没有决定的情况下退出）。 */
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const p of this.pending.values()) if (!p.outcome) this.release(p, 'shutdown');
  }

  /** 未结束（尚无决定）的请求数。 */
  get size(): number {
    let n = 0;
    for (const p of this.pending.values()) if (!p.outcome) n++;
    return n;
  }

  /**
   * 注册来自 hook 的请求。`{skip}` = 不转走（hook 立即退出，终端继续）：
   * 办公室无法完整显示的提问、没有人在看、未知会话或请求过多。
   * 请求体无效：抛出 InvalidRequest。
   */
  register(raw: unknown): RegisterResult {
    const req = parseHookInput(raw);
    const codex = req.provider === 'codex';
    const desc = codex ? codexToolView(req.tool, req.input, req.cwd) : describeTool(req.tool, req.input);
    const questions = 'questions' in desc ? desc.questions : undefined;
    const ask = isQuestion(req);
    // 提问：所有问题都必须出现在办公室里（hook 只有在每个问题都有回答时才应答）。
    if (ask && (!questions?.length || questions.length !== askCount(req.input.questions))) return { skip: 'unsupported-tool' };
    if (this.opts.viewers() <= 0) return { skip: 'no-viewers' };
    const target = codex
      ? this.resolveCodexAgent(req.sessionId, req.agentId, req.agentType, this.opts.codexAccount?.(req.account, req.codexHome) ?? req.account)
      : this.resolveAgent(req.sessionId, req.agentId, req.agentType);
    if (!target) return { skip: 'unknown-session' };
    if (this.size >= this.maxPending) return { skip: 'too-many' };

    const now = this.now();
    const id = `p-${now.toString(36)}-${++this.seq}-${randomBytes(9).toString('base64url')}`;
    // Codex：标题、摘要和参数使用它的工具名（permissions/codex.ts）。
    const view = 'title' in desc ? desc : toolView(req.tool, req.input, req.cwd);
    const info: PermissionRequestInfo = { id, tool: req.tool, title: view.title, text: desc.text, icon: desc.icon, createdAt: now, expiresAt: now + req.timeoutMs };
    if (codex) info.provider = 'codex';
    if (view.input) info.input = view.input;
    if (view.inputKind) info.inputKind = view.inputKind;
    if (target.subagent) info.subagent = target.subagent;
    const suggestions = pickSuggestions(req.suggestions);
    if (suggestions.length) info.suggestions = suggestions;
    if (ask) info.questions = questions;

    const p: Pending = {
      info,
      agentId: target.id,
      sessionId: req.sessionId,
      signature: codex ? '' : callSignature(req.tool, req.input),
      lastScanAt: 0,
      waiters: new Set(),
      idleSince: now,
    };
    if (codex) p.codex = true;
    if (req.agentId) p.hookAgentId = req.agentId;
    if (ask) p.askFormat = askFormat(req.input.questions);
    this.pending.set(id, p);

    const by = target.subagent ? tr(' (subagente {0})', [target.subagent]) : '';
    const first = info.questions?.[0]?.question;
    if (first) {
      const all = info.questions!.map((q) => q.question).join(' · ');
      this.opts.office.addActivity(target.id, { id: `${target.id}#perm:${id}`, at: now, kind: 'wait', icon: '❓', text: truncate(tr('Pergunta: {0}', [first]), 46), detail: truncate(all, 300), tool: 'PermissionRequest' }, false);
      this.opts.office.noticePermission(target.id, `${truncate(first, 120)}${by}`, 'question');
    } else {
      this.opts.office.addActivity(target.id, { id: `${target.id}#perm:${id}`, at: now, kind: 'wait', icon: '🔐', text: truncate(tr('Pede permissão: {0}', [desc.text]), 46), detail: view.title, tool: 'PermissionRequest' }, false);
      this.opts.office.noticePermission(target.id, `${desc.text}${by}`);
    }
    this.opts.office.markDirty();
    return { id, expiresAt: info.expiresAt + EXPIRY_GRACE_MS };
  }

  /** 未结束请求的完整详情（含参数），或 undefined。 */
  detail(id: string): PermissionRequestInfo | undefined {
    const p = this.pending.get(id);
    if (p && !p.outcome) return { ...p.info, ...this.queueOf(p) };
    return this.opts.demoDetail?.(id);
  }

  /**
   * 每个代理最旧的请求（不含 `input`，它只在详情中返回），以及排在它后面
   * 等待的请求数。这是 Office 放进快照的内容。
   */
  snapshot(): Map<string, PermissionRequestInfo> {
    const out = new Map<string, PermissionRequestInfo>();
    const counts = new Map<string, number>();
    for (const p of this.pending.values()) {
      if (p.outcome) continue;
      counts.set(p.agentId, (counts.get(p.agentId) ?? 0) + 1);
      if (out.has(p.agentId)) continue;
      const { input: _input, inputKind: _kind, ...info } = p.info;
      out.set(p.agentId, info);
    }
    for (const [agentId, info] of out) {
      const n = (counts.get(agentId) ?? 1) - 1;
      if (n > 0) info.queued = n;
    }
    return out;
  }

  /**
   * 等待某个请求的决定，最多 `ms` 毫秒。undefined = 未知 id（hook 放弃）。`cancel`
   * 结束等待（连接已关闭）。已作出的决定会立即返回。
   */
  wait(id: string, ms: number): { result: Promise<WaitResult>; cancel: () => void } | undefined {
    const p = this.pending.get(id);
    if (!p) return undefined;
    if (p.outcome) {
      const outcome = p.outcome;
      // 已交付：无需再保存。
      this.pending.delete(id);
      return { result: Promise.resolve(outcome), cancel: () => {} };
    }
    let waiter: Waiter | undefined;
    const result = new Promise<WaitResult>((done) => {
      const timer = setTimeout(() => this.dropWaiter(p, waiter!, { status: 'pending' }), Math.max(0, Math.min(ms, WAIT_MAX_MS)));
      timer.unref?.();
      waiter = { done, timer };
      p.waiters.add(waiter);
    });
    return { result, cancel: () => waiter && this.dropWaiter(p, waiter) };
  }

  /** 页面的决定。演示请求转给 `demoDecide`（提问适用相同规则）。 */
  decide(id: string, d: PermissionDecision): DecideResult {
    const p = this.pending.get(id);
    if (!p) {
      const demo = this.opts.demoDetail?.(id);
      if (demo && unsupportedByCodex(demo, d)) return 'unsupported';
      if (demo && (wrongKind(demo, d) || (d.behavior === 'answer' && !checkAnswers(demo.questions ?? [], d.answers)))) return 'invalid-answer';
      return this.opts.demoDecide?.(id, d) ? 'ok' : 'not-found';
    }
    if (p.outcome) return 'conflict';
    if (unsupportedByCodex(p.info, d)) return 'unsupported';
    if (d.suggestion !== undefined && !p.info.suggestions?.some((s) => s.index === d.suggestion)) return 'invalid';
    if (d.behavior === 'terminal') {
      this.release(p, 'terminal');
      return 'ok';
    }
    if (wrongKind(p.info, d)) return 'invalid-answer';
    if (d.behavior === 'answer') return this.answer(p, d.answers);
    const outcome: WaitResult = { status: 'decided', behavior: d.behavior };
    if (d.message) outcome.message = d.message;
    if (d.interrupt) outcome.interrupt = true;
    if (d.suggestion !== undefined) outcome.suggestion = d.suggestion;
    this.resolve(p, outcome);
    const now = this.now();
    const act: Activity =
      d.behavior === 'allow'
        ? { id: `${p.agentId}#perm-ok:${id}`, at: now, kind: 'other', icon: '✅', text: d.suggestion !== undefined ? tr('Aprovado no OfficeCrew (sempre permitir)') : tr('Aprovado no OfficeCrew'), detail: p.info.title, tool: 'PermissionRequest' }
        : { id: `${p.agentId}#perm-no:${id}`, at: now, kind: 'wait', icon: '🚫', text: tr('Recusado no OfficeCrew'), detail: d.message ? `${p.info.title} — ${d.message}` : p.info.title, tool: 'PermissionRequest' };
    this.opts.office.addActivity(p.agentId, act, false);
    return 'ok';
  }

  /**
   * AskUserQuestion 的回答：每个显示出来的问题恰好回答一次，使用它自己的
   * 选项，并且还要对照原始格式校验（hook 正是按位置找到对应文本的）。
   */
  private answer(p: Pending, raw: PermissionAnswer[] | undefined): DecideResult {
    const questions = p.info.questions ?? [];
    const answers = checkAnswers(questions, raw);
    if (!answers || answers.some((a) => !fitsFormat(p.askFormat?.[a.question], a))) return 'invalid-answer';
    this.resolve(p, { status: 'decided', behavior: 'answer', answers });
    const act: Activity = { id: `${p.agentId}#perm-answer:${p.info.id}`, at: this.now(), kind: 'other', icon: '💬', text: tr('Respondido no OfficeCrew'), detail: answerSummary(questions, answers), tool: 'PermissionRequest' };
    this.opts.office.addActivity(p.agentId, act, false);
    return 'ok';
  }

  /** 时钟：过期、孤立请求、代理离开、终端中的应答，以及已交付决定的清理。 */
  tick(): void {
    const now = this.now();
    this.unwatchedSince = this.opts.viewers() > 0 ? null : (this.unwatchedSince ?? now);
    const unwatched = this.unwatchedSince !== null && now - this.unwatchedSince >= UNWATCHED_MS && !this.opts.answerLater?.();
    for (const [id, p] of this.pending) {
      if (p.outcome) {
        if (now - (p.resolvedAt ?? now) >= this.resolvedKeepMs) this.pending.delete(id);
        continue;
      }
      if (now >= p.info.expiresAt + EXPIRY_GRACE_MS) this.release(p, 'expired');
      else if (!p.waiters.size && now - p.idleSince >= this.orphanMs) this.release(p, 'orphan');
      else if (!present(this.opts.office.get(p.agentId))) this.release(p, 'gone');
      else if (unwatched && p.info.expiresAt - p.info.createdAt > DEFAULT_TIMEOUT_MS) this.release(p, 'unwatched');
      // Codex 的终端只在 hook 结束后才请求批准：那里没有可查找的回答。
      else if (p.codex) continue;
      else if (now - p.lastScanAt >= SCAN_EVERY_MS && this.answeredInTerminal(p, now)) this.release(p, 'answered');
      else if (this.leftWaiting(p, now)) this.release(p, 'answered');
    }
  }

  // ---------------------------------------------------------------- 内部实现

  private resolveAgent(sessionId: string, agentId?: string, agentType?: string): { id: string; subagent?: string } | undefined {
    const office = this.opts.office;
    if (agentId) {
      const subId = `${sessionId}:${agentId}`;
      const sub = office.get(subId);
      if (present(sub) && sub.provider !== 'codex') return { id: subId };
    }
    const main = office.list().find((a) => a.kind === 'main' && a.provider !== 'codex' && a.sessionId === sessionId && a.status !== 'offline');
    if (!main) return undefined;
    return agentId ? { id: main.id, subagent: agentType ?? tr('subagente') } : { id: main.id };
  }

  /**
   * 请求对应的 Codex 代理：thread 为 `agent_id ?? session_id` 的那个（子代理有自己的 thread；主代理是
   * 根 thread）。账号只用于区分（thread id 是 UUID）。OfficeCrew 不显示的子代理：请求交给
   * 主代理，并带上它的类型。
   */
  private resolveCodexAgent(sessionId: string, agentId: string | undefined, agentType: string | undefined, account: string | undefined): { id: string; subagent?: string } | undefined {
    const find = (thread: string): AgentInfo | undefined => {
      const found = this.opts.office.list().filter((a) => a.provider === 'codex' && a.sessionId === thread && present(a));
      return found.find((a) => a.account === account) ?? found[0];
    };
    const sub = agentId && agentId !== sessionId ? agentId : undefined;
    const own = sub ? find(sub) : undefined;
    if (own) return { id: own.id };
    const main = find(sessionId);
    if (!main) return undefined;
    return sub ? { id: main.id, subagent: agentType ?? tr('subagente') } : { id: main.id };
  }

  private queueOf(p: Pending): { queued?: number } {
    // 按到达顺序（Map 的顺序），而不是 createdAt：同一毫秒的两个请求会并列，彼此都会被算作
    // "排在它后面"。
    let n = 0;
    let after = false;
    for (const o of this.pending.values()) {
      if (o === p) after = true;
      else if (after && !o.outcome && o.agentId === p.agentId) n++;
    }
    return n ? { queued: n } : {};
  }

  /** 该调用的 tool_result 是否已出现在 transcript 中（在终端里应答了）？永不抛异常。 */
  private answeredInTerminal(p: Pending, now: number): boolean {
    p.lastScanAt = now;
    // OfficeCrew 不跟踪的子代理（请求显示在主代理上）：它的 transcript 未知，
    // 主代理的又没有该调用；只剩过期和孤立两种处理。
    if (p.hookAgentId && p.agentId !== `${p.sessionId}:${p.hookAgentId}`) return false;
    const path = this.opts.transcriptPathOf?.(p.agentId);
    if (!path) return false;
    try {
      const r = scanToolCall(path, { tool: p.info.tool, signature: p.signature, knownId: p.toolUseId, createdAt: p.info.createdAt });
      if (r.toolUseId) p.toolUseId = r.toolUseId;
      return r.answered;
    } catch {
      return false;
    }
  }

  /**
   * 终端应答的备用判断，只用于在 transcript 中没找到该调用的主代理请求：
   * 会话记录先显示对话框已打开（'waiting'），随后超过 LEFT_WAITING_MS 不再显示。
   * （若找到了调用，则只看 tool_result：同一代理连续请求时，两个对话框之间
   * 会经过 'busy'。）
   */
  private leftWaiting(p: Pending, now: number): boolean {
    if (p.hookAgentId || p.toolUseId) return false;
    const a = this.opts.office.get(p.agentId);
    if (a?.kind !== 'main') return false;
    if (a.status === 'waiting') {
      p.sawWaiting = true;
      delete p.notWaitingSince;
      return false;
    }
    if (!p.sawWaiting) return false;
    p.notWaitingSince ??= now;
    return now - p.notWaitingSince >= LEFT_WAITING_MS;
  }

  private dropWaiter(p: Pending, w: Waiter, result?: WaitResult): void {
    if (!p.waiters.delete(w)) return;
    clearTimeout(w.timer);
    if (!p.waiters.size) p.idleSince = this.now();
    if (result) w.done(result);
  }

  private resolve(p: Pending, outcome: Exclude<WaitResult, { status: 'pending' }>): void {
    p.outcome = outcome;
    p.resolvedAt = this.now();
    const delivered = p.waiters.size > 0;
    for (const w of [...p.waiters]) this.dropWaiter(p, w, outcome);
    // 若已交付给等待者：立即消失；否则保留到 hook 回来（或 RESOLVED_KEEP_MS）。
    if (delivered) this.pending.delete(p.info.id);
    this.opts.office.markDirty();
  }

  private release(p: Pending, reason: ReleaseReason): void {
    this.resolve(p, { status: 'released', reason });
  }
}

// Claude Code 的 agent 来源（AgentSource 'claude'，见 sources/source.ts）。
// 观察所有账号中 Claude Code 打开（OPEN）的会话，并喂给 Office：
// 会话注册表（状态）、会话 transcript（活动、任务、数字）以及
// 子 agent（<sessão>/subagents/ 中的文件，包括 workflow 的）。
//
// 性能：约 1 秒的轮询只碰会话注册表、打开会话的 transcript 以及这些会话的
// subagents/ 目录（绝不碰旧 transcript 的存档）。
// fs.watch 只是一个加速器（在挂载 macOS bind mount 的 Docker 中事件可能收不到）。
import { existsSync, readdirSync, readFileSync, statSync, watch, type FSWatcher } from 'node:fs';
import { join } from 'node:path';
import { SPECIAL } from '../../shared/activity';
import type { Activity, AgentStatus, SourceInfo } from '../../shared/types';
import type { AccountsService } from '../accounts/service';
import { errMsg, log } from '../log';
import type { Office, TranscriptSummary } from '../model/office';
import { compareVersions, registryStatus, RegistryReader, SHELL_STATUS_VERSION, type RegistryEntry } from './registry';
import { SHELL_FALLBACK_MAX_AGE_MS, ShellTracker, toShellJob, type ShellFinish } from './shells';
import type { AgentSource } from './source';
import {
  BOOT_RECENT_MS,
  concludedByIdle,
  PENDING_TOOL_TIMEOUT_MS,
  listSubagentFiles,
  parseJournal,
  readSubagentMeta,
  sessionDirOf,
  subagentRole,
  type JournalAgent,
  type SubagentFile,
  type SubagentMeta,
} from './subagents';
import { FileTail } from './tail';
import {
  createTranscriptState,
  mergePrefix,
  parseLine,
  scanPrefix,
  titleOf,
  type LineResult,
  type ParseContext,
  type ShellEvent,
  type SpawnInfo,
  type TranscriptSignal,
  type TranscriptState,
} from './transcript';
import { tr } from '../../shared/i18n';

export interface WatcherOptions {
  accounts: AccountsService;
  office: Office;
  inDocker: boolean;
  now?: () => number;
  pollMs?: number;
  /** 打开会话时读取每个 transcript 末尾的多少内容（默认 1 MB）。 */
  tailBytes?: number;
  isAlive?: (pid: number) => boolean;
  /** 关闭 fs.watch（测试用）。 */
  watch?: boolean;
}

/** cwd -> projects/ 中的目录名（所有非字母数字字符都变成 "-"）。 */
export function encodeCwd(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-');
}

/** 注册表中没有状态（旧版本）：根据 transcript 推断。 */
function statusFromTranscript(state: TranscriptState, now: number): AgentStatus {
  if (state.ended) return 'idle';
  return state.lastAt !== undefined && now - state.lastAt < 90_000 ? 'working' : 'idle';
}

/** 把一个信号应用到 shell 跟踪器；有 job 结束时返回它的结束信息。 */
function applyShellSignal(shells: ShellTracker, owner: string, sig: TranscriptSignal, at: number): ShellFinish | undefined {
  switch (sig.type) {
    case 'shellStart':
      shells.start(owner, sig.shell);
      return undefined;
    case 'shellResult':
      shells.result(sig.toolUseId, { taskId: sig.taskId, error: sig.error, at });
      return undefined;
    case 'turnEnd':
      shells.endForeground(owner, at);
      return undefined;
    case 'notification':
      return shells.notify({ toolUseId: sig.toolUseId, taskId: sig.taskId, status: sig.status, summary: sig.summary, at });
    case 'stopped':
      return shells.stop(sig.taskId, at);
    default:
      return undefined;
  }
}

interface SubTracker {
  agentId: string;
  id: string;
  file: SubagentFile;
  meta?: SubagentMeta;
  tail: FileTail;
  state: TranscriptState;
}

interface SessionTracker {
  key: string;
  accountId: string;
  dir: string;
  entry: RegistryEntry;
  sessionId: string;
  transcriptPath?: string;
  nextResolveAt: number;
  tail?: FileTail;
  state: TranscriptState;
  customTitleFile?: string;
  subs: Map<string, SubTracker>;
  /** 已见过、且不在办公室中的子 agent 文件：已知大小。 */
  known: Map<string, number>;
  spawns: Map<string, SpawnInfo & { owner: string }>;
  launched: Map<string, { agentId?: string; runId?: string }>;
  taskToTool: Map<string, string>;
  runToTool: Map<string, string>;
  finishedTools: Set<string>;
  finishedAgents: Set<string>;
  finishedRuns: Set<string>;
  journals: Map<string, { size: number; agents: Map<string, JournalAgent> }>;
  /** 该会话的主 agent 和子 agent 正在等待的 shell（Bash/Monitor）。 */
  shells: ShellTracker;
  workflowAgents: number;
  lastSubScanAt: number;
  /** subagents 目录是否已经被至少扫描过一次。 */
  scanned: boolean;
  watchers: FSWatcher[];
  /** subagents/ 目录的 fs.watch 是否已装好（它可能在 transcript 之后才出现）。 */
  watchingSubs: boolean;
  /** 会话从注册表中消失的时间。 */
  missingSince?: number;
  /** 注册表（会写入 "shell" 的版本）从何时起说 "idle"。 */
  idleSince?: number;
}

const MAX_SET = 2_000;
/** “收到后台结果”活动的文本（一条 <task-notification> 的投递）。 */
const BACKGROUND_RESULT_TEXT = SPECIAL.backgroundResult().text;
/** 从主 transcript 开头恢复的活动，用于长时间线。 */
const PREFIX_HISTORY = 120;
/** 会话需要离开注册表多久才被视为已结束。 */
const CLOSE_AFTER_MISSING_MS = 1_500;
/**
 * 注册表为 "idle"（来自会写入 "shell" 的版本）持续这么久 = 没有后台 shell 在跑；
 * 这段宽限覆盖仍在发往 transcript 的结束通知。
 */
const IDLE_CLEARS_SHELLS_MS = 30_000;

function addBounded(set: Set<string>, v: string): void {
  set.add(v);
  if (set.size > MAX_SET) set.delete(set.values().next().value as string);
}

/** 一行失败不会丢弃 tail 已消费的其他行。 */
function parseWatchedLine(state: TranscriptState, line: string, ctx: ParseContext): LineResult {
  try {
    return parseLine(state, line, ctx);
  } catch (err) {
    log.warnOnce(`line:${ctx.idPrefix}:${errMsg(err)}`, tr('Linha do transcript de {0} ignorada: {1}', [ctx.idPrefix, errMsg(err)]));
    return { activities: [], signals: [], changed: false, at: ctx.now };
  }
}

export class ClaudeWatcher implements AgentSource {
  readonly provider = 'claude' as const;
  private readers = new Map<string, RegistryReader>();
  private sessions = new Map<string, SessionTracker>();
  private sourceInfo = new Map<string, SourceInfo>();
  private dirWatchers = new Map<string, FSWatcher>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private kick: ReturnType<typeof setTimeout> | null = null;
  private lastPollAt = 0;
  private prefixChain: Promise<void> = Promise.resolve();
  private readonly now: () => number;
  private readonly tailBytes: number;
  private readonly useWatch: boolean;
  private stopped = false;
  /** 看到在注册表中写入 "shell" 的最低 Claude Code 版本（从已知版本开始）。 */
  private shellStatusVersion = SHELL_STATUS_VERSION;

  constructor(private readonly opts: WatcherOptions) {
    this.now = opts.now ?? Date.now;
    this.tailBytes = opts.tailBytes ?? 1024 * 1024;
    this.useWatch = opts.watch ?? true;
  }

  /** Boot + 定期轮询。 */
  start(): void {
    this.boot();
    this.timer = setInterval(() => this.safePoll(), this.opts.pollMs ?? 1_000);
    this.timer.unref?.();
  }

  /** 重建打开会话且不产生通知（feed 按时间顺序输出）。同步。 */
  boot(): void {
    this.opts.office.beginBoot();
    try {
      this.poll(true);
    } finally {
      this.opts.office.endBoot();
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    if (this.kick) clearTimeout(this.kick);
    this.timer = null;
    this.kick = null;
    for (const w of this.dirWatchers.values()) w.close();
    this.dirWatchers.clear();
    for (const t of this.sessions.values()) this.closeWatchers(t);
  }

  sources(): SourceInfo[] {
    return this.opts.accounts.entries().map(
      (e) => this.sourceInfo.get(e.dir) ?? { label: e.id, path: e.detected.configDir, sessions: 0, ok: true },
    );
  }

  /**
   * 某个存在的 agent 的 transcript 路径（终端）：主 agent = "<conta>:<pid>"
   * （/clear 或 /resume 之后是新的 transcript）；子 agent = "<sessionId>:<agentId>"。若
   * agent 未被跟踪（或主 agent 的 transcript 还没找到）则为 Undefined。
   */
  transcriptPathOf(agentId: string): string | undefined {
    const main = this.sessions.get(agentId);
    if (main) return main.transcriptPath;
    for (const t of this.sessions.values()) {
      if (!agentId.startsWith(`${t.sessionId}:`)) continue;
      for (const sub of t.subs.values()) if (sub.id === agentId) return sub.file.path;
    }
    return undefined;
  }

  /** 等待挂起的前缀读取（测试）。 */
  idle(): Promise<void> {
    return this.prefixChain;
  }

  // ---------------------------------------------------------------- polling

  private safePoll(): void {
    try {
      this.poll(false);
    } catch (err) {
      log.warnOnce(`poll:${errMsg(err)}`, tr('Falha no ciclo de leitura: {0}', [errMsg(err)]));
    }
  }

  /** 加速器：一个 fs.watch 事件会提前下一个周期。 */
  private schedule(): void {
    if (this.kick || this.stopped) return;
    const wait = Math.max(60, 150 - (this.now() - this.lastPollAt));
    this.kick = setTimeout(() => {
      this.kick = null;
      this.safePoll();
    }, wait);
    this.kick.unref?.();
  }

  poll(boot = false): void {
    this.lastPollAt = this.now();
    const seen = new Set<string>();
    for (const acc of this.opts.accounts.entries()) {
      let reader = this.readers.get(acc.dir);
      if (!reader) {
        reader = new RegistryReader(acc.dir, { checkPid: !this.opts.inDocker, isAlive: this.opts.isAlive });
        this.readers.set(acc.dir, reader);
        this.watchDir(join(acc.dir, 'sessions'));
      }
      const res = reader.poll();
      const info: SourceInfo = { label: acc.id, path: acc.detected.configDir, sessions: res.entries.length, ok: res.ok };
      if (res.error) info.error = res.error;
      this.sourceInfo.set(acc.dir, info);
      for (const entry of res.entries) {
        const key = `${acc.id}:${entry.pid}`;
        seen.add(key);
        try {
          this.syncSession(key, acc.id, acc.dir, entry, boot);
        } catch (err) {
          log.warnOnce(`session:${key}:${errMsg(err)}`, tr('Sessão {0}: {1}', [key, errMsg(err)]));
        }
      }
    }
    const now = this.now();
    for (const [key, t] of [...this.sessions]) {
      if (seen.has(key)) {
        delete t.missingSince;
        continue;
      }
      // 暂时从注册表消失（文件正在被重写）？只有持续消失才关闭。
      t.missingSince ??= now;
      if (!boot && now - t.missingSince < CLOSE_AFTER_MISSING_MS) continue;
      this.closeWatchers(t);
      this.sessions.delete(key);
      this.opts.office.closeMain(key);
    }
  }

  private syncSession(key: string, accountId: string, dir: string, entry: RegistryEntry, boot: boolean): void {
    const office = this.opts.office;
    let t = this.sessions.get(key);
    if (!t) {
      t = this.newTracker(key, accountId, dir, entry);
      this.sessions.set(key, t);
      const st = registryStatus(entry);
      office.addMain({
        id: key,
        account: accountId,
        sessionId: entry.sessionId,
        cwd: entry.cwd,
        role: entry.agent ? tr('Agente {0}', [entry.agent]) : tr('Agente principal'),
        startedAt: entry.startedAt ?? this.now(),
        status: st.status ?? 'idle',
        waitingFor: st.waitingFor,
      });
    } else if (t.sessionId !== entry.sessionId) {
      // 同一进程中的 /clear 或 /resume：同一个角色，新的 transcript。
      for (const sub of t.subs.values()) office.completeSub(sub.id, { notify: false });
      this.closeWatchers(t);
      const fresh = this.newTracker(key, accountId, dir, entry);
      this.sessions.set(key, fresh);
      office.switchSession(key, entry.sessionId);
      t = fresh;
    }
    t.entry = entry;
    this.pumpMain(t);
    this.scanSubagents(t, boot);
    this.pumpSubs(t);
    const now = this.now();
    const st = registryStatus(entry);
    // shell 随进程而死：在它之前启动的（恢复的会话）并没有在运行。
    t.shells.prune(now, entry.startedAt);
    t.shells.holdForeground(st.status === 'waiting', now);
    this.publishShells(t);
    let status = st.status ?? statusFromTranscript(t.state, now);
    const writesShell = this.writesShellStatus(entry);
    if (entry.status === 'idle' && writesShell) {
      // 这个版本会写入 "shell"："idle" 保证没有后台 Bash（剩下的是丢了结束通知）。
      t.idleSince ??= now;
      if (now - t.idleSince >= IDLE_CLEARS_SHELLS_MS && t.shells.dropBackgroundShells(now)) this.publishShells(t);
    } else {
      delete t.idleSince;
      // 旧 CLI 不写入 "shell"：空闲但有后台 Bash 且没有通知 = 在等 shell。
      if (status === 'idle' && t.shells.hasBackgroundShell(now, SHELL_FALLBACK_MAX_AGE_MS)) status = 'shell';
    }
    office.setStatus(key, status, st.waitingFor);
    office.fillWorkingActivity(key);
    office.fillShellActivity(key);
  }

  /** 这个会话的版本会在注册表中写入 "shell" 吗？（从已经写入过的会话中学习） */
  private writesShellStatus(entry: RegistryEntry): boolean {
    if (!entry.version) return false;
    if (entry.status === 'shell' && compareVersions(entry.version, this.shellStatusVersion) < 0) this.shellStatusVersion = entry.version;
    return compareVersions(entry.version, this.shellStatusVersion) >= 0;
  }

  /**
   * 发布会话中每个 agent 的 shell。已经退出的子 agent 的后台 shell 仍在运行：它会
   * 改为显示在主 agent 上（主 agent 的注册表也统计这些 shell）。
   */
  private publishShells(t: SessionTracker): void {
    const office = this.opts.office;
    const byOwner = new Map<string, ReturnType<typeof toShellJob>[]>();
    for (const job of t.shells.list()) {
      let owner = job.owner;
      if (owner !== t.key && (!office.has(owner) || office.isSubDone(owner))) {
        if (!job.background) continue;
        owner = t.key;
      }
      const list = byOwner.get(owner) ?? [];
      list.push(toShellJob(job));
      byOwner.set(owner, list);
    }
    office.setShells(t.key, byOwner.get(t.key) ?? []);
    for (const sub of t.subs.values()) office.setShells(sub.id, byOwner.get(sub.id) ?? []);
  }

  /** 一个后台 shell 结束了：在所有者（或所有者已退出时的主 agent）上产生 'ShellDone' 活动。 */
  private reportShellDone(t: SessionTracker, fin: ShellFinish, live: boolean): void {
    const job = fin.job;
    if (job.kind !== 'shell' || !job.background) return;
    const office = this.opts.office;
    let owner = job.owner;
    if (!office.has(owner) || (owner !== t.key && office.isSubDone(owner))) owner = t.key;
    const exit = fin.summary ? /exit code (-?\d+)/i.exec(fin.summary)?.[1] : undefined;
    const detail = [exit !== undefined ? tr('Código de saída {0}', [exit]) : undefined, job.command].filter(Boolean).join(' — ') || fin.summary;
    const input: { id: string; label: string; startedAt: number; command?: string } = { id: job.taskId ?? job.toolUseId, label: job.label, startedAt: job.startedAt };
    if (job.command) input.command = job.command;
    office.shellDone(owner, input, fin.outcome, fin.at, detail ? { live, summary: detail } : { live });
  }

  private newTracker(key: string, accountId: string, dir: string, entry: RegistryEntry): SessionTracker {
    return {
      key,
      accountId,
      dir,
      entry,
      sessionId: entry.sessionId,
      nextResolveAt: 0,
      state: createTranscriptState(),
      subs: new Map(),
      known: new Map(),
      spawns: new Map(),
      launched: new Map(),
      taskToTool: new Map(),
      runToTool: new Map(),
      finishedTools: new Set(),
      finishedAgents: new Set(),
      finishedRuns: new Set(),
      journals: new Map(),
      shells: new ShellTracker(),
      workflowAgents: 0,
      lastSubScanAt: 0,
      scanned: false,
      watchers: [],
      watchingSubs: false,
    };
  }

  // ---------------------------------------------------------------- 主 transcript

  private resolveTranscript(t: SessionTracker): string | undefined {
    const now = this.now();
    if (now < t.nextResolveAt) return undefined;
    t.nextResolveAt = now + 3_000;
    const name = `${t.sessionId}.jsonl`;
    const projects = join(t.dir, 'projects');
    const expected = join(projects, encodeCwd(t.entry.cwd), name);
    if (existsSync(expected)) return expected;
    // 长路径可能被 Claude Code 缩写：按 sessionId 查找。
    try {
      for (const d of readdirSync(projects)) {
        const p = join(projects, d, name);
        if (existsSync(p)) return p;
      }
    } catch {
      // projects/ 还不存在
    }
    return undefined;
  }

  private pumpMain(t: SessionTracker): void {
    if (!t.tail) {
      const path = this.resolveTranscript(t);
      if (!path) return;
      t.transcriptPath = path;
      this.loadMain(t, path);
      this.watchSession(t);
      return;
    }
    for (let i = 0; i < 4; i++) {
      const r = t.tail.read();
      if (r.reset) {
        log.warn(tr('Transcript da sessão {0} foi truncado/substituído; relendo.', [t.key]));
        this.loadMain(t, t.tail.path);
        return;
      }
      this.applyMainLines(t, r.lines, true);
      if (r.lines.length) this.applyMainSummary(t);
      if (!r.more) break;
    }
  }

  /** 读取 transcript 末尾（约 1 MB）并安排后台读取开头。 */
  private loadMain(t: SessionTracker, path: string): void {
    const tail = new FileTail(path);
    const start = tail.seekTail(this.tailBytes);
    t.tail = tail;
    t.state = createTranscriptState({ trackPrefix: start > 0 });
    for (let i = 0; i < 64; i++) {
      const r = tail.read();
      this.applyMainLines(t, r.lines, false);
      if (!r.more) break;
    }
    t.customTitleFile = readCustomTitleFile(sessionDirOf(path));
    if (t.customTitleFile) t.state.customTitle ??= t.customTitleFile;
    this.applyMainSummary(t);
    const state = t.state;
    if (start > 0) {
      this.queuePrefix(
        path,
        start,
        state,
        (signals, older, shellEvents) => {
          if (this.sessions.get(t.key) !== t || t.state !== state) return;
          for (const sig of signals) this.applySignal(t, t.key, sig);
          this.mergeOlderShells(t, t.key, shellEvents);
          if (t.customTitleFile) state.customTitle ??= t.customTitleFile;
          this.applyMainSummary(t);
          // 末尾窗口（约 1 MB）可能只覆盖长会话的几分钟：补全时间线。
          this.opts.office.mergeHistory(t.key, older);
        },
        { idPrefix: t.key, keepActivities: PREFIX_HISTORY },
      );
    }
  }

  /**
   * 应用主 agent 的一批行。Claude Code 只在回答出现时才写下 AskUserQuestion 的调用：
   * 如果这个问题到达时已经带着回答，它会变成“收到你的回答”（在 feed 中的正确位置），
   * 而不是一个迟到的“正在提问”。
   */
  private applyMainLines(t: SessionTracker, lines: string[], live: boolean): void {
    const results = lines.map((line) => parseWatchedLine(t.state, line, { idPrefix: t.key, now: this.now() }));
    for (const r of results) {
      for (const a of r.activities) {
        if (a.activity.kind === 'ask' && a.toolUseId && !t.state.pendingTools.has(a.toolUseId)) {
          a.activity = { ...a.activity, ...SPECIAL.answered(a.activity.detail) };
        }
      }
      this.applyResult(t, t.key, r, live);
    }
  }

  private applyMainSummary(t: SessionTracker): void {
    const s = t.state;
    const summary: TranscriptSummary = {
      tasks: s.tasks,
      stats: { ...s.stats, subagents: s.stats.subagents + t.workflowAgents },
    };
    const title = titleOf(s);
    if (title) summary.title = title;
    if (s.model) summary.model = s.model;
    if (s.gitBranch) summary.gitBranch = s.gitBranch;
    if (s.permissionMode) summary.permissionMode = s.permissionMode;
    if (s.lastAt !== undefined) summary.lastAt = s.lastAt;
    this.opts.office.applyTranscript(t.key, summary);
  }

  private queuePrefix(
    path: string,
    end: number,
    state: TranscriptState,
    done: (signals: TranscriptSignal[], older: Activity[], shellEvents: ShellEvent[]) => void,
    opts: { idPrefix?: string; keepActivities?: number } = {},
  ): void {
    const skip = new Set(state.firstMsgIds ?? []);
    this.prefixChain = this.prefixChain
      .then(async () => {
        if (this.stopped) return;
        const prefix = await scanPrefix(path, end, skip, opts);
        mergePrefix(state, prefix.state);
        done(prefix.signals, prefix.activities, prefix.shellEvents);
      })
      .catch((err) => log.warnOnce(`prefix:${path}`, tr('Não foi possível ler o início de um transcript ({0}).', [errMsg(err)])));
  }

  /**
   * 在文件开头就已打开的后台 shell（读取于末尾窗口之后）：纳入跟踪器，
   * 除非末尾窗口已经显示了它们的结束。
   */
  private mergeOlderShells(t: SessionTracker, owner: string, events: readonly ShellEvent[]): void {
    if (!events.length) return;
    const older = new ShellTracker();
    for (const e of events) applyShellSignal(older, owner, e.signal, e.at);
    if (t.shells.merge(older.openBackground())) t.shells.prune(this.now(), t.entry.startedAt);
  }

  /** 应用一行中的活动和信号（来自主 agent 或某个子 agent）。 */
  private applyResult(t: SessionTracker, agentId: string, r: LineResult, live: boolean): void {
    const office = this.opts.office;
    // 队列已经通知过这个 shell 的结束（'ShellDone'）：把同一通知交给 agent 时只进历史，
    // 不把 'ShellDone' 从气泡上拿掉（世界通过当前活动来庆祝）。
    const note = r.signals.find((sig) => sig.type === 'notification');
    const reported = note?.type === 'notification' && t.shells.reportedRecently(note, r.at);
    for (const a of r.activities) {
      const current = a.current && !(reported && a.activity.text === BACKGROUND_RESULT_TEXT);
      office.addActivity(agentId, a.activity, current, { feed: live });
    }
    for (const sig of r.signals) this.applySignal(t, agentId, sig, r.at, live);
  }

  private applySignal(t: SessionTracker, owner: string, sig: TranscriptSignal, at = this.now(), live = true): void {
    const fin = applyShellSignal(t.shells, owner, sig, at);
    if (fin) this.reportShellDone(t, fin, live);
    switch (sig.type) {
      case 'spawn':
        t.spawns.set(sig.spawn.toolUseId, { ...sig.spawn, owner });
        if (t.spawns.size > MAX_SET) t.spawns.delete(t.spawns.keys().next().value as string);
        return;
      case 'launched':
        t.launched.set(sig.toolUseId, { agentId: sig.agentId, runId: sig.runId });
        if (sig.taskId) t.taskToTool.set(sig.taskId, sig.toolUseId);
        if (sig.runId) t.runToTool.set(sig.runId, sig.toolUseId);
        return;
      case 'finished':
        this.finishTool(t, sig.toolUseId);
        if (sig.agentId) addBounded(t.finishedAgents, sig.agentId);
        if (sig.runId) addBounded(t.finishedRuns, sig.runId);
        return;
      case 'notification': {
        const tool = sig.toolUseId ?? (sig.taskId ? t.taskToTool.get(sig.taskId) : undefined);
        if (tool) this.finishTool(t, tool);
        return;
      }
      case 'stopped': {
        const tool = t.taskToTool.get(sig.taskId);
        if (tool) this.finishTool(t, tool);
        return;
      }
      case 'github':
        // 只有实时到达的内容才让房间动起来；初始负载（boot、恢复的会话）进入历史。
        this.opts.office.githubEvent(owner, sig.event, { key: sig.toolUseId, at, live });
        return;
      default:
        return;
    }
  }

  private finishTool(t: SessionTracker, toolUseId: string): void {
    addBounded(t.finishedTools, toolUseId);
    const l = t.launched.get(toolUseId);
    if (l?.agentId) addBounded(t.finishedAgents, l.agentId);
    if (l?.runId) addBounded(t.finishedRuns, l.runId);
  }

  // ---------------------------------------------------------------- 子代理

  private isFinished(t: SessionTracker, file: SubagentFile, meta: SubagentMeta | undefined): boolean {
    if (meta?.toolUseId && t.finishedTools.has(meta.toolUseId)) return true;
    if (t.finishedAgents.has(file.agentId)) return true;
    if (file.runId) {
      if (t.finishedRuns.has(file.runId)) return true;
      const tool = t.runToTool.get(file.runId);
      if (tool && t.finishedTools.has(tool)) return true;
      if (this.journal(t, file.runId).get(file.agentId)?.done) return true;
    }
    return false;
  }

  private journal(t: SessionTracker, runId: string): Map<string, JournalAgent> {
    if (!t.transcriptPath) return new Map();
    const path = join(sessionDirOf(t.transcriptPath), 'subagents', 'workflows', runId, 'journal.jsonl');
    let size = -1;
    try {
      size = statSync(path).size;
    } catch {
      // 没有 journal 的 workflow
    }
    const cached = t.journals.get(runId);
    if (cached && cached.size === size) return cached.agents;
    let agents = new Map<string, JournalAgent>();
    if (size >= 0) {
      try {
        agents = parseJournal(readFileSync(path, 'utf8'));
      } catch {
        // 现在无法读取：下个周期再试
      }
    }
    t.journals.set(runId, { size, agents });
    return agents;
  }

  private scanSubagents(t: SessionTracker, boot: boolean): void {
    if (!t.transcriptPath) return;
    const now = this.now();
    const busy = (t.entry.status !== 'idle' && t.entry.status !== 'shell') || t.subs.size > 0;
    if (!boot && !busy && now - t.lastSubScanAt < 5_000) return;
    t.lastSubScanAt = now;
    this.watchSubagents(t);
    const files = listSubagentFiles(sessionDirOf(t.transcriptPath));
    const workflowAgents = files.filter((f) => f.runId).length;
    if (workflowAgents !== t.workflowAgents) {
      t.workflowAgents = workflowAgents;
      this.applyMainSummary(t);
    }
    // 会话的第一次扫描（boot 或恢复的会话）：只纳入最近写入过的——或仍处在工具调用
    // 中间的（例如长命令，已经几分钟没有写入）。
    const firstScan = !t.scanned;
    for (const file of files) {
      if (t.subs.has(file.agentId)) continue;
      let size: number;
      let mtimeMs: number;
      try {
        const st = statSync(file.path);
        size = st.size;
        mtimeMs = st.mtimeMs;
      } catch {
        continue;
      }
      const known = t.known.get(file.path);
      if (known === undefined) {
        if (firstScan && now - mtimeMs > BOOT_RECENT_MS && !this.maybeStillRunning(t, file, now - mtimeMs)) {
          t.known.set(file.path, size);
          continue;
        }
        this.openSub(t, file, firstScan ? 'replay' : 'new');
      } else if (size > known) {
        this.openSub(t, file, 'regrown');
      }
    }
    t.scanned = true;
  }

  /**
   * 第一次扫描时安静超过 BOOT_RECENT_MS 的子 agent，但可能仍在工作：
   * 它的最后一条消息调用了尚未返回的工具（长命令），或 workflow 的 journal
   * 说已开始而未结束。最终决定仍由 openSub（isFinished 和
   * concludedByIdle，后者在工具挂起时最多等 PENDING_TOOL_TIMEOUT_MS）做出。
   */
  private maybeStillRunning(t: SessionTracker, file: SubagentFile, quietMs: number): boolean {
    if (quietMs >= PENDING_TOOL_TIMEOUT_MS) return false;
    if (file.runId && !t.finishedRuns.has(file.runId)) {
      const j = this.journal(t, file.runId).get(file.agentId);
      if (j && !j.done) return true;
    }
    return pendingToolAtEnd(file.path);
  }

  /**
   * 把一个子 agent 放进办公室。'new' = 文件刚刚出现（一切都是新的）；
   * 'replay' = 打开会话时它已存在；'regrown' = 退出后又重新被写入。
   */
  private openSub(t: SessionTracker, file: SubagentFile, mode: 'new' | 'replay' | 'regrown'): void {
    try {
      this.openSubUnsafe(t, file, mode);
    } catch (err) {
      // 有问题的文件：忽略它，直到它的大小再次变化。
      try {
        t.known.set(file.path, statSync(file.path).size);
      } catch {
        t.known.set(file.path, 0);
      }
      log.warnOnce(`sub-open:${file.path}`, tr('Subagente {0} ignorado: {1}', [file.agentId, errMsg(err)]));
    }
  }

  private openSubUnsafe(t: SessionTracker, file: SubagentFile, mode: 'new' | 'replay' | 'regrown'): void {
    const office = this.opts.office;
    const now = this.now();
    const meta = readSubagentMeta(file.metaPath);
    const tail = new FileTail(file.path);
    // 新的小文件：seekTail 返回 0，全部读取；大的：只读末尾。
    const start = tail.seekTail(this.tailBytes);
    const state = createTranscriptState({ trackPrefix: start > 0 });
    const id = `${t.sessionId}:${file.agentId}`;
    const results: LineResult[] = [];
    for (let i = 0; i < 64; i++) {
      const r = tail.read();
      for (const line of r.lines) results.push(parseWatchedLine(state, line, { idPrefix: id, now }));
      if (!r.more) break;
    }
    const finished =
      this.isFinished(t, file, meta) ||
      (mode !== 'new' && concludedByIdle({ now, lastWriteAt: tail.mtimeMs, ended: state.ended, pendingTool: state.pendingTools.size > 0 }));
    if (finished) {
      t.known.set(file.path, tail.size);
      return;
    }
    const spawn = meta?.toolUseId ? t.spawns.get(meta.toolUseId) : undefined;
    const parentId = spawn && spawn.owner !== t.key && office.has(spawn.owner) && !office.isSubDone(spawn.owner) ? spawn.owner : t.key;
    const journalLabel = file.runId ? this.journal(t, file.runId).get(file.agentId)?.label : undefined;
    const title = meta?.description ?? spawn?.description ?? journalLabel;
    const background = meta?.requestShape ? meta.requestShape !== 'foreground' || !!spawn?.background : !!spawn?.background;
    const added = office.addSub({
      id,
      parentId,
      sessionId: t.sessionId,
      role: subagentRole(meta, spawn?.subagentType),
      title,
      background,
      startedAt: state.firstAt ?? now,
    });
    if (!added) return;
    t.known.delete(file.path);
    const sub: SubTracker = { agentId: file.agentId, id, file, meta, tail, state };
    t.subs.set(file.agentId, sub);
    for (const r of results) this.applyResult(t, id, r, mode === 'new');
    this.applySubSummary(sub);
    if (start > 0) this.queuePrefix(file.path, start, state, (_signals, _older, shellEvents) => {
      if (t.subs.get(file.agentId) !== sub) return;
      this.applySubSummary(sub);
      this.mergeOlderShells(t, id, shellEvents);
    });
  }

  private applySubSummary(sub: SubTracker): void {
    const s = sub.state;
    const summary: TranscriptSummary = { tasks: s.tasks, stats: { ...s.stats } };
    if (s.firstAt !== undefined) summary.firstAt = s.firstAt;
    if (s.model) summary.model = s.model;
    if (s.gitBranch) summary.gitBranch = s.gitBranch;
    if (s.permissionMode) summary.permissionMode = s.permissionMode;
    if (s.lastAt !== undefined) summary.lastAt = s.lastAt;
    this.opts.office.applyTranscript(sub.id, summary);
  }

  private pumpSubs(t: SessionTracker): void {
    const office = this.opts.office;
    const now = this.now();
    for (const sub of [...t.subs.values()]) {
      if (!office.has(sub.id)) {
        // 已离开办公室（宽限期结束）。
        t.subs.delete(sub.agentId);
        t.known.set(sub.file.path, sub.tail.size);
        continue;
      }
      sub.meta ??= readSubagentMeta(sub.file.metaPath);
      let fresh = 0;
      for (let i = 0; i < 4; i++) {
        let r;
        try {
          r = sub.tail.read();
        } catch (err) {
          log.warnOnce(`sub:${sub.id}`, tr('Subagente {0}: {1}', [sub.id, errMsg(err)]));
          break;
        }
        for (const line of r.lines) {
          const res = parseWatchedLine(sub.state, line, { idPrefix: sub.id, now });
          fresh += res.activities.length;
          this.applyResult(t, sub.id, res, true);
        }
        if (r.lines.length) this.applySubSummary(sub);
        if (!r.more) break;
      }
      if (office.isSubDone(sub.id)) {
        if (fresh > 0 && !this.isFinished(t, sub.file, sub.meta)) {
          const since = office.get(sub.id)?.statusSince ?? now;
          if (now - since > 3_000) office.reactivateSub(sub.id);
        }
        continue;
      }
      const done =
        this.isFinished(t, sub.file, sub.meta) ||
        concludedByIdle({ now, lastWriteAt: sub.tail.mtimeMs, ended: sub.state.ended, pendingTool: sub.state.pendingTools.size > 0 });
      if (done) {
        office.completeSub(sub.id);
        // 已结束：它没有任何前台任务在跑（后台的转到主 agent 上）。
        t.shells.endForeground(sub.id, now);
      }
    }
  }

  // ---------------------------------------------------------------- fs.watch（加速器）

  private watchDir(dir: string): void {
    if (!this.useWatch || this.dirWatchers.has(dir)) return;
    try {
      const w = watch(dir, { persistent: false }, () => this.schedule());
      w.on('error', () => {
        w.close();
        this.dirWatchers.delete(dir);
      });
      this.dirWatchers.set(dir, w);
    } catch {
      // 没有支持/目录不存在：由轮询覆盖
    }
  }

  private addWatch(t: SessionTracker, path: string, recursive: boolean): boolean {
    try {
      const w = watch(path, { persistent: false, recursive }, () => this.schedule());
      w.on('error', () => w.close());
      t.watchers.push(w);
      return true;
    } catch {
      return false; // 不支持：由轮询覆盖
    }
  }

  private watchSession(t: SessionTracker): void {
    if (!this.useWatch || !t.transcriptPath) return;
    this.addWatch(t, t.transcriptPath, false);
    this.watchSubagents(t);
  }

  private watchSubagents(t: SessionTracker): void {
    if (!this.useWatch || t.watchingSubs || !t.transcriptPath) return;
    const subDir = join(sessionDirOf(t.transcriptPath), 'subagents');
    if (existsSync(subDir)) t.watchingSubs = this.addWatch(t, subDir, true);
  }

  private closeWatchers(t: SessionTracker): void {
    for (const w of t.watchers) w.close();
    t.watchers = [];
    t.watchingSubs = false;
  }
}

/** 读取 transcript 结尾，用于判断是否有工具没有结果（不构建活动）。 */
const PENDING_PROBE_BYTES = 256 * 1024;

/** transcript 的最后一条消息是否调用了尚未返回结果的工具？ */
export function pendingToolAtEnd(path: string): boolean {
  try {
    const tail = new FileTail(path);
    tail.seekTail(PENDING_PROBE_BYTES);
    const state = createTranscriptState();
    for (let i = 0; i < 8; i++) {
      const r = tail.read();
      for (const line of r.lines) parseLine(state, line, { idPrefix: '', now: 0, activities: false });
      if (!r.more) break;
    }
    return state.pendingTools.size > 0 && !state.ended;
  } catch {
    return false;
  }
}

/** <sessão>/custom-title.json {"customTitle": "..."}（用 /rename 设置的标题）。 */
export function readCustomTitleFile(sessionDir: string): string | undefined {
  try {
    const j = JSON.parse(readFileSync(join(sessionDir, 'custom-title.json'), 'utf8')) as { customTitle?: unknown };
    return typeof j.customTitle === 'string' && j.customTitle.trim() ? j.customTitle.trim() : undefined;
  } catch {
    return undefined;
  }
}

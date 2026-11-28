// 一个会话的各 agent 正在等待的 shell：后台 Bash（run_in_background，或执行中途被转到
// 后台）、还没有结果的前台 Bash，以及 Monitor。
//
// 每个会话一个跟踪器（主 agent + 子 agent）：由子 agent 触发的 shell 的结束通知可能落到
// 主 agent 的 transcript 中，反之亦然。job 以 tool_use 的 id 为索引；后台任务的 id
// （"bo0ov3q3l"）出现在 tool_result 中。
//
// 结束：<task-notification>（queue-operation 'enqueue'，user 消息或附件）匹配 task-id 或
// tool-use-id；TaskStop/KillShell/KillBash 带该 id；turn 结束/中断（仅前台）；/clear 或
// 会话结束（跟踪器被丢弃）；存活时间。
import type { ShellJob } from '../../shared/types';
import type { ShellOutcome } from '../../shared/activity';

/** 比这更旧的 job 会被丢弃（进程肯定已经死了，或者通知丢了）。 */
export const SHELL_MAX_AGE_MS = 24 * 3_600_000;
/** 注册表为 "idle" + 后台 shell 在这段时间内没有通知 = 状态 'shell'（旧版 CLI）。 */
export const SHELL_FALLBACK_MAX_AGE_MS = 12 * 3_600_000;
/** Monitor：在 timeout_ms（默认 5 分钟，上限 1 小时）之后自行过期 + 这段宽限。 */
const MONITOR_DEFAULT_TIMEOUT_MS = 300_000;
const MONITOR_MAX_TIMEOUT_MS = 3_600_000;
const EXPIRY_GRACE_MS = 60_000;
/** transcript 时钟与注册表中进程启动时间之间的容差。 */
const PROCESS_START_SLACK_MS = 2_000;
/** 保存已结束的 id（避免重读 transcript 或合并文件开头时让 job 复活）。 */
const MAX_ENDED = 2_000;
/** 重复通知（队列 -> 消息）在结束之后到这个时间为止仍算“同一次结束”。 */
const RECENT_END_MS = 120_000;

/** 在 transcript 中看到的一个 Bash/Monitor 启动。 */
export interface ShellStart {
  toolUseId: string;
  label: string;
  command?: string;
  /** run_in_background（Bash）或 Monitor。 */
  background: boolean;
  kind: 'shell' | 'monitor';
  /** tool_use 的 epoch 毫秒。 */
  at: number;
  /** Monitor 的 timeout_ms（过期时间）。 */
  timeoutMs?: number;
}

export interface TrackedShell {
  owner: string;
  toolUseId: string;
  taskId?: string;
  label: string;
  command?: string;
  background: boolean;
  kind: 'shell' | 'monitor';
  /** 显示的启动时间（后台 job 的 tool_result 到达时，是真正的启动时刻）。 */
  startedAt: number;
  /** tool_use 被写入的时间（“早于当前进程”过滤的依据）。 */
  requestedAt: number;
  timeoutMs?: number;
  /** 前台等待批准：不显示，且它的时钟不走。 */
  held?: boolean;
}

export interface ShellFinish {
  job: TrackedShell;
  outcome: ShellOutcome;
  at: number;
  summary?: string;
}

export interface ShellRef {
  toolUseId?: string;
  taskId?: string;
}

const OK = /^(completed?|success|succeeded|done|finished|exited)$/i;
const FAILED = /^(failed|failure|error|errored|timeout|timed[_ -]?out)$/i;
const KILLED = /^(killed|stopped|cancell?ed|aborted|interrupted|terminated)$/i;

/**
 * 一条通知的结果：undefined = 非终止事件（例如 Monitor 的某个事件）。没有 status 时，
 * 一个 shell（Bash）只发一条通知——结束那条；Monitor 每个事件发一条。
 */
export function notificationOutcome(kind: 'shell' | 'monitor', status: string | undefined, summary: string | undefined): ShellOutcome | undefined {
  const s = status?.trim();
  const exit = summary ? /exit code (-?\d+)/i.exec(summary)?.[1] : undefined;
  if (s && OK.test(s)) return exit !== undefined && exit !== '0' ? 'failed' : 'ok';
  if (s && FAILED.test(s)) return 'failed';
  if (s && KILLED.test(s)) return 'killed';
  if (s || kind === 'monitor') return undefined;
  if (summary && /\b(killed|stopped|interrupted|cancell?ed)\b/i.test(summary)) return 'killed';
  if (summary && /\bfailed\b/i.test(summary)) return 'failed';
  return exit !== undefined && exit !== '0' ? 'failed' : 'ok';
}

export class ShellTracker {
  private jobs = new Map<string, TrackedShell>();
  private taskToTool = new Map<string, string>();
  /** 已结束的 tool_use id / task id -> 时间。 */
  private ended = new Map<string, number>();
  /** tool_use 不在已读窗口内的启动（合并文件开头时匹配）。 */
  private orphanLaunches = new Map<string, { taskId?: string; at: number }>();
  /** 已报告结束的 shell id（通知/TaskStop）-> 时间。 */
  private reported = new Map<string, number>();

  get size(): number {
    return this.jobs.size;
  }

  /** Bash/Monitor 被调用。忽略已经结束的（重读 transcript 时）。 */
  start(owner: string, s: ShellStart): void {
    if (this.jobs.has(s.toolUseId) || this.ended.has(s.toolUseId)) return;
    const job: TrackedShell = {
      owner,
      toolUseId: s.toolUseId,
      label: s.label,
      background: s.background,
      kind: s.kind,
      startedAt: s.at,
      requestedAt: s.at,
    };
    if (s.command) job.command = s.command;
    if (s.timeoutMs !== undefined) job.timeoutMs = s.timeoutMs;
    this.jobs.set(s.toolUseId, job);
    const orphan = this.orphanLaunches.get(s.toolUseId);
    if (orphan) {
      this.orphanLaunches.delete(s.toolUseId);
      this.launch(job, orphan.taskId, orphan.at);
    }
  }

  /**
   * Bash/Monitor 的 tool_result。带有后台任务 id（或本来就已在后台）时，job 转为等待通知；
   * 否则（前台已结束、出错、被拒）从列表中移除。
   */
  result(toolUseId: string, opts: { taskId?: string; error: boolean; at: number }): void {
    const job = this.jobs.get(toolUseId);
    if (!job) {
      if (opts.taskId && !opts.error && !this.ended.has(toolUseId)) {
        this.orphanLaunches.set(toolUseId, { taskId: opts.taskId, at: opts.at });
        if (this.orphanLaunches.size > 256) this.orphanLaunches.delete(this.orphanLaunches.keys().next().value as string);
      }
      return;
    }
    if (opts.error || (!job.background && !opts.taskId)) {
      this.remove(job, opts.at);
      return;
    }
    this.launch(job, opts.taskId, opts.at);
  }

  private launch(job: TrackedShell, taskId: string | undefined, at: number): void {
    if (taskId && this.ended.has(taskId)) {
      this.remove(job, at);
      return;
    }
    // 请求进入后台：实际从启动开始计时（可能先经过一次批准）。执行中途被转到后台
    // （前台）：继续从起点计时。
    if (job.background) job.startedAt = Math.max(job.startedAt, at);
    job.background = true;
    delete job.held;
    if (taskId) {
      job.taskId = taskId;
      this.taskToTool.set(taskId, job.toolUseId);
    }
  }

  private find(ref: ShellRef): TrackedShell | undefined {
    if (ref.toolUseId) {
      const j = this.jobs.get(ref.toolUseId);
      if (j) return j;
    }
    if (ref.taskId) {
      const tool = this.taskToTool.get(ref.taskId);
      if (tool) return this.jobs.get(tool);
    }
    return undefined;
  }

  private markEnded(id: string | undefined, at: number): void {
    if (!id) return;
    this.ended.delete(id);
    this.ended.set(id, at);
    if (this.ended.size > MAX_ENDED) this.ended.delete(this.ended.keys().next().value as string);
  }

  private remove(job: TrackedShell, at: number): void {
    this.jobs.delete(job.toolUseId);
    if (job.taskId) this.taskToTool.delete(job.taskId);
    this.markEnded(job.toolUseId, at);
    this.markEnded(job.taskId, at);
  }

  /** <task-notification>：返回已知 job 的结束（只返回一次）。 */
  notify(ref: ShellRef & { status?: string; summary?: string; at: number }): ShellFinish | undefined {
    const job = this.find(ref);
    if (!job) {
      // 未知（子 agent，或 tool_use 早于已读窗口）：记下来，免得被复活。
      if (!ref.status || OK.test(ref.status) || FAILED.test(ref.status) || KILLED.test(ref.status)) {
        this.markEnded(ref.toolUseId, ref.at);
        this.markEnded(ref.taskId, ref.at);
      }
      return undefined;
    }
    const outcome = notificationOutcome(job.kind, ref.status, ref.summary);
    if (!outcome) return undefined;
    this.remove(job, ref.at);
    this.markReported(job, ref.at);
    const fin: ShellFinish = { job, outcome, at: ref.at };
    if (ref.summary) fin.summary = ref.summary;
    return fin;
  }

  private markReported(job: TrackedShell, at: number): void {
    for (const id of [job.toolUseId, job.taskId]) {
      if (!id) continue;
      this.reported.set(id, at);
      if (this.reported.size > 256) this.reported.delete(this.reported.keys().next().value as string);
    }
  }

  /** 接受 TaskStop/KillShell/KillBash。 */
  stop(taskId: string, at: number): ShellFinish | undefined {
    const job = this.find({ taskId, toolUseId: taskId });
    if (!job) {
      this.markEnded(taskId, at);
      return undefined;
    }
    this.remove(job, at);
    this.markReported(job, at);
    return { job, outcome: 'killed', at };
  }

  /** turn 结束或中断：没有任何前台命令还在运行。 */
  endForeground(owner: string | undefined, at: number): void {
    for (const job of [...this.jobs.values()]) if (!job.background && (owner === undefined || job.owner === owner)) this.remove(job, at);
  }

  /**
   * 会话在等待批准（注册表 'waiting'）：前台命令还没有开始——它们从列表中消失，
   * 等待结束后时钟重新开始。
   */
  holdForeground(waiting: boolean, now: number): void {
    for (const job of this.jobs.values()) {
      if (job.background) continue;
      if (waiting) {
        job.held = true;
        job.startedAt = Math.max(job.startedAt, now);
      } else delete job.held;
    }
  }

  /**
   * 这个 shell 的结束刚刚报告过（例如队列通知过，现在同一通知又交给 agent）？只对被
   * 跟踪的 shell 有效（不包括子 agent）。
   */
  reportedRecently(ref: ShellRef, at: number): boolean {
    for (const id of [ref.toolUseId, ref.taskId]) {
      const t = id ? this.reported.get(id) : undefined;
      if (t !== undefined && Math.abs(at - t) <= RECENT_END_MS) return true;
    }
    return false;
  }

  /**
   * 丢弃不可能仍在运行的东西：超过 24 小时、早于当前 Claude Code 进程（shell 会随它一起
   * 死——例如恢复的会话），以及超过自身 timeout 的 monitor。
   */
  prune(now: number, processStart?: number): boolean {
    let changed = false;
    for (const job of [...this.jobs.values()]) {
      let drop = now - job.requestedAt > SHELL_MAX_AGE_MS;
      if (processStart !== undefined && job.requestedAt < processStart - PROCESS_START_SLACK_MS) drop = true;
      if (job.kind === 'monitor') {
        const limit = Math.min(job.timeoutMs ?? MONITOR_DEFAULT_TIMEOUT_MS, MONITOR_MAX_TIMEOUT_MS);
        if (now - job.startedAt > limit + EXPIRY_GRACE_MS) drop = true;
      }
      if (drop) {
        this.remove(job, now);
        changed = true;
      }
    }
    return changed;
  }

  /** 有后台 Bash 在运行（启动时间晚于 `maxAgeMs` 之前）吗？monitor 不算（与 Claude Code 一致）。 */
  hasBackgroundShell(now: number, maxAgeMs = SHELL_FALLBACK_MAX_AGE_MS): boolean {
    for (const job of this.jobs.values()) if (job.background && job.kind === 'shell' && now - job.startedAt < maxAgeMs) return true;
    return false;
  }

  /**
   * 注册表（会写入 "shell" 的版本）说没有后台 shell 在跑：这里剩下的是丢了通知的。
   * 丢弃后台 Bash（Claude Code 的这项统计不含 monitor）。
   */
  dropBackgroundShells(now: number): boolean {
    let changed = false;
    for (const job of [...this.jobs.values()]) {
      if (!job.background || job.kind !== 'shell') continue;
      this.remove(job, now);
      changed = true;
    }
    return changed;
  }

  /** 可见的 job（不含等待批准的前台），从最旧到最新。 */
  list(): TrackedShell[] {
    return [...this.jobs.values()].filter((j) => !j.held).sort((a, b) => a.startedAt - b.startedAt || a.toolUseId.localeCompare(b.toolUseId));
  }

  /**
   * 在文件开头就已打开的后台 job（读取于末尾窗口之后）：会纳入，除非末尾窗口已经
   * 显示了它们的结束。
   */
  merge(jobs: readonly TrackedShell[]): boolean {
    let changed = false;
    for (const j of jobs) {
      if (!j.background || this.jobs.has(j.toolUseId) || this.ended.has(j.toolUseId) || (j.taskId && this.ended.has(j.taskId))) continue;
      const job: TrackedShell = { ...j };
      this.jobs.set(job.toolUseId, job);
      const orphan = this.orphanLaunches.get(job.toolUseId);
      if (orphan) {
        this.orphanLaunches.delete(job.toolUseId);
        this.launch(job, orphan.taskId, orphan.at);
      } else if (job.taskId) this.taskToTool.set(job.taskId, job.toolUseId);
      changed = true;
    }
    return changed;
  }

  /** 仍然打开的后台 job（用于合并文件开头）。 */
  openBackground(): TrackedShell[] {
    return [...this.jobs.values()].filter((j) => j.background).map((j) => ({ ...j }));
  }
}

/** 对外发布的 ShellJob（不含内部字段）。 */
export function toShellJob(j: TrackedShell): ShellJob {
  const job: ShellJob = { id: j.taskId ?? j.toolUseId, label: j.label, startedAt: j.startedAt, background: j.background, kind: j.kind };
  if (j.command) job.command = j.command;
  return job;
}

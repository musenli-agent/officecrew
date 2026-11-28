// 界面展示模型：房间 -> agent -> 子 agent 的分组、过滤器、计数器与标签。
// 纯函数（不碰 DOM），测试在 ui/model.test.ts。
import type { AccountInfo, Activity, AgentInfo, AgentStatus, OfficeSnapshot, RoomInfo, ShellJob, TaskItem } from '../../../shared/types';
import { formatElapsed, normalizeSearch } from './format';
import { tr } from '../../../shared/i18n';

export const STATUS_LABEL: Record<AgentStatus, string> = {
  working: tr('Trabalhando'),
  waiting: tr('Precisa de você'),
  shell: tr('Esperando o shell'),
  idle: tr('Ocioso'),
  done: tr('Concluído'),
  offline: tr('Saindo'),
};

/** 紧急程度排序（越小越紧急），用于突出需要关注的人。 */
const STATUS_URGENCY: Record<AgentStatus, number> = { waiting: 0, shell: 1, working: 2, idle: 3, done: 4, offline: 5 };

export function statusLabel(status: AgentStatus): string {
  return STATUS_LABEL[status];
}

/** agent 还没有任何活动时活动行的文本（例如刚打开的会话、没有请求）。 */
export function activityFallback(agent: Pick<AgentInfo, 'status' | 'waitingFor'>): string {
  switch (agent.status) {
    case 'working':
      return tr('Trabalhando…');
    case 'waiting':
      return agent.waitingFor ? tr('Precisa de você: {0}', [agent.waitingFor]) : tr('Precisa de você');
    case 'shell':
      return tr('Esperando o shell terminar');
    case 'done':
      return tr('Concluiu a tarefa');
    case 'offline':
      return tr('Saindo do escritório');
    default:
      return tr('Aguardando instruções');
  }
}

/** 角色徽标：「主 agent」或子 agent 的类型（"Explore"、"Plan"……）。 */
export function roleLabel(agent: Pick<AgentInfo, 'kind' | 'role'>): string {
  if (agent.kind === 'main') return agent.role || tr('Agente principal');
  return agent.role || tr('Subagente');
}

/** agent 仍然「在场」（不是正在离开）。 */
export function isPresent(agent: Pick<AgentInfo, 'status'>): boolean {
  return agent.status !== 'offline';
}

export interface Counters {
  rooms: number;
  /** 在场的 agent（主 agent + 子 agent，排除正在离开的）。 */
  agents: number;
  /** 正在处理请求的 agent（不含卡在等待长命令的）。 */
  working: number;
  /** 活跃的子 agent（未完成、未离开）。 */
  subagents: number;
  waiting: number;
  /** 某些 agent 正在等待结束的 shell（后台任务和前台长命令）。 */
  shells: number;
}

/** `now`（服务器时钟）决定前台命令从何时起算作等待。 */
export function computeCounters(snap: Pick<OfficeSnapshot, 'rooms' | 'agents'> | null, now = Date.now()): Counters {
  const c: Counters = { rooms: 0, agents: 0, working: 0, subagents: 0, waiting: 0, shells: 0 };
  if (!snap) return c;
  c.rooms = snap.rooms.length;
  for (const a of snap.agents) {
    if (!isPresent(a)) continue;
    c.agents++;
    const wait = shellWaitIn(a, snap.agents, now);
    if (wait) c.shells += Math.max(1, wait.jobs.length);
    else if (a.status === 'working') c.working++;
    if (a.status === 'waiting') c.waiting++;
    if (a.kind === 'sub' && a.status !== 'done') c.subagents++;
  }
  return c;
}

/** 等待用户的 agent，按等待时间从长到短。 */
export function waitingAgents(agents: readonly AgentInfo[]): AgentInfo[] {
  return agents.filter((a) => a.status === 'waiting').sort((a, b) => a.statusSince - b.statusSince);
}

// ---------------------------------------------------------------- 等待 shell

/** 前台命令只有超过这个时间才算「等待 shell」（与世界相同的阈值）。 */
export const FOREGROUND_WAIT_MS = 10_000;
/** 在抽屉里，前台命令只有超过这个时间才显示（快速命令不会让列表闪烁）。 */
export const FOREGROUND_SHOW_MS = 2_000;

export interface ShellWait {
  /** agent 正在等待的命令，从最旧到最新。 */
  jobs: ShellJob[];
  /** 决定计时和等待阶段的命令（最旧的 shell）；服务器还不认识这些命令时为空。 */
  main?: ShellJob;
  /** 从何时开始等待（epoch ms）。 */
  since: number;
  /** true = 卡在前台长命令上（status 'working'）；false = 已结束该轮（status 'shell'）。 */
  foreground: boolean;
}

const byStart = (a: ShellJob, b: ShellJob) => a.startedAt - b.startedAt || a.id.localeCompare(b.id);

/**
 * 该 agent 是否在等某个 shell 结束？适用于 status 'shell'（结束了该轮但还有后台 shell）
 * 以及卡在前台命令上超过 FOREGROUND_WAIT_MS 的 'working'。否则返回 null。
 * 时间取最旧的 shell（Bash）；只有在没有任何 shell 时才把监视器算进去。
 */
export function shellWait(agent: Pick<AgentInfo, 'status' | 'shells' | 'statusSince'>, now: number): ShellWait | null {
  const all = agent.shells ?? [];
  let jobs: ShellJob[];
  if (agent.status === 'shell') jobs = all.slice().sort(byStart);
  else if (agent.status === 'working') jobs = all.filter((j) => !j.background && now - j.startedAt >= FOREGROUND_WAIT_MS).sort(byStart);
  else return null;
  if (agent.status === 'working' && jobs.length === 0) return null;
  const main = jobs.find((j) => j.kind === 'shell') ?? jobs[0];
  return { jobs, main, since: Math.min(main?.startedAt ?? agent.statusSince, now), foreground: agent.status === 'working' };
}

/** 某个 agent 的子 agent（及其子 agent）启动的后台 shell。 */
function descendantShells(id: string, agents: readonly AgentInfo[]): ShellJob[] {
  const out: ShellJob[] = [];
  const seen = new Set([id]);
  const queue = [id];
  while (queue.length) {
    const parent = queue.shift()!;
    for (const a of agents) {
      if (a.parentId !== parent || seen.has(a.id)) continue;
      seen.add(a.id);
      queue.push(a.id);
      for (const j of a.shells ?? []) if (j.background) out.push(j);
    }
  }
  return out;
}

/**
 * 与 `shellWait` 类似，但看整个办公区：处于 'shell' 却没有已知自身 shell 的 agent，可能在
 * 等它的子 agent 留在后台运行的命令（服务器在气泡里也这么做）。
 */
export function shellWaitIn(agent: AgentInfo, agents: readonly AgentInfo[], now: number): ShellWait | null {
  if (agent.status === 'shell' && !agent.shells?.length) {
    const inherited = descendantShells(agent.id, agents);
    if (inherited.length) return shellWait({ status: agent.status, statusSince: agent.statusSince, shells: inherited }, now);
  }
  return shellWait(agent, now);
}

/** 界面显示的状态：卡在等待长命令的人显示为「等待 shell」。 */
export function displayStatus(agent: Pick<AgentInfo, 'status' | 'shells' | 'statusSince'>, now: number): AgentStatus {
  return shellWait(agent, now) ? 'shell' : agent.status;
}

/** 抽屉中列出的命令（「运行中的 shell」）：全部，除去刚开始的前台命令。 */
export function visibleShells(agent: Pick<AgentInfo, 'shells'>, now: number): ShellJob[] {
  return (agent.shells ?? []).filter((j) => j.background || j.kind === 'monitor' || now - j.startedAt >= FOREGROUND_SHOW_MS).sort(byStart);
}

/** 等待 shell 的 agent，按等待时间从长到短（按钮「⏳ N shells」）。 */
export function shellWaitingAgents(agents: readonly AgentInfo[], now: number): AgentInfo[] {
  return agents
    .filter((a) => isPresent(a))
    .map((a) => ({ a, w: shellWaitIn(a, agents, now) }))
    .filter((x): x is { a: AgentInfo; w: ShellWait } => !!x.w)
    .sort((x, y) => x.w.since - y.w.since || byArrival(x.a, y.a))
    .map((x) => x.a);
}

/** 有 shell 在运行吗？（此后界面会每秒更新计时器。） */
export function hasRunningShells(snap: Pick<OfficeSnapshot, 'agents'> | null): boolean {
  return !!snap?.agents.some((a) => isPresent(a) && (a.status === 'shell' || (a.shells?.length ?? 0) > 0));
}

/** 命令类型的徽标。 */
export function shellKindLabel(job: Pick<ShellJob, 'kind' | 'background'>): string {
  if (job.kind === 'monitor') return 'monitor';
  return job.background ? tr('segundo plano') : tr('primeiro plano');
}

export interface ShellLine {
  /** 主 shell 的标签（或通用文本）。 */
  label: string;
  /** 计时器："0:42"、"12:31"、"1:02:10"。 */
  time: string;
  /** 等待多个命令时为 "×2"；只有一个时为空。 */
  count: string;
  /** 用于提示和屏幕阅读器的完整句子：「⏳ 运行测试套件 · 12:31（2 个 shell）」。 */
  text: string;
}

/** 等待 shell 者的活动行：「⏳ <label> · <时间>」（多个时还有 "×N"）。 */
export function shellLine(wait: ShellWait, now: number): ShellLine {
  const label = wait.main?.label?.trim() || (wait.foreground ? tr('Esperando o comando terminar') : tr('Esperando o shell terminar'));
  const time = formatElapsed(now - wait.since);
  const n = wait.jobs.length;
  const count = n > 1 ? `×${n}` : '';
  return { label, time, count, text: `⏳ ${label} · ${time}${n > 1 ? ` (${n} shells)` : ''}` };
}

/** 「等待 shell」框的文本。 */
export function shellBoxText(wait: Pick<ShellWait, 'foreground' | 'jobs'>): string {
  if (wait.foreground) return tr('Está parado num comando no terminal, esperando ele terminar para continuar o turno.');
  const n = wait.jobs.length;
  return n > 1
    ? tr('Terminou o turno e está esperando {0} shells terminarem. A cada um que termina, o agente recebe o resultado.', [n])
    : tr('Terminou o turno e está esperando o shell terminar. Quando ele terminar, o agente recebe o resultado.');
}

export type ShellStage = 'popcorn' | 'spin' | 'cobweb' | 'nap';

export interface ShellStageInfo {
  stage: ShellStage;
  /** 该阶段从多少等待时间开始（ms）。 */
  from: number;
  emoji: string;
  /** 角色正在做什么的简短句子。 */
  text: string;
  /** 供帮助使用说明。 */
  help: string;
}

const MIN = 60_000;

/** 办公区等待的各个阶段（「喜剧式升级」），按最旧 shell 的时长划分。 */
export const SHELL_STAGES: readonly ShellStageInfo[] = [
  {
    stage: 'popcorn',
    from: 0,
    emoji: '🍿',
    text: tr('Comendo pipoca e assistindo ao terminal'),
    help: tr('Até 3 min: recosta na cadeira com um balde de pipoca e assiste ao terminal como se fosse um filme.'),
  },
  {
    stage: 'spin',
    from: 3 * MIN,
    emoji: '🪑',
    text: tr('A pipoca acabou: girando na cadeira'),
    help: tr('De 3 a 10 min: a pipoca acaba; braços cruzados, dedos batendo e, de vez em quando, um giro completo na cadeira.'),
  },
  {
    stage: 'cobweb',
    from: 10 * MIN,
    emoji: '🕸️',
    text: tr('Já tem teia de aranha na cadeira'),
    help: tr('Depois de 10 min: aparece uma teia de aranha na cadeira (ela cresce depois de 20 min) e escapa um bocejo.'),
  },
  {
    stage: 'nap',
    from: 25 * MIN,
    emoji: '😴',
    text: tr('Cochilou esperando o shell'),
    help: tr('Depois de 25 min: cochila na mesa, coberto de teia.'),
  },
];

/** shell 已运行 `ms` 时对应的等待阶段，以及距下一阶段还有多久（最后一阶段为 null）。 */
export function shellStage(ms: number): ShellStageInfo & { nextIn: number | null } {
  const v = Math.max(0, ms);
  let i = 0;
  while (i + 1 < SHELL_STAGES.length && v >= SHELL_STAGES[i + 1].from) i++;
  const next = SHELL_STAGES[i + 1];
  return { ...SHELL_STAGES[i], nextIn: next ? next.from - v : null };
}

/** 服务器标记 shell 结束（tool 为 'ShellDone' 的 Activity；error = 失败或被中断）。 */
export function shellDoneKind(activity: Pick<Activity, 'tool' | 'error'> | undefined): 'ok' | 'fail' | null {
  if (activity?.tool !== 'ShellDone') return null;
  return activity.error ? 'fail' : 'ok';
}

export interface TaskProgress {
  completed: number;
  inProgress: number;
  total: number;
}

export function taskProgress(tasks: readonly Pick<TaskItem, 'status'>[]): TaskProgress {
  const p: TaskProgress = { completed: 0, inProgress: 0, total: tasks.length };
  for (const t of tasks) {
    if (t.status === 'completed') p.completed++;
    else if (t.status === 'in_progress') p.inProgress++;
  }
  return p;
}

/** 汇总多个 agent 的任务（一个房间的聚合进度）。 */
export function aggregateTasks(agents: readonly Pick<AgentInfo, 'tasks'>[]): TaskProgress {
  return taskProgress(agents.flatMap((a) => a.tasks));
}

// ---------------------------------------------------------------- 分组与过滤

export interface AgentFilter {
  /** 自由文本：名字、角色、标题、房间、路径或账号。 */
  query: string;
  /** 隐藏的账号（AccountInfo.id）。 */
  hiddenAccounts: ReadonlySet<string>;
}

export interface AgentNode {
  agent: AgentInfo;
  /** 可见的子 agent（过滤后），按到达顺序排列。 */
  subs: AgentInfo[];
  /** snapshot 中在场的子 agent 总数（与过滤器无关）。 */
  subTotal: number;
}

export interface RoomGroup {
  room: RoomInfo;
  /** 房间中在场的账号（id，按 snapshot 的 `accounts` 顺序）。 */
  accounts: string[];
  nodes: AgentNode[];
  /** 房间里所有 agent（不过滤）。 */
  agents: AgentInfo[];
  tasks: TaskProgress;
  /** 房间中有多少 agent 通过过滤器。 */
  matches: number;
}

function accountText(account: AccountInfo | undefined): string {
  if (!account) return '';
  // 工具名也参与搜索：搜 "codex" 能找到 Codex 的 agent。
  return [account.short, account.name, account.email ?? '', account.id, account.provider === 'codex' ? 'Codex' : ''].join(' ');
}

/** 该 agent 是否匹配文本搜索（去重音、不区分大小写）时为真。 */
export function matchesQuery(agent: AgentInfo, room: RoomInfo | undefined, account: AccountInfo | undefined, query: string): boolean {
  const q = normalizeSearch(query);
  if (!q) return true;
  const hay = normalizeSearch(
    [
      agent.name,
      roleLabel(agent),
      agent.title ?? '',
      room?.name ?? '',
      room?.path ?? '',
      accountText(account),
      agent.activity?.text ?? '',
      // 等待 shell 的 agent 搜索 "shell" 也能找到（或按命令标签找到）。
      agent.status === 'shell' ? STATUS_LABEL.shell : '',
      ...(agent.shells ?? []).map((j) => `shell ${j.label}`),
    ].join(' \u0001 '),
  );
  return q.split(/\s+/).every((term) => hay.includes(term));
}

const byArrival = (a: AgentInfo, b: AgentInfo) => a.startedAt - b.startedAt || a.id.localeCompare(b.id);

/**
 * 把 snapshot 分组为房间（按 slot 排序）-> 主 agent -> 子 agent。
 * 父 agent 不在同一房间的子 agent 变成第一层条目。
 * 有过滤器时：主 agent 自身或任一子 agent 命中则出现；主 agent 命中则其所有子 agent 都出现。
 * 没有任何可见 agent 的房间会被省略（没有启用过滤器时例外）。
 */
export function groupRooms(snap: Pick<OfficeSnapshot, 'rooms' | 'agents' | 'accounts'> | null, filter?: AgentFilter): RoomGroup[] {
  if (!snap) return [];
  const accounts = new Map(snap.accounts.map((a) => [a.id, a]));
  const accountOrder = new Map(snap.accounts.map((a, i) => [a.id, i]));
  const query = filter?.query.trim() ?? '';
  const hidden = filter?.hiddenAccounts ?? new Set<string>();
  const filtering = query.length > 0 || hidden.size > 0;

  const byRoom = new Map<string, AgentInfo[]>();
  for (const a of snap.agents) {
    let list = byRoom.get(a.roomId);
    if (!list) byRoom.set(a.roomId, (list = []));
    list.push(a);
  }

  const groups: RoomGroup[] = [];
  for (const room of [...snap.rooms].sort((a, b) => a.slot - b.slot)) {
    const agents = (byRoom.get(room.id) ?? []).slice().sort(byArrival);
    const visible = (a: AgentInfo) => !hidden.has(a.account) && matchesQuery(a, room, accounts.get(a.account), query);
    const ids = new Set(agents.map((a) => a.id));
    const subsOf = new Map<string, AgentInfo[]>();
    const top: AgentInfo[] = [];
    for (const a of agents) {
      if (a.kind === 'sub' && a.parentId && ids.has(a.parentId)) {
        let list = subsOf.get(a.parentId);
        if (!list) subsOf.set(a.parentId, (list = []));
        list.push(a);
      } else {
        top.push(a);
      }
    }

    const nodes: AgentNode[] = [];
    let matches = 0;
    for (const a of top) {
      const subs = subsOf.get(a.id) ?? [];
      const selfVisible = visible(a);
      const visibleSubs = selfVisible ? subs.filter((s) => !hidden.has(s.account)) : subs.filter(visible);
      if (!selfVisible && visibleSubs.length === 0) continue;
      matches += (selfVisible ? 1 : 0) + visibleSubs.length;
      nodes.push({ agent: a, subs: visibleSubs, subTotal: subs.length });
    }
    if (filtering && nodes.length === 0) continue;

    const present = [...new Set(agents.map((a) => a.account))].sort((x, y) => (accountOrder.get(x) ?? 99) - (accountOrder.get(y) ?? 99));
    groups.push({ room, accounts: present, nodes, agents, tasks: aggregateTasks(agents), matches });
  }
  return groups;
}

/** agent 列表中出现的不同账号，按 snapshot 的账号顺序。 */
export function accountsOf(agents: readonly Pick<AgentInfo, 'account'>[], accounts: readonly Pick<AccountInfo, 'id'>[]): string[] {
  const present = new Set(agents.map((a) => a.account));
  const ordered = accounts.map((a) => a.id).filter((id) => present.has(id));
  for (const id of present) if (!ordered.includes(id)) ordered.push(id);
  return ordered;
}

/** 先按紧急程度、再按到达顺序排序（用于抽屉中的子 agent 列表）。 */
export function sortByUrgency(agents: readonly AgentInfo[]): AgentInfo[] {
  return agents.slice().sort((a, b) => STATUS_URGENCY[a.status] - STATUS_URGENCY[b.status] || byArrival(a, b));
}

/** 空状态文本用的 shell 快捷键：["c", "d"] -> "atalhos c ou d"。 */
export function shortcutHint(accounts: readonly Pick<AccountInfo, 'short'>[]): string {
  const keys = accounts.map((a) => a.short.toLowerCase()).filter((s) => /^[a-z0-9]{1,3}$/.test(s));
  if (keys.length === 0) return '';
  if (keys.length === 1) return tr('atalho {0}', [keys[0]]);
  return tr('atalhos {0} ou {1}', [keys.slice(0, -1).join(', '), keys[keys.length - 1]]);
}

/**
 * 把较长的历史（服务器）与最近的活动合并，去重，从最旧到最新。
 * `until`（回放时刻）丢弃之后发生的事——回退时抽屉里不会出现未来的内容。
 */
export function mergeHistory<T extends { id: string; at: number }>(history: readonly T[], recent: readonly T[], limit = 200, until?: number): T[] {
  const seen = new Map<string, T>();
  const keep = (a: T) => until === undefined || a.at <= until;
  for (const a of history) if (keep(a)) seen.set(a.id, a);
  for (const a of recent) if (keep(a)) seen.set(a.id, a);
  return [...seen.values()].sort((a, b) => a.at - b.at).slice(-limit);
}

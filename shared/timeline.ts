// 办公室时间线（timelapse）：服务器写入的文件格式
// （server/history/timeline.ts）以及状态重建，供客户端播放器使用。
// 纯代码：不使用 Node 或 DOM 的 API。
//
// 文件：<dataDir>/timeline/AAAA-MM-DD.jsonl（服务器的本地日期），每行一条 JSON 记录：
//   {"t":"k",...}    keyframe：完整状态（房间、agent 和账号）；
//   {"t":"d",...}    delta：只包含相对上一条记录的变化；
//   {"t":"end",...}  服务器已停止（或当天达到大小上限）。
// 每个文件都以一个 keyframe 开头，之后每隔 `every` ms 重复一次 keyframe；若远超这个时间都没有
// 任何记录，说明服务器已关闭。每条记录都以 `t` 和 `at` 开头（按这个顺序），
// 这样不解析整个文件也能读出第一行和最后一行的时间。
//
// 只包含世界和界面绘制用到的字段，活动摘要已经
// 脱敏（与 /api/snapshot 的暴露程度一致）：不含命令、任务或 transcript 的细节。
import type { AppearanceParts } from './appearance';
import type { AccountInfo, AccountUsage, Activity, ActivityKind, AgentInfo, AgentKind, AgentStatus, OfficeSnapshot, Provider, RoomInfo, ShellJob } from './types';

export const TIMELINE_VERSION = 1;

/** 标题和长文本会被截断（当天文件有大小上限）。 */
const MAX_TITLE = 160;
const MAX_TEXT = 120;

export interface TimelineActivity {
  kind: ActivityKind;
  icon: string;
  text: string;
  at: number;
  tool?: string;
  error?: true;
}

/** 精简的 shell（不含完整命令）。 */
export interface TimelineShell {
  id: string;
  label: string;
  startedAt: number;
  background: boolean;
  kind: 'shell' | 'monitor';
}

export interface TimelineAgent {
  id: string;
  kind: AgentKind;
  /** 缺省 = 'claude'（AgentInfo.provider）。 */
  provider?: Provider;
  parentId?: string;
  roomId: string;
  name: string;
  look: 'f' | 'm';
  role: string;
  account: string;
  status: AgentStatus;
  statusSince: number;
  startedAt: number;
  waitingFor?: string;
  activity?: TimelineActivity;
  seed: number;
  /** 编辑过的角色部件（见 AgentInfo.parts）。 */
  parts?: AppearanceParts;
  background?: true;
  title?: string;
  shells?: TimelineShell[];
  /** 演示模式的 agent（id 带 "demo:" 前缀）：播放器可以隐藏它。 */
  demo?: true;
}

export interface TimelineRoom {
  id: string;
  name: string;
  path: string;
  slot: number;
  seed: number;
  createdAt: number;
  demo?: true;
}

/** 精简的账号：不含邮箱、组织或目录；用量也不含采集时间（否则每次响应都会变）。 */
export interface TimelineAccount {
  id: string;
  /** 缺省 = 'claude'（AccountInfo.provider）。 */
  provider?: Provider;
  short: string;
  name: string;
  color: string;
  plan?: string;
  sessions: number;
  usage?: Pick<AccountUsage, 'fiveHour' | 'sevenDay' | 'source' | 'noQuota'>;
  usageStatus: AccountInfo['usageStatus'];
  demo?: true;
}

export interface TimelineKeyframe {
  t: 'k';
  at: number;
  v: number;
  /** 当前生效的 keyframe 间隔（ms）。 */
  every: number;
  /** 服务器启动后的第一条记录。 */
  boot?: true;
  rooms: TimelineRoom[];
  agents: TimelineAgent[];
  accounts: TimelineAccount[];
}

/** 发生变化的字段；`null` = 该字段已不存在。 */
export type TimelinePatch<T> = { [K in keyof T]?: T[K] | null };

/** 两个状态之间的变化。新 agent 完整带上；`null` = 已离开。 */
export interface TimelineChanges {
  rooms?: [string, TimelineRoom | null][];
  agents?: [string, TimelinePatch<TimelineAgent> | null][];
  accounts?: [string, TimelineAccount | null][];
}

export interface TimelineDelta extends TimelineChanges {
  t: 'd';
  at: number;
}

export interface TimelineEnd {
  t: 'end';
  at: number;
  /** 'limit' = 当天达到大小上限，写入停止直到换日。 */
  reason?: 'stop' | 'limit';
}

export type TimelineRecord = TimelineKeyframe | TimelineDelta | TimelineEnd;

/** 某一时刻的完整状态（keyframe 所描述的内容）。 */
export interface TimelineFrame {
  rooms: Map<string, TimelineRoom>;
  agents: Map<string, TimelineAgent>;
  accounts: Map<string, TimelineAccount>;
}

// ------------------------------------------------------------------ 日期

const pad2 = (n: number) => String(n).padStart(2, '0');

/** 某个时刻的本地日期，采用文件名的格式（AAAA-MM-DD）。 */
export function dayKey(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** 日历中真实存在的日期对应的 AAAA-MM-DD（这是唯一被接受的文件名格式）。 */
export function isDayKey(s: unknown): s is string {
  if (typeof s !== 'string') return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 2000 || mo < 1 || mo > 12 || d < 1) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

/** `key` 当天的本地零点（epoch ms）。 */
export function dayStart(key: string): number {
  const [y, mo, d] = key.split('-').map(Number);
  return new Date(y, mo - 1, d).getTime();
}

/** `key` 之前/之后 `offset` 天的日期（日历运算：不受夏令时影响）。 */
export function shiftDay(key: string, offset: number): string {
  const [y, mo, d] = key.split('-').map(Number);
  return dayKey(new Date(y, mo - 1, d + offset, 12).getTime());
}

// ------------------------------------------------------------------ snapshot -> 记录

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

export function compactActivity(a: Activity): TimelineActivity {
  const out: TimelineActivity = { kind: a.kind, icon: a.icon, text: clip(a.text, MAX_TEXT), at: a.at };
  if (a.tool) out.tool = a.tool;
  if (a.error) out.error = true;
  return out;
}

export function compactShell(j: ShellJob): TimelineShell {
  return { id: j.id, label: clip(j.label, MAX_TEXT), startedAt: j.startedAt, background: j.background, kind: j.kind };
}

export function compactAgent(a: AgentInfo, demo = false): TimelineAgent {
  const out: TimelineAgent = {
    id: a.id,
    kind: a.kind,
    roomId: a.roomId,
    name: a.name,
    look: a.look,
    role: a.role,
    account: a.account,
    status: a.status,
    statusSince: a.statusSince,
    startedAt: a.startedAt,
    seed: a.seed,
  };
  if (a.provider) out.provider = a.provider;
  if (a.parentId) out.parentId = a.parentId;
  if (a.waitingFor) out.waitingFor = a.waitingFor;
  if (a.activity) out.activity = compactActivity(a.activity);
  if (a.background) out.background = true;
  if (a.parts && Object.keys(a.parts).length) out.parts = { ...a.parts };
  if (a.title) out.title = clip(a.title, MAX_TITLE);
  if (a.shells?.length) out.shells = a.shells.map(compactShell);
  if (demo) out.demo = true;
  return out;
}

export function compactRoom(r: RoomInfo, demo = false): TimelineRoom {
  const out: TimelineRoom = { id: r.id, name: r.name, path: r.path, slot: r.slot, seed: r.seed, createdAt: r.createdAt };
  if (demo) out.demo = true;
  return out;
}

export function compactAccount(a: AccountInfo, demo = false): TimelineAccount {
  const out: TimelineAccount = { id: a.id, short: a.short, name: a.name, color: a.color, sessions: a.sessions, usageStatus: a.usageStatus };
  if (a.provider) out.provider = a.provider;
  if (a.plan) out.plan = a.plan;
  if (a.usage) {
    const u: NonNullable<TimelineAccount['usage']> = { source: a.usage.source };
    if (a.usage.fiveHour) u.fiveHour = { ...a.usage.fiveHour };
    if (a.usage.sevenDay) u.sevenDay = { ...a.usage.sevenDay };
    if (a.usage.noQuota) u.noQuota = true;
    out.usage = u;
  }
  if (demo) out.demo = true;
  return out;
}

/** 演示模式的 agent、房间和账号都使用 "demo:" 前缀（见 Office.setDemo）。 */
export const isDemoId = (id: string): boolean => id.startsWith('demo:');

export function compactSnapshot(snap: OfficeSnapshot, isDemo: (id: string) => boolean = isDemoId): TimelineFrame {
  return {
    rooms: new Map(snap.rooms.map((r) => [r.id, compactRoom(r, isDemo(r.id))])),
    agents: new Map(snap.agents.map((a) => [a.id, compactAgent(a, isDemo(a.id))])),
    accounts: new Map(snap.accounts.map((a) => [a.id, compactAccount(a, isDemo(a.id))])),
  };
}

export function keyframeOf(frame: TimelineFrame, at: number, every: number, boot = false): TimelineKeyframe {
  const k: TimelineKeyframe = {
    t: 'k',
    at,
    v: TIMELINE_VERSION,
    every,
    rooms: [...frame.rooms.values()],
    agents: [...frame.agents.values()],
    accounts: [...frame.accounts.values()],
  };
  if (boot) k.boot = true;
  return k;
}

export function frameOf(k: TimelineKeyframe): TimelineFrame {
  return {
    rooms: new Map(k.rooms.map((r) => [r.id, r])),
    agents: new Map(k.agents.map((a) => [a.id, a])),
    accounts: new Map(k.accounts.map((a) => [a.id, a])),
  };
}

export function emptyFrame(): TimelineFrame {
  return { rooms: new Map(), agents: new Map(), accounts: new Map() };
}

// ------------------------------------------------------------------ 差异

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

function patchOf<T extends object>(prev: T, next: T): TimelinePatch<T> | null {
  const p = prev as Record<string, unknown>;
  const n = next as Record<string, unknown>;
  let patch: Record<string, unknown> | null = null;
  for (const k of Object.keys(n)) if (!same(p[k], n[k])) (patch ??= {})[k] = n[k];
  for (const k of Object.keys(p)) if (!(k in n)) (patch ??= {})[k] = null;
  return patch as TimelinePatch<T> | null;
}

function diffWhole<T>(prev: Map<string, T>, next: Map<string, T>): [string, T | null][] {
  const out: [string, T | null][] = [];
  for (const [id, v] of next) if (!same(prev.get(id), v)) out.push([id, v]);
  for (const id of prev.keys()) if (!next.has(id)) out.push([id, null]);
  return out;
}

/** 从 `prev` 到 `next` 变化了什么（null = 播放器绘制的内容没有任何变化）。 */
export function diffFrames(prev: TimelineFrame, next: TimelineFrame): TimelineChanges | null {
  const out: TimelineChanges = {};
  const rooms = diffWhole(prev.rooms, next.rooms);
  if (rooms.length) out.rooms = rooms;
  const agents: [string, TimelinePatch<TimelineAgent> | null][] = [];
  for (const [id, a] of next.agents) {
    const p = prev.agents.get(id);
    if (!p) agents.push([id, a]);
    else {
      const patch = patchOf(p, a);
      if (patch) agents.push([id, patch]);
    }
  }
  for (const id of prev.agents.keys()) if (!next.agents.has(id)) agents.push([id, null]);
  if (agents.length) out.agents = agents;
  const accounts = diffWhole(prev.accounts, next.accounts);
  if (accounts.length) out.accounts = accounts;
  return out.rooms || out.agents || out.accounts ? out : null;
}

const isFullAgent = (p: TimelinePatch<TimelineAgent>): p is TimelineAgent =>
  typeof p.id === 'string' && typeof p.roomId === 'string' && typeof p.name === 'string' && typeof p.status === 'string' && typeof p.seed === 'number';

/**
 * 应用变化（不修改旧对象：改动的 agent 会变成新对象，
 * 因此已经交给界面的 snapshot 仍然有效）。未知 agent 的不完整 patch
 * （文件里丢了一行）会被忽略：由下一个 keyframe 修正。
 */
export function applyChanges(frame: TimelineFrame, d: TimelineChanges): void {
  for (const [id, r] of d.rooms ?? []) {
    if (r) frame.rooms.set(id, r);
    else frame.rooms.delete(id);
  }
  for (const [id, acc] of d.accounts ?? []) {
    if (acc) frame.accounts.set(id, acc);
    else frame.accounts.delete(id);
  }
  for (const [id, patch] of d.agents ?? []) {
    if (!patch) {
      frame.agents.delete(id);
      continue;
    }
    const cur = frame.agents.get(id);
    if (!cur) {
      if (isFullAgent(patch)) frame.agents.set(id, withoutNulls(patch) as TimelineAgent);
      continue;
    }
    const next: Record<string, unknown> = { ...cur };
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) delete next[k];
      else next[k] = v;
    }
    frame.agents.set(id, next as unknown as TimelineAgent);
  }
}

function withoutNulls<T extends object>(o: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) if (v !== null) out[k] = v;
  return out as T;
}

// ------------------------------------------------------------------ 读取

/**
 * 解析当天文件的内容。无效行（被截断、损坏）会被忽略；
 * 时间倒退的时钟不会打乱记录顺序（时间会沿用上一条的值）。
 */
export function parseTimeline(text: string): TimelineRecord[] {
  const out: TimelineRecord[] = [];
  let last = -Infinity;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let rec: unknown;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(rec)) continue;
    if (rec.at < last) rec.at = last;
    last = rec.at;
    out.push(rec);
  }
  return out;
}

function isRecord(r: unknown): r is TimelineRecord {
  if (!r || typeof r !== 'object') return false;
  const o = r as Record<string, unknown>;
  if (typeof o.at !== 'number' || !Number.isFinite(o.at)) return false;
  if (o.t === 'k') return Array.isArray(o.rooms) && Array.isArray(o.agents) && Array.isArray(o.accounts) && typeof o.every === 'number';
  if (o.t === 'd') return ['rooms', 'agents', 'accounts'].every((k) => o[k] === undefined || Array.isArray(o[k]));
  return o.t === 'end';
}

// ------------------------------------------------------------------ 记录 -> snapshot

const ZERO_STATS = { toolCalls: 0, tokensIn: 0, tokensOut: 0, subagents: 0 };

/** 重建出来的活动的稳定 id（文件不保存原始 id）。 */
export function activityId(agentId: string, a: Pick<TimelineActivity, 'at' | 'kind'>): string {
  return `tl:${agentId}:${a.at}:${a.kind}`;
}

export function toActivity(agentId: string, a: TimelineActivity): Activity {
  const out: Activity = { id: activityId(agentId, a), kind: a.kind, icon: a.icon, text: a.text, at: a.at };
  if (a.tool) out.tool = a.tool;
  if (a.error) out.error = true;
  return out;
}

/** 从保存的摘要生成完整的 AgentInfo（文件没有保存的字段留空）。 */
export function toAgentInfo(t: TimelineAgent, recent: Activity[] = []): AgentInfo {
  const activity = t.activity ? toActivity(t.id, t.activity) : undefined;
  const a: AgentInfo = {
    id: t.id,
    kind: t.kind,
    roomId: t.roomId,
    name: t.name,
    look: t.look,
    role: t.role,
    sessionId: t.id,
    account: t.account,
    status: t.status,
    recent: recent.length ? recent.slice() : activity ? [activity] : [],
    tasks: [],
    startedAt: t.startedAt,
    lastEventAt: Math.max(t.statusSince, activity?.at ?? 0),
    statusSince: t.statusSince,
    stats: { ...ZERO_STATS },
    seed: t.seed,
  };
  if (t.provider) a.provider = t.provider;
  if (t.parentId) a.parentId = t.parentId;
  if (t.title) a.title = t.title;
  if (t.waitingFor) a.waitingFor = t.waitingFor;
  if (activity) a.activity = activity;
  if (t.shells?.length) a.shells = t.shells.map((j) => ({ ...j }));
  if (t.background) a.background = true;
  if (t.parts) a.parts = { ...t.parts };
  return a;
}

export function toRoomInfo(r: TimelineRoom): RoomInfo {
  return { id: r.id, name: r.name, path: r.path, slot: r.slot, seed: r.seed, createdAt: r.createdAt };
}

export function toAccountInfo(a: TimelineAccount, at: number): AccountInfo {
  const out: AccountInfo = { id: a.id, short: a.short, name: a.name, color: a.color, configDir: '', sessions: a.sessions, usageStatus: a.usageStatus };
  if (a.provider) out.provider = a.provider;
  if (a.plan) out.plan = a.plan;
  if (a.usage) {
    const u: AccountUsage = { source: a.usage.source, fetchedAt: at };
    if (a.usage.fiveHour) u.fiveHour = { ...a.usage.fiveHour };
    if (a.usage.sevenDay) u.sevenDay = { ...a.usage.sevenDay };
    if (a.usage.noQuota) u.noQuota = true;
    out.usage = u;
  }
  return out;
}

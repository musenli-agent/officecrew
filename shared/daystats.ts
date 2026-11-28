// “我的一天都去哪了”：当天统计（各状态时长、计数、token、成本和等待）。
// 纯代码（不含 Node 也不含 DOM）：服务器负责累加并持久化（server/history/daystats.ts），浏览器
// 在 ?mock=1 下复用同一套逻辑（ui/daystats.ts）。GET /api/stats 的协议也在这里。
//
// 如何累加：每次采样（约 1 s）时，追踪器（StatsTracker）查看办公室里的 agent，按 agent
// 把距上次采样的时间计入它当时所处的状态，若中途状态发生变化，则用 `statusSince` 切分区间。
// 时间落入按 UTC 对齐的 1 小时桶（绝对时刻），
// 按“文件日”（服务器时区中的那一天）保存。面板显示的那一天只在查询时（queryDay）
// 按提问者的时区拼装：Docker 跑在 UTC，浏览器在用户时区，
// 两者对一天的起点和终点保持一致。
import type { AgentInfo, AgentStatus } from './types';
import { tr } from './i18n';

export const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** 采样间隔超过这个值就不计入（服务器卡住、电脑休眠）。 */
export const MAX_GAP_MS = 120_000;
/**
 * 基线：对一个本来就存在的 agent（启动、会话恢复）的头几秒，累计数字只抬高基准——
 * 长 transcript 开头的读取稍后才到，不算新用量。
 */
export const SETTLE_MS = 20_000;
/** 启动时立刻看到的 agent 有更长的窗口（文件开头的读取会排队进行）。 */
export const BOOT_SETTLE_MS = 90_000;
/** 从办公室消失的 agent：基线再保留这段时间（若回来，不会重复计数）。 */
export const KEEP_GONE_MS = 6 * HOUR_MS;
/** 比这更短的等待（日志里的一闪）不进统计，也不进排行。 */
export const MIN_WAIT_MS = 3_000;
/** 每个文件日保存的等待（最短的先被移除）。 */
export const MAX_WAITS_PER_DAY = 1_000;
/** 查询返回的最长等待。 */
export const TOP_WAITS = 10;
/** 今天之外还保留的天数。 */
export const RETENTION_DAYS = 30;
/**
 * 单次采样中不可能的跳变（几秒内几十次工具调用或上百万 token）：这是重读
 * （transcript 开头、文件被重写），不是新用量——只移动基线。
 */
const JUMP_WINDOW_MS = 10_000;
const JUMP_LIMITS = { toolCalls: 60, tokensIn: 5_000_000, tokensOut: 500_000, costUSD: 50 } as const;
/** 同一 agent 的两段等待，间隔小于这个值就合并为一段。 */
const WAIT_JOIN_MS = 1_500;

// ------------------------------------------------------------------ 协议（GET /api/stats）

/** 计时的状态，按堆叠条的排列顺序（等你排在最前，紧挨底部）。 */
export const TIMED_STATUSES = ['waiting', 'working', 'idle', 'shell'] as const;
export type TimedStatus = (typeof TIMED_STATUSES)[number];
/** 每个状态下 agent 的毫秒数（两个 agent 各工作 1 h = 2 h）。 */
export type StatusMs = Record<TimedStatus, number>;

export const COUNT_KEYS = ['prompts', 'toolCalls', 'tasksDone', 'tokensIn', 'tokensOut', 'costUSD'] as const;
export type CountKey = (typeof COUNT_KEYS)[number];
/** 汇总的计数（token 和成本来自各 agent 的累计数字）。 */
export type StatsCounts = Record<CountKey, number>;

export interface StatsTotals {
  ms: StatusMs;
  counts: StatsCounts;
  /** 当天有计时的会话数（主 agent；/clear 会开一个新的）。 */
  sessions: number;
  /** 当天有计时的子 agent 数。 */
  subagents: number;
  /** 等你的次数（至少 MIN_WAIT_MS 的片段）。 */
  waits: number;
  longestWaitMs: number;
}

export interface RoomDayStats extends StatsTotals {
  /** = RoomInfo.id（项目的 cwd）。 */
  id: string;
  name: string;
}

export interface AccountDayStats extends StatsTotals {
  /** = AccountInfo.id。 */
  id: string;
  name: string;
  short: string;
  color: string;
}

export interface HourDayStats {
  /** 桶的起点（epoch ms）。 */
  t: number;
  /** 查询时区中的本地小时（0–23）。 */
  hour: number;
  ms: StatusMs;
}

export interface WaitDayStats {
  agentId: string;
  agentName: string;
  roomId: string;
  roomName: string;
  account: string;
  start: number;
  end: number;
  ms: number;
  /** 原因（例如 "aprovar uma permissão"），已知时。 */
  reason?: string;
  /** agent 现在仍在等待。 */
  ongoing?: boolean;
}

export interface DayStats {
  /** `tz` 时区中的 AAAA-MM-DD。 */
  day: string;
  tz: string;
  start: number;
  end: number;
  /** 计入这一天的最后一次采样。 */
  updatedAt?: number;
  totals: StatsTotals & {
    /** 至少有一个 agent 在等你的墙上时间（不把各 agent 相加）。 */
    waitWallMs: number;
  };
  /** 从最让你久等的到让你等得最少的。 */
  rooms: RoomDayStats[];
  /** 从工作最多的到工作最少的。 */
  accounts: AccountDayStats[];
  hours: HourDayStats[];
  /** 最长的等待，从长到短（最多 TOP_WAITS 条）。 */
  waits: WaitDayStats[];
}

/** 'real' = 真实会话（已持久化）；'demo' = 演示模式的 agent（虚构，只在内存中）。 */
export type StatsSource = 'real' | 'demo';

/** GET /api/stats?day=AAAA-MM-DD&tz=<IANA>&source=real|demo 的响应 */
export interface DayStatsResponse {
  source: StatsSource;
  /** 演示模式已开启（可以请求 source=demo）。 */
  demoAvailable: boolean;
  /** 查询时区中的今天（AAAA-MM-DD）。 */
  today: string;
  serverTime: number;
  stats: DayStats;
}

/** GET /api/stats/days?tz=<IANA> 的响应 */
export interface StatsDaysResponse {
  tz: string;
  today: string;
  /** 有真实数据的天（最新的在前；今天总会显示）。 */
  days: string[];
  demoAvailable: boolean;
  /** 有演示数据的天（仅在演示开启时）。 */
  demoDays?: string[];
}

// ------------------------------------------------------------------ 数字

export function zeroMs(): StatusMs {
  return { waiting: 0, working: 0, idle: 0, shell: 0 };
}

export function zeroCounts(): StatsCounts {
  return { prompts: 0, toolCalls: 0, tasksDone: 0, tokensIn: 0, tokensOut: 0, costUSD: 0 };
}

export function totalMs(ms: StatusMs): number {
  return ms.waiting + ms.working + ms.idle + ms.shell;
}

export function isTimedStatus(s: AgentStatus | string): s is TimedStatus {
  return s === 'waiting' || s === 'working' || s === 'idle' || s === 'shell';
}

function roundMs(ms: StatusMs): StatusMs {
  return { waiting: Math.round(ms.waiting), working: Math.round(ms.working), idle: Math.round(ms.idle), shell: Math.round(ms.shell) };
}

function addMsTo(target: StatusMs, src: StatusMs): void {
  for (const k of TIMED_STATUSES) target[k] += src[k];
}

function addCountsTo(target: StatsCounts, src: StatsCounts): void {
  for (const k of COUNT_KEYS) target[k] += src[k];
}

export function hourStart(t: number): number {
  return Math.floor(t / HOUR_MS) * HOUR_MS;
}

/** 对 [from, to) 落在某个小时内（按 UTC 对齐）的每个片段调用 `cb`。 */
export function forEachHour(from: number, to: number, cb: (hour: number, ms: number) => void): void {
  let s = from;
  while (s < to) {
    const hs = hourStart(s);
    const e = Math.min(to, hs + HOUR_MS);
    cb(hs, e - s);
    s = e;
  }
}

/** 合并重叠的区间（用于有人等待时的墙上时间）。 */
export function mergeIntervals(list: ReadonlyArray<readonly [number, number]>): Array<[number, number]> {
  const sorted = list.filter(([s, e]) => e > s).sort((a, b) => a[0] - b[0]);
  const out: Array<[number, number]> = [];
  for (const [s, e] of sorted) {
    const last = out[out.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}

// ------------------------------------------------------------------ 时区与日期

const DAY_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
/** 看起来合理的 IANA 名称（"America/Sao_Paulo"、"UTC"、"Etc/GMT+3"）：随后由 Intl 确认。 */
const TZ_RE = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+){0,2}$/;

const fmtCache = new Map<string, Intl.DateTimeFormat>();
/** 缓存的时区（名称来自 query string：大小写变体不能无限增长）。 */
const FMT_CACHE_MAX = 64;

function partsFormat(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    if (fmtCache.size >= FMT_CACHE_MAX) fmtCache.clear();
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    fmtCache.set(tz, f);
  }
  return f;
}

interface LocalParts {
  y: number;
  mo: number;
  d: number;
  h: number;
  mi: number;
  s: number;
}

function localParts(t: number, tz: string): LocalParts {
  const out: LocalParts = { y: 1970, mo: 1, d: 1, h: 0, mi: 0, s: 0 };
  for (const p of partsFormat(tz).formatToParts(t)) {
    const v = Number(p.value);
    if (p.type === 'year') out.y = v;
    else if (p.type === 'month') out.mo = v;
    else if (p.type === 'day') out.d = v;
    else if (p.type === 'hour') out.h = v % 24;
    else if (p.type === 'minute') out.mi = v;
    else if (p.type === 'second') out.s = v;
  }
  return out;
}

/** 时区的规范名称（例如 "america/sao_paulo" -> "America/Sao_Paulo"），Intl 不接受时返回 null。 */
export function canonicalTimeZone(tz: string): string | null {
  if (tz.length > 64 || !TZ_RE.test(tz)) return null;
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: tz }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

/** Intl 接受的时区（并且看起来像 IANA 名称）？ */
export function isValidTimeZone(tz: string): boolean {
  return canonicalTimeZone(tz) !== null;
}

/** 进程的时区（在 Docker 里通常是 UTC）。 */
export function systemTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return tz && isValidTimeZone(tz) ? tz : 'UTC';
  } catch {
    return 'UTC';
  }
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** 时刻 `t` 在 `tz` 时区中的 "AAAA-MM-DD"。 */
export function dayKeyOf(t: number, tz: string): string {
  const p = localParts(t, tz);
  return `${p.y}-${pad2(p.mo)}-${pad2(p.d)}`;
}

/** 时刻 `t` 在 `tz` 时区中的本地小时（0–23）。 */
export function localHourOf(t: number, tz: string): number {
  return localParts(t, tz).h;
}

/** 严格校验 "AAAA-MM-DD"（格式完全一致，且日期在日历中真实存在）。 */
export function parseDayKey(key: string): { y: number; m: number; d: number } | null {
  const m = DAY_KEY_RE.exec(key);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 1970 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  return { y, m: mo, d };
}

/** 给 "AAAA-MM-DD" 加上 `n` 个日历日。 */
export function addDays(key: string, n: number): string {
  const k = parseDayKey(key);
  if (!k) return key;
  const d = new Date(Date.UTC(k.y, k.m - 1, k.d + n));
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

/** 时刻 `t` 的本地时间与 UTC 之差（ms）。 */
function offsetMs(t: number, tz: string): number {
  const p = localParts(t, tz);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(t / 1000) * 1000;
}

/** `tz` 时区中 `key` 这一天的最初时刻（零点，或夏令时切换日的实际起点）。 */
export function dayStart(key: string, tz: string): number {
  const k = parseDayKey(key);
  if (!k) throw new RangeError(tr('dia inválido: {0}', [key]));
  const guess = Date.UTC(k.y, k.m - 1, k.d);
  let t = guess - offsetMs(guess, tz);
  t = guess - offsetMs(t, tz);
  // 不存在的零点（夏令时从 0 点开始）：向后推进到当天的第一个时刻。
  const step = 15 * 60_000;
  for (let i = 0; i < 16 && dayKeyOf(t, tz) < key; i++) t += step;
  for (let i = 0; i < 16 && dayKeyOf(t - step, tz) === key; i++) t -= step;
  return t;
}

export function dayRange(key: string, tz: string): { start: number; end: number } {
  return { start: dayStart(key, tz), end: dayStart(addDays(key, 1), tz) };
}

/** 从 `t` 开始的 1 小时桶属于 [start, end) 这一天吗？（按小时中点判断：半小时时区） */
function hourInRange(t: number, start: number, end: number): boolean {
  const mid = t + HOUR_MS / 2;
  return mid >= start && mid < end;
}

// ------------------------------------------------------------------ 文件日（内存中）

export interface StatsPart {
  ms: StatusMs;
  counts: StatsCounts;
}

export interface HourBucket {
  /** 小时的开始（epoch ms，按 UTC 对齐）。 */
  t: number;
  ms: StatusMs;
  waitWallMs: number;
  counts: StatsCounts;
  rooms: Map<string, StatsPart>;
  accounts: Map<string, StatsPart>;
  /** 这一小时在场的人：'m:<sessionId>'（会话）或 's:<id>'（子 agent）-> [房间, 账号]。 */
  agents: Map<string, [string, string]>;
}

export interface AccountMeta {
  name: string;
  short: string;
  color: string;
}

/** 一段等你的等待（一个 agent 连续的 'waiting' 状态）。 */
export interface WaitRecord {
  agentId: string;
  agentName: string;
  roomId: string;
  account: string;
  start: number;
  end: number;
  reason?: string;
  /** 最后一次采样时仍处于打开状态（启动时加载的文件里：服务器在等待期间停止了）。 */
  open?: boolean;
}

function newBucket(t: number): HourBucket {
  return { t, ms: zeroMs(), waitWallMs: 0, counts: zeroCounts(), rooms: new Map(), accounts: new Map(), agents: new Map() };
}

function partOf(map: Map<string, StatsPart>, key: string): StatsPart {
  let p = map.get(key);
  if (!p) map.set(key, (p = { ms: zeroMs(), counts: zeroCounts() }));
  return p;
}

function bucketHasData(b: HourBucket): boolean {
  return totalMs(b.ms) > 0 || b.counts.prompts > 0 || b.counts.toolCalls > 0 || b.counts.tokensIn > 0 || b.counts.tokensOut > 0;
}

/** 一个文件日的数据（服务器时区中的那一天）：小时桶、名称和等待。 */
export class DayData {
  readonly hours = new Map<number, HourBucket>();
  /** 房间 -> 显示名。 */
  readonly rooms = new Map<string, string>();
  readonly accounts = new Map<string, AccountMeta>();
  waits: WaitRecord[] = [];
  /** 与上次写入相比有变化。 */
  dirty = false;
  updatedAt = 0;

  constructor(readonly key: string) {}

  hour(t: number): HourBucket {
    let b = this.hours.get(t);
    if (!b) this.hours.set(t, (b = newBucket(t)));
    return b;
  }

  /** 有数据的小时（用于日期索引）。 */
  hoursWithData(): number[] {
    return [...this.hours.values()].filter(bucketHasData).map((b) => b.t);
  }

  toFile(): StatsDayFile {
    const parts = (m: Map<string, StatsPart>): Array<[string, StatsPart]> => [...m].map(([k, p]) => [k, { ms: { ...p.ms }, counts: { ...p.counts } }]);
    return {
      version: 1,
      day: this.key,
      updatedAt: this.updatedAt,
      hours: [...this.hours.values()]
        .sort((a, b) => a.t - b.t)
        .map((b) => ({
          t: b.t,
          ms: { ...b.ms },
          waitWallMs: b.waitWallMs,
          counts: { ...b.counts },
          rooms: parts(b.rooms),
          accounts: parts(b.accounts),
          agents: [...b.agents].map(([k, [r, a]]) => [k, r, a]),
        })),
      rooms: [...this.rooms],
      accounts: [...this.accounts].map(([id, m]) => [id, { ...m }]),
      waits: this.waits.map((w) => ({ ...w })),
    };
  }
}

/** 文件 `${dataDir}/stats/AAAA-MM-DD.json` 的格式（用列表而非对象：自由键会成为数据，绝不会变成原型）。 */
export interface StatsDayFile {
  version: 1;
  day: string;
  updatedAt: number;
  hours: Array<{
    t: number;
    ms: StatusMs;
    waitWallMs: number;
    counts: StatsCounts;
    rooms: Array<[string, StatsPart]>;
    accounts: Array<[string, StatsPart]>;
    agents: Array<[string, string, string]>;
  }>;
  rooms: Array<[string, string]>;
  accounts: Array<[string, AccountMeta]>;
  waits: WaitRecord[];
}

// 防御式读取：文件可能被截断、被手工编辑，或来自其他版本。
const LIMITS = { hours: 30, parts: 500, agents: 5_000, text: 512, name: 120 };

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0;
}

function text(v: unknown, max = LIMITS.text): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v.slice(0, max) : undefined;
}

function obj(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

function msFrom(v: unknown): StatusMs {
  const o = obj(v) ?? {};
  return { waiting: num(o.waiting), working: num(o.working), idle: num(o.idle), shell: num(o.shell) };
}

function countsFrom(v: unknown): StatsCounts {
  const o = obj(v) ?? {};
  return {
    prompts: num(o.prompts),
    toolCalls: num(o.toolCalls),
    tasksDone: num(o.tasksDone),
    tokensIn: num(o.tokensIn),
    tokensOut: num(o.tokensOut),
    costUSD: num(o.costUSD),
  };
}

function partsFrom(v: unknown): Map<string, StatsPart> {
  const out = new Map<string, StatsPart>();
  if (!Array.isArray(v)) return out;
  for (const item of v.slice(0, LIMITS.parts)) {
    if (!Array.isArray(item)) continue;
    const key = text(item[0]);
    const p = obj(item[1]);
    if (key && p) out.set(key, { ms: msFrom(p.ms), counts: countsFrom(p.counts) });
  }
  return out;
}

/** 根据文件的 JSON 拼出 DayData；无法识别时返回 null。 */
export function parseDayFile(raw: unknown, key: string): DayData | null {
  const o = obj(raw);
  if (!o || o.version !== 1 || !Array.isArray(o.hours)) return null;
  const d = new DayData(key);
  d.updatedAt = num(o.updatedAt);
  for (const h of o.hours.slice(0, LIMITS.hours)) {
    const ho = obj(h);
    if (!ho || typeof ho.t !== 'number' || !Number.isFinite(ho.t) || ho.t % HOUR_MS !== 0) continue;
    const b = newBucket(ho.t);
    b.ms = msFrom(ho.ms);
    b.waitWallMs = num(ho.waitWallMs);
    b.counts = countsFrom(ho.counts);
    b.rooms = partsFrom(ho.rooms);
    b.accounts = partsFrom(ho.accounts);
    if (Array.isArray(ho.agents)) {
      for (const a of ho.agents.slice(0, LIMITS.agents)) {
        if (!Array.isArray(a)) continue;
        const k = text(a[0]);
        if (k) b.agents.set(k, [text(a[1]) ?? '', text(a[2]) ?? '']);
      }
    }
    d.hours.set(b.t, b);
  }
  if (Array.isArray(o.rooms)) {
    for (const r of o.rooms.slice(0, LIMITS.parts)) {
      if (!Array.isArray(r)) continue;
      const id = text(r[0]);
      const name = text(r[1], LIMITS.name);
      if (id && name) d.rooms.set(id, name);
    }
  }
  if (Array.isArray(o.accounts)) {
    for (const a of o.accounts.slice(0, LIMITS.parts)) {
      if (!Array.isArray(a)) continue;
      const id = text(a[0]);
      const m = obj(a[1]);
      if (!id || !m) continue;
      const color = text(m.color, 32);
      d.accounts.set(id, {
        name: text(m.name, LIMITS.name) ?? id,
        short: text(m.short, 3) ?? '?',
        color: color && /^#[0-9a-f]{3,8}$/i.test(color) ? color : '#8b98b3',
      });
    }
  }
  if (Array.isArray(o.waits)) {
    for (const w of o.waits.slice(0, MAX_WAITS_PER_DAY)) {
      const wo = obj(w);
      if (!wo) continue;
      const agentId = text(wo.agentId);
      const start = num(wo.start);
      const end = num(wo.end);
      if (!agentId || !start || end < start) continue;
      const rec: WaitRecord = {
        agentId,
        agentName: text(wo.agentName, LIMITS.name) ?? tr('Agente'),
        roomId: text(wo.roomId) ?? '',
        account: text(wo.account) ?? '',
        start,
        end,
      };
      const reason = text(wo.reason, LIMITS.name);
      if (reason) rec.reason = reason;
      if (wo.open === true) rec.open = true;
      d.waits.push(rec);
    }
  }
  return d;
}

// ------------------------------------------------------------------ 账本：所有已加载的天

/** 追踪器写入时如何引用一个 agent（在场键、房间和账号及其名称）。 */
export interface AgentRef {
  key: string;
  room: string;
  roomName: string;
  account: string;
  accountMeta?: AccountMeta;
}

/**
 * 内存中的文件日。`fileDayOf` 说明某个小时属于哪个文件日（服务器时区）；
 * `loader`（可选）把还不在内存中的某一天从磁盘读进来。
 */
export class StatsBook {
  private readonly days = new Map<string, DayData>();
  private readonly idx = new Map<number, { day: DayData; b: HourBucket }>();

  constructor(
    readonly fileDayOf: (t: number) => string,
    private readonly loader?: (key: string) => DayData | null,
  ) {}

  /** 文件日 `key`：内存中的、磁盘上的（第一次时）或新建的。 */
  day(key: string): DayData {
    let d = this.days.get(key);
    if (!d) {
      d = this.loader?.(key) ?? new DayData(key);
      this.days.set(key, d);
      for (const b of d.hours.values()) this.idx.set(b.t, { day: d, b });
    }
    return d;
  }

  peek(key: string): DayData | undefined {
    return this.days.get(key);
  }

  list(): DayData[] {
    return [...this.days.values()];
  }

  /** 把 `key` 之前且已写入磁盘的天从内存中移除。 */
  evictBefore(key: string): void {
    for (const [k, d] of this.days) {
      if (k >= key || d.dirty) continue;
      this.days.delete(k);
      for (const t of d.hours.keys()) this.idx.delete(t);
    }
  }

  private slot(t: number): { day: DayData; b: HourBucket } {
    const hs = hourStart(t);
    let s = this.idx.get(hs);
    if (!s) {
      const day = this.day(this.fileDayOf(hs));
      s = { day, b: day.hour(hs) };
      this.idx.set(hs, s);
    }
    return s;
  }

  private touch(day: DayData, at: number): void {
    day.dirty = true;
    if (at > day.updatedAt) day.updatedAt = at;
  }

  private note(day: DayData, ref: AgentRef): void {
    if (ref.roomName && day.rooms.get(ref.room) !== ref.roomName) day.rooms.set(ref.room, ref.roomName);
    const m = ref.accountMeta;
    const cur = day.accounts.get(ref.account);
    if (m && (!cur || cur.name !== m.name || cur.short !== m.short || cur.color !== m.color)) day.accounts.set(ref.account, { ...m });
  }

  /** 在从 `hour` 开始的小时中累加 `status` 的 `ms`（不切分：演示模式用它拼出完整的小时）。 */
  addMsAt(ref: AgentRef, status: TimedStatus, hour: number, ms: number, at = hour): void {
    if (!(ms > 0)) return;
    const { day, b } = this.slot(hour);
    b.ms[status] += ms;
    partOf(b.rooms, ref.room).ms[status] += ms;
    partOf(b.accounts, ref.account).ms[status] += ms;
    if (!b.agents.has(ref.key)) b.agents.set(ref.key, [ref.room, ref.account]);
    this.note(day, ref);
    this.touch(day, at);
  }

  /** 记录 agent 在 `at` 所在小时的在场（当天的会话和子 agent），不计时。 */
  markPresent(ref: AgentRef, at: number): void {
    const { day, b } = this.slot(at);
    if (b.agents.has(ref.key)) return;
    b.agents.set(ref.key, [ref.room, ref.account]);
    this.note(day, ref);
    this.touch(day, at);
  }

  /** 把 [from, to) 区间按小时切分后累加到 `status`。 */
  addTime(ref: AgentRef, status: TimedStatus, from: number, to: number): void {
    forEachHour(from, to, (hs, ms) => this.addMsAt(ref, status, hs, ms, to));
  }

  addCount(ref: AgentRef, key: CountKey, n: number, at: number): void {
    if (!(n > 0)) return;
    const { day, b } = this.slot(at);
    b.counts[key] += n;
    partOf(b.rooms, ref.room).counts[key] += n;
    partOf(b.accounts, ref.account).counts[key] += n;
    this.note(day, ref);
    this.touch(day, at);
  }

  addWaitWallAt(hour: number, ms: number, at = hour): void {
    if (!(ms > 0)) return;
    const { day, b } = this.slot(hour);
    b.waitWallMs += ms;
    this.touch(day, at);
  }

  addWaitWall(from: number, to: number): void {
    forEachHour(from, to, (hs, ms) => this.addWaitWallAt(hs, ms, to));
  }

  /** 把一段等待保存在它开始的那一天。 */
  addWait(rec: WaitRecord): void {
    const { day } = this.slot(rec.start);
    day.waits.push(rec);
    if (day.waits.length > MAX_WAITS_PER_DAY) {
      // 已满：移除最短的已关闭等待。
      const length = (i: number) => day.waits[i].end - day.waits[i].start;
      let worst = -1;
      day.waits.forEach((w, i) => {
        if (w.open || w === rec) return;
        if (worst < 0 || length(i) < length(worst)) worst = i;
      });
      // 没有已关闭的可以移除（全都还开着）：移除所有等待中最短的那条，让上限始终生效。
      if (worst < 0) {
        for (let i = 0; i < day.waits.length; i++) if (worst < 0 || length(i) < length(worst)) worst = i;
      }
      day.waits.splice(worst, 1);
    }
    this.touch(day, rec.end);
  }

  touchWait(rec: WaitRecord): void {
    this.touch(this.slot(rec.start).day, rec.end);
  }

  removeWait(rec: WaitRecord): void {
    const { day } = this.slot(rec.start);
    const i = day.waits.indexOf(rec);
    if (i >= 0) {
      day.waits.splice(i, 1);
      this.touch(day, rec.end);
    }
  }

  /** `agentId` 从重启之前就存在、仍然打开的等待（在 `since` 之后结束）。 */
  findOpenWait(agentId: string, since: number): WaitRecord | undefined {
    for (const d of this.days.values()) {
      for (let i = d.waits.length - 1; i >= 0; i--) {
        const w = d.waits[i];
        if (w.open && w.agentId === agentId && w.end >= since) return w;
      }
    }
    return undefined;
  }
}

// ------------------------------------------------------------------ 查询：提问者时区中的那一天

interface Agg extends StatsTotals {
  agents: Set<string>;
}

function newAgg(): Agg {
  return { ms: zeroMs(), counts: zeroCounts(), sessions: 0, subagents: 0, waits: 0, longestWaitMs: 0, agents: new Set() };
}

function finishAgg(a: Agg): StatsTotals {
  let sessions = 0;
  let subagents = 0;
  for (const k of a.agents) {
    if (k.startsWith('m:')) sessions++;
    else if (k.startsWith('s:')) subagents++;
  }
  const counts = { ...a.counts, costUSD: Math.round(a.counts.costUSD * 10_000) / 10_000 };
  return { ms: roundMs(a.ms), counts, sessions, subagents, waits: a.waits, longestWaitMs: Math.round(a.longestWaitMs) };
}

function aggOf(map: Map<string, Agg>, key: string): Agg {
  let a = map.get(key);
  if (!a) map.set(key, (a = newAgg()));
  return a;
}

function basename(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/**
 * 从覆盖该日的文件日拼出 `dayKey` 这一天（`tz` 时区中的）（也传入前一天，
 * 用于昨天开始、跨越到今天的等待）。
 */
export function queryDay(datas: readonly DayData[], dayKey: string, tz: string, now: number, opts: { top?: number } = {}): DayStats {
  const { start, end } = dayRange(dayKey, tz);
  const sorted = [...datas].sort((a, b) => a.key.localeCompare(b.key));
  const roomNames = new Map<string, string>();
  const accMeta = new Map<string, AccountMeta>();
  const hours = new Map<number, HourBucket>();
  let updatedAt = 0;
  for (const d of sorted) {
    for (const [id, n] of d.rooms) roomNames.set(id, n);
    for (const [id, m] of d.accounts) accMeta.set(id, m);
    for (const [t, b] of d.hours) if (hourInRange(t, start, end)) hours.set(t, b);
  }

  const total = newAgg();
  let waitWallMs = 0;
  const rooms = new Map<string, Agg>();
  const accounts = new Map<string, Agg>();
  for (const b of hours.values()) {
    addMsTo(total.ms, b.ms);
    addCountsTo(total.counts, b.counts);
    waitWallMs += b.waitWallMs;
    for (const [id, p] of b.rooms) {
      const a = aggOf(rooms, id);
      addMsTo(a.ms, p.ms);
      addCountsTo(a.counts, p.counts);
    }
    for (const [id, p] of b.accounts) {
      const a = aggOf(accounts, id);
      addMsTo(a.ms, p.ms);
      addCountsTo(a.counts, p.counts);
    }
    for (const [k, [room, acc]] of b.agents) {
      total.agents.add(k);
      aggOf(rooms, room).agents.add(k);
      aggOf(accounts, acc).agents.add(k);
    }
    for (const d of sorted) if (d.hours.get(b.t) === b && d.updatedAt > updatedAt) updatedAt = d.updatedAt;
  }

  // 触及这一天的等待（跨越午夜的那段会出现在两天里，并带有完整时长）。
  const seen = new Set<string>();
  const waits: WaitRecord[] = [];
  for (const d of sorted) {
    for (const w of d.waits) {
      if (w.end <= start || w.start >= end || w.end - w.start < MIN_WAIT_MS) continue;
      const key = `${w.agentId}|${w.start}`;
      if (seen.has(key)) continue;
      seen.add(key);
      waits.push(w);
    }
  }
  for (const w of waits) {
    const ms = w.end - w.start;
    for (const a of [total, aggOf(rooms, w.roomId), aggOf(accounts, w.account)]) {
      a.waits++;
      if (ms > a.longestWaitMs) a.longestWaitMs = ms;
    }
  }
  const top = [...waits].sort((a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start).slice(0, opts.top ?? TOP_WAITS);

  const hourList: HourDayStats[] = [];
  for (let t = hourStart(start); t < end; t += HOUR_MS) {
    if (!hourInRange(t, start, end)) continue;
    hourList.push({ t, hour: localHourOf(Math.max(t, start), tz), ms: roundMs(hours.get(t)?.ms ?? zeroMs()) });
  }

  const roomName = (id: string) => roomNames.get(id) ?? basename(id);
  const roomList: RoomDayStats[] = [...rooms]
    .map(([id, a]) => ({ id, name: roomName(id), ...finishAgg(a) }))
    .sort((a, b) => b.ms.waiting - a.ms.waiting || totalMs(b.ms) - totalMs(a.ms) || a.name.localeCompare(b.name));
  const accountList: AccountDayStats[] = [...accounts]
    .map(([id, a]) => {
      const m = accMeta.get(id);
      return { id, name: m?.name ?? id, short: m?.short ?? '?', color: m?.color ?? '#8b98b3', ...finishAgg(a) };
    })
    .sort((a, b) => b.ms.working - a.ms.working || totalMs(b.ms) - totalMs(a.ms) || a.name.localeCompare(b.name));

  const out: DayStats = {
    day: dayKey,
    tz,
    start,
    end,
    totals: { ...finishAgg(total), waitWallMs: Math.round(waitWallMs) },
    rooms: roomList,
    accounts: accountList,
    hours: hourList,
    waits: top.map((w) => {
      const item: WaitDayStats = {
        agentId: w.agentId,
        agentName: w.agentName,
        roomId: w.roomId,
        roomName: roomName(w.roomId),
        account: w.account,
        start: w.start,
        end: w.end,
        ms: w.end - w.start,
      };
      if (w.reason) item.reason = w.reason;
      if (w.open && now - w.end < 10_000) item.ongoing = true;
      return item;
    }),
  };
  if (updatedAt) out.updatedAt = updatedAt;
  return out;
}

/** 在 `tz` 时区中有数据的天，来自各文件日有数据的小时。 */
export function daysFromHours(hours: Iterable<number>, tz: string): Set<string> {
  const out = new Set<string>();
  for (const t of hours) out.add(dayKeyOf(t + HOUR_MS / 2, tz));
  return out;
}

/** 覆盖 [from, to) 的文件日（`fileTz` 时区）。 */
export function fileDaysCovering(from: number, to: number, fileTz: string): string[] {
  const out = new Set<string>();
  for (let t = from; t < to; t += 6 * HOUR_MS) out.add(dayKeyOf(t, fileTz));
  out.add(dayKeyOf(Math.max(from, to - 1), fileTz));
  return [...out].sort();
}

/** 对 `dayKey` 的查询：当天和前一天的文件日（跨越午夜的等待）。 */
export function fileDaysForQuery(dayKey: string, tz: string, fileTz: string): string[] {
  const { start, end } = dayRange(dayKey, tz);
  return fileDaysCovering(start - DAY_MS, end, fileTz);
}

// ------------------------------------------------------------------ 追踪器

/** 追踪器观察的内容：agent 以及房间和账号的名称（一个 OfficeSnapshot 即可）。 */
export interface StatsView {
  agents: readonly AgentInfo[];
  rooms: readonly { id: string; name: string }[];
  accounts: readonly { id: string; name: string; short: string; color: string }[];
}

export interface TrackerOptions {
  /** 观察起点（epoch ms）：在此之前出现的 prompt（启动时重读 transcript）不计入。 */
  startedAt: number;
}

interface Baseline {
  toolCalls: number;
  tokensIn: number;
  tokensOut: number;
  costUSD: number;
}

interface Track {
  sessionId: string;
  status: AgentStatus;
  lastAt: number;
  seenAt: number;
  /** 每个累计数字已见过的最大值（只有超过它的部分才算新用量）。 */
  hw: Baseline;
  costKnown: boolean;
  /** 从零开始计数（观察开始之后才诞生的 agent）。 */
  fresh: boolean;
  tasksDone: number;
  settleUntil: number;
  /** 已计入的 prompt（活动 id）。 */
  prompts: string[];
  wait?: WaitRecord;
}

function baselineOf(a: AgentInfo): Baseline {
  const s = a.stats;
  return { toolCalls: num(s.toolCalls), tokensIn: num(s.tokensIn), tokensOut: num(s.tokensOut), costUSD: num(s.costUSD) };
}

function maxBaseline(a: Baseline, b: Baseline): Baseline {
  return {
    toolCalls: Math.max(a.toolCalls, b.toolCalls),
    tokensIn: Math.max(a.tokensIn, b.tokensIn),
    tokensOut: Math.max(a.tokensOut, b.tokensOut),
    costUSD: Math.max(a.costUSD, b.costUSD),
  };
}

const ZERO_BASELINE: Baseline = { toolCalls: 0, tokensIn: 0, tokensOut: 0, costUSD: 0 };

function isEmpty(b: Baseline): boolean {
  return b.toolCalls === 0 && b.tokensIn === 0 && b.tokensOut === 0;
}

function completedTasks(a: AgentInfo): number {
  return a.tasks.reduce((n, t) => n + (t.status === 'completed' ? 1 : 0), 0);
}

/**
 * 按状态累加每个 agent 的时间并汇总计数（`AgentInfo.stats` 累计数字的增量、
 * prompt 和已完成任务），全部写入一个 StatsBook。每约 1 s 调用一次 observe()。
 */
export class StatsTracker {
  private readonly tracks = new Map<string, Track>();
  private lastSample: number | undefined;
  readonly startedAt: number;

  constructor(
    readonly book: StatsBook,
    opts: TrackerOptions,
  ) {
    this.startedAt = opts.startedAt;
  }

  /** 被跟踪的 agent（包括刚消失不久的）。供测试使用。 */
  get size(): number {
    return this.tracks.size;
  }

  observe(view: StatsView, now: number): void {
    const dt = this.lastSample === undefined ? Infinity : now - this.lastSample;
    this.lastSample = now;
    const roomNames = new Map(view.rooms.map((r) => [r.id, r.name]));
    const accounts = new Map(view.accounts.map((a) => [a.id, { name: a.name, short: a.short, color: a.color }]));
    const waiting: Array<[number, number]> = [];
    const present = new Set<string>();
    for (const a of view.agents) {
      present.add(a.id);
      const ref: AgentRef = {
        key: a.kind === 'main' ? `m:${a.sessionId}` : `s:${a.id}`,
        room: a.roomId,
        roomName: roomNames.get(a.roomId) ?? basename(a.roomId),
        account: a.account,
      };
      const meta = accounts.get(a.account);
      if (meta) ref.accountMeta = meta;
      let t = this.tracks.get(a.id);
      let sampleDt = dt;
      if (!t) {
        t = this.begin(a, now);
        this.tracks.set(a.id, t);
        // 第一次：已经在数字里的部分可疑为重读（跳变上限仍然生效）。
        sampleDt = 0;
        // 已经算作在场（快速的子 agent 可能在下次采样前就完成）。
        if (isTimedStatus(a.status) || t.fresh) this.book.markPresent(ref, now);
      } else {
        this.integrate(t, a, ref, now, waiting);
      }
      t.seenAt = now;
      t.status = a.status;
      this.countPrompts(t, a, ref, now);
      this.countDeltas(t, a, ref, now, sampleDt);
    }
    for (const [id, t] of this.tracks) {
      if (present.has(id)) continue;
      // 消失了（宽限期结束、日志被重写……）。如果很快回来，就从原处继续（连
      // 等待都保持不变）；基线再保留更长时间。
      if (now - t.seenAt > MAX_GAP_MS) this.closeWait(t);
      if (now - t.seenAt > KEEP_GONE_MS) this.tracks.delete(id);
    }
    for (const [s, e] of mergeIntervals(waiting)) this.book.addWaitWall(s, e);
  }

  private begin(a: AgentInfo, now: number): Track {
    const cur = baselineOf(a);
    // 在起点之后才诞生的子 agent，或新会话（还没有数字）：从零开始计数。
    const fresh = a.startedAt >= this.startedAt && (a.kind === 'sub' || isEmpty(cur));
    return {
      sessionId: a.sessionId,
      status: a.status,
      lastAt: now,
      seenAt: now,
      hw: fresh ? { ...ZERO_BASELINE } : cur,
      costKnown: fresh || a.stats.costUSD !== undefined,
      fresh,
      tasksDone: fresh ? 0 : completedTasks(a),
      settleUntil: fresh ? 0 : now + Math.max(SETTLE_MS, this.startedAt + BOOT_SETTLE_MS - now),
      prompts: [],
    };
  }

  private integrate(t: Track, a: AgentInfo, ref: AgentRef, now: number, waiting: Array<[number, number]>): void {
    const from = t.lastAt;
    t.lastAt = now;
    if (now <= from) return;
    if (now - from > MAX_GAP_MS) {
      // 长时间停顿（服务器停止、电脑休眠）：这段区间不计入，等待重新开始。
      this.closeWait(t);
      return;
    }
    const split = a.statusSince > from && a.statusSince < now ? a.statusSince : undefined;
    if (split !== undefined && t.status !== a.status) {
      this.segment(t, a, ref, t.status, from, split, waiting);
      this.segment(t, a, ref, a.status, split, now, waiting);
    } else {
      this.segment(t, a, ref, a.status, from, now, waiting);
    }
  }

  private segment(t: Track, a: AgentInfo, ref: AgentRef, status: AgentStatus, s: number, e: number, waiting: Array<[number, number]>): void {
    if (e <= s) return;
    if (!isTimedStatus(status)) {
      this.closeWait(t);
      return;
    }
    this.book.addTime(ref, status, s, e);
    if (status !== 'waiting') {
      this.closeWait(t);
      return;
    }
    waiting.push([s, e]);
    if (t.wait && s - t.wait.end <= WAIT_JOIN_MS) {
      t.wait.end = e;
      this.book.touchWait(t.wait);
      return;
    }
    this.closeWait(t);
    // 服务器重启之前就已经打开的等待：保持不变。
    const prev = this.book.findOpenWait(a.id, s - MAX_GAP_MS);
    if (prev) {
      prev.end = e;
      this.book.touchWait(prev);
      t.wait = prev;
      return;
    }
    const rec: WaitRecord = { agentId: a.id, agentName: a.name, roomId: a.roomId, account: a.account, start: s, end: e, open: true };
    if (a.waitingFor) rec.reason = a.waitingFor;
    this.book.addWait(rec);
    t.wait = rec;
  }

  private closeWait(t: Track): void {
    const w = t.wait;
    if (!w) return;
    t.wait = undefined;
    delete w.open;
    if (w.end - w.start < MIN_WAIT_MS) this.book.removeWait(w);
    else this.book.touchWait(w);
  }

  private countPrompts(t: Track, a: AgentInfo, ref: AgentRef, now: number): void {
    for (const act of a.recent) {
      if (act.kind !== 'prompt' || act.at < this.startedAt || t.prompts.includes(act.id)) continue;
      t.prompts.push(act.id);
      if (t.prompts.length > 64) t.prompts.shift();
      this.book.addCount(ref, 'prompts', 1, Math.min(act.at, now));
    }
  }

  private countDeltas(t: Track, a: AgentInfo, ref: AgentRef, now: number, dt: number): void {
    const cur = baselineOf(a);
    const done = completedTasks(a);
    if (a.sessionId !== t.sessionId) {
      // 同一进程里的 /clear（新 transcript，空的）或 /resume（旧 transcript，带数字）。
      t.sessionId = a.sessionId;
      t.fresh = isEmpty(cur);
      t.hw = t.fresh ? { ...ZERO_BASELINE } : cur;
      t.costKnown = t.fresh || a.stats.costUSD !== undefined;
      t.tasksDone = t.fresh ? 0 : done;
      t.settleUntil = t.fresh ? 0 : now + SETTLE_MS;
      t.prompts = [];
      return;
    }
    if (a.stats.costUSD !== undefined && !t.costKnown) {
      // 成本刚刚出现：对老 agent 来说这是整个会话到目前为止的总量，不是新支出。
      t.costKnown = true;
      if (!t.fresh) t.hw.costUSD = Math.max(t.hw.costUSD, cur.costUSD);
    }
    if (now < t.settleUntil) {
      t.hw = maxBaseline(t.hw, cur);
      t.tasksDone = done;
      return;
    }
    const d: Baseline = {
      toolCalls: Math.max(0, cur.toolCalls - t.hw.toolCalls),
      tokensIn: Math.max(0, cur.tokensIn - t.hw.tokensIn),
      tokensOut: Math.max(0, cur.tokensOut - t.hw.tokensOut),
      costUSD: Math.max(0, cur.costUSD - t.hw.costUSD),
    };
    t.hw = maxBaseline(t.hw, cur);
    const jump =
      d.toolCalls > JUMP_LIMITS.toolCalls || d.tokensIn > JUMP_LIMITS.tokensIn || d.tokensOut > JUMP_LIMITS.tokensOut || d.costUSD > JUMP_LIMITS.costUSD;
    if (dt <= JUMP_WINDOW_MS && jump) {
      t.tasksDone = done;
      return;
    }
    this.book.addCount(ref, 'toolCalls', d.toolCalls, now);
    this.book.addCount(ref, 'tokensIn', d.tokensIn, now);
    this.book.addCount(ref, 'tokensOut', d.tokensOut, now);
    this.book.addCount(ref, 'costUSD', d.costUSD, now);
    // 任务：列表会不定时被整体替换（TodoWrite），所以只计入上升的部分。
    if (done > t.tasksDone) this.book.addCount(ref, 'tasksDone', done - t.tasksDone, now);
    t.tasksDone = done;
  }
}

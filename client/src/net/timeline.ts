// 浏览器中的时间回溯：获取服务器录制的时间线（GET /api/timeline/*）并
// 重建一天中任意时刻的办公室（格式见 shared/timeline.ts）。重建
// 从上一个 keyframe 开始并应用 delta 直到该时刻；向前移动时只应用
// 缺失的部分。同时按分钟汇总这一天（在场并工作的 agent）用于图表和峰值。
import type { Activity, OfficeSnapshot } from '../../../shared/types';
import {
  applyChanges,
  emptyFrame,
  frameOf,
  isDayKey,
  parseTimeline,
  toAccountInfo,
  toActivity,
  toAgentInfo,
  toRoomInfo,
  type TimelineAgent,
  type TimelineFrame,
  type TimelineRecord,
} from '../../../shared/timeline';
import { tr } from '../../../shared/i18n';

export interface TimelineDayInfo {
  /** YYYY-MM-DD。 */
  day: string;
  bytes: number;
  /** 当天第一条和最后一条记录（epoch ms）。 */
  from: number;
  to: number;
}

export interface TimelineDays {
  /** 服务器正在录制（OFFICECREW_TIMELINE 没有关闭它）。 */
  recording: boolean;
  days: TimelineDayInfo[];
}

export async function fetchTimelineDays(signal?: AbortSignal): Promise<TimelineDays> {
  const res = await fetch('/api/timeline/days', { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = (await res.json()) as Partial<TimelineDays>;
  const days = Array.isArray(body.days) ? body.days.filter((d) => isDayKey(d?.day) && Number.isFinite(d.from) && Number.isFinite(d.to)) : [];
  return { recording: body.recording === true, days };
}

export async function fetchTimelineDay(day: string, signal?: AbortSignal): Promise<TimelineRecord[]> {
  if (!isDayKey(day)) throw new Error(tr('dia inválido'));
  const res = await fetch(`/api/timeline/${day}`, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return parseTimeline(await res.text());
}

/** 时间线中的一分钟：在场、工作中和等待你处理的 agent 的最大数量。 */
export interface TimelineBucket {
  at: number;
  present: number;
  working: number;
  waiting: number;
}

export interface TimelinePeak {
  at: number;
  working: number;
  present: number;
}

export const BUCKET_MS = 60_000;
/** 重建快照中每个 agent 的最近活动（类似服务器的 SNAPSHOT_RECENT）。 */
const RECENT = 8;
/** 超过约 1.5 个 keyframe 间隔却没有任何记录后的余量：此后为“无数据”。 */
const GAP_SLACK_MS = 60_000;
const PEAKS = 4;
/** 两个峰值之间的最小间隔：录制周期的 1/8，介于 10 min 和 1 h 之间。 */
const peakSpacing = (span: number) => Math.min(60 * 60_000, Math.max(10 * 60_000, span / 8));

export interface ReplayView {
  /** 显示演示模式的 agent。 */
  includeDemo: boolean;
}

const visible = (demo: boolean | undefined, view: ReplayView) => view.includeDemo || !demo;

export class TimelineReplay {
  readonly from: number;
  readonly to: number;
  readonly hasDemo: boolean;
  readonly hasReal: boolean;
  /** `records` 中各个 keyframe 的索引。 */
  private readonly keys: number[] = [];
  private frame: TimelineFrame = emptyFrame();
  /** 已应用的最后一条记录（-1 = 在第一条之前）。 */
  private cursor = -1;
  /** 当前点位生效的 keyframe 间隔。 */
  private every = 300_000;
  private recent = new Map<string, Activity[]>();
  private rev = 0;
  private readonly createdAt = Date.now();
  private bucketCache = new Map<boolean, TimelineBucket[]>();

  constructor(
    readonly day: string,
    readonly records: TimelineRecord[],
  ) {
    let demo = false;
    let real = false;
    records.forEach((r, i) => {
      if (r.t === 'k') {
        this.keys.push(i);
        for (const a of r.agents) a.demo ? (demo = true) : (real = true);
      } else if (r.t === 'd') {
        for (const [, p] of r.agents ?? []) if (p && typeof p.id === 'string') p.demo ? (demo = true) : (real = true);
      }
    });
    this.hasDemo = demo;
    this.hasReal = real;
    this.from = records[0]?.at ?? 0;
    this.to = records[records.length - 1]?.at ?? this.from;
  }

  get empty(): boolean {
    return this.records.length === 0;
  }

  /** 将重建推进到时刻 `t`（向后或跳得很远时：从上一个 keyframe 重新开始）。 */
  moveTo(t: number): void {
    const target = this.indexAt(t);
    if (target === this.cursor) return;
    if (target < 0) {
      this.frame = emptyFrame();
      this.recent.clear();
      this.cursor = -1;
      return;
    }
    let start: number;
    if (target < this.cursor || this.cursor < 0) {
      // 向后（或从头）：从上一个 keyframe 重新开始，recent 中没有“未来”的活动。
      start = this.keyAtOrBefore(target);
      this.recent.clear();
      if (start < 0) {
        this.frame = emptyFrame();
        start = 0;
      }
    } else {
      // 向前：若路径上有 keyframe，直接跳到它。
      start = this.cursor + 1;
      const k = this.keyAtOrBefore(target);
      if (k > this.cursor) start = k;
    }
    for (let i = start; i <= target; i++) this.apply(i);
    this.cursor = target;
  }

  /** `t` 时刻没有数据：录制开始之前、服务器已停止（标记了结束）或静默过久。 */
  isOff(t: number): boolean {
    if (this.cursor < 0) return true;
    const last = this.records[this.cursor];
    if (last.t === 'end') return true;
    return t - last.at > this.every * 1.5 + GAP_SLACK_MS;
  }

  /** 最近的结束标记是因为当天的大小上限。 */
  get limited(): boolean {
    const last = this.records[this.cursor];
    return last?.t === 'end' && last.reason === 'limit';
  }

  /** `t` 时刻的快照（先调用 moveTo(t)），就像来自服务器一样。 */
  snapshot(t: number, view: ReplayView): OfficeSnapshot {
    const off = this.isOff(t);
    const agents = off
      ? []
      : [...this.frame.agents.values()].filter((a) => visible(a.demo, view)).map((a) => toAgentInfo(a, this.recent.get(a.id) ?? []));
    const rooms = off ? [] : [...this.frame.rooms.values()].filter((r) => visible(r.demo, view)).map(toRoomInfo);
    const accounts = [...this.frame.accounts.values()].filter((a) => visible(a.demo, view)).map((a) => toAccountInfo(a, t));
    return {
      rev: ++this.rev,
      serverTime: t,
      rooms: rooms.sort((a, b) => a.slot - b.slot),
      agents,
      accounts,
      meta: {
        demo: agents.some((a) => this.frame.agents.get(a.id)?.demo),
        sources: [],
        startedAt: this.createdAt,
        version: 'timelapse',
        // 回溯时没有终端：对话属于现在，而不是被重现的时刻。
        terminal: false,
      },
    };
  }

  /** 在场的、工作中的和等待中的 agent，逐分钟统计（用于时间线图表）。 */
  buckets(view: ReplayView): TimelineBucket[] {
    const hit = this.bucketCache.get(view.includeDemo);
    if (hit) return hit;
    const out: TimelineBucket[] = [];
    if (this.empty) return out;
    const base = Math.floor(this.from / BUCKET_MS) * BUCKET_MS;
    const n = Math.min(2 * 1441, Math.floor((this.to - base) / BUCKET_MS) + 1);
    for (let i = 0; i < n; i++) out.push({ at: base + i * BUCKET_MS, present: 0, working: 0, waiting: 0 });
    const frame = emptyFrame();
    let every = 300_000;
    let ended = false;
    let counts = { present: 0, working: 0, waiting: 0 };
    let lastAt = this.from;
    const fill = (fromAt: number, toAt: number, c: typeof counts) => {
      // 从上一记录到本条，状态没有变化（除非长时间静默 = 服务器停止）。
      const until = ended ? fromAt : Math.min(toAt, fromAt + every * 1.5 + GAP_SLACK_MS);
      for (let i = Math.max(0, Math.floor((fromAt - base) / BUCKET_MS)); i < n && base + i * BUCKET_MS <= until; i++) {
        const b = out[i];
        b.present = Math.max(b.present, c.present);
        b.working = Math.max(b.working, c.working);
        b.waiting = Math.max(b.waiting, c.waiting);
      }
    };
    for (const r of this.records) {
      fill(lastAt, r.at, counts);
      if (r.t === 'k') {
        const f = frameOf(r);
        frame.agents = f.agents;
        frame.rooms = f.rooms;
        frame.accounts = f.accounts;
        every = r.every;
        ended = false;
      } else if (r.t === 'd') {
        applyChanges(frame, r);
        ended = false;
      } else ended = true;
      counts = ended ? { present: 0, working: 0, waiting: 0 } : count(frame, view);
      lastAt = r.at;
      fill(r.at, r.at, counts);
    }
    this.bucketCache.set(view.includeDemo, out);
    return out;
  }

  /** 峰值时刻（同时工作的 agent 最多），彼此间隔，按时间顺序。 */
  peaks(view: ReplayView): TimelinePeak[] {
    const ranked = this.buckets(view)
      .filter((b) => b.working > 0)
      .sort((a, b) => b.working - a.working || b.present - a.present || a.at - b.at);
    const out: TimelinePeak[] = [];
    const spacing = peakSpacing(this.to - this.from);
    for (const b of ranked) {
      if (out.length >= PEAKS) break;
      if (out.some((p) => Math.abs(p.at - b.at) < spacing)) continue;
      out.push({ at: b.at, working: b.working, present: b.present });
    }
    return out.sort((a, b) => a.at - b.at);
  }

  // ---------------------------------------------------------------- 内部实现

  private apply(i: number): void {
    const r = this.records[i];
    if (r.t === 'k') {
      this.frame = frameOf(r);
      this.every = r.every;
      for (const id of [...this.recent.keys()]) if (!this.frame.agents.has(id)) this.recent.delete(id);
      for (const a of r.agents) this.remember(a);
    } else if (r.t === 'd') {
      applyChanges(this.frame, r);
      for (const [id, p] of r.agents ?? []) {
        if (!p) this.recent.delete(id);
        else if (p.activity) {
          const a = this.frame.agents.get(id);
          if (a) this.remember(a);
        }
      }
    }
  }

  /** 把当前活动累积到 agent 的 `recent` 中（不重复最后一条）。 */
  private remember(a: TimelineAgent): void {
    if (!a.activity) return;
    const act = toActivity(a.id, a.activity);
    const list = this.recent.get(a.id) ?? [];
    if (list[list.length - 1]?.id === act.id) return;
    list.push(act);
    if (list.length > RECENT) list.splice(0, list.length - RECENT);
    this.recent.set(a.id, list);
  }

  /** 最后一条 `at` <= t 的记录（-1 = 在第一条之前）。记录按 `at` 排序。 */
  private indexAt(t: number): number {
    let lo = 0;
    let hi = this.records.length - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.records[mid].at <= t) {
        ans = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return ans;
  }

  /** 记录 `i` 或其之前最后一个 keyframe 的索引（-1 = 没有）。 */
  private keyAtOrBefore(i: number): number {
    let ans = -1;
    for (const k of this.keys) {
      if (k > i) break;
      ans = k;
    }
    return ans;
  }
}

function count(frame: TimelineFrame, view: ReplayView): { present: number; working: number; waiting: number } {
  let present = 0;
  let working = 0;
  let waiting = 0;
  for (const a of frame.agents.values()) {
    if (!visible(a.demo, view) || a.status === 'offline' || a.status === 'done') continue;
    present++;
    if (a.status === 'working') working++;
    else if (a.status === 'waiting') waiting++;
  }
  return { present, working, waiting };
}

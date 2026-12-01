// 「我的一天」：面板的纯函数（不碰 DOM），测试在 ui/daystats-model.test.ts。接收 API 的
// DayStats（shared/daystats.ts），返回界面要绘制的内容：亮点、按状态堆叠且共用比例的
// 条形、带「整数」刻度的按小时柱、账号占比、等待排行和标签。
import {
  TIMED_STATUSES,
  totalMs,
  type AccountDayStats,
  type DayStats,
  type HourDayStats,
  type RoomDayStats,
  type StatsSource,
  type StatusMs,
  type TimedStatus,
  type WaitDayStats,
} from '../../../shared/daystats';
import { formatInt, formatTokens, formatUSD } from './format';
import { intlLocale, tr } from '../../../shared/i18n';

/** 面板中各状态的标签（与办公区同一套词汇，从等待者的视角）。 */
export const STATUS_TEXT: Record<TimedStatus, string> = {
  waiting: tr('等待你处理'),
  working: tr('工作中'),
  idle: tr('空闲'),
  shell: tr('等待命令完成'),
};

/**
 * agent 时间："12 s"、"3 min"、"2 h 10 min"，超过一天则 "27 h 5 min"（多个 agent 的合计
 * 超过 24 h 也不会变成「天」）。
 */
export function formatAgentTime(ms: number): string {
  const v = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  if (v < 60_000) return `${Math.floor(v / 1_000)} s`;
  if (v < 3_600_000) return `${Math.floor(v / 60_000)} min`;
  const h = Math.floor(v / 3_600_000);
  const m = Math.floor((v % 3_600_000) / 60_000);
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** 可见的状态（图例可逐个开关），始终按堆叠顺序。 */
export type Visible = ReadonlySet<TimedStatus>;

export const ALL_VISIBLE: Visible = new Set(TIMED_STATUSES);

export function visibleTotal(ms: StatusMs, visible: Visible): number {
  return TIMED_STATUSES.reduce((n, s) => n + (visible.has(s) ? ms[s] : 0), 0);
}

export interface Segment {
  status: TimedStatus;
  ms: number;
  /** 占比例的宽度（或高度），单位为 %。 */
  pct: number;
}

/** 堆叠条的各段（只含可见且非空的状态），按 `scale` 的百分比。 */
export function segments(ms: StatusMs, visible: Visible, scale: number): Segment[] {
  if (!(scale > 0)) return [];
  return TIMED_STATUSES.filter((s) => visible.has(s) && ms[s] > 0).map((s) => ({ status: s, ms: ms[s], pct: (ms[s] / scale) * 100 }));
}

/** 包含每个状态的句子（供屏幕阅读器和表格）："esperando você 12 min, trabalhando 1 h 5 min"。 */
export function statusSummary(ms: StatusMs, visible: Visible = ALL_VISIBLE): string {
  const parts = TIMED_STATUSES.filter((s) => visible.has(s) && ms[s] > 0).map((s) => `${STATUS_TEXT[s].toLowerCase()} ${formatAgentTime(ms[s])}`);
  return parts.length ? parts.join(', ') : tr('暂无时间记录');
}

// ---------------------------------------------------------------- 亮点

export interface Highlights {
  waiting: string;
  waitingMs: number;
  /** "12 min · Marina em loja, às 14:32"（没有等待时为空）。 */
  longest: string;
  /** "Alguém esperou por você durante 35 min"（按实际时间计）。 */
  wall: string;
  waits: string;
  working: string;
  sessions: string;
  subagents: string;
  tokens: string;
  tokensDetail: string;
  /** transcript 没有带来成本时显示 "—"。 */
  cost: string;
  costHint: string;
  prompts: string;
  /** 葡语文案示例："84 ferramentas · 6 tarefas concluídas"（84 个工具 · 6 个任务已完成） */
  activity: string;
}

/**
 * `codex` = 当天有 Codex 账号工作过：成本只包含 Claude Code 的（Codex 不记录成本，只记
 * token），提示中会说明。
 */
export function highlights(stats: DayStats, clock: (t: number) => string, codex = false): Highlights {
  const t = stats.totals;
  const c = t.counts;
  const top = stats.waits[0];
  const plural = (n: number, one: string, many: string) => `${formatInt(n)} ${n === 1 ? one : many}`;
  return {
    waiting: formatAgentTime(t.ms.waiting),
    waitingMs: t.ms.waiting,
    longest: top ? tr('{0} · {2} 中的 {1}，于 {3}{4}', [formatAgentTime(top.ms), top.agentName, top.roomName, clock(top.start), top.ongoing ? tr('（仍在等待）') : '']) : '',
    wall: t.waitWallMs > 0 ? tr('今天有智能体等待你处理的时长为 {0}', [formatAgentTime(t.waitWallMs)]) : '',
    waits: t.waits ? plural(t.waits, tr('次等待'), tr('次等待｜esperas')) : t.ms.waiting > 0 ? tr('只有几秒钟的短暂等待') : tr('无等待'),
    working: formatAgentTime(t.ms.working),
    sessions: formatInt(t.sessions),
    subagents: plural(t.subagents, tr('个子智能体'), tr('个子智能体｜subagentes')),
    tokens: formatTokens(c.tokensIn + c.tokensOut),
    tokensDetail: tr('输入 {0} · 输出 {1}', [formatTokens(c.tokensIn), formatTokens(c.tokensOut)]),
    cost: c.costUSD > 0 ? formatUSD(c.costUSD) : '—',
    costHint:
      c.costUSD > 0
        ? codex
          ? tr('仅适用于 Claude Code：Codex 只记录 Token，不记录费用')
          : tr('费用由 Claude Code 自行计算')
        : c.tokensIn + c.tokensOut > 0
          ? codex
            ? tr('Codex 只记录 Token，不记录费用')
            : tr('会话记录中没有费用数据')
          : tr('暂无费用记录'),
    prompts: formatInt(c.prompts),
    activity: `${plural(c.toolCalls, tr('次工具调用'), tr('次工具调用｜ferramentas'))} · ${plural(c.tasksDone, tr('项任务已完成'), tr('项任务已完成｜tarefas concluídas'))}`,
  };
}

// ---------------------------------------------------------------- 按项目

export interface RoomRow {
  id: string;
  name: string;
  ms: StatusMs;
  total: number;
  segments: Segment[];
  /** 葡语文案示例："12 min esperando você"（等你 12 分钟） */
  waiting: string;
  /** 葡语文案示例："3 h 10 min no total"（总计 3 小时 10 分钟） */
  totalText: string;
  label: string;
}

/** 按项目的条形：共用比例（可见的最大总计），按 API 的顺序（等你最久的在前）。 */
export function roomRows(rooms: readonly RoomDayStats[], visible: Visible): RoomRow[] {
  const scale = Math.max(0, ...rooms.map((r) => visibleTotal(r.ms, visible)));
  return rooms
    .filter((r) => totalMs(r.ms) > 0)
    .map((r) => {
      const total = visibleTotal(r.ms, visible);
      return {
        id: r.id,
        name: r.name,
        ms: r.ms,
        total,
        segments: segments(r.ms, visible, scale),
        waiting: tr('等待你处理 {0}', [formatAgentTime(r.ms.waiting)]),
        totalText: tr('总计 {0}', [formatAgentTime(total)]),
        label: `${r.name}: ${statusSummary(r.ms, visible)}`,
      };
    });
}

// ---------------------------------------------------------------- 按小时

export interface AxisScale {
  /** 轴的上界（ms）。 */
  max: number;
  /** 刻度（ms），从下往上，不含零。 */
  ticks: number[];
}

const NICE_MINUTES = [5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 300, 360, 480, 600, 720, 960, 1200, 1440];

/** 为 `value` 计算「整数」纵轴（一小时内 agent 的 ms；有多个 agent 时会超过 60 分钟）。 */
export function niceAxis(value: number): AxisScale {
  const minutes = Math.max(1, value / 60_000);
  const top = NICE_MINUTES.find((m) => m >= minutes) ?? Math.ceil(minutes / 1440) * 1440;
  // 2 到 4 个等距整齐的刻度：2 h 起每 1 h（或 30 min）一个；更低时每 5 min 一个。
  const steps = top >= 120 ? [60, 30] : [5];
  let parts = 1;
  for (const unit of steps) {
    const p = [4, 3, 2].find((n) => Number.isInteger(top / n) && (top / n) % unit === 0);
    if (p) {
      parts = p;
      break;
    }
  }
  const step = top / parts;
  return { max: top * 60_000, ticks: Array.from({ length: parts }, (_, i) => (i + 1) * step * 60_000) };
}

/** 轴刻度的短标签："30 min"、"1 h"、"1 h 30"、"2 h"。 */
export function axisLabel(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} h ${String(m).padStart(2, '0')}` : `${h} h`;
}

export interface HourColumn {
  t: number;
  hour: number;
  ms: StatusMs;
  total: number;
  segments: Segment[];
  /** 葡语文案示例："14h–15h"（14 点–15 点） */
  range: string;
  label: string;
  /** 当前小时（仅在今天）。 */
  now: boolean;
  /** 尚未到来的小时（今天，当前时间之后）。 */
  future: boolean;
  /** 该列的 X 轴标签（每 `every` 小时一个）。 */
  tick: boolean;
}

export function hourColumns(hours: readonly HourDayStats[], visible: Visible, now: number, every = 3): { columns: HourColumn[]; axis: AxisScale } {
  const axis = niceAxis(Math.max(0, ...hours.map((h) => visibleTotal(h.ms, visible))));
  const columns = hours.map((h, i) => {
    const total = visibleTotal(h.ms, visible);
    const next = (h.hour + 1) % 24;
    const range = `${h.hour}h–${next}h`;
    return {
      t: h.t,
      hour: h.hour,
      ms: h.ms,
      total,
      segments: segments(h.ms, visible, axis.max),
      range,
      label: `${range}: ${statusSummary(h.ms, visible)}`,
      now: now >= h.t && now < (hours[i + 1]?.t ?? h.t + 3_600_000),
      future: h.t > now,
      tick: h.hour % every === 0,
    };
  });
  return { columns, axis };
}

// ---------------------------------------------------------------- 按账号

export interface AccountCard {
  id: string;
  name: string;
  short: string;
  color: string;
  /** 占当天工作时间中的比例（0–100）。 */
  share: number;
  shareText: string;
  working: string;
  waiting: string;
  sessions: string;
  tokens: string;
  /** null = Codex 账号（它不记录成本：卡片只显示 token）。 */
  cost: string | null;
  /** Codex 账号（镂空 chip）。 */
  codex: boolean;
}

/** `isCodex` 指出哪些账号属于 Codex（当天的协议不发工具：来自 snapshot 或 id 的形态）。 */
export function accountCards(accounts: readonly AccountDayStats[], isCodex: (id: string) => boolean = () => false): AccountCard[] {
  const work = accounts.reduce((n, a) => n + a.ms.working, 0);
  return accounts
    .filter((a) => totalMs(a.ms) > 0 || a.counts.tokensIn > 0)
    .map((a) => {
      const share = work > 0 ? Math.round((a.ms.working / work) * 100) : 0;
      const codex = isCodex(a.id);
      return {
        id: a.id,
        name: a.name,
        short: a.short,
        color: a.color,
        share,
        shareText: tr('占当日工作时长的 {0}%', [share]),
        working: formatAgentTime(a.ms.working),
        waiting: formatAgentTime(a.ms.waiting),
        sessions: `${formatInt(a.sessions)} ${a.sessions === 1 ? tr('个会话') : tr('个会话｜sessões')}${a.subagents ? ` · ${formatInt(a.subagents)} sub` : ''}`,
        tokens: formatTokens(a.counts.tokensIn + a.counts.tokensOut),
        cost: codex ? null : a.counts.costUSD > 0 ? formatUSD(a.counts.costUSD) : '—',
        codex,
      };
    });
}

// ---------------------------------------------------------------- 最长的等待

export interface WaitRow {
  key: string;
  rank: number;
  duration: string;
  /** 小条的宽度（占最长等待的百分比）。 */
  pct: number;
  agentName: string;
  roomName: string;
  account: string;
  /** "14:32–14:44" */
  when: string;
  reason?: string;
  ongoing: boolean;
  label: string;
}

export function waitRows(waits: readonly WaitDayStats[], clock: (t: number) => string): WaitRow[] {
  const longest = Math.max(1, ...waits.map((w) => w.ms));
  return waits.map((w, i) => {
    const when = w.ongoing ? tr('自 {0} 起', [clock(w.start)]) : `${clock(w.start)}–${clock(w.end)}`;
    const row: WaitRow = {
      key: `${w.agentId}|${w.start}`,
      rank: i + 1,
      duration: formatAgentTime(w.ms),
      pct: Math.max(2, (w.ms / longest) * 100),
      agentName: w.agentName,
      roomName: w.roomName,
      account: w.account,
      when,
      ongoing: !!w.ongoing,
      label: `${i + 1}º: ${formatAgentTime(w.ms)}, ${w.agentName} em ${w.roomName}, ${when}${w.reason ? tr('，持续 {0}', [w.reason]) : ''}${w.ongoing ? tr('，仍在等待') : ''}`,
    };
    if (w.reason) row.reason = w.reason;
    return row;
  });
}

// ---------------------------------------------------------------- 表格（每个图表对应的无障碍版本）

/** 状态表格的行：[名称, 每个可见状态..., 总计]。 */
export function statusTable<T extends { ms: StatusMs }>(items: readonly T[], name: (item: T) => string, visible: Visible): { head: string[]; rows: string[][] } {
  const cols = TIMED_STATUSES.filter((s) => visible.has(s));
  return {
    head: [...cols.map((s) => STATUS_TEXT[s]), 'Total'],
    rows: items.map((it) => [name(it), ...cols.map((s) => (it.ms[s] > 0 ? formatAgentTime(it.ms[s]) : '—')), formatAgentTime(visibleTotal(it.ms, visible))]),
  };
}

// ---------------------------------------------------------------- 站会稿

function csvCell(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function mdCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

/** 「我的一天」导出的站会稿（Markdown）。数字来自当天统计，不另算。 */
export function standupMarkdown(stats: DayStats, day: string, clock: (t: number) => string): string {
  const hl = highlights(stats, clock);
  const rooms = roomRows(stats.rooms, ALL_VISIBLE);
  const waits = waitRows(stats.waits, clock);
  const lines = [
    tr('# 站会稿 {0}', [day]),
    '',
    tr('- 等待你处理：{0}', [hl.waiting]),
    tr('- 工作中：{0}', [hl.working]),
    hl.longest ? tr('- 最长一次等待：{0}', [hl.longest]) : tr('- 最长一次等待：无'),
    tr('- 已完成任务：{0}', [formatInt(stats.totals.counts.tasksDone)]),
    tr('- 等待次数：{0}', [formatInt(stats.totals.waits)]),
    '',
    tr('## 按项目'),
    '',
    `| ${tr('项目')} | ${tr('等待你处理')} | ${tr('工作中')} | ${tr('总计')} |`,
    '| --- | --- | --- | --- |',
    ...rooms.map((r) => `| ${mdCell(r.name)} | ${formatAgentTime(r.ms.waiting)} | ${formatAgentTime(r.ms.working)} | ${formatAgentTime(r.total)} |`),
  ];
  if (waits.length) {
    lines.push('', tr('## 最长的等待'), '');
    for (const w of waits) lines.push(`- ${mdCell(w.agentName)} · ${mdCell(w.roomName)} · ${w.duration}${w.ongoing ? tr('（仍在等待）') : ''}`);
  }
  return `${lines.join('\n')}\n`;
}

/** 按项目的 CSV，给表格软件打开。时长用和站会稿相同的可读格式。 */
export function standupCsv(stats: DayStats): string {
  const rooms = roomRows(stats.rooms, ALL_VISIBLE);
  const head = [tr('项目'), tr('等待你处理'), tr('工作中'), tr('总计')];
  const rows = rooms.map((r) => [r.name, formatAgentTime(r.ms.waiting), formatAgentTime(r.ms.working), formatAgentTime(r.total)]);
  return `\uFEFF${[head, ...rows].map((row) => row.map(csvCell).join(',')).join('\n')}\n`;
}

// ---------------------------------------------------------------- 日期、URL 与刷新

const weekdayFmt = new Intl.DateTimeFormat(intlLocale(), { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: 'UTC' });

/** 「今天」「昨天」或 "qui., 01/10"（来自 "AAAA-MM-DD"，不依赖时区）。 */
export function dayLabel(day: string, today: string): string {
  if (day === today) return tr('今天');
  const [y, m, d] = day.split('-').map(Number);
  const t = Date.UTC(y, m - 1, d);
  const [ty, tm, td] = today.split('-').map(Number);
  if (Date.UTC(ty, tm - 1, td) - t === 86_400_000) return tr('昨天');
  return weekdayFmt.format(t);
}

export function statsUrl(day: string, tz: string, source?: StatsSource): string {
  const q = new URLSearchParams({ day, tz });
  if (source) q.set('source', source);
  return `/api/stats?${q}`;
}

export function daysUrl(tz: string): string {
  return `/api/stats/days?${new URLSearchParams({ tz })}`;
}

/** 面板只在打开且为今天时自动刷新。 */
export function shouldRefresh(open: boolean, day: string, today: string): boolean {
  return open && day === today;
}

/** 这一天没有任何内容可显示吗？ */
export function isEmptyDay(stats: DayStats): boolean {
  return totalMs(stats.totals.ms) === 0 && stats.totals.counts.tokensIn === 0 && stats.waits.length === 0;
}

// 按当前语言（默认 PT-BR）格式化（时间、数字、用量）。纯函数：不碰 DOM，测试在 ui/format.test.ts。
import { intlLocale, tr } from '../../../shared/i18n';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const LOCALE = intlLocale();

const numberFmt1 = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 });
const integerFmt = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 });
const usdFmt = new Intl.NumberFormat(LOCALE, { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });
// 所有语言都用 24 小时制（英语的 AM/PM 放不进 feed 那一列）。
const clockFmt = new Intl.DateTimeFormat(LOCALE, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const clockSecFmt = new Intl.DateTimeFormat(LOCALE, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const weekdayFmt = new Intl.DateTimeFormat(LOCALE, { weekday: 'short' });
const dateTimeFmt = new Intl.DateTimeFormat(LOCALE, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** 过去的相对时间：「agora」、「há 5 s」、「há 3 min」、「há 2 h」、「há 4 d」。 */
export function relativeTime(at: number, now: number): string {
  const diff = now - at;
  if (!Number.isFinite(diff) || diff < 5 * SECOND) return tr('agora');
  if (diff < MINUTE) return tr('há {0} s', [Math.floor(diff / SECOND)]);
  if (diff < HOUR) return tr('há {0} min', [Math.floor(diff / MINUTE)]);
  if (diff < DAY) return tr('há {0} h', [Math.floor(diff / HOUR)]);
  return tr('há {0} d', [Math.floor(diff / DAY)]);
}

/** 可读时长："12 s"、"3 min"、"2 h 10 min"、"3 d 4 h"。 */
export function formatDuration(ms: number): string {
  const v = Math.max(0, ms);
  if (v < MINUTE) return tr('{0} s', [Math.floor(v / SECOND)]);
  if (v < HOUR) return tr('{0} min', [Math.floor(v / MINUTE)]);
  if (v < DAY) {
    const h = Math.floor(v / HOUR);
    const m = Math.floor((v % HOUR) / MINUTE);
    return m ? tr('{0} h {1} min', [h, m]) : tr('{0} h', [h]);
  }
  const d = Math.floor(v / DAY);
  const h = Math.floor((v % DAY) / HOUR);
  return h ? tr('{0} d {1} h', [d, h]) : tr('{0} d', [d]);
}

/**
 * 仍在运行的事物的计时器："0:07"、"12:31"、"1:02:10"；从 1 天起为 "1 d 2 h"。
 * 每秒变化（适合「时间在走」）；负值（时钟不同步）显示为 "0:00"。
 */
export function formatElapsed(ms: number): string {
  const v = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  if (v >= DAY) return formatDuration(v);
  const total = Math.floor(v / SECOND);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** 倒计时：「em 2 h 10 min」、「em 5 min」、「em menos de 1 min」、「agora」。 */
export function formatCountdown(target: number, now: number): string {
  const diff = target - now;
  if (diff <= 0) return tr('agora');
  if (diff < MINUTE) return tr('em menos de 1 min');
  return tr('em {0}', [formatDuration(diff)]);
}

function startOfDay(t: number): number {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** `t` 与 `now` 相隔多少个日历日（本地时间）（0 = 同一天）。 */
export function calendarDayDiff(t: number, now: number): number {
  return Math.round((startOfDay(t) - startOfDay(now)) / DAY);
}

/**
 * 用量窗口何时重置："às 14:30"（今天）、"amanhã às 01:30" 或 "qui., 20:00"。
 * 已经过去的时刻返回 ""（绝不把过去的重置显示成下一次）。
 */
export function formatResetAt(resetsAt: number, now: number): string {
  if (!Number.isFinite(resetsAt) || resetsAt <= now) return '';
  const time = clockFmt.format(resetsAt);
  const days = calendarDayDiff(resetsAt, now);
  if (days <= 0) return tr('às {0}', [time]);
  if (days === 1) return tr('amanhã às {0}', [time]);
  return `${weekdayFmt.format(resetsAt)}, ${time}`;
}

/** 极简空间的紧凑时长："45s"、"29min"、"1h29"、"2h"、"3d4h"。 */
export function compactDuration(ms: number): string {
  const v = Math.max(0, ms);
  if (v < MINUTE) return tr('{0}s', [Math.floor(v / SECOND)]);
  if (v < HOUR) return tr('{0}min', [Math.floor(v / MINUTE)]);
  if (v < DAY) {
    const h = Math.floor(v / HOUR);
    const m = Math.floor((v % HOUR) / MINUTE);
    return m ? tr('{0}h{1}', [h, String(m).padStart(2, '0')]) : tr('{0}h', [h]);
  }
  const d = Math.floor(v / DAY);
  const h = Math.floor((v % DAY) / HOUR);
  return h ? tr('{0}d{1}h', [d, h]) : tr('{0}d', [d]);
}

export const FIVE_HOURS_MS = 5 * HOUR;
export const WEEK_MS = 7 * DAY;

/** 用量窗口的展示（5 小时或一周），已考虑数据的时效。 */
export interface UsageWindowView {
  /** 0–100 的百分比；当窗口在读取之后已重置则为 null（当前用量未知）。 */
  pct: number | null;
  /** 自读取数据以来窗口已重置。 */
  renewed: boolean;
  /** 下一次重置："em 1 h 29 min"（不足 24 h）、"amanhã, 13:49" 或 "qui., 13:49"；未知时为 ""。 */
  reset: string;
  /** 到重置的紧凑倒计时（"1h29"），用于小屏幕；未知时为 ""。 */
  resetShort: string;
  /** 用于提示和屏幕阅读器的完整句子。 */
  summary: string;
}

/**
 * `windowMs` 是窗口时长（5 小时或 7 天）：没有重置时间时，比这更早读取的数字
 * 已经失效（窗口肯定已重置）。
 */
export function usageWindowView(win: { utilization: number; resetsAt?: number } | undefined, fetchedAt: number, now: number, windowMs: number): UsageWindowView | null {
  if (!win) return null;
  const resetsAt = win.resetsAt !== undefined && Number.isFinite(win.resetsAt) ? win.resetsAt : undefined;
  const renewed = resetsAt !== undefined ? resetsAt <= now : now - fetchedAt >= windowMs;
  if (renewed) {
    return {
      pct: null,
      renewed: true,
      reset: tr('renovada'),
      resetShort: tr('renovada'),
      summary: tr('renovada depois da última leitura (uso atual desconhecido)'),
    };
  }
  const pct = clampPercent(win.utilization);
  if (resetsAt === undefined) return { pct, renewed: false, reset: '', resetShort: '', summary: tr('{0}% usado', [pct]) };
  const diff = resetsAt - now;
  let reset: string;
  if (diff < DAY) reset = formatCountdown(resetsAt, now);
  else {
    const time = clockFmt.format(resetsAt);
    reset = calendarDayDiff(resetsAt, now) === 1 ? tr('amanhã, {0}', [time]) : `${weekdayFmt.format(resetsAt)}, ${time}`;
  }
  const at = formatResetAt(resetsAt, now);
  return {
    pct,
    renewed: false,
    reset,
    resetShort: compactDuration(diff),
    summary: tr('{0}% usado · reinicia {1} ({2})', [pct, at, formatCountdown(resetsAt, now)]),
  };
}

/** "14:30:05" */
export function formatClock(at: number, withSeconds = true): string {
  return (withSeconds ? clockSecFmt : clockFmt).format(at);
}

/** 葡语文案示例："06 de out., 14:30"（10 月 6 日 14:30） */
export function formatDateTime(at: number): string {
  return dateTimeFmt.format(at);
}

/** 紧凑的 token 数："850"、"12,3 k"、"1,2 M"。 */
export function formatTokens(n: number): string {
  const v = Math.max(0, n);
  if (v < 1_000) return integerFmt.format(v);
  if (v < 1_000_000) return `${numberFmt1.format(v / 1_000)} k`;
  return `${numberFmt1.format(v / 1_000_000)} M`;
}

/** 带千位分隔符的整数："12.345"。 */
export function formatInt(n: number): string {
  return integerFmt.format(n);
}

/** 美元金额："US$ 1,23"。 */
export function formatUSD(n: number): string {
  return usdFmt.format(n).replace(/ /g, ' ');
}

/** 把使用率百分比限制在 0–100 并取整。 */
export function clampPercent(v: number | undefined): number {
  if (v === undefined || !Number.isFinite(v)) return 0;
  return Math.round(Math.min(100, Math.max(0, v)));
}

export type UsageLevel = 'ok' | 'warn' | 'crit';

/** 用量的颜色区间：绿 < 50%，琥珀 50–80%，红 >= 80%。 */
export function usageLevel(utilization: number): UsageLevel {
  if (utilization >= 80) return 'crit';
  if (utilization >= 50) return 'warn';
  return 'ok';
}

/** 葡语文案示例："1 agente"（1 个智能体）、"3 agentes"（3 个智能体） */
export function plural(n: number, singular: string, pluralForm: string): string {
  return `${formatInt(n)} ${n === 1 ? singular : pluralForm}`;
}

/** 去掉重音并归一化，用于搜索（"João" -> "joao"）。 */
export function normalizeSearch(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();
}

/** 模型的短名称："claude-opus-5-5" -> "Opus 5.5"。无法识别时保留原样。 */
export function prettyModel(model: string | undefined): string {
  if (!model) return '—';
  // Codex："gpt-5.3-codex" -> "GPT-5.3 Codex"，"gpt-5.1-codex-mini" -> "GPT-5.1 Codex Mini"，"gpt-5" -> "GPT-5"。
  const gpt = /^gpt-(\d+(?:\.\d+)?[a-z]?)((?:-[a-z][a-z0-9]*)*)$/i.exec(model);
  if (gpt) {
    const words = gpt[2]
      .split('-')
      .filter(Boolean)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
    return [`GPT-${gpt[1]}`, ...words].join(' ');
  }
  // 各种格式："claude-opus-5-5"、"claude-sonnet-4-5-20250929"、"claude-opus-4-20250514"、"claude-3-5-sonnet-20241022"。
  const m = /claude-(?:(\d{1,2}(?:-\d{1,2})?)-)?([a-z]+)(?:-(\d{1,2})(?!\d)(?:-(\d{1,2})(?!\d))?)?/i.exec(model);
  if (!m) return model;
  const family = m[2].charAt(0).toUpperCase() + m[2].slice(1).toLowerCase();
  const version = m[1] ? m[1].replace('-', '.') : m[3] ? (m[4] ? `${m[3]}.${m[4]}` : m[3]) : '';
  return version ? `${family} ${version}` : family;
}

const PERMISSION_LABELS: Record<string, string> = {
  default: tr('Padrão (pergunta)'),
  acceptEdits: tr('Aceita edições'),
  plan: tr('Modo plano'),
  bypassPermissions: tr('Sem confirmações'),
  dontAsk: tr('Não pergunta'),
  auto: tr('Automático'),
};

export function permissionLabel(mode: string | undefined): string {
  if (!mode) return '—';
  return PERMISSION_LABELS[mode] ?? mode;
}

/** 缩短主目录路径："/Users/ana/projetos/x" -> "~/projetos/x"。 */
export function shortPath(path: string): string {
  return path.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~').replace(/^[A-Za-z]:\\Users\\[^\\]+(?=\\|$)/, '~');
}

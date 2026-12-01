// 会话历史的时间窗口：默认最近 7 天，URL 可用 ?from=YYYY-MM-DD&to=YYYY-MM-DD 或 ?days=N 查询。
import { HISTORY_DAYS, HISTORY_MAX_AGE_MS } from './history';

export const HISTORY_MAX_DAYS = 90;

export interface HistoryRange {
  since: number;
  until: number;
  /** 回给客户端的天数（用于文案）。 */
  days: number;
}

const DAY_MS = 24 * 3600_000;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function startOfLocalDay(t: number): number {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function endOfLocalDay(t: number): number {
  const d = new Date(t);
  d.setHours(23, 59, 59, 999);
  return d.getTime();
}

/** `YYYY-MM-DD`（本地日历）。 */
export function isoDate(t: number): string {
  const d = new Date(t);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function parseIsoDate(raw: string | null | undefined, end = false): number | undefined {
  if (!raw) return undefined;
  const m = DATE.exec(raw.trim());
  if (!m) return undefined;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return undefined;
  const dt = new Date(y, mo - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return undefined;
  return end ? endOfLocalDay(dt.getTime()) : startOfLocalDay(dt.getTime());
}

function clampDays(n: number): number {
  if (!Number.isFinite(n)) return HISTORY_DAYS;
  return Math.min(HISTORY_MAX_DAYS, Math.max(1, Math.round(n)));
}

/** 默认：最近 `HISTORY_DAYS` 天（含今天），until 略晚于现在以防时钟偏差。 */
export function defaultHistoryRange(now: number): HistoryRange {
  return { since: now - HISTORY_MAX_AGE_MS, until: now + DAY_MS, days: HISTORY_DAYS };
}

/**
 * 从 URL 查询解析窗口。`from`/`to` 优先于 `days`。
 * 只有 `from`：那一天；只有 `to`：截至该日的默认天数；都没有：最近 7 天。
 */
export function parseHistoryRange(search: string | null | undefined, now: number): HistoryRange {
  const fallback = defaultHistoryRange(now);
  if (!search) return fallback;
  let params: URLSearchParams;
  try {
    const q = search.startsWith('?') ? search : search.includes('?') ? search.slice(search.indexOf('?')) : `?${search}`;
    params = new URLSearchParams(q.startsWith('?') ? q : `?${q}`);
  } catch {
    return fallback;
  }
  const from = parseIsoDate(params.get('from'), false);
  const to = parseIsoDate(params.get('to'), true);
  const daysRaw = params.get('days');
  const daysParam = daysRaw !== null && daysRaw.trim() !== '' ? clampDays(Number(daysRaw)) : undefined;

  if (from !== undefined && to !== undefined) {
    const since = Math.min(from, startOfLocalDay(to));
    const until = Math.max(to, endOfLocalDay(from));
    const days = clampDays(Math.round((startOfLocalDay(until) - since) / DAY_MS) + 1);
    return { since, until, days };
  }
  if (from !== undefined) return { since: from, until: endOfLocalDay(from), days: 1 };
  if (to !== undefined) {
    const days = daysParam ?? HISTORY_DAYS;
    return { since: startOfLocalDay(to) - (days - 1) * DAY_MS, until: to, days };
  }
  if (daysParam !== undefined) return { since: now - daysParam * DAY_MS, until: now + DAY_MS, days: daysParam };
  return fallback;
}

export function inHistoryRange(mtimeMs: number, range: HistoryRange): boolean {
  return mtimeMs >= range.since && mtimeMs <= range.until;
}

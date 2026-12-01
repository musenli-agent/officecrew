// 每个账号的套餐用量（5 小时窗口与每周窗口），来自本地数据源：
// - 'statusline'：Claude Code 发送给 statusline 的 rate_limits，由
//   scripts/statusline-tap.mjs 写入（推荐：实时）；
// - 'cache'：Claude Code 自己写入的 cachedUsageUtilization（当有人运行 /usage 时）；
// - 'codex'：Codex 会话文件中的 rate_limits，由 Codex 数据源推送（AccountsService.setUsage）。
// 始终以数字最新的数据源为准（fetchedAt 最大）。它们都不读取凭据，
// 也不发起网络请求：只是 Claude Code 已在本机写下的文件。
import type { AccountInfo, AccountUsage, UsageWindow } from '../../shared/types';

export type UsageSource = AccountUsage['source'];
export type UsageStatus = AccountInfo['usageStatus'];

/** 超过 30 分钟的数字会显示为"已过期"。 */
export const STALE_AFTER_MS = 30 * 60_000;
const WINDOW_KEYS = ['fiveHour', 'sevenDay', 'sevenDayOpus', 'sevenDaySonnet'] as const;

function num(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() && Number.isFinite(Number(v))) return Number(v);
  return undefined;
}

/** 把 ISO 日期、毫秒 epoch 或秒 epoch 转换为毫秒 epoch。 */
export function toEpochMs(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v < 1e12 ? Math.round(v * 1000) : Math.round(v);
  if (typeof v === 'string' && v.trim()) {
    const t = Date.parse(v);
    return Number.isNaN(t) ? undefined : t;
  }
  return undefined;
}

/** Claude Code 格式的窗口（{utilization, resets_at}）-> UsageWindow。 */
function parseWindow(raw: unknown): UsageWindow | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const u = num(r.utilization);
  if (u === undefined) return undefined;
  const w: UsageWindow = { utilization: Math.min(100, Math.max(0, u)) };
  const resets = toEpochMs(r.resets_at ?? r.resetsAt);
  if (resets !== undefined) w.resetsAt = resets;
  return w;
}

/**
 * 把用量窗口规范化为 Claude Code 写入（/usage 缓存）和发送给 statusline 的格式：
 * {five_hour, seven_day, seven_day_opus, seven_day_sonnet, ...}。没有任何窗口 -> undefined。
 */
export function usageFromWindows(raw: unknown, source: UsageSource, fetchedAt: number): AccountUsage | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const usage: AccountUsage = { source, fetchedAt };
  const five = parseWindow(r.five_hour);
  const week = parseWindow(r.seven_day);
  const opus = parseWindow(r.seven_day_opus);
  const sonnet = parseWindow(r.seven_day_sonnet);
  if (five) usage.fiveHour = five;
  if (week) usage.sevenDay = week;
  if (opus) usage.sevenDayOpus = opus;
  if (sonnet) usage.sevenDaySonnet = sonnet;
  return five || week || opus || sonnet ? usage : undefined;
}

/** .claude.json 中的 `cachedUsageUtilization`（{fetchedAtMs, utilization:{...}}）-> AccountUsage。 */
export function usageFromCache(cached: unknown): AccountUsage | undefined {
  if (!cached || typeof cached !== 'object') return undefined;
  const c = cached as Record<string, unknown>;
  const fetchedAt = toEpochMs(c.fetchedAtMs ?? c.fetchedAt);
  if (fetchedAt === undefined) return undefined;
  return usageFromWindows(c.utilization, 'cache', fetchedAt);
}

/**
 * 采集之后重置时间已过的窗口会变成无数据（被省略）：旧的百分比
 * 不再有效，也无法知道新窗口已经用了多少——显示 0% 会让
 * 配额看起来是满的。等数据源带来新数字后它们会重新出现。
 */
export function rollover(usage: AccountUsage, now: number): AccountUsage {
  const out: AccountUsage = { ...usage };
  for (const key of WINDOW_KEYS) {
    const w = usage[key];
    if (w?.resetsAt !== undefined && w.resetsAt <= now) delete out[key];
  }
  return out;
}

export interface UsageView {
  usage?: AccountUsage;
  status: UsageStatus;
}

/** 按账号保存各数据源的数字，并决定展示哪一份。 */
export class UsageStore {
  private entries = new Map<string, Map<UsageSource, AccountUsage>>();

  /** 记录某个数据源的数字。有变化则返回 true。 */
  set(accountId: string, usage: AccountUsage): boolean {
    let m = this.entries.get(accountId);
    if (!m) this.entries.set(accountId, (m = new Map()));
    const prev = m.get(usage.source);
    m.set(usage.source, usage);
    return JSON.stringify(prev) !== JSON.stringify(usage);
  }

  clear(accountId: string, source: UsageSource): boolean {
    return this.entries.get(accountId)?.delete(source) ?? false;
  }

  /** 遗忘该账号的所有来源（账号已移除）。原先有数据则返回 true。 */
  forget(accountId: string): boolean {
    const had = !!this.entries.get(accountId)?.size;
    this.entries.delete(accountId);
    return had;
  }

  view(accountId: string, now: number): UsageView {
    const all = [...(this.entries.get(accountId)?.values() ?? [])];
    const best = all.reduce<AccountUsage | undefined>((acc, u) => (!acc || u.fetchedAt > acc.fetchedAt ? u : acc), undefined);
    if (!best) return { status: 'disabled' };
    return { usage: rollover(best, now), status: now - best.fetchedAt > STALE_AFTER_MS ? 'stale' : 'ok' };
  }
}

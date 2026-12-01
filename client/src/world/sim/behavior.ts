// 行为决策——纯函数（无需 DOM 即可测试）。
import type { ActivityKind, AgentKind, AgentStatus, ShellJob } from '../../../../shared/types';
import type { ScreenMode } from '../../art/api';
import type { WorldOptions } from '../api';
import type { SpotDef } from '../layout/types';
import { foregroundWaiting } from './shell';

/**
 * 人物的高层模式（由智能体状态推导）。
 * 'shell' = 等待一个 shell 结束：待在桌边（不去闲逛），带等待的笑料（sim/shell.ts）。
 */
export type Mode = 'work' | 'wait' | 'idle' | 'shell' | 'deliver' | 'leave';

export function modeFor(
  status: AgentStatus,
  opts: { kind: AgentKind; missing?: boolean; parentGone?: boolean; shells?: readonly ShellJob[]; now?: number },
): Mode {
  if (opts.missing || status === 'offline') return 'leave';
  if (status === 'done') return opts.kind === 'sub' ? 'deliver' : 'idle';
  if (opts.kind === 'sub' && opts.parentGone) return 'leave';
  if (status === 'waiting') return 'wait';
  if (status === 'shell') return 'shell';
  // 工作中，但停下来等待一条耗时的前台命令
  if (status === 'working') return opts.now !== undefined && foregroundWaiting(opts.shells, opts.now) ? 'shell' : 'work';
  return 'idle';
}

/** 工作者的显示器上显示的内容，随活动类型而变。 */
export function screenModeFor(kind: ActivityKind | undefined): ScreenMode {
  switch (kind) {
    case 'edit':
    case 'write':
    case 'think':
      return 'code';
    case 'run':
    case 'test':
    case 'git':
      return 'terminal';
    case 'web':
    case 'browser':
    case 'mcp':
      return 'browser';
    case 'search':
      return 'search';
    case 'read':
    case 'respond':
    case 'compact':
      return 'docs';
    case 'plan':
      return 'tasks';
    case 'communicate':
    case 'ask':
    case 'prompt':
    case 'delegate':
      return 'chat';
    case 'wait':
    case 'error':
      return 'alert';
    case 'skill':
      return 'tasks';
    case 'done':
      return 'idle';
    default:
      return 'code';
  }
}

export type IdleActivity = 'coffee' | 'water' | 'bathroom' | 'lounge' | 'pingpong' | 'talk' | 'window' | 'shelf' | 'stretch' | 'arcade' | 'snack' | 'mirror' | 'phone';

export const IDLE_WEIGHTS: Readonly<Record<IdleActivity, number>> = {
  coffee: 18,
  water: 12,
  bathroom: 8,
  lounge: 12,
  pingpong: 9,
  talk: 13,
  window: 7,
  shelf: 6,
  stretch: 8,
  arcade: 5,
  snack: 5,
  mirror: 3,
  phone: 6,
};

/** 在可用活动之间加权抽取（`avail[k] === false` 表示排除）。 */
export function pickIdleActivity(
  rng: () => number,
  avail: Partial<Record<IdleActivity, boolean>> = {},
  weights: Readonly<Record<IdleActivity, number>> = IDLE_WEIGHTS,
): IdleActivity | null {
  let total = 0;
  for (const k of Object.keys(IDLE_WEIGHTS) as IdleActivity[]) if (avail[k] !== false) total += weights[k];
  if (total <= 0) return null;
  let r = rng() * total;
  for (const k of Object.keys(IDLE_WEIGHTS) as IdleActivity[]) {
    if (avail[k] === false) continue;
    r -= weights[k];
    if (r < 0) return k;
  }
  return null;
}

const SIT_RANGE: Record<WorldOptions['liveliness'], [number, number]> = {
  calm: [16_000, 42_000],
  normal: [6_000, 20_000],
  lively: [3_000, 10_000],
};

/** 闲置者在下次去闲逛前会坐在桌边多久。 */
export function idleSitMs(rng: () => number, liveliness: WorldOptions['liveliness']): number {
  const [a, b] = SIT_RANGE[liveliness] ?? SIT_RANGE.normal;
  return a + rng() * (b - a);
}

/** 闲置超过这个时长：趴在桌上打盹，不再闲逛。 */
export const LONG_IDLE_MS = 10 * 60_000;

export function isLongIdle(status: AgentStatus, statusSince: number, now: number): boolean {
  return status === 'idle' && now - statusSince > LONG_IDLE_MS;
}

/**
 * 工作位置：空闲桌子（按偏好顺序）；没有桌子时，先用会议室角落的高脚凳，
 * 再是客厅的扶手椅/懒人沙发，最后是一个站立点。
 */
export function chooseSeat(spots: readonly SpotDef[], isFree: (id: string) => boolean, _kind: AgentKind): SpotDef | null {
  const desks = spots.filter((s) => s.kind === 'desk' && isFree(s.id)).sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99));
  if (desks.length) return desks[0];
  for (const kind of ['stool', 'nook', 'stand'] as const) {
    const free = spots.find((s) => s.kind === kind && isFree(s.id));
    if (free) return free;
  }
  return null;
}

/** 离得远就跑向桌子（或需要用户时总是跑）。等待 shell 时：只有离得很远才跑。 */
export function shouldRun(pathTiles: number, mode: Mode): boolean {
  if (mode === 'wait') return pathTiles > 2;
  if (mode === 'work') return pathTiles > 12;
  if (mode === 'shell') return pathTiles > 20;
  return false;
}

/** 是该房间最后一个留下的人（不离开）吗？ */
export function isLastInRoom(roomId: string, selfId: string, chars: Iterable<{ id: string; roomId: string; leaving: boolean }>): boolean {
  for (const c of chars) if (c.id !== selfId && c.roomId === roomId && !c.leaving) return false;
  return true;
}

/** 房间可以拆除：服务器不再列出它、里面没人，而且灯已熄了一段时间。 */
export function canDismantle(r: { listed: boolean; occupants: number; lightOn: boolean; dark: boolean; unlistedForMs: number }, delayMs: number): boolean {
  return !r.listed && r.occupants === 0 && !r.lightOn && r.dark && r.unlistedForMs >= delayMs;
}

/**
 * 开灯/关灯动画的光照强度（0–1）。
 * 开灯：先闪几下再稳定。关灯：轻微抖动并在约 0.6 秒内淡出。
 */
export function lightLevel(on: boolean, elapsedMs: number): number {
  const e = Math.max(0, elapsedMs);
  if (on) {
    if (e < 70) return 0.75;
    if (e < 160) return 0.1;
    if (e < 220) return 0.9;
    if (e < 330) return 0.25;
    return Math.min(1, 0.25 + (e - 330) / 220);
  }
  if (e < 60) return 0.55;
  if (e < 120) return 0.95;
  return Math.max(0, 0.95 * (1 - (e - 120) / 480));
}


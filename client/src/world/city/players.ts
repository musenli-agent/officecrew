// 街上的玩家（纯函数）：自己（本地即时移动、经 city.ts 的 `isWalkable` 碰撞检测、A* 路径、
// 每秒最多发送 10 次 `move`）和他人（最近 20 人的位置采样 5/s，其余 2.5/s，
// 绘制时带一点延迟并在采样之间插值；延迟跟随每个玩家的采样间隔）。
// 位置以 TILE 为单位（脚底点；与协议一致）。
import type { Dir } from '../../art/api';
import type { Direction } from '../../../../shared/world/protocol';
import { walkable as cityWalkable } from './layout';

/** 速度（tiles/s）：与办公楼一致。服务器最多接受 6 × 1.2。 */
export const WALK_TPS = 3.2;
export const RUN_TPS = 6;
/**
 * 其他玩家的绘制延迟（ms）：每个玩家最近采样间隔的最大值加上网络余量，
 * 以保证始终有未来的样本（5/s：约 260 ms；2.5/s：约 460 ms），限制在最小与最大之间。
 */
export const INTERP_MIN_MS = 150;
export const INTERP_MAX_MS = 700;
const INTERP_MARGIN_MS = 60;
/** 大于此值的间隔不算节奏（玩家已停住、服务器没发送）：不计入。 */
const CADENCE_MAX_GAP_MS = 1_000;
/** 有多少个近期间隔被计入。 */
const CADENCE_GAPS = 4;
/** 每毫秒时钟延迟变化多少（上升时绘制以 0.5× 推进；下降时以 1.25×）：永不倒退。 */
const DELAY_UP_RATE = 0.5;
const DELAY_DOWN_RATE = 0.25;
/** 两次 `move` 之间的最小间隔（10/s）。 */
export const MOVE_INTERVAL_MS = 100;
/** 每个玩家保存的样本数。 */
const MAX_SAMPLES = 10;

export const DIR_TO_PROTO: Readonly<Record<Dir, Direction>> = { up: 'n', down: 's', left: 'w', right: 'e' };
export const PROTO_TO_DIR: Readonly<Record<Direction, Dir>> = { n: 'up', s: 'down', w: 'left', e: 'right' };

/** 一段位移的主导方向（静止时保持原方向）。 */
export function dirOf(dx: number, dy: number, fallback: Dir): Dir {
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return fallback;
  if (Math.abs(dx) >= Math.abs(dy)) return dx > 0 ? 'right' : 'left';
  return dy > 0 ? 'down' : 'up';
}

// ------------------------------------------------------------------ 其他玩家

export interface Sample {
  t: number;
  x: number;
  y: number;
  dir: Direction;
  moving: boolean;
}

/** 按时间顺序保存样本，带上限。 */
export function pushSample(samples: Sample[], s: Sample): void {
  const last = samples[samples.length - 1];
  if (last && s.t < last.t) s = { ...s, t: last.t };
  samples.push(s);
  if (samples.length > MAX_SAMPLES) samples.splice(0, samples.length - MAX_SAMPLES);
}

export interface Interpolated {
  x: number;
  y: number;
  dir: Direction;
  moving: boolean;
  /** 两个样本之间的估计速度（tiles/s）。 */
  speed: number;
}

/** 玩家样本的目标延迟（ms）：最近采样间隔的最大值加上余量。 */
export function interpDelay(samples: readonly Sample[]): number {
  let worst = 0;
  let n = 0;
  for (let i = samples.length - 1; i > 0 && n < CADENCE_GAPS; i--) {
    const gap = samples[i]!.t - samples[i - 1]!.t;
    if (gap <= 0 || gap > CADENCE_MAX_GAP_MS) continue;
    worst = Math.max(worst, gap);
    n++;
  }
  return Math.min(INTERP_MAX_MS, Math.max(INTERP_MIN_MS, worst + INTERP_MARGIN_MS));
}

/** 让当前延迟逐步趋向目标（`dtMs` 为时钟毫秒），绘制不随时间倒退。 */
export function stepDelay(current: number, target: number, dtMs: number): number {
  if (target > current) return Math.min(target, current + dtMs * DELAY_UP_RATE);
  return Math.max(target, current - dtMs * DELAY_DOWN_RATE);
}

/**
 * `t` 时刻（"现在"减去延迟）的位置：在包围它的两个样本之间线性插值；第一个样本之前
 * 取第一个；最后一个之后取最后一个（已过期则静止）。
 */
export function sampleAt(samples: readonly Sample[], t: number): Interpolated | null {
  const n = samples.length;
  if (!n) return null;
  const first = samples[0]!;
  if (t <= first.t) return { x: first.x, y: first.y, dir: first.dir, moving: first.moving && n > 1, speed: 0 };
  for (let i = 1; i < n; i++) {
    const b = samples[i]!;
    if (t > b.t) continue;
    const a = samples[i - 1]!;
    const span = Math.max(1, b.t - a.t);
    const k = Math.min(1, Math.max(0, (t - a.t) / span));
    const dist = Math.hypot(b.x - a.x, b.y - a.y);
    return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, dir: b.dir, moving: dist > 1e-3 || b.moving, speed: (dist * 1000) / span };
  }
  const last = samples[n - 1]!;
  // 最后样本说"在走"，但已过很久：停住了（他再动时才会来新样本）
  const stale = t - last.t > 400;
  return { x: last.x, y: last.y, dir: last.dir, moving: last.moving && !stale, speed: 0 };
}

// ------------------------------------------------------------------ 我的玩家

export type Walkable = (x: number, y: number) => boolean;

/**
 * 从 (x, y) 沿 (dx, dy) tile 移动，每次只走一个轴（贴墙滑动），不进入不可站立处。
 * 大步会拆成不超过半 tile 的小步，以免穿越墙角。
 */
export function stepMove(x: number, y: number, dx: number, dy: number, can: Walkable = cityWalkable): { x: number; y: number; blocked: boolean } {
  const n = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / 0.5));
  let blocked = false;
  for (let i = 0; i < n; i++) {
    const nx = x + dx / n;
    if (can(nx, y)) x = nx;
    else blocked = true;
    const ny = y + dy / n;
    if (can(x, ny)) y = ny;
    else blocked = true;
  }
  return { x, y, blocked };
}

export interface MoveIntent {
  /** 按键方向（每轴 -1..1；0,0 = 无）。 */
  dx: number;
  dy: number;
  run: boolean;
}

export class LocalPlayer {
  x: number;
  y: number;
  dir: Dir = 'down';
  moving = false;
  running = false;
  /** 点击路径的点（tile），已为 [x0, y0, x1, y1...] 格式。 */
  private path: number[] = [];
  private pathI = 0;
  private pathRun = false;
  /** 当前姿势的时间（ms），供动画帧使用。 */
  animT = 0;

  constructor(
    x: number,
    y: number,
    private readonly can: Walkable = cityWalkable,
  ) {
    this.x = x;
    this.y = y;
  }

  get hasPath(): boolean {
    return this.pathI < this.path.length;
  }

  /** 要走的路径（tile 单位的点）。 */
  follow(points: number[], run: boolean): void {
    this.path = points;
    this.pathI = 0;
    this.pathRun = run;
  }

  stopPath(): void {
    this.path = [];
    this.pathI = 0;
  }

  /** 服务器校正（`pos`）：立即前往并忘记路径。 */
  correct(x: number, y: number): void {
    this.x = x;
    this.y = y;
    this.stopPath();
  }

  /** 前进 `dt` 秒。按键优先于点击路径。 */
  update(dt: number, intent: MoveIntent): void {
    const prevMoving = this.moving;
    const prevRun = this.running;
    dt = Math.min(0.1, Math.max(0, dt));
    let dx = intent.dx;
    let dy = intent.dy;
    if (dx || dy) {
      this.stopPath();
      const len = Math.hypot(dx, dy);
      // 归一化对角线：不会比跑动速度更快
      dx /= len;
      dy /= len;
      const v = (intent.run ? RUN_TPS : WALK_TPS) * dt;
      const r = stepMove(this.x, this.y, dx * v, dy * v, this.can);
      this.dir = dirOf(dx, dy, this.dir);
      this.moving = Math.hypot(r.x - this.x, r.y - this.y) > 1e-4;
      this.running = intent.run && this.moving;
      this.x = r.x;
      this.y = r.y;
    } else if (this.hasPath) {
      let budget = (this.pathRun ? RUN_TPS : WALK_TPS) * dt;
      this.moving = true;
      this.running = this.pathRun;
      while (budget > 0 && this.hasPath) {
        const tx = this.path[this.pathI]!;
        const ty = this.path[this.pathI + 1]!;
        const ddx = tx - this.x;
        const ddy = ty - this.y;
        const d = Math.hypot(ddx, ddy);
        if (d <= budget) {
          this.x = tx;
          this.y = ty;
          budget -= d;
          this.pathI += 2;
          if (d > 1e-6) this.dir = dirOf(ddx, ddy, this.dir);
        } else {
          this.x += (ddx / d) * budget;
          this.y += (ddy / d) * budget;
          this.dir = dirOf(ddx, ddy, this.dir);
          budget = 0;
        }
      }
      if (!this.hasPath) {
        this.moving = false;
        this.running = false;
      }
    } else {
      this.moving = false;
      this.running = false;
    }
    if (prevMoving !== this.moving || prevRun !== this.running) this.animT = 0;
    else this.animT += dt * 1000;
  }
}

/** 将 A* 路径（本地网格的整数 tile）转换为点（tile 中心），直到精细目的地。 */
export function pathPoints(cells: readonly number[], ox: number, oy: number, goal: { x: number; y: number } | null): number[] {
  const out: number[] = [];
  for (let i = 0; i < cells.length; i += 2) out.push(cells[i]! + ox + 0.5, cells[i + 1]! + oy + 0.5);
  if (goal && out.length >= 2) {
    // 最后一个点变成点击的精确点（在同一个 tile 内）
    out[out.length - 2] = goal.x;
    out[out.length - 1] = goal.y;
  } else if (goal && !out.length) out.push(goal.x, goal.y);
  return out;
}

/**
 * 发往协议线的位置，以 tile 的百分之一计，始终向下截断：四舍五入可能把停在
 * 地块北缘或西缘（y = 11.996）的人带进地块内（12.00），服务器会回传 `pos`。截断
 * 永远不会切换 tile。
 */
export function wirePos(v: number): number {
  return Math.floor(v * 100) / 100;
}

/**
 * 何时发送 `move`：最多每 100 ms 一次，只在位置或\"行走状态\"自上次发送以来变化时。
 * \"停\"始终会发出（在下一个空闲间隔）。
 */
export class MoveSender {
  private lastAt = -Infinity;
  private last: { x: number; y: number; dir: Direction; moving: boolean } | null = null;

  constructor(private readonly send: (m: { t: 'move'; x: number; y: number; dir: Direction; moving: boolean }) => void) {}

  tick(now: number, p: { x: number; y: number; dir: Dir; moving: boolean }): boolean {
    if (now - this.lastAt < MOVE_INTERVAL_MS) return false;
    const cur = { x: wirePos(p.x), y: wirePos(p.y), dir: DIR_TO_PROTO[p.dir], moving: p.moving };
    const l = this.last;
    if (l && l.x === cur.x && l.y === cur.y && l.dir === cur.dir && l.moving === cur.moving) return false;
    this.lastAt = now;
    this.last = cur;
    this.send({ t: 'move', ...cur });
    return true;
  }

  /**
   * 重复发送静止位置（后台标签页：服务器不会把玩家从街上移除）。
   * 无时间参数：调用方使用与 `tick` 不同的时钟，保存其时间会阻塞发送直到 `reset`。
   */
  keepAlive(p: { x: number; y: number; dir: Dir }): void {
    const cur = { x: wirePos(p.x), y: wirePos(p.y), dir: DIR_TO_PROTO[p.dir], moving: false };
    this.lastAt = -Infinity;
    this.last = cur;
    this.send({ t: 'move', ...cur });
  }

  /** 忘记上次发送的内容（校正后，下一个 tick 会重新发送）。 */
  reset(): void {
    this.last = null;
    this.lastAt = -Infinity;
  }
}

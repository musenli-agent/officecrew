// 场景 Visita 的参观者（PLANO.md，第 8.4 节）：我在别人楼里的角色。从
// 前台电梯带着参观者胸卡进入，用键盘行走（自由步进，带大楼网格碰撞）或
// 点击（A* 路径），从不坐下：座位对他算作墙壁。不在 `Sim.chars` 中：
// 不来自 snapshot、不参与社交生活、不保留座位、不开灯也不关灯。v1 中没有其他人能看到他
//（此处不发出任何步进：其位置不上传至世界服务器）。纯规则（无 DOM）。
import type { AgentInfo } from '../../../../shared/types';
import type { AppearanceParts } from '../../../../shared/appearance';
import { hash32 } from '../../../../shared/hash';
import { tr } from '../../../../shared/i18n';
import type { Dir } from '../../art/api';
import { TILE } from '../constants';
import { RECEPTION_ID } from '../layout/core';
import { BLOCKED, SEAT, type WalkGrid } from '../path/grid';
import { dirOf } from './character';

/** 参观者的 id（绝不是代理 id：既非本地办公室也非 `world:`）。 */
export const VISITOR_ID = 'visita:eu';
/** 参观者胸卡的颜色（挂绳和标签徽标）。 */
export const VISITOR_LANYARD = '#ff8a3d';
/** 距电梯正面多远（tile）时出现"Sair pelo elevador (E)"。 */
export const EXIT_RADIUS = 1.6;

/** 键盘把参观者派往哪里：每轴 -1、0 或 1；`run` 用 Shift。 */
export interface VisitorIntent {
  dx: number;
  dy: number;
  run: boolean;
}

export const NO_INTENT: Readonly<VisitorIntent> = { dx: 0, dy: 0, run: false };

/** 我在世界中的角色（场景的 `me`），仅作为 `Sim` 的代理用于绘制。 */
export function visitorInfo(me: { name: string; look: 'f' | 'm'; parts?: AppearanceParts }, now: number): AgentInfo {
  return {
    id: VISITOR_ID,
    kind: 'main',
    provider: 'claude',
    roomId: RECEPTION_ID,
    name: me.name,
    look: me.look,
    ...(me.parts && Object.keys(me.parts).length ? { parts: me.parts } : {}),
    role: tr('访客｜Visitante'),
    sessionId: VISITOR_ID,
    account: '',
    status: 'idle',
    recent: [],
    tasks: [],
    startedAt: now,
    lastEventAt: now,
    statusSince: now,
    stats: { toolCalls: 0, tokensIn: 0, tokensOut: 0, subagents: 0 },
    seed: hash32(`${VISITOR_ID}:${me.name}`),
  };
}

/** 脚所在的 tile（世界坐标 px）。 */
export function tileAt(x: number, y: number): { x: number; y: number } {
  return { x: Math.floor(x / TILE), y: Math.floor(y / TILE) };
}

/** 脚周围必须落在自由地面上的边距（px）：身体不会进入墙壁或家具。 */
const HALF_W = 4;
const UP = 4;
const DOWN = 2;

/** 参观者能把脚放在 (x, y) 吗？需要自由地面（座位算作墙壁：他不坐下）。 */
export function canStand(grid: WalkGrid, x: number, y: number): boolean {
  for (const [ox, oy] of [
    [-HALF_W, -UP],
    [HALF_W, -UP],
    [-HALF_W, DOWN],
    [HALF_W, DOWN],
  ] as const) {
    const t = tileAt(x + ox, y + oy);
    const c = grid.get(t.x, t.y);
    if (c === BLOCKED || c === SEAT) return false;
  }
  return true;
}

/**
 * 键盘的自由步进：沿请求方向走 `dist` px（对角线归一化），每次只走一个轴，以便
 * 贴墙滑动。返回新位置、方向以及是否移动。
 */
export function stepFree(grid: WalkGrid, pos: { x: number; y: number; dir: Dir }, intent: VisitorIntent, dist: number): { x: number; y: number; dir: Dir; moved: boolean } {
  let { dx, dy } = intent;
  dx = Math.sign(dx);
  dy = Math.sign(dy);
  if (!dx && !dy) return { ...pos, moved: false };
  const k = dx && dy ? Math.SQRT1_2 : 1;
  let { x, y } = pos;
  let moved = false;
  if (dx) {
    const nx = x + dx * dist * k;
    if (canStand(grid, nx, y)) {
      x = nx;
      moved = true;
    }
  }
  if (dy) {
    const ny = y + dy * dist * k;
    if (canStand(grid, x, ny)) {
      y = ny;
      moved = true;
    }
  }
  return { x, y, dir: dirOf(dx, dy, pos.dir), moved };
}

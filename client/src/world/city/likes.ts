// 城市中的点赞、签到和“敲门”（阶段 5）：最近的可操作门口（点赞距离门口至多 4 tile；
// 敲门和签到至多 2 tile；绝不在自己的楼宇），本地限流（点赞每分钟 10 次；敲门每栋楼每分钟
// 1 次）以及飞向招牌的爱心。纯函数（有测试）；绘制在 social.ts 中。
import { lotDoor, type CityPoint } from '../../../../shared/world/city';
import type { WorldBuildingPublic } from '../../../../shared/world/protocol';
import { nearestDoor } from './layout';

/** 到 `lotDoor(lot).front` 的距离（tile），与世界上服务器相同。 */
export const LIKE_DISTANCE = 4;
export const KNOCK_DISTANCE = 2;
export const STAMP_DISTANCE = 2;
/**
 * 敲门：每栋楼每分钟一次（服务器在此之前会拒绝）。本地这边留有余量：命令
 * 每 200 ms 成批发出，可能比发出时更密集地到达。
 */
export const KNOCK_EVERY_MS = 62_000;
/** 爱心飞向招牌所花的时间。 */
export const HEART_MS = 900;

export interface DoorTarget {
  building: WorldBuildingPublic;
  front: CityPoint;
  /** 到门口正面的距离（tile）。 */
  dist: number;
}

/**
 * 城里某栋不属于我的楼宇最近的门口（至多 `max` tile）。`buildingAt` 给出每个
 * 地块对应的楼宇（场景状态）。
 */
export function doorTarget(
  me: { x: number; y: number },
  buildingAt: (lot: CityPoint) => WorldBuildingPublic | undefined,
  myBuildingId: string | null,
  max: number,
): DoorTarget | null {
  const d = nearestDoor(me.x, me.y, (lot) => {
    const b = buildingAt(lot);
    return !!b && b.id !== myBuildingId;
  }, max);
  if (!d) return null;
  const building = buildingAt(d.lot);
  if (!building) return null;
  return { building, front: d.front, dist: Math.hypot(d.front.x - me.x, d.front.y - me.y) };
}

/** 我距离某栋楼宇门口的距离（tile）。 */
export function doorDistance(me: { x: number; y: number }, b: Pick<WorldBuildingPublic, 'lot'>): number {
  const f = lotDoor(b.lot).front;
  return Math.hypot(f.x - me.x, f.y - me.y);
}

/** 某栋楼宇的按钮当前显示的情况：点赞（靠近）、敲门（靠近且主人接受）以及为何不能。 */
export interface DoorActions {
  canLike: boolean;
  canKnock: boolean;
  liked: boolean;
  mine: boolean;
}

export function doorActions(b: WorldBuildingPublic, me: { x: number; y: number } | null, myBuildingId: string | null): DoorActions {
  const mine = !!myBuildingId && b.id === myBuildingId;
  const dist = me ? doorDistance(me, b) : Infinity;
  return {
    canLike: !mine && dist <= LIKE_DISTANCE + 1e-9,
    canKnock: !mine && b.knocks === true && dist <= KNOCK_DISTANCE + 1e-9,
    liked: b.likedByMe === true,
    mine,
  };
}

/** 敲门：每栋楼最后一次被敲的时间（仅本地）。 */
export class KnockBook {
  private readonly at = new Map<string, number>();

  /** 还需等待多少（ms）才能再次敲这栋楼。 */
  wait(buildingId: string, now: number): number {
    const t = this.at.get(buildingId);
    return t === undefined ? 0 : Math.max(0, t + KNOCK_EVERY_MS - now);
  }

  take(buildingId: string, now: number): boolean {
    if (this.wait(buildingId, now) > 0) return false;
    this.at.set(buildingId, now);
    return true;
  }
}

/** 一颗爱心从 `from` 沿弧线飞到 `to`（世界 px）。 */
export interface HeartFlight {
  from: { x: number; y: number };
  to: { x: number; y: number };
  start: number;
  /** 取消点赞：爱心从招牌上掉下来，碎裂。 */
  broken?: boolean;
}

/** 爱心的位置（世界 px）、缩放和不透明度；到达后为 null。 */
export function heartAt(f: HeartFlight, now: number): { x: number; y: number; scale: number; alpha: number } | null {
  const t = (now - f.start) / HEART_MS;
  if (t < 0 || t >= 1) return null;
  if (f.broken) {
    // 从招牌上掉落，摇晃着
    return { x: f.to.x + Math.sin(t * 9) * 3, y: f.to.y + t * t * 26, scale: 1, alpha: 1 - t };
  }
  const e = 1 - (1 - t) * (1 - t);
  const lift = Math.sin(t * Math.PI) * 26;
  const x = f.from.x + (f.to.x - f.from.x) * e;
  const y = f.from.y + (f.to.y - f.from.y) * e - lift;
  const scale = t < 0.15 ? 0.6 + (t / 0.15) * 0.8 : t > 0.8 ? 1.4 - ((t - 0.8) / 0.2) * 0.6 : 1.4;
  return { x, y, scale, alpha: t > 0.9 ? (1 - t) * 10 : 1 };
}

/** 像素画爱心（7×6），1 = 颜色，2 = 高光。 */
export const HEART_PIXELS: readonly string[] = ['.11.11.', '1211111', '1111111', '.11111.', '..111..', '...1...'];

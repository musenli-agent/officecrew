// 外立面上的 tokens（阶段 5；PLANO 17.2，第 1、2 项）以及下班时的彩纸（16.3，第 8 项），仅在浏览器中：
// - 门口旁的电表，像电表箱一样：按“当天”区间（`tokens.day`）显示 5 根条，以及一根
//   在区间变化时摆动的指针。
// - 招牌按“本周”区间（`tokens.week`）显示 5 档亮度：熄灭、微弱、正常、霓虹和带火花的霓虹。
// - 没有 `tokens`（主人关闭了）时，这些都不显示。绝不显示数字，只显示世界发布的区间。
// - 当某个 `area.patch` 显示同一栋楼中工作中的 agent 变少、闲逛的变多时，外立面上出现彩纸。
// 逐帧绘制，叠在外立面之上（外立面的缓存不会增加新键）。纯模型（有测试）。
import type { TokenBand, WorldBuildingPublic } from '../../../../shared/world/protocol';
import { FACADE, signRect, type FacadeModel } from './facade';

/** 招牌的亮度（0 熄灭、1 微弱、2 正常、3 霓虹、4 带火花的霓虹），按本周区间。 */
export function signGlowLevel(week: TokenBand | undefined): 0 | 1 | 2 | 3 | 4 {
  if (week === undefined || week <= 0) return 0;
  if (week >= 4) return 4;
  return week as 1 | 2 | 3;
}

/** 计量条点亮的条数（0 到 5），按当天区间。 */
export function meterBars(day: TokenBand | undefined): number {
  return day === undefined ? 0 : Math.max(0, Math.min(5, Math.floor(day)));
}

/** 计量条的位置（外立面 sprite 中的 px）：正面在门旁的橱窗处；背面在雨棚旁边。 */
export function meterRect(m: Pick<FacadeModel, 'side' | 'height'>): { x: number; y: number; w: number; h: number } {
  if (m.side === 'front') return { x: FACADE.w / 2 - 34, y: m.height - FACADE.ground + 12, w: 11, h: 15 };
  return { x: FACADE.w / 2 - 37, y: 0, w: 11, h: 15 };
}

/**
 * 下班：补丁带来的 `agents` 中工作中的更少、闲逛的更多（与本地办公室
 * 庆祝的同一个转变）。`prev` 是补丁之前的状态（状态是原地合并的）。
 */
export function shiftEnded(prev: WorldBuildingPublic['agents'] | undefined, next: unknown): boolean {
  if (!prev || !next || typeof next !== 'object') return false;
  const n = next as { working?: unknown; idle?: unknown };
  if (typeof n.working !== 'number' || typeof n.idle !== 'number') return false;
  return n.working < prev.working && n.idle > prev.idle;
}

/** 计量条 5 根条的颜色（从下到上）：绿色、青柠色、琥珀色、橙色和亮粉色。 */
export const METER_COLORS: readonly string[] = ['#4fd18b', '#b7e05a', '#ffd24a', '#ff9a3c', '#ff4f8b'];

/** 电表（世界 px）：外壳、带指针的表盘（`wiggle` 0..1 = 还在摆动的幅度）以及 5 根条。 */
export function drawMeter(ctx: CanvasRenderingContext2D, x: number, y: number, bars: number, now: number, wiggle: number, on: boolean): void {
  const X = Math.round(x);
  const Y = Math.round(y);
  // 带表盘的金属外壳
  ctx.fillStyle = '#1b1f28';
  ctx.fillRect(X, Y, 11, 15);
  ctx.fillStyle = '#5d6577';
  ctx.fillRect(X + 1, Y + 1, 9, 13);
  ctx.fillStyle = '#7d8699';
  ctx.fillRect(X + 1, Y + 1, 9, 1);
  ctx.fillStyle = on ? '#efe6c8' : '#9aa3b2';
  ctx.fillRect(X + 2, Y + 2, 7, 4);
  // 指针：指向对应区间，并在区间变化时摆动
  const a = -Math.PI * 0.9 + (bars / 5) * Math.PI * 0.8 + Math.sin(now / 60) * 0.55 * wiggle;
  ctx.fillStyle = '#c23a3a';
  ctx.fillRect(X + 5 + Math.round(Math.cos(a) * 2.4), Y + 5 + Math.round(Math.sin(a) * 2.4), 1, 1);
  ctx.fillStyle = '#20242e';
  ctx.fillRect(X + 5, Y + 5, 1, 1);
  // 5 根条，高度递增（像手机信号那样）
  for (let i = 0; i < 5; i++) {
    const hgt = 2 + i;
    ctx.fillStyle = on && i < bars ? METER_COLORS[i]! : '#2c313d';
    ctx.fillRect(X + 1 + i * 2, Y + 13 - hgt, 1, hgt);
  }
}

/** 点亮的条的辉光（夜色之上，使用 `lighter`）。 */
export function drawMeterGlow(ctx: CanvasRenderingContext2D, x: number, y: number, bars: number, night: number): void {
  if (bars <= 0 || night < 0.05) return;
  const X = Math.round(x);
  const Y = Math.round(y);
  ctx.globalAlpha = Math.min(1, night * 1.1);
  for (let i = 0; i < bars; i++) {
    const hgt = 2 + i;
    ctx.fillStyle = METER_COLORS[i]!;
    ctx.fillRect(X + 1 + i * 2, Y + 13 - hgt, 1, hgt);
  }
  ctx.globalAlpha = Math.min(0.35, night * 0.35);
  ctx.fillStyle = METER_COLORS[bars - 1]!;
  ctx.fillRect(X - 2, Y + 5, 15, 11);
  ctx.globalAlpha = 1;
}

/** 招牌霓虹的颜色，按亮度。 */
const NEON: readonly string[] = ['', '#ffd9a0', '#ffe9b8', '#7cf3ff', '#ff6bd6'];

/**
 * 发光的招牌（世界 px，夜色之上，使用 `lighter`）：微弱 = 温暖的光晕；正常 = 更强的光晕；
 * 霓虹 = 周围一圈彩色灯管；带火花的霓虹 = 灯管脉动，边缘跳出火花。
 */
export function drawSignGlow(ctx: CanvasRenderingContext2D, vx: number, vy: number, m: Pick<FacadeModel, 'side' | 'height'>, level: number, now: number, night: number, seed: number): void {
  if (level <= 0) return;
  const r = signRect(m);
  const x = Math.round(vx + r.x);
  const y = Math.round(vy + r.y);
  const color = NEON[level]!;
  if (level <= 2) {
    // 光晕：白天几乎看不到
    ctx.globalAlpha = (level === 1 ? 0.18 : 0.32) * (0.35 + night * 0.65);
    ctx.fillStyle = color;
    ctx.fillRect(x - 4, y - 3, r.w + 8, r.h + 6);
    ctx.globalAlpha = (level === 1 ? 0.12 : 0.22) * (0.35 + night * 0.65);
    ctx.fillRect(x - 8, y - 6, r.w + 16, r.h + 12);
    ctx.globalAlpha = 1;
    return;
  }
  // 霓虹：周围一圈灯管（偶尔闪一下）
  const flick = (Math.floor(now / 90) + seed) % 47 === 0 ? 0.35 : 1;
  const pulse = level === 4 ? 0.8 + Math.sin(now / 180 + seed) * 0.2 : 1;
  ctx.globalAlpha = (0.55 + night * 0.45) * flick * pulse;
  ctx.fillStyle = color;
  ctx.fillRect(x - 3, y - 3, r.w + 6, 1);
  ctx.fillRect(x - 3, y + r.h + 2, r.w + 6, 1);
  ctx.fillRect(x - 3, y - 3, 1, r.h + 6);
  ctx.fillRect(x + r.w + 2, y - 3, 1, r.h + 6);
  ctx.globalAlpha = (0.16 + night * 0.3) * flick * pulse;
  ctx.fillRect(x - 6, y - 6, r.w + 12, r.h + 12);
  ctx.globalAlpha = 1;
  if (level < 4) return;
  // 火花：从角落跳出并落下的点
  for (let i = 0; i < 6; i++) {
    const ph = ((now / 700 + i * 0.37 + seed * 0.13) % 1 + 1) % 1;
    const corner = (i + seed) % 4;
    const cx = corner % 2 === 0 ? x - 3 : x + r.w + 2;
    const cy = corner < 2 ? y - 3 : y + r.h + 2;
    const dir = corner % 2 === 0 ? -1 : 1;
    const px = cx + dir * ph * 7;
    const py = cy - Math.sin(ph * Math.PI) * 6 + ph * ph * 8;
    ctx.globalAlpha = 1 - ph;
    ctx.fillStyle = i % 2 ? '#fff6b0' : color;
    ctx.fillRect(Math.round(px), Math.round(py), 1, 1);
  }
  ctx.globalAlpha = 1;
}

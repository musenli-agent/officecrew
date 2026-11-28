// 办公室里的 GitHub，绘制一侧：庆祝（彩带撒落在房间）和警报（房间角落的红色旋转警灯、
// 灯光扫过地面、地板上脉动的红色色调、以及 CI 失败目击者头顶的 "!" 气泡），
// 此外还有由 overlay 以屏幕空间绘制的短横幅（"PR #12 mergeado!"）。
// 启用 prefers-reduced-motion：不闪烁也不旋转（灯光静止、色调固定、无彩带雨）。
// 性能：只遍历有特效的房间（几乎总是没有）；sprite 有缓存；彩带
// 使用固定粒子池，并按房间限速。
import { TILE } from '../../art/api';
import type { HeadInfo } from './renderer';
import type { Particles } from './particles';
import type { RoomFx } from '../sim/github';
import type { Sim } from '../sim/sim';

const UI_FONT = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", sans-serif';
const BANNER_FONT = `800 11.5px ${UI_FONT}`;
const BANNER_H = 22;

/** 旋转警灯的转速（每圈 ms）。 */
const SPIN_MS = 900;
/** 每个庆祝房间每秒的彩带数（每房间约 160 片在空中；池共 600 片）。 */
const CONFETTI_RATE = 42;

let reducedMq: MediaQueryList | null | undefined;

/** prefers-reduced-motion（MediaQueryList 自行跟随变更）。 */
export function reducedMotion(): boolean {
  if (reducedMq === undefined) reducedMq = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  return !!reducedMq?.matches;
}

/** 特效的淡入（300 ms）和淡出（600 ms）：0..1。 */
export function fxFade(fx: Pick<RoomFx, 'start' | 'end'>, now: number): number {
  return Math.max(0, Math.min(1, (now - fx.start) / 300, (fx.end - now) / 600));
}

// ------------------------------------------------------------------ sprites（一次性生成）

type Rows = readonly string[];

function sprite(rows: Rows, pal: Readonly<Record<string, string>>): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = rows[0].length;
  c.height = rows.length;
  const ctx = c.getContext('2d')!;
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const col = pal[row[x]];
      if (!col) continue;
      ctx.fillStyle = col;
      ctx.fillRect(x, y, 1, 1);
    }
  });
  return c;
}

// 旋转警灯：金属底座上的红色灯罩。一圈的帧：灯泡朝前（中间发光）、
// 转到右侧、背面（深色灯罩）和从左侧转回。
const BEACON_ROWS: Rows[] = [
  ['..kkkkk..', '.kRbwbrk.', 'kRRbwbRrk', 'kRRbwbRrk', 'kRRRRRRrk', 'kmmmmmmmk', 'kMMMMMMMk', '.kkkkkkk.'],
  ['..kkkkk..', '.kRRRwbk.', 'kRRRRRwbk', 'kRRRRRwbk', 'kRRRRRRrk', 'kmmmmmmmk', 'kMMMMMMMk', '.kkkkkkk.'],
  ['..kkkkk..', '.kddddek.', 'kdddddddk', 'kdddddddk', 'kdddddeek', 'kmmmmmmmk', 'kMMMMMMMk', '.kkkkkkk.'],
  ['..kkkkk..', '.kbwRRrk.', 'kbwRRRRrk', 'kbwRRRRrk', 'kRRRRRRrk', 'kmmmmmmmk', 'kMMMMMMMk', '.kkkkkkk.'],
];
const BEACON_PAL = { k: '#3a1012', R: '#ff3b3b', r: '#c4161f', b: '#ff9a9a', w: '#fff4f4', d: '#9b161d', e: '#6d0d12', m: '#8d96a6', M: '#5c6372' };

// 头顶 "!" 气泡（红色、带尾巴），给到看到 CI 失败的人。
const BANG_ROWS: Rows = ['.kkkkkkk.', 'krrrrrrrk', 'krrrwrrrk', 'krrrwrrrk', 'krrrwrrrk', 'krrrrrrrk', 'krrrwrrrk', 'krrrrrrrk', '.kkkkkkk.', '...krk...', '....k....'];
const BANG_PAL = { k: '#4a0d10', r: '#e5383b', w: '#ffffff' };

let beacons: HTMLCanvasElement[] | null = null;
let bang: HTMLCanvasElement | null = null;

function beaconFrames(): HTMLCanvasElement[] {
  return (beacons ??= BEACON_ROWS.map((rows) => sprite(rows, BEACON_PAL)));
}

function bangSprite(): HTMLCanvasElement {
  return (bang ??= sprite(BANG_ROWS, BANG_PAL));
}

/** 一圈中相位 `ph` 处的警灯帧（0 = 正面）：正面、右侧、背面、左侧。 */
export function beaconFrame(ph: number): number {
  return Math.min(3, Math.floor(((((ph + 0.125) % 1) + 1) % 1) * 4));
}

/** 相位 `ph` 下灯泡朝向观看者的程度（1 = 正面，0 = 侧面或背面）。 */
export function beaconFacing(ph: number): number {
  return Math.max(0, Math.cos(ph * Math.PI * 2));
}

const glows = new Map<number, HTMLCanvasElement>();

/**
 * 红色光晕（径向渐变，以透明度叠加绘制）：浅色和深色墙壁都能染上红色——
 * 用 'lighter' 时，红色在白墙上会消失。
 */
function redGlow(size: number): HTMLCanvasElement {
  let c = glows.get(size);
  if (c) return c;
  c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,36,48,0.75)');
  g.addColorStop(0.45, 'rgba(255,36,48,0.3)');
  g.addColorStop(1, 'rgba(255,36,48,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  glows.set(size, c);
  return c;
}

// ------------------------------------------------------------------ 世界

interface View {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** 房间的矩形（世界坐标 px）：整个房间和地板（不含墙壁）。 */
function roomRects(r: { x: number; y: number; w: number; h: number }) {
  return {
    room: { x: r.x * TILE, y: r.y * TILE, w: r.w * TILE, h: r.h * TILE },
    floor: { x: (r.x + 0.5) * TILE, y: (r.y + 2) * TILE, w: (r.w - 1) * TILE, h: (r.h - 3) * TILE },
  };
}

export class RoomFxRenderer {
  /** 每个房间彩带速率的累加器。 */
  private acc = new Map<string, number>();

  private visibleRoom(sim: Sim, fx: RoomFx, v: View) {
    const room = sim.rooms.get(fx.roomId);
    if (!room || !room.present || room.phase === 'dismantling') return null;
    const rects = roomRects(room.layout.rect);
    const p = rects.room;
    if (p.x > v.x1 || p.x + p.w < v.x0 || p.y - 8 > v.y1 || p.y + p.h < v.y0) return null;
    return rects;
  }

  /** 警报房间地板上脉动的红色色调（在家具和角色之前）。 */
  drawFloor(ctx: CanvasRenderingContext2D, sim: Sim, now: number, v: View): void {
    if (!sim.roomFx.active.size) return;
    const still = reducedMotion();
    for (const fx of sim.roomFx.active.values()) {
      if (fx.kind !== 'alarm' || now >= fx.end) continue;
      const rects = this.visibleRoom(sim, fx, v);
      if (!rects) continue;
      const pulse = still ? 0.5 : 0.5 + 0.5 * Math.sin(((now - fx.start) / 1100) * Math.PI * 2);
      const f = rects.floor;
      ctx.globalAlpha = fxFade(fx, now) * (0.08 + 0.09 * pulse);
      ctx.fillStyle = '#ff2a36';
      ctx.fillRect(f.x, f.y, f.w, f.h);
    }
    ctx.globalAlpha = 1;
  }

  /** 庆祝房间飘落的彩带（在粒子移动之前）。 */
  emit(particles: Particles, sim: Sim, now: number, dt: number, v: View): void {
    if (!sim.roomFx.active.size) {
      if (this.acc.size) this.acc.clear();
      return;
    }
    const still = reducedMotion();
    for (const [id, fx] of sim.roomFx.active) {
      if (fx.kind !== 'party' || now >= fx.end || still) {
        this.acc.delete(id);
        continue;
      }
      const rects = this.visibleRoom(sim, fx, v);
      if (!rects) continue;
      // 开头密集，最后 2 秒逐渐稀疏
      const k = Math.min(1, (fx.end - now) / 2000) * (now - fx.start < 1500 ? 1.6 : 1);
      let a = (this.acc.get(id) ?? 0) + Math.min(0.1, dt) * CONFETTI_RATE * k;
      const f = rects.floor;
      const top = rects.room.y + 4;
      while (a >= 1) {
        a -= 1;
        const y = top + Math.random() * 6;
        particles.confettiFall(f.x + 2 + Math.random() * (f.w - 4), y, f.y + f.h - 4 - y);
      }
      this.acc.set(id, a);
    }
    for (const id of this.acc.keys()) if (!sim.roomFx.active.has(id)) this.acc.delete(id);
  }

  /**
   * 警报房间上方两个角落的旋转警灯，灯光扫过地面，以及负责人的 "!" 气泡。
   * 绘制在光/暗之上（夜晚和熄灯房间中也会发光）。
   */
  drawLights(ctx: CanvasRenderingContext2D, sim: Sim, heads: ReadonlyMap<string, HeadInfo>, now: number, v: View): void {
    if (!sim.roomFx.active.size) return;
    const still = reducedMotion();
    for (const fx of sim.roomFx.active.values()) {
      if (fx.kind !== 'alarm' || now >= fx.end) continue;
      const fade = fxFade(fx, now);
      const rects = this.visibleRoom(sim, fx, v);
      if (rects) this.drawBeacons(ctx, rects, now - fx.start, fade, still);
      // 负责人（无论在哪）头顶的 "!" 气泡，位于头部图标右侧；overlay
      // 会把活动气泡上移以免遮住它
      const head = fx.agentId ? heads.get(fx.agentId) : undefined;
      if (head?.visible) {
        const s = bangSprite();
        const bob = still ? 0 : Math.round(Math.abs(Math.sin((now - fx.start) / 260)) * 2);
        ctx.globalAlpha = fade;
        ctx.drawImage(s, Math.round(head.x + 4), Math.round(head.y - s.height - 1 - bob));
        ctx.globalAlpha = 1;
      }
    }
  }

  private drawBeacons(ctx: CanvasRenderingContext2D, rects: ReturnType<typeof roomRects>, t: number, fade: number, still: boolean): void {
    const frames = beaconFrames();
    const r = rects.room;
    const f = rects.floor;
    const spots = [r.x + 4, r.x + r.w - 4];
    // 静止（prefers-reduced-motion）：灯泡朝前、点亮、不旋转
    const ph = still ? 0 : t / SPIN_MS;
    /** 灯泡 `i` 朝向观看者的程度（0..1）；右侧那个领先半圈。 */
    const facing = (i: number) => (still ? 0.6 : beaconFacing(ph + i * 0.5));
    // 转动的光：每个灯泡的一束光扫过房间地面（方向相反）
    if (!still) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(r.x, r.y, r.w, r.h);
      ctx.clip();
      const sweep = redGlow(128);
      const cx = f.x + f.w / 2;
      const cy = f.y + f.h / 2;
      for (let i = 0; i < 2; i++) {
        const a = ph * Math.PI * 2 + i * Math.PI;
        ctx.globalAlpha = 0.3 * fade;
        ctx.drawImage(sweep, Math.round(cx + Math.cos(a) * f.w * 0.3 - 64), Math.round(cy + Math.sin(a) * f.h * 0.3 - 64));
      }
      ctx.restore();
    }
    // 每个灯泡的光晕（像真光一样稍微溢出房间）
    const glow = redGlow(48);
    for (const [i, x] of spots.entries()) {
      ctx.globalAlpha = (0.25 + 0.75 * facing(i)) * fade;
      ctx.drawImage(glow, Math.round(x - 24), Math.round(r.y + 3 - 24));
    }
    ctx.globalAlpha = fade;
    for (const [i, x] of spots.entries()) {
      const s = frames[still ? 0 : beaconFrame(ph + i * 0.5)];
      const sx = Math.round(x - s.width / 2);
      const sy = Math.round(r.y + 7 - s.height);
      ctx.drawImage(s, sx, sy);
      // 正对观看者：从灯罩射出的短光线
      if (!still && facing(i) > 0.75) {
        ctx.fillStyle = '#ff6b6b';
        const cy = sy + 2;
        ctx.fillRect(sx - 4, cy, 3, 1);
        ctx.fillRect(sx + s.width + 1, cy, 3, 1);
        ctx.fillRect(sx - 2, cy - 3, 1, 1);
        ctx.fillRect(sx - 3, cy - 4, 1, 1);
        ctx.fillRect(sx + s.width + 1, cy - 3, 1, 1);
        ctx.fillRect(sx + s.width + 2, cy - 4, 1, 1);
        ctx.fillRect(sx + Math.floor(s.width / 2), sy - 3, 1, 2);
      }
    }
    ctx.globalAlpha = 1;
  }
}

// ------------------------------------------------------------------ 横幅（屏幕空间）

/** 屏幕上占用的矩形（px CSS）。 */
export interface BannerRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * 庆祝的短横幅（"🎉 PR #12 mergeado!"，金色、两端剪角）或警报
 * （"🚨 CI falhou (main)"，红色）以 `cx` 居中，顶端在 `top`（px CSS）。下降入场、
 * 淡出退场；庆祝轻轻摇摆，警报脉动——开启 prefers-reduced-motion 时静止。
 * 没有放文字的空间时只留 emoji。返回占用的矩形（供气泡让位）。
 */
export function drawFxBanner(
  ctx: CanvasRenderingContext2D,
  fx: RoomFx,
  cx: number,
  top: number,
  maxW: number,
  now: number,
  fit: (font: string, text: string, maxW: number) => string,
  measure: (font: string, text: string) => number,
): BannerRect | null {
  const fade = fxFade(fx, now);
  if (fade <= 0) return null;
  const still = reducedMotion();
  const party = fx.kind === 'party';
  const emoji = party ? '🎉' : '🚨';
  const enter = still ? 0 : Math.max(0, 1 - (now - fx.start) / 260);
  const wave = !still && party ? Math.sin((now - fx.start) / 320) * 1.5 : 0;
  const y = Math.round(top - enter * 10 + wave);
  const notch = 6;
  const text = maxW >= 70 ? fit(BANNER_FONT, `${emoji} ${fx.text}`, maxW - 24 - 2 * notch) : '';
  ctx.save();
  ctx.globalAlpha = fade;
  ctx.font = BANNER_FONT;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  const pulse = still ? 0 : 0.5 + 0.5 * Math.sin(((now - fx.start) / 700) * Math.PI * 2);
  const body = party ? '#ffcf3a' : pulse > 0.5 ? '#ef3340' : '#c8202e';
  const edge = party ? '#c98a12' : '#7a0d16';
  const ink = party ? '#3a2606' : '#ffffff';
  if (!text || text === '…') {
    // 只留 emoji，放在圆形里
    const r = 11;
    ctx.fillStyle = 'rgba(16,20,32,0.25)';
    ctx.beginPath();
    ctx.arc(cx, y + r + 1.5, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.arc(cx, y + r, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = `13px ${UI_FONT}`;
    ctx.fillText(emoji, cx, y + r + 1);
    ctx.restore();
    return { x: cx - r, y, w: 2 * r, h: 2 * r };
  }
  const tw = measure(BANNER_FONT, text);
  const w = Math.round(tw + 24 + 2 * notch);
  const x = Math.round(cx - w / 2);
  const h = BANNER_H;
  const ribbon = (dy: number) => {
    ctx.beginPath();
    ctx.moveTo(x, y + dy);
    ctx.lineTo(x + w, y + dy);
    ctx.lineTo(x + w - notch, y + dy + h / 2);
    ctx.lineTo(x + w, y + dy + h);
    ctx.lineTo(x, y + dy + h);
    ctx.lineTo(x + notch, y + dy + h / 2);
    ctx.closePath();
  };
  ctx.fillStyle = 'rgba(16,20,32,0.28)';
  ribbon(2);
  ctx.fill();
  ctx.fillStyle = edge;
  ribbon(1);
  ctx.fill();
  ctx.fillStyle = body;
  ribbon(0);
  ctx.fill();
  if (party) {
    // 上边缘的彩色小旗
    const colors = ['#ff4d6d', '#3fa7ff', '#3ddc84', '#b06bff'];
    for (let i = 0, px = x + notch + 6; px < x + w - notch - 6; i++, px += 9) {
      ctx.fillStyle = colors[i % colors.length];
      ctx.beginPath();
      ctx.moveTo(px - 3, y);
      ctx.lineTo(px + 3, y);
      ctx.lineTo(px, y + 4);
      ctx.closePath();
      ctx.fill();
    }
  }
  ctx.fillStyle = ink;
  ctx.fillText(text, Math.round(cx), y + h / 2 + 1);
  ctx.restore();
  return { x, y, w, h };
}

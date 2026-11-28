// 2D 相机：中心点（世界 px）+ 缩放（每个世界 px 对应的 CSS px），带平滑过渡、
// “清晰”的缩放级别（缩放 × devicePixelRatio 为整数）以及按像素对齐的位移。
import { TILE, ZOOM_MAX, ZOOM_MIN } from './constants';

export interface Bounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 总览视图的边距（CSS px）：房间上方的浮动胶囊、下方的路缘、两侧。 */
export const OVERVIEW_MARGIN = { top: 34, bottom: 10, side: 16 } as const;

/**
 * 总览视图的取景：从北墙上方的 1.5 tile（标牌和高大物件）
 * 到南侧路缘（绿篱和人行道），都落在空闲区域内（UI 面板之外）。
 * 返回能容纳的缩放、要居中的世界坐标点，以及该点在空闲区域中心下方多少（CSS px）
 * （上下边距不同）。纯函数。
 */
export function overviewFrame(
  building: Bounds,
  viewW: number,
  viewH: number,
  insets: { top: number; right: number; bottom: number; left: number },
): { zoom: number; cx: number; cy: number; dy: number } {
  const m = OVERVIEW_MARGIN;
  const r = { x: building.x - TILE / 2, y: building.y - 1.5 * TILE, w: building.w + TILE, h: building.h + 3.5 * TILE };
  const freeW = Math.max(80, viewW - insets.left - insets.right - 2 * m.side);
  const freeH = Math.max(80, viewH - insets.top - insets.bottom - m.top - m.bottom);
  return { zoom: Math.min(freeW / r.w, freeH / r.h), cx: r.x + r.w / 2, cy: r.y + r.h / 2, dy: (m.top - m.bottom) / 2 };
}

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export class Camera {
  x = 0;
  y = 0;
  zoom = 2;
  viewW = 800;
  viewH = 600;
  dpr = 1;
  /** 动态最小缩放（允许把大型楼宇缩放到 1× 以下）。 */
  minZoom = ZOOM_MIN;
  bounds: Bounds = { x: 0, y: 0, w: 800, h: 600 };
  follow: string | null = null;
  /** 被 UI 覆盖的边距（CSS px）：取景只使用空闲区域。 */
  insets = { top: 0, right: 0, bottom: 0, left: 0 };
  private anim: { fx: number; fy: number; fz: number; tx: number; ty: number; tz: number; t0: number; dur: number } | null = null;
  /** 连续缩放进行中（双指捏合）；结束时吸附到清晰级别。 */
  private freeZoom = false;

  setView(w: number, h: number, dpr: number): void {
    this.viewW = Math.max(1, w);
    this.viewH = Math.max(1, h);
    this.dpr = dpr || 1;
  }

  get animating(): boolean {
    return this.anim !== null;
  }

  /** 清晰的缩放级别：缩放 × dpr 为整数（dpr 1 且高于 2× 时允许半级）。 */
  levels(): number[] {
    const min = Math.min(this.minZoom, ZOOM_MIN);
    const set = new Set<number>();
    // 设备像素为整数（完全清晰）
    for (let k = 1; k <= ZOOM_MAX * this.dpr; k++) set.add(Math.round((k / this.dpr) * 1000) / 1000);
    // 从 2× 起使用半级（1px 的不均匀几乎察觉不到）
    for (let h = 4; h <= ZOOM_MAX * 2; h++) set.add(h / 2);
    const out = [...set].filter((z) => z >= min - 1e-6 && z <= ZOOM_MAX + 1e-6).sort((a, b) => a - b);
    if (!out.length || out[0] > min + 1e-6) out.unshift(min);
    return out;
  }

  snapZoom(z: number, dir: 'nearest' | 'down' | 'up' = 'nearest'): number {
    const lv = this.levels();
    if (dir === 'down') {
      let best = lv[0];
      for (const l of lv) if (l <= z + 1e-6) best = l;
      return best;
    }
    if (dir === 'up') {
      for (const l of lv) if (l >= z - 1e-6) return l;
      return lv[lv.length - 1];
    }
    let best = lv[0];
    for (const l of lv) if (Math.abs(l - z) < Math.abs(best - z)) best = l;
    return best;
  }

  /** 当前缩放的上一级/下一级。 */
  stepZoom(steps: number): number {
    const lv = this.levels();
    const cur = this.anim ? this.anim.tz : this.zoom;
    let i = 0;
    for (let k = 0; k < lv.length; k++) if (Math.abs(lv[k] - cur) < Math.abs(lv[i] - cur)) i = k;
    return lv[Math.max(0, Math.min(lv.length - 1, i + steps))];
  }

  animateTo(x: number, y: number, zoom: number, now: number, dur = 400): void {
    const tz = Math.max(Math.min(this.minZoom, ZOOM_MIN), Math.min(ZOOM_MAX, zoom));
    this.anim = { fx: this.x, fy: this.y, fz: this.zoom, tx: x, ty: y, tz, t0: now, dur };
  }

  stop(): void {
    this.anim = null;
  }

  /** 拖动：按等量的 CSS px 位移。 */
  panBy(dx: number, dy: number): void {
    this.anim = null;
    this.x -= dx / this.zoom;
    this.y -= dy / this.zoom;
    this.clamp();
  }

  /** 以屏幕上的某点为锚点缩放（CSS px）。 */
  zoomAt(newZoom: number, sx: number, sy: number, now: number, animate = true): void {
    const z = Math.max(Math.min(this.minZoom, ZOOM_MIN), Math.min(ZOOM_MAX, newZoom));
    const wx = this.x + (sx - this.viewW / 2) / this.zoom;
    const wy = this.y + (sy - this.viewH / 2) / this.zoom;
    const nx = wx - (sx - this.viewW / 2) / z;
    const ny = wy - (sy - this.viewH / 2) / z;
    if (animate) this.animateTo(nx, ny, z, now, 160);
    else {
      this.anim = null;
      this.x = nx;
      this.y = ny;
      this.zoom = z;
      this.freeZoom = true;
      this.clamp();
    }
  }

  /** 将连续缩放（捏合）吸附到最近的清晰级别。 */
  settle(now: number): void {
    if (!this.freeZoom) return;
    this.freeZoom = false;
    this.zoomAt(this.snapZoom(this.zoom), this.viewW / 2, this.viewH / 2, now, true);
  }

  update(now: number, followTarget: { x: number; y: number } | null, dt: number): void {
    if (this.anim) {
      const a = this.anim;
      const t = Math.min(1, (now - a.t0) / a.dur);
      const k = ease(t);
      this.zoom = a.fz + (a.tz - a.fz) * k;
      this.x = a.fx + (a.tx - a.fx) * k;
      this.y = a.fy + (a.ty - a.fy) * k;
      if (t >= 1) this.anim = null;
    } else if (followTarget) {
      const k = 1 - Math.exp(-dt * 6);
      this.x += (followTarget.x - this.x) * k;
      this.y += (followTarget.y - this.y) * k;
    }
    this.clamp();
  }

  /** 让空闲区域（UI 面板之外）保持在范围内；如果能完整容纳，则居中。 */
  clamp(): void {
    const b = this.bounds;
    const z = this.zoom;
    const ins = this.insets;
    const l = (-this.viewW / 2 + ins.left) / z;
    const r = (this.viewW / 2 - ins.right) / z;
    const t = (-this.viewH / 2 + ins.top) / z;
    const btm = (this.viewH / 2 - ins.bottom) / z;
    if (b.w <= r - l) this.x = b.x + b.w / 2 - (l + r) / 2;
    else this.x = Math.max(b.x - l, Math.min(b.x + b.w - r, this.x));
    if (b.h <= btm - t) this.y = b.y + b.h / 2 - (t + btm) / 2;
    else this.y = Math.max(b.y - t, Math.min(b.y + b.h - btm, this.y));
  }

  /** 转换到设备像素坐标系，位移取整（不抖动）。 */
  transform(): { scale: number; ox: number; oy: number } {
    const scale = this.zoom * this.dpr;
    const ox = Math.round((this.viewW * this.dpr) / 2 - this.x * scale);
    const oy = Math.round((this.viewH * this.dpr) / 2 - this.y * scale);
    return { scale, ox, oy };
  }

  worldToScreen(wx: number, wy: number): { x: number; y: number } {
    const { scale, ox, oy } = this.transform();
    return { x: (wx * scale + ox) / this.dpr, y: (wy * scale + oy) / this.dpr };
  }

  screenToWorld(sx: number, sy: number): { x: number; y: number } {
    const { scale, ox, oy } = this.transform();
    return { x: (sx * this.dpr - ox) / scale, y: (sy * this.dpr - oy) / scale };
  }

  /** 在空闲区域内，以边距（CSS px）容纳世界中某个矩形的缩放。 */
  fitZoom(r: Bounds, margin = 24): number {
    const w = Math.max(80, this.viewW - this.insets.left - this.insets.right);
    const h = Math.max(80, this.viewH - this.insets.top - this.insets.bottom);
    return Math.min((w - margin * 2) / r.w, (h - margin * 2) / r.h);
  }

  /** 让点 (wx, wy) 位于空闲区域中心的相机中心（对应给定缩放）。 */
  centerFor(wx: number, wy: number, zoom: number): { x: number; y: number } {
    return { x: wx - (this.insets.left - this.insets.right) / 2 / zoom, y: wy - (this.insets.top - this.insets.bottom) / 2 / zoom };
  }
}

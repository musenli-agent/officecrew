// 昼夜循环的照明：一个缓存的灯光贴图（外部变暗偏蓝、内部点亮、路灯和灯具光晕）
// 以乘法混合叠加到场景上，以及每帧的光晕（显示器、电视、机器、车灯、萤火虫）。
// 颜色来自 daylight.ts（纯函数）。
//
// 开销：白天不绘制任何内容。除此之外，贴图（世界的一半分辨率）只在灯光键变化时重绘
// （小时按几秒的步进变化、房间灯光、公共区域占用、房间搭建）；
// 每帧只有一次 'multiply' 模式的 drawImage 和一些缓存的发光 sprite。
import { TILE, type ArtModule, type ScreenMode } from '../../art/api';
import { mulberry32 } from '../../../../shared/hash';
import { BUILDING_H, COL_W, CORRIDOR_H, CORRIDOR_Y } from '../constants';
import type { ExteriorLayout, SlotShell } from '../layout/exterior';
import type { RoomState } from '../sim/room-state';
import type { Sim } from '../sim/sim';
import { buildAnim } from './anim';
import { ambientAt, ambientDistance, approachAmbient, effectiveHour, isNeutral, mixRgb, rgbCss, sunbeamAt, WHITE, type Ambient, type DaylightMode, type Rgb } from './daylight';
import { glowSprite } from './props';
import { furnitureSprites, wallItemOrigin, wallSprites, type AreaVis, type FurnVis, type WallVis } from './scene';

/** 光照水平最多每隔这么久（ms）重算一次。 */
export const RECALC_MS = 4_000;
/** 灯光贴图每像素对应的世界像素数。 */
const MAP_SCALE = 2;
/** 切换偏好或强制小时时过渡的时长（ms）。 */
const FADE_MS = 1_200;
/** 公共区域占用（按在席情况亮灯）每隔这么久（ms）重新评估。 */
const OCCUPANCY_MS = 250;
const LAMP_WARM: Rgb = [255, 236, 196];
const STREET_WARM: Rgb = [255, 214, 150];
const SCREEN_COOL: Rgb = [196, 222, 255];
const ARCADE_GLOW: Rgb = [236, 190, 255];
const FIREFLIES = 26;

/** 照明层需要 renderer 提供的东西（由 Renderer 自身满足）。 */
export interface LightScene {
  readonly areas: ReadonlyMap<string, AreaVis>;
  readonly exterior: ExteriorLayout;
  readonly shells: readonly SlotShell[];
  readonly shellWindows: readonly WallVis[];
  readonly cars: readonly { x: number; y: number; dir: 1 | -1 }[];
  roomInSlot(slot: number): RoomState | undefined;
  deskScreen(f: FurnVis, area: AreaVis): ScreenMode;
}

/** 可见矩形（世界坐标 px）。 */
export interface View {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface Firefly {
  x: number;
  y: number;
  ph: number;
  sx: number;
  sy: number;
  blink: number;
}

const halos = new Map<string, HTMLCanvasElement>();

/**
 * 灯光贴图用的光晕：颜色 `c` 的径向渐变（中心不透明）到透明。用
 * 'lighten' 绘制时把贴图提亮至灯泡颜色，绝不会弄暗已点亮的部分。
 */
function haloSprite(c: Rgb, size: number): HTMLCanvasElement {
  const key = `${c.join(',')}:${size}`;
  let s = halos.get(key);
  if (s) return s;
  s = document.createElement('canvas');
  s.width = size;
  s.height = size;
  const ctx = s.getContext('2d')!;
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  const [r, gg, b] = c;
  g.addColorStop(0, `rgba(${r},${gg},${b},1)`);
  g.addColorStop(0.35, `rgba(${r},${gg},${b},0.8)`);
  g.addColorStop(0.7, `rgba(${r},${gg},${b},0.3)`);
  g.addColorStop(1, `rgba(${r},${gg},${b},0)`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  halos.set(key, s);
  return s;
}

let vignette: HTMLCanvasElement | null = null;

/** 夜间点亮房间的暗角（乘法）：中心中性，角落略暗偏暖。 */
function vignetteSprite(): HTMLCanvasElement {
  if (vignette) return vignette;
  const size = 64;
  vignette = document.createElement('canvas');
  vignette.width = size;
  vignette.height = size;
  const ctx = vignette.getContext('2d')!;
  const g = ctx.createRadialGradient(size / 2, size * 0.45, 0, size / 2, size * 0.45, size * 0.62);
  g.addColorStop(0, 'rgb(255,255,255)');
  g.addColorStop(0.5, 'rgb(252,248,242)');
  g.addColorStop(1, 'rgb(212,196,176)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return vignette;
}

const beams = new Map<string, HTMLCanvasElement>();

/** 阳光条带（垂直渐变：窗边最强，末端消失）。 */
function beamSprite(c: Rgb): HTMLCanvasElement {
  const key = c.join(',');
  let s = beams.get(key);
  if (s) return s;
  s = document.createElement('canvas');
  s.width = 8;
  s.height = 64;
  const ctx = s.getContext('2d')!;
  const g = ctx.createLinearGradient(0, 0, 0, 64);
  g.addColorStop(0, `rgba(${c[0]},${c[1]},${c[2]},0.9)`);
  g.addColorStop(0.55, `rgba(${c[0]},${c[1]},${c[2]},0.55)`);
  g.addColorStop(1, `rgba(${c[0]},${c[1]},${c[2]},0)`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 8, 64);
  // 柔和的侧边沿
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.fillRect(0, 0, 1, 64);
  ctx.fillRect(7, 0, 1, 64);
  beams.set(key, s);
  return s;
}

const prefersReducedMotion = (): boolean => {
  try {
    return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
};

export class Lighting {
  /** 当前应用的环境（可能正在过渡到 `target`）。 */
  ambient: Ambient = ambientAt(12);
  private target: Ambient = this.ambient;
  private calcAt = -1e9;
  private lastNow = 0;
  private mode: DaylightMode | null = null;
  private override: number | null = null;
  private map: HTMLCanvasElement | null = null;
  private mapCtx: CanvasRenderingContext2D | null = null;
  private mapKey = '';
  private mapX = 0;
  private mapY = 0;
  /** 公共区域按在席情况的光亮（0 = 暗，1 = 亮），带过渡。 */
  private coreLevel = new Map<string, number>();
  private coreBusy = new Map<string, boolean>();
  private occAt = 0;
  private flies: Firefly[] = [];
  private fliesFor: ExteriorLayout | null = null;
  private reduced = prefersReducedMotion();
  private reducedAt = 0;

  constructor(
    private readonly art: ArtModule,
    private readonly sim: Sim,
  ) {}

  /**
   * 更新环境（最多每隔 RECALC_MS 重算一次灯光，切换偏好或强制小时时立即重算）
   * 并返回有效小时，供窗户天空使用。
   */
  update(now: number, mode: DaylightMode, override: number | null, date: Date): number {
    const hour = effectiveHour(mode, override, date);
    const changed = mode !== this.mode || override !== this.override;
    if (now - this.reducedAt > 5_000) {
      this.reducedAt = now;
      this.reduced = prefersReducedMotion();
    }
    if (changed || now - this.calcAt >= RECALC_MS) {
      const first = this.mode === null;
      this.mode = mode;
      this.override = override;
      this.calcAt = now;
      this.target = ambientAt(hour);
      if (first || this.reduced) this.ambient = this.target;
    }
    const dt = Math.max(0, Math.min(250, now - this.lastNow));
    this.lastNow = now;
    if (this.ambient !== this.target) {
      // 平滑过渡（开启减弱动态时直接切换）
      this.ambient = this.reduced ? this.target : approachAmbient(this.ambient, this.target, (dt / FADE_MS) * 3);
      if (ambientDistance(this.ambient, this.target) < 3) this.ambient = this.target;
    }
    return hour;
  }

  get night(): number {
    return this.ambient.night;
  }

  // =================================================================== 灯光贴图

  /** 将灯光贴图乘法混合到可见内容上（白天不做）。 */
  drawAmbient(ctx: CanvasRenderingContext2D, scene: LightScene, view: View, now: number, dt: number): void {
    const amb = this.ambient;
    this.updateOccupancy(scene, now, dt);
    if (isNeutral(amb)) return;
    const map = this.ensureMap(scene, now);
    if (!map) return;
    const mx0 = this.mapX;
    const my0 = this.mapY;
    const mx1 = mx0 + map.width * MAP_SCALE;
    const my1 = my0 + map.height * MAP_SCALE;
    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    // 贴图的可见部分（用贴图的整数像素）
    const sx = Math.max(0, Math.floor((view.x0 - mx0) / MAP_SCALE) - 1);
    const sy = Math.max(0, Math.floor((view.y0 - my0) / MAP_SCALE) - 1);
    const ex = Math.min(map.width, Math.ceil((view.x1 - mx0) / MAP_SCALE) + 1);
    const ey = Math.min(map.height, Math.ceil((view.y1 - my0) / MAP_SCALE) + 1);
    // 不平滑：像素与其余美术一样锐利（放大成本也低得多）
    if (ex > sx && ey > sy) ctx.drawImage(map, sx, sy, ex - sx, ey - sy, mx0 + sx * MAP_SCALE, my0 + sy * MAP_SCALE, (ex - sx) * MAP_SCALE, (ey - sy) * MAP_SCALE);
    // 贴图之外：外部区域的同款色调
    ctx.fillStyle = rgbCss(amb.outside);
    const w = view.x1 - view.x0 + 4;
    if (view.y0 < my0) ctx.fillRect(view.x0 - 2, view.y0 - 2, w, my0 - view.y0 + 2);
    if (view.y1 > my1) ctx.fillRect(view.x0 - 2, my1, w, view.y1 - my1 + 2);
    const top = Math.max(view.y0 - 2, my0);
    const bottom = Math.min(view.y1 + 2, my1);
    if (bottom > top) {
      if (view.x0 < mx0) ctx.fillRect(view.x0 - 2, top, mx0 - view.x0 + 2, bottom - top);
      if (view.x1 > mx1) ctx.fillRect(mx1, top, view.x1 - mx1 + 2, bottom - top);
    }
    ctx.restore();
  }

  /** 公共区域有人时点亮（带人体传感器的卫生间、茶水间、休息室）。 */
  private updateOccupancy(scene: LightScene, now: number, dt: number): void {
    if (now - this.occAt >= OCCUPANCY_MS) {
      this.occAt = now;
      for (const vis of scene.areas.values()) {
        if (vis.room || !this.presenceLit(vis)) continue;
        this.coreBusy.set(vis.id, this.someoneIn(vis.layout.rect));
      }
    }
    const k = this.reduced ? 1 : Math.min(1, dt * 3.5);
    for (const [id, busy] of this.coreBusy) {
      const cur = this.coreLevel.get(id) ?? (busy ? 1 : 0);
      const want = busy ? 1 : 0;
      this.coreLevel.set(id, Math.abs(want - cur) < 0.02 ? want : cur + (want - cur) * k);
    }
  }

  /** 茶水间、休息室和卫生间：按在席情况亮灯。前台和走廊常亮。 */
  private presenceLit(vis: AreaVis): boolean {
    const kind = vis.layout.kind;
    return kind === 'cafe' || kind === 'lounge' || kind === 'restroom';
  }

  private someoneIn(r: { x: number; y: number; w: number; h: number }): boolean {
    for (const c of this.sim.chars.values()) {
      if (c.gone || c.inside) continue;
      if (c.tx >= r.x && c.ty >= r.y && c.tx < r.x + r.w && c.ty < r.y + r.h) return true;
    }
    return false;
  }

  /** 区域的灯光（0..1）和覆盖率（搭建/拆除）。 */
  private areaLight(vis: AreaVis, now: number): { lit: number; cover: number } {
    const room = vis.room;
    if (room) {
      const cover = room.phase === 'building' || room.phase === 'dismantling' ? buildAnim(room.phase, room.progress(now)).floor : 1;
      return { lit: room.light(now), cover };
    }
    if (this.presenceLit(vis)) return { lit: this.coreLevel.get(vis.id) ?? 0, cover: 1 };
    return { lit: 1, cover: 1 };
  }

  /** 贴图中区域的乘法混合颜色。 */
  private areaColor(vis: AreaVis, lit: number, cover: number): Rgb {
    const amb = this.ambient;
    let c: Rgb;
    if (vis.room) {
      // 熄灯的房间在贴图中保持中性：其变暗由房间阴影完成（renderer）
      c = mixRgb(WHITE, amb.inside, lit);
    } else if (vis.layout.kind === 'corridor') {
      c = mixRgb(amb.inside, amb.dim, 0.18);
    } else {
      c = mixRgb(amb.dim, amb.inside, lit);
    }
    return cover >= 1 ? c : mixRgb(amb.outside, c, cover);
  }

  private ensureMap(scene: LightScene, now: number): HTMLCanvasElement | null {
    const b = scene.exterior.bounds;
    const w = Math.ceil((b.w * TILE) / MAP_SCALE);
    const h = Math.ceil((b.h * TILE) / MAP_SCALE);
    if (!this.map || this.map.width !== w || this.map.height !== h) {
      try {
        this.map = document.createElement('canvas');
        this.map.width = w;
        this.map.height = h;
        this.mapCtx = this.map.getContext('2d');
      } catch {
        this.map = null;
        this.mapCtx = null;
      }
      this.mapKey = '';
    }
    if (!this.map || !this.mapCtx) return null;
    this.mapX = b.x * TILE;
    this.mapY = b.y * TILE;
    const key = this.lightKey(scene, now);
    if (key !== this.mapKey) {
      this.mapKey = key;
      this.paintMap(this.mapCtx, scene, now);
    }
    return this.map;
  }

  /** 所有会改变贴图的因素，按离散步进（避免每帧重绘）。 */
  private lightKey(scene: LightScene, now: number): string {
    const a = this.ambient;
    let k = `${Math.round(a.night * 200)}|${a.outside.join(',')}|${a.inside.join(',')}|${a.dim.join(',')}|${this.sim.building.cols}`;
    for (const vis of scene.areas.values()) {
      const { lit, cover } = this.areaLight(vis, now);
      k += `|${vis.id}:${Math.round(lit * 24)}:${Math.round(cover * 20)}`;
    }
    for (const sh of scene.shells) if (scene.roomInSlot(sh.slot)) k += `|s${sh.slot}`;
    return k;
  }

  private paintMap(m: CanvasRenderingContext2D, scene: LightScene, now: number): void {
    const amb = this.ambient;
    const n = amb.night;
    m.setTransform(1, 0, 0, 1, 0, 0);
    m.globalCompositeOperation = 'source-over';
    m.globalAlpha = 1;
    m.fillStyle = rgbCss(amb.outside);
    m.fillRect(0, 0, this.map!.width, this.map!.height);
    // 从此处开始使用世界坐标
    m.setTransform(1 / MAP_SCALE, 0, 0, 1 / MAP_SCALE, -this.mapX / MAP_SCALE, -this.mapY / MAP_SCALE);
    const corridorLit = rgbCss(mixRgb(amb.inside, amb.dim, 0.18));
    // 空槽位上的走廊封闭结构（北侧带窗立面，南侧矮墙）
    for (const sh of scene.shells) {
      if (scene.roomInSlot(sh.slot)) continue;
      const r = sh.rect;
      m.fillStyle = corridorLit;
      if (r.y === 0) m.fillRect(r.x * TILE, (r.y + r.h - 2) * TILE, r.w * TILE, 2 * TILE);
      else m.fillRect(r.x * TILE, r.y * TILE, r.w * TILE, TILE);
    }
    const lit = new Map<AreaVis, number>();
    for (const vis of scene.areas.values()) {
      const l = this.areaLight(vis, now);
      if (l.cover <= 0.01) continue;
      // 区域向出投射多少光（窗户）：房间按灯亮，空公共区域处于半明半暗
      lit.set(vis, vis.room ? l.lit * l.cover : this.presenceLit(vis) ? 0.4 + 0.6 * l.lit : 1);
      const p = vis.px;
      const shade = vis.room ? vis.layout.shade : undefined;
      if (shade && l.cover >= 1) {
        // 北侧房间的矮墙（在阴影外）接收走廊的光
        m.fillStyle = corridorLit;
        m.fillRect(p.x, p.y, p.w, p.h);
        m.fillStyle = rgbCss(this.areaColor(vis, l.lit, l.cover));
        m.fillRect(shade.x, shade.y, shade.w, shade.h);
      } else {
        m.fillStyle = rgbCss(this.areaColor(vis, l.lit, l.cover));
        m.fillRect(p.x, p.y, p.w, p.h);
      }
      // 夜晚，点亮的房间中心比角落更亮（顶灯）
      const glow = (vis.room ? l.lit : this.presenceLit(vis) ? l.lit : vis.layout.kind === 'corridor' ? 0 : 1) * l.cover * n;
      if (glow > 0.05) {
        const r = shade ?? p;
        m.globalCompositeOperation = 'multiply';
        m.globalAlpha = Math.min(1, glow);
        m.drawImage(vignetteSprite(), r.x, r.y, r.w, r.h);
        m.globalAlpha = 1;
        m.globalCompositeOperation = 'source-over';
      }
    }
    if (n < 0.12) {
      m.setTransform(1, 0, 0, 1, 0, 0);
      return;
    }
    // 光晕：亮着的灯具、机器、路灯、窗户洒在草坪上的光
    m.globalCompositeOperation = 'lighten';
    const lamp = haloSprite(LAMP_WARM, 64);
    const street = haloSprite(STREET_WARM, 64);
    const cool = haloSprite(SCREEN_COOL, 48);
    const arcade = haloSprite(ARCADE_GLOW, 48);
    const k = Math.min(1, (n - 0.12) / 0.5);
    const halo = (img: HTMLCanvasElement, cx: number, cy: number, w: number, h: number, a: number) => {
      if (a <= 0.01) return;
      m.globalAlpha = Math.min(1, a);
      m.drawImage(img, cx - w / 2, cy - h / 2, w, h);
    };
    for (const [vis, l] of lit) {
      // 房间内只有灯开时才发光；公共区域的地灯和机器常亮
      // （无人时充当看守灯）
      const on = vis.room ? vis.room.lightOn && l >= 0.3 : true;
      if (!on) continue;
      const a = vis.room ? k * l : k;
      for (const f of vis.furniture) {
        if (f.kind === 'floor_lamp') halo(lamp, f.ax, f.ay - 6, 92, 66, a);
        else if (f.kind === 'vending_machine') halo(cool, f.ax, f.ay + 4, 52, 34, 0.9 * a);
        else if (f.kind === 'arcade') halo(arcade, f.ax, f.ay + 4, 44, 30, 0.8 * a);
      }
    }
    for (const prop of scene.exterior.props) {
      if (prop.kind === 'lamp') {
        halo(street, prop.x, prop.y + 6, 120, 84, k);
        halo(street, prop.x, prop.y - 30, 30, 24, 0.7 * k);
      } else if (prop.kind === 'totem') halo(cool, prop.x, prop.y - 4, 34, 22, 0.6 * k);
    }
    this.paintWindowSpill(scene, lit, k, halo, street);
    m.globalAlpha = 1;
    m.globalCompositeOperation = 'source-over';
    m.setTransform(1, 0, 0, 1, 0, 0);
  }

  /** 夜晚，窗户和玻璃立面的光投射到草坪和人行道上。 */
  private paintWindowSpill(
    scene: LightScene,
    lit: Map<AreaVis, number>,
    k: number,
    halo: (img: HTMLCanvasElement, cx: number, cy: number, w: number, h: number, a: number) => void,
    warm: HTMLCanvasElement,
  ): void {
    const bw = this.sim.building.cols * COL_W * TILE;
    const bh = BUILDING_H * TILE;
    for (const [vis, l] of lit) {
      if (l < 0.3) continue;
      const r = vis.layout.rect;
      if (r.y === 0) {
        // 北墙窗户 -> 大楼北侧的草坪
        for (const w of vis.wallItems) if (w.kind === 'window') halo(warm, w.cx, -12, 58, 30, 0.55 * k * l);
      } else if (vis.layout.kind !== 'corridor' && r.y + r.h >= BUILDING_H) {
        // 南侧房间：柔和的光辉落在绿篱和人行道上
        for (const fx of [0.25, 0.75]) halo(warm, (r.x + r.w * fx) * TILE, bh + 16, 96, 30, 0.35 * k * l);
      }
    }
    // 走廊的玻璃立面（西侧入口和东端）
    const cy = (CORRIDOR_Y + CORRIDOR_H / 2) * TILE;
    halo(warm, -20, cy, 56, 92, 0.6 * k);
    halo(warm, bw + 20, cy, 56, 92, 0.45 * k);
    // 走廊朝向空槽位庭院的窗户
    for (const w of scene.shellWindows) {
      const slot = Number(w.areaId.slice(6));
      if (scene.roomInSlot(slot)) continue;
      halo(warm, w.cx, w.baseY - 2 * TILE - 14, 52, 28, 0.5 * k);
    }
  }

  // =================================================================== 每帧光晕

  /** 叠加光晕：显示器、电视、机器、路灯灯头、车灯和萤火虫。 */
  drawGlows(ctx: CanvasRenderingContext2D, scene: LightScene, view: View, now: number): void {
    const n = this.ambient.night;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const cool = glowSprite('#7fb8ff', 48);
    const warm = glowSprite('#ffcf7a', 64);
    const inView = (x: number, y: number, m: number) => x > view.x0 - m && x < view.x1 + m && y > view.y0 - m && y < view.y1 + m;
    for (const vis of scene.areas.values()) {
      const p = vis.px;
      if (p.x > view.x1 + 40 || p.x + p.w < view.x0 - 40 || p.y > view.y1 + 40 || p.y + p.h < view.y0 - 40) continue;
      const room = vis.room;
      const dark = room ? 1 - room.light(now) : 0;
      const k = Math.max(n, dark);
      if (k < 0.2) continue;
      for (const f of vis.furniture) {
        if (!inView(f.ax, f.ay, 40)) continue;
        if (f.kind === 'desk' || f.kind === 'desk_back') {
          const mode = scene.deskScreen(f, vis);
          if (mode === 'off') continue;
          // 夜里工作的人面部被屏幕照亮
          ctx.globalAlpha = (mode === 'idle' ? 0.2 : 0.35) * k;
          ctx.drawImage(cool, Math.round(f.ax - 24), Math.round(f.ay - 34));
        } else if (f.kind === 'floor_lamp' && n > 0.2 && (!room || room.lightOn)) {
          // 点亮的灯头（地面的光晕在灯光贴图中）
          const g = this.lampHead(f);
          ctx.globalAlpha = 0.5 * n;
          ctx.drawImage(warm, Math.round(g.x - 16), Math.round(g.y - 16), 32, 32);
        } else if (f.kind === 'vending_machine' || f.kind === 'arcade') {
          ctx.globalAlpha = 0.25 * k;
          ctx.drawImage(cool, Math.round(f.ax - 24), Math.round(f.ay - 36));
        }
      }
      // 打开的壁挂电视：屏幕前方泛蓝光
      if (n > 0.2) {
        for (const w of vis.wallItems) {
          if (w.kind !== 'tv' || !inView(w.cx, w.baseY, 60)) continue;
          ctx.globalAlpha = 0.3 * n;
          ctx.drawImage(cool, Math.round(w.cx - 28), Math.round(w.baseY - 30), 56, 56);
        }
      }
    }
    this.drawSunbeams(ctx, scene, view);
    if (n > 0.2) {
      for (const prop of scene.exterior.props) {
        if (prop.kind !== 'lamp' || !inView(prop.x, prop.y, 64)) continue;
        ctx.globalAlpha = 0.6 * n;
        ctx.drawImage(warm, Math.round(prop.x - 14), Math.round(prop.y - 43), 28, 28);
      }
      this.drawHeadlights(ctx, scene, view, n);
      if (n > 0.6 && !this.reduced) this.drawFireflies(ctx, scene, view, now, (n - 0.6) / 0.4);
    }
    ctx.restore();
  }

  /**
   * 阳光从北墙窗户射入（巴西的太阳经过北侧）：地板上的光带，正午时短，
   * 清晨和傍晚时又长又偏橙黄；上午向西偏倒，下午向东偏倒。
   */
  private drawSunbeams(ctx: CanvasRenderingContext2D, scene: LightScene, view: View): void {
    const sun = sunbeamAt(this.ambient.hour);
    if (!sun) return;
    const img = beamSprite(mixRgb([255, 226, 160], [255, 150, 64], this.ambient.warm));
    ctx.globalCompositeOperation = 'lighter';
    /** 窗户 `ws` 的光带，在 `clip` 地板范围内裁剪（光不穿墙）。 */
    const draw = (ws: readonly WallVis[], clip: { x: number; y: number; w: number; h: number }) => {
      if (clip.x > view.x1 || clip.x + clip.w < view.x0 || clip.y > view.y1 || clip.y + clip.h < view.y0) return;
      ctx.save();
      ctx.beginPath();
      ctx.rect(clip.x, clip.y, clip.w, clip.h);
      ctx.clip();
      ctx.globalAlpha = sun.alpha;
      for (const w of ws) {
        const r = this.windowGlass(w);
        if (!r) continue;
        // 平行四边形：从墙根开始，随下降在 x 方向滑移
        ctx.save();
        ctx.transform(1, 0, sun.skew, 1, r.x - sun.skew * w.baseY, 0);
        ctx.drawImage(img, 0, w.baseY, r.w, sun.len);
        ctx.restore();
      }
      ctx.restore();
    };
    for (const vis of scene.areas.values()) {
      if (vis.layout.rect.y !== 0) continue;
      if (vis.room && vis.room.phase !== 'ready') continue;
      const ws = vis.wallItems.filter((w) => w.kind === 'window');
      if (!ws.length) continue;
      const p = vis.px;
      draw(ws, { x: p.x, y: p.y + 2 * TILE, w: p.w, h: p.h - 3 * TILE });
    }
    for (const sh of scene.shells) {
      if (sh.rect.y !== 0 || scene.roomInSlot(sh.slot)) continue;
      const ws = scene.shellWindows.filter((w) => w.areaId === `shell:${sh.slot}`);
      draw(ws, { x: sh.rect.x * TILE, y: CORRIDOR_Y * TILE, w: sh.rect.w * TILE, h: CORRIDOR_H * TILE });
    }
  }

  /** 窗户玻璃的矩形（世界坐标 px，只有 x 和宽度重要）。 */
  private windowGlass(w: WallVis): { x: number; w: number } | null {
    const s = wallSprites(this.art, 'window', w.variant, 0, w.seed);
    if (!s) return null;
    const o = wallItemOrigin(w, s.base);
    const g = s.base.rects?.glass;
    return g ? { x: o.x + g.x, w: g.w } : { x: o.x + 3, w: s.base.canvas.width - 6 };
  }

  /** 灯具灯头中心（美术的 rects.glow，或按高度估算）。 */
  private lampHead(f: FurnVis): { x: number; y: number } {
    const s = furnitureSprites(this.art, f)?.base;
    const r = s?.rects?.glow;
    if (s && r) return { x: f.ax - s.ax + r.x + r.w / 2, y: f.ay - s.ay + r.y + r.h / 2 };
    return { x: f.ax, y: f.ay - 33 };
  }

  /** 汽车大灯（前方黄色光束）和红色尾灯。 */
  private drawHeadlights(ctx: CanvasRenderingContext2D, scene: LightScene, view: View, n: number): void {
    if (!scene.cars.length) return;
    const beam = glowSprite('#fff1c4', 64);
    const tail = glowSprite('#ff4a3a', 16);
    for (const car of scene.cars) {
      if (car.x < view.x0 - 80 || car.x > view.x1 + 80 || car.y < view.y0 - 30 || car.y > view.y1 + 30) continue;
      const front = car.x + car.dir * 16;
      ctx.globalAlpha = 0.55 * n;
      ctx.drawImage(beam, Math.round(front + (car.dir > 0 ? 0 : -46)), Math.round(car.y - 15), 46, 16);
      ctx.globalAlpha = 0.8 * n;
      ctx.drawImage(tail, Math.round(car.x - car.dir * 16 - 4), Math.round(car.y - 11), 8, 8);
    }
  }

  /** 草坪和花园上闪烁的萤火虫（只在夜色深沉时）。 */
  private drawFireflies(ctx: CanvasRenderingContext2D, scene: LightScene, view: View, now: number, k: number): void {
    if (this.fliesFor !== scene.exterior) this.seedFireflies(scene.exterior);
    const dot = glowSprite('#d8ff7a', 12);
    const t = now / 1000;
    for (const f of this.flies) {
      const x = f.x + Math.sin(t * f.sx + f.ph) * 7;
      const y = f.y + Math.cos(t * f.sy + f.ph * 1.7) * 4;
      if (x < view.x0 - 8 || x > view.x1 + 8 || y < view.y0 - 8 || y > view.y1 + 8) continue;
      const on = Math.sin(t * f.blink + f.ph * 3);
      if (on <= 0.2) continue;
      const a = Math.pow((on - 0.2) / 0.8, 2) * k;
      ctx.globalAlpha = 0.9 * a;
      ctx.drawImage(dot, Math.round(x - 6), Math.round(y - 6));
      ctx.globalAlpha = a;
      ctx.fillStyle = '#f4ffc8';
      ctx.fillRect(Math.round(x), Math.round(y), 1, 1);
    }
  }

  /** 灌木、花卉和树木附近的萤火虫（按种子固定的位置）。 */
  private seedFireflies(ext: ExteriorLayout): void {
    this.fliesFor = ext;
    this.flies = [];
    const rng = mulberry32(0xf1e5 + ext.bounds.w);
    const spots = ext.props.filter((p) => p.kind === 'bush' || p.kind === 'flowers' || p.kind === 'tree');
    if (!spots.length) return;
    for (let i = 0; i < FIREFLIES; i++) {
      const p = spots[Math.floor(rng() * spots.length)];
      this.flies.push({
        x: p.x + (rng() - 0.5) * 28,
        y: p.y - 6 - rng() * 14,
        ph: rng() * Math.PI * 2,
        sx: 0.25 + rng() * 0.35,
        sy: 0.3 + rng() * 0.4,
        blink: 0.6 + rng() * 0.9,
      });
    }
  }
}

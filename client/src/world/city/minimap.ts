// 小地图（右下角）：玩家周围的街块，每个街块中 `online` 的楼宇越多越亮
// （服务器的 `minimap`，故意做得很粗）、广场、相机矩形以及玩家的
// 点。点击会把相机移过去（玩家留在原地）。模型是纯函数；绘制是一个小 canvas。
import { tr } from '../../../../shared/i18n';
import { BLOCK, BLOCK_STRIDE, BLOCK_TILES, PLAZA, blockAt } from '../../../../shared/world/city';
import { h } from '../../ui/dom';

/** 玩家所在街块两侧各有几个街块。 */
export const MINIMAP_RADIUS = 4;
/** 每个街块的楼宇数（`lit` 的上限）。 */
const LOTS_PER_BLOCK = BLOCK.w * BLOCK.h;

export interface MinimapCell {
  bx: number;
  by: number;
  /** 小地图的矩形（px）。 */
  x: number;
  y: number;
  w: number;
  h: number;
  /** 0..1：光照强度（点亮的楼宇数 / 6）。 */
  light: number;
  /** 服务器列出了这个街块（至少有一栋楼宇）。 */
  occupied: boolean;
  plaza: boolean;
}

export interface MinimapModel {
  cells: MinimapCell[];
  /** 玩家所在点（小地图 px）。 */
  me: { x: number; y: number };
  /** 相机可见的矩形（小地图 px）。 */
  view: { x: number; y: number; w: number; h: number };
  /** 每个 tile 对应的小地图 px。 */
  k: number;
  /** 小地图中心的 tile。 */
  cx: number;
  cy: number;
}

/** 某街块的光照强度：一开始增长很快（一栋点亮的楼就会显现）。 */
export function blockLight(lit: number): number {
  if (!(lit > 0)) return 0;
  return Math.min(1, 0.35 + (0.65 * Math.min(lit, LOTS_PER_BLOCK)) / LOTS_PER_BLOCK);
}

/**
 * `size` px 小地图的布局，以玩家所在街块为中心（`me` 以 tile 表示）。`view` = 相机在 tile 中的
 * 可见矩形。
 */
export function minimapModel(
  blocks: readonly { x: number; y: number; lit: number }[],
  me: { x: number; y: number },
  view: { x: number; y: number; w: number; h: number },
  size: { w: number; h: number },
  radius = MINIMAP_RADIUS,
): MinimapModel {
  const home = blockAt(me.x, me.y);
  const spanX = (2 * radius + 1) * BLOCK_STRIDE.x;
  const spanY = (2 * radius + 1) * BLOCK_STRIDE.y;
  const k = Math.min(size.w / spanX, size.h / spanY);
  // 中心：玩家所在街块的中点
  const cx = home.x * BLOCK_STRIDE.x + BLOCK_TILES.w / 2;
  const cy = home.y * BLOCK_STRIDE.y + BLOCK_TILES.h / 2;
  const toX = (tx: number) => size.w / 2 + (tx - cx) * k;
  const toY = (ty: number) => size.h / 2 + (ty - cy) * k;
  const lit = new Map<string, number>();
  for (const b of blocks) lit.set(`${b.x},${b.y}`, b.lit);
  const cells: MinimapCell[] = [];
  for (let by = home.y - radius - 1; by <= home.y + radius + 1; by++) {
    for (let bx = home.x - radius - 1; bx <= home.x + radius + 1; bx++) {
      const x = toX(bx * BLOCK_STRIDE.x);
      const y = toY(by * BLOCK_STRIDE.y);
      const w = BLOCK_TILES.w * k;
      const hh = BLOCK_TILES.h * k;
      if (x + w < 0 || y + hh < 0 || x > size.w || y > size.h) continue;
      const key = `${bx},${by}`;
      const n = lit.get(key);
      cells.push({ bx, by, x, y, w, h: hh, light: blockLight(n ?? 0), occupied: n !== undefined, plaza: bx === PLAZA.x && by === PLAZA.y });
    }
  }
  return { cells, me: { x: toX(me.x), y: toY(me.y) }, view: { x: toX(view.x), y: toY(view.y), w: view.w * k, h: view.h * k }, k, cx, cy };
}

/** 小地图上某个点对应的世界 tile。 */
export function minimapToTile(m: Pick<MinimapModel, 'k' | 'cx' | 'cy'>, size: { w: number; h: number }, px: number, py: number): { x: number; y: number } {
  return { x: m.cx + (px - size.w / 2) / m.k, y: m.cy + (py - size.h / 2) / m.k };
}

// ====================================================================== DOM

export class Minimap {
  readonly el: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private model: MinimapModel | null = null;
  private size = { w: 176, h: 116 };
  private sig = '';

  constructor(onPick: (tile: { x: number; y: number }) => void) {
    this.canvas = h('canvas', { class: 'ui-city-minimap__canvas', attrs: { 'aria-hidden': 'true' } });
    this.ctx = this.canvas.getContext('2d')!;
    this.el = h(
      'nav',
      { class: 'ui-city-minimap', attrs: { 'aria-label': tr('Minimapa: clique para levar a câmera até lá') }, title: tr('Minimapa: clique para levar a câmera até lá') },
      this.canvas,
    );
    this.canvas.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!this.model) return;
      const r = this.canvas.getBoundingClientRect();
      onPick(minimapToTile(this.model, this.size, e.clientX - r.left, e.clientY - r.top));
    });
  }

  /** 有变化时重绘（玩家行走、相机移动、服务器发送新的小地图）。 */
  draw(blocks: readonly { x: number; y: number; lit: number }[], version: number, me: { x: number; y: number }, view: { x: number; y: number; w: number; h: number }): void {
    const cw = this.canvas.clientWidth || this.size.w;
    const ch = this.canvas.clientHeight || this.size.h;
    const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
    const sig = `${version}|${Math.round(me.x * 2)}|${Math.round(me.y * 2)}|${Math.round(view.x)}|${Math.round(view.y)}|${Math.round(view.w)}|${cw}|${ch}|${dpr}`;
    if (sig === this.sig) return;
    this.sig = sig;
    this.size = { w: cw, h: ch };
    if (this.canvas.width !== Math.round(cw * dpr) || this.canvas.height !== Math.round(ch * dpr)) {
      this.canvas.width = Math.round(cw * dpr);
      this.canvas.height = Math.round(ch * dpr);
    }
    const m = (this.model = minimapModel(blocks, me, view, this.size));
    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);
    // 街道（背景）和街块
    ctx.fillStyle = '#2a2f3a';
    ctx.fillRect(0, 0, cw, ch);
    for (const c of m.cells) {
      const x = Math.round(c.x);
      const y = Math.round(c.y);
      const w = Math.max(2, Math.round(c.w));
      const hh = Math.max(2, Math.round(c.h));
      if (c.plaza) ctx.fillStyle = '#b9b2a4';
      else if (c.light > 0) ctx.fillStyle = `rgba(255,206,110,${(0.25 + c.light * 0.75).toFixed(3)})`;
      else ctx.fillStyle = c.occupied ? '#55607a' : '#3a5a45';
      ctx.fillRect(x, y, w, hh);
      if (c.light > 0) {
        ctx.fillStyle = `rgba(255,240,200,${(c.light * 0.5).toFixed(3)})`;
        ctx.fillRect(x + 1, y + 1, Math.max(1, w - 2), 1);
      }
      if (c.plaza) {
        ctx.fillStyle = '#5ea8d6';
        ctx.fillRect(Math.round(x + w / 2 - 1), Math.round(y + hh / 2 - 1), 2, 2);
      }
    }
    // 相机的矩形
    ctx.strokeStyle = 'rgba(232,236,245,0.75)';
    ctx.lineWidth = 1;
    ctx.strokeRect(Math.round(m.view.x) + 0.5, Math.round(m.view.y) + 0.5, Math.max(2, Math.round(m.view.w)), Math.max(2, Math.round(m.view.h)));
    // 我（本人位置）
    ctx.fillStyle = '#12151d';
    ctx.fillRect(Math.round(m.me.x) - 3, Math.round(m.me.y) - 3, 6, 6);
    ctx.fillStyle = '#7cc8ff';
    ctx.fillRect(Math.round(m.me.x) - 2, Math.round(m.me.y) - 2, 4, 4);
  }
}

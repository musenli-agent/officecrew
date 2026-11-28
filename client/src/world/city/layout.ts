// OfficeCrew World 的城市：把 shared/world/city.ts 的几何转成场景所需的形式（纯函数，不依赖 DOM）。
//
// - 街块单元格：街块、周围的人行道以及东侧和南侧的街道（51 × 33 tile，即
//   两个街块之间的距离）。所有单元格都一样（广场除外）；一个单元格的地面只绘制一次并
//   重复使用（在 scene.ts 中渲染）。
// - 在原点有偏移的 tile 窗口上的 A* 可行走网格（城市会延伸到负数）。
// - 由街块和地块种子决定的确定性装饰：人行道上的灯杆和树、长椅、空地块中的
//   花园、楼宇的后院以及广场（喷泉、长椅、图腾柱）。
//
// 单位：协议位置中的 TILES（x 向东，y 向南；点是脚下位置）；世界 px = tiles × TILE。
import { TILE } from '../../art/api';
import { hash32, mulberry32 } from '../../../../shared/hash';
import {
  BLOCK,
  BLOCK_STRIDE,
  BLOCK_TILES,
  DOOR,
  FOUNTAIN,
  LOT,
  SIDEWALK,
  SPAWN,
  STREET,
  blockAt,
  blockOrigin,
  isPlaza,
  isWalkable,
  lotDoor,
  lotOrigin,
  type CityPoint,
} from '../../../../shared/world/city';
import { BLOCKED, FREE, WalkGrid } from '../path/grid';

export { TILE };

/** 以 tile 为单位的矩形。 */
export interface TileRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 相对于街块原点的街块单元格（tile）：从西/北人行道开始，包含东/南侧的街道。 */
export const CELL: TileRect = { x: -SIDEWALK, y: -SIDEWALK, w: BLOCK_STRIDE.x, h: BLOCK_STRIDE.y };

/** 地块内楼宇的宽度（tile）：两侧各留 1 tile（带绿篱的小巷）。 */
export const BUILDING_TILES = LOT.w - 2;

export const lotKey = (lot: CityPoint): string => `${lot.x},${lot.y}`;
export const blockKey = (b: CityPoint): string => `${b.x},${b.y}`;

/** 街块的视觉种子（灯杆、树、长椅）。 */
export function blockSeed(b: CityPoint): number {
  return hash32(`quarteirao:${b.x},${b.y}`);
}

/** 地块的视觉种子（外立面、花园）。对任何位于该地块的人都相同。 */
export function lotSeed(lot: CityPoint): number {
  return hash32(`lote:${lot.x},${lot.y}`);
}

/** 该地块是否属于街块的上排（门朝北）？ */
export function isNorthRow(lot: CityPoint): boolean {
  return lot.y - BLOCK.h * Math.floor(lot.y / BLOCK.h) === 0;
}

/** 一个街块的 6 个地块，按行顺序（广场为空）。 */
export function lotsOfBlock(b: CityPoint): CityPoint[] {
  if (isPlaza(b)) return [];
  const out: CityPoint[] = [];
  for (let j = 0; j < BLOCK.h; j++) for (let i = 0; i < BLOCK.w; i++) out.push({ x: b.x * BLOCK.w + i, y: b.y * BLOCK.h + j });
  return out;
}

/** 单元格的矩形（px）。 */
export function cellPx(b: CityPoint): { x: number; y: number; w: number; h: number } {
  const o = blockOrigin(b);
  return { x: (o.x + CELL.x) * TILE, y: (o.y + CELL.y) * TILE, w: CELL.w * TILE, h: CELL.h * TILE };
}

/** 其单元格与矩形（px）相交的街块，外加一个边距（px）以容纳高于基座的部分。 */
export function blockRange(view: { x0: number; y0: number; x1: number; y1: number }, margin = 4 * TILE): { bx0: number; by0: number; bx1: number; by1: number } {
  const sw = BLOCK_STRIDE.x * TILE;
  const sh = BLOCK_STRIDE.y * TILE;
  const ox = CELL.x * TILE;
  const oy = CELL.y * TILE;
  return {
    bx0: Math.floor((view.x0 - margin - ox) / sw),
    by0: Math.floor((view.y0 - margin - oy) / sh),
    bx1: Math.floor((view.x1 + margin - ox) / sw),
    by1: Math.floor((view.y1 + margin - oy) / sh),
  };
}

// ------------------------------------------------------------------ 单元格表面（地面）

export interface Crosswalk {
  /** 相对于单元格的 tile 矩形；`across` = 穿过方向（'ns' 表示横穿东西向街道）。 */
  rect: TileRect;
  across: 'ns' | 'we';
}

export interface CellSurfaces {
  /** 人行道环（外矩形及其内部的街块），相对于单元格。 */
  sidewalkOuter: TileRect;
  block: TileRect;
  /** 车道：纵向（东）、横向（南）和路口。 */
  streets: TileRect[];
  intersection: TileRect;
  crosswalks: Crosswalk[];
  /** 中间虚线：tile 中的线段 [x0, y0, x1, y1]（相对于单元格）。 */
  laneMarks: [number, number, number, number][];
  /** 相对于单元格的地块（按行顺序）。 */
  lots: TileRect[];
}

/** 每个单元格中的内容，以相对于单元格西北角的 tile 表示（全都一样）。 */
export function cellSurfaces(): CellSurfaces {
  const S = SIDEWALK;
  const bw = BLOCK_TILES.w;
  const bh = BLOCK_TILES.h;
  const ow = bw + 2 * S;
  const oh = bh + 2 * S;
  const lots: TileRect[] = [];
  for (let j = 0; j < BLOCK.h; j++) for (let i = 0; i < BLOCK.w; i++) lots.push({ x: S + i * LOT.w, y: S + j * LOT.h, w: LOT.w, h: LOT.h });
  const mid = STREET / 2;
  return {
    sidewalkOuter: { x: 0, y: 0, w: ow, h: oh },
    block: { x: S, y: S, w: bw, h: bh },
    streets: [
      { x: ow, y: 0, w: STREET, h: oh },
      { x: 0, y: oh, w: ow, h: STREET },
    ],
    intersection: { x: ow, y: oh, w: STREET, h: STREET },
    crosswalks: [
      // 横穿下方街道（东西向），在街块的两个转角处
      { rect: { x: 0, y: oh, w: S, h: STREET }, across: 'ns' },
      { rect: { x: ow - S, y: oh, w: S, h: STREET }, across: 'ns' },
      // 横穿右侧街道（南北向）
      { rect: { x: ow, y: 0, w: STREET, h: S }, across: 'we' },
      { rect: { x: ow, y: oh - S, w: STREET, h: S }, across: 'we' },
    ],
    laneMarks: [
      [S + 1, oh + mid, ow - S - 1, oh + mid],
      [ow + mid, S + 1, ow + mid, oh - S - 1],
    ],
    lots,
  };
}

// ------------------------------------------------------------------ 可行走网格（A*）

/** tile 窗口的可行走网格：局部 `grid`，(ox, oy) = 单元格的 (0, 0) 处 tile。 */
export interface WalkWindow {
  grid: WalkGrid;
  ox: number;
  oy: number;
}

/** 所有地块都阻挡（有楼宇或没有），与服务器一致。 */
const anyLot = (): boolean => true;

/** 窗口的网格（tile，整数）：city.ts 的 `isWalkable` 说可以踩的地方为可通行。 */
export function buildWalkGrid(rect: TileRect): WalkWindow {
  const x0 = Math.floor(rect.x);
  const y0 = Math.floor(rect.y);
  const w = Math.max(1, Math.ceil(rect.w));
  const h = Math.max(1, Math.ceil(rect.h));
  const grid = new WalkGrid(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) grid.cells[y * w + x] = isWalkable(x0 + x + 0.5, y0 + y + 0.5, anyLot) ? FREE : BLOCKED;
  return { grid, ox: x0, oy: y0 };
}

/** 覆盖从 `a` 到 `b`（tile）的网格窗口并留出余量：两侧各一个街块。 */
export function walkRectFor(a: CityPoint, b: CityPoint, margin = Math.max(BLOCK_STRIDE.x, BLOCK_STRIDE.y)): TileRect {
  const x0 = Math.floor(Math.min(a.x, b.x)) - margin;
  const y0 = Math.floor(Math.min(a.y, b.y)) - margin;
  const x1 = Math.ceil(Math.max(a.x, b.x)) + margin;
  const y1 = Math.ceil(Math.max(a.y, b.y)) + margin;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** 距离 (x, y)（tile）最近的可行走 tile，以环形搜索直到 `maxR`。 */
export function nearestWalkableTile(x: number, y: number, maxR = 16): CityPoint | null {
  const tx = Math.floor(x);
  const ty = Math.floor(y);
  if (isWalkable(tx + 0.5, ty + 0.5, anyLot)) return { x: tx, y: ty };
  for (let r = 1; r <= maxR; r++) {
    let best: CityPoint | null = null;
    let bestD = Infinity;
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        if (!isWalkable(tx + dx + 0.5, ty + dy + 0.5, anyLot)) continue;
        const d = (tx + dx + 0.5 - x) ** 2 + (ty + dy + 0.5 - y) ** 2;
        if (d < bestD) {
          bestD = d;
          best = { x: tx + dx, y: ty + dy };
        }
      }
    }
    if (best) return best;
  }
  return null;
}

/** (x, y) tile 处能否踩踏？（与服务器相同的判断）。 */
export function walkable(x: number, y: number): boolean {
  return isWalkable(x, y, anyLot);
}

// ------------------------------------------------------------------ 门

export interface DoorInfo {
  lot: CityPoint;
  side: 'n' | 's';
  /** 门前人行道上的点（tile）。 */
  front: CityPoint;
}

/** 距离 (x, y) 至多 `maxDist` tile 的最近的门，位于 `has` 接受的地块中（例如只含带楼宇的）。 */
export function nearestDoor(x: number, y: number, has: (lot: CityPoint) => boolean, maxDist = 1.6): DoorInfo | null {
  const { x: bx, y: by } = blockAt(x, y);
  let best: DoorInfo | null = null;
  let bestD = maxDist * maxDist;
  for (let j = by - 1; j <= by + 1; j++) {
    for (let i = bx - 1; i <= bx + 1; i++) {
      for (const lot of lotsOfBlock({ x: i, y: j })) {
        const d = lotDoor(lot);
        const dd = (d.front.x - x) ** 2 + (d.front.y - y) ** 2;
        if (dd <= bestD && has(lot)) {
          bestD = dd;
          best = { lot, side: d.side, front: d.front };
        }
      }
    }
  }
  return best;
}

// ------------------------------------------------------------------ 装饰

export type DecorKind = 'tree' | 'pine' | 'bush' | 'flowers' | 'lamp' | 'bench' | 'rock' | 'hedge' | 'parasol' | 'totem' | 'fountain' | 'planter';

export interface Decor {
  kind: DecorKind;
  /** 世界 px：底部中心点（基座）；决定深度排序。 */
  x: number;
  y: number;
  seed: number;
  /** 长椅：坐的位置（tile，脚下点）和朝向。 */
  seat?: { x: number; y: number; dir: 'down' | 'up' | 'left' | 'right' };
  /** 小细节（缩得很远时消失）。 */
  small?: boolean;
}

/** 门口周围多少 tile 范围内的人行道不种树、不立灯杆。 */
const DOOR_CLEAR = 3;

/** 街块人行道的装饰（灯杆、树坑里的树、长椅），确定性生成。 */
export function sidewalkDecor(b: CityPoint): Decor[] {
  const o = blockOrigin(b);
  const seed = blockSeed(b);
  const rng = mulberry32(seed);
  const out: Decor[] = [];
  const px = (t: number) => t * TILE;
  const flip = seed & 1;
  // 北侧和南侧人行道：地块分界处的灯杆和树（远离门口），位于靠路缘石的一条带上
  const doorsX = [0, 1, 2].map((i) => o.x + i * LOT.w + DOOR.dx + DOOR.w / 2);
  const nearDoor = (x: number) => doorsX.some((d) => Math.abs(x - d) < DOOR_CLEAR);
  for (const side of ['n', 's'] as const) {
    const rowY = side === 'n' ? o.y - SIDEWALK : o.y + BLOCK_TILES.h + SIDEWALK - 1;
    const slots = [0, LOT.w, 2 * LOT.w, 3 * LOT.w];
    slots.forEach((sx, i) => {
      const tx = o.x + sx;
      if (nearDoor(tx)) return;
      const lamp = (i + flip + (side === 's' ? 1 : 0)) % 2 === 0;
      if (lamp) out.push({ kind: 'lamp', x: px(tx) + (sx === 0 ? 6 : sx === 3 * LOT.w ? -6 : 0), y: px(rowY) + 10, seed: seed + i });
      else out.push({ kind: rng() < 0.22 ? 'pine' : 'tree', x: px(tx), y: px(rowY) + 12, seed: Math.floor(rng() * 1e9) });
    });
    // 每侧一张长椅，面向街道（北侧：背对街块）
    if (rng() < 0.7) {
      const lot = Math.floor(rng() * 3);
      const bx = o.x + lot * LOT.w + (rng() < 0.5 ? 2 : LOT.w - 3);
      if (!nearDoor(bx + 1)) {
        const by = rowY;
        out.push({ kind: 'bench', x: px(bx + 1), y: px(by) + 13, seed: seed + 7, seat: { x: bx + 1, y: by + 0.85, dir: 'down' } });
      }
    }
  }
  // 西侧和东侧人行道：中间一根灯杆，转角附近有树
  for (const side of ['w', 'e'] as const) {
    const colX = side === 'w' ? o.x - SIDEWALK : o.x + BLOCK_TILES.w + SIDEWALK - 1;
    const ys = [3, Math.floor(BLOCK_TILES.h / 2), BLOCK_TILES.h - 3];
    ys.forEach((sy, i) => {
      const ty = o.y + sy;
      const cx = px(colX) + 8;
      if (i === 1) out.push({ kind: 'lamp', x: cx, y: px(ty) + 10, seed: seed + 20 + i });
      else if (rng() < 0.85) out.push({ kind: rng() < 0.25 ? 'pine' : 'tree', x: cx, y: px(ty) + 12, seed: Math.floor(rng() * 1e9) });
      else out.push({ kind: 'bush', x: cx, y: px(ty) + 12, seed: Math.floor(rng() * 1e9), small: true });
    });
  }
  return out;
}

/** 空地块花园的变体。 */
export type GardenKind = 'park' | 'pond' | 'orchard' | 'cafe';
export const GARDEN_KINDS: readonly GardenKind[] = ['park', 'pond', 'orchard', 'cafe'];

export function gardenKind(lot: CityPoint): GardenKind {
  return GARDEN_KINDS[lotSeed(lot) % GARDEN_KINDS.length]!;
}

/**
 * 地块的装饰。空地块：花园（树、花坛、长椅、遮阳伞）。有楼宇：街块中部的
 * 后院（楼后的绿篱和灌木），楼宇很高时会被它自己遮住。
 */
export function lotDecor(lot: CityPoint, built: boolean): Decor[] {
  const o = lotOrigin(lot);
  const seed = lotSeed(lot);
  const rng = mulberry32(seed ^ 0x5bd1e995);
  const out: Decor[] = [];
  const X = (t: number) => (o.x + t) * TILE;
  const Y = (t: number) => (o.y + t) * TILE;
  const s = () => Math.floor(rng() * 1e9);
  const north = isNorthRow(lot);
  if (built) {
    // 后院：街块中部一排绿篱，以及一丛灌木或小树
    const hy = north ? Y(LOT.h) - 2 : Y(0) + 12;
    for (let x = 1; x < LOT.w - 1; x += 2) out.push({ kind: 'hedge', x: X(x) + TILE, y: hy, seed: seed + x, small: true });
    const ty = north ? Y(LOT.h - 1.4) : Y(1.6);
    if (rng() < 0.8) out.push({ kind: rng() < 0.3 ? 'pine' : 'tree', x: X(1.2), y: ty, seed: s() });
    if (rng() < 0.8) out.push({ kind: rng() < 0.3 ? 'pine' : 'tree', x: X(LOT.w - 1.2), y: ty, seed: s() });
    return out;
  }
  // 空地块：花园。朝向人行道的绿篱边缘，门口位置留出大门。
  const kind = gardenKind(lot);
  const edgeY = north ? Y(0) + 13 : Y(LOT.h) - 2;
  for (let x = 0; x < LOT.w; x += 2) {
    if (x >= DOOR.dx - 1 && x <= DOOR.dx + 1) continue;
    out.push({ kind: (x / 2) % 3 === 1 ? 'flowers' : 'hedge', x: X(x) + TILE, y: edgeY, seed: seed + x * 3, small: true });
  }
  const cx = LOT.w / 2;
  const cy = LOT.h / 2;
  switch (kind) {
    case 'park':
      out.push({ kind: 'tree', x: X(2.5), y: Y(north ? 4.5 : 3.5), seed: s() });
      out.push({ kind: rng() < 0.5 ? 'pine' : 'tree', x: X(11.5), y: Y(north ? 3.8 : 4.2), seed: s() });
      out.push({ kind: 'tree', x: X(10.5), y: Y(north ? 9.5 : 8.8), seed: s() });
      out.push({ kind: 'bush', x: X(3.5), y: Y(north ? 9.2 : 8.4), seed: s(), small: true });
      out.push({ kind: 'flowers', x: X(cx), y: Y(cy + 0.6), seed: s(), small: true });
      out.push({ kind: 'bench', x: X(cx), y: Y(cy - 1.2), seed: s(), seat: { x: o.x + cx, y: o.y + cy - 1.35, dir: 'down' } });
      break;
    case 'pond':
      out.push({ kind: 'rock', x: X(3.2), y: Y(cy + 2.2), seed: s(), small: true });
      out.push({ kind: 'rock', x: X(10.4), y: Y(cy - 1.8), seed: s(), small: true });
      out.push({ kind: 'tree', x: X(1.8), y: Y(north ? 10.6 : 3.2), seed: s() });
      out.push({ kind: 'pine', x: X(12.2), y: Y(north ? 10.2 : 3.6), seed: s() });
      out.push({ kind: 'bush', x: X(4.6), y: Y(cy - 2.6), seed: s(), small: true });
      out.push({ kind: 'bush', x: X(9.5), y: Y(cy + 2.8), seed: s(), small: true });
      break;
    case 'orchard':
      for (let j = 0; j < 2; j++) for (let i = 0; i < 4; i++) out.push({ kind: 'tree', x: X(2.2 + i * 3.2), y: Y((north ? 4.6 : 3.6) + j * 4.4), seed: s() });
      break;
    case 'cafe':
      out.push({ kind: 'parasol', x: X(4), y: Y(cy + 0.5), seed: s() });
      out.push({ kind: 'parasol', x: X(10), y: Y(cy + 0.5), seed: s() });
      out.push({ kind: 'planter', x: X(cx), y: Y(cy - 2.5), seed: s(), small: true });
      out.push({ kind: 'tree', x: X(1.6), y: Y(north ? 10.4 : 2.6), seed: s() });
      out.push({ kind: 'tree', x: X(12.4), y: Y(north ? 10.4 : 2.6), seed: s() });
      break;
  }
  return out;
}

/** 广场（街块 0,0）：中央的喷泉、面向它的长椅、带树的花坛、灯杆和图腾柱。 */
export function plazaDecor(): Decor[] {
  const o = blockOrigin({ x: 0, y: 0 });
  const X = (t: number) => (o.x + t) * TILE;
  const Y = (t: number) => (o.y + t) * TILE;
  const out: Decor[] = [];
  const f = FOUNTAIN;
  out.push({ kind: 'fountain', x: X(f.x + f.w / 2), y: Y(f.y + f.h), seed: 1 });
  // 喷泉周围的长椅：北侧两张（背朝北，面朝喷泉），南侧两张
  for (const dx of [-5, 5]) {
    out.push({ kind: 'bench', x: X(f.x + f.w / 2 + dx), y: Y(f.y - 1) + 13, seed: 3 + dx, seat: { x: o.x + f.x + f.w / 2 + dx, y: o.y + f.y - 1 + 0.85, dir: 'down' } });
    out.push({ kind: 'bench', x: X(f.x + f.w / 2 + dx), y: Y(f.y + f.h + 2) + 13, seed: 4 + dx, seat: { x: o.x + f.x + f.w / 2 + dx, y: o.y + f.y + f.h + 2 + 0.85, dir: 'down' } });
  }
  // 四个角的花坛（树和花）以及对角线上的灯杆
  const corners: [number, number][] = [
    [6, 5],
    [BLOCK_TILES.w - 6, 5],
    [6, BLOCK_TILES.h - 4],
    [BLOCK_TILES.w - 6, BLOCK_TILES.h - 4],
  ];
  corners.forEach(([cx, cy], i) => {
    out.push({ kind: i % 2 ? 'pine' : 'tree', x: X(cx - 1.5), y: Y(cy), seed: 100 + i * 7 });
    out.push({ kind: 'tree', x: X(cx + 1.5), y: Y(cy + 0.4), seed: 200 + i * 11 });
    out.push({ kind: 'flowers', x: X(cx), y: Y(cy + 1.6), seed: 300 + i, small: true });
    out.push({ kind: 'bush', x: X(cx - 3), y: Y(cy + 1.4), seed: 400 + i, small: true });
    out.push({ kind: 'bush', x: X(cx + 3), y: Y(cy + 1.2), seed: 500 + i, small: true });
  });
  for (const [lx, ly] of [
    [12, 4],
    [BLOCK_TILES.w - 12, 4],
    [12, BLOCK_TILES.h - 5],
    [BLOCK_TILES.w - 12, BLOCK_TILES.h - 5],
  ] as const) {
    out.push({ kind: 'lamp', x: X(lx) + 8, y: Y(ly) + 10, seed: lx * 3 + ly });
  }
  // 出生点旁的 OfficeCrew 图腾柱
  out.push({ kind: 'totem', x: X(SPAWN.x - 3) + 8, y: Y(SPAWN.y) + 4, seed: 2 });
  out.push({ kind: 'planter', x: X(SPAWN.x + 3) + 8, y: Y(SPAWN.y) + 6, seed: 9, small: true });
  return out;
}

/** 街块的固定装饰：人行道，若为广场则是广场本身。 */
export function blockDecor(b: CityPoint): Decor[] {
  const out = sidewalkDecor(b);
  if (isPlaza(b)) out.push(...plazaDecor());
  return out;
}

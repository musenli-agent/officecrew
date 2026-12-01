// 基于缓冲区的精灵（纯函数）与以家具占地范围为原点的绘制画布。
import { TILE, type Rect, type SpriteRectName } from '../api';
import { PixelBuf } from './pixbuf';

export type Rects = Partial<Record<SpriteRectName, Rect>>;

/** 与 Sprite 等价的纯实现：缓冲区 + 锚点 + 动态区域。 */
export interface BufSprite {
  buf: PixelBuf;
  ax: number;
  ay: number;
  rects?: Rects;
}

export interface BufFurniture {
  base: BufSprite;
  front?: BufSprite;
}

/**
  * 地面家具的画布：绘制使用占地范围坐标——(0, 0) 是占地范围的
  * 左上角，(w*TILE, h*TILE) 是右下角。锚点是底部中心。
  */
export function floorSheet(wTiles: number, hTiles: number, up: number, side = 4, down = 3): BufSprite {
  const buf = new PixelBuf(wTiles * TILE + side * 2, up + hTiles * TILE + down);
  buf.ox = side;
  buf.oy = up;
  return { buf, ax: side + (wTiles * TILE) / 2, ay: up + hTiles * TILE };
}

/**
  * 墙面物品的画布：x = 0 是墙面段的左边缘，y = 0 是踢脚线
  * 所在行（墙面从 y = -2*TILE 到 0）。锚点是该段的底部中心。
  */
export function wallSheet(wTiles: number, side = 2): BufSprite {
  const up = TILE * 2 + 4;
  const buf = new PixelBuf(wTiles * TILE + side * 2, up + 2);
  buf.ox = side;
  buf.oy = up;
  return { buf, ax: side + (wTiles * TILE) / 2, ay: up };
}

/** 把绘制坐标（含原点）中的矩形转换为精灵 px。 */
export function rectAt(s: BufSprite, x: number, y: number, w: number, h: number): Rect {
  return { x: x + s.buf.ox, y: y + s.buf.oy, w, h };
}

/** 将精灵裁剪到可见内容，保留锚点和区域。 */
export function trim(s: BufSprite): BufSprite {
  const b = s.buf.bounds();
  if (!b) return s;
  const buf = s.buf.crop(b.x, b.y, b.w, b.h);
  let rects: Rects | undefined;
  if (s.rects) {
    rects = {};
    for (const [k, r] of Object.entries(s.rects) as [SpriteRectName, Rect][]) {
      rects[k] = { x: r.x - b.x, y: r.y - b.y, w: r.w, h: r.h };
    }
  }
  return { buf, ax: s.ax - b.x, ay: s.ay - b.y, rects };
}

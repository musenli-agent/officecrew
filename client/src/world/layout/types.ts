// 办公室布局的类型。布局模块是纯函数（无 DOM）：生成描述，
// render 将其转为像素，模拟用它来规划路径和兴趣点。
import type { Dir, FloorKind, FurnitureKind, WallStyle } from '../../art/api';

export type AreaKind = 'reception' | 'restroom' | 'cafe' | 'lounge' | 'room' | 'corridor';

/** tile 单位的矩形（世界绝对坐标）。 */
export interface TileRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 已放置的地面家具。 */
export interface FurniturePlacement {
  id: string;
  kind: FurnitureKind;
  variant?: string;
  /** 占地左上角，以绝对 tile 计。 */
  tx: number;
  ty: number;
  /** 绘制的 px 偏移（例如椅子在 2 tile 桌上居中）。不影响占地。 */
  dx?: number;
  dy?: number;
  /** 搭建动画中的相对顺序（0..1）。 */
  order: number;
  /** 桌子：座位编号（屏幕跟随坐在那里的人的活动）。 */
  seat?: string;
}

/** 安装在墙上的物品。`cx` = 世界坐标 px 的中心；`baseY` = 墙裙线（px）。 */
export interface WallItemPlacement {
  id: string;
  kind: FurnitureKind;
  variant?: string;
  cx: number;
  baseY: number;
  /** 'face' = 北墙墙面；'south' = 南墙矮墙之上。 */
  on: 'face' | 'south';
  order: number;
}

export interface Doorway {
  x: number;
  w: number;
}

/** 世界坐标 px 的墙段。 */
export type WallSegment =
  | { kind: 'face'; x: number; y: number; w: number; style: WallStyle; doorways?: Doorway[] }
  | { kind: 'south'; x: number; y: number; w: number; style: WallStyle; doorways?: Doorway[] }
  | { kind: 'cap'; x: number; y: number; w: number; h: number; style: WallStyle };

export interface FloorPatch {
  kind: FloorKind;
  /** 世界坐标 px */
  x: number;
  y: number;
  w: number;
  h: number;
  seed: number;
  tint?: string;
  tint2?: string;
}

export interface RugPatch {
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
  seed: number;
}

export type SpotKind =
  | 'desk' // 工作位（桌子 + 椅子）
  | 'stool' // 会议桌的高脚凳
  | 'nook' // 项目室内的扶手椅/豆袋（额外工作位，配笔记本）
  | 'stand' // 室内站立点（无桌工作）
  | 'switch' // 电灯开关
  | 'whiteboard'
  | 'coffee'
  | 'water'
  | 'snack'
  | 'fridge'
  | 'cafe_seat'
  | 'sofa'
  | 'armchair'
  | 'beanbag'
  | 'bench'
  | 'pingpong'
  | 'arcade'
  | 'shelf'
  | 'window'
  | 'stall'
  | 'sink'
  | 'elevator'
  | 'talk'
  | 'watch'; // 助威人群的站立点（观看比赛）

/**
 * 兴趣点。角色先走到可通行的接近 tile (tx, ty)，
 * 然后"落位"到最终位置 (x, y)（px），面向 `dir`。
 */
export interface SpotDef {
  id: string;
  kind: SpotKind;
  areaId: string;
  tx: number;
  ty: number;
  x: number;
  y: number;
  dir: Dir;
  seated?: boolean;
  /** 关联的家具（椅子、机器、隔间……）。 */
  furnitureId?: string;
  /** 占用时使用的深度排序（座位：紧在家具之后）。 */
  sortY?: number;
  /** 成对的 spot（乒乓球、交谈）共享同一个组。 */
  group?: string;
  /** 屏幕跟随坐在此地之人的桌子。 */
  deskId?: string;
  /** 偏好顺序（桌子）。 */
  rank?: number;
  /** 办公岛的一侧：'S' = 背对（屏幕可见），'N' = 正对（desk_back）。 */
  side?: 'S' | 'N';
}

export interface AreaLayout {
  id: string;
  kind: AreaKind;
  /** 区域的绝对 tile 矩形。 */
  rect: TileRect;
  floors: FloorPatch[];
  rugs: RugPatch[];
  walls: WallSegment[];
  wallItems: WallItemPlacement[];
  furniture: FurniturePlacement[];
  spots: SpotDef[];
  /** 可通行 tile（绝对坐标），家具阻塞格之外的区域。 */
  walkable: TileRect[];
  /** 显式阻塞的 tile（画成地板的隔断等）。 */
  blocked?: TileRect[];
  /** 门的 tile（绝对坐标）。 */
  door?: TileRect;
  /** 项目室：其所在的走廊侧。 */
  side?: 'north' | 'south';
  /** 轻微叠加在地板上的色调（hex 颜色），让每个房间有自己的辨识度。 */
  floorTint?: string;
  /** 熄灯时变暗的矩形（px）。 */
  shade?: { x: number; y: number; w: number; h: number };
  /** 名称名牌的矩形（px）。 */
  signId?: string;
}

/** 外部装饰元素（树、灌木、路灯……）由世界自行绘制。 */
export interface ExteriorProp {
  kind: 'tree' | 'pine' | 'bush' | 'flowers' | 'lamp' | 'bench' | 'rock' | 'hedge' | 'parasol' | 'totem' | 'paving';
  /** 世界坐标 px：下方中心点（基座）。 */
  x: number;
  y: number;
  seed: number;
  /** 所属的槽位（该处有房间时消失）。 */
  slot?: number;
  /** 相反：只在该槽位有房间时出现（例如封闭花园小径的绿篱）。 */
  whenRoom?: number;
}

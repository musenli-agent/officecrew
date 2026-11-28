// 世界的尺寸和节奏。除另有说明外，全部以 tile 为单位（TILE px）。
import { TILE } from '../art/api';

export { TILE };

/** 楼宇一列的宽度（北侧一间房 + 南侧一间房）。 */
export const COL_W = 16;
/** 房间高度：北墙立面 2 行 + 地面 9 行 + 南墙 1 行。 */
export const ROOM_H = 12;
/** 贯穿楼宇东西向的走廊高度。 */
export const CORRIDOR_H = 5;
/** 核心区的列（前台/卫生间和茶水间/休息区）。 */
export const CORE_COLS = 2;

export const NORTH_Y = 0;
export const CORRIDOR_Y = ROOM_H;
export const SOUTH_Y = ROOM_H + CORRIDOR_H;
export const BUILDING_H = ROOM_H * 2 + CORRIDOR_H;

/** 房间 2 tile 宽的门的第一列（局部）。 */
export const DOOR_X = 7;
export const DOOR_W = 2;

/** 楼宇周围室外区域的边距（tile）。 */
export const EXT_WEST = 20;
export const EXT_EAST = 20;
export const EXT_NORTH = 16;
export const EXT_SOUTH = 24;

/** 速度，单位：世界 px / 秒。 */
export const WALK_SPEED = 3.2 * TILE;
export const RUN_SPEED = 6 * TILE;

/** 角色所站 tile 内脚部的偏移。 */
export const FOOT_DX = TILE / 2;
export const FOOT_DY = 11;

/** 允许的缩放（每个世界像素对应的 CSS 像素）。 */
export const ZOOM_MIN = 1;
export const ZOOM_MAX = 6;

/** 房间动画的持续时间（ms）。 */
export const BUILD_MS = 2600;
export const DISMANTLE_MS = 2200;
export const DISMANTLE_DELAY_MS = 1500;
/** 最后一个房间之前的空位要等这么久，最远的房间才会搬过去。 */
export const COMPACT_DELAY_MS = 1200;
/** 对从快照中消失的 agent 的防抖。 */
export const MISSING_DEBOUNCE_MS = 3000;

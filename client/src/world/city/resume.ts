// 在同一页面回到城市（办公室 → 世界）：玩家回到他原本所在的准确位置。世界服务器
// 按账号保存最后的位置（在 `view.off` 或断开时）并发送与之一致的初始 `pos`；场景在
// 隐藏时保存相机、缩放以及我的角色所在的位置，重新打开时用到达的 `pos` 决定：
//   * 同一位置：什么都不变（角色和相机都不变；旧的城市画面留在屏幕上直到新快照到达）；
//   * 另一位置：角色和相机直接到那里，不为“传送”做动画，缩放保持不变；
//   * 没有保存内容（第一次，或在出生前就关闭）：使用通常的出生点。

/** 隐藏时城市的状态：相机（世界 px）、缩放、是否跟随角色以及角色所在的位置（tile）。 */
export interface CityResume {
  camX: number;
  camY: number;
  zoom: number;
  following: boolean;
  me: { x: number; y: number } | null;
}

/** 服务器 `pos` 算作“同一位置”的范围（tile）：位置向上取整，最后一步可能缺失。 */
export const RESUME_SAME_TILES = 0.6;

export type ResumePlacement = 'keep' | 'snap' | 'fresh';

/** 重新打开场景时如何处理初始 `pos`（见文件开头）。 */
export function resumePlacement(resume: CityResume | null, pos: { x: number; y: number } | null): ResumePlacement {
  if (!resume?.me || !pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) return 'fresh';
  return Math.hypot(pos.x - resume.me.x, pos.y - resume.me.y) <= RESUME_SAME_TILES ? 'keep' : 'snap';
}

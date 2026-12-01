// 人物动作队列中的步骤。在规划时创建（绝不在每帧创建）。
import type { Dir, HeldItem, IconName, Pose } from '../../art/api';
import type { Gathering } from '../social/gathering';

export type Step =
  /** 走（或跑）到 tile (tx, ty)；然后可选地走到精确位置 (fx, fy)，并朝向 `dir`。 */
  | { t: 'go'; tx: number; ty: number; run?: boolean; fx?: number; fy?: number; dir?: Dir; held?: HeldItem; path?: number[]; i?: number; fine?: boolean }
  /** 坐进 spot（座位或使用点）。要求位于接近用的 tile 上。 */
  | { t: 'enter'; spot: string }
  /** 从当前 spot 回到接近用的 tile（起身）。 */
  | { t: 'exit' }
  /** 保持某个姿势一段时间。 */
  | { t: 'act'; pose: Pose; ms: number; held?: HeldItem; dir?: Dir; icon?: IconName; machine?: string; seated?: boolean }
  /** 保持某个姿势等待一个条件（或等到超时）。 */
  | { t: 'until'; cond: () => boolean; minMs: number; maxMs: number; pose?: Pose; held?: HeldItem; dir?: Dir }
  /** 在电梯内出现并走到门前的 tile。 */
  | { t: 'elevOut'; elev: number; phase: number }
  /** 进入电梯并消失。 */
  | { t: 'elevIn'; elev: number; phase: number }
  /** 使用卫生间隔间：进入、消失、关门；之后出来。 */
  | { t: 'stall'; spot: string; ms: number; phase: number }
  /** 在开关处开/关房间灯（需要站在开关的 spot 上）。 */
  | { t: 'switch'; room: string; on: boolean; phase: number; onlyIfLast?: boolean }
  /** 参加一个小圈子（电视、游戏、闲聊……）直到结束；姿势由导演给出（social/social.ts）。 */
  | { t: 'gather'; g: Gathering }
  /** 立即产生副作用。 */
  | { t: 'do'; fn: () => void }
  /** 把人物从世界中移除。 */
  | { t: 'remove' };

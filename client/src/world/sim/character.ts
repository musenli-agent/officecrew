// 角色状态：位置、姿势、动画、步骤队列和视觉标记。
import type { AgentInfo } from '../../../../shared/types';
import type { Appearance, Dir, HeldItem, IconName, Pose } from '../../art/api';
import { mulberry32 } from '../../../../shared/hash';
import { FOOT_DX, FOOT_DY, TILE } from '../constants';
import type { Mode } from './behavior';
import type { Gathering } from '../social/gathering';
import type { ShellStage } from './shell';
import type { Step } from './steps';

export class Character {
  readonly id: string;
  info: AgentInfo;
  appearance: Appearance;
  readonly rng: () => number;

  // 位置（世界坐标 px；脚底）和逻辑 tile（静止时始终可通行）
  x = 0;
  y = 0;
  tx = 0;
  ty = 0;
  dir: Dir = 'down';
  pose: Pose = 'stand';
  held: HeldItem = 'none';
  seated = false;
  alpha = 1;
  visible = true;
  /** 强制深度（座位）。null = 使用 y。 */
  sortY: number | null = null;
  /** 当前姿势的时间（ms），用于选择动画帧。 */
  animT = 0;

  // 行为
  mode: Mode = 'idle';
  queue: Step[] = [];
  step: Step | null = null;
  stepT = 0;
  stepStarted = false;
  /** 当前（不可中断的）步骤结束时重新规划。 */
  replan = false;
  /** 桌子/高脚凳/工作点的 spot（角色存在期间一直保留）。 */
  homeSpot: string | null = null;
  /** 当前所在 spot（座位/机器），除 home 之外。 */
  atSpot: string | null = null;
  /** 散步期间临时保留的 spots。 */
  tempSpots: string[] = [];
  roomId: string;
  leaving = false;
  gone = false;
  arriving = false;
  missingSince: number | null = null;
  /** 闲人的下一次散步（ms epoch）。 */
  nextOutingAt = 0;
  /** 参与的圈子（或正在前往）。 */
  gathering: Gathering | null = null;
  /** 等待 shell 者：下一次尝试加入圈子的时间（ms epoch；0 = 安排）。 */
  nextSocialAt = 0;
  /** 只在此刻之后绘制（在电梯排队）。 */
  hiddenUntil = 0;
  /** 隐藏中（在隔间或关闭的电梯内）。 */
  inside = false;
  /** 规划器可以再次运行的时间（避免每帧无谓地重新规划）。 */
  thinkAt = 0;
  /** 子代理已把结果交给父代理。 */
  delivered = false;
  /** 隔间使用结束（ms epoch）。 */
  stallUntil = 0;
  /** 入座/离座的起点（短插值）。 */
  enterFrom: { x: number; y: number } | null = null;
  /** 房间满员：站着工作的 tile（无保留座位）。 */
  standTile: { x: number; y: number } | null = null;
  /** 各自的行进步调（±8%），同行者不会走成完美队列。 */
  readonly speedK: number;
  /** 行走时的侧向偏移（px）：同路两人不会重叠。 */
  readonly lane: number;
  /** 当前视觉偏移（px），行走时平滑趋向侧向偏移。 */
  offX = 0;
  offY = 0;

  // 标记
  icon: IconName | null = null;
  iconUntil = 0;
  iconAt = 0;
  bubbleText: string | null = null;
  bubbleIcon = '';
  bubbleAt = 0;
  bubbleUntil = 0;
  /** 对话小气泡（emoji）。 */
  chatEmoji = '';
  chatUntil = 0;
  /** 圈子的简短发言（带文字的小气泡）：邀请、闲聊、助威、下注。 */
  sayText = '';
  sayAt = 0;
  sayUntil = 0;
  lastActivityId: string | null = null;
  activityChangedAt = 0;

  // shell 等待（'shell' 模式；规则见 sim/shell.ts）
  /** 当前等待的开始（epoch ms）：最久的 shell。0 = 未在等待。 */
  shellSince = 0;
  /** 等待多少个 shell（沙漏的 "×N"）。 */
  shellCount = 0;
  shellLabel = '';
  /** 演出阶段（每帧按等待时长重新计算）。 */
  shellStage: ShellStage | null = null;
  /** 进入 'shell' 模式的时刻（世界时钟）：'important' 模式的气泡节奏。 */
  shellEnteredAt = 0;
  /** 缓存的气泡文字：只在显示的时长变化时重建（每帧不产生新字符串）。 */
  shellText = '';
  shellTextKey = -1;
  /**
   * 对 shell 结束（庆祝/沮丧）的反应持续到此瞬间：模式切换不会
   * 中断它（队列回到桌前收尾，规划器再跟随当前状态）。
   */
  reactUntil = 0;
  /** 已处理的最近 'ShellDone' Activity 的 `at`（到达之前的不会庆祝）。 */
  shellDoneAt = 0;
  /** Render：下一颗从桶里蹦出的爆米花（epoch ms）。 */
  popcornAt = 0;

  constructor(info: AgentInfo, appearance: Appearance) {
    this.id = info.id;
    this.info = info;
    this.appearance = appearance;
    this.roomId = info.roomId;
    this.rng = mulberry32((info.seed ^ 0x9e3779b9) >>> 0);
    // 用另一个生成器派生，以免改变行为抽签的顺序
    const r = mulberry32((info.seed ^ 0x51ed27a3) >>> 0);
    this.speedK = 0.92 + r() * 0.16;
    this.lane = Math.round((r() * 2 - 1) * 3.5);
  }

  /** 让视觉偏移趋向侧向偏移（行走时）或中心（静止时）。 */
  updateLane(dt: number): void {
    const walking = this.pose === 'walk' || this.pose === 'run';
    const horiz = this.dir === 'left' || this.dir === 'right';
    const tx = walking && !horiz ? this.lane : 0;
    const ty = walking && horiz ? this.lane * 0.6 : 0;
    const k = Math.min(1, dt * 5);
    this.offX += (tx - this.offX) * k;
    this.offY += (ty - this.offY) * k;
    if (Math.abs(this.offX) < 0.05) this.offX = 0;
    if (Math.abs(this.offY) < 0.05) this.offY = 0;
  }

  /** 把脚放在某个 tile 的标准点。 */
  placeAtTile(tx: number, ty: number): void {
    this.tx = tx;
    this.ty = ty;
    this.x = tx * TILE + FOOT_DX;
    this.y = ty * TILE + FOOT_DY;
  }

  setPose(pose: Pose, held: HeldItem = 'none'): void {
    if (this.pose !== pose) {
      this.pose = pose;
      this.animT = 0;
    }
    this.held = held;
  }

  setIcon(icon: IconName | null, ms: number, now: number): void {
    this.icon = icon;
    this.iconAt = now;
    this.iconUntil = icon ? now + ms : 0;
  }

  showBubble(icon: string, text: string, ms: number, now: number): void {
    this.bubbleIcon = icon;
    this.bubbleText = text;
    this.bubbleAt = now;
    this.bubbleUntil = now + ms;
  }

  depth(): number {
    return this.sortY ?? this.y;
  }
}

/** 一段位移的主导方向。 */
export function dirOf(dx: number, dy: number, fallback: Dir): Dir {
  if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) return fallback;
  if (Math.abs(dx) >= Math.abs(dy)) return dx > 0 ? 'right' : 'left';
  return dy > 0 ? 'down' : 'up';
}

/** A 看向 B 的方向。 */
export function facing(ax: number, ay: number, bx: number, by: number): Dir {
  return dirOf(bx - ax, by - ay, 'down');
}

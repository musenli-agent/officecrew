// 世界中项目房间的状态：生命周期（建造/拆除）和灯光。
import type { RoomInfo } from '../../../../shared/types';
import type { RoomTheme } from '../../art/api';
import { BUILD_MS, DISMANTLE_MS } from '../constants';
import type { AreaLayout } from '../layout/types';
import { lightLevel } from './behavior';

/**
 * - building：建造动画；
 * - ready：房间就绪；
 * - dismantling：拆除动画；
 * - gone：已拆除（将被移除）。
 */
export type RoomPhase = 'building' | 'ready' | 'dismantling' | 'gone';

export class RoomState {
  info: RoomInfo;
  /** 生成主题和布局所用的种子（自创建起固定，即使 info.seed 改变）。 */
  readonly seed: number;
  /** 客户端选定的楼内空位（无空洞；见 Sim.compact）。可能与 info.slot 不同。 */
  slot: number;
  theme: RoomTheme;
  layout: AreaLayout;
  phase: RoomPhase;
  phaseAt: number;
  listed = true;
  unlistedAt = 0;
  lightOn: boolean;
  lightAt = -1e9;
  /** 负责开关灯的人物（到达时开灯 / 离开时关灯）。 */
  switchClaim: string | null = null;
  /** 所有拆除条件都满足的时刻（0 表示尚未满足）。 */
  readyToDismantleAt = 0;
  /** 在场账号（用于铭牌上的小圆点），由世界更新。 */
  accounts: string[] = [];
  /** 看板上的条目。 */
  board: { status: 'pending' | 'in_progress' | 'completed' }[] = [];
  /** 静态缓存发生变化（名称、主题）时递增。 */
  version = 0;
  /**
   * 已搬走房间的旧地址：只在原住客离开、关灯并
   * 被拆除前留在原地。没人属于它，也不出现在快照里。
   */
  ghost = false;

  constructor(info: RoomInfo, theme: RoomTheme, layout: AreaLayout, phase: RoomPhase, now: number, lit: boolean, slot: number) {
    this.info = info;
    this.seed = info.seed;
    this.slot = slot;
    this.theme = theme;
    this.layout = layout;
    this.phase = phase;
    this.phaseAt = now;
    this.lightOn = lit;
    if (lit) this.lightAt = now - 10_000;
  }

  get id(): string {
    return this.info.id;
  }

  /** 当前阶段动画的进度（0..1）。 */
  progress(now: number): number {
    if (this.phase === 'building') return Math.min(1, (now - this.phaseAt) / BUILD_MS);
    if (this.phase === 'dismantling') return Math.min(1, (now - this.phaseAt) / DISMANTLE_MS);
    if (this.phase === 'ready') return 1;
    return 0;
  }

  /** 占用网格（可行走区域）并被绘制。 */
  get present(): boolean {
    return this.phase === 'building' || this.phase === 'ready' || this.phase === 'dismantling';
  }

  setPhase(phase: RoomPhase, now: number): void {
    this.phase = phase;
    this.phaseAt = now;
  }

  /** 将进行中的拆除回退为建造，从视觉等效的点继续。 */
  rebuild(now: number): void {
    if (this.phase === 'dismantling') {
      const p = this.progress(now);
      this.phase = 'building';
      this.phaseAt = now - (1 - p) * BUILD_MS;
    } else if (this.phase === 'gone') {
      this.setPhase('building', now);
    }
  }

  setLight(on: boolean, now: number): void {
    if (this.lightOn === on) return;
    this.lightOn = on;
    this.lightAt = now;
  }

  light(now: number): number {
    return lightLevel(this.lightOn, now - this.lightAt);
  }
}

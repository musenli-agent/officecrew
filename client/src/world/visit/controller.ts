// Visita 场景的核心，无 DOM（可测试）：从世界下来的楼宇内部变成 `Sim` 的办公室
// （shared/world/office-from-world.ts），每个 `building.patch` 立即应用，并核对楼宇的 `rev`
// （跳跃时：↑ `resync {building}`，最多每 5 秒一次）。这里发出的命令只有 `leave` 和
// `resync {building}`，通过 Mundo 场景的 stream（POST /api/world/cmd）：不发 `move`（里面的位置不会传到
// 世界服务器），也不发 `view`（查看者会理解为"回到城市"）。
import type { WorldSceneCommand, WorldSceneInside } from '../../../../shared/world/api';
import { applyBuildingPatch, checkBuildingRev, officeFromBuilding } from '../../../../shared/world/office-from-world';
import type { BuildingPatchMessage, WorldBuildingDetail } from '../../../../shared/world/protocol';
import type { OfficeSnapshot } from '../../../../shared/types';
import type { VisitLight } from '../sim/sim';
import { visitLightOf } from './model';

/** 两次 `resync {building}` 之间的最小间隔。 */
export const VISIT_RESYNC_GAP_MS = 5_000;

export interface VisitControllerDeps {
  /** 发布访问用的办公室（访问世界的 `store.pushReplay`）。 */
  push(snap: OfficeSnapshot): void;
  /** 通过 Mundo 场景 stream 发送命令（只有 `leave` 和 `resync {building}` 从这里发出）。 */
  send(cmds: WorldSceneCommand[]): void;
  now(): number;
  /** OfficeCrew 版本（写入访问办公室的 `meta.version`）。 */
  version: string;
  /** 室内发生变化（横幅、面板、灯光、主题）。 */
  changed?(): void;
}

export class VisitController {
  readonly id: string;
  rev: number;
  /** 当前室内状态（已应用补丁）。 */
  detail: WorldBuildingDetail;
  snapshot: OfficeSnapshot;
  /** `leave` 已发出：等待 `pos`（回到街上）。 */
  leaving = false;
  private resyncAt = -Infinity;

  constructor(
    inside: WorldSceneInside,
    private readonly deps: VisitControllerDeps,
  ) {
    this.id = inside.id;
    this.rev = inside.rev;
    this.detail = structuredClone(inside.detail);
    this.snapshot = officeFromBuilding(this.detail, deps.now(), { version: deps.version });
    deps.push(this.snapshot);
  }

  /** 楼宇当前的灯光。 */
  get light(): VisitLight {
    return visitLightOf(this.detail.building);
  }

  /**
   * 完整的内饰更新（来自 `resync` 的 `building`、重复的 `enter` 或新 stream 的快照）：
   * 替换全部内容，包括 `rev`，但按补丁方式处理（状态没变的人不动）。
   */
  replace(inside: Pick<WorldSceneInside, 'rev' | 'detail'>): void {
    const d = structuredClone(inside.detail);
    const r = applyBuildingPatch(this.snapshot, { rev: inside.rev, floors: d.floors, building: d.building }, this.deps.now());
    this.rev = inside.rev;
    this.detail = d;
    this.resyncAt = -Infinity;
    this.publish(r.snapshot);
  }

  /** 一条 `building.patch`：应用更新的内容，忽略重复或过期的，并在跳跃时重新请求楼宇。 */
  patch(msg: Pick<BuildingPatchMessage, 'rev' | 'floors' | 'visitors' | 'building'>): 'apply' | 'stale' | 'resync' {
    const what = checkBuildingRev(this.rev, msg.rev);
    if (what === 'stale') return what;
    if (what === 'resync') {
      const now = this.deps.now();
      if (now - this.resyncAt >= VISIT_RESYNC_GAP_MS) {
        this.resyncAt = now;
        this.deps.send([{ t: 'resync', building: this.id }]);
      }
      return what;
    }
    // 当补丁只带楼层时，由当前 `building` 决定智能体是否出现
    const r = applyBuildingPatch(this.snapshot, msg, this.deps.now(), this.detail.building);
    this.rev = msg.rev;
    if (msg.floors) this.detail.floors = structuredClone(msg.floors);
    if (msg.building) this.detail.building = structuredClone(msg.building);
    if (typeof msg.visitors === 'number') this.detail.visitors = msg.visitors;
    this.publish(r.snapshot);
    return what;
  }

  /** 离开楼宇：发一次 `leave`；回到街上由服务器回应的 `pos` 标志。 */
  leave(): boolean {
    if (this.leaving) return false;
    this.leaving = true;
    this.deps.send([{ t: 'leave' }]);
    this.deps.changed?.();
    return true;
  }

  private publish(snap: OfficeSnapshot): void {
    if (snap !== this.snapshot) {
      this.snapshot = snap;
      this.deps.push(snap);
    }
    this.deps.changed?.();
  }
}

// 办公室里的 GitHub，模拟一侧：snapshot 中到达的房间庆祝和警报（RoomInfo.effect），
// 服务器时间转换为浏览器时钟，以及庆祝开始时角色的庆祝动作。绘制（彩带、旋转警灯、
// 地板红色色调、横幅和 "!" 气泡）在 render/github-fx.ts 中。
import type { RoomInfo } from '../../../../shared/types';
import { hash32 } from '../../../../shared/hash';
import { inRect } from '../layout/geometry';
import type { Character } from './character';
import type { Sim } from './sim';

/** 房间中的活动特效，以浏览器时钟计。 */
export interface RoomFx {
  roomId: string;
  kind: 'party' | 'alarm';
  text: string;
  /** 负责的代理（谁打开/合并了；谁看到 CI 失败）。 */
  agentId?: string;
  /** 服务器的 `at`：标识特效（值不同 = 新特效，动画重新开始）。 */
  key: number;
  /** 以浏览器时钟计的开始和结束。 */
  start: number;
  end: number;
  /** 谁已经庆祝过这场庆祝。 */
  cheered: Set<string>;
  /** 由调试（debug.roomEffect）强制：snapshot 不会清除。 */
  sticky?: boolean;
}

/** 高举双臂跳动的时长（'cheer'：2 帧，每帧 260 ms）。 */
export const PARTY_CHEER_MS = 2_600;
/** 入座/离座（与模拟相同）。 */
const SEAT_MS = 180;
/** 每个人开始庆祝的最大延迟（房间不会齐步跳）。 */
const CHEER_STAGGER_MS = 700;
/** 剩余时间少于此时的庆祝不再开始新的庆祝动作。 */
const CHEER_MIN_LEFT_MS = 3_000;

/** 将房间特效与 snapshot 协调起来。纯函数（无 DOM），可测试。 */
export class RoomFxState {
  readonly active = new Map<string, RoomFx>();

  /**
   * 应用 snapshot 的特效。服务器与浏览器的时钟可能不一致：以服务器（`serverTime`）
   * 自己计算已过和剩余的时间为准。
   */
  sync(rooms: readonly RoomInfo[], serverTime: number, now: number): void {
    const seen = new Set<string>();
    for (const r of rooms) {
      const e = r.effect;
      if (!e || e.until <= serverTime) continue;
      seen.add(r.id);
      const end = now + (e.until - serverTime);
      const cur = this.active.get(r.id);
      if (cur && cur.key === e.at && cur.kind === e.kind) {
        cur.end = end;
        cur.text = e.text;
        cur.agentId = e.agentId;
        continue;
      }
      const elapsed = Math.max(0, Math.min(serverTime - e.at, e.until - e.at));
      this.active.set(r.id, { roomId: r.id, kind: e.kind, text: e.text, agentId: e.agentId, key: e.at, start: now - elapsed, end, cheered: new Set() });
    }
    for (const [id, fx] of [...this.active]) if (!seen.has(id) && !fx.sticky) this.active.delete(id);
  }

  /** 房间当前可见的特效，如果有的话。 */
  get(roomId: string, now: number): RoomFx | undefined {
    const fx = this.active.get(roomId);
    return fx && now < fx.end ? fx : undefined;
  }

  /** 谁开启了自己房间的警报（"!" 气泡）：代理 id -> 特效。 */
  alarmOwner(agentId: string, now: number): RoomFx | undefined {
    for (const fx of this.active.values()) if (fx.kind === 'alarm' && fx.agentId === agentId && now < fx.end) return fx;
    return undefined;
  }

  /** 清除已过期的特效，并让房间庆祝进行中的庆祝。 */
  update(sim: Sim, now: number): void {
    for (const [id, fx] of this.active) {
      if (now >= fx.end) {
        this.active.delete(id);
        continue;
      }
      if (fx.kind === 'party' && fx.end - now >= CHEER_MIN_LEFT_MS) celebrate(sim, fx, now);
    }
  }
}

/** 每个角色开始庆祝的确定性延迟。 */
export function cheerDelay(charId: string): number {
  return hash32(charId) % CHEER_STAGGER_MS;
}

/**
 * 庆祝的庆祝：在自家桌前（或座位）且静止者起身，高举双臂跳动；
 * 行走中、在圈子里或忙碌者获得一个 🎉 小气泡。负责人
 * 还会获得星星和彩带。需要你（举手）或正要离开者不参与。
 */
export function celebrate(sim: Sim, fx: RoomFx, now: number): void {
  const room = sim.rooms.get(fx.roomId);
  if (!room || !room.present) return;
  for (const ch of sim.chars.values()) {
    if (fx.cheered.has(ch.id) || !inParty(ch, fx.roomId, room.layout.rect, now)) continue;
    if (now - fx.start < cheerDelay(ch.id)) continue;
    fx.cheered.add(ch.id);
    const mine = ch.id === fx.agentId;
    if (mine) {
      ch.setIcon('star', PARTY_CHEER_MS, now);
      sim.pushEffect({ kind: 'confetti', charId: ch.id, at: now });
    }
    const home = sim.spots.get(ch.homeSpot);
    if (home && ch.atSpot === home.id && !ch.step && !ch.queue.length && !ch.gathering) {
      ch.reactUntil = now + PARTY_CHEER_MS + 2 * SEAT_MS + 200;
      if (home.seated) ch.queue.push({ t: 'exit' });
      ch.queue.push({ t: 'act', pose: 'cheer', ms: PARTY_CHEER_MS });
      if (home.seated) ch.queue.push({ t: 'enter', spot: home.id });
    } else if (!mine) {
      ch.chatEmoji = '🎉';
      ch.chatUntil = now + 2_400;
    }
  }
}

/** 能否庆祝这个房间的庆祝：属于该房间（或身在其中）、可见且空闲。 */
function inParty(ch: Character, roomId: string, rect: { x: number; y: number; w: number; h: number }, now: number): boolean {
  if (ch.gone || ch.leaving || ch.inside || ch.arriving || ch.alpha < 0.5 || now < ch.hiddenUntil) return false;
  if (ch.mode === 'wait' || ch.mode === 'leave' || ch.mode === 'deliver') return false;
  return ch.roomId === roomId || inRect(rect, ch.tx, ch.ty);
}

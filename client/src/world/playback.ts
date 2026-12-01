// 世界中的延时回放：回放时模拟跑在自己的时钟上，由一个适度的
// 动画系数加速（1 小时的录像用 6 秒走完，没法用真实的步进实现），而快照则按录像的时钟
// 送达，要快得多。对于将快照与"现在"比较的阈值
// （闲置 10 分钟后打盹、shell 等待的各个阶段、耗时的前台
// 命令），时间差被保留下来：快照的时间戳会被平移到它被应用那一刻的
// 世界时钟上（rebaseSnapshot）。
import type { OfficeSnapshot } from '../../../shared/types';

/**
 * 某播放速度下的世界动画系数：约为速度的平方根，取值 1 到 16
 * （60 倍 -> 6，180 倍 -> 10，600 倍 -> 16）。再高的话人物就只是在瞬移了。
 */
export function animScale(speed: number): number {
  if (!Number.isFinite(speed) || speed <= 0) return 0;
  return Math.min(16, Math.max(1, Math.round(Math.sqrt(speed) * 0.75)));
}

/**
 * 把世界中要与"现在"比较的快照时间平移到世界时钟上：
 * `statusSince` 和 shell 的开始时间。活动保持不变（世界只比较它们之间的先后）。
 */
export function rebaseSnapshot(snap: OfficeSnapshot, delta: number): OfficeSnapshot {
  if (!delta) return snap;
  return {
    ...snap,
    serverTime: snap.serverTime + delta,
    agents: snap.agents.map((a) => {
      const out = { ...a, statusSince: a.statusSince + delta };
      if (a.shells) out.shells = a.shells.map((j) => ({ ...j, startedAt: j.startedAt + delta }));
      return out;
    }),
  };
}

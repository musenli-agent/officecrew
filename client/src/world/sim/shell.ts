// "等待 shell 结束"——办公室搞笑演出（gag）的纯规则（无 DOM 也可测试）。
//
// 按代理等待的最久 shell 的时长做喜剧式升级：
// - 0–3 分钟  （'popcorn'）：靠着爆米花桶，像看电影一样盯着终端;
// - 3–10 分钟 （'restless'）：爆米花吃完；抱着手臂，偶尔转一下椅子;
// - 10–25 分钟（'cobweb'）：角落结蛛网（20 分钟后变为 2x）并打哈欠；
// - > 25 分钟  （'nap'）：在桌上打瞌睡，身上盖满蛛网。
// 始终：头顶翻转的沙漏、显示器为 'progress'、气泡 "⏳ <标签> · <时间>"。
import type { Activity, AgentStatus, ShellJob } from '../../../../shared/types';
import type { Dir, IconName } from '../../art/api';
import { tr } from '../../../../shared/i18n';

export type ShellStage = 'popcorn' | 'restless' | 'cobweb' | 'nap';

/** shell 结束时服务器记录的 Activity 工具（约定的契约）。 */
export const SHELL_DONE_TOOL = 'ShellDone';

/** 升级的阈值（等待 ms）。 */
export const SHELL_RESTLESS_MS = 3 * 60_000;
export const SHELL_COBWEB_MS = 10 * 60_000;
export const SHELL_COBWEB_BIG_MS = 20 * 60_000;
export const SHELL_NAP_MS = 25 * 60_000;

/**
 * 前台（PRIMEIRO plano）命令：超过此时长才变成"等待"。快速命令（ls、git status……）
 * 不会让角色停下打字。
 */
export const FOREGROUND_WAIT_MS = 10_000;

/** 椅子上完整一圈：时长和圈与圈之间的间隔（'restless' 阶段）。 */
export const SPIN_MS = 800;
export const SPIN_GAP_MIN_MS = 15_000;
export const SPIN_GAP_MAX_MS = 25_000;
/** 爆米花刚吃完后立即来第一圈（不等一个完整间隔）。 */
const SPIN_FIRST_MS = 2_500;

/** 哈欠（'cobweb' 阶段）：时长和间隔。 */
export const YAWN_MS = 1_300;
export const YAWN_GAP_MIN_MS = 18_000;
export const YAWN_GAP_MAX_MS = 32_000;
const YAWN_FIRST_MS = 4_000;

/** 小雨云（'storm'）比其他图标稍高：雨滴落到头顶。 */
export const STORM_LIFT = 3;

/** 沙漏每隔这么久翻转一次（在 'hourglass' / 'hourglass_flip' 间切换）。 */
export const HOURGLASS_FLIP_MS = 1_200;

/** 'important' 模式的气泡：进入状态时显示，之后每约 30 秒显示 4 秒。 */
export const SHELL_BUBBLE_ENTER_MS = 6_000;
export const SHELL_BUBBLE_EVERY_MS = 30_000;
export const SHELL_BUBBLE_SHOW_MS = 4_000;
const BUBBLE_FADE_IN_MS = 150;
const BUBBLE_FADE_OUT_MS = 400;

/** 按等待时长（ms）得到的演出阶段。 */
export function shellStage(ageMs: number): ShellStage {
  if (ageMs >= SHELL_NAP_MS) return 'nap';
  if (ageMs >= SHELL_COBWEB_MS) return 'cobweb';
  if (ageMs >= SHELL_RESTLESS_MS) return 'restless';
  return 'popcorn';
}

/** 蛛网的整数缩放：0 = 无蛛网，10 分钟后 1x，20 分钟后 2x。 */
export function cobwebScale(ageMs: number): 0 | 1 | 2 {
  if (ageMs < SHELL_COBWEB_MS) return 0;
  return ageMs >= SHELL_COBWEB_BIG_MS ? 2 : 1;
}

/** 动画沙漏的帧。 */
export function hourglassIcon(now: number): IconName {
  return Math.floor(now / HOURGLASS_FLIP_MS) % 2 ? 'hourglass_flip' : 'hourglass';
}

// ------------------------------------------------------------------ 代理的 shells

/** 计入吗？前台时只计无结果的命令（background === false）。 */
function counts(j: ShellJob, foregroundOnly: boolean): boolean {
  return !foregroundOnly || j.background === false;
}

/** 考虑的最久 shell（不分配内存）。`foregroundOnly`：只计前台。 */
export function oldestShell(shells: readonly ShellJob[] | undefined, foregroundOnly: boolean): ShellJob | null {
  if (!shells) return null;
  let best: ShellJob | null = null;
  for (const j of shells) {
    if (!counts(j, foregroundOnly) || !Number.isFinite(j.startedAt)) continue;
    if (!best || j.startedAt < best.startedAt) best = j;
  }
  return best;
}

/** 代理等待多少个 shell（与 `oldestShell` 同一标准）。 */
export function countShells(shells: readonly ShellJob[] | undefined, foregroundOnly: boolean): number {
  if (!shells) return 0;
  let n = 0;
  for (const j of shells) if (counts(j, foregroundOnly)) n++;
  return n;
}

/**
 * 是否在等待一个已超过 FOREGROUND_WAIT_MS 的前台命令？（状态 'working' 且长 Bash 命令
 * 仍无结果：代理站着看命令运行。）
 */
export function foregroundWaiting(shells: readonly ShellJob[] | undefined, now: number): boolean {
  const j = oldestShell(shells, true);
  return !!j && now - j.startedAt > FOREGROUND_WAIT_MS;
}

/**
 * 'shell' 模式下代理等待的开始（epoch ms）：最久的 shell（状态为 'working' 时取前台），
 * 没有任何列出时取状态改变的时刻。
 */
export function shellWaitSince(a: { status: AgentStatus; shells?: ShellJob[]; statusSince: number }): number {
  const j = oldestShell(a.shells, a.status !== 'shell');
  return j ? j.startedAt : a.statusSince;
}

/** 气泡标签：最久 shell 的标签或通用文字。 */
export function shellLabel(a: { status: AgentStatus; shells?: ShellJob[] }): string {
  const fg = a.status !== 'shell';
  const j = oldestShell(a.shells, fg);
  const label = j?.label?.trim();
  if (label) return label;
  if (j?.kind === 'monitor') return tr('Monitorando um processo');
  return fg ? tr('Comando no terminal') : tr('Comando em segundo plano');
}

/**
 * 代理最近的 'ShellDone' Activity（当前的或在 recent 中——其他活动可能在同一 snapshot
 * 到达），或 null。不分配内存。
 */
export function latestShellDone(a: { activity?: Activity; recent?: readonly Activity[] }): Activity | null {
  let best: Activity | null = a.activity?.tool === SHELL_DONE_TOOL ? a.activity : null;
  const recent = a.recent;
  if (recent) {
    for (let i = recent.length - 1; i >= 0; i--) {
      const r = recent[i];
      if (r.tool === SHELL_DONE_TOOL && (!best || r.at > best.at)) best = r;
    }
  }
  return best;
}

// ------------------------------------------------------------------ 时间与气泡

/** 以 PT-BR 风格显示的等待时长："45 s"、"3 min"、"1 h 05"。 */
export function formatShellAge(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return `${h} h ${mm < 10 ? '0' : ''}${mm}`;
}

/**
 * 与 `formatShellAge` 文字变化完全同步的键（气泡只在需要时重建字符串——
 * 第一分钟内按秒，之后按分钟）。
 */
export function shellAgeKey(ms: number): number {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? s : 60 + Math.floor(s / 60);
}

/** 气泡文字（⏳ 是气泡图标）。 */
export function shellBubbleText(label: string, ageMs: number): string {
  return `${label} · ${formatShellAge(ageMs)}`;
}

/**
 * 'important' 模式下等待气泡的不透明度（0..1），`ms` 为进入状态后的时间：
 * 前 SHELL_BUBBLE_ENTER_MS 内可见；之后每隔 SHELL_BUBBLE_EVERY_MS 显示
 * SHELL_BUBBLE_SHOW_MS（用 `offsetMs` 错开，避免多个角色的气泡同时闪烁）。
 */
export function shellBubbleAlpha(ms: number, offsetMs = 0): number {
  if (ms < 0) return 0;
  if (ms < SHELL_BUBBLE_ENTER_MS) return windowAlpha(ms, SHELL_BUBBLE_ENTER_MS);
  const off = ((offsetMs % SHELL_BUBBLE_EVERY_MS) + SHELL_BUBBLE_EVERY_MS) % SHELL_BUBBLE_EVERY_MS;
  // 进入后约 30 秒第一次重复
  const t = ms - SHELL_BUBBLE_EVERY_MS - off;
  if (t < 0) return 0;
  const inCycle = t % SHELL_BUBBLE_EVERY_MS;
  return inCycle < SHELL_BUBBLE_SHOW_MS ? windowAlpha(inCycle, SHELL_BUBBLE_SHOW_MS) : 0;
}

function windowAlpha(t: number, len: number): number {
  return Math.max(0, Math.min(1, t / BUBBLE_FADE_IN_MS, (len - t) / BUBBLE_FADE_OUT_MS));
}

// ------------------------------------------------------------------ 转圈与哈欠

/** 由（种子、索引、盐）确定的 [0, 1) 伪随机数。 */
export function unitHash(seed: number, k: number, salt: number): number {
  let h = (seed ^ Math.imul(k + 1, 0x9e3779b1) ^ Math.imul(salt, 0x85ebca77)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/**
 * `ageMs` 处周期性事件的相位（0..1），范围外为 -1。时长 `durMs` 的事件从
 * `fromMs + firstMs` 开始，按种子抽出的间隔在 [gapMin, gapMax] 内重复，
 * 仅在 `ageMs < toMs` 期间。不分配内存（短循环：最坏数十次迭代）。
 */
export function periodicPhase(ageMs: number, fromMs: number, toMs: number, firstMs: number, gapMin: number, gapMax: number, durMs: number, seed: number, salt: number): number {
  if (ageMs < fromMs || ageMs >= toMs) return -1;
  let t = fromMs + firstMs;
  for (let k = 0; t <= ageMs && k < 10_000; k++) {
    if (ageMs < t + durMs) return (ageMs - t) / durMs;
    t += gapMin + unitHash(seed, k, salt) * (gapMax - gapMin);
  }
  return -1;
}

/** 椅子上转圈的相位（0..1），或 -1。'restless' 阶段每 15–25 秒转一圈。 */
export function spinPhase(ageMs: number, seed: number): number {
  return periodicPhase(ageMs, SHELL_RESTLESS_MS, SHELL_COBWEB_MS, SPIN_FIRST_MS, SPIN_GAP_MIN_MS, SPIN_GAP_MAX_MS, SPIN_MS, seed, 1);
}

/** 哈欠的相位（0..1），或 -1。'cobweb' 阶段时不时打一个。 */
export function yawnPhase(ageMs: number, seed: number): number {
  return periodicPhase(ageMs, SHELL_COBWEB_MS, SHELL_NAP_MS, YAWN_FIRST_MS, YAWN_GAP_MIN_MS, YAWN_GAP_MAX_MS, YAWN_MS, seed, 2);
}

/** 从上方看顺时针方向：北 -> 东 -> 南 -> 西。 */
const CLOCKWISE: readonly Dir[] = ['up', 'right', 'down', 'left'];

/**
 * 转圈期间的方向（相位 0..1）：顺时针完整一圈，每次转四分之一，
 * 最终回到 `base`。
 */
export function spinDir(phase: number, base: Dir): Dir {
  if (phase < 0) return base;
  const i = CLOCKWISE.indexOf(base);
  const q = Math.min(3, Math.floor(phase * 4));
  return CLOCKWISE[(i + q + 1) % 4];
}

// 世界的契约（办公楼的 canvas），由 UI（client/src/ui/**）消费。
// 实现：client/src/world/index.ts -> createWorld()。
// 规则：对这里的改动必须是增量兼容的（只增不改）。

import { autoThemeIdFor } from '../../../shared/festival-theme';

export type Selection = { type: 'agent'; id: string } | { type: 'room'; id: string } | null;

export interface WorldOptions {
  /** 显示带角色姓名的标签。 */
  showNames: boolean;
  /** 活动气泡：全部、只重要的（需要你、选中、近期变化）或全无。 */
  bubbles: 'all' | 'important' | 'none';
  /** 代理空闲时在办公楼散步的频率。 */
  liveliness: 'calm' | 'normal' | 'lively';
  /** 相机跟随选中的代理。 */
  followSelected: boolean;
  /** 按本地时间的昼夜循环（窗户、照明）。 */
  dayNight: boolean;
  /** （可选，增量）昼夜循环：自动、始终白天或始终夜晚。优先于 `dayNight`。 */
  daylight?: DaylightMode;
  /** 视觉主题：自动（跟随日历；见 seasonalThemeFor）、无、圣诞节或万圣节。 */
  theme?: OfficeTheme;
  /** （可选）不绘制的办公室（RoomInfo.id）。只影响本机画面。 */
  hiddenRooms?: readonly string[];
  /** （可选）不绘制的员工（AgentInfo.id）。只影响本机画面。 */
  hiddenAgents?: readonly string[];
}

/** renderer 绘制的主题：原始办公楼（'none'）或某个季节/节日主题。 */
export type SeasonalTheme = 'none' | 'christmas' | 'halloween' | 'mid_autumn' | 'national_day' | 'spring_festival';
export type OfficeTheme = 'auto' | SeasonalTheme;

/**
 * 在某个日期（本地时间）绘制的主题。自动模式按日历切换（规则见 shared/festival-theme.ts）：
 * 春节（预计算表日期，除夕至正月初六）、国庆 10/1–7、中秋（预计算表日期前后一天）、
 * 万圣节 10/8–31、圣诞节 11/1–12/26，其余原始办公楼。
 */
export function seasonalThemeFor(theme: OfficeTheme | undefined, date: Date): SeasonalTheme {
  if (theme && theme !== 'auto') return theme;
  return autoThemeIdFor(date);
}

/** 昼夜循环：跟随本地时间，或固定为白天/夜晚。 */
export type DaylightMode = 'auto' | 'day' | 'night';

/** 世界建议的环境音（是否播放、如何播放由 UI 决定）。 */
export type SoundCueKind = 'keys' | 'elevator' | 'pingpong' | 'table' | 'arcade';

export interface SoundCue {
  kind: SoundCueKind;
  /** 0..1：响度（缩放、屏幕外……）。 */
  gain: number;
  /** -1（左）.. 1（右）：屏幕上的位置。 */
  pan: number;
  /** 键盘：一次敲击的按键数。 */
  count?: number;
}

export interface WorldApi {
  /** 选中（或清除）一个代理/房间。`focus` 将相机移到它那里。 */
  select(sel: Selection, opts?: { focus?: boolean }): void;
  getSelection(): Selection;
  /** 选中变化时触发（通过 canvas 点击或 select()）。 */
  onSelect(cb: (sel: Selection) => void): () => void;
  /** 光标下的智能体（用于 UI 提示气泡）。 */
  onHover(cb: (agentId: string | null) => void): () => void;
  focusAgent(id: string, opts?: { follow?: boolean }): void;
  focusRoom(id: string): void;
  /** 将整栋楼取景入画。 */
  overview(): void;
  zoomBy(factor: number): void;
  getOptions(): WorldOptions;
  setOptions(o: Partial<WorldOptions>): void;
  /** 人物头顶正上方的屏幕位置（CSS px，相对视口），不可见时为 null。 */
  screenPositionOf(agentId: string): { x: number; y: number } | null;
  /**
   * （可选，增量）被 UI 面板覆盖的屏幕区域，单位为 CSS px。世界改为在自由区域内
   * 取景（总览）和居中（focusAgent/focusRoom/seguir）。
   */
  setViewInsets?(insets: Partial<ViewInsets>): void;
  /**
   * （可选，增量）当前在场代理的社交生活：性格、硬币钱包、
   * 与在场者的友谊/敌对关系以及参与的圈子。不在场时为 null。
   */
  social?(agentId: string): AgentSocial | null;
  /** （可选，增量）办公楼房间的右键菜单：房间 id 和点击点（窗口 px）。 */
  onRoomContextMenu?(cb: (roomId: string, at: { x: number; y: number }) => void): () => void;
  /** （可选，增量）供 feed 使用的社交事件（对局和赌注）。 */
  onSocialEvent?(cb: (e: SocialEvent) => void): () => void;
  /**
   * （可选，增量）Timelapse：传入 `p` 时，世界改为绘制重现的那一天（`p` 的时钟和动画
   * 因子）；`null` 回到实时。每次调用都会让世界从头开始（没有人走向桌子：
   * 所有人直接出现在座位上），因此在进入时、跳到其他时间点以及退出时调用；store 的
   * 下一个 snapshot 将作为初始负载应用。
   */
  setPlayback?(p: WorldPlayback | null): void;
  /** （可选，增量）环境音：视野中工作者的键盘声、电梯、圈子活动。 */
  onSound?(cb: (cue: SoundCue) => void): () => void;
  /**
   * （可选，增量）办公楼不在屏幕上（城市场景已打开）：停止绘制和相机键盘控制；
   * 回来时，模拟推进流逝的时间（与后台标签页一样）。
   */
  setSuspended?(suspended: boolean): void;
  destroy(): void;
}

/** timelapse 的时钟（见 world/playback.ts）。 */
export interface WorldPlayback {
  /** 重现的瞬间（epoch ms）：天空、照明和壁钟的小时。 */
  clock(): number;
  /** 动画因子（1 = 实时；0 = 暂停）。 */
  scale(): number;
}

export interface AgentSocial {
  traits: { emoji: string; label: string; desc: string }[];
  /** 口头禅（"Tá pago!"）。 */
  catchphrase: string;
  /** 硬币余额（🪙）。 */
  coins: number;
  /** 工作以来累计所得（初始余额 + 任务 + 请求 + 投递）。 */
  earned: number;
  wins: number;
  losses: number;
  /** 在场且有友谊/敌对关系的同事；`record` = 对对方的[胜, 负]。 */
  bonds: { id: string; name: string; kind: 'amizade' | 'rivalidade'; record: [number, number] | null }[];
  /** 现在在圈子里做什么（"📺 Vendo futebol na TV com Rafaela"），或 null。 */
  doing: string | null;
  /** 流水：最近的变动在前。 */
  ledger: { at: number; delta: number; icon: string; text: string }[];
}

/** 已解决的对局/赌注（变成 feed 的一行）。 */
export interface SocialEvent {
  id: string;
  at: number;
  icon: string;
  /** 主角（获胜者）。 */
  agentId: string;
  /** 不含主角姓名的文字："ganhou 🪙10 de Caio no jokenpô"。 */
  text: string;
  /** 发生地点（"Lounge"、"Copa"……）。 */
  place: string;
}

/** 被 UI 覆盖的视口边距（px CSS）。 */
export interface ViewInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export const DEFAULT_WORLD_OPTIONS: WorldOptions = {
  showNames: true,
  bubbles: 'important',
  liveliness: 'normal',
  followSelected: false,
  dayNight: true,
  theme: 'auto',
};

// 界面各组件之间共享的上下文。
import type { AccountInfo, AgentInfo } from '../../../shared/types';
import type { OfficeStore } from '../net/store';
import type { Selection, WorldApi } from '../world/api';
import type { UiPrefs } from './prefs';

export interface UiComponent {
  /** 每帧最多调用一次，在发生变化时（snapshot、选中项、时钟……）。 */
  render(): void;
}

export type PanelName = 'sidebar' | 'feed';

/**
 * 每个 agent 只有一个终端窗口：会话在 OfficeCrew 内运行时用交互式（pty）；否则用
 * 只读的（带「从这里接管」可切换为交互式）。在 ui/index.ts 中装配。
 */
export interface TerminalRouter {
  /** 已打开终端（两者之一）的 agent，或 null。 */
  readonly openAgentId: string | null;
  open(agentId: string, opener?: HTMLElement | null): void;
  toggle(agentId: string, opener?: HTMLElement | null): void;
  /** 这个 agent 的终端应是交互式的。 */
  interactive(agentId: string): boolean;
  /** 现在能打开某个终端（本地访问，且不在 timelapse 中）。 */
  readonly available: boolean;
  /** 交互式终端已开启（新建会话、接管、结束）。 */
  readonly interactiveEnabled: boolean;
  /** 在该文件夹中新建 Claude Code 会话，并在交互式终端中打开。 */
  newSession(cwd: string, account?: string): Promise<void>;
}

export type HelpSection = 'usage' | 'codex';

export interface UiContext {
  readonly store: OfficeStore;
  /** 终端窗口（在各面板存在之后才设置）。 */
  terminals?: TerminalRouter;
  readonly world: WorldApi;
  readonly root: HTMLElement;
  readonly prefs: Readonly<UiPrefs>;
  updatePrefs(patch: Partial<UiPrefs>): void;
  /** 服务器时钟（校正本地时钟与服务器时钟的差异）。 */
  now(): number;
  account(id: string): AccountInfo | undefined;
  agent(id: string): AgentInfo | undefined;
  selection(): Selection;
  /**
   * 在世界中选中（界面通过 onSelect 同步）。带 `focus` 时，相机移动到目标处，位于可用
   * 区域（避开面板）内，并在面板开关时重新对焦，直到用户移动相机为止。
   */
  select(sel: Selection, opts?: { focus?: boolean }): void;
  /** 再次把相机移到当前选中项（「居中」按钮）。 */
  focusSelection(): void;
  /** 界面按钮/快捷键的相机指令（会取消保持的对焦）。 */
  camera(action: 'overview' | 'zoomIn' | 'zoomOut'): void;
  /** 安排在下一帧渲染。 */
  invalidate(): void;
  /** 打开/关闭面板（不带参数：切换）。 */
  togglePanel(name: PanelName, open?: boolean): void;
  isPanelOpen(name: PanelName): boolean;
  /** 窄屏：面板变成叠加的抽屉。 */
  isNarrow(): boolean;
  /** 向屏幕阅读器播报文本。 */
  announce(text: string): void;
  /** （可选）在右下角弹出一条可见的临时提示；禁用按钮点击时给出原因。 */
  toast?(text: string): void;
  focusSearch(): void;
  /** 打开帮助；带 `section` 时滚动到该处（例如 "usage" = 账号与用量）。 */
  openHelp(section?: HelpSection): void;
  toggleSettings(): void;
  /** 打开/关闭 OfficeCrew World 窗口（顶栏按钮；ui/world/world-dialog.ts）。 */
  toggleWorld(): void;
  /** 在点附近（窗口像素坐标）打开房间重命名输入框；房间右键（ui/roomrename.ts）。 */
  renameRoom?(roomId: string, at: { x: number; y: number }): void;
  /**
   * （可选）「看看别人看到的」：打开 OfficeCrew World 的城市并进入自己的大楼（参观场景）。仅在
   * 已挂载世界场景时存在（app.ts）。
   */
  visitOwnBuilding?(): void;
  /** 在「关于」区块打开设置（正在使用的版本与新版本）。 */
  openAbout(): void;
  /** 打开/关闭当天的时间回放（ui/timelapse.ts）。 */
  toggleTimelapse(): void;
  isTimelapseOpen(): boolean;
}

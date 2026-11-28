// 办公区的可用区域：界面上没有任何面板遮挡的那部分屏幕。
// 测量顶栏、侧边栏、抽屉和 feed，并告知世界（setViewInsets），让全局视图
// 和聚焦（agent、房间、跟随）只取可见部分。同一区域还变成 CSS 变量
//（--free-top/right/bottom/left），用于定位空状态和提示。
//
// 交互细节：
// - 通过点击 canvas 打开的抽屉要等双击窗口过去后才改变取景
//（否则相机会在第 1 次和第 2 次点击之间移动，双击就点错目标）；这段时间里抽屉
//   也让点击穿透给 canvas；
// - 当选中项是「带聚焦」打开的（列表、feed、提示、居中、双击），可用区域每次变化都会
//   重新聚焦，直到用户操作相机为止。
import type { Selection, ViewInsets, WorldApi } from '../world/api';

/** 面板边缘与取景内容之间的留白（CSS px）。 */
export const INSET_GAP = 8;
/** 双击窗口：由第 1 次点击打开的抽屉要等它过去后才改变取景。 */
export const DBLCLICK_GUARD_MS = 380;
/** 最小可用区域：屏幕极小时面板让步，让世界仍然可用。 */
export const MIN_FREE = 120;
/** 检查 agent 是否可见之前等待世界相机动画的时间（+ 余量）。 */
const CAMERA_SETTLE_MS = 480;
const DOUBLE_TAP_MS = 320;
const DOUBLE_TAP_PX = 24;
const DRAG_PX = 6;
/** 提示框的默认和最小宽度（CSS px）。 */
const TOAST_W = 344;
const TOAST_MIN_W = 280;
const CAMERA_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'a', 'A', 'd', 'D', 'w', 'W', 's', 'S', '+', '=', '-', '_', '0', 'o', 'O']);

/** 面板的最终几何（不含开/合过渡），单位为相对视口的 CSS px。 */
export interface PanelGeometry {
  vw: number;
  vh: number;
  /** 顶栏的下边界。 */
  topBottom: number;
  /** 打开时侧边栏的右边界。 */
  sideRight: number;
  /** 打开时抽屉的左边界和上边界。 */
  drawerLeft: number;
  drawerTop: number;
  /** 抽屉作为底部面板（手机）而非右侧列。 */
  drawerSheet: boolean;
  /** feed 展开和收起时的高度，以及它到底部的距离。 */
  feedOpenH: number;
  feedClosedH: number;
  feedMargin: number;
}

export interface PanelFlags {
  sidebar: boolean;
  feed: boolean;
  drawer: boolean;
  /** 窄屏：侧边栏变成叠加抽屉（带深色背景），不计为被遮挡区域。 */
  narrow: boolean;
}

function shrinkPair(a: number, b: number, total: number): [number, number] {
  const free = total - a - b;
  if (free >= MIN_FREE || a + b <= 0) return [a, b];
  const room = Math.max(0, total - MIN_FREE);
  const k = room / (a + b);
  return [Math.floor(a * k), Math.floor(b * k)];
}

/** 被界面遮挡的边距（纯逻辑：测试在 viewport.test.ts）。 */
export function computeInsets(g: PanelGeometry, f: PanelFlags, gap = INSET_GAP): ViewInsets {
  const top = Math.max(0, g.topBottom) + gap;
  const left = f.sidebar && !f.narrow ? Math.max(0, g.sideRight) + gap : 0;
  const right = f.drawer && !g.drawerSheet ? Math.max(0, g.vw - g.drawerLeft) + gap : 0;
  const feedH = f.feed ? g.feedOpenH : g.feedClosedH;
  let bottom = feedH > 0 ? feedH + g.feedMargin + gap : 0;
  if (f.drawer && g.drawerSheet) bottom = Math.max(bottom, g.vh - g.drawerTop + gap);
  const [l, r] = shrinkPair(left, right, g.vw);
  const [t, b] = shrinkPair(top, bottom, g.vh);
  return { top: Math.round(t), right: Math.round(r), bottom: Math.round(b), left: Math.round(l) };
}

export function sameInsets(a: ViewInsets | null, b: ViewInsets): boolean {
  return !!a && Math.abs(a.top - b.top) < 1 && Math.abs(a.right - b.right) < 1 && Math.abs(a.bottom - b.bottom) < 1 && Math.abs(a.left - b.left) < 1;
}

export function sameSelection(a: Selection, b: Selection): boolean {
  return a === b || (!!a && !!b && a.type === b.type && a.id === b.id);
}

export interface FreeAreaPanels {
  root: HTMLElement;
  topbar: HTMLElement;
  sidebar: HTMLElement;
  drawer: HTMLElement;
  feed: HTMLElement;
}

/** `follow: 'option'` 按当前的「跟随选中项」选项；`true` = 双击（始终跟随）。 */
type FocusIntent = { sel: NonNullable<Selection>; follow: boolean | 'option' };

const isCanvas = (t: EventTarget | null): t is HTMLCanvasElement => t instanceof HTMLCanvasElement;

function isTyping(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  return t.isContentEditable || t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement;
}

export class FreeArea {
  private applied: ViewInsets | null = null;
  private probe: HTMLElement;
  private probeFeedOpen: HTMLElement;
  private probeFeedClosed: HTMLElement;
  private probeGap: HTMLElement;
  private guardTimer: ReturnType<typeof setTimeout> | null = null;
  private checkTimer: ReturnType<typeof setTimeout> | null = null;
  private intent: FocusIntent | null = null;
  private toastPlace = '';
  private raf = 0;
  private down: { x: number; y: number; id: number } | null = null;
  private lastTap = { t: 0, x: 0, y: 0 };

  constructor(
    private world: WorldApi,
    private panels: FreeAreaPanels,
    private flags: () => PanelFlags,
  ) {
    // 不可见探针：把 CSS 变量（随 media query 变化）解析为 px，不必等过渡。
    this.probeFeedOpen = document.createElement('span');
    this.probeFeedClosed = document.createElement('span');
    this.probeGap = document.createElement('span');
    this.probeFeedOpen.className = 'ui-probe__feed-open';
    this.probeFeedClosed.className = 'ui-probe__feed-closed';
    this.probeGap.className = 'ui-probe__gap';
    this.probe = document.createElement('div');
    this.probe.className = 'ui-probe';
    this.probe.setAttribute('aria-hidden', 'true');
    this.probe.append(this.probeFeedOpen, this.probeFeedClosed, this.probeGap);
    panels.root.append(this.probe);

    addEventListener('resize', () => this.schedule());
    // feed 的宽度/位置在面板开合时会动画：过渡结束后重新定位提示。
    panels.feed.addEventListener('transitionend', (e) => {
      if (e.target === panels.feed) this.schedule();
    });
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(() => this.schedule());
      ro.observe(panels.topbar);
      ro.observe(this.probeFeedOpen);
      ro.observe(this.probeGap);
      ro.observe(panels.sidebar);
      ro.observe(panels.drawer);
    }
    this.watchCanvas();
  }

  /** 当前告知世界的边距。 */
  get insets(): ViewInsets {
    return this.applied ?? { top: 0, right: 0, bottom: 0, left: 0 };
  }

  /** 抽屉处于双击窗口内（还不算被遮挡区域）。 */
  get guarding(): boolean {
    return this.guardTimer !== null;
  }

  /** 在下一帧重新计算（同一帧的多个事件合并为一次测量）。 */
  schedule(): void {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.sync();
    });
  }

  /**
   * 测量、告知世界，并在有变化时更新 CSS 变量。
   * 调用方紧接着要聚焦时用 `refocus: false`（聚焦已经会带新边距）。
   */
  sync(opts: { refocus?: boolean } = {}): void {
    if (this.raf) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
    const f = this.flags();
    const g = this.measure();
    const insets = computeInsets(g, { ...f, drawer: f.drawer && !this.guarding });
    this.placeToasts(insets, g);
    if (sameInsets(this.applied, insets)) return;
    this.applied = insets;
    const s = this.panels.root.style;
    s.setProperty('--free-top', `${insets.top}px`);
    s.setProperty('--free-right', `${insets.right}px`);
    s.setProperty('--free-bottom', `${insets.bottom}px`);
    s.setProperty('--free-left', `${insets.left}px`);
    try {
      this.world.setViewInsets?.(insets);
    } catch (err) {
      console.error('[ui] setViewInsets falhou', err);
    }
    if (opts.refocus !== false) this.refocus();
  }

  /**
   * 提示：那里有空位时（在取景的大楼之外）放在右下角、feed 旁边；
   * 否则放在 feed / 详情面板上方。始终在抽屉左侧。
   */
  private placeToasts(ins: ViewInsets, g: PanelGeometry): void {
    const feed = this.panels.feed;
    const right = Math.max(g.feedMargin, ins.right);
    const beside = g.vw - right - (feed.offsetLeft + feed.offsetWidth) - g.feedMargin;
    const corner = !g.drawerSheet && beside >= TOAST_MIN_W;
    const bottom = corner ? g.feedMargin : ins.bottom;
    const width = corner ? Math.min(TOAST_W, beside) : Math.min(TOAST_W, Math.max(240, g.vw - right - Math.max(g.feedMargin, ins.left)));
    const key = `${bottom}|${width}`;
    if (key === this.toastPlace) return;
    this.toastPlace = key;
    this.panels.root.style.setProperty('--toast-bottom', `${bottom}px`);
    this.panels.root.style.setProperty('--toast-w', `${Math.round(width)}px`);
  }

  // ---------------------------------------------------------------- 聚焦

  /** 选中项是带聚焦打开的（列表、feed、提示、居中）：可用区域变化时重新聚焦。 */
  setIntent(sel: NonNullable<Selection>, follow: boolean | 'option' = 'option'): void {
    this.intent = { sel, follow };
  }

  clearIntent(): void {
    this.intent = null;
  }

  /** 选中项在界面之外变化了（点击 canvas、agent 已离开）。 */
  selectionChangedExternally(prev: Selection, sel: Selection): void {
    if (this.intent && !sameSelection(this.intent.sel, sel)) this.intent = null;
    if (!prev && sel) this.beginGuard();
    else if (!sel) this.endGuard(false);
  }

  /** 由界面完成的选中：抽屉立即计入（随后的聚焦已使用正确区域）。 */
  selectingFromUi(): void {
    this.endGuard(false);
  }

  private refocus(): void {
    const it = this.intent;
    if (!it || !sameSelection(it.sel, this.world.getSelection())) return;
    if (it.sel.type === 'agent') this.world.focusAgent(it.sel.id, { follow: it.follow === 'option' ? this.world.getOptions().followSelected : it.follow });
    else this.world.focusRoom(it.sel.id);
  }

  // ---------------------------------------------------------------- 双击窗口

  private beginGuard(): void {
    this.endGuard(false);
    this.panels.drawer.classList.add('is-opening');
    this.guardTimer = setTimeout(() => this.endGuard(true), DBLCLICK_GUARD_MS);
  }

  private endGuard(check: boolean): void {
    if (this.guardTimer === null) return;
    clearTimeout(this.guardTimer);
    this.guardTimer = null;
    this.panels.drawer.classList.remove('is-opening');
    this.sync();
    if (check) this.ensureVisibleSoon();
  }

  /** 相机稳定之后：如果选中的 agent 落在可用区域之外，就把相机移到它那里。 */
  private ensureVisibleSoon(): void {
    if (this.checkTimer) clearTimeout(this.checkTimer);
    this.checkTimer = setTimeout(() => {
      this.checkTimer = null;
      const sel = this.world.getSelection();
      if (sel?.type !== 'agent' || this.intent) return;
      const p = this.world.screenPositionOf(sel.id);
      const i = this.insets;
      const visible = !!p && p.x >= i.left && p.x <= innerWidth - i.right && p.y >= i.top && p.y <= innerHeight - i.bottom;
      if (!visible) this.world.focusAgent(sel.id, { follow: this.world.getOptions().followSelected });
    }, CAMERA_SETTLE_MS);
  }

  /** 在 canvas 上双击/双击触摸：世界已聚焦目标；界面此后维持该聚焦。 */
  private onDoubleActivate(): void {
    const sel = this.world.getSelection();
    if (!sel) return;
    // 双击 agent = 聚焦并跟随；双击房间 = 框住该房间。
    this.intent = { sel, follow: sel.type === 'agent' };
    if (this.guarding) this.endGuard(false);
  }

  // ---------------------------------------------------------------- 与相机的交互

  private watchCanvas(): void {
    addEventListener('dblclick', (e) => isCanvas(e.target) && this.onDoubleActivate());
    addEventListener(
      'pointerdown',
      (e) => {
        this.down = isCanvas(e.target) ? { x: e.clientX, y: e.clientY, id: e.pointerId } : null;
      },
      true,
    );
    addEventListener(
      'pointermove',
      (e) => {
        if (!this.down || e.buttons === 0) return;
        if (Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y) > DRAG_PX) {
          // 拖动了（或捏合了）：用户接管了相机。
          this.intent = null;
          this.down = null;
          this.lastTap.t = 0;
        }
      },
      true,
    );
    addEventListener(
      'pointerup',
      (e) => {
        const d = this.down;
        this.down = null;
        if (!d || !isCanvas(e.target) || e.pointerType === 'mouse') return;
        // 双击触摸（在 touch-action: none 下浏览器不会触发 dblclick）。
        const now = performance.now();
        if (now - this.lastTap.t < DOUBLE_TAP_MS && Math.hypot(e.clientX - this.lastTap.x, e.clientY - this.lastTap.y) < DOUBLE_TAP_PX) {
          this.lastTap.t = 0;
          // 世界在同一事件中处理触摸：等它应用选中/聚焦。
          queueMicrotask(() => this.onDoubleActivate());
        } else {
          this.lastTap = { t: now, x: e.clientX, y: e.clientY };
        }
      },
      true,
    );
    addEventListener('wheel', (e) => isCanvas(e.target) && (this.intent = null), { capture: true, passive: true });
    addEventListener(
      'keydown',
      (e) => {
        if (e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
        if (CAMERA_KEYS.has(e.key)) this.intent = null;
      },
      true,
    );
  }

  // ---------------------------------------------------------------- 测量

  /** 布局位置（offset*），不受开/合动画的 transform 影响。 */
  private measure(): PanelGeometry {
    const { topbar, sidebar, drawer } = this.panels;
    const vw = innerWidth;
    const vh = innerHeight;
    const drawerSheet = drawer.offsetWidth >= vw - 40 && drawer.offsetTop > topbar.offsetHeight + 40;
    return {
      vw,
      vh,
      topBottom: topbar.offsetTop + topbar.offsetHeight,
      sideRight: sidebar.offsetLeft + sidebar.offsetWidth,
      drawerLeft: drawer.offsetLeft,
      drawerTop: drawer.offsetTop,
      drawerSheet,
      feedOpenH: this.probeFeedOpen.offsetHeight,
      feedClosedH: this.probeFeedClosed.offsetHeight,
      feedMargin: this.probeGap.offsetWidth,
    };
  }
}

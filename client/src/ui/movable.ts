// 可移动窗口：拖动标题栏把面板从默认位置松开（变成「浮动」）；拖动任意边缘或
// 角落可调整大小（同样会松开）；双击标题栏回到原位。位置和大小按面板保存在浏览器中
//（localStorage）。窄屏下这些面板保持固定。
import { ICONS } from './icons';
import { tr } from '../../../shared/i18n';

const DRAG_THRESHOLD = 4;
/** 窗口必须留在屏幕内的最少部分。 */
const KEEP_VISIBLE = 80;
const MIN_W = 300;
const MIN_H = 160;

/** 可调整大小的边缘和角落：n/s 改动上下，e/w 改动左右。 */
const EDGES = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'] as const;
type Edge = (typeof EDGES)[number];

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface MovableOptions {
  /** localStorage 中的键。 */
  key: string;
  /** 现在能松开吗？（窄屏下为 false）。 */
  enabled?: () => boolean;
  /** 松开或把面板归位时调用。 */
  onChange?: (floating: boolean) => void;
  /** 移动或调整大小之后调用（例如重新适配终端）。 */
  onMove?: () => void;
}

export class Movable {
  private box: Box | null = null;
  private max = false;
  private sizing: { id: number; edge: Edge; sx: number; sy: number; start: Box } | null = null;
  private drag: { id: number; dx: number; dy: number; sx: number; sy: number; moving: boolean } | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private el: HTMLElement,
    handle: HTMLElement,
    private opts: MovableOptions,
  ) {
    handle.classList.add('ui-move-handle');
    handle.addEventListener('pointerdown', (e) => this.onDown(e, handle));
    handle.addEventListener('pointermove', (e) => this.onMove(e));
    handle.addEventListener('pointerup', (e) => this.onUp(e, handle));
    handle.addEventListener('pointercancel', (e) => this.onUp(e, handle));
    handle.addEventListener('dblclick', (e) => {
      if (interactive(e.target)) return;
      if (this.max) this.toggleMaximize();
      else this.dock();
    });
    for (const edge of EDGES) el.append(this.edgeHandle(edge));
    const saved = load(opts.key);
    if (saved && this.allowed()) this.float(saved, false);
    addEventListener('resize', () => {
      // 窄屏：回到原位但不忘掉保存的位置，屏幕再变宽时恢复。
      if (!this.allowed()) this.unfloat();
      else if (this.box) this.apply(this.box);
      else {
        const saved = load(opts.key);
        if (saved) this.float(saved, true);
      }
    });
    // 通过角落调整过大小（resize: both）：保存新尺寸。
    if (typeof ResizeObserver === 'function') {
      new ResizeObserver(() => {
        if (!this.box || this.max || this.drag?.moving || this.sizing || this.el.hidden) return;
        const w = this.el.offsetWidth;
        const h = this.el.offsetHeight;
        if (!w || !h || (w === this.box.w && h === this.box.h)) return;
        this.box = { ...this.box, w, h };
        this.scheduleSave();
        this.opts.onMove?.();
      }).observe(el);
    }
  }

  get floating(): boolean {
    return this.box !== null;
  }

  /** 占满整个 OfficeCrew 屏幕（盖在所有东西之上；不可拖动）。 */
  get maximized(): boolean {
    return this.max;
  }

  toggleMaximize(force?: boolean): void {
    const next = force ?? !this.max;
    if (next === this.max) return;
    this.max = next;
    this.el.classList.toggle('is-max', next);
    this.opts.onMove?.();
  }

  /**
   * 重新读取保存的位置（使用同一键的另一个窗口可能改过）并应用：在同一位置轮流显示的
   * 两个窗口（两个终端）始终落在同一位置。
   */
  restore(): void {
    const saved = load(this.opts.key);
    if (saved && this.allowed()) this.float(saved, false);
    else if (this.box) {
      this.box = null;
      this.el.classList.remove('is-floating');
      for (const p of ['left', 'top', 'width', 'height']) this.el.style.removeProperty(p);
    }
  }

  /** 回到默认位置（并忘掉保存的位置）。 */
  dock(): void {
    if (!this.box) return;
    save(this.opts.key, null);
    this.unfloat();
  }

  /** 回到默认位置，但不动保存的位置。 */
  private unfloat(): void {
    if (!this.box) return;
    // 挂起的保存会写入已失效的框（或删掉已保存的那个）。
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    this.box = null;
    this.el.classList.remove('is-floating');
    for (const p of ['left', 'top', 'width', 'height']) this.el.style.removeProperty(p);
    this.opts.onChange?.(false);
    this.opts.onMove?.();
  }

  /** 边缘/角落上的不可见把手：拖动可调整窗口大小（若原本固定则顺便松开）。 */
  private edgeHandle(edge: Edge): HTMLElement {
    const g = document.createElement('div');
    g.className = `ui-resize ui-resize--${edge}`;
    g.setAttribute('aria-hidden', 'true');
    g.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || this.max || !this.allowed()) return;
      e.preventDefault();
      e.stopPropagation();
      const r = this.el.getBoundingClientRect();
      if (!this.box) this.float({ x: r.left, y: r.top, w: r.width, h: r.height }, true);
      this.sizing = { id: e.pointerId, edge, sx: e.clientX, sy: e.clientY, start: { ...this.box! } };
      this.el.classList.add('is-resizing');
      g.setPointerCapture(e.pointerId);
    });
    g.addEventListener('pointermove', (e) => {
      const z = this.sizing;
      if (!z || z.id !== e.pointerId) return;
      const dx = e.clientX - z.sx;
      const dy = e.clientY - z.sy;
      const b = { ...z.start };
      if (edge.includes('e')) b.w = Math.max(MIN_W, z.start.w + dx);
      if (edge.includes('s')) b.h = Math.max(MIN_H, z.start.h + dy);
      if (edge.includes('w')) {
        b.w = Math.max(MIN_W, z.start.w - dx);
        b.x = z.start.x + z.start.w - b.w;
      }
      if (edge.includes('n')) {
        // 停在上限：超过它，下边界就会往下跑。
        b.h = Math.max(MIN_H, Math.min(z.start.h - dy, z.start.y + z.start.h - this.minTop()));
        b.y = z.start.y + z.start.h - b.h;
      }
      this.apply(b);
    });
    const end = (e: PointerEvent) => {
      const z = this.sizing;
      if (!z || z.id !== e.pointerId) return;
      this.sizing = null;
      this.el.classList.remove('is-resizing');
      if (g.hasPointerCapture(e.pointerId)) g.releasePointerCapture(e.pointerId);
      this.scheduleSave();
      this.opts.onMove?.();
    };
    g.addEventListener('pointerup', end);
    g.addEventListener('pointercancel', end);
    return g;
  }

  private allowed(): boolean {
    return this.opts.enabled?.() ?? true;
  }

  private onDown(e: PointerEvent, handle: HTMLElement): void {
    if (e.button !== 0 || this.max || interactive(e.target) || !this.allowed()) return;
    const r = this.el.getBoundingClientRect();
    this.drag = { id: e.pointerId, dx: e.clientX - r.left, dy: e.clientY - r.top, sx: e.clientX, sy: e.clientY, moving: false };
    handle.setPointerCapture(e.pointerId);
  }

  private onMove(e: PointerEvent): void {
    const d = this.drag;
    if (!d || d.id !== e.pointerId) return;
    if (!d.moving) {
      if (Math.abs(e.clientX - d.sx) < DRAG_THRESHOLD && Math.abs(e.clientY - d.sy) < DRAG_THRESHOLD) return;
      d.moving = true;
      const r = this.el.getBoundingClientRect();
      this.float({ x: r.left, y: r.top, w: r.width, h: r.height }, true);
      this.el.classList.add('is-dragging');
    }
    e.preventDefault();
    if (this.box) this.apply({ ...this.box, x: e.clientX - d.dx, y: e.clientY - d.dy });
  }

  private onUp(e: PointerEvent, handle: HTMLElement): void {
    const d = this.drag;
    if (!d || d.id !== e.pointerId) return;
    this.drag = null;
    if (handle.hasPointerCapture(e.pointerId)) handle.releasePointerCapture(e.pointerId);
    if (!d.moving) return;
    this.el.classList.remove('is-dragging');
    this.scheduleSave();
    this.opts.onMove?.();
  }

  private float(b: Box, notify: boolean): void {
    const was = this.box !== null;
    this.el.classList.add('is-floating');
    this.apply(b);
    if (!was && notify) this.opts.onChange?.(true);
    else if (!was) queueMicrotask(() => this.opts.onChange?.(true));
  }

  /**
   * 上限：紧贴顶栏下方，与面板归位时一致。超过顶栏，窗口标题栏会被遮住，
   * 就没法再拖回来（终端里连关闭也做不到）。
   */
  private minTop(): number {
    const s = getComputedStyle(this.el);
    return (parseFloat(s.getPropertyValue('--top-h')) || 0) + (parseFloat(s.getPropertyValue('--gap')) || 0);
  }

  /** 应用这个框，并让窗口的一部分（和标题栏）留在屏幕内。 */
  private apply(b: Box): void {
    const w = Math.max(MIN_W, Math.min(b.w, innerWidth));
    const x = Math.min(innerWidth - KEEP_VISIBLE, Math.max(KEEP_VISIBLE - w, b.x));
    // 上限优先于下限：窗口太矮时标题栏仍然够得着。
    const y = Math.max(this.minTop(), Math.min(innerHeight - MIN_H, b.y));
    // 缩短高度，让窗口不越过下边界。
    const h = Math.max(MIN_H, Math.min(b.h, innerHeight - y - 8));
    this.box = { x, y, w, h };
    const s = this.el.style;
    s.left = `${Math.round(x)}px`;
    s.top = `${Math.round(y)}px`;
    s.width = `${Math.round(w)}px`;
    s.height = `${Math.round(h)}px`;
  }

  private scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => save(this.opts.key, this.box), 250);
  }
}

/** 可移动窗口的「全屏 / 还原」按钮（`get` 返回它的 Movable）。 */
export function maximizeButton(get: () => Movable | undefined, onToggle?: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'ui-icon-btn ui-icon-btn--sm ui-term__max';
  const sync = () => {
    const max = !!get()?.maximized;
    b.innerHTML = max ? ICONS.restore : ICONS.maximize;
    const label = max ? tr('Restaurar o tamanho') : tr('Expandir na tela toda');
    b.title = label;
    b.setAttribute('aria-label', label);
    b.setAttribute('aria-pressed', String(max));
  };
  b.addEventListener('click', () => {
    get()?.toggleMaximize();
    sync();
    onToggle?.();
  });
  sync();
  return b;
}

/** 点击标题栏上的按钮/输入框不会拖动。 */
function interactive(t: EventTarget | null): boolean {
  return t instanceof Element && !!t.closest('button, a, input, select, textarea, [role="button"], kbd');
}

function load(key: string): Box | null {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<Box> | null;
    if (v && [v.x, v.y, v.w, v.h].every((n) => typeof n === 'number' && Number.isFinite(n))) return v as Box;
  } catch {
    // 没有存储
  }
  return null;
}

function save(key: string, b: Box | null): void {
  try {
    if (b) localStorage.setItem(key, JSON.stringify({ x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.w), h: Math.round(b.h) }));
    else localStorage.removeItem(key);
  } catch {
    // 没有存储
  }
}

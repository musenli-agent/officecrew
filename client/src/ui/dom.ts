// 界面的 DOM 工具：元素创建、最小化更新以及带键列表。

type Child = Node | string | null | undefined | false;
type Props = {
  class?: string;
  text?: string;
  title?: string;
  style?: string;
  role?: string;
  tabIndex?: number;
  hidden?: boolean;
  type?: string;
  on?: Partial<{ [K in keyof HTMLElementEventMap]: (ev: HTMLElementEventMap[K]) => void }>;
  /** 任意属性（aria-*、data-* 等）。 */
  attrs?: Record<string, string | number | boolean | undefined>;
};

/** 创建带属性和子元素的元素。 */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props.class) el.className = props.class;
  if (props.text !== undefined) el.textContent = props.text;
  if (props.title) el.title = props.title;
  if (props.style) el.setAttribute('style', props.style);
  if (props.role) el.setAttribute('role', props.role);
  if (props.tabIndex !== undefined) el.tabIndex = props.tabIndex;
  if (props.hidden) el.hidden = true;
  if (props.type) el.setAttribute('type', props.type);
  if (props.attrs) for (const [k, v] of Object.entries(props.attrs)) if (v !== undefined && v !== false) el.setAttribute(k, v === true ? '' : String(v));
  if (props.on) for (const [k, fn] of Object.entries(props.on)) el.addEventListener(k, fn as EventListener);
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

/** 带图标和无障碍标签的按钮。 */
export function iconButton(icon: string, label: string, onClick: (ev: MouseEvent) => void, extraClass = ''): HTMLButtonElement {
  const b = h('button', { class: `ui-icon-btn ${extraClass}`.trim(), type: 'button', title: label, attrs: { 'aria-label': label }, on: { click: onClick } });
  b.innerHTML = icon;
  return b;
}

/**
 * 顶栏图标按钮用自定义中文悬停提示（立刻出现），不再用浏览器原生 title（延迟长、Electron 里经常不显示）。
 */
export function enableHoverHint(el: HTMLElement): void {
  if (!el || typeof el.getAttribute !== 'function') return;
  const tip = el.getAttribute('aria-label') || el.title;
  if (!tip) return;
  el.setAttribute('data-tip', tip);
  if (typeof el.removeAttribute === 'function') el.removeAttribute('title');
  else el.title = '';
}

/** 仅在变化时更新文本（避免无谓的重新布局）。 */
export function setText(el: Element, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

export function setAttr(el: Element, name: string, value: string | null | undefined): void {
  if (value === null || value === undefined) {
    if (el.hasAttribute(name)) el.removeAttribute(name);
  } else if (el.getAttribute(name) !== value) {
    el.setAttribute(name, value);
  }
}

export function setTitle(el: HTMLElement, title: string): void {
  if (typeof el.hasAttribute === 'function' && el.hasAttribute('data-tip')) {
    if (el.getAttribute('data-tip') !== title) el.setAttribute('data-tip', title);
    return;
  }
  if (el.title !== title) el.title = title;
}

export function setStyleVar(el: HTMLElement, name: string, value: string): void {
  if (el.style.getPropertyValue(name) !== value) el.style.setProperty(name, value);
}

export function setHidden(el: HTMLElement, hidden: boolean): void {
  if (el.hidden !== hidden) el.hidden = hidden;
}

/** 切换某个「组」的类名（例如 status-*），用新的替换旧的。 */
export function setVariant(el: HTMLElement, prefix: string, value: string): void {
  const key = `__variant_${prefix}`;
  const rec = el as unknown as Record<string, string | undefined>;
  const prev = rec[key];
  if (prev === value) return;
  if (prev) el.classList.remove(`${prefix}${prev}`);
  el.classList.add(`${prefix}${value}`);
  rec[key] = value;
}

export function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** 播放入场动画（淡出 + 高度收拢）并移除元素。 */
export function animateOut(el: HTMLElement, done: () => void, ms = 260): void {
  if (prefersReducedMotion() || typeof el.animate !== 'function' || !el.isConnected) {
    done();
    return;
  }
  const height = el.offsetHeight;
  el.style.overflow = 'hidden';
  el.style.pointerEvents = 'none';
  const anim = el.animate(
    [
      { opacity: 1, height: `${height}px`, transform: 'translateX(0)' },
      { opacity: 0, height: `${height}px`, transform: 'translateX(-10px)', offset: 0.55 },
      { opacity: 0, height: '0px', marginTop: '0px', marginBottom: '0px', paddingTop: '0px', paddingBottom: '0px', transform: 'translateX(-10px)' },
    ],
    { duration: ms, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'forwards' },
  );
  anim.onfinish = done;
  anim.oncancel = done;
}

/** 给刚创建的元素标记入场动画（结束后移除该类）。 */
export function markEntering(el: HTMLElement): void {
  if (prefersReducedMotion()) return;
  el.classList.add('is-entering');
  el.addEventListener('animationend', () => el.classList.remove('is-entering'), { once: true });
}

export interface KeyedListOptions<T, E extends HTMLElement> {
  key(item: T): string;
  create(item: T): E;
  update(el: E, item: T): void;
  /** 是否播放入场/退场动画（默认：true）。 */
  animate?: boolean;
}

/**
 * 按键协调的列表：只创建、更新、重排和移除（带动画）发生变化的部分。
 * 正在退场的元素留在原位，直到动画结束。
 */
export class KeyedList<T, E extends HTMLElement = HTMLElement> {
  private nodes = new Map<string, E>();
  private leaving = new Map<string, E>();
  private initialized = false;

  constructor(
    readonly container: HTMLElement,
    private opts: KeyedListOptions<T, E>,
  ) {}

  get size(): number {
    return this.nodes.size;
  }

  get(key: string): E | undefined {
    return this.nodes.get(key);
  }

  keys(): IterableIterator<string> {
    return this.nodes.keys();
  }

  sync(items: readonly T[]): void {
    const animate = this.opts.animate !== false && this.initialized;
    const seen = new Set<string>();
    const next = new Set(items.map((item) => this.opts.key(item)));
    let cursor: ChildNode | null = this.container.firstChild;
    // 跳过正在退场或即将退场的节点：它们留在原地，不会「推挤」其他节点。
    const skipStale = () => {
      while (cursor && (this.isLeaving(cursor) || !next.has((cursor as HTMLElement).dataset?.key ?? ''))) cursor = cursor.nextSibling;
    };
    for (const item of items) {
      const k = this.opts.key(item);
      if (seen.has(k)) continue;
      seen.add(k);
      let el = this.nodes.get(k);
      if (!el) {
        const old = this.leaving.get(k);
        if (old) {
          // 在退场完成前又回来了：丢弃旧的并重新创建。
          old.getAnimations?.().forEach((a) => a.cancel());
          old.remove();
          this.leaving.delete(k);
        }
        el = this.opts.create(item);
        el.dataset.key = k;
        this.nodes.set(k, el);
        if (animate) markEntering(el);
      }
      this.opts.update(el, item);
      skipStale();
      if (cursor === el) cursor = el.nextSibling;
      else this.container.insertBefore(el, cursor);
    }
    for (const [k, el] of this.nodes) {
      if (seen.has(k)) continue;
      this.nodes.delete(k);
      if (!animate) {
        el.remove();
        continue;
      }
      this.leaving.set(k, el);
      el.classList.add('is-leaving');
      animateOut(el, () => {
        if (this.leaving.get(k) === el) this.leaving.delete(k);
        el.remove();
      });
    }
    this.initialized = true;
  }

  clear(): void {
    for (const el of this.nodes.values()) el.remove();
    for (const el of this.leaving.values()) el.remove();
    this.nodes.clear();
    this.leaving.clear();
    // 下一次填充是「从零开始」：不逐项播放入场动画。
    this.initialized = false;
  }

  private isLeaving(node: ChildNode): boolean {
    return node instanceof HTMLElement && node.classList.contains('is-leaving');
  }
}

/** 复制文本到剪贴板，并为没有 Clipboard API 的环境提供回退方案。 */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = h('textarea', { style: 'position:fixed;opacity:0;pointer-events:none' });
    ta.value = text;
    // 有模态窗口打开时，页面其余部分处于惰性状态（字段无法被选中）：所以放进模态里面。
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    (active?.closest('dialog[open]') ?? document.body).append(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    active?.focus();
    return ok;
  }
}

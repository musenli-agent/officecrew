// 城市中的打招呼（阶段 5）：含列表中 10 种问候的轮盘（只有 id；文字按观看者的
// 语言翻译输出）、接收者（卡片中选中的玩家或最近的那个）、头顶持续 5 秒的气泡，以及
// 本地限流（每 3 秒 1 次，每分钟 20 次：服务器在一分钟内拒绝 3 次后会关闭连接）。
// 模型是纯函数（有测试）；轮盘是 DOM（city/social.css 中的 `ui-city-wheel*` 类）。
import { tr } from '../../../../shared/i18n';
import { GREETINGS, greetingIcon, greetingLabel } from '../../../../shared/world/social-labels';
import { GREETING_IDS, type GreetingId } from '../../../../shared/world/protocol';
import { h, setText } from '../../ui/dom';

/** 气泡在头顶停留的时间（服务器也说 5 秒；以本地时钟为准）。 */
export const BALLOON_MS = 5_000;
/** 轮盘在多大范围（tile）内寻找可打招呼的人。 */
export const GREET_RANGE = 12;
/** 在此时间之内向我打过招呼的人排在轮盘首位（以便回应）。 */
export const REPLY_WINDOW_MS = 10_000;

/** 轮盘顺序（协议中的顺序）。 */
export const WHEEL: readonly GreetingId[] = GREETING_IDS;

/** 每个项目在轮盘上的位置：第一个在正上方，顺时针排列（从中心起的 px）。 */
export function wheelLayout(n: number, radius: number): Array<{ x: number; y: number; angle: number }> {
  const out: Array<{ x: number; y: number; angle: number }> = [];
  for (let i = 0; i < n; i++) {
    const angle = -Math.PI / 2 + (i / Math.max(1, n)) * Math.PI * 2;
    out.push({ x: Math.round(Math.cos(angle) * radius), y: Math.round(Math.sin(angle) * radius), angle });
  }
  return out;
}

/** 轮盘各项的快捷键：1–9 和 0（第 10 项）。 */
export function wheelKey(i: number): string {
  return i === 9 ? '0' : String(i + 1);
}

/** 某个按键对应的轮盘项（"1".."9"、"0"），或 -1。 */
export function wheelIndexOfKey(key: string): number {
  if (!/^[0-9]$/.test(key)) return -1;
  const i = key === '0' ? 9 : Number(key) - 1;
  return i < WHEEL.length ? i : -1;
}

/**
 * 问候发给谁：刚向我打过招呼的人（用于回应）、卡片中选中的玩家（如果
 * 还在这里）或 `range` tile 内最近的那个。null = 没有人。
 */
export function pickGreetTarget(
  me: { x: number; y: number },
  players: Iterable<{ id: string; x: number; y: number }>,
  opts: { selected?: string | null; replyTo?: string | null; range?: number } = {},
): string | null {
  const range = opts.range ?? GREET_RANGE;
  let best: string | null = null;
  let bestD = range * range;
  const ids = new Set<string>();
  for (const p of players) {
    ids.add(p.id);
    const d = (p.x - me.x) ** 2 + (p.y - me.y) ** 2;
    if (d <= bestD) {
      bestD = d;
      best = p.id;
    }
  }
  if (opts.replyTo && ids.has(opts.replyTo)) return opts.replyTo;
  if (opts.selected && ids.has(opts.selected)) return opts.selected;
  return best;
}

/** 进行中的气泡（按玩家），每个从到达这里起持续 BALLOON_MS。 */
export class BalloonBook {
  private readonly map = new Map<string, { id: GreetingId; at: number }>();

  add(playerId: string, greetingId: GreetingId, now: number): void {
    this.map.set(playerId, { id: greetingId, at: now });
  }

  /** 某个玩家当前的气泡（`t`：生命周期的 0..1），或 null。 */
  get(playerId: string, now: number): { id: GreetingId; t: number; age: number } | null {
    const b = this.map.get(playerId);
    if (!b) return null;
    const age = now - b.at;
    if (age >= BALLOON_MS || age < 0) {
      this.map.delete(playerId);
      return null;
    }
    return { id: b.id, t: age / BALLOON_MS, age };
  }

  get size(): number {
    return this.map.size;
  }

  ids(): string[] {
    return [...this.map.keys()];
  }

  clear(): void {
    this.map.clear();
  }
}

/** 本地限流：最多每 `gapMs` 一次，且每分钟 `perMinute` 次。 */
export class RateGate {
  private readonly times: number[] = [];

  constructor(
    private readonly perMinute: number,
    private readonly gapMs = 0,
  ) {}

  /** 还需等待多少（ms）才能再次发送；0 = 现在可以。 */
  wait(now: number): number {
    while (this.times.length && now - this.times[0]! >= 60_000) this.times.shift();
    const last = this.times[this.times.length - 1];
    let w = last === undefined ? 0 : Math.max(0, last + this.gapMs - now);
    if (this.times.length >= this.perMinute) w = Math.max(w, this.times[0]! + 60_000 - now);
    return w;
  }

  /** 尝试使用：现在可以则返回 true（并计入次数）。 */
  take(now: number): boolean {
    if (this.wait(now) > 0) return false;
    this.times.push(now);
    return true;
  }
}

/** 与收到的问候相匹配的回应（建议：回应时用轮盘的第一项）。 */
export function suggestedReply(got: GreetingId): GreetingId {
  switch (got) {
    case 'hello':
    case 'wave':
      return 'nice_to_meet';
    case 'nice_building':
    case 'congrats':
    case 'clap':
    case 'good_luck':
      return 'thanks';
    case 'coffee':
      return 'coffee';
    case 'bye':
      return 'bye';
    case 'thanks':
      return 'clap';
    case 'nice_to_meet':
      return 'wave';
  }
}

// ====================================================================== DOM：轮盘

export interface WheelTarget {
  id: string;
  name: string;
}

/**
 * 问候轮盘：围绕我的角色排成圆形的 10 个按钮，中间是接收者的名字，还有一个箭头
 * 指向那个人。点击、触摸或 1–9/0 选择；方向键改变高亮；Esc 关闭。
 */
export class GreetingWheel {
  readonly el: HTMLElement;
  private readonly ring: HTMLElement;
  private readonly center: HTMLElement;
  private readonly to: HTMLElement;
  private readonly hint: HTMLElement;
  private readonly arrow: HTMLElement;
  private readonly buttons: HTMLButtonElement[] = [];
  private target: WheelTarget | null = null;
  private focused = 0;
  private pick: ((id: GreetingId) => void) | null = null;

  constructor() {
    this.to = h('strong', { class: 'ui-city-wheel__to' });
    this.hint = h('span', { class: 'ui-city-wheel__hint' });
    this.arrow = h('span', { class: 'ui-city-wheel__arrow', attrs: { 'aria-hidden': 'true' } });
    this.center = h('div', { class: 'ui-city-wheel__center' }, h('span', { class: 'ui-city-wheel__label', text: tr('Cumprimentar') }), this.to, this.hint);
    this.ring = h('div', { class: 'ui-city-wheel__ring', role: 'menu', attrs: { 'aria-label': tr('Cumprimentos') } });
    const layout = wheelLayout(WHEEL.length, 96);
    WHEEL.forEach((id, i) => {
      const p = layout[i]!;
      const b = h(
        'button',
        {
          class: 'ui-city-wheel__item',
          type: 'button',
          role: 'menuitem',
          style: `--x:${p.x}px;--y:${p.y}px;--i:${i}`,
          attrs: { 'aria-label': `${greetingLabel(id)} (${wheelKey(i)})`, 'data-greeting': id },
          on: {
            click: () => this.choose(i),
            pointerenter: () => this.focus(i, false),
            focus: () => this.focus(i, false),
          },
        },
        h('span', { class: 'ui-city-wheel__emoji', text: greetingIcon(id), attrs: { 'aria-hidden': 'true' } }),
        h('span', { class: 'ui-city-wheel__key', text: wheelKey(i), attrs: { 'aria-hidden': 'true' } }),
      );
      this.buttons.push(b);
      this.ring.append(b);
    });
    this.el = h('div', { class: 'ui-city-wheel', hidden: true }, this.arrow, this.ring, this.center);
    this.el.addEventListener('pointerdown', (e) => {
      // 点击按钮之外的地方会关闭
      if (e.target === this.el) this.close();
    });
  }

  get open(): boolean {
    return !this.el.hidden;
  }

  get targetId(): string | null {
    return this.target?.id ?? null;
  }

  /** 以 `at`（窗口 px）为中心打开，指向 `toward`（窗口 px，可选）。 */
  show(target: WheelTarget, at: { x: number; y: number }, toward: { x: number; y: number } | null, first: GreetingId | null, onPick: (id: GreetingId) => void): void {
    this.target = target;
    this.pick = onPick;
    setText(this.to, target.name);
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const r = 132;
    const x = Math.max(r, Math.min(vw - r, at.x));
    const y = Math.max(r + 40, Math.min(vh - r, at.y));
    this.el.style.setProperty('--cx', `${Math.round(x)}px`);
    this.el.style.setProperty('--cy', `${Math.round(y)}px`);
    if (toward) {
      const a = Math.atan2(toward.y - y, toward.x - x);
      this.arrow.style.setProperty('--a', `${a}rad`);
      this.arrow.hidden = Math.hypot(toward.x - x, toward.y - y) < 30;
    } else this.arrow.hidden = true;
    this.el.hidden = false;
    this.el.classList.remove('is-in');
    void this.el.offsetWidth;
    this.el.classList.add('is-in');
    this.focus(Math.max(0, first ? WHEEL.indexOf(first) : 0), true);
  }

  close(): void {
    if (this.el.hidden) return;
    this.el.hidden = true;
    this.target = null;
    this.pick = null;
  }

  /** 轮盘打开时的按键：使用过则返回 true。 */
  key(e: KeyboardEvent): boolean {
    if (!this.open) return false;
    const i = wheelIndexOfKey(e.key);
    if (i >= 0) {
      this.choose(i);
      return true;
    }
    switch (e.key) {
      case 'Escape':
      case 'g':
      case 'G':
        this.close();
        return true;
      case 'ArrowRight':
      case 'ArrowDown':
        this.focus((this.focused + 1) % WHEEL.length, true);
        return true;
      case 'ArrowLeft':
      case 'ArrowUp':
        this.focus((this.focused + WHEEL.length - 1) % WHEEL.length, true);
        return true;
      case 'Enter':
      case ' ':
        this.choose(this.focused);
        return true;
    }
    return false;
  }

  private focus(i: number, move: boolean): void {
    this.focused = i;
    this.buttons.forEach((b, k) => b.classList.toggle('is-focus', k === i));
    const id = WHEEL[i]!;
    setText(this.hint, `${GREETINGS[id].icon} ${greetingLabel(id)}`);
    if (move) this.buttons[i]?.focus({ preventScroll: true });
  }

  private choose(i: number): void {
    const id = WHEEL[i];
    const cb = this.pick;
    if (!id || !cb) return;
    this.buttons[i]?.classList.add('is-picked');
    setTimeout(() => this.buttons[i]?.classList.remove('is-picked'), 300);
    this.close();
    cb(id);
  }
}

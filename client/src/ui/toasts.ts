// 可用区域右下角（feed 之上、抽屉左侧）的临时提示（toast）。
import type { Notice, NoticeLevel } from '../../../shared/types';
import { createAvatar } from './avatar';
import type { UiComponent, UiContext } from './context';
import { h, iconButton, prefersReducedMotion, setHidden, setText } from './dom';
import { ICONS } from './icons';
import { focusPermission } from './permission';
import { tr } from '../../../shared/i18n';

const MAX_VISIBLE = 4;
/** 这段时间内相同的提示合并为一条（带计数）。 */
const DEDUPE_MS = 20_000;
const LIFETIME: Record<NoticeLevel, number> = { info: 5_000, success: 6_000, warn: 9_000, alert: Infinity };

interface Toast {
  key: string;
  notice: Notice;
  el: HTMLElement;
  count: HTMLElement;
  /** 「回答」（有权限请求、可从办公区回答的 agent 的告警）。 */
  answer?: HTMLButtonElement;
  repeats: number;
  timer: ReturnType<typeof setTimeout> | null;
  remaining: number;
  startedAt: number;
}

export class Toasts implements UiComponent {
  readonly el: HTMLElement;
  private toasts: Toast[] = [];

  constructor(private ctx: UiContext) {
    this.el = h('div', { class: 'ui-toasts', attrs: { 'aria-live': 'polite', 'aria-relevant': 'additions', 'aria-label': tr('提醒') } });
    ctx.store.on('notice', (n) => this.push(n));
  }

  push(n: Notice): void {
    // 侧边栏筛选中隐藏的账号不产生提示，除了「需要你」（需要操作）。
    if (n.level !== 'alert') {
      if (n.agentId) {
        const agent = this.ctx.agent(n.agentId);
        const acc = agent?.account;
        if (acc && this.ctx.prefs.hiddenAccounts.includes(acc)) return;
        if (this.ctx.prefs.hiddenAgents.includes(n.agentId)) return;
        if (agent && this.ctx.prefs.hiddenRooms.includes(agent.roomId)) return;
      }
      if (n.roomId && this.ctx.prefs.hiddenRooms.includes(n.roomId)) return;
    }
    const key = `${n.level}|${n.agentId ?? ''}|${n.text}`;
    const dup = this.toasts.find((t) => t.key === key && n.at - t.notice.at < DEDUPE_MS);
    if (dup) {
      dup.repeats++;
      dup.notice = n;
      setText(dup.count, `×${dup.repeats}`);
      setHidden(dup.count, false);
      dup.el.classList.remove('is-bump');
      void dup.el.offsetWidth;
      dup.el.classList.add('is-bump');
      this.arm(dup, LIFETIME[n.level]);
      return;
    }
    // 同一 agent 的新告警会替换前一条。
    if (n.level === 'alert' && n.agentId) this.toasts.filter((t) => t.notice.level === 'alert' && t.notice.agentId === n.agentId).forEach((t) => this.dismiss(t));

    const toast = this.create(n, key);
    this.toasts.push(toast);
    this.el.prepend(toast.el);
    this.arm(toast, LIFETIME[n.level]);
    while (this.toasts.length > MAX_VISIBLE) {
      const victim = this.toasts.find((t) => t.notice.level !== 'alert') ?? this.toasts[0];
      this.dismiss(victim);
    }
  }

  /** agent 不再等待（或离开办公区）时，告警消失。 */
  render(): void {
    for (const t of [...this.toasts]) {
      if (t.notice.level !== 'alert' || !t.notice.agentId) continue;
      const a = this.ctx.agent(t.notice.agentId);
      if (!a || a.status !== 'waiting') this.dismiss(t);
      // 权限请求可能（通过 hook）晚于提示到达：它出现时快捷按钮再显示。
      else if (t.answer) setHidden(t.answer, !a.permission);
    }
  }

  private create(n: Notice, key: string): Toast {
    const agent = n.agentId ? this.ctx.agent(n.agentId) : undefined;
    const count = h('span', { class: 'ui-toast__count', hidden: true });
    const body = h(
      'button',
      { class: 'ui-toast__body', type: 'button', title: n.agentId || n.roomId ? tr('在办公室中显示') : '' },
      agent ? createAvatar(agent, 'xs') : null,
      h('span', { class: 'ui-toast__text', text: n.text }),
      count,
    );
    body.addEventListener('click', () => {
      if (n.agentId && this.ctx.agent(n.agentId)) this.ctx.select({ type: 'agent', id: n.agentId }, { focus: true });
      else if (n.roomId && this.ctx.store.room(n.roomId)) this.ctx.select({ type: 'room', id: n.roomId }, { focus: true });
    });
    const el = h('div', { class: `ui-toast ui-toast--${n.level}`, role: n.level === 'alert' ? 'alert' : 'status' }, body);
    const toast: Toast = { key, notice: n, el, count, repeats: 1, timer: null, remaining: 0, startedAt: 0 };
    if (n.level === 'alert' && n.agentId) {
      const id = n.agentId;
      toast.answer = h('button', { class: 'ui-toast__answer', type: 'button', text: tr('回复｜Responder'), title: tr('在办公室处理（批准、拒绝或回答问题）'), hidden: !agent?.permission, on: { click: () => focusPermission(this.ctx, id) } });
      el.append(toast.answer);
    }
    el.append(iconButton(ICONS.close, tr('忽略通知'), () => this.dismiss(toast), 'ui-icon-btn--sm ui-toast__close'));
    // 鼠标悬停时暂停存活时间。
    el.addEventListener('mouseenter', () => this.pause(toast));
    el.addEventListener('mouseleave', () => this.arm(toast, toast.remaining));
    return toast;
  }

  private arm(t: Toast, ms: number): void {
    if (t.timer) clearTimeout(t.timer);
    t.timer = null;
    t.remaining = ms;
    if (!Number.isFinite(ms)) return;
    t.startedAt = Date.now();
    t.timer = setTimeout(() => this.dismiss(t), ms);
  }

  private pause(t: Toast): void {
    if (!t.timer) return;
    clearTimeout(t.timer);
    t.timer = null;
    t.remaining = Math.max(1_500, t.remaining - (Date.now() - t.startedAt));
  }

  private dismiss(t: Toast): void {
    const i = this.toasts.indexOf(t);
    if (i < 0) return;
    this.toasts.splice(i, 1);
    if (t.timer) clearTimeout(t.timer);
    t.el.classList.add('is-leaving');
    const done = () => t.el.remove();
    if (typeof t.el.animate !== 'function' || prefersReducedMotion()) return done();
    const anim = t.el.animate(
      [
        { opacity: 1, transform: 'translateX(0)', height: `${t.el.offsetHeight}px` },
        { opacity: 0, transform: 'translateX(24px)', height: `${t.el.offsetHeight}px`, offset: 0.6 },
        { opacity: 0, transform: 'translateX(24px)', height: '0px', marginBottom: '0px' },
      ],
      { duration: 280, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'forwards' },
    );
    anim.onfinish = done;
  }
}

// 活动 feed（底部可收起面板）：办公区最近的事件，从最早到最新。
import { partsKey } from '../../../shared/appearance';
import type { AgentInfo, FeedItem } from '../../../shared/types';
import { createAvatar, createAvatarPlaceholder, updateAvatar } from './avatar';
import type { UiComponent, UiContext } from './context';
import { h, KeyedList, setAttr, setHidden, setText, setTitle } from './dom';
import { formatClock } from './format';
import { ICONS } from './icons';
import { shellDoneKind } from './model';
import { officeIsEmpty } from './overlays';
import { createAccountChip, updateAccountChip } from './widgets';
import { tr } from '../../../shared/i18n';

const VISIBLE = 50;

type AgentMeta = Pick<AgentInfo, 'seed' | 'look' | 'kind' | 'account' | 'parts'>;

export class FeedPanel implements UiComponent {
  readonly el: HTMLElement;
  private list: HTMLElement;
  private rows: KeyedList<FeedItem>;
  private items: FeedItem[] = [];
  private pending: FeedItem[] = [];
  private pendingCounts = new Map<string | undefined, number>();
  private hovering = false;
  private scrolledUp = false;
  private newPill: HTMLButtonElement;
  private ticker: HTMLElement;
  private toggleBtn: HTMLButtonElement;
  private empty: HTMLElement;
  private filterNote: HTMLElement;
  /** 有事件被保存的 agent 的外观/账号（agent 离开后 feed 仍然保留）。 */
  private meta = new Map<string, AgentMeta>();

  constructor(private ctx: UiContext) {
    this.list = h('ol', { class: 'ui-feed__list', role: 'log', attrs: { 'aria-label': tr('最近事件'), 'aria-live': 'off' } });
    this.rows = new KeyedList<FeedItem>(this.list, {
      key: (f) => f.id,
      create: (f) => this.createRow(f),
      update: (li, f) => this.updateRow(li, f),
    });
    this.empty = h('p', { class: 'ui-feed__empty', text: tr('智能体产生事件后会立即显示在这里。') });
    this.newPill = h('button', { class: 'ui-feed__new', type: 'button', hidden: true, on: { click: () => this.resume() } });
    this.ticker = h('span', { class: 'ui-feed__ticker', attrs: { 'aria-hidden': 'true' } });
    this.filterNote = h('span', { class: 'ui-feed__filter', hidden: true });
    this.toggleBtn = h('button', { class: 'ui-icon-btn ui-icon-btn--sm', type: 'button', on: { click: () => ctx.togglePanel('feed') } });
    const scroller = h('div', { class: 'ui-feed__scroll' }, this.list, this.empty);
    scroller.addEventListener('scroll', () => {
      this.scrolledUp = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 24;
      if (!this.scrolledUp && !this.hovering) this.flushSoon();
    });
    this.el = h(
      'section',
      { class: 'ui-panel ui-feed', attrs: { 'aria-label': tr('活动动态'), id: 'ui-feed' } },
      h(
        'div',
        { class: 'ui-feed__head' },
        h('button', { class: 'ui-feed__title', type: 'button', on: { click: () => ctx.togglePanel('feed') } }, h('h2', { text: tr('活动') }), this.filterNote, this.ticker),
        this.newPill,
        this.toggleBtn,
      ),
      scroller,
    );
    // 鼠标悬停在列表上时暂停滚动。
    scroller.addEventListener('mouseenter', () => (this.hovering = true));
    scroller.addEventListener('mouseleave', () => {
      this.hovering = false;
      this.flushSoon();
    });

    ctx.store.on('feed', (fresh) => {
      this.appendPending(fresh);
      ctx.invalidate();
    });
    this.appendPending(ctx.store.feed.slice(-VISIBLE));
    // 办公区里结束的对局和下注（社交生活）作为本地事件进入 feed。
    ctx.world.onSocialEvent?.((e) => {
      const a = ctx.agent(e.agentId);
      if (!a) return;
      this.appendPending([{
        id: e.id,
        agentId: a.id,
        roomId: a.roomId,
        agentName: a.name,
        roomName: e.place,
        account: a.account,
        activity: { id: e.id, kind: 'other', icon: e.icon, text: e.text, at: e.at },
      }]);
      ctx.invalidate();
    });
  }

  render(): void {
    for (const a of this.ctx.store.snapshot?.agents ?? []) {
      const m = this.meta.get(a.id);
      if (!m || m.seed !== a.seed || m.account !== a.account || partsKey(m.parts) !== partsKey(a.parts)) {
        this.meta.set(a.id, { seed: a.seed, look: a.look, kind: a.kind, account: a.account, parts: a.parts });
      }
    }
    const open = this.ctx.isPanelOpen('feed');
    const paused = this.hovering || this.scrolledUp;
    if (this.pending.length && (!paused || !open)) this.flush();
    this.pruneMeta();

    // 侧边栏的账号过滤、设置里关掉的办公室/员工：对 feed 同样有效。
    const hidden = this.ctx.prefs.hiddenAccounts;
    const filtering = hidden.length > 0 || (this.ctx.prefs.hiddenRooms?.length ?? 0) > 0 || (this.ctx.prefs.hiddenAgents?.length ?? 0) > 0;
    const visible = filtering ? this.items.filter((f) => this.visible(f)) : this.items;
    const pending = filtering ? this.pending.filter((f) => this.visible(f)) : this.pending;
    let newCount = 0;
    for (const [account, count] of this.pendingCounts) if (!account || !hidden.includes(account)) newCount += count;
    setHidden(this.newPill, !(paused && newCount > 0 && open));
    if (newCount) setText(this.newPill, newCount === 1 ? tr('1 条新动态') : tr('{0} 条新动态', [Math.min(newCount, 99)]));
    // 空办公区：中央卡片已经解释了；feed 只显示之前的记录。
    setHidden(this.empty, visible.length > 0 || officeIsEmpty(this.ctx));
    setText(
      this.empty,
      filtering && this.items.length > 0 ? tr('所选账号暂无事件。') : tr('智能体产生事件后会立即显示在这里。'),
    );
    setHidden(this.filterNote, !filtering);
    if (filtering) {
      const names = hidden.map((id) => this.ctx.account(id)?.name ?? id);
      setText(this.filterNote, 'filtrado');
      setTitle(this.filterNote, tr('已隐藏 {0}（侧栏筛选）', [names.join(', ')]));
    }

    const latest = pending[pending.length - 1] ?? visible[visible.length - 1];
    setText(this.ticker, latest ? `${latest.agentName}: ${latest.activity.icon} ${latest.activity.text}` : '');
    this.toggleBtn.innerHTML = open ? ICONS.chevronDown : ICONS.chevronUp;
    const label = open ? tr('收起动态（]）') : tr('展开动态（]）');
    setAttr(this.toggleBtn, 'aria-label', label);
    setTitle(this.toggleBtn, label);
    setAttr(this.toggleBtn, 'aria-expanded', String(open));

    // 账号的颜色/名字可能变了（或过滤器变了）：更新可见的行。
    if (open) this.rows.sync(visible);
  }

  /** 事件所属账号：条目自身的账号（较新服务器），或已出现的 agent 的账号。 */
  private accountOf(f: FeedItem): string | undefined {
    return f.account ?? this.meta.get(f.agentId)?.account ?? this.ctx.agent(f.agentId)?.account;
  }

  private visible(f: FeedItem): boolean {
    const acc = this.accountOf(f);
    if (acc && this.ctx.prefs.hiddenAccounts.includes(acc)) return false;
    if (this.ctx.prefs.hiddenRooms?.includes(f.roomId)) return false;
    if (this.ctx.prefs.hiddenAgents?.includes(f.agentId)) return false;
    return true;
  }

  private appendPending(fresh: FeedItem[]): void {
    // 按账号的计数在丢弃较早的待处理项后仍然保留。
    for (const f of fresh) {
      const account = this.accountOf(f);
      this.pendingCounts.set(account, (this.pendingCounts.get(account) ?? 0) + 1);
    }
    this.pending.push(...fresh.slice(-VISIBLE));
    this.pending = this.pending.slice(-VISIBLE);
    this.pruneMeta();
  }

  /** 忘掉已离开办公区且没有保存事件的 agent。 */
  private pruneMeta(): void {
    const needed = new Set([...this.items, ...this.pending].map((f) => f.agentId));
    for (const a of this.ctx.store.snapshot?.agents ?? []) needed.add(a.id);
    for (const id of this.meta.keys()) if (!needed.has(id)) this.meta.delete(id);
  }

  private flush(): void {
    const known = new Set(this.items.map((f) => f.id));
    for (const f of this.pending) if (!known.has(f.id)) this.items.push(f);
    this.pending = [];
    this.pendingCounts.clear();
    this.items = this.items.slice(-VISIBLE);
    this.pruneMeta();
    this.rows.sync(this.ctx.prefs.hiddenAccounts.length ? this.items.filter((f) => this.visible(f)) : this.items);
    const scroller = this.list.parentElement!;
    requestAnimationFrame(() => {
      scroller.scrollTop = scroller.scrollHeight;
    });
  }

  private flushSoon(): void {
    this.scrolledUp = false;
    this.ctx.invalidate();
  }

  private resume(): void {
    this.hovering = false;
    this.scrolledUp = false;
    this.flush();
    this.ctx.invalidate();
  }

  private createRow(f: FeedItem): HTMLElement {
    const m = this.meta.get(f.agentId) ?? this.metaFromStore(f.agentId);
    const avatar = m ? createAvatar(m, 'xs') : createAvatarPlaceholder('xs');
    const btn = h(
      'button',
      { class: 'ui-feed__row', type: 'button' },
      h('time', { class: 'ui-feed__time' }),
      avatar,
      h('span', { class: 'ui-feed__who' }),
      createAccountChip('sm'),
      h('span', { class: 'ui-feed__room' }),
      h('span', { class: 'ui-feed__icon', attrs: { 'aria-hidden': 'true' } }),
      h('span', { class: 'ui-feed__text' }),
    );
    btn.addEventListener('click', () => {
      if (this.ctx.agent(f.agentId)) this.ctx.select({ type: 'agent', id: f.agentId }, { focus: true });
      else if (this.ctx.store.room(f.roomId)) this.ctx.select({ type: 'room', id: f.roomId }, { focus: true });
    });
    return h('li', { class: 'ui-feed__item' }, btn);
  }

  private updateRow(li: HTMLElement, f: FeedItem): void {
    const btn = li.firstElementChild as HTMLElement;
    const [time, avatar, who, chip, room, icon, text] = btn.children as unknown as HTMLElement[];
    const m = this.meta.get(f.agentId);
    setText(time, formatClock(f.activity.at));
    setAttr(time, 'datetime', new Date(f.activity.at).toISOString());
    if (m) updateAvatar(avatar, m, 'xs');
    setText(who, f.agentName);
    const acc = this.accountOf(f);
    updateAccountChip(chip, acc ? this.ctx.account(acc) : undefined, acc ?? '');
    setHidden(chip, !acc);
    setText(room, f.roomName);
    setText(icon, f.activity.icon);
    setText(text, f.activity.text);
    li.classList.toggle('is-error', !!f.activity.error);
    li.classList.toggle('is-social', f.id.startsWith('social:'));
    // shell 结束（✅ 已完成 / ❌ 失败或被中断）：该行有独立高亮。
    const done = shellDoneKind(f.activity);
    li.classList.toggle('is-shell-ok', done === 'ok');
    li.classList.toggle('is-shell-fail', done === 'fail');
    const present = !!this.ctx.agent(f.agentId);
    li.classList.toggle('is-gone', !present);
    setTitle(btn, `${formatClock(f.activity.at)} · ${f.agentName} em ${f.roomName}\n${f.activity.text}${f.activity.detail ? `\n${f.activity.detail}` : ''}`);
  }

  private metaFromStore(id: string): AgentMeta | undefined {
    const a = this.ctx.agent(id);
    if (!a) return undefined;
    const m = { seed: a.seed, look: a.look, kind: a.kind, account: a.account, parts: a.parts };
    this.meta.set(id, m);
    return m;
  }
}

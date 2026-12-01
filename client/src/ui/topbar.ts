// 顶栏：品牌、连接状态、计数器、按账号用量和控制按钮。
import { access } from '../net/access';
import { SpawnPanel } from './spawn';
import type { UiComponent, UiContext } from './context';
import { enableHoverHint, h, iconButton, setAttr, setHidden, setText, setTitle, setVariant } from './dom';
import { formatDuration, formatInt } from './format';
import { FALLBACK_MARK, ICONS } from './icons';
import { computeCounters, shellLine, shellWaitIn, shellWaitingAgents, type Counters } from './model';
import { waitingQueue, type WaitingQueueItem } from './ops';
import { TIMELAPSE_ICONS } from './timelapse';
import { focusPermission, permissionAgents } from './permission';
import { UsageCards } from './usage';
import { VersionChip } from './version';
import { filterOfficeSnapshot } from './visibility';
import { wordmark } from './widgets';
import { getLocale, tr } from '../../../shared/i18n';

interface CounterRefs {
  el: HTMLElement;
  value: HTMLElement;
  label: HTMLElement;
}

/** 固定计数器（shell 计数器单独处理：只在有 shell 运行时出现）。 */
const COUNTERS: { key: Exclude<keyof Counters, 'shells'>; singular: string; plural: string; hint: string }[] = [
  { key: 'rooms', singular: tr('个房间'), plural: tr('个房间｜salas'), hint: tr('已打开的房间（每个项目一个）') },
  { key: 'agents', singular: tr('智能体｜agente'), plural: tr('个智能体'), hint: tr('办公室中的智能体（主智能体和子智能体）') },
  { key: 'working', singular: tr('工作中｜trabalhando'), plural: tr('工作中｜trabalhando'), hint: tr('正在处理请求的智能体') },
  { key: 'subagents', singular: tr('个子智能体'), plural: tr('个子智能体｜subagentes'), hint: tr('活跃子智能体') },
  { key: 'waiting', singular: tr('需要你处理｜precisa de você'), plural: tr('需要你处理｜precisam de você'), hint: tr('等待你在终端回复的智能体') },
];
const WAITING_HINT = COUNTERS.find((c) => c.key === 'waiting')!.hint;

export class TopBar implements UiComponent {
  readonly el: HTMLElement;
  private pill: HTMLElement;
  private pillText: HTMLElement;
  private demoBadge: HTMLElement;
  /** 品牌下方的行（连接、版本、徽标）：OfficeCrew World 的 chip 放在这里（ui/index.ts）。 */
  private status: HTMLElement;
  private counters = new Map<keyof Counters, CounterRefs>();
  private shellsBtn: HTMLButtonElement;
  /** shell 按钮的下一个 agent（连续点击会遍历所有等待者，从等待最久的开始）。 */
  private shellCursor = 0;
  private usage: UsageCards;
  private version: VersionChip;
  private hadOpen = false;
  private sidebarBtn: HTMLButtonElement;
  private feedBtn: HTMLButtonElement;
  private timelapseBtn: HTMLButtonElement;
  readonly settingsBtn: HTMLButtonElement;
  /** 打开 OfficeCrew World 窗口（在设置旁边）；由窗口自己决定何时出现。 */
  readonly worldBtn: HTMLButtonElement;
  private readonly spawnBtn: HTMLButtonElement;
  private readonly spawnPanel: SpawnPanel;
  private readonly waitingMenu: HTMLElement;
  private readonly waitingList: HTMLElement;
  private readonly waitingEmpty: HTMLElement;
  private waitingKey = '';
  /** 面板按钮组（feed、OfficeCrew World、设置、帮助）；历史按钮也放在这里（ui/index.ts）。 */
  readonly panelGroup: HTMLElement;

  constructor(private ctx: UiContext) {
    // 品牌：项目 logo 存在时用它；否则用像素大楼。
    const mark = h('span', { class: 'ui-brand__mark' });
    const logo = h('img', { attrs: { src: '/assets/brand/logo-mark.png', srcset: '/assets/brand/logo-mark@4x.png 4x', alt: '', width: 32, height: 32, draggable: 'false' } });
    logo.addEventListener('error', () => {
      mark.innerHTML = FALLBACK_MARK;
    });
    mark.append(logo);

    this.pillText = h('span', { class: 'ui-pill__text' });
    this.pill = h('span', { class: 'ui-pill', role: 'status', attrs: { 'aria-live': 'polite' } }, h('span', { class: 'ui-pill__dot' }), this.pillText);
    this.demoBadge = h('button', {
      class: 'ui-demo-badge',
      type: 'button',
      text: tr('演示'),
      hidden: true,
      attrs: { 'aria-label': tr('点击关闭演示模式'), 'data-tip': tr('点击关闭演示模式') },
      on: { click: () => void this.turnOffDemo() },
    });

    const counterWrap = h('div', { class: 'ui-counters', role: 'group', attrs: { 'aria-label': tr('办公室概览') } });
    for (const c of COUNTERS) {
      const value = h('span', { class: 'ui-counter__value', text: '0' });
      const label = h('span', { class: 'ui-counter__label', text: c.plural });
      let el: HTMLElement;
      if (c.key === 'waiting') {
        // 小屏幕上标签消失，只留下举手图标。
        const icon = h('span', { class: 'ui-counter__icon', attrs: { 'aria-hidden': 'true' } });
        icon.innerHTML = ICONS.hand;
        el = h(
          'button',
          {
            class: 'ui-counter ui-counter--waiting',
            type: 'button',
            title: tr('{0}。点击打开名单。', [c.hint]),
            attrs: { 'aria-haspopup': 'dialog', 'aria-expanded': 'false' },
            on: { click: () => this.toggleWaitingMenu() },
          },
          icon,
          value,
          label,
        );
      } else {
        el = h('div', { class: `ui-counter ui-counter--${c.key}`, title: c.hint }, value, label);
      }
      this.counters.set(c.key, { el, value, label });
      counterWrap.append(el);
    }

    // 「⏳ N shells」：在子 agent 和「需要你」之间；没有 shell 运行时消失。
    {
      const icon = h('span', { class: 'ui-counter__icon ui-hourglass', attrs: { 'aria-hidden': 'true' } });
      icon.innerHTML = ICONS.hourglass;
      const value = h('span', { class: 'ui-counter__value', text: '0' });
      const label = h('span', { class: 'ui-counter__label', text: 'shells' });
      this.shellsBtn = h(
        'button',
        { class: 'ui-counter ui-counter--shells', type: 'button', hidden: true, on: { click: () => this.focusNextShell() } },
        icon,
        h('span', { class: 'ui-counter__stack' }, value, label),
      );
      this.counters.set('shells', { el: this.shellsBtn, value, label });
      counterWrap.insertBefore(this.shellsBtn, this.counters.get('waiting')!.el);
    }

    this.usage = new UsageCards(ctx);

    this.sidebarBtn = iconButton(ICONS.sidebar, tr('侧栏（[）'), () => ctx.togglePanel('sidebar'), 'ui-btn-sidebar');
    this.feedBtn = iconButton(ICONS.feed, tr('活动动态：智能体刚刚做了什么（]）'), () => ctx.togglePanel('feed'), 'ui-btn-feed');
    this.timelapseBtn = iconButton(TIMELAPSE_ICONS.timelapse, tr('回放：重播这一天（L）'), () => ctx.toggleTimelapse(), 'ui-btn-timelapse');
    // OfficeCrew World：一直隐藏，直到它的窗口（ui/world/world-dialog.ts）说明已配置世界服务器。
    this.worldBtn = iconButton(ICONS.city, tr('OfficeCrew World'), () => ctx.toggleWorld(), 'ui-btn-world');
    this.worldBtn.setAttribute('aria-haspopup', 'dialog');
    this.worldBtn.hidden = true;
    this.settingsBtn = iconButton(ICONS.settings, tr('设置'), () => ctx.toggleSettings());
    this.settingsBtn.setAttribute('aria-haspopup', 'dialog');
    this.spawnPanel = new SpawnPanel(ctx);
    ctx.root.append(this.spawnPanel.el);
    this.spawnBtn = iconButton(ICONS.newAgent, tr('新建智能体：在电脑上启动 Claude Code 会话'), () => this.spawnPanel.toggle(this.spawnBtn), 'ui-btn-spawn');
    this.spawnBtn.setAttribute('aria-haspopup', 'dialog');
    this.spawnBtn.hidden = true;
    this.version = new VersionChip(ctx, this.settingsBtn);
    this.status = h('div', { class: 'ui-topbar__status' }, this.pill, this.version.el, this.demoBadge);
    const viewGroup = h(
      'div',
      { class: 'ui-btn-group', role: 'group', attrs: { 'aria-label': tr('镜头') } },
      iconButton(ICONS.overview, tr('全景：查看整栋办公室（O）'), () => ctx.camera('overview')),
      iconButton(ICONS.zoomOut, tr('缩小（−）'), () => ctx.camera('zoomOut')),
      iconButton(ICONS.zoomIn, tr('放大（+）'), () => ctx.camera('zoomIn')),
    );
    const panelGroup = h(
      'div',
      { class: 'ui-btn-group', role: 'group', attrs: { 'aria-label': tr('面板') } },
      this.spawnBtn,
      this.timelapseBtn,
      this.feedBtn,
      this.worldBtn,
      this.settingsBtn,
      iconButton(ICONS.help, tr('帮助：快捷键和用法（?）'), () => ctx.openHelp()),
    );
    this.panelGroup = panelGroup;

    this.waitingEmpty = h('p', { class: 'ui-muted ui-small', text: tr('没有需要你处理的智能体') });
    this.waitingList = h('div', { class: 'ui-waiting__list' });
    const waitingClose = iconButton(ICONS.close, tr('关闭'), () => this.hideWaitingMenu(), 'ui-icon-btn--sm');
    this.waitingMenu = h(
      'div',
      { class: 'ui-popover ui-waiting-menu', role: 'dialog', tabIndex: -1, attrs: { 'aria-label': tr('需要你处理的智能体'), id: 'ui-waiting-menu', popover: 'auto' } },
      h('div', { class: 'ui-popover__head' }, h('h2', { text: tr('需要你处理的智能体') }), waitingClose),
      this.waitingEmpty,
      this.waitingList,
    );
    this.waitingMenu.addEventListener('toggle', () => {
      const waiting = this.counters.get('waiting')!.el;
      setAttr(waiting, 'aria-expanded', String(this.waitingMenuOpen));
      this.ctx.root.classList.toggle('has-popover', this.waitingMenuOpen);
    });
    ctx.root.append(this.waitingMenu);

    this.el = h(
      'header',
      { class: 'ui-topbar', role: 'banner' },
      h(
        'div',
        { class: 'ui-topbar__left' },
        this.sidebarBtn,
        h(
          'div',
          { class: 'ui-brand' },
          mark,
          h('div', { class: 'ui-brand__text' }, wordmark(), this.status),
        ),
      ),
      counterWrap,
      this.usage.el,
      h('div', { class: 'ui-topbar__right' }, viewGroup, panelGroup),
    );
    for (const btn of this.el.querySelectorAll<HTMLElement>('.ui-topbar__right .ui-icon-btn')) enableHoverHint(btn);
  }

  /** 在品牌状态行版本号之后追加一个徽标（例如 OfficeCrew World 的 chip）。 */
  addStatus(el: HTMLElement): void {
    this.status.append(el);
  }

  /** 世界按钮（切换场景），在 Timelapse 旁边。 */
  addSceneButton(btn: HTMLElement): void {
    enableHoverHint(btn);
    this.panelGroup.insertBefore(btn, this.timelapseBtn);
  }

  /** 在面板组开头追加一个专属窗口按钮（例如「我的一天」）。 */
  addPanelButton(btn: HTMLElement): void {
    enableHoverHint(btn);
    this.panelGroup.prepend(btn);
  }

  /** 镜头按钮组最前：办公室 / 看板。 */
  addViewButton(btn: HTMLElement): void {
    const group = this.el.querySelector('.ui-topbar__right .ui-btn-group');
    group?.prepend(btn);
  }

  render(): void {
    const { store } = this.ctx;
    const snap = store.snapshot;

    // 连接。
    const conn = store.connection;
    if (conn === 'open') this.hadOpen = true;
    const label =
      conn === 'open' ? tr('已连接') : conn === 'mock' ? tr('模拟') : conn === 'closed' ? tr('已断开') : this.hadOpen ? tr('正在重新连接…｜Reconectando…') : tr('正在连接…');
    setText(this.pillText, label);
    setVariant(this.pill, 'is-', conn);
    setTitle(
      this.pill,
      conn === 'mock'
        ? tr('浏览器中的模拟数据（?mock=1）')
        : conn === 'open'
          ? tr('正在实时接收服务器事件')
          : tr('未连接到 OfficeCrew 服务器'),
    );
    setHidden(this.demoBadge, !(conn === 'open' && snap?.meta.demo));

    // 计数器。
    const now = this.ctx.now();
    const view = snap ? filterOfficeSnapshot(snap, this.ctx.prefs) : snap;
    const c = computeCounters(view, now);
    for (const def of COUNTERS) {
      const refs = this.counters.get(def.key)!;
      const n = c[def.key];
      setText(refs.value, formatInt(n));
      setText(refs.label, n === 1 ? def.singular : def.plural);
      setAttr(refs.el, 'aria-label', `${formatInt(n)} ${n === 1 ? def.singular : def.plural}`);
    }
    const waiting = this.counters.get('waiting')!.el as HTMLButtonElement;
    waiting.classList.toggle('is-active', c.waiting > 0);
    waiting.disabled = c.waiting === 0;
    // 可以在这里回答的请求（权限 hook：权限和提问）：提示中说明有几个。
    const answerable = permissionAgents(view?.agents ?? []).length;
    waiting.classList.toggle('has-answer', answerable > 0);
    setTitle(
      waiting,
      answerable
        ? tr('{0}。{1}在此回答：点击打开名单（P 键逐个跳转）。', [WAITING_HINT, answerable === 1 ? tr('1 个请求（权限或问题）可以') : tr('{0} 个请求（权限或问题）可以', [answerable])])
        : tr('{0}。点击打开名单。', [WAITING_HINT]),
    );
    if (this.waitingMenuOpen) this.renderWaitingMenu();
    this.renderShells(c.shells, now);

    this.usage.render();
    this.version.render();
    setHidden(this.spawnBtn, !access().spawn || store.mock || store.replaying);

    this.sidebarBtn.setAttribute('aria-pressed', String(this.ctx.isPanelOpen('sidebar')));
    this.feedBtn.setAttribute('aria-pressed', String(this.ctx.isPanelOpen('feed')));
    this.timelapseBtn.setAttribute('aria-pressed', String(this.ctx.isTimelapseOpen()));
    setHidden(this.timelapseBtn, store.mock);
  }

  private renderShells(n: number, now: number): void {
    const refs = this.counters.get('shells')!;
    setHidden(this.shellsBtn, n === 0);
    if (n === 0) {
      this.shellCursor = 0;
      return;
    }
    const snap = this.ctx.store.snapshot;
    const all = snap ? filterOfficeSnapshot(snap, this.ctx.prefs).agents : [];
    const agents = shellWaitingAgents(all, now);
    setText(refs.value, formatInt(n));
    setText(refs.label, getLocale() === 'zh-CN' ? tr('命令') : n === 1 ? 'shell' : 'shells');
    const who = agents.length === 1 ? agents[0].name : tr('{0} 个智能体', [formatInt(agents.length)]);
    setAttr(refs.el, 'aria-label', tr('{0} {1}；{2} 正在等待。前往下一个。', [formatInt(n), n === 1 ? tr('个命令运行中') : tr('个命令运行中｜shells rodando'), who]));
    // 提示：谁在等什么，从等待最久的开始。
    const lines = agents.slice(0, 6).map((a) => {
      const w = shellWaitIn(a, all, now)!;
      return `${a.name}: ${shellLine(w, now).label} (${formatDuration(now - w.since)})`;
    });
    if (agents.length > 6) lines.push(tr('…还有 {0} 个', [agents.length - 6]));
    setTitle(refs.el, tr(`命令运行中：{0}命令完成。
{1}
点击前往{2}。`, [agents.length === 1 ? tr('智能体正在等待') : tr('智能体正在等待｜os agentes esperam'), lines.join('\n'), agents.length > 1 ? tr('每个请求') : tr('该请求')]));
  }

  private focusNextShell(): void {
    const agents = shellWaitingAgents(this.ctx.store.snapshot?.agents ?? [], this.ctx.now());
    if (!agents.length) return;
    // 如果当前项已选中，则跳到队列中的下一个。
    const sel = this.ctx.selection();
    let i = this.shellCursor % agents.length;
    if (sel?.type === 'agent' && agents[i].id === sel.id) i = (i + 1) % agents.length;
    this.shellCursor = i + 1;
    this.ctx.select({ type: 'agent', id: agents[i].id }, { focus: true });
  }

  private async turnOffDemo(): Promise<void> {
    if (!this.ctx.store.liveSnapshot?.meta.demo) return;
    try {
      const ok = await this.ctx.store.setDemo(false);
      this.ctx.announce(ok ? tr('演示模式已关闭。') : tr('无法切换演示模式。'));
    } catch {
      this.ctx.announce(tr('无法连接服务器。'));
    } finally {
      this.ctx.invalidate();
    }
  }

  private get waitingMenuOpen(): boolean {
    try {
      return this.waitingMenu.matches(':popover-open');
    } catch {
      return this.waitingMenu.classList.contains('is-open');
    }
  }

  private toggleWaitingMenu(): void {
    if (this.waitingMenuOpen) return this.hideWaitingMenu();
    const snap = this.ctx.store.snapshot;
    const items = waitingQueue(snap ? filterOfficeSnapshot(snap, this.ctx.prefs).agents : []);
    if (!items.length) return;
    this.renderWaitingMenu(items);
    const waiting = this.counters.get('waiting')!.el;
    const r = waiting.getBoundingClientRect();
    const width = 300;
    const left = Math.min(Math.max(8, r.left), Math.max(8, innerWidth - width - 8));
    this.waitingMenu.style.top = `${Math.round(r.bottom + 8)}px`;
    this.waitingMenu.style.left = `${Math.round(left)}px`;
    this.waitingMenu.style.right = 'auto';
    if (typeof this.waitingMenu.showPopover === 'function') this.waitingMenu.showPopover();
    else this.waitingMenu.classList.add('is-open');
    setAttr(waiting, 'aria-expanded', 'true');
    this.ctx.root.classList.add('has-popover');
  }

  private hideWaitingMenu(): void {
    if (typeof this.waitingMenu.hidePopover === 'function' && this.waitingMenuOpen) this.waitingMenu.hidePopover();
    this.waitingMenu.classList.remove('is-open');
    setAttr(this.counters.get('waiting')!.el, 'aria-expanded', 'false');
    this.ctx.root.classList.remove('has-popover');
    this.waitingKey = '';
  }

  private renderWaitingMenu(
    items = waitingQueue(this.ctx.store.snapshot ? filterOfficeSnapshot(this.ctx.store.snapshot, this.ctx.prefs).agents : []),
  ): void {
    setHidden(this.waitingEmpty, items.length > 0);
    const key = items.map((i) => `${i.id}|${i.reason}|${i.answerable ? 1 : 0}`).join(';');
    if (key !== this.waitingKey) {
      this.waitingKey = key;
      this.waitingList.replaceChildren(...items.map((item) => this.waitingRow(item)));
    }
    if (!items.length) this.hideWaitingMenu();
  }

  private waitingRow(item: WaitingQueueItem): HTMLButtonElement {
    return h(
      'button',
      {
        class: `ui-waiting__item${item.answerable ? ' is-answer' : ''}`,
        type: 'button',
        on: {
          click: () => {
            this.hideWaitingMenu();
            if (item.answerable) focusPermission(this.ctx, item.id);
            else this.ctx.select({ type: 'agent', id: item.id }, { focus: true });
          },
        },
      },
      h('span', { class: 'ui-waiting__name', text: item.name }),
      h('span', { class: 'ui-waiting__reason', text: item.reason }),
    );
  }
}

// 详情抽屉（右侧）：选中的 agent 或房间。Codex 的 agent：显示「Codex」徽标、它自己的文案（在哪里
// 回答、终端、用批准策略取代权限模式、没有成本）以及 Codex hooks 的提示。
import type { Activity, AgentInfo, FeedItem, RoomInfo, ShellJob, TaskItem } from '../../../shared/types';
import { roomTheme } from '../art';
import { createAvatarPlaceholder, updateAvatar } from './avatar';
import { CharacterEditor } from './character-editor';
import { MessageComposer } from './composer';
import type { UiComponent, UiContext } from './context';
import { copyText, h, iconButton, KeyedList, setAttr, setHidden, setStyleVar, setText, setTitle, setVariant } from './dom';
import {
  formatClock,
  formatDateTime,
  formatDuration,
  formatElapsed,
  formatInt,
  formatTokens,
  formatUSD,
  permissionLabel,
  plural,
  prettyModel,
  relativeTime,
  shortPath,
} from './format';
import { ICONS } from './icons';
import {
  accountsOf,
  activityFallback,
  aggregateTasks,
  mergeHistory,
  roleLabel,
  shellBoxText,
  shellDoneKind,
  shellKindLabel,
  shellStage,
  shellWaitIn,
  sortByUrgency,
  statusLabel,
  taskProgress,
  visibleShells,
} from './model';
import { access } from '../net/access';
import { PermissionCard } from './permission';
import { canRenameRoom } from './roomrename';
import { accountChipLabel, accountProvider, CODEX_LIVE_HINT, codexApprovalLabel, isOfficeWatchOnly, PROVIDER_NAME, providerOf } from './provider';
import { ptyControllable } from './ptyapi';
import { createAgentRow, updateAgentRow } from './rows';
import { SocialSection } from './social';
import { TERMINAL_UNAVAILABLE_HINT, type TerminalControl } from './terminal';
import { Movable } from './movable';
import type { PtyControl } from './pty';
import { richText } from './usage';
import {
  createAccountChip,
  createProgress,
  createProviderTag,
  createStatusDot,
  updateAccountChip,
  updateProgress,
  updateProviderTag,
  updateStatusDot,
} from './widgets';
import { tr } from '../../../shared/i18n';

/** 时间轴初始显示的条目数；「显示更多」再追加同样数量。 */
const TIMELINE_STEP = 15;
const ROOM_FEED_LIMIT = 15;

// ---------------------------------------------------------------- 部件

function section(title: string, ...children: (Node | null)[]): { el: HTMLElement; title: HTMLElement; extra: HTMLElement } {
  const t = h('h3', { class: 'ui-sec__title', text: title });
  const extra = h('span', { class: 'ui-sec__extra' });
  const el = h('section', { class: 'ui-sec' }, h('div', { class: 'ui-sec__head' }, t, extra), ...children.filter((c): c is Node => !!c));
  return { el, title: t, extra };
}

function copyButton(getText: () => string, label: string): HTMLButtonElement {
  const b = iconButton(ICONS.copy, label, async () => {
    const ok = await copyText(getText());
    b.classList.toggle('is-done', ok);
    b.innerHTML = ok ? ICONS.check : ICONS.copy;
    setTitle(b, ok ? tr('已复制！') : tr('无法复制'));
    setTimeout(() => {
      b.classList.remove('is-done');
      b.innerHTML = ICONS.copy;
      setTitle(b, label);
    }, 1400);
  }, 'ui-icon-btn--sm');
  return b;
}

const TASK_MARK: Record<TaskItem['status'], string> = { completed: '✓', in_progress: '◐', pending: '○' };
const TASK_STATE: Record<TaskItem['status'], string> = { completed: tr('已完成'), in_progress: tr('进行中'), pending: 'pendente' };

function createTaskItem(): HTMLElement {
  return h('li', { class: 'ui-task' }, h('span', { class: 'ui-task__mark', attrs: { 'aria-hidden': 'true' } }), h('span', { class: 'ui-task__text' }), h('span', { class: 'ui-task__owner' }));
}

function updateTaskItem(li: HTMLElement, t: TaskItem, owner?: string): void {
  const [mark, text, ownerEl] = li.children as unknown as HTMLElement[];
  setText(mark, TASK_MARK[t.status]);
  setText(text, t.status === 'in_progress' && t.activeForm ? t.activeForm : t.title);
  setText(ownerEl, owner ?? '');
  setHidden(ownerEl, !owner);
  setVariant(li, 'is-', t.status);
  setAttr(li, 'aria-label', `${t.title}: ${TASK_STATE[t.status]}`);
}

function createTimelineItem(): HTMLElement {
  return h(
    'li',
    { class: 'ui-tl' },
    h('span', { class: 'ui-tl__icon', attrs: { 'aria-hidden': 'true' } }),
    h('span', { class: 'ui-tl__text' }),
    h('time', { class: 'ui-tl__time' }),
  );
}

function updateTimelineItem(li: HTMLElement, a: Activity, now: number, who?: string): void {
  const [icon, text, time] = li.children as unknown as HTMLElement[];
  setText(icon, a.icon);
  setText(text, who ? `${who}: ${a.text}` : a.text);
  setText(time, relativeTime(a.at, now));
  setAttr(time, 'datetime', new Date(a.at).toISOString());
  setTitle(li, `${formatClock(a.at)} · ${a.text}${a.detail ? `\n${a.detail}` : ''}`);
  li.classList.toggle('is-error', !!a.error);
  const done = shellDoneKind(a);
  li.classList.toggle('is-shell-ok', done === 'ok');
  li.classList.toggle('is-shell-fail', done === 'fail');
}

// ---------------------------------------------------------------- 运行中的 shell

interface ShellRefs {
  icon: HTMLElement;
  label: HTMLElement;
  time: HTMLElement;
  badge: HTMLElement;
  since: HTMLElement;
  details: HTMLDetailsElement;
  command: HTMLElement;
}

const shellRefs = new WeakMap<HTMLElement, ShellRefs>();

const SHELL_KIND_VARIANT = (j: ShellJob): string => (j.kind === 'monitor' ? 'monitor' : j.background ? 'bg' : 'fg');

function createShellItem(): HTMLElement {
  const icon = h('span', { class: 'ui-shell__icon', attrs: { 'aria-hidden': 'true' } });
  const label = h('span', { class: 'ui-shell__label' });
  const time = h('time', { class: 'ui-shell__time' });
  const badge = h('span', { class: 'ui-shell__badge' });
  const since = h('span', { class: 'ui-shell__since' });
  const command = h('pre', { class: 'ui-mono' });
  const details = h(
    'details',
    { class: 'ui-shell__cmd' },
    h('summary', { text: tr('命令') }),
    h('div', { class: 'ui-shell__cmd-body' }, command, copyButton(() => command.textContent ?? '', tr('复制命令'))),
  );
  const li = h('li', { class: 'ui-shell' }, h('div', { class: 'ui-shell__head' }, icon, label, time), h('div', { class: 'ui-shell__meta' }, badge, since), details);
  shellRefs.set(li, { icon, label, time, badge, since, details, command });
  return li;
}

function updateShellItem(li: HTMLElement, j: ShellJob, now: number): void {
  const r = shellRefs.get(li)!;
  setText(r.icon, j.kind === 'monitor' ? '📡' : '💻');
  setText(r.label, j.label);
  setTitle(r.label, j.label);
  const elapsed = Math.max(0, now - j.startedAt);
  setText(r.time, formatElapsed(elapsed));
  setAttr(r.time, 'datetime', new Date(j.startedAt).toISOString());
  setTitle(r.time, tr('已运行 {0}（自 {1} 起）', [formatDuration(elapsed), formatClock(j.startedAt)]));
  setText(r.badge, shellKindLabel(j));
  setVariant(r.badge, 'ui-shell__badge--', SHELL_KIND_VARIANT(j));
  setText(r.since, tr('自 {0} 起', [formatClock(j.startedAt, false)]));
  setTitle(r.since, tr('开始于 {0} · ID {1}', [formatDateTime(j.startedAt), j.id]));
  setHidden(r.details, !j.command);
  setText(r.command, j.command ?? '');
  setAttr(li, 'aria-label', tr('{0}，{1}，已运行 {2}', [j.label, shellKindLabel(j), formatDuration(elapsed)]));
}


// ---------------------------------------------------------------- agent 视图

class AgentView {
  readonly el: HTMLElement;
  private id = '';
  private last: AgentInfo | null = null;
  private history: Activity[] = [];
  private historyReq = 0;
  /** 在实时 ↔ replay 切换或回退时递增：上一代的响应不会被采用。 */
  private historyGen = 0;
  /** 上次时间轴的数据源和时刻（用于识别切换和回退）。 */
  private historyReplay = false;
  private historyAt = 0;
  private historyBound = false;

  private avatar: HTMLElement;
  private name: HTMLElement;
  private role: HTMLElement;
  private title: HTMLElement;
  private accChip: HTMLElement;
  private accName: HTMLElement;
  private accProv: HTMLElement;
  private accEmail: HTMLElement;
  /** Codex hooks 的提示（实时查看并在办公区批准），显示在 Codex agent 的抽屉里。 */
  private codexHint: HTMLElement;
  private roomBtn: HTMLButtonElement;
  private roomName: HTMLElement;
  private gone: HTMLElement;
  private dot: HTMLElement;
  private statusText: HTMLElement;
  private statusSince: HTMLElement;
  private followBtn: HTMLButtonElement;
  private termBtn: HTMLButtonElement;
  private termLabel: HTMLElement;
  /** 终端为何打不开：手机上无法悬停读取 title，所以点击时把原因显示在这里。 */
  private termWhy: HTMLElement;
  private termWhyTimer: ReturnType<typeof setTimeout> | null = null;
  private alert: HTMLElement;
  private alertText: HTMLElement;
  /**
   * 待处理 AskUserQuestion 的问题和选项，仅供阅读：当请求就在办公区（权限 hook）时，
   * 显示的是回答卡片，取代通用告警。
   */
  private alertQuestions: HTMLElement;
  private alertQuestionsKey = '';
  /** 如何在这里回答问题（权限插件）的提示。 */
  private alertAnswerHint: HTMLElement;
  /** 可在这里回答的权限请求（或问题）（存在期间取代通用告警）。 */
  private perm: PermissionCard;
  private shellBox: HTMLElement;
  private shellText: HTMLElement;
  private shellMood: HTMLElement;
  private shellNext: HTMLElement;
  private shellsSec: ReturnType<typeof section>;
  private shells: KeyedList<ShellJob>;
  private actIcon: HTMLElement;
  private actText: HTMLElement;
  private actTime: HTMLElement;
  private actDetails: HTMLDetailsElement;
  private actDetail: HTMLElement;
  /** 通过 OfficeCrew 向主 agent 发消息（officecrew-mensagens 插件）。 */
  private composer: MessageComposer;
  private msgSec: ReturnType<typeof section>;
  private msgParentBtn: HTMLButtonElement;
  /** 详情正文（发消息停在抽屉底部，不跟着滚动）。 */
  private main: HTMLElement;
  /** 刚点开这个智能体：能发就把光标放进输入框。 */
  private wantComposerFocus = false;
  private tasksSec: ReturnType<typeof section>;
  private tasksBar: HTMLElement;
  private tasks: KeyedList<TaskItem>;
  private teamSec: ReturnType<typeof section>;
  private team: KeyedList<AgentInfo>;
  private teamEmpty: HTMLElement;
  private timeline: KeyedList<Activity>;
  private timelineSec: ReturnType<typeof section>;
  private timelineMore: HTMLButtonElement;
  private timelineLess: HTMLButtonElement;
  /** 时间轴当前显示的条目数。 */
  private timelineShown = TIMELINE_STEP;
  private stats: KvList<StatKey>;
  private social: SocialSection;
  readonly character: CharacterEditor;
  private sessionValue: HTMLElement;
  private linesPlus: HTMLElement;
  private linesMinus: HTMLElement;
  private termRo: HTMLElement;

  constructor(
    private ctx: UiContext,
    private terminal: TerminalControl,
    private pty: PtyControl,
  ) {
    this.avatar = createAvatarPlaceholder('lg');
    this.name = h('h2', { class: 'ui-hero__name' });
    this.role = h('span', { class: 'ui-role' });
    this.title = h('p', { class: 'ui-hero__title' });
    this.accChip = createAccountChip('md');
    this.accName = h('span', { class: 'ui-hero__acc-name' });
    this.accProv = createProviderTag('ui-prov--xs');
    this.accEmail = h('span', { class: 'ui-hero__acc-email' });
    this.roomName = h('span');
    this.roomBtn = h('button', { class: 'ui-room-link', type: 'button', on: { click: () => this.last && ctx.select({ type: 'room', id: this.last.roomId }, { focus: true }) } }, this.roomName);
    this.character = new CharacterEditor(ctx);
    const heroText = h(
      'div',
      { class: 'ui-hero__text' },
      h('div', { class: 'ui-hero__line' }, this.name, this.character.button, this.role),
      h('div', { class: 'ui-hero__acc' }, this.accChip, this.accName, this.accProv, this.accEmail),
      h('div', { class: 'ui-hero__where' }, h('span', { class: 'ui-muted', text: tr('房间') }), this.roomBtn),
    );
    this.gone = h('p', { class: 'ui-gone', text: tr('此智能体已离开办公室。'), hidden: true });

    this.dot = createStatusDot();
    this.statusText = h('span', { class: 'ui-status__text' });
    this.statusSince = h('span', { class: 'ui-status__since' });
    this.followBtn = h('button', { class: 'ui-btn', type: 'button', attrs: { 'aria-pressed': 'false' }, title: tr('镜头跟随智能体（F）'), on: { click: () => this.toggleFollow() } });
    this.followBtn.innerHTML = ICONS.follow;
    this.followBtn.append(h('span', { text: tr('跟随') }));
    const centerBtn = h('button', { class: 'ui-btn', type: 'button', title: tr('将镜头移到智能体'), on: { click: () => ctx.focusSelection() } });
    centerBtn.innerHTML = ICONS.center;
    centerBtn.append(h('span', { text: tr('居中') }));
    const statusRow = h(
      'div',
      { class: 'ui-status' },
      h('span', { class: 'ui-status__label' }, this.dot, this.statusText, this.statusSince),
      h('span', { class: 'ui-status__actions' }, this.followBtn, centerBtn),
    );

    // 终端：本机会话对话（仅限本地访问）。Claude Code / Codex 实时；其它工具只读。
    this.termLabel = h('span', { class: 'ui-term-cta__label', text: tr('打开终端') });
    const termIcon = h('span', { class: 'ui-term-cta__icon', attrs: { 'aria-hidden': 'true' } });
    termIcon.innerHTML = ICONS.terminal;
    this.termBtn = h(
      'button',
      { class: 'ui-btn ui-term-cta', type: 'button', attrs: { 'aria-pressed': 'false' }, on: { click: () => this.toggleTerminal() } },
      termIcon,
      this.termLabel,
      (this.termRo = h('span', { class: 'ui-term-cta__ro', text: tr('实时') })),
      h('kbd', { class: 'ui-kbd', text: 'T', attrs: { 'aria-hidden': 'true' } }),
    );

    this.termWhy = h('p', { class: 'ui-term-cta__why', hidden: true, attrs: { role: 'status' } });

    this.alertText = h('p', { class: 'ui-alert__text' });
    this.alertQuestions = h('div', { class: 'ui-ask', hidden: true });
    this.alertAnswerHint = h('p', { class: 'ui-ask__answer-hint', hidden: true, text: tr('安装 officecrew-permissoes 插件（npm run mod:install）后可在此回答问题。') });
    const alertIcon = h('span', { class: 'ui-alert__icon', attrs: { 'aria-hidden': 'true' } });
    alertIcon.innerHTML = ICONS.hand;
    this.alert = h(
      'div',
      { class: 'ui-alert', role: 'alert', hidden: true },
      alertIcon,
      h('div', {}, h('strong', { class: 'ui-alert__title', text: tr('需要你处理') }), this.alertText, this.alertQuestions, this.alertAnswerHint),
    );

    // 等待 shell：状态框（带办公区的等待阶段）以及运行中命令的列表。
    this.shellText = h('p', { class: 'ui-alert__text' });
    this.shellMood = h('span', { class: 'ui-shell-mood__text' });
    this.shellNext = h('span', { class: 'ui-shell-mood__next' });
    const shellIcon = h('span', { class: 'ui-alert__icon ui-hourglass', attrs: { 'aria-hidden': 'true' } });
    shellIcon.innerHTML = ICONS.hourglass;
    this.shellBox = h(
      'div',
      { class: 'ui-alert ui-alert--shell', hidden: true },
      shellIcon,
      h('div', {}, h('strong', { class: 'ui-alert__title', text: tr('等待命令完成') }), this.shellText, h('p', { class: 'ui-shell-mood' }, this.shellMood, this.shellNext)),
    );
    const shellList = h('ul', { class: 'ui-shells' });
    this.shellsSec = section(tr('运行中的命令'), shellList);
    this.shells = new KeyedList<ShellJob>(shellList, { key: (j) => j.id, create: createShellItem, update: (li, j) => updateShellItem(li, j, ctx.now()) });

    this.actIcon = h('span', { class: 'ui-now__icon', attrs: { 'aria-hidden': 'true' } });
    this.actText = h('span', { class: 'ui-now__text' });
    this.actTime = h('span', { class: 'ui-now__time' });
    this.actDetail = h('pre', { class: 'ui-mono' });
    this.actDetails = h('details', { class: 'ui-now__details' }, h('summary', { text: tr('详情') }), this.actDetail);
    const nowSec = section(tr('当前'), h('div', { class: 'ui-now' }, this.actIcon, h('div', { class: 'ui-now__body' }, this.actText, this.actTime)), this.actDetails);
    this.composer = new MessageComposer(ctx, 'drawer');
    this.msgParentBtn = h('button', {
      class: 'ui-btn ui-btn--sm ui-msg__parent',
      type: 'button',
      text: tr('发给主智能体'),
      hidden: true,
      on: {
        click: () => {
          const parent = this.last?.parentId;
          if (parent) this.ctx.select({ type: 'agent', id: parent }, { focus: true });
        },
      },
    });
    this.msgSec = section(tr('发送消息｜Mandar mensagem'), this.composer.el, this.msgParentBtn);
    this.msgSec.el.classList.add('ui-sec--msg');
    this.social = new SocialSection(ctx);
    this.perm = new PermissionCard(ctx);

    this.tasksBar = createProgress(tr('任务进度'));
    const tasksList = h('ul', { class: 'ui-tasks' });
    this.tasksSec = section(tr('任务'), this.tasksBar, tasksList);
    this.tasks = new KeyedList<TaskItem>(tasksList, { key: (t) => t.id, create: createTaskItem, update: (li, t) => updateTaskItem(li, t) });

    const teamList = h('div', { class: 'ui-team' });
    this.teamEmpty = h('p', { class: 'ui-muted ui-small', text: tr('当前没有子智能体。') });
    this.teamSec = section(tr('子智能体'), teamList, this.teamEmpty);
    this.team = new KeyedList<AgentInfo>(teamList, {
      key: (a) => a.id,
      create: (a) => createAgentRow(a, (id) => ctx.select({ type: 'agent', id }, { focus: true }), 'sm'),
      update: (row, a) => updateAgentRow(row, a, ctx.account(a.account), false, ctx.now(), ctx.store.snapshot?.agents),
    });

    const tl = h('ol', { class: 'ui-timeline' });
    this.timelineMore = h('button', { class: 'ui-btn ui-btn--sm', type: 'button', on: { click: () => this.showTimeline(this.timelineShown + TIMELINE_STEP) } });
    this.timelineLess = h('button', { class: 'ui-btn ui-btn--sm', type: 'button', text: tr('收起'), on: { click: () => this.showTimeline(TIMELINE_STEP) } });
    this.timelineSec = section(tr('时间线'), tl, h('div', { class: 'ui-timeline__more' }, this.timelineMore, this.timelineLess));
    this.timeline = new KeyedList<Activity>(tl, { key: (a) => a.id, create: createTimelineItem, update: (li, a) => updateTimelineItem(li, a, ctx.now()) });

    this.sessionValue = h('span', { class: 'ui-mono-inline' });
    this.linesPlus = h('span', { class: 'ui-plus' });
    this.linesMinus = h('span', { class: 'ui-minus' });
    this.stats = new KvList<StatKey>([
      ['tools', tr('工具调用')],
      ['tokensIn', tr('输入 Token')],
      ['tokensOut', tr('输出 Token')],
      ['cost', tr('预估费用')],
      ['lines', tr('代码行数'), h('span', { class: 'ui-lines' }, this.linesPlus, this.linesMinus)],
      ['subs', tr('已启动子智能体')],
      ['model', tr('模型')],
      ['branch', 'Branch'],
      ['perm', tr('权限')],
      ['session', tr('会话｜Sessão'), h('span', { class: 'ui-copy-row' }, this.sessionValue, copyButton(() => this.last?.sessionId ?? '', tr('复制会话 ID')))],
      ['start', tr('开始时间')],
      ['duration', tr('持续时间')],
      ['bg', tr('执行')],
    ]);
    const statsSec = section(tr('统计'), this.stats.el);
    this.codexHint = h('p', { class: 'ui-codex-hint', hidden: true }, ...richText(CODEX_LIVE_HINT));

    this.main = h(
      'div',
      { class: 'ui-agent-view__main' },
      h('div', { class: 'ui-hero' }, this.avatar, heroText),
      this.character.el,
      this.title,
      this.gone,
      statusRow,
      this.termBtn,
      this.termWhy,
      this.alert,
      this.perm.el,
      this.shellBox,
      this.shellsSec.el,
      nowSec.el,
      this.social.el,
      this.tasksSec.el,
      this.teamSec.el,
      this.timelineSec.el,
      statsSec.el,
      this.codexHint,
    );
    this.el = h('div', { class: 'ui-drawer__view ui-agent-view' }, this.main, this.msgSec.el);
  }

  get agentId(): string {
    return this.id;
  }

  open(id: string): void {
    if (this.id === id) return;
    this.character.open(id);
    this.id = id;
    this.wantComposerFocus = true;
    this.last = null;
    this.history = [];
    this.timelineShown = TIMELINE_STEP;
    this.timeline.clear();
    this.tasks.clear();
    this.team.clear();
    this.shells.clear();
    this.actDetails.open = false;
    this.loadHistory();
  }

  /** 抽屉离开这个智能体：下次再点开时重新把光标放进输入框。 */
  release(): void {
    this.character.close();
    this.id = '';
    this.wantComposerFocus = false;
  }

  /** agent 的较长历史（以最近的请求为准；见 historyGen）。 */
  private loadHistory(): void {
    const id = this.id;
    if (!id) return;
    const req = ++this.historyReq;
    const gen = this.historyGen;
    this.ctx.store
      .agentHistory(id)
      .then((hist) => {
        // 换了 agent（req），或中途改了来源/回退（gen）：这个响应不再有效。
        if (req !== this.historyReq || gen !== this.historyGen) return;
        this.history = mergeHistory(hist, this.history, 200, this.ctx.store.replaying ? this.ctx.store.snapshot?.serverTime : undefined);
        this.ctx.invalidate();
      })
      .catch(() => {
        // 没有较长历史：时间轴使用 snapshot 中最近的活动。
      });
  }

  /**
   * replay 中时间轴停在回放时刻。切换来源或回退会使进行中的请求失效；
   * 切换时先用 snapshot 重新开始（回到实时后再重新获取历史）。
   */
  private historyUntil(): number | undefined {
    const replaying = this.ctx.store.replaying;
    const at = this.ctx.store.snapshot?.serverTime ?? 0;
    if (this.historyBound) {
      const sourceChanged = replaying !== this.historyReplay;
      const rewound = replaying && at < this.historyAt;
      if (sourceChanged || rewound) {
        this.historyGen++;
        if (sourceChanged) {
          this.history = [];
          if (!replaying) this.loadHistory();
        }
      }
    }
    this.historyBound = true;
    this.historyReplay = replaying;
    this.historyAt = at;
    return replaying ? at : undefined;
  }

  /** 打开（或关闭）该 agent 的终端；没有本地访问或它离开后禁用。 */
  toggleTerminal(): void {
    if (!this.id) return;
    if (this.termBtn.getAttribute('aria-disabled') === 'true') {
      // 手机上无法悬停读取提示：点击时把原因显示在按钮下方。
      const why = this.termBtn.title;
      setText(this.termWhy, why);
      setHidden(this.termWhy, false);
      this.ctx.announce(why);
      if (this.termWhyTimer) clearTimeout(this.termWhyTimer);
      this.termWhyTimer = setTimeout(() => setHidden(this.termWhy, true), 8_000);
      return;
    }
    setHidden(this.termWhy, true);
    if (this.ctx.terminals) this.ctx.terminals.toggle(this.id, this.termBtn);
    else this.terminal.toggle(this.id, this.termBtn);
  }

  private showTimeline(n: number): void {
    this.timelineShown = Math.max(TIMELINE_STEP, n);
    this.ctx.invalidate();
  }

  toggleFollow(): void {
    const follow = !this.ctx.world.getOptions().followSelected;
    this.ctx.world.setOptions({ followSelected: follow });
    // 用新选项重新聚焦：开启后开始跟随；关闭后 agent 停在画面中央不动。
    if (this.id) this.ctx.focusSelection();
    this.ctx.invalidate();
  }

  /** 细指针才自动聚焦，避免手机一点开就弹出键盘。 */
  private canAutoFocusComposer(): boolean {
    try {
      return matchMedia('(pointer: fine)').matches;
    } catch {
      return false;
    }
  }

  render(): void {
    const live = this.ctx.agent(this.id);
    if (live) this.last = live;
    const a = this.last;
    if (!a) return;
    const now = this.ctx.now();
    const account = this.ctx.account(a.account);
    const room = this.ctx.store.room(a.roomId);
    const provider = providerOf(a);
    const codex = provider === 'codex';

    updateAvatar(this.avatar, a, 'lg');
    setStyleVar(this.avatar, '--acc', account?.color ?? '#8b98b3');
    setText(this.name, a.name);
    this.character.render(a, !!live);
    setText(this.role, roleLabel(a));
    setVariant(this.role, 'ui-role--', a.kind);
    setText(this.title, a.title ?? '');
    setHidden(this.title, !a.title);
    setTitle(this.title, a.title ?? '');
    updateAccountChip(this.accChip, account, a.account, a.provider);
    setText(this.accName, account?.name ?? a.account);
    updateProviderTag(this.accProv, provider, account?.name ?? '');
    // 邮箱（Claude Code），或 Codex（没有邮箱）时显示套餐。
    const accSub = account?.email ?? (codex && account?.plan ? tr('{0} 套餐', [account.plan]) : '');
    setText(this.accEmail, accSub);
    setHidden(this.accEmail, !accSub);
    setText(this.roomName, room?.name ?? a.roomId);
    setTitle(this.roomBtn, room ? tr(`{0}
点击查看房间`, [room.path]) : '');
    setHidden(this.gone, !!live);
    this.el.classList.toggle('is-gone', !live);

    // 状态（卡在长命令上的人显示为「等待 shell」，与办公区一致）。
    const wait = live ? shellWaitIn(a, this.ctx.store.snapshot?.agents ?? [], now) : null;
    const status = wait ? 'shell' : a.status;
    updateStatusDot(this.dot, status);
    setText(this.statusText, statusLabel(status));
    // 卡在长命令上：「自」是命令的开始时间（服务器的状态仍是 'working'）。
    const since = wait?.foreground ? wait.since : a.statusSince;
    setText(this.statusSince, relativeTime(since, now));
    setTitle(this.statusSince, tr('自 {0} 起｜Desde {0}', [formatClock(since)]));
    const following = this.ctx.world.getOptions().followSelected;
    setAttr(this.followBtn, 'aria-pressed', String(following));
    this.followBtn.classList.toggle('is-on', following);
    this.renderTerminalButton(!!live);

    // 告警。
    const waiting = a.status === 'waiting' && !!live;
    this.perm.render(live);
    setHidden(this.alert, !waiting || this.perm.visible);
    if (waiting) {
      const accName = account?.name ?? a.account;
      // Codex：「前往 Codex（账号 X）」；账号本身就叫「Codex」时不重复。
      const where = codex ? tr('Codex{0}', [/codex/i.test(accName) ? '' : ` (${accName})`]) : tr('{0} 终端', [accName]);
      setText(this.alertText, tr('前往 {1} 中的 {0} 回复{2}', [where, room?.name ?? tr('你的项目'), a.waitingFor ? `: ${a.waitingFor}` : '.']));
    }
    // AskUserQuestion 的问题（仅阅读）：Codex 不通过办公区提问。
    const asking = waiting && !codex && a.activity?.kind === 'ask' ? a.activity : undefined;
    this.renderQuestions(asking);
    // 请求不在办公区时：可以借助插件在这里回答（与卡片一样需要本地锁）。Codex
    // 不通过办公区回答提问。
    const answerable =
      !codex && !!asking?.questions?.length && !this.perm.visible && !this.ctx.store.mock && !!this.ctx.store.snapshot?.meta.terminal && access().permissions;
    setHidden(this.alertAnswerHint, !answerable);

    // 等待 shell。
    setHidden(this.shellBox, !wait);
    if (wait) {
      setText(this.shellText, shellBoxText(wait));
      const stage = shellStage(now - wait.since);
      setText(this.shellMood, `${stage.emoji} ${stage.text}`);
      setText(this.shellNext, stage.nextIn !== null ? tr('距下一阶段还有 {0}', [formatDuration(Math.max(1_000, stage.nextIn))]) : '');
      setHidden(this.shellNext, stage.nextIn === null);
      setTitle(this.shellNext, tr('角色等待行为发生变化前的剩余时间（详见帮助）'));
    }
    // 自己没有 shell 时，显示它等待的某个子 agent 的 shell。
    const own = live ? visibleShells(a, now) : [];
    const jobs = own.length || !wait ? own : wait.jobs;
    setHidden(this.shellsSec.el, jobs.length === 0);
    setText(this.shellsSec.extra, jobs.length > 1 ? String(jobs.length) : '');
    this.shells.sync(jobs);

    // 当前活动。
    const act = a.activity;
    setText(this.actIcon, act?.icon ?? '·');
    setText(this.actText, act?.text ?? activityFallback(a));
    // 只有文本里还没带时长时才追加时长（「33 秒完成」已经说明了耗时）。
    const showDuration = !!act?.durationMs && act.kind !== 'done' && !/\d\s?(?:ms|s|min|h)\b/.test(act.text);
    setText(this.actTime, act ? `${relativeTime(act.at, now)}${showDuration ? ` · levou ${formatDuration(act.durationMs!)}` : ''}` : '');
    this.actText.classList.toggle('is-error', !!act?.error);
    const detail = act?.detail ?? '';
    setHidden(this.actDetails, !detail);
    setText(this.actDetail, detail);

    // 发消息：始终留在抽屉底部。不能发时说明原因；子智能体可跳到主智能体。
    this.composer.render(live, this.id);
    const parent = a.kind === 'sub' && a.parentId ? this.ctx.agent(a.parentId) : undefined;
    setHidden(this.msgParentBtn, !parent);
    setText(this.msgParentBtn, parent ? tr('发给 {0}', [parent.name]) : tr('发给主智能体'));
    if (this.wantComposerFocus) {
      this.wantComposerFocus = false;
      if (!this.perm.visible && this.canAutoFocusComposer()) this.composer.focus();
    }

    // 社交生活（个性、钱包、圈子）：仅限在办公区的人。
    if (live) this.social.render(a.id, now);
    else setHidden(this.social.el, true);

    // 任务。
    const tp = taskProgress(a.tasks);
    setHidden(this.tasksSec.el, a.tasks.length === 0);
    updateProgress(this.tasksBar, tp.completed, tp.total, tp.inProgress);
    setText(this.tasksSec.extra, `${tp.completed}/${tp.total}`);
    this.tasks.sync(a.tasks);

    // 团队：子 agent（主 agent）或所属者（子 agent）。
    if (a.kind === 'main') {
      const subs = sortByUrgency((this.ctx.store.snapshot?.agents ?? []).filter((s) => s.parentId === a.id));
      setText(this.teamSec.title, tr('子智能体'));
      setText(this.teamSec.extra, subs.length ? String(subs.length) : '');
      setText(this.teamEmpty, a.stats.subagents ? tr('当前没有运行中的子智能体（此会话共 {0} 个）。', [plural(a.stats.subagents, tr('已启动'), tr('已启动｜disparados'))]) : tr('尚未启动子智能体。'));
      setHidden(this.teamEmpty, subs.length > 0);
      this.team.sync(subs);
    } else {
      const parent = a.parentId ? this.ctx.agent(a.parentId) : undefined;
      setText(this.teamSec.title, tr('主智能体'));
      setText(this.teamSec.extra, '');
      setText(this.teamEmpty, tr('主智能体已不在办公室。'));
      setHidden(this.teamEmpty, !!parent);
      this.team.sync(parent ? [parent] : []);
    }

    // 时间轴（最新的在前）。replay 中不显示回放时刻之后的内容。
    const until = this.historyUntil();
    this.history = mergeHistory(this.history, a.recent, 200, until);
    const items = this.history.slice(-this.timelineShown).reverse();
    const hiddenCount = Math.max(0, this.history.length - this.timelineShown);
    setHidden(this.timelineMore, hiddenCount === 0);
    setText(this.timelineMore, tr('再显示 {0} 项', [Math.min(TIMELINE_STEP, hiddenCount)]));
    setHidden(this.timelineLess, this.timelineShown <= TIMELINE_STEP || this.history.length <= TIMELINE_STEP);
    this.timeline.sync(items);
    setText(this.timelineSec.extra, this.history.length ? String(this.history.length) : '');

    this.renderStats(a, now);

    // Codex：如何在这里获得实时查看和批准（服务器还不会说明它的 hooks 是否已接上）。
    setHidden(this.codexHint, !codex || a.kind !== 'main' || !live || this.ctx.store.replaying);
  }

  /** 列出待处理的问题及选项，仅供阅读（请求不在办公区时要在 Claude Code 中回答）。 */
  private renderQuestions(act: Activity | undefined): void {
    const qs = act?.questions ?? [];
    setHidden(this.alertQuestions, qs.length === 0);
    const key = qs.length ? `${act!.id}|${qs.length}` : '';
    if (key === this.alertQuestionsKey) return;
    this.alertQuestionsKey = key;
    this.alertQuestions.replaceChildren(
      ...qs.map((q) =>
        h(
          'div',
          { class: 'ui-ask__q' },
          q.header ? h('span', { class: 'ui-ask__tag', text: q.header }) : null,
          h('p', { class: 'ui-ask__question', text: q.question }),
          q.multiSelect ? h('p', { class: 'ui-ask__hint', text: tr('可以多选') }) : null,
          h(
            'ol',
            { class: 'ui-ask__opts' },
            ...q.options.map((o) =>
              h('li', {}, h('strong', { text: o.label }), o.description ? h('span', { class: 'ui-ask__desc', text: o.description }) : null),
            ),
          ),
        ),
      ),
    );
  }

  private renderTerminalButton(live: boolean, provider = providerOf(this.last)): void {
    const router = this.ctx.terminals;
    const available = (router ? router.available : !!this.ctx.store.snapshot?.meta.terminal) && access().terminal;
    const open = (router ? router.openAgentId : this.terminal.agentId) === this.id;
    const watchOnly = isOfficeWatchOnly(provider);
    // 交互式：Claude Code 跑在这里（pty），或跑在另一个终端且可以从窗口接管。
    const readOnly = !!this.ctx.store.snapshot?.meta.terminal;
    const kind = !this.id
      ? ''
      : watchOnly
        ? 'somente leitura'
        : router?.interactive(this.id)
          ? 'interativo'
          : !readOnly && this.pty.enabled && ptyControllable(this.last)
            ? 'em outro terminal'
            : 'ao vivo';
    setText(
      this.termRo,
      kind === 'interativo'
        ? tr('交互式')
        : kind === 'ao vivo'
          ? tr('实时')
          : kind === 'somente leitura'
            ? tr('只读')
            : kind
              ? tr('在其他终端中')
              : '',
    );
    // 用 aria-disabled（而非 disabled）：按钮仍可获得焦点，悬停时显示原因的提示。
    const enabled = open || (available && live);
    if (enabled) setHidden(this.termWhy, true);
    setAttr(this.termBtn, 'aria-disabled', enabled ? null : 'true');
    this.termBtn.classList.toggle('is-disabled', !enabled);
    setAttr(this.termBtn, 'aria-pressed', String(open));
    this.termBtn.classList.toggle('is-on', open);
    setText(this.termLabel, open ? tr('关闭终端') : tr('打开终端'));
    setTitle(
      this.termBtn,
      open
        ? tr('关闭终端（T）')
        : !available
          ? this.ctx.store.replaying
            ? tr('回放期间无法查看终端：终端显示的是当前对话，而非回放时刻的对话。')
            : this.ctx.store.snapshot?.meta.terminal && access().remote
              ? tr('终端未对远程访问启用（OFFICECREW_REMOTE_ALLOW）。')
              : TERMINAL_UNAVAILABLE_HINT
          : !live
            ? tr('智能体已离开办公室。｜O agente já saiu do escritório.')
            : watchOnly
              ? tr('查看此会话在 {0} 中的对话（只读，T）', [PROVIDER_NAME[provider]])
              : kind === 'ao vivo'
                ? tr('实时查看此会话在 {0} 中的对话{1}（T）', [
                    provider === 'codex' ? 'Codex' : tr('Claude Code 终端'),
                    this.pty.enabled && ptyControllable(this.last) ? tr('；“在此接管”可在这里继续会话') : '',
                  ])
                : kind === 'interativo'
                  ? tr('打开此会话在 OfficeCrew 中运行的终端（T）')
                  : tr('打开终端：此会话运行在其他终端中，你可以在此接管（T）'),
    );
  }

  private renderStats(a: AgentInfo, now: number): void {
    const s = a.stats;
    const st = this.stats;
    st.set('tools', formatInt(s.toolCalls));
    st.set('tokensIn', formatTokens(s.tokensIn));
    st.set('tokensOut', formatTokens(s.tokensOut));
    st.set('cost', s.costUSD !== undefined ? formatUSD(s.costUSD) : null);
    const codex = providerOf(a) === 'codex';
    const hasLines = s.linesAdded !== undefined || s.linesRemoved !== undefined;
    st.show('lines', hasLines);
    setText(this.linesPlus, `+${formatInt(s.linesAdded ?? 0)}`);
    setText(this.linesMinus, `−${formatInt(s.linesRemoved ?? 0)}`);
    st.set('subs', a.kind === 'main' ? formatInt(s.subagents) : null);
    st.set('model', prettyModel(a.model));
    st.set('branch', a.gitBranch ?? null);
    // Codex：用批准策略（服务器下发时）取代 Claude Code 的权限模式。
    st.label('perm', codex ? tr('审批') : tr('权限'));
    st.set('perm', a.kind !== 'main' ? null : codex ? (a.permissionMode ? codexApprovalLabel(a.permissionMode) : null) : permissionLabel(a.permissionMode));

    setText(this.sessionValue, a.sessionId);
    setTitle(this.sessionValue, a.sessionId);
    st.set('start', formatDateTime(a.startedAt));
    st.set('duration', formatDuration(now - a.startedAt));
    st.set('bg', a.background ? tr('后台运行') : null);
  }
}

type StatKey = 'tools' | 'tokensIn' | 'tokensOut' | 'cost' | 'lines' | 'subs' | 'model' | 'branch' | 'perm' | 'session' | 'start' | 'duration' | 'bg';

/** 固定行的键/值列表：每行只创建一次，之后只更新文本和可见性。 */
class KvList<K extends string> {
  readonly el: HTMLElement;
  private rows = new Map<K, { dt: HTMLElement; dd: HTMLElement }>();

  constructor(defs: readonly [K, string, Node?][]) {
    this.el = h('dl', { class: 'ui-kv ui-stats' });
    for (const [key, label, content] of defs) {
      const dt = h('dt', { text: label });
      const dd = h('dd');
      if (content) dd.append(content);
      this.rows.set(key, { dt, dd });
      this.el.append(dt, dd);
    }
  }

  /** 更换行的标签（例如 Codex 中的「批准」）。 */
  label(key: K, text: string): void {
    setText(this.rows.get(key)!.dt, text);
  }

  /** 设置行的文本；`null` 隐藏该行。 */
  set(key: K, value: string | null): void {
    const r = this.rows.get(key)!;
    this.show(key, value !== null);
    if (value !== null) setText(r.dd, value);
  }

  show(key: K, visible: boolean): void {
    const r = this.rows.get(key)!;
    setHidden(r.dt, !visible);
    setHidden(r.dd, !visible);
  }
}

// ---------------------------------------------------------------- 房间视图

class RoomView {
  readonly el: HTMLElement;
  private id = '';
  private last: RoomInfo | null = null;
  private swatch: HTMLElement;
  private name: HTMLElement;
  private renameBtn: HTMLButtonElement;
  private path: HTMLElement;
  private gone: HTMLElement;
  private accs: KeyedList<string>;
  private agents: KeyedList<AgentInfo>;
  private agentsSec: ReturnType<typeof section>;
  private agentsEmpty: HTMLElement;
  private tasksSec: ReturnType<typeof section>;
  private tasksBar: HTMLElement;
  private tasks: KeyedList<{ task: TaskItem; owner: string; key: string }>;
  private feed: KeyedList<FeedItem>;
  private feedSec: ReturnType<typeof section>;
  private newBtn: HTMLButtonElement;
  private newMsg: HTMLElement;

  constructor(
    private ctx: UiContext,
    private pty: PtyControl,
  ) {
    this.newBtn = h('button', { class: 'ui-btn', type: 'button', text: tr('新建会话'), title: tr('在此文件夹的交互式终端中打开新的 Claude Code'), on: { click: () => this.newSession() } });
    this.newMsg = h('p', { class: 'ui-actions__msg is-error', role: 'status', hidden: true });
    this.swatch = h('span', { class: 'ui-room-hero__swatch', attrs: { 'aria-hidden': 'true' } });
    this.name = h('h2', { class: 'ui-hero__name' });
    // 铅笔：与房间右键相同的输入框（ui/roomrename.ts），在名字下方打开。
    this.renameBtn = iconButton(
      ICONS.pencil,
      tr('重命名房间'),
      () => {
        const r = this.name.getBoundingClientRect();
        ctx.renameRoom?.(this.id, { x: r.left, y: r.bottom + 6 });
      },
      'ui-icon-btn--sm ui-room-hero__rename',
    );
    this.path = h('span', { class: 'ui-room-hero__path' });
    const centerBtn = h('button', { class: 'ui-btn', type: 'button', title: tr('将镜头移到房间'), on: { click: () => ctx.focusSelection() } });
    centerBtn.innerHTML = ICONS.center;
    centerBtn.append(h('span', { text: tr('居中') }));
    this.gone = h('p', { class: 'ui-gone', text: tr('此房间已关闭：所有智能体均已离开。'), hidden: true });

    const accsEl = h('div', { class: 'ui-acc-list' });
    this.accs = new KeyedList<string>(accsEl, {
      animate: false,
      key: (id) => id,
      create: () => h('span', { class: 'ui-acc-item' }, createAccountChip('sm'), h('span')),
      update: (el, id) => {
        const acc = ctx.account(id);
        updateAccountChip(el.firstElementChild as HTMLElement, acc, id);
        // "Claude Code · dev@x.com"；Codex 中为 "Codex · plano Team"。
        setText(el.lastElementChild!, accountChipLabel(acc, id, accountProvider(acc, id)).replace(/ \((.+)\)$/, ' · $1'));
      },
    });

    const agentsList = h('div', { class: 'ui-team' });
    this.agentsEmpty = h('p', { class: 'ui-muted ui-small', text: tr('当前房间内无人。') });
    this.agentsSec = section(tr('智能体｜Agentes'), agentsList, this.agentsEmpty);
    this.agents = new KeyedList<AgentInfo>(agentsList, {
      key: (a) => a.id,
      create: (a) => createAgentRow(a, (id) => ctx.select({ type: 'agent', id }, { focus: true }), 'sm'),
      update: (row, a) => updateAgentRow(row, a, ctx.account(a.account), false, ctx.now(), ctx.store.snapshot?.agents),
    });

    this.tasksBar = createProgress(tr('房间任务进度'));
    const tasksList = h('ul', { class: 'ui-tasks' });
    this.tasksSec = section(tr('任务'), this.tasksBar, tasksList);
    this.tasks = new KeyedList(tasksList, { key: (t) => t.key, create: createTaskItem, update: (li, t) => updateTaskItem(li, t.task, t.owner) });

    const feedList = h('ol', { class: 'ui-timeline' });
    this.feedSec = section(tr('最近活动'), feedList);
    this.feed = new KeyedList<FeedItem>(feedList, { key: (f) => f.id, create: createTimelineItem, update: (li, f) => updateTimelineItem(li, f.activity, ctx.now(), f.agentName) });

    this.el = h(
      'div',
      { class: 'ui-drawer__view ui-room-view' },
      h(
        'div',
        { class: 'ui-room-hero' },
        this.swatch,
        h('div', { class: 'ui-hero__text' }, h('div', { class: 'ui-room-hero__title' }, this.name, this.renameBtn), h('span', { class: 'ui-copy-row' }, this.path, copyButton(() => this.last?.path ?? '', tr('复制路径')))),
      ),
      this.gone,
      h('div', { class: 'ui-status' }, accsEl, h('span', { class: 'ui-status__actions' }, this.newBtn, centerBtn)),
      this.newMsg,
      this.agentsSec.el,
      this.tasksSec.el,
      this.feedSec.el,
    );
  }

  get roomId(): string {
    return this.id;
  }

  /** 在房间的文件夹中新建会话，使用其中的账号（或默认账号）。 */
  private newSession(): void {
    const r = this.last;
    if (!r) return;
    // 只有 Claude Code 账号（既不是 Codex 也不是演示）；房间里没有时服务器用默认账号。
    const account = (this.ctx.store.snapshot?.agents ?? []).find((a) => a.roomId === r.id && ptyControllable(a))?.account;
    setHidden(this.newMsg, true);
    this.pty.newSession(r.path, account).catch((err: Error) => {
      setText(this.newMsg, tr('未能完成：{0}', [err.message]));
      setHidden(this.newMsg, false);
    });
  }

  open(id: string): void {
    if (this.id === id) return;
    this.id = id;
    this.last = null;
    this.agents.clear();
    this.tasks.clear();
    this.feed.clear();
  }

  render(): void {
    const live = this.ctx.store.room(this.id);
    if (live) this.last = live;
    const r = this.last;
    if (!r) return;
    setText(this.name, r.name);
    setText(this.path, shortPath(r.path));
    setTitle(this.path, r.path);
    try {
      setStyleVar(this.swatch, '--room', roomTheme(r.seed).accent);
    } catch {
      // 没有主题：使用默认颜色。
    }
    setHidden(this.gone, !!live);
    setHidden(this.renameBtn, !live || !canRenameRoom(this.ctx, r.id));
    setHidden(this.newBtn, !this.pty.enabled);

    const snap = this.ctx.store.snapshot;
    const agents = (snap?.agents ?? []).filter((a) => a.roomId === r.id);
    this.accs.sync(accountsOf(agents, snap?.accounts ?? []));
    const ordered = sortByUrgency(agents);
    setText(this.agentsSec.extra, agents.length ? String(agents.length) : '');
    setHidden(this.agentsEmpty, agents.length > 0);
    this.agents.sync(ordered);

    const tp = aggregateTasks(agents);
    setHidden(this.tasksSec.el, tp.total === 0);
    updateProgress(this.tasksBar, tp.completed, tp.total, tp.inProgress);
    setText(this.tasksSec.extra, `${tp.completed}/${tp.total}`);
    this.tasks.sync(agents.flatMap((a) => a.tasks.map((task) => ({ task, owner: a.name, key: `${a.id}#${task.id}` }))));

    const feed = this.ctx.store.feed.filter((f) => f.roomId === r.id).slice(-ROOM_FEED_LIMIT).reverse();
    setHidden(this.feedSec.el, feed.length === 0);
    this.feed.sync(feed);
  }
}

// ---------------------------------------------------------------- 抽屉

export class Drawer implements UiComponent {
  readonly el: HTMLElement;
  private body: HTMLElement;
  private agentView: AgentView;
  private roomView: RoomView;
  private mode: 'agent' | 'room' | null = null;
  private heading: HTMLElement;
  private movable: Movable;
  /** 抽屉被松开或归位时收到通知（办公区的可用区域会变化）。 */
  onLayoutChange: (() => void) | null = null;

  constructor(
    private ctx: UiContext,
    terminal: TerminalControl,
    pty: PtyControl,
  ) {
    this.agentView = new AgentView(ctx, terminal, pty);
    this.roomView = new RoomView(ctx, pty);
    this.heading = h('span', { class: 'ui-drawer__kind' });
    const close = iconButton(ICONS.close, tr('关闭详情（Esc）'), () => ctx.select(null));
    this.body = h('div', { class: 'ui-drawer__body' });
    const bar = h('div', { class: 'ui-drawer__bar' }, this.heading, close);
    this.el = h(
      'aside',
      { class: 'ui-panel ui-drawer', attrs: { 'aria-label': tr('详情'), id: 'ui-drawer', 'aria-hidden': 'true' } },
      bar,
      this.body,
    );
    // 拖动标题栏可松开抽屉：浮动后它不再遮挡办公区侧面。
    this.movable = new Movable(this.el, bar, { key: 'officecrew.move.drawer', enabled: () => !ctx.isNarrow(), onChange: () => this.onLayoutChange?.() });
    this.el.inert = true;
  }

  get isOpen(): boolean {
    return this.mode !== null;
  }

  /** 已松开（通过标题栏拖动）。 */
  get floating(): boolean {
    return this.movable.floating;
  }

  toggleFollow(): void {
    if (this.mode === 'agent') this.agentView.toggleFollow();
  }

  render(): void {
    const sel = this.ctx.selection();
    const mode = sel?.type ?? null;
    if (mode !== this.mode) {
      // 抽屉关闭或不在该 agent 上：编辑器关闭，重新打开时从 agent 的当前状态开始。
      if (this.mode === 'agent') this.agentView.release();
      this.mode = mode;
      this.body.replaceChildren(...(mode === 'agent' ? [this.agentView.el] : mode === 'room' ? [this.roomView.el] : []));
      this.body.scrollTop = 0;
      this.el.classList.toggle('is-open', mode !== null);
      setAttr(this.el, 'aria-hidden', mode ? 'false' : 'true');
      this.el.inert = mode === null;
    }
    if (sel?.type === 'agent') {
      if (this.agentView.agentId !== sel.id) this.body.scrollTop = 0;
      this.agentView.open(sel.id);
      setText(this.heading, this.ctx.agent(sel.id)?.kind === 'sub' ? tr('子智能体｜Subagente') : tr('智能体｜Agente'));
      this.agentView.render();
    } else if (sel?.type === 'room') {
      if (this.roomView.roomId !== sel.id) this.body.scrollTop = 0;
      this.roomView.open(sel.id);
      setText(this.heading, tr('房间'));
      this.roomView.render();
    }
  }
}

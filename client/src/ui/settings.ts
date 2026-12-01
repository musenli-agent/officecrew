// 设置（popover）：办公区选项、通知、演示模式和「关于」（版本）。OfficeCrew World 有自己的
// 窗口（ui/world/world-dialog.ts）；这里只提供「外观」中的主题提示，它也会发送到大楼。
import { access, remoteLogout } from '../net/access';
import type { UiComponent, UiContext } from './context';
import { h, iconButton, setAttr, setHidden, setText } from './dom';
import { ICONS } from './icons';
import { opsEnvFrom, opsRows, type OpsRow } from './ops';
import { notificationState, type Notifier } from './notify';
import { isOfficeCrewDesktop, type UiPrefs } from './prefs';
import { SoundSettingsGroup } from './settings-sound';
import type { SoundControl } from './sound';
import { PathsSettingsGroup } from './settings-paths';
import { VisibilitySettingsGroup } from './settings-visibility';
import { AboutGroup } from './version';
import type { WorldThemeLink } from './world/world-dialog';
import { LOCALE_STORAGE_KEY, LOCALES, normalizeLocale, tr, type Locale } from '../../../shared/i18n';

type LanguageChoice = 'auto' | Locale;

/** 在设置中选择的语言（"auto" = 浏览器语言）。 */
function savedLanguage(): LanguageChoice {
  try {
    const choice = localStorage.getItem(LOCALE_STORAGE_KEY);
    return choice === 'auto' ? 'auto' : normalizeLocale(choice) ?? 'zh-CN';
  } catch {
    return 'zh-CN';
  }
}

/** 保存选择并重新加载：文本只在页面加载时生成一次。 */
function pickLanguage(v: LanguageChoice): void {
  if (v === savedLanguage()) return;
  try {
    localStorage.setItem(LOCALE_STORAGE_KEY, v);
  } catch {
    return;
  }
  location.reload();
}

type BoolPref = { [K in keyof UiPrefs]: UiPrefs[K] extends boolean ? K : never }[keyof UiPrefs];

/** 桌面版额外说明默认关闭的原因；浏览器 / 本机 Node 不显示。 */
function desktopHistoryHint(): HTMLElement | null {
  if (!isOfficeCrewDesktop()) return null;
  return h('span', {
    class: 'ui-set__hint',
    text: tr('桌面版默认关闭，因为会话内容等同于本机对话记录。'),
  });
}

interface SwitchRefs {
  btn: HTMLButtonElement;
  hint: HTMLElement;
}

export function switchRow(label: string, hintText: string, onToggle: () => void): SwitchRefs & { row: HTMLElement } {
  const id = `ui-sw-${label.replace(/[^\p{L}\p{N}]+/gu, '-').toLowerCase()}`;
  const btn = h('button', { class: 'ui-switch', type: 'button', role: 'switch', attrs: { 'aria-checked': 'false', 'aria-labelledby': id } }, h('span', { class: 'ui-switch__knob' }));
  btn.addEventListener('click', onToggle);
  const hint = h('span', { class: 'ui-set__hint', text: hintText });
  const row = h('div', { class: 'ui-set' }, h('div', { class: 'ui-set__text' }, h('span', { class: 'ui-set__label', text: label, attrs: { id } }), hint), btn);
  return { row, btn, hint };
}

export function segmented<T extends string>(label: string, options: readonly [T, string][], onPick: (v: T) => void): { row: HTMLElement; set(v: T): void } {
  const group = h('div', { class: 'ui-seg', role: 'radiogroup', attrs: { 'aria-label': label } });
  const buttons = options.map(([value, text]) => {
    const b = h('button', { class: 'ui-seg__opt', type: 'button', role: 'radio', text, attrs: { 'aria-checked': 'false' } });
    b.addEventListener('click', () => onPick(value));
    b.addEventListener('keydown', (e) => {
      // 方向键在选项之间移动（radiogroup 的惯例）。
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      e.stopPropagation();
      const i = options.findIndex(([v]) => v === value);
      const next = options[(i + (e.key === 'ArrowRight' ? 1 : options.length - 1)) % options.length];
      onPick(next[0]);
      buttons[options.indexOf(next)].focus();
    });
    group.append(b);
    return b;
  });
  const row = h('div', { class: 'ui-set ui-set--stack' }, h('span', { class: 'ui-set__label', text: label }), group);
  return {
    row,
    set(v: T) {
      options.forEach(([value], i) => {
        const on = value === v;
        setAttr(buttons[i], 'aria-checked', String(on));
        buttons[i].tabIndex = on ? 0 : -1;
      });
    },
  };
}

export class SettingsPopover implements UiComponent {
  readonly el: HTMLElement;
  private switches = new Map<BoolPref | 'demo', SwitchRefs>();
  private bubbles: ReturnType<typeof segmented<UiPrefs['bubbles']>>;
  private liveliness: ReturnType<typeof segmented<UiPrefs['liveliness']>>;
  private daylight: ReturnType<typeof segmented<UiPrefs['daylight']>>;
  private theme: ReturnType<typeof segmented<UiPrefs['theme']>>;
  private language: ReturnType<typeof segmented<LanguageChoice>>;
  private soundGroup: SoundSettingsGroup;
  private demoGroup: HTMLElement;
  /** 仅在手机页面（带登录的远程端口）：退出这台设备。 */
  private remoteGroup: HTMLElement;
  private logoutBtn: HTMLButtonElement;
  private pathsGroup: PathsSettingsGroup;
  private visibility: VisibilitySettingsGroup;
  private about: AboutGroup;
  private opsGroup: HTMLElement;
  private opsRefs = new Map<OpsRow['id'], { state: HTMLElement; hint: HTMLElement }>();
  private demoBusy = false;
  private anchor: HTMLElement | null = null;

  constructor(
    private ctx: UiContext,
    private notifier: Notifier,
    sound: SoundControl,
    /** OfficeCrew World 窗口：「外观」中的主题提示，以及把主题发送到大楼。 */
    private readonly world: WorldThemeLink,
  ) {
    const sw = (key: BoolPref | 'demo', label: string, hint: string, onToggle: () => void) => {
      const r = switchRow(label, hint, onToggle);
      this.switches.set(key, r);
      return r.row;
    };
    const flip = (key: BoolPref) => () => ctx.updatePrefs({ [key]: !ctx.prefs[key] } as Partial<UiPrefs>);

    this.bubbles = segmented<UiPrefs['bubbles']>(
      tr('活动气泡'),
      [
        ['all', tr('全部')],
        ['important', tr('重要')],
        ['none', tr('无')],
      ],
      (v) => ctx.updatePrefs({ bubbles: v }),
    );
    this.liveliness = segmented<UiPrefs['liveliness']>(
      tr('办公室活跃程度'),
      [
        ['calm', tr('安静')],
        ['normal', tr('正常')],
        ['lively', tr('活跃')],
      ],
      (v) => ctx.updatePrefs({ liveliness: v }),
    );
    this.daylight = segmented<UiPrefs['daylight']>(
      tr('昼夜循环'),
      [
        ['auto', tr('自动')],
        ['day', tr('始终白天')],
        ['night', tr('始终夜晚')],
      ],
      (v) => ctx.updatePrefs({ daylight: v }),
    );
    this.daylight.row.append(h('span', { class: 'ui-set__hint', text: tr('自动：天空、灯光和窗外阳光随本地时间变化。') }));
    this.theme = segmented<UiPrefs['theme']>(
      tr('办公室主题'),
      [['auto', tr('自动')], ['none', tr('无')], ['christmas', tr('圣诞节')], ['halloween', tr('万圣节')], ['mid_autumn', tr('中秋节')], ['national_day', tr('国庆节')], ['spring_festival', tr('春节')]],
      (v) => {
        ctx.updatePrefs({ theme: v });
        // 开启 World 且账号已通过时，主题也会发送到大楼（再次点击会重发）。
        void this.world.onThemePicked(v);
      },
    );
    this.theme.row.append(h('span', { class: 'ui-set__hint', text: tr('自动：10 月 1 日至 7 日显示国庆节主题；中秋节按预计算日期及其前后各一天显示；春节按预计算日期，自除夕至正月初六显示；10 月 8 日至 31 日显示万圣节主题；11 月 1 日至 12 月 26 日显示圣诞节主题；其余时间保持默认外观。无：始终使用默认外观。') }));
    this.soundGroup = new SoundSettingsGroup(ctx, sound);

    // 语言名称始终用该语言本身书写，让看不懂当前语言的人也能找到自己的。
    this.language = segmented<LanguageChoice>(
      tr('界面语言'),
      [['auto', tr('自动')], ...LOCALES.map((l): [LanguageChoice, string] => [l.id, l.name])],
      (v) => pickLanguage(v),
    );
    this.language.row.classList.add('ui-set--language');
    this.language.row.append(
      h('span', { class: 'ui-set__hint', text: tr('活动文本由服务器生成，遵循 OFFICECREW_LANG 或服务器系统语言（英语需设置 OFFICECREW_LANG=en）。') }),
    );

    this.demoGroup = h(
      'div',
      { class: 'ui-set-group' },
      h('h3', { text: tr('数据') }),
      sw('demo', tr('演示模式'), tr('在真实智能体旁添加虚构智能体。'), () => void this.toggleDemo()),
    );

    this.logoutBtn = h('button', { class: 'ui-btn', type: 'button', text: tr('退出登录'), on: { click: () => void this.logout() } }) as HTMLButtonElement;
    this.remoteGroup = h(
      'div',
      { class: 'ui-set-group', hidden: true },
      h('h3', { text: tr('手机访问') }),
      h(
        'div',
        { class: 'ui-set' },
        h(
          'div',
          { class: 'ui-set__text' },
          h('span', { class: 'ui-set__label', text: tr('退出此设备') }),
          h('span', { class: 'ui-set__hint', text: tr('结束本机登录（Cookie 副本也会失效）。再次访问需使用用户名和密码登录。') }),
        ),
        this.logoutBtn,
      ),
    );

    this.theme.row.append(world.themeNote);
    this.visibility = new VisibilitySettingsGroup(ctx);
    this.pathsGroup = new PathsSettingsGroup(ctx);
    this.about = new AboutGroup(ctx);
    this.opsGroup = h('div', { class: 'ui-set-group' }, h('h3', { text: tr('操作') }), ...this.buildOpsRows());

    const close = iconButton(ICONS.close, tr('关闭设置'), () => this.hide(), 'ui-icon-btn--sm');
    this.el = h(
      'div',
      { class: 'ui-popover ui-settings', role: 'dialog', tabIndex: -1, attrs: { 'aria-label': tr('设置'), id: 'ui-settings', popover: 'auto' } },
      h('div', { class: 'ui-popover__head' }, h('h2', { text: tr('设置') }), close),
      h('div', { class: 'ui-set-group' }, h('h3', { text: tr('外观') }), this.theme.row),
      h(
        'div',
        { class: 'ui-set-group' },
        h('h3', { text: tr('办公室') }),
        sw('showNames', tr('显示名称'), tr('在每个角色上方显示姓名标签。'), flip('showNames')),
        this.bubbles.row,
        this.liveliness.row,
        this.daylight.row,
      ),
      this.visibility.el,
      h(
        'div',
        { class: 'ui-set-group' },
        h('h3', { text: tr('提醒') }),
        sw('browserNotifications', tr('浏览器通知'), tr('有人需要你且窗口不在前台时发出系统通知。'), () => void this.toggleNotifications()),
        sw('showSessionHistory', tr('显示会话历史'), tr('开启后顶栏出现日历按钮，可按日期浏览会话（默认最近 7 天）。关闭后不显示。'), flip('showSessionHistory')),
        desktopHistoryHint(),
      ),
      this.soundGroup.el,
      h('div', { class: 'ui-set-group' }, h('h3', { text: tr('语言') }), this.language.row),
      this.opsGroup,
      this.pathsGroup.el,
      this.demoGroup,
      this.remoteGroup,
      this.about.el,
    );
    this.el.addEventListener('toggle', () => {
      this.anchor?.setAttribute('aria-expanded', String(this.isOpen));
      this.syncRootClass();
      if (this.isOpen) this.render();
    });
  }

  get isOpen(): boolean {
    try {
      return this.el.matches(':popover-open');
    } catch {
      return this.el.classList.contains('is-open');
    }
  }

  toggle(anchor: HTMLElement): void {
    this.anchor = anchor;
    if (this.isOpen) return this.hide();
    const r = anchor.getBoundingClientRect();
    this.el.style.top = `${Math.round(r.bottom + 8)}px`;
    this.el.style.right = `${Math.max(8, Math.round(innerWidth - r.right - 4))}px`;
    if (typeof this.el.showPopover === 'function') this.el.showPopover();
    else this.el.classList.add('is-open');
    anchor.setAttribute('aria-expanded', 'true');
    this.syncRootClass();
    // 把焦点移入 popover（不在具体控件上显示焦点环）。
    this.el.focus();
  }

  /** 打开（若已关闭）并滚动到「关于」区块。 */
  showAbout(anchor: HTMLElement): void {
    if (!this.isOpen) this.toggle(anchor);
    this.render();
    requestAnimationFrame(() => this.about.highlight());
  }

  hide(): void {
    if (typeof this.el.hidePopover === 'function' && this.isOpen) this.el.hidePopover();
    this.el.classList.remove('is-open');
    this.anchor?.setAttribute('aria-expanded', 'false');
    this.syncRootClass();
  }

  /** popover 打开时提示收起（不出现在它背后或旁边）。 */
  private syncRootClass(): void {
    this.ctx.root.classList.toggle('has-popover', this.isOpen);
  }

  private async logout(): Promise<void> {
    this.logoutBtn.disabled = true;
    if (!(await remoteLogout())) {
      this.logoutBtn.disabled = false;
      this.ctx.announce(tr('无法退出登录：服务器没有响应。'));
    }
  }

  render(): void {
    const p = this.ctx.prefs;
    for (const [key, r] of this.switches) {
      const on = key === 'demo' ? !!this.ctx.store.liveSnapshot?.meta.demo : p[key];
      setAttr(r.btn, 'aria-checked', String(on));
      r.btn.disabled = key === 'demo' && this.demoBusy;
    }
    this.bubbles.set(p.bubbles);
    this.liveliness.set(p.liveliness);
    this.daylight.set(p.daylight);
    this.theme.set(p.theme);
    this.language.set(savedLanguage());
    this.soundGroup.render();
    this.visibility.render();
    this.renderOps();
    void this.pathsGroup.render();
    setHidden(this.demoGroup, this.ctx.store.mock || access().remote);
    setHidden(this.remoteGroup, !access().remote);
    this.about.render();

    const notif = this.switches.get('browserNotifications')!;
    const state = notificationState();
    const hint =
      state === 'unsupported'
        ? tr('此浏览器不支持通知。')
        : state === 'denied'
          ? tr('已被浏览器阻止：请在网站权限中允许通知。')
          : tr('有人需要你且窗口不在前台时发出系统通知。');
    setText(notif.hint, hint);
    notif.btn.disabled = state === 'unsupported';
  }

  private buildOpsRows(): HTMLElement[] {
    return opsRows(opsEnvFrom(null, access(), false, false)).map((row) => {
      const state = h('span', { class: 'ui-ops__state' });
      const hint = h('span', { class: 'ui-set__hint' });
      const label = h('span', { class: 'ui-set__label', text: row.label });
      this.opsRefs.set(row.id, { state, hint });
      return h('div', { class: 'ui-set ui-set--stack ui-ops' }, h('div', { class: 'ui-ops__line' }, label, state), hint);
    });
  }

  private renderOps(): void {
    const rows = opsRows(opsEnvFrom(this.ctx.store.snapshot, access(), this.ctx.store.mock, this.ctx.store.replaying));
    for (const row of rows) {
      const refs = this.opsRefs.get(row.id);
      if (!refs) continue;
      setText(refs.state, row.state);
      refs.state.className = `ui-ops__state is-${row.kind}`;
      setText(refs.hint, row.hint);
    }
  }

  private async toggleNotifications(): Promise<void> {
    if (this.ctx.prefs.browserNotifications) {
      this.ctx.updatePrefs({ browserNotifications: false });
      return;
    }
    const state = await this.notifier.enableBrowserNotifications();
    this.ctx.updatePrefs({ browserNotifications: state === 'granted' });
    if (state === 'denied') this.ctx.announce(tr('浏览器已阻止通知。'));
  }

  private async toggleDemo(): Promise<void> {
    if (this.demoBusy) return;
    this.demoBusy = true;
    this.render();
    const enable = !this.ctx.store.snapshot?.meta.demo;
    try {
      const ok = await this.ctx.store.setDemo(enable);
      this.ctx.announce(ok ? (enable ? tr('演示模式已开启。') : tr('演示模式已关闭。')) : tr('无法切换演示模式。'));
    } catch {
      this.ctx.announce(tr('无法连接服务器。'));
    } finally {
      this.demoBusy = false;
      this.ctx.invalidate();
    }
  }
}

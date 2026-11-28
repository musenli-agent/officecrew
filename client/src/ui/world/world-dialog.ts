// OfficeCrew World 窗口：一个模态 <dialog>（top layer、背景变暗、焦点锁定、Esc 关闭），可由顶栏的
// 专属按钮（城市图标，仅在配置了世界服务器时出现）打开，也可由版本号旁的「在世界里」/「已暂停」chip、
// 引导弹窗（「创建账号」「创建角色」）以及「离开期间发生了什么」提示打开。内容是
// WorldSettingsGroup（settings-world.ts）：账号、等候名单、角色、「你的大楼」、设备、账号与数据、
// 已屏蔽以及退出。标题栏包含像素大楼、标题、账号状态 chip 和关闭按钮；主体可滚动。
// 设置 › 外观中的主题提示仍来自该分组（themeNote/onThemePicked），所以分组放在这里，popover 只接收这两个。
//
// 同时打开两个模态（注册后紧接着的等候名单弹窗，或「查看已发送内容」）：
// showModal() 在 top layer 中堆叠，Esc 只关闭最上面那个，它关闭后焦点回到这个窗口。
import { tr } from '../../../../shared/i18n';
import type { WorldSource, WorldThemeChoice } from '../../net/world';
import type { UiComponent, UiContext } from '../context';
import { h, iconButton, setHidden } from '../dom';
import { ICONS } from '../icons';
import { WorldSettingsGroup, worldGate } from './settings-world';
import { WORLD_BUILDING_ICON } from './world-popups';
import { worldSectionMode, type WorldScreen } from './world-model';

const TITLE_ID = 'ui-world-dialog-title';

/** 设置需要从 World 拿的东西：外观里的主题提示，以及把选中的主题发送到大楼。 */
export interface WorldThemeLink {
  readonly themeNote: HTMLElement;
  onThemePicked(theme: WorldThemeChoice): Promise<void>;
}

export class WorldDialog implements UiComponent, WorldThemeLink {
  readonly el: HTMLDialogElement;
  private readonly group: WorldSettingsGroup;
  private readonly body: HTMLElement;
  private readonly title: HTMLElement;
  /** 打开前持有焦点的元素（顶栏按钮、chip……）：关闭后把焦点还回去。 */
  private opener: HTMLElement | null = null;

  constructor(
    private readonly ctx: UiContext,
    private readonly src: WorldSource,
    /** 顶栏按钮：未配置世界服务器时隐藏，并获得 aria-expanded。 */
    private readonly button: HTMLElement,
  ) {
    this.group = new WorldSettingsGroup(ctx, src);
    const badge = h('span', { class: 'ui-world-dialog__badge', attrs: { 'aria-hidden': 'true' } });
    badge.innerHTML = WORLD_BUILDING_ICON;
    this.title = h('h2', { class: 'ui-world-dialog__title', text: tr('OfficeCrew World'), tabIndex: -1, attrs: { id: TITLE_ID } });
    const close = iconButton(ICONS.close, tr('Fechar (Esc)'), () => this.close(), 'ui-icon-btn--sm');
    this.body = h('div', { class: 'ui-world-dialog__body' }, this.group.el);
    this.el = h(
      'dialog',
      // `aria-modal` 仅在打开时设置（关闭后 <dialog> 仍留在 DOM 里，不能看起来像打开的模态）。
      { class: 'ui-world-dialog', attrs: { 'aria-labelledby': TITLE_ID } },
      h('div', { class: 'ui-world-dialog__head' }, badge, h('div', { class: 'ui-world-dialog__heading' }, this.title, this.group.chip), close),
      this.body,
    );
    // 点击背景（内容之外）时关闭。
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) this.close();
    });
    // 键盘事件留在窗口内：办公区的快捷键不会在其下触发。Esc 关闭（模态 <dialog>
    // 本来就会这样；没有 showModal 时我们在这里处理），并且不会传达到快捷键。
    this.el.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key !== 'Escape' || typeof this.el.showModal === 'function') return;
      e.preventDefault();
      this.close();
    });
    this.el.addEventListener('close', () => this.onClosed());
  }

  get themeNote(): HTMLElement {
    return this.group.themeNote;
  }

  onThemePicked(theme: WorldThemeChoice): Promise<void> {
    return this.group.onThemePicked(theme);
  }

  get isOpen(): boolean {
    return this.el.open;
  }

  /** 打开（若已关闭），带 `screen` 时跳到指定界面（注册、角色、大楼……）。 */
  show(screen?: WorldScreen, opener?: HTMLElement | null): void {
    this.group.show(screen);
    if (this.el.open) return;
    this.opener = opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    if (typeof this.el.showModal === 'function') this.el.showModal();
    else this.el.setAttribute('open', '');
    this.el.setAttribute('aria-modal', 'true');
    this.button.setAttribute('aria-expanded', 'true');
    this.body.scrollTop = 0;
    // 焦点从标题开始（屏幕阅读器会播报窗口）；带表单的界面会跳到第一个字段。
    this.title.focus({ preventScroll: true });
    this.ctx.invalidate();
  }

  toggle(opener?: HTMLElement | null): void {
    if (this.el.open) this.close();
    else this.show(undefined, opener);
  }

  close(): void {
    if (!this.el.open) return;
    this.el.removeAttribute('aria-modal');
    if (typeof this.el.close === 'function') this.el.close();
    else {
      this.el.removeAttribute('open');
      this.onClosed();
    }
  }

  private onClosed(): void {
    this.button.setAttribute('aria-expanded', 'false');
    if (this.opener?.isConnected) this.opener.focus({ preventScroll: true });
    this.opener = null;
    this.ctx.invalidate();
  }

  render(): void {
    // 未配置世界服务器（或通过手机端口访问）时，连按钮都不显示。
    const hidden = worldSectionMode(this.src.meta(), worldGate(this.ctx, this.src)) === 'hidden';
    setHidden(this.button, hidden);
    if (hidden && this.el.open) this.close();
    this.group.render(this.el.open);
  }
}

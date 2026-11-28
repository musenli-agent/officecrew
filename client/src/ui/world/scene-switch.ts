// 顶栏的世界按钮：在办公区和 OfficeCrew World 城市之间切换（「办公区」按钮或 Esc 返回）。
// 仅在场景可用时出现：来自本地服务器的 `meta.world.scene.available`（演示模式下需要
// 账号已放行），页面来自本机（绝不通过手机端口），且从不在 timelapse 中显示。场景本身由 app.ts 挂载
//（CitySceneHost）；这里只负责按钮、界面的「在城市中」状态（#ui 上的 `is-city` 类）以及往返切换。
import { tr } from '../../../../shared/i18n';
import type { WorldSource } from '../../net/world';
import type { Selection } from '../../world/api';
import type { UiComponent, UiContext } from '../context';
import { h, setAttr, setHidden, setText, setTitle } from '../dom';
import { ICONS } from '../icons';
import { worldGate } from './settings-world';
import { worldSectionMode, type WorldGate } from './world-model';

/** 界面需要从城市场景拿到的东西（在 app.ts 中实现，场景按需加载）。 */
export interface CitySceneHost {
  readonly open: boolean;
  /** 显示城市（首次会加载场景）并隐藏办公区。 */
  show(): Promise<void>;
  hide(): void;
  zoomBy(factor: number): void;
  recenter(): void;
  /** Esc：关闭城市中打开的东西（卡片）；false = 没有可关闭的。 */
  escape(): boolean;
  /** 「看看别人看到的」：进入自己的大楼（城市已打开时）。 */
  visitOwn?(): void;
}

/**
 * 世界场景是否可用？`meta.world.scene.available`（来自本地服务器：账号已放行、已创建角色、
 * 终端锁以及未被封禁或停用；演示模式下由 FakeWorldApi 提供；没有该字段则不可用）以及
 * 页面由本机打开：snapshot 也会发到手机，但场景路由不会（与世界区块和顶栏徽章一致）。
 */
export function citySceneAvailable(src: WorldSource, gate: WorldGate): boolean {
  const meta = src.meta();
  return meta?.scene?.available === true && worldSectionMode(meta, gate) === 'active';
}

export class SceneSwitch implements UiComponent {
  readonly button: HTMLButtonElement;
  private readonly icon: HTMLElement;
  private readonly label: HTMLElement;
  private busy = false;
  private autoOpen: boolean;

  constructor(
    private readonly ctx: UiContext,
    private readonly src: WorldSource,
    private readonly host: CitySceneHost,
    private readonly onChange: () => void,
  ) {
    this.icon = h('span', { class: 'ui-scene-btn__icon', attrs: { 'aria-hidden': 'true' } });
    this.label = h('span', { class: 'ui-scene-btn__label' });
    this.button = h('button', { class: 'ui-scene-btn', type: 'button', hidden: true, on: { click: () => void this.toggle() } }, this.icon, this.label);
    // ?scene=city：直接在城市中打开（演示模式的截图）
    this.autoOpen = typeof location !== 'undefined' && new URLSearchParams(location.search).get('scene') === 'city';
  }

  get inCity(): boolean {
    return this.host.open;
  }

  private available(): boolean {
    return citySceneAvailable(this.src, worldGate(this.ctx, this.src)) && !this.ctx.store.replaying && !this.ctx.isTimelapseOpen();
  }

  async toggle(): Promise<void> {
    if (this.host.open) this.close();
    else await this.open();
  }

  async open(): Promise<void> {
    if (this.busy || this.host.open || !this.available()) return;
    this.busy = true;
    try {
      // 抽屉和终端会关闭：在城市里没有选中的 agent
      if (this.ctx.selection()) this.ctx.select(null);
      await this.host.show();
      this.ctx.announce(tr('Você está na cidade do OfficeCrew World. Esc volta ao escritório.'));
    } catch (err) {
      console.error('[ui] a cidade não abriu', err);
    } finally {
      this.busy = false;
      this.onChange();
    }
  }

  /** 「看看别人看到的」：打开城市（如需要）并进入自己的大楼。 */
  async visitOwn(): Promise<void> {
    if (!this.host.open) await this.open();
    if (this.host.open) this.host.visitOwn?.();
  }

  close(): void {
    if (!this.host.open) return;
    this.host.hide();
    this.ctx.announce(tr('De volta ao escritório.'));
    this.onChange();
  }

  /**
   * 城市打开时选中 agent 或房间（提示、回答、通知、交付）会返回办公区：在城市中
   * 抽屉和终端是隐藏的。由 `ctx.select` 在测量可用区域并聚焦之前调用。
   */
  leaveFor(sel: Selection): void {
    if (sel) this.close();
  }

  render(): void {
    const ok = this.available();
    // 场景已下线（账号、timelapse）：返回办公区
    if (!ok && this.host.open) this.close();
    setHidden(this.button, !ok && !this.host.open);
    const city = this.host.open;
    this.icon.innerHTML = city ? ICONS.office : ICONS.city;
    setText(this.label, city ? tr('Escritório') : tr('Mundo'));
    const title = city ? tr('Voltar ao escritório (Esc)') : tr('Mundo: andar pela cidade do OfficeCrew World');
    setTitle(this.button, title);
    setAttr(this.button, 'aria-label', title);
    setAttr(this.button, 'aria-pressed', String(city));
    this.button.classList.toggle('is-city', city);
    if (this.autoOpen && ok) {
      this.autoOpen = false;
      void this.open();
    }
  }
}

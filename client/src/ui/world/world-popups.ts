// OfficeCrew World 发布弹窗，是真正的模态（top layer 中的 <dialog>，带背景变暗、焦点锁定
// 和 Esc 关闭），显示在办公区之上，当 OfficeCrew World 窗口打开时显示在其上方：
// - 「新功能：OfficeCrew World」，面向还没有账号的用户。「以后再说」关闭后 3 天再出现，最
//   多 3 次；「不再显示」彻底关闭；账号创建后永不再现。当设置或 World 窗口打开时会等待。
// - 「你在等候名单中」，紧接注册之后（或打开页面时已在等待），每个浏览器一次。
// - 「访问已放行！」，账号在页面打开时被放行（或打开时已放行但还没有角色），每个
//   浏览器一次；「创建角色」会在角色界面打开 OfficeCrew World 窗口。
// 由 nextWorldPopup（world-model.ts，纯逻辑并有测试）决定；弹窗出现时把记忆写入 localStorage
//（没有存储时只对当前页面有效）。仅在配置了 World 服务器且页面由本机
// 打开时生效：绝不通过手机端口、在 timelapse 中或演示模式下出现。
import { tr } from '../../../../shared/i18n';
import type { WorldSource } from '../../net/world';
import type { UiComponent, UiContext } from '../context';
import { h } from '../dom';
import { pixelIcon } from '../icons';
import { safeLocalStorage } from '../prefs';
import { extLink, WORLD_PRIVACY_URL } from './links';
import { worldGate } from './settings-world';
import {
  APPROVED_SEEN_KEY,
  EMPTY_POPUP_MEMORY,
  INVITE_SEEN_KEY,
  LAUNCH_KEY,
  nextWorldPopup,
  parsePopupMemory,
  serializePopupMemory,
  WAITLIST_SEEN_KEY,
  type WorldPopupKind,
  type WorldPopupMemory,
} from './world-model';

/** 像素大楼（世界是一座由大楼组成的城市）：弹窗的徽标和 World 窗口的标题栏都用它。 */
export const WORLD_BUILDING_ICON = pixelIcon(
  [
    '....####....',
    '....#..#....',
    '.##########.',
    '.#.##.##.##.',
    '.##########.',
    '.#.##.##.##.',
    '.##########.',
    '.#.##.##.##.',
    '.##########.',
    '.####..####.',
    '.####..####.',
    '############',
  ],
  { '#': 'currentColor' },
  'ui-px-icon ui-world-popup__icon',
);

export interface WorldPopupHooks {
  /** 在指定界面打开 OfficeCrew World 窗口（注册或角色）。 */
  openWorld(screen: 'register' | 'character'): void;
  /** 设置或 World 窗口已打开：发布弹窗会等待（另外两个在其上方）。 */
  panelOpen(): boolean;
}

const TITLE_ID = 'ui-world-popup-title';

export class WorldPopups implements UiComponent {
  readonly el: HTMLDialogElement;
  private memory: WorldPopupMemory;
  private open: WorldPopupKind | null = null;
  /** 弹窗之前持有焦点的元素（关闭后焦点回到那里）。 */
  private opener: HTMLElement | null = null;

  constructor(
    private readonly ctx: UiContext,
    private readonly src: WorldSource,
    private readonly hooks: WorldPopupHooks,
  ) {
    this.memory = this.load();
    // `aria-modal` 仅在打开时设置：关闭后 <dialog> 仍留在 DOM 中，不能看起来像打开的模态
    //（城市场景的键盘和办公区快捷键在存在模态时会停止）。
    this.el = h('dialog', { class: 'ui-world-popup', attrs: { 'aria-labelledby': TITLE_ID } });
    // 点击背景（内容之外）关闭，效果同「以后再说」/「稍后」。
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) this.close();
    });
    this.el.addEventListener('close', () => this.onClosed());
    // Esc 关闭（模态 <dialog> 本来就会这样；没有 showModal 时我们在这里处理），且不会传到办公区快捷键。
    this.el.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      if (typeof this.el.showModal !== 'function') {
        e.preventDefault();
        this.close();
      }
    });
  }

  render(): void {
    const meta = this.src.meta();
    if (this.open) {
      // 账号已通过其他途径创建（World 窗口、另一个标签页）：发布弹窗不再适用。
      if (this.open === 'launch' && meta?.state !== 'logged_out') this.close();
      return;
    }
    const gate = { ...worldGate(this.ctx, this.src), replaying: this.ctx.store.replaying };
    const d = nextWorldPopup(meta, gate, this.memory, Date.now());
    // 设置或 World 窗口打开时，发布弹窗等到下次读取（不计为一次出现）。
    if (d.show === 'launch' && this.hooks.panelOpen()) return;
    if (d.memory) this.remember(d.memory);
    if (d.show) this.show(d.show);
  }

  // ---------------------------------------------------------------- 内容

  private show(kind: WorldPopupKind): void {
    this.open = kind;
    const badge = h('span', { class: 'ui-world-popup__badge', attrs: { 'aria-hidden': 'true' } });
    badge.innerHTML = WORLD_BUILDING_ICON;
    const { title, body, actions, primary } = this.content(kind);
    this.el.className = `ui-world-popup is-${kind}`;
    this.el.replaceChildren(
      h('div', { class: 'ui-world-popup__head' }, badge, h('h2', { class: 'ui-world-popup__title', text: title, attrs: { id: TITLE_ID } })),
      h('div', { class: 'ui-world-popup__body' }, ...body),
      h('div', { class: 'ui-world-popup__actions' }, ...actions),
    );
    this.opener = typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (typeof this.el.showModal === 'function') {
      if (!this.el.open) this.el.showModal();
    } else {
      this.el.setAttribute('open', '');
    }
    this.el.setAttribute('aria-modal', 'true');
    primary.focus({ preventScroll: true });
  }

  private content(kind: WorldPopupKind): { title: string; body: HTMLElement[]; actions: HTMLElement[]; primary: HTMLButtonElement } {
    const hint = (text: string) => h('p', { class: 'ui-set__hint ui-world-popup__hint', text });
    const para = (text: string) => h('p', { class: 'ui-world-popup__text', text });
    if (kind === 'waitlist') {
      const ok = h('button', { class: 'ui-btn ui-btn--primary ui-world-popup__cta', type: 'button', text: tr('Entendi'), attrs: { autofocus: true }, on: { click: () => this.close() } });
      return {
        title: tr('Você está na lista de espera'),
        body: [
          para(tr('O acesso é liberado aos poucos, em lotes. Avisamos por e-mail quando chegar a sua vez.')),
          hint(tr('Enquanto isso, o OfficeCrew continua normal e nada do escritório é enviado.')),
        ],
        actions: [ok],
        primary: ok,
      };
    }
    if (kind === 'approved') {
      const create = h('button', { class: 'ui-btn ui-btn--primary ui-world-popup__cta', type: 'button', text: tr('Criar personagem'), attrs: { autofocus: true }, on: { click: () => this.go('character') } });
      return {
        title: tr('Acesso liberado!'),
        body: [para(tr('Chegou a sua vez: crie o seu personagem e entre na cidade.'))],
        actions: [create, h('button', { class: 'ui-btn', type: 'button', text: tr('Depois'), on: { click: () => this.close() } })],
        primary: create,
      };
    }
    const create = h('button', { class: 'ui-btn ui-btn--primary ui-world-popup__cta', type: 'button', text: tr('Criar conta'), attrs: { autofocus: true }, on: { click: () => this.go('register') } });
    return {
      title: tr('Novidade: OfficeCrew World'),
      body: [
        h('p', { class: 'ui-world-popup__lead', text: tr('Seu escritório agora pode virar um prédio numa cidade online, aceso enquanto os seus agentes trabalham.') }),
        h(
          'ul',
          { class: 'ui-world-popup__perks' },
          h('li', { text: tr('Seu escritório vira um prédio numa cidade em pixel art, aceso enquanto os seus agentes trabalham.') }),
          h('li', { text: tr('Crie um personagem, ande pela cidade e visite os prédios de outras pessoas.') }),
          h('li', { text: tr('Cumprimente quem passa e deixe likes nos prédios, sem chat e sem spam.') }),
        ),
        h(
          'p',
          { class: 'ui-world-popup__privacy' },
          tr('Nada do seu trabalho sai do computador: só o tema, quantos andares e se cada personagem está ocupado ou à toa.'),
          ' ',
          extLink(tr('Ver a lista'), WORLD_PRIVACY_URL),
        ),
        hint(tr('Nada é enviado enquanto você não criar a conta. O acesso é liberado aos poucos, por lista de espera.')),
      ],
      actions: [
        create,
        h('button', { class: 'ui-btn', type: 'button', text: tr('Agora não'), on: { click: () => this.close() } }),
        h('button', { class: 'ui-link-btn', type: 'button', text: tr('Não mostrar de novo'), on: { click: () => this.never() } }),
      ],
      primary: create,
    };
  }

  // ---------------------------------------------------------------- 操作

  private go(screen: 'register' | 'character'): void {
    this.close();
    this.hooks.openWorld(screen);
  }

  private never(): void {
    this.remember({ ...this.memory, launch: 'never' });
    this.close();
  }

  private close(): void {
    if (this.el.open) {
      if (typeof this.el.close === 'function') this.el.close();
      else this.el.removeAttribute('open');
    }
    this.el.removeAttribute('aria-modal');
    if (this.open) this.onClosed();
  }

  private onClosed(): void {
    if (!this.open) return;
    this.open = null;
    if (this.opener?.isConnected) this.opener.focus({ preventScroll: true });
    this.opener = null;
    this.ctx.invalidate();
  }

  // ---------------------------------------------------------------- 记忆

  private load(): WorldPopupMemory {
    try {
      const s = safeLocalStorage();
      if (!s) return { ...EMPTY_POPUP_MEMORY };
      return parsePopupMemory({ launch: s.getItem(LAUNCH_KEY), legacy: s.getItem(INVITE_SEEN_KEY), waitlist: s.getItem(WAITLIST_SEEN_KEY), approved: s.getItem(APPROVED_SEEN_KEY) });
    } catch {
      return { ...EMPTY_POPUP_MEMORY };
    }
  }

  private remember(m: WorldPopupMemory): void {
    this.memory = m;
    try {
      const s = safeLocalStorage();
      if (!s) return;
      const v = serializePopupMemory(m);
      for (const [key, value] of [
        [LAUNCH_KEY, v.launch],
        [WAITLIST_SEEN_KEY, v.waitlist],
        [APPROVED_SEEN_KEY, v.approved],
      ] as const) {
        if (value === null) s.removeItem(key);
        else s.setItem(key, value);
      }
    } catch {
      // 没有存储：记忆只对当前页面有效。
    }
  }
}

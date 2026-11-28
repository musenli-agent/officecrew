// 「你的大楼」卡片（OfficeCrew World 窗口，账号已通过）以及「查看已发送内容」窗口。
//
// 卡片显示连接状态、暂停、世界服务器要求的停止（带原因）和「不在世界里」；「退出世界」按钮
// 需要两次点击确认，与「退出账号」一致，并解释它与暂停的区别。阶段 6：
// 被暂停或封禁的账号获得「通过邮件申诉」（知道账号 id 时把它放进 mailto 的主题），
// 「未验证」的大楼显示徽标和「通过邮件提出异议」，世界维护则取代「重连中」显示。
// 卡片每次渲染都就地更新（计数和「上次上报」每几秒变化，但不重建整个
// 界面以免丢失焦点）。窗口显示本地服务器保存的上次上报原文
//（GET /api/world/last-uplink）：JSON、时间、字节大小以及世界的响应。规则和文案
// 在 world-model.ts（buildingView、ackView）。
import { tr } from '../../../../shared/i18n';
import type { WorldBuildingStatus, WorldClient, WorldLastUplink } from '../../net/world';
import { copyText, h, iconButton, setAttr, setHidden, setText, setVariant } from '../dom';
import { formatClock, relativeTime } from '../format';
import { ICONS } from '../icons';
import { BuildingSocial } from './away-summary';
import { extLink, WORLD_PRIVACY_URL } from './links';
import { ackView, appealMailto, buildingView, bytesText, leaveHint, prettyUplink, worldErrorText } from './world-model';

export interface BuildingHost {
  readonly client: WorldClient | null;
  /** 按最后一个状态得到的大楼（之前则用 snapshot）。 */
  building(): WorldBuildingStatus | undefined;
  hasPlayer(): boolean;
  /** 重新读取状态（暂停或恢复之后）。 */
  refresh(): void;
  /** 打开「查看已发送内容」窗口。 */
  openSent(opener: HTMLElement): void;
  /** 「看看别人看到的」：从城市进入自己的大楼（null：这里没有挂载世界场景）。 */
  visitOwn?(): (() => void) | null;
  now(): number;
  /** 世界中的账号 id，若本地服务器已知（用于申诉邮件的主题）。 */
  accountId?(): string | undefined;
  /** 世界正在维护（最后一个状态带 `maintenance`）。 */
  maintenance?(): boolean;
}

export class BuildingCard {
  readonly el: HTMLElement;
  private readonly badge: HTMLElement;
  private readonly desc: HTMLElement;
  private readonly stats: HTMLElement;
  private readonly rejected: HTMLElement;
  private readonly rejectedReason: HTMLElement;
  private readonly actions: HTMLElement;
  private readonly toggleBtn: HTMLButtonElement;
  private readonly sentBtn: HTMLButtonElement;
  private readonly visitBtn: HTMLButtonElement;
  private readonly hint: HTMLElement;
  private readonly error: HTMLElement;
  private readonly leaveRow: HTMLElement;
  private readonly leaveBtn: HTMLButtonElement;
  private readonly unverified: HTMLElement;
  private readonly appealRow: HTMLElement;
  private readonly appealLink: HTMLAnchorElement;
  private readonly appealHint: HTMLElement;
  /** 阶段 5：大楼代码和「离开期间发生了什么」。 */
  private readonly social: BuildingSocial;
  private statsKey = '';
  private busy = false;
  private action: 'pause' | 'resume' | 'join' | null = null;
  /** 「退出世界」已点击一次：第二次确认。 */
  private confirmingLeave = false;

  constructor(private readonly host: BuildingHost) {
    const titleId = 'ui-world-building-title';
    this.badge = h('span', { class: 'ui-world__bstate' });
    this.desc = h('p', { class: 'ui-world__bdesc' });
    this.stats = h('ul', { class: 'ui-world__bstats', attrs: { 'aria-label': tr('Seu prédio agora') } });
    this.rejectedReason = h('span');
    this.rejected = h('p', { class: 'ui-world__brejected', role: 'status', hidden: true }, h('strong', { text: tr('O mundo recusou a última remessa.') }), ' ', this.rejectedReason);
    this.toggleBtn = h('button', { class: 'ui-btn', type: 'button', on: { click: () => void this.toggle() } });
    this.sentBtn = h('button', { class: 'ui-btn', type: 'button', text: tr('Ver o que foi enviado'), attrs: { 'aria-haspopup': 'dialog' }, on: { click: () => host.openSent(this.sentBtn) } });
    this.visitBtn = h('button', {
      class: 'ui-btn',
      type: 'button',
      text: `👁 ${tr('Ver como os outros veem')}`,
      title: tr('Entrar no seu prédio pela cidade e ver o que quem visita vê (sem nada do escritório real)'),
      hidden: true,
      on: { click: () => host.visitOwn?.()?.() },
    });
    this.actions = h('div', { class: 'ui-world__actions' }, this.toggleBtn, this.sentBtn, this.visitBtn);
    this.hint = h('p', { class: 'ui-set__hint' });
    this.error = h('p', { class: 'ui-world__error', role: 'alert', hidden: true });
    this.leaveBtn = h('button', { class: 'ui-btn', type: 'button', text: tr('Sair do mundo'), on: { click: () => void this.leave() } });
    this.leaveRow = h('div', { class: 'ui-world__leave' }, h('p', { class: 'ui-set__hint', text: leaveHint() }), h('div', { class: 'ui-world__actions' }, this.leaveBtn));
    this.unverified = h('p', { class: 'ui-world__unverified', role: 'status', hidden: true });
    this.appealLink = h('a', { class: 'ui-btn', attrs: { href: appealMailto() } });
    this.appealHint = h('span', { class: 'ui-set__hint' });
    this.appealRow = h('div', { class: 'ui-world__appeal', hidden: true }, this.appealHint, h('div', { class: 'ui-world__actions' }, this.appealLink));
    this.social = new BuildingSocial({ client: host.client, building: () => host.building(), refresh: () => host.refresh() });
    this.el = h(
      'section',
      { class: 'ui-world__building', attrs: { 'aria-labelledby': titleId } },
      h(
        'div',
        { class: 'ui-world__bhead' },
        h('span', { class: 'ui-world__bart', attrs: { 'aria-hidden': 'true' } }),
        h('div', { class: 'ui-world__btitle' }, h('h4', { text: tr('Seu prédio'), attrs: { id: titleId } }), this.badge),
      ),
      this.desc,
      this.unverified,
      this.stats,
      this.social.el,
      this.rejected,
      this.appealRow,
      this.actions,
      this.hint,
      this.leaveRow,
      this.error,
    );
    this.sync();
  }

  /** 就地更新（开销小：只改动变化的部分）。 */
  sync(): void {
    const v = buildingView(this.host.building(), this.host.hasPlayer(), this.host.now(), { maintenance: this.host.maintenance?.() });
    setVariant(this.el, 'is-', v.state);
    setText(this.badge, v.label);
    setText(this.desc, v.desc);
    const key = v.stats.join('\n');
    if (key !== this.statsKey) {
      this.statsKey = key;
      this.stats.replaceChildren(...v.stats.map((t) => h('li', { text: t })));
    }
    setHidden(this.stats, !v.stats.length);
    setHidden(this.rejected, !v.rejected);
    setText(this.rejectedReason, v.rejected ?? '');
    // 「查看已发送内容」始终保留（没有角色时什么都没发出：窗口里会说明）；暂停按钮只在有时显示。
    setHidden(this.toggleBtn, !v.toggle);
    setHidden(this.hint, !v.toggle);
    if (v.toggle && !this.busy) {
      this.action = v.toggle.action;
      setText(this.toggleBtn, v.toggle.text);
      setText(this.hint, v.toggle.hint);
    }
    // 别人眼中的自己的大楼：大楼在世界中（点亮或暂停）且世界场景可用时
    setHidden(this.visitBtn, !(v.state === 'connected' || v.state === 'paused' || v.state === 'reconnecting') || !this.host.visitOwn?.());
    setHidden(this.leaveRow, !v.leave);
    if (!v.leave && this.confirmingLeave) this.resetLeave();
    setText(this.unverified, v.unverified ?? '');
    setHidden(this.unverified, !v.unverified);
    setHidden(this.appealRow, !v.appeal);
    if (v.appeal) {
      setText(this.appealLink, v.appeal.text);
      setText(this.appealHint, v.appeal.hint);
      setAttr(this.appealLink, 'href', appealMailto(this.host.accountId?.()));
    }
    this.social.sync();
  }

  private resetLeave(): void {
    this.confirmingLeave = false;
    setText(this.leaveBtn, tr('Sair do mundo'));
    this.leaveBtn.classList.remove('is-danger');
  }

  /** 两次点击的「退出世界」：第一次请求确认，第二次把大楼撤出。 */
  private async leave(): Promise<void> {
    const client = this.host.client;
    if (this.busy || !client) return;
    if (!this.confirmingLeave) {
      this.confirmingLeave = true;
      setText(this.leaveBtn, tr('Confirmar: sair do mundo'));
      this.leaveBtn.classList.add('is-danger');
      return;
    }
    this.busy = true;
    this.leaveBtn.disabled = true;
    this.toggleBtn.disabled = true;
    setAttr(this.leaveBtn, 'aria-busy', 'true');
    setHidden(this.error, true);
    const r = await client.leave();
    this.busy = false;
    this.leaveBtn.disabled = false;
    this.toggleBtn.disabled = false;
    setAttr(this.leaveBtn, 'aria-busy', null);
    this.resetLeave();
    if (!r.ok) {
      setText(this.error, worldErrorText(r.code, 'leave'));
      setHidden(this.error, false);
    }
    this.host.refresh();
  }

  private async toggle(): Promise<void> {
    const client = this.host.client;
    const action = this.action;
    if (this.busy || !client || !action) return;
    this.busy = true;
    this.toggleBtn.disabled = true;
    setAttr(this.toggleBtn, 'aria-busy', 'true');
    setHidden(this.error, true);
    const r = action === 'pause' ? await client.pause() : action === 'join' ? await client.join() : await client.resume();
    this.busy = false;
    this.toggleBtn.disabled = false;
    setAttr(this.toggleBtn, 'aria-busy', null);
    if (!r.ok) {
      setText(this.error, worldErrorText(r.code, action));
      setHidden(this.error, false);
    }
    this.host.refresh();
  }
}

/**
 * 「查看已发送内容」窗口。位于 OfficeCrew World 窗口内部（一个 <dialog> 套在另一个里）：以
 * 模态打开时会升到 top layer 顶部而不关闭 World 窗口，Esc 或点击外部只关闭它。
 */
export class SentDialog {
  readonly el: HTMLDialogElement;
  private readonly body: HTMLElement;
  private req = 0;
  private opener: HTMLElement | null = null;

  constructor(
    private readonly client: () => WorldClient | null,
    private readonly now: () => number,
  ) {
    const titleId = 'ui-world-sent-title';
    this.body = h('div', { class: 'ui-world-sent__content' });
    const close = iconButton(ICONS.close, tr('Fechar'), () => this.close(), 'ui-icon-btn--sm');
    this.el = h(
      'dialog',
      { class: 'ui-world-sent', attrs: { 'aria-labelledby': titleId } },
      h(
        'div',
        { class: 'ui-world-sent__body' },
        h('div', { class: 'ui-world-sent__head' }, h('h2', { class: 'ui-world-sent__title', text: tr('O que foi enviado'), attrs: { id: titleId } }), close),
        this.body,
      ),
    ) as HTMLDialogElement;
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) this.close();
    });
    this.el.addEventListener('close', () => {
      this.req++;
      this.opener?.focus();
      this.opener = null;
    });
  }

  get isOpen(): boolean {
    return this.el.open;
  }

  async open(opener?: HTMLElement): Promise<void> {
    this.opener = opener ?? null;
    if (!this.el.open) {
      try {
        this.el.showModal();
      } catch {
        this.el.setAttribute('open', '');
      }
    }
    await this.load();
  }

  close(): void {
    if (this.el.open) this.el.close();
  }

  private async load(): Promise<void> {
    const client = this.client();
    if (!client) return;
    const req = ++this.req;
    this.body.replaceChildren(h('p', { class: 'ui-set__hint', text: tr('Carregando…') }));
    const r = await client.lastUplink();
    if (req !== this.req) return;
    if (!r.ok) {
      const retry = h('button', { class: 'ui-btn ui-btn--sm', type: 'button', text: tr('Tentar de novo'), on: { click: () => void this.load() } });
      this.body.replaceChildren(h('p', { class: 'ui-world__error', role: 'alert', text: worldErrorText(r.code, 'sent') }), h('div', { class: 'ui-world__actions' }, retry));
      return;
    }
    this.body.replaceChildren(...(r.data ? this.sent(r.data) : this.nothing()));
  }

  private nothing(): Node[] {
    return [
      h('p', { class: 'ui-world-sent__lead', text: tr('Nada saiu deste computador ainda: o prédio entra no mundo com a primeira remessa.') }),
      h('p', { class: 'ui-set__hint' }, extLink(tr('O que pode sair e o que nunca sai'), WORLD_PRIVACY_URL)),
    ];
  }

  private sent(last: WorldLastUplink): Node[] {
    const json = prettyUplink(last.uplink);
    const ack = ackView(last.ack, last.bytes);
    const copy = h('button', { class: 'ui-btn', type: 'button', text: tr('Copiar') });
    let timer: ReturnType<typeof setTimeout> | undefined;
    copy.addEventListener('click', async () => {
      const ok = await copyText(json);
      setText(copy, ok ? tr('Copiado!') : tr('Não deu para copiar'));
      clearTimeout(timer);
      timer = setTimeout(() => setText(copy, tr('Copiar')), 1600);
    });
    const ackEl = h(
      'p',
      { class: `ui-world-sent__ack is-${ack.kind}` },
      h('strong', { text: ack.label }),
      ack.reason ? ' ' : null,
      ack.reason,
    );
    return [
      h(
        'ul',
        { class: 'ui-world-sent__meta' },
        h('li', { text: tr('Enviada {0} ({1})', [relativeTime(last.at, this.now()), formatClock(last.at)]) }),
        h('li', { text: bytesText(last.bytes) }),
      ),
      ackEl,
      h(
        'p',
        { class: 'ui-world-sent__lead' },
        tr('Isto é tudo o que saiu do seu computador. Nenhum caminho, nome de projeto, texto ou horário do escritório.'),
        ' ',
        extLink(tr('O que pode sair e o que nunca sai'), WORLD_PRIVACY_URL),
      ),
      h('pre', { class: 'ui-world-sent__json', tabIndex: 0, text: json, attrs: { 'aria-label': tr('Pacote enviado (JSON)') } }),
      h('div', { class: 'ui-world__actions' }, copy, h('button', { class: 'ui-btn', type: 'button', text: tr('Fechar'), on: { click: () => this.close() } })),
    ];
  }
}

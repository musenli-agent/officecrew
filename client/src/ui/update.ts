// 新版本提示：当服务器开始提供另一个客户端 build（例如执行 `npm run docker:up` 之后），
// 这个页面就过时了——它不认识新的状态和功能。此时显示提示，并在几秒后自动刷新（可以推迟）。
import type { OfficeStore } from '../net/store';
import { h, setHidden, setText } from './dom';
import { tr } from '../../../shared/i18n';

const RELOAD_IN_S = 5;

export class UpdateBanner {
  readonly el: HTMLElement;
  private text: HTMLElement;
  private timer: ReturnType<typeof setInterval> | null = null;
  private left = RELOAD_IN_S;

  constructor(store: OfficeStore, private reload: () => void = () => location.reload()) {
    this.text = h('span');
    const now = h('button', { class: 'ui-btn ui-btn--sm', type: 'button', text: tr('Recarregar agora'), on: { click: () => this.reload() } });
    const later = h('button', { class: 'ui-btn ui-btn--sm', type: 'button', text: tr('Depois'), on: { click: () => this.postpone() } });
    this.el = h(
      'div',
      { class: 'ui-banner ui-banner--update', role: 'status', hidden: true },
      h('span', { class: 'ui-banner__dot', attrs: { 'aria-hidden': 'true' } }),
      h('span', { class: 'ui-banner__text' }, this.text),
      now,
      later,
    );
    store.on('update', () => this.start());
  }

  private start(): void {
    setHidden(this.el, false);
    this.tick();
    this.timer = setInterval(() => this.tick(), 1_000);
  }

  private tick(): void {
    if (this.left <= 0) {
      this.stop();
      this.reload();
      return;
    }
    setText(this.text, tr('O OfficeCrew foi atualizado. Recarregando em {0} s…', [this.left]));
    this.left--;
  }

  private postpone(): void {
    this.stop();
    setText(this.text, tr('O OfficeCrew foi atualizado. Recarregue a página quando quiser.'));
  }

  private stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

// OfficeCrew World 在办公区中的轻量社交（阶段 5）：
// - 「离开期间发生了什么」：主人不在时谁经过了大楼（来访、点赞以及他们留在门厅的印章，
//   不留名字）。显示在「你的大楼」卡片（OfficeCrew World 窗口）中，连接时还会在办公区角落
//   显示浮动卡片；关闭或「好，看到了」会发送 `summary.seen`（POST /api/world/summary/seen）。
// - 大楼代码（"HB-4F2K"），可以发给朋友，带「复制」。
// - 敲门：开启「有人敲门时提醒」后，当 `meta.world.building.knocks` 上升时提示
//  「有人敲了你的大楼的门」（不带名字）。
// 仅限本机（与 World 区块相同的锁），且绝不在 timelapse 中出现。模型是纯逻辑（有测试）。
import { intlLocale, tr } from '../../../../shared/i18n';
import type { Notice } from '../../../../shared/types';
import type { AwaySummary } from '../../../../shared/world/protocol';
import { stampIcon, stampLabel } from '../../../../shared/world/social-labels';
import type { WorldBuildingStatus, WorldClient, WorldSource } from '../../net/world';
import type { UiComponent, UiContext } from '../context';
import { copyText, h, prefersReducedMotion, setHidden, setText } from '../dom';
import { worldErrorText } from './world-model';
import './social.css';

// ------------------------------------------------------------------ 模型（纯逻辑）

export interface AwaySummaryView {
  /** 「自 10 月 14 日起」（主人看到上一份摘要的那天）。 */
  since: string;
  stats: Array<{ key: 'visits' | 'likes' | 'stamps'; icon: string; value: string; label: string }>;
  stamps: Array<{ id: string; icon: string; label: string; count: number }>;
  /** 供屏幕阅读器和提示使用的一句话。 */
  sentence: string;
}

/** "2026-10-14" → "14 de outubro"（UTC 日期，按日历日显示）。 */
export function dayLabel(day: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return '';
  try {
    return new Intl.DateTimeFormat(intlLocale(), { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  } catch {
    return `${m[3]}/${m[2]}`;
  }
}

const n = (v: number) => v.toLocaleString(intlLocale());

/** 卡片从一份摘要中显示的内容：三个计数、印章（收到最多的在前）和那句话。 */
export function awaySummaryView(s: AwaySummary): AwaySummaryView {
  const stampsTotal = s.stamps.reduce((t, x) => t + x.count, 0);
  const since = dayLabel(s.since);
  const visits = s.visits === 1 ? tr('1 visita') : tr('{0} visitas', [n(s.visits)]);
  const likes = s.likes === 1 ? tr('1 like') : tr('{0} likes', [n(s.likes)]);
  const stamps = stampsTotal === 1 ? tr('1 carimbo') : tr('{0} carimbos', [n(stampsTotal)]);
  return {
    since: since ? tr('desde {0}', [since]) : '',
    stats: [
      { key: 'visits', icon: '🚶', value: n(s.visits), label: s.visits === 1 ? tr('visita') : tr('visitas') },
      { key: 'likes', icon: '❤️', value: n(s.likes), label: s.likes === 1 ? tr('like') : tr('likes') },
      { key: 'stamps', icon: '📮', value: n(stampsTotal), label: stampsTotal === 1 ? tr('carimbo') : tr('carimbos') },
    ],
    stamps: [...s.stamps]
      .filter((x) => x.count > 0)
      .sort((a, b) => b.count - a.count)
      .map((x) => ({ id: x.stampId, icon: stampIcon(x.stampId), label: stampLabel(x.stampId), count: x.count })),
    sentence: tr('Enquanto você estava fora: {0}, {1} e {2}.', [visits, likes, stamps]),
  };
}

/** 顶栏 chip 上的「❤️ 3 hoje」（null = 无：今天没有赞或大楼未点亮）。 */
export function likesTodayChip(state: string | null, likes: number | undefined): { text: string; title: string } | null {
  if (state !== 'live' || !likes || likes < 1) return null;
  return { text: tr('❤️ {0} hoje', [likes]), title: likes === 1 ? tr('Seu prédio ganhou 1 like hoje.') : tr('Seu prédio ganhou {0} likes hoje.', [likes]) };
}

/** 摘要的键（同一份摘要不会在角落出现两次）。 */
export function summaryKey(s: AwaySummary | undefined): string {
  return s ? `${s.since}|${s.visits}|${s.likes}|${s.stamps.map((x) => `${x.stampId}:${x.count}`).join(',')}` : '';
}

/**
 * 自上次查看以来的新敲门：`last` = 这个页面已经看到的值（null = 还没看到任何值：第一次读取
 * 只记录、不提示，免得打开页面时旧敲门变成提示）。
 */
export function newKnocks(last: number | null, now: number | undefined): { last: number; fresh: number } {
  const cur = now ?? 0;
  if (last === null) return { last: cur, fresh: 0 };
  // OfficeCrew 重启了（计数回退）：重新记录
  if (cur < last) return { last: cur, fresh: 0 };
  return { last: cur, fresh: cur - last };
}

// ------------------------------------------------------------------ DOM：摘要（两处共用）

function summaryBody(v: AwaySummaryView, compact: boolean): HTMLElement {
  const stats = h(
    'ul',
    { class: 'ui-away__stats', attrs: { 'aria-label': v.sentence } },
    ...v.stats.map((s) => h('li', { class: `ui-away__stat is-${s.key}` }, h('span', { class: 'ui-away__icon', text: s.icon, attrs: { 'aria-hidden': 'true' } }), h('b', { text: s.value }), h('span', { text: s.label }))),
  );
  const wall = v.stamps.length
    ? h(
        'ul',
        { class: 'ui-away__stamps', attrs: { 'aria-label': tr('Carimbos na portaria') } },
        ...v.stamps.map((st, i) =>
          h(
            'li',
            { class: 'ui-away__stamp', title: st.label, style: `--i:${i};--r:${((i * 37) % 11) - 5}deg` },
            h('span', { class: 'ui-away__stamp-icon', text: st.icon, attrs: { 'aria-hidden': 'true' } }),
            compact ? null : h('span', { class: 'ui-away__stamp-label', text: st.label }),
            st.count > 1 ? h('span', { class: 'ui-away__stamp-count', text: `×${st.count}` }) : null,
          ),
        ),
      )
    : null;
  return h('div', { class: 'ui-away__body' }, stats, wall);
}

// ------------------------------------------------------------------ 「你的大楼」内部

export interface BuildingSocialHost {
  readonly client: WorldClient | null;
  building(): WorldBuildingStatus | undefined;
  /** 重新读取状态（「好，看到了」之后）。 */
  refresh(): void;
}

/** 「你的大楼」卡片中的大楼代码和「离开期间发生了什么」（就地更新）。 */
export class BuildingSocial {
  readonly el: HTMLElement;
  private readonly codeRow: HTMLElement;
  private readonly code: HTMLElement;
  private readonly copyBtn: HTMLButtonElement;
  private readonly summary: HTMLElement;
  private readonly summaryBody: HTMLElement;
  private readonly since: HTMLElement;
  private readonly seenBtn: HTMLButtonElement;
  private readonly error: HTMLElement;
  private key = '';
  private busy = false;

  constructor(private readonly host: BuildingSocialHost) {
    this.code = h('code', { class: 'ui-away__code' });
    this.copyBtn = h('button', { class: 'ui-btn ui-btn--sm', type: 'button', text: tr('Copiar'), on: { click: () => void this.copy() } });
    this.codeRow = h(
      'div',
      { class: 'ui-away__coderow', hidden: true },
      h('span', { class: 'ui-away__codelabel', text: tr('Código do prédio') }),
      this.code,
      this.copyBtn,
      h('span', { class: 'ui-set__hint ui-away__codehint', text: tr('Mande a um amigo: na cidade, "Ir para" leva direto à sua porta.') }),
    );
    this.since = h('span', { class: 'ui-away__since' });
    this.summaryBody = h('div');
    this.seenBtn = h('button', { class: 'ui-btn ui-btn--sm ui-btn--primary', type: 'button', text: tr('Ok, vi'), on: { click: () => void this.seen() } });
    this.error = h('p', { class: 'ui-world__error', role: 'alert', hidden: true });
    this.summary = h(
      'section',
      { class: 'ui-away ui-away--inline', hidden: true, attrs: { 'aria-label': tr('Enquanto você estava fora') } },
      h('div', { class: 'ui-away__head' }, h('span', { class: 'ui-away__badge', text: '📬', attrs: { 'aria-hidden': 'true' } }), h('div', { class: 'ui-away__titles' }, h('strong', { class: 'ui-away__title', text: tr('Enquanto você estava fora') }), this.since)),
      this.summaryBody,
      h('div', { class: 'ui-away__actions' }, this.seenBtn),
      this.error,
    );
    this.el = h('div', { class: 'ui-away__wrap' }, this.summary, this.codeRow);
    this.sync();
  }

  sync(): void {
    const b = this.host.building();
    setHidden(this.codeRow, !b?.code);
    setText(this.code, b?.code ?? '');
    const s = b?.summary;
    const key = summaryKey(s);
    if (key !== this.key) {
      this.key = key;
      if (s) {
        const v = awaySummaryView(s);
        setText(this.since, v.since);
        this.summaryBody.replaceChildren(summaryBody(v, false));
      }
      setHidden(this.error, true);
    }
    setHidden(this.summary, !s);
  }

  private async copy(): Promise<void> {
    const code = this.host.building()?.code;
    if (!code) return;
    const ok = await copyText(code);
    setText(this.copyBtn, ok ? tr('Copiado') : tr('Copiar'));
    setTimeout(() => setText(this.copyBtn, tr('Copiar')), 1600);
  }

  private async seen(): Promise<void> {
    const client = this.host.client;
    if (!client || this.busy) return;
    this.busy = true;
    this.seenBtn.disabled = true;
    const r = await client.summarySeen();
    this.busy = false;
    this.seenBtn.disabled = false;
    if (!r.ok) {
      setText(this.error, worldErrorText(r.code, 'summary'));
      setHidden(this.error, false);
      return;
    }
    setHidden(this.summary, true);
    this.host.refresh();
  }
}

// ------------------------------------------------------------------ 办公区：连接时的卡片与敲门

export interface WorldSocialHooks {
  /** 这个页面的 World 区块是否启用（本机、锁已通过）且账号已放行。 */
  active(): boolean;
  /** 快速提示（办公区的 toast）。 */
  toast(n: Notice): void;
  /** 打开 OfficeCrew World 窗口（「你的大楼」卡片在那里）。 */
  openWorld(): void;
}

/**
 * 连接时的「离开期间发生了什么」（办公区角落的卡片，直到「好，看到了」或关闭）以及每次
 * 敲门的提示。只读 meta（赞、敲门以及是否有摘要），并请求（本地）状态以显示摘要。
 */
export class WorldSocialNotifier implements UiComponent {
  readonly el: HTMLElement;
  private readonly since: HTMLElement;
  private readonly body: HTMLElement;
  private readonly error: HTMLElement;
  private readonly seenBtn: HTMLButtonElement;
  private knocksSeen: number | null = null;
  /** 卡片上的摘要（或本页已显示且被用户关闭的）。 */
  private shownKey = '';
  private dismissedKey = '';
  private loading = false;
  private busy = false;

  constructor(
    private readonly ctx: UiContext,
    private readonly src: WorldSource,
    private readonly hooks: WorldSocialHooks,
  ) {
    const titleId = 'ui-away-title';
    this.since = h('span', { class: 'ui-away__since' });
    this.body = h('div');
    this.error = h('p', { class: 'ui-world__error', role: 'alert', hidden: true });
    this.seenBtn = h('button', { class: 'ui-btn ui-btn--sm ui-btn--primary', type: 'button', text: tr('Ok, vi'), on: { click: () => void this.dismiss() } });
    const close = h('button', { class: 'ui-away__close', type: 'button', text: '×', title: tr('Fechar'), attrs: { 'aria-label': tr('Fechar') }, on: { click: () => void this.dismiss() } });
    this.el = h(
      'section',
      { class: 'ui-away ui-away--float', hidden: true, role: 'dialog', attrs: { 'aria-labelledby': titleId, 'aria-modal': 'false' } },
      h(
        'div',
        { class: 'ui-away__head' },
        h('span', { class: 'ui-away__badge', text: '📬', attrs: { 'aria-hidden': 'true' } }),
        h('div', { class: 'ui-away__titles' }, h('strong', { class: 'ui-away__title', text: tr('Enquanto você estava fora'), attrs: { id: titleId } }), this.since),
        close,
      ),
      this.body,
      h(
        'div',
        { class: 'ui-away__actions' },
        h('button', { class: 'ui-link-btn', type: 'button', text: tr('Ver o meu prédio'), on: { click: () => this.hooks.openWorld() } }),
        this.seenBtn,
      ),
      this.error,
    );
    this.el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        void this.dismiss();
      }
    });
  }

  private active(): boolean {
    return this.hooks.active() && this.src.meta()?.state === 'approved' && !this.ctx.store.replaying;
  }

  render(): void {
    if (!this.active()) {
      setHidden(this.el, true);
      return;
    }
    const b = this.src.meta()?.building;
    // 敲门：只提示本页上次查看之后的新敲门
    const k = newKnocks(this.knocksSeen, b?.knocks);
    this.knocksSeen = k.last;
    if (k.fresh > 0) {
      const text = k.fresh === 1 ? tr('Alguém bateu na porta do seu prédio.') : tr('Bateram {0} vezes na porta do seu prédio.', [k.fresh]);
      this.hooks.toast({ id: `world-knock-${Date.now()}`, level: 'info', text: `🚪 ${text}`, at: Date.now() });
      this.ctx.announce(text);
    }
    // 摘要：meta 说有摘要时请求状态（只有状态带来计数）
    if (!b?.awaySummary) {
      if (this.shownKey) this.hide();
      return;
    }
    if (!this.shownKey && !this.loading) void this.load();
  }

  private async load(): Promise<void> {
    const client = this.src.client;
    if (!client) return;
    this.loading = true;
    const r = await client.status();
    this.loading = false;
    const s = r.ok ? r.data.building?.summary : undefined;
    const key = summaryKey(s);
    if (!s || !key || key === this.dismissedKey || !this.active()) return;
    this.shownKey = key;
    const v = awaySummaryView(s);
    setText(this.since, v.since);
    this.body.replaceChildren(summaryBody(v, true));
    setHidden(this.error, true);
    this.el.classList.toggle('is-calm', prefersReducedMotion());
    setHidden(this.el, false);
    this.ctx.announce(v.sentence);
  }

  private hide(): void {
    this.shownKey = '';
    setHidden(this.el, true);
  }

  /** 「好，看到了」或关闭：从这里消失，本地服务器通知世界（无连接时等连接恢复）。 */
  private async dismiss(): Promise<void> {
    const client = this.src.client;
    if (!client || this.busy) return;
    this.busy = true;
    this.seenBtn.disabled = true;
    const key = this.shownKey;
    const r = await client.summarySeen();
    this.busy = false;
    this.seenBtn.disabled = false;
    if (!r.ok) {
      // 没成功：卡片留下并显示原因（再次尝试会再关闭一次）
      setText(this.error, worldErrorText(r.code, 'summary'));
      setHidden(this.error, false);
      return;
    }
    this.dismissedKey = key;
    this.hide();
  }
}

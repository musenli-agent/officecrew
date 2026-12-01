// 看板：办公室的另一种视图。数字来自当前快照和当天统计。
import { dayKeyOf, systemTimeZone, type DayStats } from '../../../shared/daystats';
import type { UiComponent, UiContext } from './context';
import { h, setHidden } from './dom';
import { boardLive, boardOutcome, boardProjects, boardProjectTimes, boardTools } from './board-model';
import { statsUrl } from './daystats-model';
import { filterOfficeSnapshot } from './visibility';
import { tr } from '../../../shared/i18n';

const REFRESH_MS = 30_000;

export class Board implements UiComponent {
  readonly el: HTMLElement;
  readonly button: HTMLButtonElement;
  private open = false;
  private rev = -1;
  private stats: DayStats | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private live: HTMLElement;
  private tasks: HTMLElement;
  private ring: HTMLElement;
  private tools: HTMLElement;
  private projects: HTMLElement;
  private times: HTMLElement;

  constructor(private ctx: UiContext) {
    this.open = ctx.prefs.board;
    this.button = h('button', {
      class: 'ui-btn ui-btn--sm ui-board-toggle',
      type: 'button',
      text: tr('看板'),
      attrs: { 'aria-pressed': String(this.open) },
      on: { click: () => this.toggle() },
    }) as HTMLButtonElement;
    this.live = h('div', { class: 'ui-board__metrics' });
    this.tasks = h('div', { class: 'ui-board__tasks' });
    this.ring = h('div', { class: 'ui-board__ring' });
    this.tools = h('div', { class: 'ui-board__list' });
    this.projects = h('div', { class: 'ui-board__list' });
    this.times = h('div', { class: 'ui-board__list' });
    this.el = h(
      'section',
      { class: 'ui-board', hidden: !this.open, attrs: { 'aria-label': tr('看板') } },
      h('div', { class: 'ui-board__grid' }, panel(tr('办公室现状'), this.live), panel(tr('今天的任务'), this.tasks, this.ring), panel(tr('各工具'), this.tools), panel(tr('各项目'), this.projects, this.times)),
    );
    this.apply();
    if (this.open) void this.loadStats();
  }

  render(): void {
    if (!this.open) return;
    const rev = this.ctx.store.liveSnapshot?.rev ?? -1;
    if (rev === this.rev) return;
    this.rev = rev;
    this.paint();
  }

  private toggle(): void {
    this.open = !this.open;
    this.ctx.updatePrefs({ board: this.open });
    this.apply();
    if (this.open) void this.loadStats();
    else this.stop();
  }

  private apply(): void {
    setHidden(this.el, !this.open);
    this.button.setAttribute('aria-pressed', String(this.open));
    this.ctx.root.classList.toggle('is-board', this.open);
    if (this.open) this.paint();
  }

  private stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private async loadStats(): Promise<void> {
    if (!this.open || this.ctx.store.mock) return;
    const tz = systemTimeZone();
    const day = dayKeyOf(Date.now(), tz);
    try {
      const res = await fetch(statsUrl(day, tz), { cache: 'no-store' });
      if (!res.ok) return;
      const body = (await res.json()) as { stats?: DayStats };
      if (body.stats) this.stats = body.stats;
      if (this.open) this.paint();
    } catch {
      /* 当天统计还没来时，看板仍显示此刻的人数。 */
    } finally {
      if (this.open) this.timer = setTimeout(() => void this.loadStats(), REFRESH_MS);
    }
  }

  private paint(): void {
    const snap = this.ctx.store.liveSnapshot;
    const view = snap ? filterOfficeSnapshot(snap, this.ctx.prefs) : null;
    const agents = (view?.agents ?? []).map((a) => ({ status: a.status, account: a.account, roomId: a.roomId }));
    const live = boardLive(agents);
    this.live.replaceChildren(
      metric(tr('工作中'), String(live.working)),
      metric(tr('等待你'), String(live.waiting)),
      metric(tr('空闲'), String(live.idle)),
      metric(tr('等待命令'), String(live.shell)),
    );
    const outcome = boardOutcome(this.stats);
    this.tasks.replaceChildren(
      metric(tr('已完成'), outcome.doneText),
      metric(tr('等待次数'), outcome.waitText),
      metric(tr('正在进行'), String(live.working + live.shell)),
    );
    this.ring.replaceChildren(ring(outcome.donePct));
    const tools = boardTools(
      (view?.accounts ?? []).map((a) => ({ id: a.id, name: a.name, usageStatus: a.usageStatus })),
      agents,
    );
    this.tools.replaceChildren(
      ...(tools.length
        ? tools.map((t) => row(t.name, tr('在线 {0}', [t.online]), t.usage))
        : [h('p', { class: 'ui-board__empty', text: tr('还没有接入的工具') })]),
    );
    const projects = boardProjects(
      (view?.rooms ?? []).map((r) => ({ id: r.id, name: r.name })),
      agents,
    );
    this.projects.replaceChildren(
      ...(projects.length
        ? projects.map((p) => row(p.name, tr('{0} 人', [p.people]), p.waiting ? tr('等待你 {0}', [p.waiting]) : tr('没有人在等')))
        : [h('p', { class: 'ui-board__empty', text: tr('现在没有人在房间里') })]),
    );
    const times = boardProjectTimes(this.stats);
    this.times.replaceChildren(
      h('p', { class: 'ui-board__sub', text: tr('今天各项目的时间') }),
      ...(times.length
        ? times.map((t) => row(t.name, tr('等待 {0}', [t.waiting]), tr('总计 {0}', [t.total])))
        : [h('p', { class: 'ui-board__empty', text: tr('今天还没有时长记录') })]),
    );
  }
}

function panel(title: string, ...body: HTMLElement[]): HTMLElement {
  return h('section', { class: 'ui-board__card' }, h('h2', { class: 'ui-board__title', text: title }), ...body);
}

function metric(label: string, value: string): HTMLElement {
  return h('div', { class: 'ui-board__metric' }, h('span', { class: 'ui-board__value', text: value }), h('span', { class: 'ui-board__label', text: label }));
}

function row(name: string, mid: string, end: string): HTMLElement {
  return h('div', { class: 'ui-board__row' }, h('span', { text: name }), h('span', { text: mid }), h('span', { text: end }));
}

function ring(pct: number | null): HTMLElement {
  const el = h(
    'div',
    { class: `ui-board__donut${pct === null ? ' is-empty' : ''}`, attrs: { 'aria-hidden': 'true' } },
    h('span', { class: 'ui-board__donut-label', text: pct === null ? tr('无记录') : `${pct}%` }),
  );
  if (pct !== null) el.style.setProperty('--done', String(pct));
  return el;
}

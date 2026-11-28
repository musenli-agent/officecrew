// 会话历史（由顶栏按钮打开的 popover）：所有账号最近 7 天的会话
//（GET /api/sessions/recent），按天分组，可按标题、项目或账号搜索。点击会在终端中打开
// 对话（「已结束的会话」模式）；仍然打开的会话则打开该 agent 的实时终端。
// 仅在终端启用时存在（本地访问）。分组、搜索和响应校验是纯逻辑，
// 测试在 ui/history.test.ts；组装只使用 textContent。Codex 会话带「Codex」徽标，
// 搜索 "codex" 能找到。
import { access } from '../net/access';
import type { RecentSession } from '../../../shared/types';
import type { UiComponent, UiContext } from './context';
import { h, iconButton, setAttr, setHidden, setText, setTitle } from './dom';
import { calendarDayDiff, formatClock, formatDateTime, normalizeSearch, plural, shortPath } from './format';
import { ICONS } from './icons';
import { isCodex } from './provider';
import { sessionProjectName, TERMINAL_UNAVAILABLE_HINT, type TerminalControl } from './terminal';
import { createAccountChip, updateAccountChip } from './widgets';
import { intlLocale, tr } from '../../../shared/i18n';

export const HISTORY_URL = '/api/sessions/recent';
/** 刚刚关闭（点击外部），同一个点击落在按钮上不应重新打开。 */
const REOPEN_GUARD_MS = 250;

const weekdayDateFmt = new Intl.DateTimeFormat(intlLocale(), { weekday: 'short', day: '2-digit', month: 'short' });

// ---------------------------------------------------------------- 模型（纯逻辑）

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v : undefined;
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

/** /api/sessions/recent 响应中的有效会话（其余忽略），从最新到最旧。 */
export function parseRecentSessions(raw: unknown): RecentSession[] {
  const list = raw && typeof raw === 'object' ? (raw as { sessions?: unknown }).sessions : undefined;
  if (!Array.isArray(list)) return [];
  const out: RecentSession[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    const account = str(o.account);
    const sessionId = str(o.sessionId);
    const lastAt = num(o.lastAt);
    if (!account || !sessionId || lastAt === undefined) continue;
    const s: RecentSession = { account, sessionId, projectDir: str(o.projectDir) ?? '', lastAt, size: num(o.size) ?? 0, open: o.open === true };
    const project = str(o.project);
    const title = str(o.title);
    const firstAt = num(o.firstAt);
    const agentId = str(o.agentId);
    // 缺失 = Claude Code（从不写入 'claude'）。
    if (o.provider === 'codex') s.provider = 'codex';
    if (project) s.project = project;
    if (title) s.title = title;
    if (firstAt !== undefined) s.firstAt = firstAt;
    if (s.open && agentId) s.agentId = agentId;
    out.push(s);
  }
  return out.sort((a, b) => b.lastAt - a.lastAt);
}

/**
 * 在历史中搜索：标题、项目（名称或路径）、账号名/字母以及工具（"codex"），
 * 不区分大小写和重音。
 */
export function filterSessions(list: readonly RecentSession[], query: string, accountLabel: (id: string) => string = (id) => id): RecentSession[] {
  const terms = normalizeSearch(query).split(/\s+/).filter(Boolean);
  if (!terms.length) return list.slice();
  return list.filter((s) => {
    const hay = normalizeSearch([s.title ?? '', s.project ?? '', s.projectDir, accountLabel(s.account), isCodex(s) ? 'Codex' : ''].join(' '));
    return terms.every((t) => hay.includes(t));
  });
}

/** 日期标签：「今天」「昨天」或「seg., 05 de out.」（周一，10 月 5 日）。 */
export function dayLabel(at: number, now: number): string {
  const diff = calendarDayDiff(at, now);
  if (diff === 0) return tr('Hoje');
  if (diff === -1) return tr('Ontem');
  const label = weekdayDateFmt.format(at);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

export interface SessionDay {
  /** 一天的开始（本地时间），对列表稳定。 */
  key: number;
  label: string;
  sessions: RecentSession[];
}

/** 按最后活动的日期分组（本地时间），从最新的一天到最旧。 */
export function groupSessionsByDay(list: readonly RecentSession[], now: number): SessionDay[] {
  const days = new Map<number, SessionDay>();
  for (const s of [...list].sort((a, b) => b.lastAt - a.lastAt)) {
    const d = new Date(s.lastAt);
    d.setHours(0, 0, 0, 0);
    const key = d.getTime();
    let day = days.get(key);
    if (!day) {
      day = { key, label: dayLabel(s.lastAt, now), sessions: [] };
      days.set(key, day);
    }
    day.sessions.push(s);
  }
  return [...days.values()].sort((a, b) => b.key - a.key);
}

/** 提示中显示的 transcript 大小："820 KB"、"3,4 MB"。 */
export function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
}

// ---------------------------------------------------------------- popover

type LoadState = 'idle' | 'loading' | 'ready' | 'error';

export class HistoryPopover implements UiComponent {
  readonly el: HTMLElement;
  /** 顶栏按钮（index.ts 把它放进面板组）。 */
  readonly button: HTMLButtonElement;
  private input: HTMLInputElement;
  private listEl: HTMLElement;
  private stateEl: HTMLElement;
  private stateText: HTMLElement;
  private retryBtn: HTMLButtonElement;
  private footEl: HTMLElement;
  private sessions: RecentSession[] = [];
  private state: LoadState = 'idle';
  private error = '';
  private query = '';
  private request = 0;
  private closedAt = -Infinity;
  /** 列表中已绘制的内容（避免每帧重建 DOM）。 */
  private drawn = '';

  constructor(
    private ctx: UiContext,
    private terminal: Pick<TerminalControl, 'openSession'>,
  ) {
    this.button = iconButton(ICONS.clock, tr('Histórico de sessões'), () => this.toggle(), 'ui-hist-btn');
    setAttr(this.button, 'aria-haspopup', 'dialog');
    setAttr(this.button, 'aria-expanded', 'false');

    const searchIcon = h('span', { class: 'ui-search__icon', attrs: { 'aria-hidden': 'true' } });
    searchIcon.innerHTML = ICONS.search;
    this.input = h('input', {
      class: 'ui-search__input',
      type: 'search',
      attrs: { placeholder: tr('Buscar por título, projeto ou conta'), 'aria-label': tr('Buscar sessões por título, projeto ou conta'), autocomplete: 'off', spellcheck: 'false' },
    });
    this.input.addEventListener('input', () => {
      this.query = this.input.value;
      this.renderList();
    });
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        this.items()[0]?.focus();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        this.items()[0]?.click();
      } else if (e.key === 'Escape' && this.input.value) {
        // 第一次 Esc 清空搜索；再一次关闭 popover（浏览器的 light dismiss）。
        e.preventDefault();
        e.stopPropagation();
        this.input.value = '';
        this.query = '';
        this.renderList();
      }
    });

    this.stateText = h('span');
    this.retryBtn = h('button', { class: 'ui-link-btn', type: 'button', text: tr('Tentar de novo'), hidden: true, on: { click: () => void this.load() } });
    this.stateEl = h('p', { class: 'ui-hist__state', role: 'status' }, this.stateText, this.retryBtn);
    this.listEl = h('div', { class: 'ui-hist__list', attrs: { 'aria-label': tr('Sessões recentes') } });
    this.listEl.addEventListener('keydown', (e) => this.onListKey(e));
    this.footEl = h('p', { class: 'ui-hist__foot' });

    const close = iconButton(ICONS.close, tr('Fechar histórico'), () => this.hide(), 'ui-icon-btn--sm');
    this.el = h(
      'div',
      { class: 'ui-popover ui-hist', role: 'dialog', tabIndex: -1, attrs: { 'aria-label': tr('Histórico de sessões'), id: 'ui-history', popover: 'auto' } },
      h('div', { class: 'ui-popover__head' }, h('h2', { text: tr('Histórico de sessões') }), close),
      h('p', { class: 'ui-hist__hint', text: tr('Últimos 7 dias, de todas as contas. Clique para ler a conversa no terminal.') }),
      h('label', { class: 'ui-search ui-hist__search' }, searchIcon, this.input),
      this.stateEl,
      this.listEl,
      this.footEl,
    );
    this.el.addEventListener('toggle', () => {
      setAttr(this.button, 'aria-expanded', String(this.isOpen));
      this.button.classList.toggle('is-on', this.isOpen);
      if (!this.isOpen) this.closedAt = performance.now();
      this.ctx.root.classList.toggle('has-popover', this.isOpen);
    });
  }

  get isOpen(): boolean {
    try {
      return this.el.matches(':popover-open');
    } catch {
      return this.el.classList.contains('is-open');
    }
  }

  /** 功能可用（终端启用：本地访问且为真实服务器）。 */
  private get available(): boolean {
    return !!this.ctx.store.snapshot?.meta.terminal && access().terminal && !this.ctx.store.mock;
  }

  toggle(): void {
    if (this.isOpen) return this.hide();
    if (!this.available) {
      this.ctx.announce(`${TERMINAL_UNAVAILABLE_HINT}.`);
      return;
    }
    // 关闭 popover 的那次点击（在它外面，也就是按钮本身）不会重新打开它。
    if (performance.now() - this.closedAt < REOPEN_GUARD_MS) return;
    const r = this.button.getBoundingClientRect();
    this.el.style.top = `${Math.round(r.bottom + 8)}px`;
    this.el.style.right = `${Math.max(8, Math.round(innerWidth - r.right - 4))}px`;
    if (typeof this.el.showPopover === 'function') this.el.showPopover();
    else this.el.classList.add('is-open');
    setAttr(this.button, 'aria-expanded', 'true');
    this.button.classList.add('is-on');
    this.ctx.root.classList.add('has-popover');
    this.renderList();
    this.input.focus();
    this.input.select();
    void this.load();
  }

  hide(): void {
    if (typeof this.el.hidePopover === 'function' && this.isOpen) this.el.hidePopover();
    this.el.classList.remove('is-open');
    setAttr(this.button, 'aria-expanded', 'false');
    this.button.classList.remove('is-on');
    this.ctx.root.classList.remove('has-popover');
  }

  render(): void {
    const available = this.available;
    // 用 aria-disabled（而非 disabled）：按钮仍可获得焦点，悬停时显示原因的提示。
    setAttr(this.button, 'aria-disabled', available ? null : 'true');
    this.button.classList.toggle('is-disabled', !available);
    setTitle(this.button, available ? tr('Histórico de sessões (últimos 7 dias)') : TERMINAL_UNAVAILABLE_HINT);
    setAttr(this.button, 'aria-label', available ? tr('Histórico de sessões') : tr('Histórico de sessões: {0}', [TERMINAL_UNAVAILABLE_HINT]));
    if (!this.isOpen) return;
    if (!available) return this.hide();
    this.renderList();
  }

  /** 每次打开都从服务器获取列表（期间屏幕上保留之前的）。 */
  private async load(): Promise<void> {
    const id = ++this.request;
    this.error = '';
    this.state = this.sessions.length ? 'ready' : 'loading';
    this.renderList();
    try {
      const res = await fetch(HISTORY_URL, { headers: { Accept: 'application/json' } });
      if (!res.ok) {
        this.error = res.status === 403 ? `${TERMINAL_UNAVAILABLE_HINT}.` : tr('Não foi possível carregar o histórico.');
        throw new Error(String(res.status));
      }
      const sessions = parseRecentSessions(await res.json());
      if (id !== this.request) return;
      this.sessions = sessions;
      this.state = 'ready';
    } catch {
      if (id !== this.request) return;
      if (!this.error) this.error = tr('Não foi possível falar com o servidor.');
      this.state = 'error';
    }
    this.renderList();
  }

  private renderList(): void {
    const now = this.ctx.now();
    const shown = filterSessions(this.sessions, this.query, (id) => this.accountLabel(id));
    const days = groupSessionsByDay(shown, now);
    const q = this.query.trim();
    const loading = this.state === 'loading' || this.state === 'idle';
    let stateText = '';
    if (this.state === 'error') stateText = this.error || tr('Não foi possível carregar o histórico.');
    else if (loading) stateText = tr('Carregando as sessões…');
    else if (!this.sessions.length) stateText = tr('Nenhuma sessão nos últimos 7 dias.');
    else if (!shown.length) stateText = tr('Nenhuma sessão encontrada para “{0}”.', [q]);
    setText(this.stateText, stateText);
    setHidden(this.stateEl, !stateText);
    setHidden(this.retryBtn, this.state !== 'error');
    setText(
      this.footEl,
      this.sessions.length ? (q ? `${shown.length} de ${plural(this.sessions.length, tr('sessão'), tr('sessões'))}` : plural(this.sessions.length, tr('sessão'), tr('sessões'))) : '',
    );
    setHidden(this.footEl, !this.sessions.length);

    // 只在内容变化时重建 DOM（列表不大：最多约 150 个会话）。
    const sig = JSON.stringify([days.map((d) => [d.key, d.label]), shown.map((s) => [s.account, s.sessionId, s.title, s.lastAt, s.open, s.agentId && !!this.ctx.agent(s.agentId)])]);
    if (sig === this.drawn) return;
    const focusedKey = (document.activeElement as HTMLElement | null)?.dataset?.session;
    this.drawn = sig;
    const frag = document.createDocumentFragment();
    for (const day of days) {
      const group = h('section', { class: 'ui-hist__day', attrs: { 'aria-label': day.label } }, h('h3', { class: 'ui-hist__day-label', text: day.label }));
      for (const s of day.sessions) group.append(this.item(s, now));
      frag.append(group);
    }
    this.listEl.replaceChildren(frag);
    if (focusedKey) this.items().find((b) => b.dataset.session === focusedKey)?.focus();
  }

  private item(s: RecentSession, now: number): HTMLButtonElement {
    const account = this.ctx.account(s.account);
    const chip = createAccountChip('sm');
    updateAccountChip(chip, account, s.account, s.provider);
    const title = s.title?.trim() || tr('Sessão sem título');
    const project = sessionProjectName(s);
    const live = s.open && !!s.agentId && !!this.ctx.agent(s.agentId);
    const codex = isCodex(s);
    const meta = h(
      'span',
      { class: 'ui-hist__meta' },
      codex ? h('span', { class: 'ui-prov ui-prov--xs', text: 'Codex' }) : null,
      h('span', { class: 'ui-hist__project', text: project }),
      h('span', { class: 'ui-hist__time', text: formatClock(s.lastAt, false) }),
    );
    if (live) meta.append(h('span', { class: 'ui-hist__live', text: tr('aberta') }));
    const btn = h('button', { class: `ui-hist__item${live ? ' is-live' : ''}`, type: 'button' }, chip, h('span', { class: 'ui-hist__text' }, h('span', { class: 'ui-hist__title', text: title }), meta));
    btn.dataset.session = `${s.account}:${s.sessionId}`;
    const when = s.firstAt !== undefined && calendarDayDiff(s.firstAt, s.lastAt) !== 0 ? `${formatDateTime(s.firstAt)} → ${formatDateTime(s.lastAt)}` : s.firstAt !== undefined ? `${formatDateTime(s.firstAt)} → ${formatClock(s.lastAt, false)}` : formatDateTime(s.lastAt);
    setTitle(
      btn,
      [title, shortPath(s.project ?? s.projectDir), `${account?.name ?? s.account}${codex ? ' (Codex)' : ''} · ${when} · ${formatSize(s.size)}`, live ? tr('Ainda aberta: abre o terminal ao vivo do agente') : tr('Encerrada: abre a conversa no terminal')].join('\n'),
    );
    setAttr(btn, 'aria-label', `${title}, ${project}, ${account?.name ?? s.account}${codex ? ', Codex' : ''}, ${live ? tr('aberta') : tr('última atividade {0} às {1}', [dayLabel(s.lastAt, now).toLowerCase(), formatClock(s.lastAt, false)])}`);
    btn.addEventListener('click', () => {
      this.hide();
      this.terminal.openSession(s, this.button);
    });
    return btn;
  }

  private items(): HTMLButtonElement[] {
    return [...this.listEl.querySelectorAll<HTMLButtonElement>('.ui-hist__item')];
  }

  /** 方向键、Home 和 End 在会话之间移动；在第一个按上箭头回到搜索框。 */
  private onListKey(e: KeyboardEvent): void {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const items = this.items();
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    e.preventDefault();
    if (e.key === 'ArrowUp' && i === 0) return this.input.focus();
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : Math.max(0, Math.min(items.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
    items[next]?.focus();
  }

  private accountLabel(id: string): string {
    const a = this.ctx.account(id);
    return a ? `${a.name} ${a.short}` : id;
  }
}

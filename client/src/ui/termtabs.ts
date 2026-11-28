// 终端窗口的标签页：与已打开 agent 处于同一项目（房间）的主 agent。
// 点击标签页会把窗口切到那个 agent 的终端（交互式或实时）。拖动标签页
// 可改变顺序（与侧边列表同一顺序；见 ui/agentorder.ts）。名字旁边显示 agent 正在做的
// 开头部分；X 结束会话（需要二次点击），且仅在启用交互式终端时出现。
import type { AgentInfo } from '../../../shared/types';
import type { UiContext } from './context';
import { moveAgent, orderAgents } from './agentorder';
import { h, KeyedList, setAttr, setHidden, setText, setTitle } from './dom';
import { activityFallback } from './model';
import { ptyControllable, stopAgent } from './ptyapi';
import { createStatusDot, updateStatusDot } from './widgets';
import { tr } from '../../../shared/i18n';

/** X 请求确认的持续时间。 */
const CONFIRM_MS = 3000;

/** 名字旁显示什么：在工作或等待的人显示活动；空闲的人显示对话标题。 */
function doingOf(a: AgentInfo): string {
  if (a.status === 'working' || a.status === 'waiting') return a.activity?.text ?? activityFallback(a);
  return a.title ?? '';
}

export class TermTabs {
  readonly el: HTMLElement;
  private list: KeyedList<AgentInfo>;
  private current: string | null = null;
  private roomId: string | null = null;
  private peers: AgentInfo[] = [];
  /** X 正等待二次点击的标签页。 */
  private confirming: string | null = null;
  private confirmTimer: ReturnType<typeof setTimeout> | null = null;
  /** 正在拖动的标签页（agent id）。 */
  private dragging: string | null = null;

  constructor(private ctx: UiContext) {
    this.el = h('div', { class: 'ui-ttabs', role: 'tablist', hidden: true, attrs: { 'aria-label': tr('Agentes do projeto (arraste para reordenar)') } });
    this.list = new KeyedList<AgentInfo>(this.el, {
      animate: false,
      key: (a) => a.id,
      create: (a) => {
        const b = h(
          'button',
          { class: 'ui-ttab', type: 'button', role: 'tab', attrs: { draggable: 'true' } },
          createStatusDot(),
          h('span', { class: 'ui-ttab__name' }),
          h('span', { class: 'ui-ttab__doing' }),
          h('span', { class: 'ui-ttab__live', text: '›_', hidden: true }),
          // 位于标签页按钮内部：用 span（按钮内不能再放按钮）；键盘使用标签页上的 Delete。
          h('span', { class: 'ui-ttab__close', role: 'button', attrs: { 'aria-label': tr('Encerrar esta sessão') }, text: '×' }),
        );
        const close = b.children[4] as HTMLElement;
        close.addEventListener('click', (e) => {
          e.stopPropagation();
          this.closeTab(b.dataset.id!);
        });
        close.addEventListener('pointerdown', (e) => e.stopPropagation());
        b.addEventListener('keydown', (e) => {
          if (e.key === 'Delete') {
            e.preventDefault();
            this.closeTab(b.dataset.id!);
          }
        });
        b.dataset.id = a.id;
        b.addEventListener('click', () => {
          const id = b.dataset.id!;
          if (id !== this.current) ctx.terminals?.open(id);
        });
        this.wireDrag(b);
        return b;
      },
      update: (b, a) => {
        b.dataset.id = a.id;
        updateStatusDot(b.firstElementChild as HTMLElement, a.status);
        setText(b.children[1] as HTMLElement, a.name);
        const doing = doingOf(a);
        setText(b.children[2] as HTMLElement, doing);
        setHidden(b.children[2] as HTMLElement, !doing);
        const live = !!ctx.terminals?.interactive(a.id);
        setHidden(b.children[3] as HTMLElement, !live);
        const close = b.children[4] as HTMLElement;
        const confirm = this.confirming === a.id;
        setHidden(close, !ctx.terminals?.interactiveEnabled || !ptyControllable(a));
        close.classList.toggle('is-confirm', confirm);
        setText(close, confirm ? tr('encerrar?') : '×');
        setTitle(close, confirm ? tr('Clique de novo para encerrar a sessão (a conversa fica salva)') : tr('Encerrar esta sessão'));
        const on = a.id === this.current;
        b.classList.toggle('is-on', on);
        setAttr(b, 'aria-selected', String(on));
        setTitle(b, `${a.name}${a.title ? ` · ${a.title}` : ''}${doing && doing !== a.title ? `
${doing}` : ''}${live ? tr(' (interativo)') : ''}`);
      },
    });
  }

  /** `agentId` = 窗口中打开的 agent（null = 历史会话或没有）。 */
  render(agentId: string | null): void {
    this.current = agentId;
    const agent = agentId ? this.ctx.agent(agentId) : undefined;
    this.roomId = agent?.roomId ?? null;
    const peers = agent
      ? (this.ctx.store.snapshot?.agents ?? [])
          .filter((a) => a.kind === 'main' && a.roomId === agent.roomId && a.status !== 'offline' && !a.id.startsWith('demo:'))
          .sort((x, y) => x.startedAt - y.startedAt || x.id.localeCompare(y.id))
      : [];
    this.peers = agent ? orderAgents(agent.roomId, peers, (a) => a.sessionId) : [];
    // 只有一个标签页没用：隐藏。
    setHidden(this.el, this.peers.length < 2);
    this.list.sync(this.peers.length < 2 ? [] : this.peers);
  }

  /** 标签页的 X：第一次点击请求确认；第二次结束会话（这里或另一个终端）。 */
  private closeTab(id: string): void {
    if (!this.ctx.terminals?.interactiveEnabled || !ptyControllable(this.ctx.agent(id))) return;
    if (this.confirming !== id) {
      this.resetConfirm();
      this.confirming = id;
      this.confirmTimer = setTimeout(() => {
        this.resetConfirm();
        this.ctx.invalidate();
      }, CONFIRM_MS);
      this.ctx.invalidate();
      return;
    }
    this.resetConfirm();
    const name = this.ctx.agent(id)?.name ?? tr('Sessão');
    stopAgent(id)
      .then(() => this.ctx.announce(tr('{0}: sessão encerrada.', [name])))
      .catch((err: Error) => this.ctx.announce(tr('Não deu para encerrar: {0}', [err.message])))
      .finally(() => this.ctx.invalidate());
    // 是当前打开的标签页：切换到相邻的一个。
    if (id === this.current) {
      const i = this.peers.findIndex((a) => a.id === id);
      const next = this.peers[i + 1] ?? this.peers[i - 1];
      if (next) this.ctx.terminals?.open(next.id);
    }
  }

  private resetConfirm(): void {
    if (this.confirmTimer) clearTimeout(this.confirmTimer);
    this.confirmTimer = null;
    this.confirming = null;
  }

  private wireDrag(b: HTMLElement): void {
    b.addEventListener('dragstart', (e) => {
      this.dragging = b.dataset.id ?? null;
      b.classList.add('is-dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', this.dragging ?? '');
      }
    });
    b.addEventListener('dragend', () => {
      this.dragging = null;
      b.classList.remove('is-dragging');
      this.clearMarks();
    });
    b.addEventListener('dragover', (e) => {
      if (!this.dragging || this.dragging === b.dataset.id) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      const after = this.isAfter(b, e.clientX);
      this.clearMarks();
      b.classList.add(after ? 'is-drop-after' : 'is-drop-before');
    });
    b.addEventListener('dragleave', () => b.classList.remove('is-drop-before', 'is-drop-after'));
    b.addEventListener('drop', (e) => {
      e.preventDefault();
      const from = this.dragging;
      const to = b.dataset.id;
      this.clearMarks();
      if (!from || !to || from === to) return;
      this.move(from, to, this.isAfter(b, e.clientX));
    });
  }

  private isAfter(b: HTMLElement, x: number): boolean {
    const r = b.getBoundingClientRect();
    return x > r.left + r.width / 2;
  }

  private clearMarks(): void {
    for (const el of this.el.querySelectorAll('.is-drop-before, .is-drop-after')) el.classList.remove('is-drop-before', 'is-drop-after');
  }

  /** 把 `from` 放到 `to` 的前面（或后面）并保存该项目的顺序。 */
  private move(from: string, to: string, after: boolean): void {
    if (!this.roomId) return;
    if (moveAgent(this.roomId, this.peers, (a) => a.id, (a) => a.sessionId, from, to, after)) this.ctx.invalidate();
  }
}

// 消息输入框：通过 OfficeCrew 把文本发给主 agent（POST /api/messages），由
// officecrew-mensagens 插件像你亲手输入那样交给会话（Codex 中用 `codex queue` 放进
// 会话队列，会话空闲时使用）。它出现在 agent 抽屉和终端底部（仅实时会话）。Enter 发送，
// Shift+Enter 换行；状态行跟踪投递进度（GET /api/messages/:id）直到解决。在这里输入的按键
// 不会触发全局快捷键。切换 agent 时，每个 agent 的草稿会保留（仅在内存中）。麦克风
//（ui/dictation.ts，Mac 本地 Whisper）把口述文本放到光标处；从这里能口述时才出现。纯逻辑在
// ui/composer-model.ts。
import { MESSAGE_MAX } from '../../../shared/messages';
import type { AgentInfo, OutboxMessage, Provider } from '../../../shared/types';
import {
  canSend,
  composerMode,
  composerTip,
  enterSends,
  isSettled,
  LOST_ERROR,
  messageText,
  OFFLINE_ERROR,
  POLL_LIMIT_MS,
  pollDelay,
  sendStatusText,
  timeoutError,
  type ComposerMode,
  type SendState,
} from './composer-model';
import type { UiContext } from './context';
import { DictationButton, dictationAvailable, insertDictation } from './dictation';
import { h, setAttr, setHidden, setText, setTitle } from './dom';
import { access } from '../net/access';
import { providerOf } from './provider';
import { tr } from '../../../shared/i18n';

export type ComposerVariant = 'drawer' | 'terminal';

export interface ComposerOptions {
  /** 在框内按 Esc：焦点去哪（默认只是离开输入框）。 */
  onEscape?: () => void;
}

export class MessageComposer {
  readonly el: HTMLElement;
  /** 输入框对应的 agent（历史终端中则是对话的键）。 */
  private agentId = '';
  private mode: ComposerMode = { kind: 'off', text: '' };
  /** 每个 agent 的草稿：输入框的内容以它为准。 */
  private drafts = new Map<string, string>();
  /** 每个 agent 最近一次发送（状态行）。 */
  private states = new Map<string, SendState>();
  /** 收到消息的每个 agent 的工具（Codex 中投递和期限的文案不同）。 */
  private providers = new Map<string, Provider>();
  /** 输入框所对应 agent 的工具。 */
  private provider: Provider = 'claude';
  /** 输入框当前显示的内容所对应的标识（"<agent>|<就绪>"）：变化时从草稿取值。 */
  private shown = '';

  private row: HTMLElement;
  private box: HTMLTextAreaElement;
  private sendBtn: HTMLButtonElement;
  private hint: HTMLElement;
  private tip: HTMLElement | null;
  private status: HTMLElement;
  private dictate: DictationButton;
  /** 口述状态行（录音中、转写中、语言、错误）。 */
  private dictStatus: HTMLElement;
  private dictTimer: ReturnType<typeof setTimeout> | null = null;
  /** 接收进行中口述的草稿（Mac 转写期间 agent 可能变化）。 */
  private dictKey = '';
  private canDictate = false;

  constructor(
    private ctx: UiContext,
    private variant: ComposerVariant,
    private opts: ComposerOptions = {},
  ) {
    const term = variant === 'terminal';
    this.box = h('textarea', {
      class: `ui-msg__input${term ? ' ui-term__input' : ''}`,
      attrs: { rows: 1, maxlength: MESSAGE_MAX, autocomplete: 'off', enterkeyhint: 'send' },
    });
    this.box.addEventListener('input', () => {
      this.drafts.set(this.agentId, this.box.value);
      this.resize();
      this.syncButton();
    });
    this.box.addEventListener('focus', () => this.resize());
    this.box.addEventListener('keydown', (e) => this.onKey(e));
    this.sendBtn = h(
      'button',
      {
        class: term ? 'ui-msg__send' : 'ui-btn ui-msg__send',
        type: 'button',
        title: tr('发送（Enter）'),
        attrs: { 'aria-label': tr('发送消息') },
        on: { click: () => void this.send() },
      },
      term ? '↵' : tr('发送'),
    );
    this.dictStatus = h('p', { class: 'ui-msg__status ui-msg__dictation', role: 'status', hidden: true, attrs: { 'aria-live': 'polite' } });
    this.dictate = new DictationButton(
      (t) => this.insertDictated(t.text),
      (text, error) => this.sayDictation(text, error),
      { compact: true, onStart: () => (this.dictKey = this.agentId) },
    );
    this.dictate.el.classList.add('ui-msg__mic');
    setHidden(this.dictate.el, true);
    this.row = h('div', { class: `ui-msg__row${term ? ' ui-term__prompt ui-term__prompt--mic' : ''}` });
    if (term) this.row.append(h('span', { class: 'ui-term__caret', text: '>', attrs: { 'aria-hidden': 'true' } }));
    this.row.append(this.box, this.dictate.el, this.sendBtn);
    // 点击「提示符行」（按钮之外）会把光标放进输入框，像在终端里一样。
    this.row.addEventListener('mousedown', (e) => {
      if (e.target === this.row && !this.box.disabled) {
        e.preventDefault();
        this.box.focus();
      }
    });
    this.hint = h('p', { class: 'ui-msg__hint', hidden: true });
    this.status = h('p', { class: 'ui-msg__status', role: 'status', hidden: true, attrs: { 'aria-live': 'polite' } });
    this.tip = term ? null : h('p', { class: 'ui-msg__tip', text: composerTip() });
    this.el = h('div', { class: `ui-msg ui-msg--${variant}` }, this.hint, this.row, this.dictStatus, this.status, this.tip);
  }

  /** 抽屉点开智能体时：能发就把光标放进输入框（权限卡片优先）。 */
  focus(): void {
    if (this.mode.kind !== 'ready' || this.box.disabled) return;
    this.box.focus({ preventScroll: true });
  }

  /**
   * 把输入框更新为 `agent`（undefined = 没有：历史会话或已离开的 agent）；`key` 标识
   * 草稿。返回模式：抽屉在 off/hint 时仍显示原因，不再整块隐藏。
   */
  render(agent: AgentInfo | undefined, key = agent?.id ?? ''): ComposerMode['kind'] {
    const store = this.ctx.store;
    const mode = composerMode(agent, {
      enabled: store.mock || !!store.snapshot?.meta.messages,
      local: store.mock || access().messages,
      replaying: store.replaying,
    });
    this.mode = mode;
    const ready = mode.kind === 'ready';
    const term = this.variant === 'terminal';
    this.provider = providerOf(agent);

    // 切换 agent（或输入框开始/不再有效）：内容取自保存的草稿。
    const shown = `${key}|${ready}`;
    if (shown !== this.shown) {
      // 正在为另一个 agent 录音：停止且不转写（那段话是给那个人的）。
      this.dictate.cancel();
      this.shown = shown;
      this.agentId = key;
      this.box.value = ready ? (this.drafts.get(key) ?? '') : '';
      this.box.style.height = '';
      if (ready) requestAnimationFrame(() => this.resize());
    }
    this.box.disabled = !ready;
    const name = agent?.name ?? tr('智能体');
    const placeholder = ready ? (term ? tr('发送给 {0}（Enter 发送，Shift+Enter 换行）', [name]) : tr('发送给 {0}…', [name])) : mode.text;
    setAttr(this.box, 'placeholder', placeholder);
    setAttr(this.box, 'aria-label', ready ? tr('发送给 {0}', [name]) : mode.text);
    setTitle(this.box, ready ? '' : mode.text);
    this.row.classList.toggle('is-disabled', !ready);
    this.el.classList.toggle('is-off', !ready);
    setHidden(this.sendBtn, !ready);
    // 查询有缓存（30 s）：页面开着时 Mac 可能装上 Whisper 或停掉辅助进程。
    void dictationAvailable().then((ok) => {
      if (ok === this.canDictate) return;
      this.canDictate = ok;
      this.ctx.invalidate();
    });
    // 正在转写：按钮保留到文本到达（它会进入口述者的草稿）。
    setHidden(this.dictate.el, !this.canDictate || (!ready && !this.dictate.busy));
    // 抽屉：不能发时仍显示原因，不再把整块藏起来。终端继续用占位符说原因。
    setHidden(this.row, !term && !ready);
    if (this.tip) {
      setHidden(this.tip, !ready);
      setText(this.tip, composerTip(this.provider));
    }
    setHidden(this.hint, term || ready);
    setText(this.hint, ready ? '' : mode.text);
    this.syncButton();

    const state = this.states.get(key);
    const text = sendStatusText(state, Date.now(), this.providers.get(key) ?? this.provider);
    setText(this.status, text);
    setHidden(this.status, !text);
    this.status.classList.toggle('is-error', state?.phase === 'failed' || state?.phase === 'rejected');
    this.status.classList.toggle('is-ok', state?.phase === 'delivered');
    return mode.kind;
  }

  // ---------------------------------------------------------------- 内部实现

  private onKey(e: KeyboardEvent): void {
    // 全局快捷键（F、T、P、/、方向键……）在输入框内无效。带 Ctrl/⌘ 的按键继续传递
    //（Ctrl/⌘+F 搜索终端中的对话；全局快捷键会忽略这些组合）。
    if (!e.ctrlKey && !e.metaKey) e.stopPropagation();
    if (e.key === 'Escape') {
      // Esc 只是离开输入框（下一次才关闭终端或抽屉）。
      e.preventDefault();
      e.stopPropagation();
      if (this.opts.onEscape) this.opts.onEscape();
      else this.box.blur();
      return;
    }
    if (enterSends(e)) {
      e.preventDefault();
      void this.send();
    }
  }

  /** 口述文本：若输入框仍属于口述者则插入光标处；否则追加到那个 agent 草稿的末尾。 */
  private insertDictated(text: string): void {
    const key = this.dictKey;
    if (key === this.agentId && !this.box.disabled) {
      const box = this.box;
      const { value, caret } = insertDictation(box.value, box.selectionStart ?? box.value.length, box.selectionEnd ?? box.value.length, text);
      box.value = value.slice(0, MESSAGE_MAX);
      this.drafts.set(key, box.value);
      this.resize();
      this.syncButton();
      box.focus({ preventScroll: true });
      box.setSelectionRange(caret, caret);
    } else {
      const cur = this.drafts.get(key) ?? '';
      this.drafts.set(key, insertDictation(cur, cur.length, cur.length, text).value.slice(0, MESSAGE_MAX));
    }
  }

  private sayDictation(text: string, error = false): void {
    if (this.dictTimer) clearTimeout(this.dictTimer);
    setText(this.dictStatus, text);
    setHidden(this.dictStatus, !text);
    this.dictStatus.classList.toggle('is-error', error);
    // 成功提示会自动消失；「录音中…」和「转写中…」保留到下一次变化。
    if (!error && !/…$/.test(text)) this.dictTimer = setTimeout(() => setHidden(this.dictStatus, true), 6_000);
  }

  private syncButton(): void {
    this.sendBtn.disabled = this.mode.kind !== 'ready' || !canSend(this.box.value) || this.states.get(this.agentId)?.phase === 'sending';
  }

  /** 随文本增高到 CSS 上限（约 6 行；之后滚动）。隐藏时在出现时测量。 */
  private resize(): void {
    const box = this.box;
    if (!box.isConnected || box.offsetParent === null) return;
    box.style.height = 'auto';
    box.style.height = `${box.scrollHeight + box.offsetHeight - box.clientHeight}px`;
  }

  private setState(agentId: string, state: SendState): void {
    this.states.set(agentId, state);
    if (agentId === this.agentId) this.syncButton();
    this.ctx.invalidate();
  }

  private async send(): Promise<void> {
    const agentId = this.agentId;
    const raw = this.box.value;
    if (this.mode.kind !== 'ready' || !canSend(raw) || this.states.get(agentId)?.phase === 'sending') return;
    this.providers.set(agentId, this.provider);
    this.setState(agentId, { phase: 'sending', at: Date.now() });
    let r: { message: OutboxMessage } | { error: string };
    try {
      r = await this.ctx.store.sendMessage(agentId, messageText(raw));
    } catch {
      r = { error: OFFLINE_ERROR };
    }
    if ('error' in r) {
      // 被拒绝：文本留在输入框里以便重试。
      this.setState(agentId, { phase: 'rejected', error: r.error, at: Date.now() });
      return;
    }
    // 已入队：输入框清空（除非发送期间你又继续写了）。
    if ((this.drafts.get(agentId) ?? '') === raw) {
      this.drafts.delete(agentId);
      if (this.agentId === agentId && this.box.value === raw) {
        this.box.value = '';
        this.resize();
      }
    }
    const m = r.message;
    this.setState(agentId, { phase: m.status, id: m.id, error: m.error, at: Date.now() });
    if (!isSettled(m.status)) this.poll(agentId, m.id, Date.now());
  }

  /** 查询状态直到解决（或期限到点）。当另一次发送占用状态行时停止。 */
  private poll(agentId: string, id: string, since: number): void {
    const step = async () => {
      if (this.states.get(agentId)?.id !== id) return;
      let m: OutboxMessage | null | undefined;
      try {
        m = await this.ctx.store.messageStatus(id);
      } catch {
        // 现在没有连接：下一轮再试。
      }
      const cur = this.states.get(agentId);
      if (cur?.id !== id) return;
      const now = Date.now();
      if (m === null) return this.setState(agentId, { phase: 'failed', id, error: LOST_ERROR, at: now });
      if (m && (m.status !== cur.phase || m.error !== cur.error)) this.setState(agentId, { phase: m.status, id, error: m.error, at: now });
      if (m && isSettled(m.status)) return;
      const elapsed = now - since;
      if (elapsed >= POLL_LIMIT_MS) return this.setState(agentId, { phase: 'failed', id, error: timeoutError(this.providers.get(agentId)), at: now });
      setTimeout(() => void step(), pollDelay(elapsed));
    };
    setTimeout(() => void step(), pollDelay(0));
  }
}

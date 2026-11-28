// 终端：办公区上方的浮动窗口，显示某个会话的对话（prompt、回复、工具和
// 结果），格式与 Claude Code 展示的一致，通过 SSE 流 GET /api/agents/:id/terminal 实时推送（`init`
// 替换全部；`append` 追加）。底部有消息输入框（ui/composer.ts）：借助
// officecrew-mensagens 插件，你在那里输入的内容会像在终端里键入一样进入主 agent 的会话。
// 也显示历史会话（ui/history.ts），使用同一协议
// GET /api/sessions/:conta/:sessionId/terminal：标题栏显示项目、标题和日期，底部显示「会话已于 … 结束」。
// 搜索（Ctrl/⌘+F 或放大镜）、过滤器和每条条目的复制按钮来自 ui/termtools.ts。
// 模型（去重、工具 -> 结果合并、条目上限、折叠预览和底部状态）是纯逻辑，
// 测试在 ui/terminal.test.ts；组装只使用 textContent（回复的 markdown 来自 ui/markdown.ts）。
// Codex 会话：标题栏显示「Codex」徽标，底部使用中性的 spinner（✻ 属于 Claude Code）。
import type { AgentInfo, Provider, RecentSession, TerminalEntry, TerminalInit } from '../../../shared/types';
import { MessageComposer } from './composer';
import type { UiComponent, UiContext } from './context';
import { copyText, h, iconButton, prefersReducedMotion, setAttr, setHidden, setText, setTitle, setVariant } from './dom';
import { calendarDayDiff, formatClock, formatDateTime, formatDuration, formatElapsed, relativeTime } from './format';
import { ICONS } from './icons';
import { maximizeButton, Movable } from './movable';
import type { PtyControl } from './pty';
import { TermActions } from './termactions';
import { TermTabs } from './termtabs';
import { renderMarkdown } from './markdown';
import { roleLabel, shellWaitIn } from './model';
import { providerOf } from './provider';
import {
  clearHits,
  copyTextOf,
  finalAnswerKeys,
  foldQuery,
  globalIndex,
  highlightHits,
  itemVisible,
  refAt,
  searchCounter,
  stepMatch,
  TERMINAL_FILTERS,
  type TerminalFilter,
} from './termtools';
import { createAccountChip, createProviderTag, updateAccountChip, updateProviderTag } from './widgets';
import { intlLocale, tr } from '../../../shared/i18n';

/** DOM 中的最大条目数：最旧的先移除。 */
export const TERMINAL_DOM_LIMIT = 1500;
/** 「… +N 行」之前显示的结果行数。 */
export const RESULT_PREVIEW_LINES = 6;
/** 较长的工具条目（命令、diff、JSON）：折叠为前几行。 */
export const INPUT_PREVIEW_LINES = 10;
/** 过长的用户 prompt（粘贴的文本）：折叠。 */
export const PROMPT_PREVIEW_LINES = 24;

export const TERMINAL_UNAVAILABLE_HINT = tr('O terminal só fica disponível quando o OfficeCrew roda com acesso local (bind 127.0.0.1)');
const OPEN_ERROR = tr('Não foi possível abrir o terminal. O recurso só funciona no acesso local, com o agente ainda aberto.');
const SESSION_OPEN_ERROR = tr('Não foi possível abrir a sessão. O histórico só funciona no acesso local, com o transcript ainda no disco.');
/** 最后一次按键之后等待多久再搜索（搜索会遍历屏幕上的整个对话）。 */
const SEARCH_DEBOUNCE_MS = 120;
/** 「已复制」显示的时长。 */
const COPIED_MS = 1_500;
const dayFmt = new Intl.DateTimeFormat(intlLocale(), { day: '2-digit', month: 'short' });

/** 距底部多少像素内仍算「在底部」，以便跟随新消息。 */
const STICK_PX = 32;
/** EventSource.CLOSED（字面常量，与 store 中一致）。 */
const ES_CLOSED = 2;
/** Claude Code spinner 的各帧（来回摆动）。 */
const SPINNER = ['·', '✢', '✳', '✶', '✻', '✽', '✻', '✶', '✳', '✢'];
/** Codex：中性 spinner（旋转的点），帧数相同。 */
const CODEX_SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const SPINNER_MS = 120;
/** 带文本变体选择符的「⏺」：永不变成彩色 emoji（颜色来自 CSS）。 */
const DOT = '⏺︎';

// ---------------------------------------------------------------- 模型（纯逻辑）

export type ToolEntry = Extract<TerminalEntry, { kind: 'tool' }>;
export type ResultEntry = Extract<TerminalEntry, { kind: 'result' }>;
export type PlainEntry = Exclude<TerminalEntry, ToolEntry | ResultEntry>;

/** 会变成终端一行内容的东西：普通条目、工具（结果到达时一并带上）或没有对应工具的孤立结果。 */
export type TerminalItem =
  | { type: 'entry'; key: string; entry: PlainEntry }
  | { type: 'tool'; key: string; tool: ToolEntry; result?: ResultEntry }
  | { type: 'orphan'; key: string; result: ResultEntry };

export interface TerminalBatch {
  /** 新条目，按顺序（同一批到达的结果已并入工具条目）。 */
  added: TerminalItem[];
  /** 属于屏幕上已有工具条目的结果。 */
  attached: { toolKey: string; result: ResultEntry }[];
}

/** 条目的稳定键（类型也计入键中：结果的 id 可能与工具的重复）。 */
export function entryKey(e: Pick<TerminalEntry, 'kind' | 'id'>): string {
  return `${e.kind}:${e.id}`;
}

export function toolKey(toolUseId: string): string {
  return `tool:${toolUseId}`;
}

export function terminalUrl(agentId: string): string {
  return `/api/agents/${encodeURIComponent(agentId)}/terminal`;
}

/** 历史会话对话的流（与 agent 终端相同的协议）。 */
export function sessionTerminalUrl(account: string, sessionId: string): string {
  return `/api/sessions/${encodeURIComponent(account)}/${encodeURIComponent(sessionId)}/terminal`;
}

/** 面板中打开的历史会话的键（绝不与 agent 的 id 冲突）。 */
export function sessionKey(account: string, sessionId: string): string {
  return `session:${account}:${sessionId}`;
}

/** 会话所属项目的短名称：cwd 的最后一级文件夹（或 projects/ 中编码后的文件夹名）。 */
export function sessionProjectName(s: Pick<RecentSession, 'project' | 'projectDir'>): string {
  const path = s.project?.replace(/[\\/]+$/, '');
  if (path) return path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1) || path;
  return s.projectDir;
}

/** 已结束会话的底部文案：「Sessão encerrada às 14:30」（今天）、"… ontem às 14:30" 或 "… em 06 de out. às 14:30"。 */
export function sessionEndedText(at: number, now: number): string {
  if (!Number.isFinite(at) || at <= 0) return tr('Sessão encerrada');
  const clock = formatClock(at, false);
  const diff = calendarDayDiff(at, now);
  if (diff === 0) return tr('Sessão encerrada às {0}', [clock]);
  if (diff === -1) return tr('Sessão encerrada ontem às {0}', [clock]);
  return tr('Sessão encerrada em {0} às {1}', [dayFmt.format(at), clock]);
}

/**
 * 内存中的对话：按 id 去重，通过 `toolUseId` 把每个结果并入对应工具条目，并限制条目
 * 总数（最旧的移除）。不涉及 DOM：只返回变化，交给界面应用。
 */
export class TerminalLog {
  /** 按到达顺序的条目（Map 保留插入顺序：第一个最旧）。 */
  private items = new Map<string, TerminalItem>();
  /** 已见过的条目键（包含并入工具的结果）。 */
  private seen = new Set<string>();

  get size(): number {
    return this.items.size;
  }

  /** 按屏幕顺序的条目（从最旧到最新）。 */
  values(): IterableIterator<TerminalItem> {
    return this.items.values();
  }

  get(key: string): TerminalItem | undefined {
    return this.items.get(key);
  }

  reset(): void {
    this.items.clear();
    this.seen.clear();
  }

  push(entries: readonly TerminalEntry[]): TerminalBatch {
    const added: TerminalItem[] = [];
    const attached: TerminalBatch['attached'] = [];
    const fresh = new Set<string>();
    for (const e of entries) {
      const key = entryKey(e);
      if (this.seen.has(key)) continue;
      this.seen.add(key);
      if (e.kind === 'tool') {
        const item: TerminalItem = { type: 'tool', key, tool: e };
        this.items.set(key, item);
        added.push(item);
        fresh.add(key);
      } else if (e.kind === 'result') {
        const tk = toolKey(e.toolUseId);
        const tool = this.items.get(tk);
        if (tool?.type === 'tool' && !tool.result) {
          tool.result = e;
          // 属于同一批的工具：结果一起输出；否则变成已有行的更新。
          if (!fresh.has(tk)) attached.push({ toolKey: tk, result: e });
        } else {
          // 工具已在窗口之外（或结果重复）：单独显示。
          const item: TerminalItem = { type: 'orphan', key, result: e };
          this.items.set(key, item);
          added.push(item);
        }
      } else {
        const item: TerminalItem = { type: 'entry', key, entry: e };
        this.items.set(key, item);
        added.push(item);
      }
    }
    return { added, attached };
  }

  /** 丢弃最旧的条目直到剩下 `limit` 个；返回被移除的键。 */
  trim(limit: number): string[] {
    const removed: string[] = [];
    for (const [key, item] of this.items) {
      if (this.items.size <= limit) break;
      this.items.delete(key);
      this.seen.delete(key);
      if (item.type === 'tool' && item.result) this.seen.delete(entryKey(item.result));
      removed.push(key);
    }
    return removed;
  }
}

const KINDS = new Set<TerminalEntry['kind']>(['user', 'assistant', 'thinking', 'tool', 'result', 'system']);

function validEntry(raw: unknown): raw is TerminalEntry {
  if (!raw || typeof raw !== 'object') return false;
  const e = raw as Record<string, unknown>;
  if (typeof e.id !== 'string' || !KINDS.has(e.kind as TerminalEntry['kind'])) return false;
  switch (e.kind) {
    case 'thinking':
      return e.text === undefined || typeof e.text === 'string';
    case 'tool':
      return typeof e.title === 'string';
    case 'result':
      return typeof e.toolUseId === 'string' && typeof e.text === 'string';
    default:
      return typeof e.text === 'string';
  }
}

/** `append`（或 `init` 的列表）中的有效条目；其余忽略。 */
export function sanitizeEntries(raw: unknown): TerminalEntry[] {
  return Array.isArray(raw) ? raw.filter(validEntry) : [];
}

function parseJson(data: unknown): unknown {
  if (typeof data !== 'string') return undefined;
  try {
    return JSON.parse(data);
  } catch {
    return undefined;
  }
}

/** `init` 事件的数据；无法识别时为 null。 */
export function parseInit(data: unknown): TerminalInit | null {
  const obj = parseJson(data);
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const o = obj as Record<string, unknown>;
  return { agentId: typeof o.agentId === 'string' ? o.agentId : '', entries: sanitizeEntries(o.entries), truncated: o.truncated === true };
}

/** `append` 事件的数据。 */
export function parseAppend(data: unknown): TerminalEntry[] {
  return sanitizeEntries(parseJson(data));
}

export interface TextPreview {
  /** 完整文本（去掉末尾的空格和空行）。 */
  text: string;
  /** 折叠时显示的内容。 */
  head: string;
  /** 还有预览之外的内容。 */
  collapsed: boolean;
  /** 预览中隐藏的行数（若截断发生在长行中间则为 0）。 */
  hiddenLines: number;
  total: number;
}

/** 预览的截断位置：折叠文本为 `text.slice(0, headEnd)`（`ellipsis` 时再加「…」）。 */
export interface PreviewSplit {
  text: string;
  headEnd: number;
  /** 截断发生在长行中间（而不是换行处）。 */
  ellipsis: boolean;
  collapsed: boolean;
  hiddenLines: number;
  total: number;
}

/**
 * 长文本的折叠预览：前 `maxLines` 行（且最多 `maxChars` 个字符）。
 * 只有剩下至少 3 行时才折叠（把 1 或 2 行藏在点击之后不划算）。
 */
export function splitPreview(raw: string, maxLines: number, maxChars = maxLines * 200): PreviewSplit {
  const text = raw.replace(/\s+$/, '');
  const lines = text === '' ? [] : text.split('\n');
  const total = lines.length;
  if (total <= maxLines + 2 && text.length <= maxChars) return { text, headEnd: text.length, ellipsis: false, collapsed: false, hiddenLines: 0, total };
  let shown = Math.min(total, maxLines);
  let headEnd = lines.slice(0, shown).join('\n').length;
  let ellipsis = false;
  if (headEnd > maxChars) {
    headEnd = text.slice(0, maxChars).replace(/\s+$/, '').length;
    ellipsis = true;
    shown = text.slice(0, headEnd).split('\n').length;
  }
  return { text, headEnd, ellipsis, collapsed: true, hiddenLines: Math.max(0, total - shown), total };
}

/** 同一预览的文本形式（`head` 中折叠显示的内容）。 */
export function previewText(raw: string, maxLines: number, maxChars = maxLines * 200): TextPreview {
  const p = splitPreview(raw, maxLines, maxChars);
  const head = p.collapsed ? `${p.text.slice(0, p.headEnd)}${p.ellipsis ? '…' : ''}` : p.text;
  return { text: p.text, head, collapsed: p.collapsed, hiddenLines: p.hiddenLines, total: p.total };
}

/** 展开按钮的标签：「… +12 行」（截断在长行中间时为「… 显示全部」）。 */
export function moreLabel(hiddenLines: number): string {
  if (hiddenLines <= 0) return tr('… mostrar tudo');
  return `… +${hiddenLines} ${hiddenLines === 1 ? tr('linha') : tr('linhas')}`;
}

/** "Bash(npm test)" -> 高亮的名称 + 参数，与 Claude Code 的显示方式一致。 */
export function splitToolTitle(title: string): { name: string; args: string } {
  const i = title.indexOf('(');
  if (i > 0 && title.endsWith(')') && !/\s/.test(title.slice(0, i))) return { name: title.slice(0, i), args: title.slice(i) };
  return { name: title, args: '' };
}

/** 是否显示工具的 `input`？标题里已经完整显示的命不再重复。 */
export function showToolInput(tool: Pick<ToolEntry, 'title' | 'input' | 'inputKind'>): boolean {
  const input = tool.input?.trim();
  if (!input) return false;
  if ((tool.inputKind ?? 'text') === 'command' && !input.includes('\n') && tool.title.includes(input)) return false;
  return true;
}

export type DiffLineKind = 'add' | 'del' | 'hunk' | 'ctx';

export function diffLineKind(line: string): DiffLineKind {
  if (line.startsWith('+')) return 'add';
  if (line.startsWith('-')) return 'del';
  if (line.startsWith('@@')) return 'hunk';
  return 'ctx';
}

/** 提示中显示条目的时间：今天为 "14:30:05"，其他日期为 "06 de out., 14:30"。 */
export function entryTimeTitle(at: number, now: number): string {
  if (!Number.isFinite(at) || at <= 0) return '';
  return calendarDayDiff(at, now) === 0 ? formatClock(at) : formatDateTime(at);
}

/** 每个工具底部 spinner 的各帧。 */
export function spinnerFrames(provider: Provider): readonly string[] {
  return provider === 'codex' ? CODEX_SPINNER : SPINNER;
}

/** 底部的静止符号（无动画，或不在「工作中」）。 */
export function footerGlyph(kind: TerminalFooterKind, provider: Provider): string {
  if (kind === 'working') return provider === 'codex' ? '•' : '✻';
  return { waiting: '✋', shell: '⏳', idle: '○', ended: '■' }[kind];
}

export type TerminalFooterKind = 'working' | 'waiting' | 'shell' | 'idle' | 'ended';

export interface TerminalFooter {
  kind: TerminalFooterKind;
  text: string;
  /** 从何时起处于该状态（用于文本旁边的时间）。 */
  since?: number;
}

/** 底部状态行，仿照 Claude Code，取自 snapshot 中的活跃 agent。 */
export function terminalFooter(agent: AgentInfo | undefined, agents: readonly AgentInfo[], now: number): TerminalFooter {
  if (!agent || agent.status === 'offline') return { kind: 'ended', text: tr('Sessão encerrada') };
  if (agent.status === 'done') return { kind: 'ended', text: tr('Subagente concluído · sessão encerrada') };
  const wait = shellWaitIn(agent, agents, now);
  if (wait) {
    const label = wait.main?.label?.trim();
    const more = wait.jobs.length > 1 ? ` (+${wait.jobs.length - 1})` : '';
    return { kind: 'shell', text: label ? tr('Esperando o shell: {0}{1}', [label, more]) : tr('Esperando o shell terminar'), since: wait.since };
  }
  switch (agent.status) {
    case 'working': {
      const act = agent.activity?.text?.trim().replace(/(?:…|\.{1,3})$/, '');
      return { kind: 'working', text: `${act || tr('Trabalhando')}…`, since: agent.statusSince };
    }
    case 'waiting': {
      const text = agent.waitingFor ? tr('Esperando você: {0}', [agent.waitingFor]) : tr('Esperando você');
      if (agent.permission) return { kind: 'waiting', text, since: agent.statusSince };
      // 请求不在 OfficeCrew 中（hook 已交回会话、会话未加载插件，或请求到达时没有打开的页面）：
      // 按钮不出现，因而说明在哪里回答。
      const hint =
        agent.provider === 'codex'
          ? tr('{0} · responda no Codex: este pedido não chegou ao OfficeCrew ou passou do tempo de espera', [text])
          : tr('{0} · responda no Claude Code: este pedido não chegou ao OfficeCrew ou passou do tempo de espera', [text]);
      return { kind: 'waiting', text: hint, since: agent.statusSince };
    }
    default:
      return { kind: 'idle', text: tr('Aguardando o próximo prompt') };
  }
}

// ---------------------------------------------------------------- 行（DOM）

type Fill = (target: HTMLElement, text: string) => void;

/** 创建条目的复制按钮（`what` = "prompt"、"resposta"、"comando"、"resultado"……）。 */
type Copier = (text: string, what: string) => HTMLElement;

const fillPlain: Fill = (target, text) => {
  target.textContent = text;
};

/** diff：每个元素一行，绿色（+）或红色（-）背景，与 Claude Code 一致。 */
const fillDiff: Fill = (target, text) => {
  const frag = document.createDocumentFragment();
  for (const line of text.split('\n')) frag.append(h('span', { class: `ui-term__dl is-${diffLineKind(line)}`, text: line || ' ' }));
  target.append(frag);
};

/** 搜索定位到被它们隐藏的结果时展开的块（折叠预览、推理、详情）。 */
const expandables = new WeakMap<Element, () => void>();

/** 展开 `stop` 内隐藏 `el` 的折叠块（例如搜索命中「… +N 行」里的结果）。 */
function revealWithin(el: Element, stop: Element): void {
  let hidden = false;
  for (let n: Element | null = el; n && n !== stop; n = n.parentElement) {
    if ((n as HTMLElement).hidden) hidden = true;
    const open = expandables.get(n);
    // 只展开真正隐藏该片段的块（预览中已可见的结果不会展开块）。
    if (open && hidden) {
      open();
      hidden = false;
    }
  }
}

/**
 * 过长时会折叠的文本块，带「… +N 行」用于展开（之后可「收起」）。整段文本都
 * 留在 DOM 中（其余隐藏），以便搜索找到并高亮折叠的内容。
 */
function collapsible(raw: string, maxLines: number, cls: string, fill: Fill = fillPlain): HTMLElement {
  const p = splitPreview(raw, maxLines);
  const body = h('div', { class: 'ui-term__pre' });
  const box = h('div', { class: cls }, body);
  if (!p.collapsed) {
    fill(body, p.text);
    return box;
  }
  // diff：每个元素一行（块）；其余从下一行开始。
  const block = fill === fillDiff;
  const head = h(block ? 'div' : 'span', {});
  fill(head, p.text.slice(0, p.headEnd));
  const rest = h(block ? 'div' : 'span', { hidden: true });
  fill(rest, block ? p.text.slice(p.headEnd).replace(/^\n/, '') : p.text.slice(p.headEnd));
  const dots = p.ellipsis ? h('span', { class: 'ui-term__dots', text: '…', attrs: { 'aria-hidden': 'true' } }) : null;
  body.append(head, ...(dots ? [dots] : []), rest);
  let open = false;
  const more = h('button', { class: 'ui-term__more', type: 'button', attrs: { 'aria-expanded': 'false' } });
  const set = (v: boolean) => {
    open = v;
    rest.hidden = !open;
    if (dots) dots.hidden = open;
    setText(more, open ? tr('recolher') : moreLabel(p.hiddenLines));
    setAttr(more, 'aria-expanded', String(open));
    setTitle(more, open ? tr('Recolher') : tr('Mostrar tudo ({0} {1})', [p.total, p.total === 1 ? tr('linha') : tr('linhas')]));
  };
  set(false);
  more.addEventListener('click', () => set(!open));
  expandables.set(box, () => {
    if (!open) set(true);
  });
  box.append(more);
  return box;
}

/** 点击后展开的文本（推理、事件详情）。 */
function expander(label: string, cls: string, detail: string, detailCls: string): HTMLElement {
  const body = h('div', { class: detailCls, text: detail, hidden: true });
  const btn = h('button', { class: cls, type: 'button', text: label, attrs: { 'aria-expanded': 'false' } });
  let open = false;
  const set = (v: boolean) => {
    open = v;
    body.hidden = !open;
    setAttr(btn, 'aria-expanded', String(open));
  };
  btn.addEventListener('click', () => set(!open));
  const wrap = h('div', { class: 'ui-term__exp' }, btn, body);
  expandables.set(wrap, () => set(true));
  return wrap;
}

function mark(text: string, extra = ''): HTMLElement {
  return h('span', { class: `ui-term__mark ${extra}`.trim(), text, attrs: { 'aria-hidden': 'true' } });
}

function row(kind: string, at: number, now: number, ...children: (Node | null)[]): HTMLElement {
  return h('div', { class: `ui-term__row ui-term__row--${kind}`, title: entryTimeTitle(at, now) }, ...children);
}

/** "  ⎿  resultado"（前几行、「… +N 行」、截断提示和复制按钮）。 */
function resultBlock(r: ResultEntry, copy: Copier): HTMLElement {
  const out = h('div', { class: 'ui-term__out' });
  const text = r.text.replace(/\s+$/, '');
  if (text) out.append(collapsible(text, RESULT_PREVIEW_LINES, 'ui-term__res-text'));
  else out.append(h('span', { class: 'ui-term__empty', text: r.error ? tr('(erro sem mensagem)') : tr('(sem saída)'), attrs: { 'data-chrome': '' } }));
  if (r.truncated) out.append(h('span', { class: 'ui-term__cut', text: tr('(resultado cortado)'), attrs: { 'data-chrome': '' } }));
  const el = h('div', { class: `ui-term__result${r.error ? ' is-error' : ''}` }, h('span', { class: 'ui-term__elbow', text: '⎿', attrs: { 'aria-hidden': 'true' } }), out);
  if (text) el.append(copy(copyTextOf(r), tr('resultado')));
  return el;
}

function toolInput(t: ToolEntry): HTMLElement | null {
  if (!showToolInput(t)) return null;
  const kind = t.inputKind ?? 'text';
  const input = t.input!.replace(/\s+$/, '');
  if (kind === 'diff') return collapsible(input, INPUT_PREVIEW_LINES, 'ui-term__in ui-term__in--diff', fillDiff);
  if (kind === 'command') {
    const box = collapsible(input, INPUT_PREVIEW_LINES, 'ui-term__in ui-term__in--command');
    box.prepend(h('span', { class: 'ui-term__dollar', text: '$', attrs: { 'aria-hidden': 'true' } }));
    return box;
  }
  return collapsible(input, INPUT_PREVIEW_LINES, `ui-term__in ui-term__in--${kind === 'json' ? 'json' : 'text'}`);
}

interface ToolRefs {
  row: HTMLElement;
  slot: HTMLElement;
}

function toolRow(t: ToolEntry, now: number, copy: Copier): ToolRefs {
  const { name, args } = splitToolTitle(t.title);
  const title = h('div', { class: 'ui-term__title' }, h('strong', { text: name }), args ? document.createTextNode(args) : null);
  const input = toolInput(t);
  // 标题 + 参数，带自己的复制按钮（复制命令；没有参数时复制标题）。
  const what = t.inputKind === 'command' || t.tool === 'Bash' ? tr('comando') : input ? tr('entrada da ferramenta') : tr('ferramenta');
  const call = h('div', { class: 'ui-term__call' }, title, input, copy(copyTextOf(t), what));
  const slot = h('div', { class: 'ui-term__slot' });
  const el = row('tool', t.at, now, mark(DOT, 'ui-term__dot'), h('div', { class: 'ui-term__col' }, call, slot));
  el.classList.add('is-pending');
  return { row: el, slot };
}

function attachResult(refs: ToolRefs, r: ResultEntry, copy: Copier): void {
  refs.row.classList.remove('is-pending');
  refs.row.classList.toggle('is-error', !!r.error);
  refs.row.classList.toggle('is-ok', !r.error);
  refs.slot.replaceChildren(resultBlock(r, copy));
}

function entryRow(e: PlainEntry, now: number, copy: Copier): HTMLElement {
  switch (e.kind) {
    case 'user': {
      const el = row('user', e.at, now, mark('>'), h('div', { class: 'ui-term__col' }, collapsible(e.text, PROMPT_PREVIEW_LINES, 'ui-term__user-text')));
      el.append(copy(copyTextOf(e), 'prompt'));
      return el;
    }
    case 'assistant': {
      const body = h('div', { class: 'ui-term__col ui-md' });
      body.append(renderMarkdown(e.text));
      const el = row('assistant', e.at, now, mark(DOT, 'ui-term__dot'), body);
      el.append(copy(copyTextOf(e), tr('resposta')));
      return el;
    }
    case 'thinking': {
      const text = e.text?.trim();
      const content = text ? expander(tr('Pensando…'), 'ui-term__think', text, 'ui-term__think-text') : h('span', { class: 'ui-term__think', text: tr('Pensando…'), attrs: { 'data-chrome': '' } });
      return row('thinking', e.at, now, mark('✻'), h('div', { class: 'ui-term__col' }, content));
    }
    case 'system': {
      const text = h('span', { class: 'ui-term__sys-text', text: e.text });
      const col = h('div', { class: 'ui-term__col' }, text);
      if (e.detail?.trim()) col.append(expander(tr('detalhes'), 'ui-term__sys-more', e.detail.trim(), 'ui-term__sys-detail'));
      const el = row('system', e.at, now, mark('※'), col);
      if (e.level === 'warn' || e.level === 'error') el.classList.add(`is-${e.level}`);
      return el;
    }
  }
}

// ---------------------------------------------------------------- 窗口

/** 界面其余部分（抽屉、快捷键、历史）从终端使用的接口。 */
export interface TerminalControl {
  /** 打开终端的 agent（null = 已关闭或显示的是历史会话）。 */
  readonly agentId: string | null;
  open(agentId: string, opener?: HTMLElement | null): void;
  /** 打开历史会话：显示 transcript 中的对话，若该会话仍打开则显示 agent 的实时终端。 */
  openSession(session: RecentSession, opener?: HTMLElement | null): void;
  close(): void;
  toggle(agentId: string, opener?: HTMLElement | null): void;
}

type ConnState = 'connecting' | 'open' | 'reconnecting' | 'failed';

/** 当前搜索结果：第 `index` 个高亮所在的 `key` 行。 */
interface SearchRef {
  key: string;
  index: number;
}

const NO_FINALS: ReadonlySet<string> = new Set();

export class TerminalPanel implements UiComponent, TerminalControl {
  readonly el: HTMLElement;
  private id: string | null = null;
  /** 面板中打开的历史会话（null = 某个 agent 的终端）。 */
  private session: RecentSession | null = null;
  private last: AgentInfo | null = null;
  private source: EventSource | null = null;
  private opener: HTMLElement | null = null;
  private conn: ConnState = 'connecting';
  /** 本次连接（或同一 agent 的上一次连接）已收到 `init`。 */
  private loaded = false;
  private truncated = false;
  private log = new TerminalLog();
  private rows = new Map<string, HTMLElement>();
  private tools = new Map<string, ToolRefs>();
  /** 停在底部：新消息会滚动屏幕。 */
  private follow = true;
  /** 用户在上面阅读期间到达的条目。 */
  private unread = 0;
  private spinTimer: ReturnType<typeof setInterval> | null = null;
  private spinFrame = 0;
  /** 最新条目的时间（恢复的会话底部也随之更新）。 */
  private lastEntryAt = 0;

  private filter: TerminalFilter = 'all';
  private filterBtns: HTMLButtonElement[] = [];
  /** 在当前过滤器下显示的行。 */
  private visibleRows = 0;

  private searchOpen = false;
  /** 已折叠的搜索词（小写、去重音）；空字符串 = 无搜索。 */
  private folded = '';
  /** 每行的高亮（包含被过滤器隐藏的行，它们不计入计数）。 */
  private hits = new Map<string, HTMLElement[]>();
  private current: SearchRef | null = null;
  private currentEl: HTMLElement | null = null;
  private searchTimer: ReturnType<typeof setTimeout> | null = null;

  private kindEl: HTMLElement;
  private accEl: HTMLElement;
  private nameEl: HTMLElement;
  /** 「Codex」徽标（Codex 会话）。 */
  private provEl: HTMLElement;
  /** 打开会话的 spinner 帧（Claude Code 或 Codex）。 */
  private frames: readonly string[] = SPINNER;
  private roleEl: HTMLElement;
  private roomEl: HTMLElement;
  private reconnEl: HTMLElement;
  private findBtn: HTMLButtonElement;
  private alertEl: HTMLElement;
  private alertText: HTMLElement;
  private searchBox: HTMLElement;
  private searchInput: HTMLInputElement;
  private countEl: HTMLElement;
  private scroll: HTMLElement;
  private list: HTMLElement;
  private note: HTMLElement;
  private placeholder: HTMLElement;
  private newBtn: HTMLButtonElement;
  private status: HTMLElement;
  private glyph: HTMLElement;
  private statusText: HTMLElement;
  private statusTime: HTMLElement;
  /** 「从这里接管」和「结束」（交互式终端启用时）以及项目的 agent 标签页。 */
  private actions: TermActions | null;
  private tabs: TermTabs;
  private movable: Movable;
  /** 底部的消息输入框（仅主 agent 的实时会话）。 */
  private composer: MessageComposer;

  constructor(
    private ctx: UiContext,
    pty?: PtyControl,
  ) {
    this.actions = pty ? new TermActions(ctx, pty, true) : null;
    this.tabs = new TermTabs(ctx);
    const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
    const findKey = mac ? '⌘F' : 'Ctrl+F';
    const icon = h('span', { class: 'ui-term__icon', attrs: { 'aria-hidden': 'true' } });
    icon.innerHTML = ICONS.terminal;
    this.kindEl = h('span', { class: 'ui-term__kind', text: 'terminal' });
    this.accEl = createAccountChip('sm');
    this.accEl.hidden = true;
    this.nameEl = h('strong', { class: 'ui-term__name' });
    this.provEl = createProviderTag('ui-prov--xs');
    this.roleEl = h('span', { class: 'ui-role' });
    this.roomEl = h('span', { class: 'ui-term__room' });
    this.reconnEl = h('span', { class: 'ui-term__reconn', text: tr('reconectando…'), hidden: true, role: 'status' });
    this.findBtn = iconButton(ICONS.search, tr('Buscar na conversa ({0})', [findKey]), () => this.toggleSearch(), 'ui-icon-btn--sm ui-term__find');
    setAttr(this.findBtn, 'aria-expanded', 'false');
    const close = iconButton(ICONS.close, tr('Fechar terminal (Esc)'), () => this.close(), 'ui-icon-btn--sm ui-term__close');
    const bar = h(
      'div',
      { class: 'ui-term__bar' },
      icon,
      this.kindEl,
      h('div', { class: 'ui-term__who' }, this.accEl, this.nameEl, this.provEl, this.roleEl, this.roomEl),
      this.reconnEl,
      this.findBtn,
      ...(this.actions ? [this.actions.el] : []),
      maximizeButton(() => this.movable),
      close,
    );

    // 工具栏：过滤器（分段）以及搜索，用 Ctrl/⌘+F 或放大镜打开。
    const filters = h('div', { class: 'ui-seg ui-term__filter', role: 'radiogroup', attrs: { 'aria-label': tr('Filtrar a conversa') } });
    for (const [value, text, hint] of TERMINAL_FILTERS) {
      const b = h('button', { class: 'ui-seg__opt', type: 'button', role: 'radio', text, title: hint, attrs: { 'aria-checked': 'false' } });
      b.addEventListener('click', () => this.setFilter(value));
      b.addEventListener('keydown', (e) => this.filterKey(e, value));
      this.filterBtns.push(b);
      filters.append(b);
    }
    const searchIcon = h('span', { class: 'ui-term__search-icon', attrs: { 'aria-hidden': 'true' } });
    searchIcon.innerHTML = ICONS.search;
    this.searchInput = h('input', {
      class: 'ui-term__search-input',
      type: 'text',
      attrs: { placeholder: tr('Buscar na conversa'), 'aria-label': tr('Buscar na conversa'), autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'search' },
    });
    this.searchInput.addEventListener('input', () => this.scheduleSearch());
    this.searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.go(e.shiftKey ? -1 : 1);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.closeSearch(true);
      }
    });
    this.countEl = h('span', { class: 'ui-term__count', attrs: { 'aria-live': 'polite' } });
    this.searchBox = h(
      'div',
      { class: 'ui-term__search', role: 'search', hidden: true },
      searchIcon,
      this.searchInput,
      this.countEl,
      iconButton(ICONS.chevronUp, tr('Resultado anterior (Shift+Enter)'), () => this.go(-1), 'ui-icon-btn--sm ui-term__step'),
      iconButton(ICONS.chevronDown, tr('Próximo resultado (Enter)'), () => this.go(1), 'ui-icon-btn--sm ui-term__step'),
      iconButton(ICONS.close, tr('Fechar a busca (Esc)'), () => this.closeSearch(true), 'ui-icon-btn--sm ui-term__step'),
    );
    const tools = h('div', { class: 'ui-term__tools' }, filters, this.searchBox);

    const retry = h('button', { class: 'ui-btn ui-btn--sm', type: 'button', text: tr('Tentar de novo'), on: { click: () => this.connect() } });
    this.alertText = h('span', { class: 'ui-term__alert-text', text: OPEN_ERROR });
    this.alertEl = h('div', { class: 'ui-term__alert', role: 'alert', hidden: true }, this.alertText, retry);
    this.note = h('p', { class: 'ui-term__note', text: tr('Conversa anterior não carregada'), hidden: true });
    this.list = h('div', { class: 'ui-term__list' });
    this.placeholder = h('p', { class: 'ui-term__placeholder' });
    this.scroll = h('div', { class: 'ui-term__scroll', tabIndex: 0, attrs: { 'aria-label': tr('Conversa da sessão') } }, this.note, this.list, this.placeholder);
    this.scroll.addEventListener('scroll', () => this.onScroll(), { passive: true });
    this.newBtn = h('button', { class: 'ui-term__new', type: 'button', hidden: true, on: { click: () => this.jumpToEnd() } });

    this.glyph = h('span', { class: 'ui-term__glyph', attrs: { 'aria-hidden': 'true' } });
    this.statusText = h('span', { class: 'ui-term__status-text' });
    this.statusTime = h('span', { class: 'ui-term__status-time' });
    this.status = h('p', { class: 'ui-term__status' }, this.glyph, this.statusText, this.statusTime);
    // 输入框里的 Esc 把焦点还给对话（下一次才关闭终端）。
    this.composer = new MessageComposer(ctx, 'terminal', { onEscape: () => this.focusLog() });

    this.el = h(
      'section',
      { class: 'ui-term', role: 'dialog', hidden: true, tabIndex: -1, attrs: { 'aria-label': tr('Terminal') } },
      bar,
      this.tabs.el,
      tools,
      h('div', { class: 'ui-term__body' }, this.alertEl, this.scroll, this.newBtn),
      h('div', { class: 'ui-term__foot' }, this.status, this.composer.el),
    );
    this.el.addEventListener('keydown', (e) => this.onKey(e));
    // 拖动标题栏可松开窗口（ui/movable.ts）。
    this.movable = new Movable(this.el, bar, { key: 'officecrew.move.term', enabled: () => !ctx.isNarrow() });
    this.renderFilter();
    // 窗口被调整大小：停在底部的人仍然看到底部。
    if (typeof ResizeObserver === 'function') new ResizeObserver(() => this.follow && this.scrollToEnd()).observe(this.scroll);
  }

  get agentId(): string | null {
    return this.session ? null : this.id;
  }

  get isOpen(): boolean {
    return this.id !== null;
  }

  open(agentId: string, opener: HTMLElement | null = activeElement()): void {
    this.start(agentId, null, opener);
  }

  openSession(session: RecentSession, opener: HTMLElement | null = activeElement()): void {
    // 仍然打开且在办公区：agent 的实时终端（底部带状态）。
    if (session.open && session.agentId && this.ctx.agent(session.agentId)) return this.open(session.agentId, opener);
    this.start(sessionKey(session.account, session.sessionId), session, opener);
  }

  close(): void {
    if (this.id === null) return;
    this.disconnect();
    this.stopSpinner();
    this.closeSearch(false);
    const hadFocus = this.el.contains(document.activeElement) || document.activeElement === document.body;
    this.id = null;
    this.session = null;
    this.last = null;
    this.el.hidden = true;
    this.clear();
    const opener = this.opener;
    this.opener = null;
    if (hadFocus && opener?.isConnected) opener.focus({ preventScroll: true });
    this.ctx.invalidate();
  }

  toggle(agentId: string, opener: HTMLElement | null = activeElement()): void {
    if (this.agentId === agentId) this.close();
    else this.open(agentId, opener);
  }

  /** Esc：第一次关闭搜索；再一次关闭终端。没有可关闭的东西时返回 false。 */
  escape(): boolean {
    if (this.id === null) return false;
    if (this.searchOpen) this.closeSearch(this.el.contains(document.activeElement));
    else this.close();
    return true;
  }

  render(): void {
    if (this.id === null) return;
    if (this.session) this.renderSessionHead(this.session);
    else this.renderAgentHead();
    const live = this.session ? null : (this.ctx.agent(this.id) ?? null);
    this.actions?.render(live);
    this.tabs.render(live ? live.id : null);
    this.renderFooter();
    this.renderState();
    // 消息仅用于实时会话（历史中，输入框会说明该会话已结束）。
    this.composer.render(this.session ? undefined : this.ctx.agent(this.id), this.id);
  }

  /** 在新的对话中打开面板（agent 或历史会话）；同一个对话只获得焦点。 */
  private start(id: string, session: RecentSession | null, opener: HTMLElement | null): void {
    if (opener && !this.el.contains(opener)) this.opener = opener;
    if (this.id === id) {
      this.focusLog();
      return;
    }
    // 一次只有一个终端：打开另一个会替换当前的（搜索和过滤器继续有效）。
    this.disconnect();
    this.clear();
    this.id = id;
    this.session = session;
    this.last = session ? null : (this.ctx.agent(id) ?? null);
    this.loaded = false;
    this.truncated = false;
    this.follow = true;
    this.unread = 0;
    this.lastEntryAt = 0;
    if (this.el.hidden) this.movable.restore();
    this.el.hidden = false;
    this.el.classList.toggle('is-session', !!session);
    this.connect();
    this.render();
    this.focusLog();
    this.ctx.invalidate();
  }

  private renderAgentHead(): void {
    const live = this.ctx.agent(this.id!);
    if (live) this.last = live;
    const a = this.last;
    const name = a?.name ?? tr('Agente');
    setText(this.kindEl, 'terminal');
    setHidden(this.accEl, true);
    setText(this.nameEl, name);
    setTitle(this.nameEl, '');
    updateProviderTag(this.provEl, providerOf(a));
    setText(this.roleEl, a ? roleLabel(a) : '');
    setHidden(this.roleEl, !a);
    if (a) setVariant(this.roleEl, 'ui-role--', a.kind);
    const room = a ? this.ctx.store.room(a.roomId) : undefined;
    setText(this.roomEl, room ? tr('sala {0}', [room.name]) : '');
    setTitle(this.roomEl, room?.path ?? '');
    setHidden(this.roomEl, !room);
    setAttr(this.el, 'aria-label', tr('Terminal de {0}', [name]));
    this.el.classList.toggle('is-gone', !live);
  }

  /** 历史会话：账号、标题、项目和开始日期。 */
  private renderSessionHead(s: RecentSession): void {
    const title = s.title?.trim() || tr('Sessão sem título');
    setText(this.kindEl, tr('histórico'));
    updateAccountChip(this.accEl, this.ctx.account(s.account), s.account, s.provider);
    setHidden(this.accEl, false);
    setText(this.nameEl, title);
    setTitle(this.nameEl, title);
    updateProviderTag(this.provEl, providerOf(s));
    setHidden(this.roleEl, true);
    setText(this.roomEl, `${sessionProjectName(s)} · ${formatDateTime(s.firstAt ?? s.lastAt)}`);
    setTitle(this.roomEl, s.project ?? s.projectDir);
    setHidden(this.roomEl, false);
    setAttr(this.el, 'aria-label', tr('Terminal da sessão {0}', [title]));
    this.el.classList.remove('is-gone');
  }

  private onKey(e: KeyboardEvent): void {
    if (e.defaultPrevented) return;
    const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
    const key = e.key.toLowerCase();
    // 终端获得焦点时 Ctrl/⌘+F 搜索对话（在其他地方仍是浏览器搜索）。
    if (mod && !e.shiftKey && key === 'f') {
      e.preventDefault();
      e.stopPropagation();
      this.openSearch();
      return;
    }
    if (mod && key === 'g' && this.searchOpen) {
      e.preventDefault();
      this.go(e.shiftKey ? -1 : 1);
      return;
    }
    if (e.key !== 'Escape' || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    e.stopPropagation();
    this.escape();
  }

  // ---------------------------------------------------------------- 流

  private connect(): void {
    this.disconnect();
    const id = this.id;
    if (id === null) return;
    this.conn = 'connecting';
    let es: EventSource;
    try {
      es = new EventSource(this.session ? sessionTerminalUrl(this.session.account, this.session.sessionId) : terminalUrl(id));
    } catch {
      this.conn = 'failed';
      this.renderState();
      return;
    }
    this.source = es;
    es.addEventListener('open', () => {
      if (this.source !== es) return;
      this.conn = 'open';
      this.renderState();
    });
    es.addEventListener('init', (ev) => {
      if (this.source !== es) return;
      const data = parseInit((ev as MessageEvent).data);
      if (data) this.onInit(data);
    });
    es.addEventListener('append', (ev) => {
      if (this.source !== es) return;
      const entries = parseAppend((ev as MessageEvent).data);
      if (entries.length) this.ingest(entries, false);
    });
    es.addEventListener('error', () => {
      if (this.source !== es) return;
      // 已关闭 = 服务器拒绝（403/404/429）或浏览器放弃；否则由它自己尝试重连。
      if (es.readyState === ES_CLOSED) {
        es.close();
        this.source = null;
        this.conn = 'failed';
      } else {
        this.conn = 'reconnecting';
      }
      this.renderState();
    });
    this.renderState();
  }

  private disconnect(): void {
    this.source?.close();
    this.source = null;
  }

  private onInit(data: TerminalInit): void {
    // 用户在上面阅读时重连：尽量让同一条目留在同一位置。
    const anchor = this.follow ? null : this.captureAnchor();
    this.clear();
    this.conn = 'open';
    this.loaded = true;
    this.truncated = data.truncated;
    this.unread = 0;
    this.ingest(data.entries, true);
    // 对话被重建：搜索重新计算高亮（若当前结果仍存在则保留）。
    if (this.folded) this.runSearch(false);
    const target = anchor ? this.rows.get(anchor.key) : undefined;
    if (anchor && target) this.scroll.scrollTop = target.offsetTop - anchor.offset;
    else {
      this.follow = true;
      this.scrollToEnd();
    }
    this.renderState();
  }

  /** 应用一批：在片段中创建新行、合并结果并丢弃最旧的行。 */
  private ingest(entries: readonly TerminalEntry[], initial: boolean): void {
    for (const e of entries) if (e.at > this.lastEntryAt) this.lastEntryAt = e.at;
    const batch = this.log.push(entries);
    const evicted = this.log.trim(TERMINAL_DOM_LIMIT);
    if (evicted.length) {
      const before = this.follow ? 0 : this.scroll.scrollHeight;
      for (const key of evicted) {
        this.rows.get(key)?.remove();
        this.rows.delete(key);
        this.tools.delete(key);
        this.hits.delete(key);
        if (this.current?.key === key) this.current = null;
      }
      // 正在上面阅读：补偿从顶部移除的高度，避免文本跳动。
      if (!this.follow) this.scroll.scrollTop -= before - this.scroll.scrollHeight;
    }
    const touched: string[] = [];
    for (const { toolKey: key, result } of batch.attached) {
      const refs = this.tools.get(key);
      if (!refs) continue;
      attachResult(refs, result, this.copier);
      touched.push(key);
    }
    const gone = new Set(evicted);
    const now = this.ctx.now();
    const frag = document.createDocumentFragment();
    let added = 0;
    for (const item of batch.added) {
      if (gone.has(item.key)) continue;
      const el = this.buildRow(item, now);
      el.dataset.key = item.key;
      this.rows.set(item.key, el);
      frag.append(el);
      touched.push(item.key);
      added++;
    }
    this.list.append(frag);
    this.applyFilter();
    // 搜索继续有效：高亮到达的内容（不改变当前结果）。
    if (!initial && this.folded) this.refreshHits(touched);
    if (!initial) {
      if (this.follow) this.scrollToEnd();
      else this.unread += added + batch.attached.length;
      this.renderState();
    }
  }

  private buildRow(item: TerminalItem, now: number): HTMLElement {
    if (item.type === 'entry') return entryRow(item.entry, now, this.copier);
    if (item.type === 'orphan') {
      const el = row('orphan', item.result.at, now, mark(''), h('div', { class: 'ui-term__col' }, resultBlock(item.result, this.copier)));
      if (!el.title) el.title = tr('Resultado de uma ferramenta anterior');
      return el;
    }
    const refs = toolRow(item.tool, now, this.copier);
    this.tools.set(item.key, refs);
    if (item.result) attachResult(refs, item.result, this.copier);
    return refs.row;
  }

  private clear(): void {
    this.log.reset();
    this.rows.clear();
    this.tools.clear();
    this.hits.clear();
    this.current = null;
    this.currentEl = null;
    this.visibleRows = 0;
    this.list.replaceChildren();
  }

  // ---------------------------------------------------------------- 复制

  /** 低调的按钮（悬停或聚焦时出现），复制条目文本并以「已复制」确认。 */
  private copier: Copier = (text, what) => {
    const label = tr('Copiar {0}', [what]);
    const icon = h('span', { class: 'ui-term__copy-icon', attrs: { 'aria-hidden': 'true' } });
    icon.innerHTML = ICONS.copy;
    const done = h('span', { class: 'ui-term__copy-done', text: tr('Copiado') });
    const btn = h('button', { class: 'ui-term__copy', type: 'button', title: label, attrs: { 'aria-label': label } }, icon, done);
    let timer: ReturnType<typeof setTimeout> | null = null;
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const ok = await copyText(text);
      btn.classList.toggle('is-done', ok);
      btn.classList.toggle('is-fail', !ok);
      icon.innerHTML = ok ? ICONS.check : ICONS.copy;
      setText(done, ok ? tr('Copiado') : tr('Não foi possível copiar'));
      setTitle(btn, ok ? tr('Copiado') : tr('Não foi possível copiar'));
      this.ctx.announce(ok ? tr('Copiado.') : tr('Não foi possível copiar.'));
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        btn.classList.remove('is-done', 'is-fail');
        icon.innerHTML = ICONS.copy;
        setText(done, tr('Copiado'));
        setTitle(btn, label);
      }, COPIED_MS);
    });
    return btn;
  };

  // ---------------------------------------------------------------- 过滤器

  private setFilter(f: TerminalFilter): void {
    if (f === this.filter) return;
    this.filter = f;
    this.renderFilter();
    this.applyFilter();
    // 当前结果可能被过滤器隐藏了。
    if (this.folded) {
      this.markCurrent(false);
      this.renderSearch();
    }
    if (this.follow) this.scrollToEnd();
    this.renderState();
  }

  /** 过滤器选项之间的方向键（radiogroup 的惯例）。 */
  private filterKey(e: KeyboardEvent, value: TerminalFilter): void {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    e.stopPropagation();
    const i = TERMINAL_FILTERS.findIndex(([v]) => v === value);
    const n = TERMINAL_FILTERS.length;
    const next = (i + (e.key === 'ArrowRight' ? 1 : n - 1)) % n;
    this.setFilter(TERMINAL_FILTERS[next][0]);
    this.filterBtns[next].focus();
  }

  private renderFilter(): void {
    TERMINAL_FILTERS.forEach(([value], i) => {
      const on = value === this.filter;
      setAttr(this.filterBtns[i], 'aria-checked', String(on));
      this.filterBtns[i].tabIndex = on ? 0 : -1;
    });
  }

  /** 按过滤器显示或隐藏每一行（「仅 prompt」取决于每条回复之后的内容）。 */
  private applyFilter(): void {
    const finals = this.filter === 'prompts' ? finalAnswerKeys(this.log.values()) : NO_FINALS;
    let visible = 0;
    for (const item of this.log.values()) {
      const el = this.rows.get(item.key);
      if (!el) continue;
      const show = itemVisible(item, this.filter, finals);
      el.classList.toggle('is-filtered', !show);
      if (show) visible++;
    }
    this.visibleRows = visible;
  }

  // ---------------------------------------------------------------- 搜索

  private toggleSearch(): void {
    if (this.searchOpen) this.closeSearch(true);
    else this.openSearch();
  }

  private openSearch(): void {
    if (this.id === null) return;
    const wasOpen = this.searchOpen;
    this.searchOpen = true;
    setHidden(this.searchBox, false);
    setAttr(this.findBtn, 'aria-expanded', 'true');
    this.findBtn.classList.add('is-on');
    this.searchInput.focus();
    this.searchInput.select();
    // 用之前的词重新打开：重新高亮。
    if (!wasOpen && this.searchInput.value.trim()) this.runSearch(true);
    else this.renderSearch();
  }

  private closeSearch(focusLog: boolean): void {
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = null;
    if (!this.searchOpen) return;
    this.searchOpen = false;
    setHidden(this.searchBox, true);
    setAttr(this.findBtn, 'aria-expanded', 'false');
    this.findBtn.classList.remove('is-on');
    this.runSearch(false);
    if (focusLog) this.focusLog();
  }

  private scheduleSearch(): void {
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => this.runSearch(true), SEARCH_DEBOUNCE_MS);
  }

  /** 待执行的搜索（用户输入后立刻按了 Enter）：现在执行。 */
  private flushSearch(): void {
    if (!this.searchTimer) return;
    clearTimeout(this.searchTimer);
    this.runSearch(true);
  }

  /**
   * 重算全部高亮。`reset` = 新的搜索词：当前结果变为从屏幕上可见位置起的第一个；
   * 否则保持当前结果（若它仍然存在）。
   */
  private runSearch(reset: boolean): void {
    this.searchTimer = null;
    const folded = this.searchOpen ? foldQuery(this.searchInput.value) : '';
    for (const spans of this.hits.values()) clearHits(spans);
    this.hits.clear();
    this.currentEl = null;
    const prev = this.current;
    this.current = null;
    this.folded = folded;
    if (folded) {
      for (const [key, el] of this.rows) {
        const spans = highlightHits(el, folded);
        if (spans.length) this.hits.set(key, spans);
      }
      this.current = reset ? this.firstHitInView() : prev;
      this.markCurrent(reset);
    }
    this.renderSearch();
  }

  /** 新行或变化行的高亮（到达的结果），不改动当前结果。 */
  private refreshHits(keys: readonly string[]): void {
    for (const key of keys) {
      const old = this.hits.get(key);
      if (old) clearHits(old);
      this.hits.delete(key);
      const el = this.rows.get(key);
      const spans = el ? highlightHits(el, this.folded) : [];
      if (spans.length) this.hits.set(key, spans);
    }
    this.markCurrent(false);
    this.renderSearch();
  }

  /** 可见行的 [行键, 高亮数]，按屏幕顺序。 */
  private visibleCounts(): [string, number][] {
    const out: [string, number][] = [];
    for (const [key, el] of this.rows) {
      const spans = this.hits.get(key);
      if (spans && !el.classList.contains('is-filtered')) out.push([key, spans.length]);
    }
    return out;
  }

  /** 从屏幕顶部起的第一个可见结果（下方没有时则为全部中的第一个）。 */
  private firstHitInView(): SearchRef | null {
    const top = this.scroll.getBoundingClientRect().top;
    let first: SearchRef | null = null;
    for (const [key] of this.visibleCounts()) {
      first ??= { key, index: 0 };
      if (this.rows.get(key)!.getBoundingClientRect().bottom < top) continue;
      const i = this.hits.get(key)!.findIndex((s) => s.getBoundingClientRect().bottom >= top);
      if (i >= 0) return { key, index: i };
    }
    return first;
  }

  /** 下一个（1）或上一个（-1）结果：展开隐藏它的折叠块并滚动到它那里。 */
  private go(dir: 1 | -1): void {
    if (!this.searchOpen) return this.openSearch();
    this.flushSearch();
    const counts = this.visibleCounts();
    const total = counts.reduce((n, [, c]) => n + c, 0);
    if (!total) return;
    this.current = refAt(counts, stepMatch(globalIndex(counts, this.current), total, dir));
    this.markCurrent(true);
    this.renderSearch(counts);
  }

  /** 标记当前结果（行被移除或被过滤器隐藏时消失）；带 `scroll` 时滚动到它那里。 */
  private markCurrent(scroll: boolean): void {
    this.currentEl?.classList.remove('is-current');
    this.currentEl = null;
    const ref = this.current;
    if (!ref) return;
    const el = this.rows.get(ref.key);
    const spans = this.hits.get(ref.key);
    if (!el || !spans?.length || el.classList.contains('is-filtered')) {
      this.current = null;
      return;
    }
    const index = Math.min(ref.index, spans.length - 1);
    const span = spans[index];
    this.current = { key: ref.key, index };
    revealWithin(span, el);
    span.classList.add('is-current');
    this.currentEl = span;
    if (scroll) this.scrollToHit(span);
  }

  private scrollToHit(span: HTMLElement): void {
    const r = span.getBoundingClientRect();
    const c = this.scroll.getBoundingClientRect();
    if (r.top < c.top + 8 || r.bottom > c.bottom - 8) this.scroll.scrollTop += r.top - c.top - (c.height - r.height) / 2;
    // 离开底部去读结果：新消息不会把屏幕拉回去。
    this.follow = this.distanceToEnd() <= STICK_PX;
    this.renderNewButton();
  }

  private renderSearch(counts = this.visibleCounts()): void {
    const total = counts.reduce((n, [, c]) => n + c, 0);
    const active = this.searchOpen && !!this.folded;
    setText(this.countEl, active ? searchCounter(globalIndex(counts, this.current), total) : '');
    setTitle(this.countEl, active ? (total ? `${total} ${total === 1 ? tr('resultado') : tr('resultados')}` : tr('Nenhum resultado')) : '');
    this.searchBox.classList.toggle('is-miss', active && total === 0);
  }

  // ---------------------------------------------------------------- 滚动

  private distanceToEnd(): number {
    const s = this.scroll;
    return s.scrollHeight - s.scrollTop - s.clientHeight;
  }

  private onScroll(): void {
    const atEnd = this.distanceToEnd() <= STICK_PX;
    if (atEnd === this.follow) return;
    this.follow = atEnd;
    if (atEnd) this.unread = 0;
    this.renderNewButton();
  }

  private scrollToEnd(): void {
    this.scroll.scrollTop = this.scroll.scrollHeight;
  }

  private jumpToEnd(): void {
    this.follow = true;
    this.unread = 0;
    this.scrollToEnd();
    this.renderNewButton();
  }

  private captureAnchor(): { key: string; offset: number } | null {
    const top = this.scroll.scrollTop;
    for (const [key, el] of this.rows) {
      if (el.classList.contains('is-filtered')) continue;
      if (el.offsetTop + el.offsetHeight > top) return { key, offset: el.offsetTop - top };
    }
    return null;
  }

  private focusLog(): void {
    this.scroll.focus({ preventScroll: true });
  }

  // ---------------------------------------------------------------- 状态与底部

  private renderState(): void {
    setHidden(this.reconnEl, this.conn !== 'reconnecting');
    setHidden(this.alertEl, this.conn !== 'failed');
    setText(this.alertText, this.session ? SESSION_OPEN_ERROR : OPEN_ERROR);
    setHidden(this.note, !(this.loaded && this.truncated));
    const empty = this.rows.size === 0;
    const filteredOut = !empty && this.visibleRows === 0;
    setHidden(this.placeholder, !(empty || filteredOut) || this.conn === 'failed');
    if (filteredOut) setText(this.placeholder, tr('Nada para mostrar com este filtro.'));
    else if (empty) setText(this.placeholder, !this.loaded ? tr('Abrindo o terminal…') : this.session ? tr('Nenhuma mensagem nesta sessão.') : tr('Nenhuma mensagem nesta sessão ainda.'));
    this.renderNewButton();
  }

  private renderNewButton(): void {
    setHidden(this.newBtn, this.follow || this.visibleRows === 0);
    setText(this.newBtn, this.unread > 0 ? tr('↓ Novas mensagens') : tr('↓ Ir para o fim'));
  }

  private renderFooter(): void {
    if (this.id === null) return;
    const now = this.ctx.now();
    if (this.session) {
      // 历史会话：最后活动的时间（transcript 自列表获取后可能已经增长）。
      const at = Math.max(this.session.lastAt, this.lastEntryAt);
      const text = sessionEndedText(at, now);
      this.stopSpinner();
      setVariant(this.status, 'is-', 'ended');
      setText(this.statusText, text);
      setTitle(this.status, `${text} (${formatDateTime(at)})`);
      setText(this.statusTime, '');
      setHidden(this.statusTime, true);
      setText(this.glyph, '■');
      return;
    }
    const agent = this.ctx.agent(this.id);
    const provider = providerOf(agent ?? this.last);
    this.frames = spinnerFrames(provider);
    const f = terminalFooter(agent, this.ctx.store.snapshot?.agents ?? [], now);
    setVariant(this.status, 'is-', f.kind);
    setText(this.statusText, f.text);
    setTitle(this.status, f.text);
    let time = '';
    if (f.since !== undefined) {
      const ms = Math.max(0, now - f.since);
      if (f.kind === 'working') time = `(${formatDuration(ms)})`;
      else if (f.kind === 'shell') time = formatElapsed(ms);
      else if (f.kind === 'waiting') time = relativeTime(f.since, now);
    }
    setText(this.statusTime, time);
    setHidden(this.statusTime, !time);
    if (f.kind === 'working' && !prefersReducedMotion()) this.startSpinner();
    else {
      this.stopSpinner();
      setText(this.glyph, footerGlyph(f.kind, provider));
    }
  }

  private startSpinner(): void {
    if (this.spinTimer) return;
    setText(this.glyph, this.frames[this.spinFrame % this.frames.length]);
    this.spinTimer = setInterval(() => {
      this.spinFrame = (this.spinFrame + 1) % (this.frames.length * 8);
      setText(this.glyph, this.frames[this.spinFrame % this.frames.length]);
      // 文本旁边的时间每约 1 秒走动，即使没有新的 snapshot。
      if (this.spinFrame % 8 === 0) this.renderFooter();
    }, SPINNER_MS);
  }

  private stopSpinner(): void {
    if (this.spinTimer) clearInterval(this.spinTimer);
    this.spinTimer = null;
  }
}

function activeElement(): HTMLElement | null {
  return typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : null;
}

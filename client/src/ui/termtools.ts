// 终端工具：会话内搜索（不区分大小写和重音符号，用「3/17」计数器导航）、
//「全部 / 仅 prompt / 不含工具」过滤器，以及每条条目复制出的文本。
// 模型函数是纯函数，测试在 ui/termtools.test.ts。结果高亮把文本节点换成用
// createElement/textContent 创建的 span：transcript 的任何文本都不经过 innerHTML。
import type { TerminalEntry } from '../../../shared/types';
import type { TerminalItem } from './terminal';
import { tr } from '../../../shared/i18n';

// ---------------------------------------------------------------- 过滤

export type TerminalFilter = 'all' | 'prompts' | 'noTools';

export const TERMINAL_FILTERS: readonly [TerminalFilter, string, string][] = [
  ['all', tr('Tudo'), tr('Toda a conversa')],
  ['prompts', tr('Só prompts'), tr('Só os seus prompts e as respostas finais do agente')],
  ['noTools', tr('Sem ferramentas'), tr('Esconde as ferramentas e os resultados')],
];

/**
 * 每一轮的最终回答：agent 的文本之后没有任何工具，直到下一个 prompt
 *（或会话结尾）。中间过程的文本（「我来读一下文件。」）不算。
 */
export function finalAnswerKeys(items: Iterable<TerminalItem>): Set<string> {
  const finals = new Set<string>();
  let pending: string[] = [];
  for (const item of items) {
    if (item.type !== 'entry') {
      // 文本之后的工具（或孤立结果）：那段文本只是中间步骤。
      pending = [];
      continue;
    }
    const kind = item.entry.kind;
    if (kind === 'assistant') pending.push(item.key);
    else if (kind === 'user') {
      for (const k of pending) finals.add(k);
      pending = [];
    }
  }
  for (const k of pending) finals.add(k);
  return finals;
}

/** 该条目在当前过滤器下是否显示？（`finals` = finalAnswerKeys，只有「仅 prompt」用到。） */
export function itemVisible(item: TerminalItem, filter: TerminalFilter, finals: ReadonlySet<string>): boolean {
  if (filter === 'all') return true;
  if (item.type !== 'entry') return false;
  if (filter === 'noTools') return true;
  return item.entry.kind === 'user' || (item.entry.kind === 'assistant' && finals.has(item.key));
}

// ---------------------------------------------------------------- 搜索

/** 用于搜索的「折叠」文本（小写、去重音），以及其中每个字符来自原文的哪个位置。 */
export interface FoldedText {
  text: string;
  /** `text` 每个位置对应的原文起止位置；缺失表示原样（ASCII）。 */
  starts?: number[];
  ends?: number[];
}

const ASCII = /^[\x00-\x7f]*$/;
const COMBINING = /[̀-ͯ]/g;

/** 转小写并去掉重音（"Ação" -> "acao"），同时保留原位置以便高亮。 */
export function foldText(s: string): FoldedText {
  if (ASCII.test(s)) return { text: s.toLowerCase() };
  let text = '';
  const starts: number[] = [];
  const ends: number[] = [];
  let i = 0;
  for (const ch of s) {
    const f = ch.normalize('NFD').replace(COMBINING, '').toLowerCase();
    // 独立重音（e + U+0301）：从折叠文本中消失，但前一个字母的高亮会包含它。
    if (!f && ends.length) ends[ends.length - 1] = i + ch.length;
    for (let k = 0; k < f.length; k++) {
      starts.push(i);
      ends.push(i + ch.length);
    }
    text += f;
    i += ch.length;
  }
  return { text, starts, ends };
}

/** 只要折叠文本，不要位置映射（用于快速排除不含该词的条目）。 */
function foldPlain(s: string): string {
  return ASCII.test(s) ? s.toLowerCase() : s.normalize('NFD').replace(COMBINING, '').toLowerCase();
}

/** 已折叠的搜索词；只有空格 = 不搜索（''）。 */
export function foldQuery(query: string): string {
  return query.trim() ? foldText(query).text : '';
}

/** 原文中与搜索词（已由 foldQuery 折叠）匹配的 [起, 止) 片段，互不重叠。 */
export function findMatches(text: string, folded: string): [number, number][] {
  if (!folded || !text) return [];
  const f = foldText(text);
  const out: [number, number][] = [];
  for (let i = f.text.indexOf(folded); i !== -1; i = f.text.indexOf(folded, i + folded.length)) {
    const end = i + folded.length;
    out.push(f.starts ? [f.starts[i], f.ends![end - 1]] : [i, end]);
  }
  return out;
}

/** 下一个（dir = 1）或上一个（-1）结果，循环回绕；没有当前结果（-1）时从第一个或最后一个开始。 */
export function stepMatch(current: number, total: number, dir: 1 | -1): number {
  if (total <= 0) return -1;
  if (current < 0 || current >= total) return dir === 1 ? 0 : total - 1;
  return (current + dir + total) % total;
}

/** 当前结果在 [行键, 结果数] 列表（按屏幕顺序）中的位置；不在其中则为 -1。 */
export function globalIndex(counts: readonly (readonly [string, number])[], ref: { key: string; index: number } | null): number {
  if (!ref) return -1;
  let base = 0;
  for (const [key, n] of counts) {
    if (key === ref.key) return ref.index < n ? base + ref.index : -1;
    base += n;
  }
  return -1;
}

/** 同一列表中编号为 `index`（0 = 第一个）的结果。 */
export function refAt(counts: readonly (readonly [string, number])[], index: number): { key: string; index: number } | null {
  if (index < 0) return null;
  let rest = index;
  for (const [key, n] of counts) {
    if (rest < n) return { key, index: rest };
    rest -= n;
  }
  return null;
}

/** 搜索计数器："3/17"；没有当前结果时为 "0/17"。 */
export function searchCounter(index: number, total: number): string {
  return `${index >= 0 && index < total ? index + 1 : 0}/${total}`;
}

// ---------------------------------------------------------------- 复制

/** 条目上的复制按钮放入剪贴板的内容（工具条目则放命令）。 */
export function copyTextOf(e: TerminalEntry): string {
  switch (e.kind) {
    case 'tool':
      return e.input?.trim() ? e.input.replace(/\s+$/, '') : e.title;
    case 'thinking':
      return e.text ?? '';
    case 'system':
      return e.detail?.trim() ? `${e.text}\n${e.detail.replace(/\s+$/, '')}` : e.text;
    default:
      return e.text.replace(/\s+$/, '');
  }
}

// ---------------------------------------------------------------- 高亮（DOM）

export const HIT_CLASS = 'ui-term__hit';

/** 不属于会话的元素：按钮、装饰性标记和标签（例如「思考中…」、「$」、「⎿」）。 */
function isChrome(el: Element): boolean {
  return el.tagName === 'BUTTON' || el.getAttribute('aria-hidden') === 'true' || el.hasAttribute('data-chrome') || el.classList.contains('ui-md__lang');
}

/** 撤销某一行的全部高亮（`hits`），把文本节点重新合并。 */
export function clearHits(hits: readonly HTMLElement[]): void {
  const parents = new Set<Node>();
  for (const span of hits) {
    const parent = span.parentNode;
    if (!parent) continue;
    parent.replaceChild(document.createTextNode(span.textContent ?? ''), span);
    parents.add(parent);
  }
  for (const p of parents) p.normalize();
}

/**
 * 在 `root` 中高亮与搜索词（已折叠）匹配的片段，并按文档顺序返回这些 span。只看
 * 会话的文本节点（包括被折叠块里的，它们隐藏但仍留在 DOM 中）；跨两个元素的片段
 *（例如 **粗**体）不会匹配。
 */
export function highlightHits(root: HTMLElement, folded: string): HTMLElement[] {
  if (!folded || !foldPlain(root.textContent ?? '').includes(folded)) return [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.nodeType === Node.TEXT_NODE ? NodeFilter.FILTER_ACCEPT : isChrome(n as Element) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP),
  });
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  const out: HTMLElement[] = [];
  for (const node of nodes) {
    const text = node.data;
    const ranges = findMatches(text, folded);
    if (!ranges.length) continue;
    const frag = document.createDocumentFragment();
    let last = 0;
    for (const [a, b] of ranges) {
      if (a > last) frag.append(text.slice(last, a));
      const span = document.createElement('span');
      span.className = HIT_CLASS;
      span.textContent = text.slice(a, b);
      frag.append(span);
      out.push(span);
      last = b;
    }
    if (last < text.length) frag.append(text.slice(last));
    node.replaceWith(frag);
  }
  return out;
}

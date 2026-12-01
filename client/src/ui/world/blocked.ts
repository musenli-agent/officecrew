// OfficeCrew World › 已屏蔽（阶段 5）：这个账号屏蔽了谁（在城市里通过对方卡片操作）以及
//「解除屏蔽」（POST /api/world/unblock，走与世界的连接）。屏蔽是双向的：双方在街上、大楼里、
// 打招呼和印章中都互相看不到。列表来自 /v1/me（打开界面时重新读取状态）。
import { tr } from '../../../../shared/i18n';
import type { WorldBlockedPlayer, WorldClient } from '../../net/world';
import { h, setAttr, setHidden, setText } from '../dom';
import { worldErrorText } from './world-model';

export interface BlockedHost {
  readonly client: WorldClient | null;
  /** 最近一次状态的列表（未到达前为 undefined）。 */
  list(): WorldBlockedPlayer[] | undefined;
  /** 用 /v1/me 重新读取状态（列表可能已在城市里变化）。 */
  refresh(): Promise<void>;
  /** 当前界面仍是这一个（离开界面后才到达的响应不改变任何东西）。 */
  current(): boolean;
  announce(text: string): void;
}

/** 界面：标题栏（带返回）来自 settings-world.ts。 */
export function buildBlocked(head: HTMLElement, host: BlockedHost): { el: HTMLElement; sync(): void } {
  const list = h('ul', { class: 'ui-world__blocked' });
  const note = h('p', { class: 'ui-set__hint', text: tr('正在加载…') });
  const error = h('p', { class: 'ui-world__error', role: 'alert', hidden: true });
  /** 在本界面解除屏蔽的 id（立即从列表中消失，早于新状态到达）。 */
  const gone = new Set<string>();
  let key = '';
  let loaded = false;

  const row = (p: WorldBlockedPlayer): HTMLElement => {
    const btn = h('button', { class: 'ui-btn ui-btn--sm', type: 'button', text: tr('取消屏蔽'), attrs: { 'aria-label': tr('取消屏蔽 {0}', [p.name]) } });
    btn.addEventListener('click', async () => {
      const client = host.client;
      if (!client || btn.disabled) return;
      btn.disabled = true;
      setAttr(btn, 'aria-busy', 'true');
      setHidden(error, true);
      const r = await client.unblock(p.id);
      if (!host.current()) return;
      btn.disabled = false;
      setAttr(btn, 'aria-busy', null);
      if (!r.ok) {
        setText(error, worldErrorText(r.code, 'unblock'));
        setHidden(error, false);
        return;
      }
      gone.add(p.id);
      host.announce(tr('已取消屏蔽 {0}。', [p.name]));
      sync();
    });
    return h(
      'li',
      { class: 'ui-set ui-world__blocked-row' },
      h('div', { class: 'ui-set__text' }, h('span', { class: 'ui-world__blocked-name' }, h('span', { text: '🚫', attrs: { 'aria-hidden': 'true' } }), ` ${p.name}`)),
      btn,
    );
  };

  const sync = () => {
    const all = host.list();
    const items = (all ?? []).filter((p) => !gone.has(p.id));
    const k = `${loaded}|${all ? 'y' : 'n'}|${items.map((p) => `${p.id}:${p.name}`).join(',')}`;
    if (k === key) return;
    key = k;
    if (!all && !loaded) {
      setText(note, tr('正在加载…'));
      setHidden(note, false);
      list.replaceChildren();
      return;
    }
    setText(note, items.length ? '' : tr('没有屏蔽任何人。'));
    setHidden(note, items.length > 0);
    list.replaceChildren(...items.map(row));
  };

  void host.refresh().finally(() => {
    if (!host.current()) return;
    loaded = true;
    sync();
  });
  sync();
  return {
    el: h(
      'div',
      { class: 'ui-world__stack' },
      head,
      h('p', { class: 'ui-set__hint', text: tr('你与被屏蔽的人将互相不可见，包括街道、建筑、问候和印章。要屏蔽某人，请在城市中打开其名片。') }),
      note,
      list,
      error,
    ),
    sync,
  };
}

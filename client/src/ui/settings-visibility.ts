// 设置 › 显示办公室与员工：勾选表示显示。关掉的房间从画面消失，关掉某位员工则只隐藏那个人。
import type { AgentInfo, RoomInfo } from '../../../shared/types';
import type { UiContext } from './context';
import { h, setAttr, setHidden } from './dom';
import { tr } from '../../../shared/i18n';

function present(a: AgentInfo): boolean {
  return a.status !== 'offline' && a.status !== 'done';
}

export class VisibilitySettingsGroup {
  readonly el: HTMLElement;
  private list: HTMLElement;
  private empty: HTMLElement;
  private drawn = '';

  constructor(private ctx: UiContext) {
    this.list = h('div', { class: 'ui-vis', attrs: { 'aria-label': tr('显示办公室与员工') } });
    this.empty = h('p', { class: 'ui-set__hint', text: tr('没有可配置的办公室。') });
    const showAll = h('button', {
      class: 'ui-link-btn',
      type: 'button',
      text: tr('显示全部'),
      on: { click: () => this.ctx.updatePrefs({ hiddenRooms: [], hiddenAgents: [] }) },
    });
    this.el = h(
      'div',
      { class: 'ui-set-group' },
      h('h3', { text: tr('显示办公室与员工') }),
      h('span', {
        class: 'ui-set__hint',
        text: tr('关掉的办公室不会出现在画面、侧栏和动态里。关掉某位员工则只隐藏那个人。'),
      }),
      h('div', { class: 'ui-vis__toolbar' }, showAll),
      this.empty,
      this.list,
    );
  }

  render(): void {
    const snap = this.ctx.store.snapshot;
    const rooms = snap?.rooms ?? [];
    const agents = (snap?.agents ?? []).filter(present);
    setHidden(this.empty, rooms.length > 0);
    setHidden(this.list, rooms.length === 0);
    const hiddenRooms = new Set(this.ctx.prefs.hiddenRooms);
    const hiddenAgents = new Set(this.ctx.prefs.hiddenAgents);
    const sig = JSON.stringify([
      rooms.map((r) => [r.id, r.name, r.slot]),
      agents.map((a) => [a.id, a.name, a.roomId]),
      [...hiddenRooms],
      [...hiddenAgents],
    ]);
    if (sig === this.drawn) return;
    this.drawn = sig;
    const byRoom = new Map<string, AgentInfo[]>();
    for (const a of agents) {
      const list = byRoom.get(a.roomId) ?? [];
      list.push(a);
      byRoom.set(a.roomId, list);
    }
    const frag = document.createDocumentFragment();
    for (const room of [...rooms].sort((a, b) => a.slot - b.slot)) {
      frag.append(this.roomRow(room, byRoom.get(room.id) ?? [], hiddenRooms, hiddenAgents));
    }
    this.list.replaceChildren(frag);
  }

  private roomRow(room: RoomInfo, agents: AgentInfo[], hiddenRooms: Set<string>, hiddenAgents: Set<string>): HTMLElement {
    const roomOn = !hiddenRooms.has(room.id);
    const roomBtn = this.check(roomOn, () => this.toggleRoom(room.id, roomOn));
    setAttr(roomBtn, 'aria-label', roomOn ? tr('隐藏 {0}', [room.name]) : tr('显示 {0}', [room.name]));
    const body = h('div', { class: 'ui-vis__people' });
    for (const a of agents) {
      const on = roomOn && !hiddenAgents.has(a.id);
      const btn = this.check(on, () => this.toggleAgent(a.id, hiddenAgents.has(a.id)));
      btn.disabled = !roomOn;
      setAttr(btn, 'aria-label', on ? tr('隐藏 {0}', [a.name]) : tr('显示 {0}', [a.name]));
      body.append(h('div', { class: 'ui-vis__person' }, btn, h('span', { class: 'ui-vis__name', text: a.name })));
    }
    return h(
      'section',
      { class: `ui-vis__room${roomOn ? '' : ' is-off'}` },
      h('div', { class: 'ui-vis__room-head' }, roomBtn, h('span', { class: 'ui-vis__room-name', text: room.name })),
      body,
    );
  }

  private check(on: boolean, onToggle: () => void): HTMLButtonElement {
    const btn = h('button', {
      class: 'ui-check',
      type: 'button',
      role: 'checkbox',
      attrs: { 'aria-checked': String(on) },
    }) as HTMLButtonElement;
    btn.addEventListener('click', onToggle);
    return btn;
  }

  private toggleRoom(id: string, currentlyOn: boolean): void {
    const set = new Set(this.ctx.prefs.hiddenRooms);
    if (currentlyOn) set.add(id);
    else set.delete(id);
    this.ctx.updatePrefs({ hiddenRooms: [...set] });
  }

  private toggleAgent(id: string, currentlyHidden: boolean): void {
    const set = new Set(this.ctx.prefs.hiddenAgents);
    if (currentlyHidden) set.delete(id);
    else set.add(id);
    this.ctx.updatePrefs({ hiddenAgents: [...set] });
  }
}

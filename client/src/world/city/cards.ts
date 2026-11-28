// 城市卡片：楼宇卡片（悬停或点击时显示）和玩家卡片（点击时显示；资料通过
// 流获取）。模型是纯函数（有测试）；DOM 部分使用 ui/styles.css 中的 `ui-city-card*` 类。
import { avatarCanvas } from '../../art';
import { hash32 } from '../../../../shared/hash';
import { intlLocale, tr } from '../../../../shared/i18n';
import { introLabel } from '../../../../shared/world/intro';
import type { WorldBuildingPublic, WorldPlayerPublic } from '../../../../shared/world/protocol';
import { TRAITS, isTraitId } from '../../../../shared/world/traits';
import { h, setHidden, setText } from '../../ui/dom';

/** 卡片显示的楼层上限；超过则显示“24+”。（外立面最多绘制 12 层，并加上“+N”。） */
export const CARD_MAX_FLOORS = 24;

/** ISO-2 代码对应的国旗（emoji）；格式不符则为空。 */
export function flagEmoji(code: string | undefined | null): string {
  if (!code || !/^[A-Za-z]{2}$/.test(code)) return '';
  const up = code.toUpperCase();
  return String.fromCodePoint(0x1f1e6 + up.charCodeAt(0) - 65, 0x1f1e6 + up.charCodeAt(1) - 65);
}

/** 观看者语言下的国家名称（浏览器不认识时显示代码本身）。 */
export function countryName(code: string | undefined | null): string {
  if (!code || !/^[A-Za-z]{2}$/.test(code)) return '';
  try {
    return new Intl.DisplayNames([intlLocale()], { type: 'region' }).of(code.toUpperCase()) ?? code.toUpperCase();
  } catch {
    return code.toUpperCase();
  }
}

/** "2026-10" → “2026 年 10 月”（本地月份，不带时区：观看者时区的 1 日 0 点）。 */
export function monthLabel(ym: string | undefined): string {
  const m = /^(\d{4})-(\d{2})$/.exec(ym ?? '');
  if (!m) return '';
  const y = Number(m[1]);
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12) return '';
  try {
    return new Intl.DateTimeFormat(intlLocale(), { month: 'long', year: 'numeric' }).format(new Date(y, mo - 1, 1));
  } catch {
    return `${m[2]}/${m[1]}`;
  }
}

/** “1 层”、“7 层”、“24+ 层”、“仅底层”。 */
export function floorsLabel(floors: number): string {
  const n = Number.isFinite(floors) ? Math.max(0, Math.floor(floors)) : 0;
  if (n === 0) return tr('só o térreo');
  if (n > CARD_MAX_FLOORS) return tr('{0} andares', [`${CARD_MAX_FLOORS}+`]);
  return n === 1 ? tr('1 andar') : tr('{0} andares', [n]);
}

export function likesLabel(n: number): string {
  const v = Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
  return v === 1 ? tr('1 curtida') : tr('{0} curtidas', [v.toLocaleString(intlLocale())]);
}

export interface BuildingCardModel {
  owner: string;
  flag: string;
  country: string;
  online: boolean;
  state: string;
  floors: string;
  /** null = 隐私模式（账号主人不展示 agent）。 */
  agents: { working: number; waiting: number; idle: number } | null;
  likes: string;
  since: string;
  closed: boolean;
  mine: boolean;
}

export function buildingCardModel(b: WorldBuildingPublic, myBuildingId: string | null = null): BuildingCardModel {
  const online = b.state === 'online';
  return {
    owner: b.owner.name,
    flag: flagEmoji(b.owner.country),
    country: countryName(b.owner.country),
    online,
    state: online ? tr('Luzes acesas') : tr('Luzes apagadas'),
    floors: floorsLabel(b.floors),
    agents: b.agents ? { working: b.agents.working, waiting: b.agents.waiting, idle: b.agents.idle } : null,
    likes: likesLabel(b.likes),
    since: monthLabel(b.sinceMonth),
    closed: b.closed === true,
    mine: !!myBuildingId && b.id === myBuildingId,
  };
}

export interface PlayerCardModel {
  name: string;
  flag: string;
  country: string;
  traits: { emoji: string; label: string; desc: string }[];
  intro: string;
  likes: string;
  /** 该玩家的楼宇，如果他有一个且城市知道。 */
  building: { id: string; floors: string; online: boolean } | null;
  hasBuilding: boolean;
}

export function playerCardModel(p: WorldPlayerPublic, building: WorldBuildingPublic | undefined): PlayerCardModel {
  return {
    name: p.name,
    flag: flagEmoji(p.country),
    country: countryName(p.country),
    traits: (p.traits ?? []).filter(isTraitId).map((t) => ({ emoji: TRAITS[t].emoji, label: TRAITS[t].label, desc: TRAITS[t].desc })),
    intro: p.intro ? introLabel(p.intro) : '',
    likes: likesLabel(p.likesReceived),
    building: building ? { id: building.id, floors: floorsLabel(building.floors), online: building.state === 'online' } : null,
    hasBuilding: !!p.buildingId,
  };
}

// ====================================================================== DOM

export interface CardActions {
  /** 把相机移到楼宇（而不是玩家）。 */
  showBuilding(id: string): void;
  /** 顶栏最多延伸到多远（px）：卡片位于其下方。 */
  topInset(): number;
  /** （可选）进入楼宇：我自己的，可从任何位置（“看看别人看到的样子”）。 */
  enter?(id: string): void;
  /**
   * 卡片末尾还会放什么（阶段 5，city/social.ts：点赞、敲门、打招呼、屏蔽、举报）：一个
   * 会自行更新的元素，每次重建卡片时都会重新放回去。
   */
  extras?(kind: 'building' | 'player', id: string): HTMLElement | null;
}

/** 两个卡片（同时只显示一个），定位在屏幕上该点附近。 */
export class CityCards {
  readonly el: HTMLElement;
  private readonly title: HTMLElement;
  private readonly flag: HTMLElement;
  private readonly sub: HTMLElement;
  private readonly body: HTMLElement;
  private readonly avatar: HTMLElement;
  private readonly closeBtn: HTMLButtonElement;
  /** 当前打开的内容：('building'|'player', id)，以及是点击（保持）还是悬停（离开即消失）。 */
  kind: 'building' | 'player' | null = null;
  id: string | null = null;
  pinned = false;
  private sig = '';

  constructor(private readonly actions: CardActions) {
    this.avatar = h('span', { class: 'ui-city-card__avatar', hidden: true, attrs: { 'aria-hidden': 'true' } });
    this.flag = h('span', { class: 'ui-city-card__flag', attrs: { 'aria-hidden': 'true' } });
    this.title = h('strong', { class: 'ui-city-card__title' });
    this.sub = h('div', { class: 'ui-city-card__sub' });
    this.body = h('div', { class: 'ui-city-card__body' });
    this.closeBtn = h('button', { class: 'ui-city-card__close', type: 'button', title: tr('Fechar'), attrs: { 'aria-label': tr('Fechar') }, text: '×', on: { click: () => this.hide() } });
    this.el = h(
      'section',
      { class: 'ui-city-card', hidden: true, role: 'dialog', attrs: { 'aria-live': 'polite', 'aria-label': tr('Cartão') } },
      h('div', { class: 'ui-city-card__head' }, this.avatar, h('div', { class: 'ui-city-card__names' }, h('div', { class: 'ui-city-card__line' }, this.flag, this.title), this.sub), this.closeBtn),
      this.body,
    );
  }

  get open(): boolean {
    return this.kind !== null;
  }

  hide(): void {
    this.kind = null;
    this.id = null;
    this.pinned = false;
    this.sig = '';
    this.el.hidden = true;
  }

  showBuilding(b: WorldBuildingPublic, myBuildingId: string | null, at: { x: number; y: number }, pinned: boolean): void {
    const m = buildingCardModel(b, myBuildingId);
    const sig = `b|${b.id}|${JSON.stringify(m)}`;
    this.kind = 'building';
    this.id = b.id;
    this.pinned = pinned || (this.pinned && this.id === b.id);
    this.el.classList.toggle('is-pinned', this.pinned);
    if (sig !== this.sig) {
      this.sig = sig;
      setHidden(this.avatar, true);
      setText(this.flag, m.flag);
      this.flag.title = m.country;
      setText(this.title, m.owner);
      setText(this.sub, [m.mine ? tr('Seu prédio') : '', m.country].filter(Boolean).join(' · '));
      this.el.classList.toggle('is-online', m.online);
      const rows: HTMLElement[] = [];
      rows.push(h('div', { class: 'ui-city-card__row' }, h('span', { class: `ui-city-card__dot ${m.online ? 'is-on' : 'is-off'}` }), h('span', { text: m.state }), h('span', { class: 'ui-city-card__sep', text: '·' }), h('span', { text: m.floors })));
      if (m.agents) {
        rows.push(
          h(
            'div',
            { class: 'ui-city-card__agents' },
            h('span', { class: 'ui-city-card__agent is-working', title: tr('Agentes trabalhando') }, h('b', { text: String(m.agents.working) }), ` ${tr('trabalhando')}`),
            h('span', { class: 'ui-city-card__agent is-waiting', title: tr('Agentes esperando o dono') }, h('b', { text: String(m.agents.waiting) }), ` ${tr('esperando')}`),
            h('span', { class: 'ui-city-card__agent is-idle', title: tr('Agentes à toa') }, h('b', { text: String(m.agents.idle) }), ` ${tr('à toa')}`),
          ),
        );
      } else rows.push(h('div', { class: 'ui-city-card__muted', text: tr('Modo discreto: o dono não mostra os agentes.') }));
      if (m.closed) rows.push(h('div', { class: 'ui-city-card__muted', text: `🔒 ${tr('Fechado a visitas')}` }));
      rows.push(h('div', { class: 'ui-city-card__row ui-city-card__foot' }, h('span', { text: `❤️ ${m.likes}` }), m.since ? h('span', { class: 'ui-city-card__since', text: tr('No mundo desde {0}', [m.since]) }) : null));
      // 我自己的楼宇：从任何位置进入，并查看别人在里面看到的内容
      const enter = this.actions.enter;
      if (m.mine && enter) {
        const id = b.id;
        rows.push(h('button', { class: 'ui-city-card__link', type: 'button', text: `👁 ${tr('Ver como os outros veem')}`, on: { click: () => enter(id) } }));
      }
      const extra = this.actions.extras?.('building', b.id);
      if (extra) rows.push(extra);
      this.body.replaceChildren(...rows);
    }
    this.place(at);
    this.el.hidden = false;
  }

  showPlayer(p: WorldPlayerPublic, building: WorldBuildingPublic | undefined, at: { x: number; y: number } | null): void {
    const m = playerCardModel(p, building);
    const sig = `p|${p.id}|${JSON.stringify(m)}|${JSON.stringify(p.parts)}`;
    this.kind = 'player';
    this.id = p.id;
    this.pinned = true;
    this.el.classList.add('is-pinned');
    this.el.classList.remove('is-online');
    if (sig !== this.sig) {
      this.sig = sig;
      setHidden(this.avatar, false);
      try {
        const c = avatarCanvas(hash32(p.id), { look: p.look, parts: p.parts, scale: 2 });
        c.className = 'ui-city-card__avatar-img';
        this.avatar.replaceChildren(c);
      } catch {
        this.avatar.replaceChildren();
      }
      setText(this.flag, m.flag);
      this.flag.title = m.country;
      setText(this.title, m.name);
      setText(this.sub, m.country);
      const rows: HTMLElement[] = [];
      if (m.intro) rows.push(h('div', { class: 'ui-city-card__intro', text: `“${m.intro}”` }));
      if (m.traits.length) rows.push(h('div', { class: 'ui-city-card__traits' }, ...m.traits.map((t) => h('span', { class: 'ui-trait', title: t.desc, text: `${t.emoji} ${t.label}` }))));
      const foot = h('div', { class: 'ui-city-card__row ui-city-card__foot' }, h('span', { text: `❤️ ${tr('{0} recebidas', [m.likes])}` }));
      if (m.building) {
        const b = m.building;
        foot.append(
          h('button', { class: 'ui-city-card__link', type: 'button', text: `🏢 ${tr('Ver o prédio')} (${b.floors})`, on: { click: () => this.actions.showBuilding(b.id) } }),
        );
      } else foot.append(h('span', { class: 'ui-city-card__muted', text: m.hasBuilding ? tr('Prédio longe daqui') : tr('Ainda sem prédio') }));
      rows.push(foot);
      const extra = this.actions.extras?.('player', p.id);
      if (extra) rows.push(extra);
      this.body.replaceChildren(...rows);
    }
    if (at) this.place(at);
    this.el.hidden = false;
  }

  /** 靠近该点（窗口 px），但不超出屏幕。 */
  private place(at: { x: number; y: number }): void {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const w = this.el.offsetWidth || 260;
    const hgt = this.el.offsetHeight || 140;
    if (vw <= 520) {
      // 手机：卡片在下方，左右铺满
      this.el.style.transform = '';
      this.el.classList.add('is-docked');
      return;
    }
    this.el.classList.remove('is-docked');
    const top = this.actions.topInset() + 8;
    let x = at.x + 16;
    let y = at.y - hgt - 12;
    if (x + w > vw - 8) x = at.x - w - 16;
    if (y < top) y = at.y + 18;
    x = Math.max(8, Math.min(vw - w - 8, x));
    y = Math.max(top, Math.min(vh - hgt - 8, y));
    this.el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }
}

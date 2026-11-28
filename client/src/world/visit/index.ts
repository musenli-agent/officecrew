// OfficeCrew World 的 Visita 场景（PLANO.md 第 2.5 和 8.4 节）：在别人楼宇内，看到的是主人眼中的
// 自己的办公室。由城市场景（world/city/index.ts）在 `enter` 后收到 `building` 时挂载，
// 在 `pos` 表示我回到街上时卸载；城市 stream 全程保持打开（一旦关闭，
// 本地服务器会发 `view.off`，世界就把我移出楼宇）。
//
// 独立的 world（createWorld 带 `visit: true`）和独立 canvas，由独立的 OfficeStore 供给，它永不
// 连接（只 `pushReplay`）：本机办公室、全局快照和它的界面都毫不知情。按设计，
// 这里不挂载任何有作用于世界的东西：终端、抽屉、feed、提示、权限请求、消息、"我的一天"、
// 延时回放、人物编辑器或房间重命名都没有。只有顶栏、只读面板（房间和智能体，带
// 姓名、角色、工具和状态卡片）、退出（按钮、Esc 或前台电梯），以及面板顶部的
// 楼内轻量社交（visit-social.ts，阶段 5）：门卫处的 **赞** 和 **留印章**，通过 stream 消息
// （`message`）回应。前台墙上的画板变成印章墙（`stampBoard`）：显示本浏览器今天
// 留下的印章；在我自己的楼宇里，还有"你不在的时候"的印章。
// 访客（我的人物，戴胸牌）用键盘和点击行走；没有任何脚步从这里发出。
import { hash32 } from '../../../../shared/hash';
import { tr } from '../../../../shared/i18n';
import type { WorldSceneCommand, WorldSceneInside, WorldSceneMe } from '../../../../shared/world/api';
import type { BuildingPatchMessage, StampId } from '../../../../shared/world/protocol';
import { OfficeStore } from '../../net/store';
import { h, setHidden, setText } from '../../ui/dom';
import { modalOpen } from '../input';
import type { WorldOptions } from '../api';
import { intentFrom, moveKeyOf } from '../city/input';
import { createWorld } from '../index';
import { browserStorage, clearWorldWallets } from '../social/wallet';
import { mountVisitSocial, stampBoard, stampPinTitle } from '../visit-social';
import { VisitController } from './controller';
import { findAgent, visitBanner, visitLightOf, visitorsLabel, visitPanel } from './model';

/** 若因此收不到 `leave` 的回应，场景会自行退出（本地服务器重新开始城市）。 */
export const LEAVE_TIMEOUT_MS = 8_000;
const NARROW_QUERY = '(max-width: 760px)';

export interface VisitSceneOptions {
  uiRoot: HTMLElement;
  /** 城市的 canvas：访问场景的 canvas 紧随其后。 */
  after: HTMLElement;
  inside: WorldSceneInside;
  /** 场景中的我（姓名、外观和世界人物的家具）。 */
  me: WorldSceneMe;
  /** 我自己的楼宇（"看别人怎么看"）。 */
  mine: boolean;
  /** 办公室选项（名字、气泡、昼夜）；主题用主人的。 */
  options: () => WorldOptions;
  version: string;
  topInset: () => number;
  /** 通过 Mundo 场景 stream 发送命令（`leave`、`resync {building}`，社交的 `like`、`unlike`、`stamp`）。 */
  send(cmds: WorldSceneCommand[]): void;
  /** 场景的快速提示（与城市相同）。 */
  toast(text: string): void;
  /** 在我的楼宇里："你不在的时候"的印章（前台印章墙）。 */
  summaryStamps?(): ReadonlyArray<{ stampId: StampId; count: number }>;
  /** `leave` 没收到回应：城市自行返回。 */
  stuck(): void;
}

export interface VisitScene {
  readonly id: string;
  readonly controller: VisitController;
  /** 完整的内饰更新（重复的 `building`、`resync` 或新 stream 的快照）。 */
  replace(inside: Pick<WorldSceneInside, 'rev' | 'detail'>): void;
  patch(msg: BuildingPatchMessage): void;
  /** 先于城市处理的 stream 消息：true = 回应了这里的一个点赞或印章（城市不再显示）。 */
  message(msg: unknown): boolean;
  /** 立即退出（按钮、Esc）：发出 `leave`。 */
  leave(): void;
  /** Esc：关掉打开的卡片；否则退出。总是返回 true（访问场景中 Esc 归它管）。 */
  escape(): boolean;
  destroy(): void;
  /** 调试与截图：打开面板（手机）和某位智能体的卡片。 */
  openPanel(open?: boolean): void;
  selectAgent(id: string | null): void;
  readonly world: ReturnType<typeof createWorld>;
}

export function createVisitScene(o: VisitSceneOptions): VisitScene {
  const canvas = document.createElement('canvas');
  canvas.id = 'visit';
  o.after.after(canvas);
  // 这次访问专用的 store，永不连接：本机办公室不变。
  const store = new OfficeStore({ search: '' });
  const world = createWorld(canvas, store, { visit: true });
  const narrowMq = typeof matchMedia === 'function' ? matchMedia(NARROW_QUERY) : null;
  const narrow = () => !!narrowMq?.matches;
  let panelOpen = !narrow();
  let destroyed = false;
  let leaveTimer: ReturnType<typeof setTimeout> | null = null;
  let raf = 0;
  let theme = '';

  // 首个快照前的灯光：熄灯状态直接以暗色进入
  world.visit.setLight(visitLightOf(o.inside.detail.building));
  const controller = new VisitController(o.inside, {
    push: (snap) => store.pushReplay(snap),
    send: (cmds) => o.send(cmds),
    now: () => Date.now(),
    version: o.version,
    changed: () => render(),
  });
  world.visit.setVisitor({ name: o.me.name, look: o.me.look, parts: o.me.parts });

  // ------------------------------------------------------------------ DOM

  const title = h('strong', { class: 'ui-visit-bar__title' });
  const details = h('span', { class: 'ui-visit-bar__details' });
  const mode = h('span', { class: 'ui-visit-bar__mode', hidden: true });
  const visitors = h('span', { class: 'ui-visit-bar__visitors' });
  const panelBtn = h('button', { class: 'ui-btn ui-visit-bar__panel', type: 'button', attrs: { 'aria-expanded': 'false', 'aria-controls': 'ui-visit-panel' }, on: { click: () => setPanel(!panelOpen) } });
  const leaveBtn = h('button', { class: 'ui-btn ui-btn--primary ui-visit-bar__leave', type: 'button', text: tr('Sair do prédio'), title: tr('Sair do prédio (Esc)'), on: { click: () => leave() } });
  const bar = h(
    'header',
    { class: 'ui-visit-bar', attrs: { 'aria-label': tr('Visita') } },
    h('div', { class: 'ui-visit-bar__text' }, h('div', { class: 'ui-visit-bar__line' }, title, mode), h('div', { class: 'ui-visit-bar__line' }, details, visitors)),
    h('div', { class: 'ui-visit-bar__actions' }, panelBtn, leaveBtn),
  );

  const cardName = h('strong', { class: 'ui-visit-card__name' });
  const cardMeta = h('span', { class: 'ui-visit-card__meta' });
  const cardStatus = h('span', { class: 'ui-visit-card__status' });
  const cardRoom = h('span', { class: 'ui-visit-card__room' });
  const card = h(
    'section',
    { class: 'ui-visit-card', hidden: true, attrs: { 'aria-live': 'polite', 'aria-label': tr('Agente') } },
    h(
      'div',
      { class: 'ui-visit-card__head' },
      cardName,
      h('button', { class: 'ui-visit-card__close', type: 'button', text: '×', title: tr('Fechar'), attrs: { 'aria-label': tr('Fechar') }, on: { click: () => world.select(null) } }),
    ),
    cardMeta,
    h('div', { class: 'ui-visit-card__row' }, cardStatus, cardRoom),
  );
  const emptyNote = h('p', { class: 'ui-visit-panel__empty', hidden: true });
  const roomsEl = h('ul', { class: 'ui-visit-panel__rooms' });
  // 赞和留印章（visit-social.ts），在面板顶部；在我自己的楼宇里隐藏
  const socialBox = h('div', { class: 'ui-visit-panel__social' });
  const panel = h(
    'aside',
    { class: 'ui-visit-panel', attrs: { id: 'ui-visit-panel', 'aria-label': tr('Salas do prédio') } },
    socialBox,
    h('h3', { class: 'ui-visit-panel__title', text: tr('Salas') }),
    card,
    emptyNote,
    roomsEl,
    h('p', { class: 'ui-visit-panel__hint', text: tr('Só o nome, o papel, a ferramenta e o status de cada agente: o resto do escritório não sai do computador do dono.') }),
  );
  // 电梯旁："Sair pelo elevador (E)"（乘电梯离开 (E)），同时也是按钮（手机上没键盘）
  const exitHint = h('button', { class: 'ui-visit-exit', type: 'button', hidden: true, on: { click: () => exitByElevator() } }, h('kbd', { text: 'E' }), tr('Sair pelo elevador'));
  const help = h(
    'div',
    { class: 'ui-visit-help', attrs: { 'aria-hidden': 'true' } },
    h('span', {}, h('kbd', { text: 'WASD' }), ' ', tr('andar')),
    h('span', {}, h('kbd', { text: 'Shift' }), ' ', tr('correr')),
    h('span', {}, h('kbd', { text: tr('clique') }), ' ', tr('ir até lá')),
    h('span', {}, h('kbd', { text: 'E' }), ' ', tr('elevador')),
    h('span', {}, h('kbd', { text: 'Esc' }), ' ', tr('sair')),
  );
  const leaving = h('div', { class: 'ui-visit-leaving', hidden: true, role: 'status', text: tr('Saindo do prédio…') });
  // 门卫处的印章墙，叠在前台墙上方的画板处（每帧跟随相机）
  const boardPins = h('div', { class: 'ui-visit-board__pins' });
  const board = h('div', { class: 'ui-visit-board', hidden: true, role: 'img' }, boardPins);
  const layer = h('div', { class: 'ui-visit' }, board, bar, panel, exitHint, help, leaving);
  o.uiRoot.append(layer);
  // 本机办公室的提示继续显示，在面板旁边
  o.uiRoot.classList.add('is-visit');

  const social = mountVisitSocial(socialBox, {
    building: () => (destroyed ? null : controller.detail.building),
    mine: () => o.mine,
    send: (cmds) => o.send(cmds),
    toast: (text) => o.toast(text),
  });

  let boardSig = '';
  /** 墙上的印章：我今天的（访客）或回顾里的（在我的楼宇）。 */
  function renderBoard(): void {
    const mine = social.stampedToday();
    const entries = o.mine ? (o.summaryStamps?.() ?? []).map((e) => ({ stampId: e.stampId, count: e.count })) : mine ? [{ stampId: mine, mine: true }] : [];
    const sig = JSON.stringify(entries);
    if (sig === boardSig) return;
    boardSig = sig;
    const pins = stampBoard(entries, hash32(controller.id));
    boardPins.replaceChildren(
      ...pins.map((p) =>
        h('span', {
          class: `ui-visit-board__pin${p.mine ? ' is-mine' : ''}`,
          text: p.icon,
          title: stampPinTitle(p),
          attrs: { style: `left:${(p.x * 100).toFixed(1)}%;top:${(p.y * 100).toFixed(1)}%;--rot:${p.rot}deg` },
        }),
      ),
    );
    const label = pins.length ? `${tr('Carimbos da portaria')}: ${pins.map(stampPinTitle).join(', ')}` : tr('Carimbos da portaria: nenhum ainda');
    board.setAttribute('aria-label', label);
    board.title = label;
    board.classList.toggle('is-empty', !pins.length);
  }

  let roomsSig = '';
  function render(): void {
    if (destroyed) return;
    const d = controller.detail;
    const ban = visitBanner(d, o.mine);
    setText(title, ban.title);
    setText(details, ban.details.join(' · '));
    setHidden(mode, !ban.mode);
    setText(mode, ban.mode === 'away' ? `🌙 ${tr('apagado')}` : ban.mode === 'discreet' ? `🙈 ${tr('discreto')}` : '');
    mode.className = `ui-visit-bar__mode${ban.mode ? ` is-${ban.mode}` : ''}`;
    setText(visitors, d.visitors > 0 ? `👀 ${visitorsLabel(d.visitors)}` : '');
    setHidden(leaving, !controller.leaving);
    leaveBtn.disabled = controller.leaving;
    // 主人的灯光和主题（本地主题选择在这里无效）
    world.visit.setLight(controller.light);
    const t = d.building.theme;
    if (t !== theme) {
      theme = t;
      world.setOptions({ ...o.options(), theme: t === 'halloween' || t === 'christmas' ? t : 'none' });
    }
    const p = visitPanel(d);
    setHidden(emptyNote, !p.empty);
    setText(emptyNote, p.empty ?? '');
    const sig = JSON.stringify(p.rooms);
    if (sig !== roomsSig) {
      roomsSig = sig;
      roomsEl.replaceChildren(
        ...p.rooms.map((r) =>
          h(
            'li',
            { class: 'ui-visit-room' },
            h('div', { class: 'ui-visit-room__head' }, h('span', { class: 'ui-visit-room__name', text: r.name }), h('span', { class: 'ui-visit-room__count', text: String(r.agents.length) })),
            r.agents.length
              ? h(
                  'ul',
                  { class: 'ui-visit-room__agents' },
                  ...r.agents.map((a) =>
                    h(
                      'li',
                      {},
                      h(
                        'button',
                        { class: `ui-visit-agent is-${a.status}`, type: 'button', attrs: { 'data-agent': a.id }, on: { click: () => selectAgent(a.id) } },
                        h('span', { class: 'ui-visit-agent__dot', attrs: { 'aria-hidden': 'true' } }),
                        h('span', { class: 'ui-visit-agent__name', text: a.name }),
                        h('span', { class: 'ui-visit-agent__meta', text: `${a.role} · ${a.tool}` }),
                        h('span', { class: 'ui-visit-agent__status', text: a.statusText }),
                      ),
                    ),
                  ),
                )
              : null,
          ),
        ),
      );
    }
    renderCard();
    setText(panelBtn, `${tr('Salas')} (${d.floors.length})`);
    renderBoard();
    panelBtn.setAttribute('aria-expanded', String(panelOpen));
    layer.classList.toggle('has-panel', panelOpen);
    insets();
  }

  function renderCard(): void {
    const sel = world.getSelection();
    const a = sel?.type === 'agent' ? findAgent(controller.detail, sel.id) : null;
    setHidden(card, !a);
    if (!a) return;
    setText(cardName, a.name);
    setText(cardMeta, `${a.role} · ${a.tool}`);
    setText(cardStatus, a.statusText);
    cardStatus.className = `ui-visit-card__status is-${a.status}`;
    setText(cardRoom, a.room);
    for (const b of roomsEl.querySelectorAll<HTMLElement>('.ui-visit-agent')) b.classList.toggle('is-selected', b.dataset.agent === a.id);
  }

  function selectAgent(id: string | null): void {
    if (!id) return world.select(null);
    world.select({ type: 'agent', id }, { focus: true });
  }

  function setPanel(open: boolean): void {
    panelOpen = open;
    render();
  }

  /** 世界的空闲区域：横幅下方、面板旁边（手机上在上方）。 */
  function insets(): void {
    layer.style.setProperty('--ui-visit-top', `${Math.round(o.topInset() + 8)}px`);
    const top = bar.getBoundingClientRect().bottom || o.topInset() + 56;
    const pr = panel.getBoundingClientRect();
    world.setViewInsets?.({
      top: top + 4,
      right: panelOpen && !narrow() ? Math.max(0, window.innerWidth - pr.left) : 0,
      bottom: panelOpen && narrow() ? Math.max(0, window.innerHeight - pr.top) : 0,
      left: 0,
    });
  }

  const offSelect = world.onSelect(() => renderCard());

  // ------------------------------------------------------------------ 键盘与电梯

  const keys = new Set<string>();
  let shift = false;
  const pushIntent = () => world.visit.setIntent(controller.leaving ? { dx: 0, dy: 0, run: false } : intentFrom(keys, shift));
  const isTyping = (t: EventTarget | null) => {
    const el = t as HTMLElement | null;
    return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName ?? ''));
  };
  const onKey = (e: KeyboardEvent, down: boolean) => {
    if (e.key === 'Shift') shift = down;
    else if (typeof e.getModifierState === 'function') shift = e.getModifierState('Shift');
    const k = moveKeyOf(e);
    if (!down) {
      if (k) keys.delete(k);
      pushIntent();
      return;
    }
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target) || modalOpen(e.target as HTMLElement | null)) return;
    if (k) {
      e.preventDefault();
      keys.add(k);
      pushIntent();
      return;
    }
    if (e.key === 'e' || e.key === 'E' || (e.key === 'Enter' && !(e.target as HTMLElement | null)?.closest?.('button, a'))) {
      e.preventDefault();
      exitByElevator();
    } else if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      world.zoomBy(1.25);
    } else if (e.key === '-' || e.key === '_') {
      e.preventDefault();
      world.zoomBy(1 / 1.25);
    } else if (e.key === '0') {
      e.preventDefault();
      world.overview();
    }
  };
  const onDown = (e: KeyboardEvent) => onKey(e, true);
  const onUp = (e: KeyboardEvent) => onKey(e, false);
  const clearKeys = () => {
    keys.clear();
    shift = false;
    pushIntent();
  };
  addEventListener('keydown', onDown);
  addEventListener('keyup', onUp);
  addEventListener('blur', clearKeys);
  const onResize = () => insets();
  addEventListener('resize', onResize);
  narrowMq?.addEventListener('change', onResize);

  /** 在电梯里：访客进入并消失；门关上时发出 `leave`。 */
  function exitByElevator(): void {
    if (controller.leaving) return;
    if (!world.visit.atExit()) return;
    if (world.visit.exit(() => leave())) {
      keys.clear();
      pushIntent();
    }
  }

  function leave(): void {
    if (!controller.leave()) return;
    keys.clear();
    pushIntent();
    leaveTimer = setTimeout(() => {
      leaveTimer = null;
      if (!destroyed) o.stuck();
    }, LEAVE_TIMEOUT_MS);
  }

  // "Sair pelo elevador (E)"（乘电梯离开 (E)）的提示跟随访客
  const tick = () => {
    raf = requestAnimationFrame(tick);
    const show = !controller.leaving && world.visit.atExit();
    const at = show ? world.visit.visitorScreen() : null;
    setHidden(exitHint, !at);
    // 印章墙：只在前台出现在屏幕上且足够大时显示
    const r = world.visit.boardScreen();
    const fits = !!r && r.h >= 18;
    setHidden(board, !fits);
    if (r && fits) {
      board.style.transform = `translate(${Math.round(r.x)}px, ${Math.round(r.y)}px)`;
      board.style.width = `${Math.round(r.w)}px`;
      board.style.height = `${Math.round(r.h)}px`;
      board.style.setProperty('--pin', `${Math.max(8, Math.round(r.h * 0.3))}px`);
    }
    if (at) {
      // 在头顶上方，不超出屏幕
      const w = exitHint.offsetWidth || 150;
      const x = Math.max(8, Math.min(window.innerWidth - w - 8, at.x - w / 2));
      exitHint.style.transform = `translate(${Math.round(x)}px, ${Math.round(at.y - 34)}px)`;
    }
  };
  raf = requestAnimationFrame(tick);
  render();
  requestAnimationFrame(() => insets());

  return {
    id: controller.id,
    controller,
    world,
    replace(inside) {
      controller.replace(inside);
      social.sync();
    },
    patch(msg) {
      controller.patch(msg);
      // 乐观点赞只有在楼宇（likes、likedByMe）随补丁到来时才重建
      if (msg.building) social.sync();
    },
    message(msg) {
      if (destroyed) return false;
      const handled = social.message(msg);
      renderBoard();
      return handled;
    },
    leave,
    escape() {
      if (world.getSelection()) {
        world.select(null);
        return true;
      }
      if (narrow() && panelOpen) {
        setPanel(false);
        return true;
      }
      leave();
      return true;
    },
    openPanel(open = true) {
      setPanel(open);
    },
    selectAgent,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (leaveTimer) clearTimeout(leaveTimer);
      cancelAnimationFrame(raf);
      offSelect();
      social.destroy();
      removeEventListener('keydown', onDown);
      removeEventListener('keyup', onUp);
      removeEventListener('blur', clearKeys);
      removeEventListener('resize', onResize);
      narrowMq?.removeEventListener('change', onResize);
      world.destroy();
      canvas.remove();
      layer.remove();
      o.uiRoot.classList.remove('is-visit');
      // 世界之后：清理之后不会再有访问钱包的写入
      clearWorldWallets(browserStorage());
    },
  };
}


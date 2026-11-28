// 他人楼宇内（阶段 5）的轻量社交，由 Visita 场景接入（world/visit/index.ts）：
//   const social = mountVisitSocial(painel, { building, mine, send, toast });
//   每收到一条 stream 消息：if (social.message(msg)) return;   // like.update 以及 like 和印章的提示
//   楼宇更新时（`building` 或补丁里的 `building`）：social.sync()；离开时：social.destroy();
// - Like 按钮（❤️ 赞 / 💔 取消赞，带总数）：从楼宇内部发出时服务器不接受门外距离限制。
// - "留个印章"：门卫处的 8 枚印章（只有 id），每栋楼每天一枚（UTC 日，与服务器一致）。今天
//   盖下的记录留在本浏览器（localStorage），供按钮和前台印章墙使用；服务器只保存
//   每枚印章每天的计数，绝不记录谁盖的。
// - 前台印章墙由 Visita 场景绘制：`stampBoard` 给出模型（每枚印章在墙上的位置、
//   倾斜角和图标），纯函数且确定；主人查看自己的楼宇时可以把"你不在的时候"
//   的印章交给智能体在前台"发现"。
import { tr } from '../../../shared/i18n';
import type { WorldSceneCommand } from '../../../shared/world/api';
import type { StampId, WorldBuildingPublic } from '../../../shared/world/protocol';
import { STAMPS, STAMP_IDS, stampIcon, stampLabel } from '../../../shared/world/social-labels';
import { h, setHidden } from '../ui/dom';
import { RateGate } from './city/greetings';
import { browserStorage } from './social/wallet';
import './visit-social.css';

/** 命令之后马上收到的世界提示就是对该命令的回应。 */
const PENDING_MS = 4_000;

/** 某一时刻的 UTC 日期（"2026-10-15"）：印章按每栋楼每个 UTC 日一枚。 */
export function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** 本浏览器今天在某栋楼的印章键。 */
export function stampKey(buildingId: string): string {
  return `officecrew:world-stamp:${buildingId}`;
}

/** 本浏览器今天在该楼盖的印章（或 null），从已保存的数据读取。 */
export function stampedToday(raw: string | null, day: string): StampId | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { day?: unknown; stampId?: unknown };
    return v.day === day && (STAMP_IDS as readonly unknown[]).includes(v.stampId) ? (v.stampId as StampId) : null;
  } catch {
    return null;
  }
}

/**
 * 回应印章的提示：`stamped` = 成功（服务器确认；盖章时 toast 已弹出），
 * `already_done` = 今天已经盖过；其他任何情况（距离远、楼宇已退出、达到上限）= 没盖上。
 */
export function stampReply(text: string): 'ok' | 'already' | 'failed' {
  return text === 'stamped' ? 'ok' : text === 'already_done' ? 'already' : 'failed';
}

/** 印章墙上的一枚印章：位置（墙面的 0..1）、倾斜角（度）、图标和标签。 */
export interface StampPin {
  stampId: StampId;
  icon: string;
  label: string;
  count: number;
  /** 本浏览器的印章（高亮）。 */
  mine: boolean;
  x: number;
  y: number;
  rot: number;
}

/**
 * 前台印章墙（纯模型）：最多 `max` 枚印章排成 4 列网格，每枚有由种子固定的
 * 抖动和倾斜角（每次绘制都是同一面墙），我的排在最前。
 */
export function stampBoard(entries: ReadonlyArray<{ stampId: StampId; count?: number; mine?: boolean }>, seed = 0, max = 8): StampPin[] {
  const sorted = [...entries].filter((e) => (STAMP_IDS as readonly string[]).includes(e.stampId)).sort((a, b) => Number(!!b.mine) - Number(!!a.mine) || (b.count ?? 1) - (a.count ?? 1));
  const cols = 4;
  const rows = Math.max(1, Math.ceil(Math.min(max, sorted.length) / cols));
  let r = (seed ^ 0x9e3779b9) >>> 0;
  const rnd = () => {
    r = (Math.imul(r ^ (r >>> 15), 2246822507) + 0x6d2b79f5) >>> 0;
    return ((r ^ (r >>> 13)) >>> 0) / 4294967296;
  };
  return sorted.slice(0, max).map((e, i) => {
    const c = i % cols;
    const row = Math.floor(i / cols);
    return {
      stampId: e.stampId,
      icon: stampIcon(e.stampId),
      label: stampLabel(e.stampId),
      count: Math.max(1, e.count ?? 1),
      mine: !!e.mine,
      x: (c + 0.5 + (rnd() - 0.5) * 0.35) / cols,
      y: (row + 0.5 + (rnd() - 0.5) * 0.3) / rows,
      rot: Math.round((rnd() - 0.5) * 24),
    };
  });
}

// ====================================================================== DOM

export interface VisitSocialApi {
  /** 被访问的楼宇（内部的 `building`），不在楼宇内时为 null。 */
  building(): WorldBuildingPublic | null;
  /** 是我自己的楼宇（主人查看别人眼中的样子）：没有点赞也没有印章。 */
  mine(): boolean;
  /** 通过场景 stream 发送命令（like、unlike、stamp）。 */
  send(cmds: WorldSceneCommand[]): void;
  /** 场景的快速提示。 */
  toast(text: string): void;
  now?(): number;
}

export interface VisitSocialHandle {
  readonly el: HTMLElement;
  /** 一条世界消息：楼宇的 `like.update` 以及回应点赞或印章的提示。true = 已处理。 */
  message(msg: unknown): boolean;
  /** 另一栋楼（或同一栋已更新）：重建按钮。 */
  sync(): void;
  /** 本浏览器今天在这栋楼盖的印章（前台印章墙）。 */
  stampedToday(): StampId | null;
  destroy(): void;
}

/** 在 `container`（Visita 场景面板）中挂载 Like 和"留个印章"。 */
export function mountVisitSocial(container: HTMLElement, api: VisitSocialApi): VisitSocialHandle {
  const now = () => api.now?.() ?? Date.now();
  // localStorage（不依赖 ui/prefs.ts：Visita 场景不导入任何办公室界面代码）
  const store = browserStorage();
  let likes = 0;
  let liked = false;
  let id = '';
  let pending: { kind: 'like' | 'stamp'; at: number; stampId?: StampId } | null = null;
  // 略低于服务器的每分钟 10 次（命令批量发出，可能同时到达得更多）
  const likeGate = new RateGate(9, 400);

  const likeBtn = h('button', { class: 'ui-visit-social__like', type: 'button', on: { click: () => toggleLike() } });
  const stampBtn = h('button', { class: 'ui-visit-social__stamp', type: 'button', attrs: { 'aria-expanded': 'false' }, on: { click: () => togglePicker() } });
  const picker = h(
    'div',
    { class: 'ui-visit-social__picker', role: 'group', hidden: true, attrs: { 'aria-label': tr('Escolha um carimbo para a portaria') } },
    h('p', { class: 'ui-visit-social__hint', text: tr('Um carimbo por prédio por dia. O dono vê quantos de cada recebeu, nunca quem deixou.') }),
    h(
      'div',
      { class: 'ui-visit-social__grid' },
      ...STAMP_IDS.map((s) =>
        h(
          'button',
          { class: 'ui-visit-social__choice', type: 'button', title: stampLabel(s), attrs: { 'data-stamp': s }, on: { click: () => stamp(s) } },
          h('span', { class: 'ui-visit-social__choice-icon', text: STAMPS[s].icon, attrs: { 'aria-hidden': 'true' } }),
          h('span', { text: stampLabel(s) }),
        ),
      ),
    ),
  );
  const el = h('div', { class: 'ui-visit-social' }, h('div', { class: 'ui-visit-social__row' }, likeBtn, stampBtn), picker);
  container.append(el);

  const today = (): StampId | null => (id ? stampedToday(readStamp(id), utcDay(now())) : null);
  function readStamp(bid: string): string | null {
    try {
      return store?.getItem(stampKey(bid)) ?? null;
    } catch {
      return null;
    }
  }
  function writeStamp(bid: string, s: StampId | null): void {
    try {
      if (s) store?.setItem(stampKey(bid), JSON.stringify({ day: utcDay(now()), stampId: s }));
      else store?.removeItem?.(stampKey(bid));
    } catch {
      // 没有 localStorage：只在关闭页面前有效
    }
  }

  function paint(): void {
    const b = api.building();
    const mine = api.mine();
    setHidden(el, !b || mine);
    if (!b) return;
    likeBtn.replaceChildren(h('span', { text: liked ? '💔' : '❤️', attrs: { 'aria-hidden': 'true' } }), ` ${liked ? tr('Descurtir') : tr('Curtir')}`, h('b', { class: 'ui-visit-social__count', text: String(likes) }));
    likeBtn.classList.toggle('is-liked', liked);
    likeBtn.title = liked ? tr('Desfazer o like no prédio de {0}', [b.owner.name]) : tr('Curtir o prédio de {0}', [b.owner.name]);
    const s = today();
    stampBtn.disabled = !!s;
    stampBtn.replaceChildren(h('span', { text: s ? stampIcon(s) : '📮', attrs: { 'aria-hidden': 'true' } }), ` ${s ? tr('Carimbo de hoje: {0}', [stampLabel(s)]) : tr('Deixar um carimbo')}`);
    if (s) closePicker();
  }

  function sync(): void {
    const b = api.building();
    if (b && b.id !== id) {
      id = b.id;
      closePicker();
    }
    if (b) {
      likes = b.likes;
      liked = b.likedByMe === true;
    }
    paint();
  }

  function toggleLike(): void {
    const b = api.building();
    if (!b || api.mine()) return;
    if (!likeGate.take(now())) {
      api.toast(tr('Devagar com os likes: espere um pouquinho.'));
      return;
    }
    const on = !liked;
    api.send([{ t: on ? 'like' : 'unlike', buildingId: b.id }]);
    pending = { kind: 'like', at: now() };
    // 乐观更新：由 like.update 确认（或纠正）
    liked = on;
    likes = Math.max(0, likes + (on ? 1 : -1));
    likeBtn.classList.remove('is-pop');
    void likeBtn.offsetWidth;
    if (on) likeBtn.classList.add('is-pop');
    paint();
  }

  function closePicker(): void {
    setHidden(picker, true);
    stampBtn.setAttribute('aria-expanded', 'false');
  }

  function togglePicker(): void {
    if (today()) return;
    const open = picker.hidden;
    setHidden(picker, !open);
    stampBtn.setAttribute('aria-expanded', String(open));
  }

  function stamp(s: StampId): void {
    const b = api.building();
    if (!b || api.mine() || today()) return;
    api.send([{ t: 'stamp', buildingId: b.id, stampId: s }]);
    pending = { kind: 'stamp', at: now(), stampId: s };
    writeStamp(b.id, s);
    api.toast(`${stampIcon(s)} ${tr('Carimbo deixado na portaria: {0}', [stampLabel(s)])}`);
    paint();
  }

  function message(msg: unknown): boolean {
    if (!msg || typeof msg !== 'object') return false;
    const m = msg as Record<string, unknown>;
    if (m.t === 'like.update' && m.buildingId === id && typeof m.likes === 'number') {
      likes = m.likes;
      liked = m.likedByMe === true;
      if (pending?.kind === 'like') pending = null;
      paint();
      return false;
    }
    if (m.t !== 'notice' || typeof m.text !== 'string' || !pending || now() - pending.at > PENDING_MS) return false;
    const p = pending;
    pending = null;
    if (p.kind === 'stamp') {
      const reply = stampReply(m.text);
      if (reply === 'ok') return true;
      if (reply === 'already') {
        api.toast(tr('Você já deixou um carimbo aqui hoje.'));
        return true;
      }
      // 没成功（距离远、楼宇已退出）：印章没盖上
      writeStamp(id, null);
      paint();
      api.toast(m.text === 'too_far' ? tr('Entre no prédio ou chegue mais perto da porta para carimbar.') : tr('O carimbo não foi deixado. Tente de novo.'));
      return true;
    }
    if (m.text === 'daily_limit') api.toast(tr('Você já deu os 50 likes de hoje. Amanhã tem mais!'));
    else if (m.text === 'rate_limited') api.toast(tr('Devagar com os likes: espere um pouquinho.'));
    else return false;
    // 点赞没成功：恢复原状
    liked = !liked;
    likes = Math.max(0, likes + (liked ? 1 : -1));
    paint();
    return true;
  }

  sync();
  return {
    el,
    message,
    sync,
    stampedToday: today,
    destroy: () => el.remove(),
  };
}

/** 印章的短文本，用于印章墙（屏幕阅读器和提示）。 */
export function stampPinTitle(p: StampPin): string {
  return p.count > 1 ? `${p.label} ×${p.count}` : p.label;
}

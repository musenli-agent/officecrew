// 浏览器中的“世界”场景（阶段 3）：城市 stream（GET /api/world/stream，SSE）和玩家命令
//（POST /api/world/cmd），外加供演示模式（?mock=1&world=approved&scene=city）和
// 测试使用的 FakeWorldStream。场景只使用 `createWorldStream({mock})`：
//
//   const ws = createWorldStream({ mock: store.mock });
//   const off = ws.on((ev) => { ... });   // 'snapshot'（替换整个状态）、'message'（按顺序应用）、'status'
//   ws.send([{ t: 'move', x, y, dir, moving }]);  // 队列：每 200 ms 一批，每批只保留最后一次 move
//   ws.close();                                    // 关闭 SSE（若是最后一个，本地服务器发送 `view.off`）
//
// 本地服务器已经校验过 patch 的 `rev` 并丢弃了不属于该场景的内容：浏览器按到达顺序
// 应用每个 `message`（场景使用 client/src/world/city/state.ts，从快照开始）。世界服务器绝不
// 在此处被调用，token 也绝不会到达页面。
//
// 假城市（只有虚构数据，没有办公室的任何内容）：螺旋最前几个地块上的 20 栋楼，我的楼在 (3,1)
// 地块，门在南侧人行道（我出生的地方，与服务器一致），5 个人绕街区转圈，一人
// 坐在广场长椅上，每 3 s 有一栋楼变化，60 s 不移动后为 `afk`；`?perf=N` 填充 N 个地块。
// 拜访（阶段 4）：在门口（最多 3 个 tile 内，与服务器一致；我的楼则不限距离）按 `enter` 会返回
// 示例内部（shared/world/visit-sample.ts：依据楼的状态为活跃、昏暗或熄灯），每 3 s 一个
// `building.patch`（agent 更换状态）以及访客计数；关闭拜访时为 `closed`；太远时为
// `too_far`。在里面时，街上的一切都不下发；`leave` 返回门口的位置和各区域。
// 轻度社交（阶段 5），遵循服务器的规则：like 最多在门口 4 步内（绝不在我的楼），盖章和敲门最多
// 2 步（like 和盖章也可以在楼内进行），每栋楼每天一枚章（带 `stamped`，与 `blocked_ok` 和
// 屏蔽/举报的 `reported` 类似），机器人互相打招呼（并回应向它们打招呼的人），屏蔽会把
// 该人从街上移除，“前往 HB-XXXX”和随机楼，城市目标 80%，以及 `celebrate()`（`?fireworks=1`
// 的测试按钮）触发的烟花。
import type { WorldSceneCommand, WorldSceneMe, WorldSceneMessage, WorldSceneSnapshot } from '../../../shared/world/api';
import { WORLD_SCENE_LIMITS, WORLD_SCENE_MESSAGES } from '../../../shared/world/api';
import { flattenAppearance } from '../../../shared/world/appearance-flat';
import { mulberry32 } from '../../../shared/hash';
import {
  BLOCK_TILES,
  FOUNTAIN,
  PLAZA,
  blockAt,
  blockOf,
  blockOrigin,
  chunkId,
  chunkOf,
  isWalkable,
  lotDoor,
  lotSpiral,
  spawnPoint,
  type CityPoint,
} from '../../../shared/world/city';
import type {
  CityGoal,
  Direction,
  GreetingId,
  WorldBuildingDetail,
  IntroId,
  TokenBand,
  TraitId,
  WorldBuildingPublic,
  WorldPlayerPublic,
  WorldPosition,
  WorldTheme,
} from '../../../shared/world/protocol';
import { GREETING_IDS } from '../../../shared/world/protocol';
import { reduceSceneBatch } from '../../../shared/world/scene';
import { sampleBuildingDetail } from '../../../shared/world/visit-sample';
import { reconnectDelay, type EventSourceLike } from './store';
import { FAKE_SUMMARY } from './world';

export type { WorldSceneCommand, WorldSceneMessage, WorldSceneSnapshot } from '../../../shared/world/api';

/** connecting：正在打开（或浏览器在重试）；open：已收到快照；retrying：等待重新打开。 */
export type WorldStreamStatus = 'connecting' | 'open' | 'retrying' | 'closed';

export type WorldStreamEvent =
  | { type: 'snapshot'; snapshot: WorldSceneSnapshot }
  | { type: 'message'; msg: WorldSceneMessage }
  | { type: 'status'; status: WorldStreamStatus }
  /** 被本地服务器拒绝的一批命令（`no_stream`、`not_connected`、`invalid`……）。 */
  | { type: 'error'; code: string };

export interface WorldStream {
  on(listener: (ev: WorldStreamEvent) => void): () => void;
  send(cmds: WorldSceneCommand[]): void;
  close(): void;
}

/** 每 200 ms 一批（本地服务器每个 stream 每秒接受 5 批）。 */
export const CMD_BATCH_MS = 200;
/** stream 未打开期间排队的命令（不含最后一次 move）。 */
const QUEUE_MAX = WORLD_SCENE_LIMITS.cmdsPerBatch - 1;
/** EventSource.CLOSED（测试所用的 Node 环境中没有 EventSource）。 */
const ES_CLOSED = 2;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** 把新命令加入队列：最后一次 move 替换之前的；其余最多到上限（最旧的先出）。 */
export function enqueueCommands(queue: readonly WorldSceneCommand[], cmds: readonly WorldSceneCommand[]): WorldSceneCommand[] {
  const all = reduceSceneBatch([...queue, ...cmds]);
  const others: WorldSceneCommand[] = all.filter((c) => c.t !== 'move');
  const kept = new Set<WorldSceneCommand>(others.slice(Math.max(0, others.length - QUEUE_MAX)));
  return all.filter((c) => c.t === 'move' || kept.has(c));
}

class Listeners {
  private readonly set = new Set<(ev: WorldStreamEvent) => void>();
  add(cb: (ev: WorldStreamEvent) => void): () => void {
    this.set.add(cb);
    return () => void this.set.delete(cb);
  }
  emit(ev: WorldStreamEvent): void {
    for (const cb of [...this.set]) {
      try {
        cb(ev);
      } catch (err) {
        console.error('[world-stream]', err);
      }
    }
  }
  clear(): void {
    this.set.clear();
  }
}

// ------------------------------------------------------------------------------------------------ 真实实现

export interface HttpWorldStreamOptions {
  eventSource?: (url: string) => EventSourceLike;
  fetch?: typeof fetch;
  setTimeout?: (cb: () => void, ms: number) => unknown;
  clearTimeout?: (t: unknown) => void;
  now?: () => number;
  base?: string;
}

export class HttpWorldStream implements WorldStream {
  private readonly listeners = new Listeners();
  private readonly open: (url: string) => EventSourceLike;
  private readonly fetchImpl: typeof fetch;
  private readonly setT: (cb: () => void, ms: number) => unknown;
  private readonly clearT: (t: unknown) => void;
  private readonly now: () => number;
  private readonly base: string;
  private es: EventSourceLike | null = null;
  private stream: string | null = null;
  private queue: WorldSceneCommand[] = [];
  private flushTimer: unknown = null;
  private retryTimer: unknown = null;
  private inflight = false;
  private lastPostAt = -Infinity;
  /** 本地服务器要求的等待时间（429）。 */
  private holdUntil = 0;
  private attempts = 0;
  private closed = false;
  private status: WorldStreamStatus = 'connecting';

  constructor(o: HttpWorldStreamOptions = {}) {
    this.open = o.eventSource ?? ((url) => new EventSource(url));
    this.fetchImpl = o.fetch ?? ((input, init) => fetch(input, init));
    this.setT = o.setTimeout ?? ((cb, ms) => setTimeout(cb, ms));
    this.clearT = o.clearTimeout ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
    this.now = o.now ?? Date.now;
    this.base = o.base ?? '/api/world';
    this.connect();
  }

  on(listener: (ev: WorldStreamEvent) => void): () => void {
    return this.listeners.add(listener);
  }

  send(cmds: WorldSceneCommand[]): void {
    if (this.closed || !cmds.length) return;
    this.queue = enqueueCommands(this.queue, cmds);
    this.schedule();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.es?.close();
    this.es = null;
    if (this.flushTimer) this.clearT(this.flushTimer);
    if (this.retryTimer) this.clearT(this.retryTimer);
    this.flushTimer = this.retryTimer = null;
    this.queue = [];
    this.setStatus('closed');
    this.listeners.clear();
  }

  private setStatus(s: WorldStreamStatus): void {
    if (this.status === s) return;
    this.status = s;
    this.listeners.emit({ type: 'status', status: s });
  }

  private connect(): void {
    if (this.closed) return;
    this.stream = null;
    let es: EventSourceLike;
    try {
      es = this.open(`${this.base}/stream`);
    } catch {
      return this.retry();
    }
    this.es = es;
    const current = () => this.es === es && !this.closed;
    es.addEventListener('world.snapshot', (ev) => {
      if (!current()) return;
      const snap = parse(ev);
      if (!isObj(snap) || typeof snap.stream !== 'string' || !Array.isArray(snap.chunks) || !Array.isArray(snap.players)) return;
      this.stream = snap.stream;
      this.attempts = 0;
      this.setStatus('open');
      this.listeners.emit({ type: 'snapshot', snapshot: snap as unknown as WorldSceneSnapshot });
      this.schedule();
    });
    es.addEventListener('world', (ev) => {
      if (!current()) return;
      const msg = parse(ev);
      if (!isObj(msg) || !(WORLD_SCENE_MESSAGES as readonly unknown[]).includes(msg.t)) return;
      this.listeners.emit({ type: 'message', msg: msg as unknown as WorldSceneMessage });
    });
    es.addEventListener('error', () => {
      if (!current()) return;
      // CONNECTING：浏览器会自己重试（服务器会发送带新 stream id 的新快照）。
      // CLOSED：已放弃（429、403、409……）：重连由此处负责，等待时间递增。
      this.stream = null;
      if (es.readyState === ES_CLOSED) {
        es.close();
        this.es = null;
        this.retry();
      } else {
        this.setStatus('connecting');
      }
    });
  }

  private retry(): void {
    if (this.closed || this.retryTimer) return;
    this.setStatus('retrying');
    const delay = reconnectDelay(this.attempts++);
    this.retryTimer = this.setT(() => {
      this.retryTimer = null;
      this.setStatus('connecting');
      this.connect();
    }, delay);
  }

  /** 每 CMD_BATCH_MS 发送一批，一次一批，且只在 stream 打开时。 */
  private schedule(): void {
    if (this.closed || this.flushTimer || this.inflight || !this.queue.length || !this.stream) return;
    const wait = Math.max(0, this.lastPostAt + CMD_BATCH_MS - this.now(), this.holdUntil - this.now());
    this.flushTimer = this.setT(() => {
      this.flushTimer = null;
      void this.flush();
    }, wait);
  }

  private async flush(): Promise<void> {
    const stream = this.stream;
    if (this.closed || !stream || !this.queue.length) return;
    const cmds = this.queue;
    this.queue = [];
    this.inflight = true;
    this.lastPostAt = this.now();
    let status = 0;
    let code = 'offline';
    let retryAfter = 1;
    try {
      const res = await this.fetchImpl(`${this.base}/cmd`, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stream, cmds }),
      });
      status = res.status;
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: { code?: unknown; retryAfter?: unknown } } | null;
        if (typeof body?.error?.code === 'string') code = body.error.code;
        if (typeof body?.error?.retryAfter === 'number') retryAfter = body.error.retryAfter;
      }
    } catch {
      status = 0;
    }
    this.inflight = false;
    if (this.closed) return;
    if (status === 429 && code === 'rate_limited') {
      // 放回队列（若有更新的 move 则它更有效）并等待服务器要求的时间。
      this.queue = enqueueCommands(cmds, this.queue);
      this.holdUntil = this.now() + retryAfter * 1000;
    } else if (status < 200 || status >= 300) {
      this.listeners.emit({ type: 'error', code });
    }
    this.schedule();
  }
}

function parse(ev: Event): unknown {
  try {
    return JSON.parse(String((ev as MessageEvent).data));
  } catch {
    return undefined;
  }
}

// ------------------------------------------------------------------------------------------------ 假实现

/** 假城市（演示模式、截图和测试）：同样的事件，但没有服务器。一切由给定时钟驱动。 */
export interface FakeWorldStreamOptions {
  now?: () => number;
  /** 自行行走（每 200 ms 一步）并在下一个 microtask 交付快照。默认：true。 */
  autoplay?: boolean;
  /** 螺旋最前几个地块中有多少栋楼（默认 20；`?perf=N` 用数百栋来测；上限 2000）。 */
  buildings?: number;
  /**
      * 同一页面相邻两次 stream 之间的最后位置（就像服务器在 `view.off` 或断开时按账号保存的）：
      * 关闭城市再回来的人会在原处出生。没有它时，在本楼门口出生。
      */
  memory?: FakeStreamMemory;
}

/** 假实现在同一页面的 stream 之间记住的内容（`FakeWorldStreamOptions.memory`）。 */
export interface FakeStreamMemory {
  pos?: WorldPosition;
}

const DISTRICT = 'centro';
/** 若这么久没有 `move`，假实现发送 `afk`（与服务器一致）。 */
const FAKE_AFK_MS = 60_000;
/** 服务器允许 `enter` 的最大门口距离（2 个 tile + 1 的余量）。 */
const FAKE_ENTER_MAX = 3;
/**
  * 示例内部的 agent 轮换的状态，每 3 s 一个 patch（按 patch 序号，每 4 个一循环；
  * 第 4 个只改访客）：示例中的那个、Beatriz 回应、Thiago 和 Larissa 回到工作。
  */
const FAKE_STATUS_CYCLE: ReadonlyArray<Readonly<Record<string, WorldBuildingDetail['floors'][number]['agents'][number]['status']>>> = [
  {},
  { Beatriz: 'waiting', Larissa: 'idle', Thiago: 'shell' },
  { Beatriz: 'working', Larissa: 'idle', Thiago: 'shell' },
  { Beatriz: 'working', Larissa: 'working', Thiago: 'working' },
];

/** 假城市中的我：FakeWorldApi（net/world.ts）里示例账号的角色，即“设置”中的那个。 */
export const FAKE_ME: WorldSceneMe = {
  id: 'p_voce',
  name: 'Pixel Dev',
  look: 'f',
  parts: {
    skin: '#d69f78', hair: '#2b2530', hairStyle: 'bob', eyes: '#2f5f9e', top: '#4a86d8', topAccent: '#f4f4f0',
    topStyle: 'hoodie', bottom: '#2c2c35', bottomStyle: 'pants', shoes: '#ececec', accessory: 'glasses',
    accessoryColor: '#2b2b33', facialHair: 'none',
  },
  traits: ['cafeina', 'games'],
  intro: 'night_owl',
  country: 'BR',
  buildingId: 'p_voce',
};
/** 我的楼是螺旋中的第 4 个地块：(3,1)，门在街区南侧人行道 (1,0)。 */
const MY_LOT_INDEX = 3;
/** 我的楼在假城市中的编号（与 FakeWorldApi 相同）。 */
export const FAKE_MY_CODE = 'HB-4F2K';
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';

/** 假城市每个地块的稳定虚构编号（"HB-" + 4 位不易混淆的字母）。 */
export function fakeBuildingCode(i: number): string {
  let v = (Math.imul(i + 7, 2654435761) >>> 0) % CODE_ALPHABET.length ** 4;
  let out = '';
  for (let k = 0; k < 4; k++) {
    out = CODE_ALPHABET[v % CODE_ALPHABET.length] + out;
    v = Math.floor(v / CODE_ALPHABET.length);
  }
  const code = `HB-${out}`;
  return code === FAKE_MY_CODE ? 'HB-7777' : code;
}

/** 把用户输入的编号转为规范格式（或 null），与世界服务器的做法一致。 */
function normalizeCode(raw: string): string | null {
  const s = raw.trim().toUpperCase().replace(/[\s_]+/g, '');
  const body = s.startsWith('HB-') ? s.slice(3) : s.startsWith('HB') && s.length === 6 ? s.slice(2) : s;
  return /^[2-9A-HJKMNP-TV-Z]{4}$/.test(body) ? `HB-${body}` : null;
}

/** 与问候相配的回应（机器人会回复）。 */
const REPLY: Readonly<Record<GreetingId, GreetingId>> = {
  hello: 'nice_to_meet', wave: 'hello', nice_building: 'thanks', congrats: 'thanks', clap: 'thanks', good_luck: 'thanks',
  coffee: 'coffee', bye: 'bye', thanks: 'clap', nice_to_meet: 'wave',
};

/** 虚构的房主（编造的玩家名）。 */
const OWNERS: ReadonlyArray<readonly [string, string | undefined]> = [
  ['Ana Pixel', 'BR'], ['Bruno Byte', 'PT'], ['Camille Code', 'FR'], ['Diego Deploy', 'MX'], ['Emma Stack', 'US'],
  ['Felipe Fork', 'AR'], ['Gabi Git', 'BR'], ['Hiro Hash', 'JP'], ['Inês Infra', 'ES'], ['Jonas Json', 'DE'],
  ['Kai Kernel', 'CA'], ['Lia Lambda', 'IT'], ['Marco Merge', 'CL'], ['Nina Node', 'CO'], ['Oscar Ops', 'GB'],
  ['Priya Patch', 'IN'], ['Quim Query', undefined], ['Rosa Regex', 'BR'], ['Sami Shell', 'KR'], ['Téo Test', 'PT'],
];
const FLOORS = [2, 6, 13, 4, 9, 3, 16, 5, 0, 11, 4, 7, 2, 20, 8, 3, 12, 1, 6, 10] as const;
const THEMES: readonly WorldTheme[] = ['none', 'halloween', 'none', 'christmas', 'none', 'halloween'];
const TRAITS: readonly (readonly TraitId[])[] = [['games', 'piadas'], ['leitura', 'calma'], ['competicao', 'esporte', 'cafeina'], ['series', 'fofoca'], ['esporte', 'cafeina'], ['timidez', 'leitura']];
const INTROS: readonly IntroId[] = ['coffee', 'tabs', 'pixel_art', 'cats', 'ship_fast', 'music'];

/**
  * 绕圈的 5 个人（绕行的街区、方向、速度（tile/s）以及起点）以及各自拥有的
  * 楼（螺旋中的索引；玩家 id 即楼的 id）。第 6 个坐在广场长椅上。
  */
const WALKERS: ReadonlyArray<{ name: string; look: 'f' | 'm'; block: CityPoint; cw: boolean; speed: number; phase: number; owns?: number }> = [
  { name: 'Luna Loop', look: 'f', block: { x: 1, y: 0 }, cw: true, speed: 3.0, phase: 12, owns: 1 },
  { name: 'Max Merge', look: 'm', block: { x: 1, y: 0 }, cw: false, speed: 3.2, phase: 70 },
  { name: 'Zoe Zip', look: 'f', block: { x: 0, y: 0 }, cw: true, speed: 2.9, phase: 40, owns: 7 },
  { name: 'Rafa Runtime', look: 'm', block: { x: 1, y: 1 }, cw: false, speed: 3.1, phase: 110 },
  { name: 'Yuki Yarn', look: 'f', block: { x: 0, y: 1 }, cw: true, speed: 5.6, phase: 25, owns: 13 },
];
const SITTER = { name: 'Ravi Repo', look: 'm' as const };
/** 每个人的国家（第 4 个不显示）。 */
const COUNTRY_OF_WALKER: readonly string[] = ['BR', 'US', 'FR', 'ES', 'JP', 'IN'];

/** 街区四周人行道的中心线（宽 2 个 tile：中心是两个 tile 的接缝）。 */
function sidewalkLoop(block: CityPoint): { x0: number; y0: number; x1: number; y1: number; length: number } {
  const o = blockOrigin(block);
  const x0 = o.x - 1;
  const y0 = o.y - 1;
  const x1 = o.x + BLOCK_TILES.w + 1;
  const y1 = o.y + BLOCK_TILES.h + 1;
  return { x0, y0, x1, y1, length: 2 * (x1 - x0 + (y1 - y0)) };
}

/** 沿圈行走 `dist` 个 tile 后的人的位置（顺时针：东、南、西、北）。 */
export function loopPosition(block: CityPoint, dist: number, cw: boolean): WorldPosition {
  const l = sidewalkLoop(block);
  const w = l.x1 - l.x0;
  const h = l.y1 - l.y0;
  let d = ((cw ? dist : -dist) % l.length + l.length) % l.length;
  const round = (v: number) => Math.round(v * 100) / 100;
  const at = (x: number, y: number, dirCw: Direction, dirCcw: Direction): WorldPosition => ({ x: round(x), y: round(y), dir: cw ? dirCw : dirCcw, moving: true });
  if (d < w) return at(l.x0 + d, l.y0, 'e', 'w');
  d -= w;
  if (d < h) return at(l.x1, l.y0 + d, 's', 'n');
  d -= h;
  if (d < w) return at(l.x1 - d, l.y1, 'w', 'e');
  d -= w;
  return at(l.x0, l.y1 - d, 'n', 's');
}

/** 喷泉南侧长椅右侧的座位（tile 单位）：第 6 名玩家坐的位置。 */
export function fakeBenchSeat(): CityPoint {
  const o = blockOrigin(PLAZA);
  return { x: o.x + FOUNTAIN.x + FOUNTAIN.w / 2 + 5, y: o.y + FOUNTAIN.y + FOUNTAIN.h + 2 + 0.85 };
}

/** 我出生的位置：我楼门口的人行道上（与服务器对有楼者的处理一致）。 */
export function fakeMyDoor(): CityPoint {
  return lotDoor(fakeLots(MY_LOT_INDEX + 1)[MY_LOT_INDEX]!).front;
}

const chunkOfPos = (x: number, y: number) => chunkId(DISTRICT, chunkOf(blockAt(x, y)));

/** 假城市本周目标：第一个目标（1 万 agent 小时），完成 80%，直到下周一（UTC）。 */
export function fakeGoal(now: number): CityGoal {
  const d = new Date(now);
  const day = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const monday = day - ((new Date(day).getUTCDay() + 6) % 7) * 86_400_000;
  return { id: `${new Date(monday).toISOString().slice(0, 10)}:agent_hours_10k`, label: 'agent_hours_10k', target: 10_000, progress: 8_000, until: monday + 7 * 86_400_000 };
}

function fakeLots(n: number): CityPoint[] {
  const lots: CityPoint[] = [];
  for (const lot of lotSpiral()) {
    if (lots.length >= n) break;
    lots.push(lot);
  }
  return lots;
}

/** 假城市的楼，位于螺旋最前 `n` 个地块（我的在第 4 个）；全部虚构且确定。 */
export function fakeCityBuildings(n = 20): WorldBuildingPublic[] {
  const rng = mulberry32(0xc17c17);
  const count = Math.max(1, Math.min(2000, Math.floor(n)));
  const owners = new Map<number, number>();
  WALKERS.forEach((w, k) => w.owns !== undefined && owners.set(w.owns, k));
  return fakeLots(count).map((lot, i) => {
    const mine = i === MY_LOT_INDEX;
    const [name, country] = OWNERS[i % OWNERS.length]!;
    const walker = owners.get(i);
    const floors = mine ? 4 : FLOORS[i % FLOORS.length]!;
    const total = Math.max(1, Math.round(floors * (1 + rng() * 1.5)));
    const working = Math.round(total * rng());
    const waiting = Math.min(total - working, rng() < 0.4 ? 1 + Math.floor(rng() * 2) : 0);
    const away = !mine && (i % 7 === 5 || i % 11 === 9);
    const discreet = !mine && i % 9 === 7;
    const id = mine ? FAKE_ME.id : walker !== undefined ? `p_${walker + 1}` : `b_${i.toString(36).padStart(3, '0')}`;
    const owner = mine
      ? { id, name: FAKE_ME.name, country: FAKE_ME.country }
      : walker !== undefined
        ? { id, name: WALKERS[walker]!.name, country: COUNTRY_OF_WALKER[walker] }
        : { id, name: count > OWNERS.length ? `${name} ${Math.floor(i / OWNERS.length) + 1}` : name, ...(country ? { country } : {}) };
    const b: WorldBuildingPublic = {
      id,
      lot: { district: DISTRICT, x: lot.x, y: lot.y },
      owner,
      state: away ? 'away' : 'online',
      theme: mine ? 'halloween' : THEMES[i % THEMES.length]!,
      floors,
      rev: 1,
      likes: Math.floor(rng() * 240),
      sinceMonth: `2026-${String(8 + (i % 3)).padStart(2, '0')}`,
    };
    if (!discreet) b.agents = { total, working, waiting, idle: total - working - waiting };
    if (i % 4 !== 1) b.tokens = { day: (i % 5) as TokenBand, week: Math.min(5, (i % 5) + 1) as TokenBand };
    if (i % 8 === 6) b.closed = true;
    // 阶段 5：楼编号、谁接受敲门，以及一栋“未验证”的楼（阶段 6）
    b.code = mine ? FAKE_MY_CODE : fakeBuildingCode(i);
    if (i % 3 === 1 || i === 4) b.knocks = true;
    if (i === 10) (b as WorldBuildingPublic & { unverified?: true }).unverified = true;
    return b;
  });
}

export class FakeWorldStream implements WorldStream {
  private readonly listeners = new Listeners();
  private readonly now: () => number;
  private readonly start: number;
  private readonly buildings: WorldBuildingPublic[];
  private readonly revs = new Map<string, number>();
  private readonly walkers: WorldPlayerPublic[];
  private me: WorldPosition;
  private viewing = true;
  private closed = false;
  private ticks = 0;
  private lastMoveAt: number;
  private afkSent = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** 对命令的回复：在下一步发出，就像一次往返。 */
  private pending: WorldSceneMessage[] = [];
  /** 在某栋楼内（拜访）：其内部和 `rev`。 */
  private inside: { id: string; rev: number; detail: WorldBuildingDetail; patches: number } | null = null;
  /** 稍后再发的消息（机器人对问候的回复）。 */
  private later: Array<{ at: number; msg: WorldSceneMessage }> = [];
  /** 社交相关的随机抽取（确定性，与假城市其它部分一致）。 */
  private readonly social = mulberry32(0x50c1a1);
  private readonly memory?: FakeStreamMemory;
  /** 房主已看过“你不在时的动态”（`summary.seen`）：快照不再包含它。 */
  private summarySeen = false;
  /** 我屏蔽的人（从街上消失）。 */
  private readonly hidden = new Set<string>();
  /** 今天的章（每栋楼一枚）。 */
  private readonly stamped = new Set<string>();
  /** 每个机器人最后一次向我打招呼的时间。 */
  private readonly greetedMe = new Map<string, number>();
  /** 本周目标（agent 小时）：从第一个目标的 80% 开始。 */
  private goal: CityGoal;

  constructor(o: FakeWorldStreamOptions = {}) {
    this.now = o.now ?? Date.now;
    this.start = this.now();
    this.lastMoveAt = this.start;
    this.buildings = fakeCityBuildings(o.buildings ?? 20);
    for (const b of this.buildings) this.revs.set(this.chunkOfBuilding(b), 1);
    const mine = this.buildings.find((b) => b.id === FAKE_ME.id);
    const door = mine ? lotDoor(mine.lot).front : spawnPoint();
    this.memory = o.memory;
    // 回到城市：在原处出生（`view.off` 或关闭时保存的最后位置）
    const last = o.memory?.pos;
    this.me = last ? { x: last.x, y: last.y, dir: last.dir, moving: false } : { x: door.x, y: door.y, dir: 's', moving: false };
    this.goal = fakeGoal(this.start);
    const prng = mulberry32(0x9e1a);
    const player = (k: number, name: string, look: 'f' | 'm', pos: WorldPosition): WorldPlayerPublic => {
      const owns = WALKERS[k]?.owns;
      const id = `p_${k + 1}`;
      return {
        id,
        name,
        ...(k === 3 ? {} : { country: COUNTRY_OF_WALKER[k]! }),
        look,
        parts: flattenAppearance(1_000 + k * 97, undefined, look),
        traits: [...TRAITS[k % TRAITS.length]!],
        intro: INTROS[k % INTROS.length]!,
        ...(owns !== undefined && owns < this.buildings.length ? { buildingId: id } : {}),
        likesReceived: Math.floor(prng() * 60),
        pos,
        where: 'street',
      };
    };
    this.walkers = WALKERS.map((w, k) => player(k, w.name, w.look, loopPosition(w.block, w.phase, w.cw)));
    // 坐在喷泉南侧的长椅上：站在长椅上不动时，场景会画成坐着
    const seat = fakeBenchSeat();
    this.walkers.push(player(WALKERS.length, SITTER.name, SITTER.look, { x: seat.x, y: seat.y, dir: 's', moving: false }));
    if (o.autoplay !== false) {
      this.timer = setInterval(() => this.tick(), CMD_BATCH_MS);
    }
  }

  on(listener: (ev: WorldStreamEvent) => void): () => void {
    const off = this.listeners.add(listener);
    // 与真实实现一致：快照在打开之后到达（绝不在 `on` 内）。
    void Promise.resolve().then(() => {
      if (this.closed) return;
      listener({ type: 'status', status: 'open' });
      listener({ type: 'snapshot', snapshot: this.snapshot() });
    });
    return off;
  }

  /** 整个状态，与本地服务器的 `world.snapshot` 一致。 */
  snapshot(): WorldSceneSnapshot {
    const byChunk = new Map<string, WorldBuildingPublic[]>();
    for (const b of this.buildings) {
      const c = this.chunkOfBuilding(b);
      if (!byChunk.has(c)) byChunk.set(c, []);
      byChunk.get(c)!.push(b);
    }
    return structuredClone({
      stream: 'fake',
      connected: true,
      viewing: this.viewing,
      district: DISTRICT,
      me: FAKE_ME,
      pos: this.me,
      afk: this.afkSent,
      chunks: this.viewing ? [...byChunk.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([chunk, buildings]) => ({ chunk, rev: this.revs.get(chunk) ?? 1, buildings })) : [],
      players: this.viewing && !this.inside ? this.walkers.filter((p) => !this.hidden.has(p.id)) : [],
      minimap: this.viewing ? this.minimap() : null,
      ...(this.inside ? { inside: { id: this.inside.id, rev: this.inside.rev, detail: this.inside.detail } } : {}),
      ...(this.viewing ? { city: this.cityStatus() } : {}),
      likesToday: 3,
      // 服务器在连接时发给房主的“你不在时的动态”（与 FakeWorldApi 相同）
      ...(this.summarySeen ? {} : { summary: structuredClone(FAKE_SUMMARY) }),
    });
  }

  /** 城市（↓ `city`）：亮灯的楼、本周目标和 token 条。 */
  private cityStatus(): { lit: number; goal: CityGoal; tokensBand: TokenBand } {
    return { lit: this.buildings.filter((b) => b.state === 'online').length, goal: { ...this.goal }, tokensBand: 4 };
  }

  /** 城市达成目标（`?fireworks=1` 的测试按钮）：烟花和下一个目标。 */
  celebrate(): void {
    if (this.closed) return;
    const reached = this.goal;
    this.emit({ t: 'city.fireworks', goalId: reached.id });
    const next = reached.label === 'agent_hours_10k' ? 'agent_hours_50k' : 'agent_hours_100k';
    const target = next === 'agent_hours_50k' ? 50_000 : 100_000;
    this.goal = { id: reached.id.replace(reached.label, next), label: next, target, progress: Math.max(reached.target, reached.progress), until: reached.until };
    this.emit({ t: 'city', ...this.cityStatus() });
  }

  send(cmds: WorldSceneCommand[]): void {
    if (this.closed) return;
    for (const c of reduceSceneBatch(cmds)) this.command(c);
  }

  close(): void {
    if (this.closed) return;
    this.remember();
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.listeners.emit({ type: 'status', status: 'closed' });
    this.listeners.clear();
  }

  /** 保存最后位置（静止），供本页面此次或下一次 `view` 使用。 */
  private remember(): void {
    if (this.memory) this.memory.pos = { x: this.me.x, y: this.me.y, dir: this.me.dir, moving: false };
  }

  /** 一步（200 ms）：待发送的回复、绕圈的 5 人、每 3 s 一栋变化的楼以及 `afk`。 */
  tick(): void {
    if (this.closed) return;
    this.ticks++;
    const out = this.pending;
    this.pending = [];
    for (const m of out) this.emit(m);
    if (!this.viewing) return;
    // 在楼内时，街上的一切都不下发：只有内部每 3 s 变化
    if (this.inside) {
      if (this.ticks % 15 === 0) this.patchInside();
      return;
    }
    const now = this.now();
    const due = this.later.filter((l) => l.at <= now);
    if (due.length) {
      this.later = this.later.filter((l) => l.at > now);
      for (const l of due) this.emit(l.msg);
    }
    const t = (now - this.start) / 1000;
    const byChunk = new Map<string, Array<{ id: string; pos: WorldPosition }>>();
    WALKERS.forEach((w, i) => {
      const p = this.walkers[i]!;
      p.pos = loopPosition(w.block, w.phase + w.speed * t, w.cw);
      if (this.hidden.has(p.id)) return;
      const c = chunkOfPos(p.pos.x, p.pos.y);
      if (!byChunk.has(c)) byChunk.set(c, []);
      byChunk.get(c)!.push({ id: p.id, pos: { ...p.pos } });
    });
    for (const [chunk, players] of byChunk) this.emit({ t: 'players', chunk, players });
    if (this.ticks % 15 === 0) this.changeBuilding(this.ticks / 15);
    if (this.ticks % 300 === 0) this.emit({ t: 'minimap', blocks: this.minimap() });
    if (this.ticks % 300 === 0) {
      // 目标每分钟推进一点（全城工作中的 agent）
      this.goal = { ...this.goal, progress: Math.min(this.goal.target - 1, this.goal.progress + 7) };
      this.emit({ t: 'city', ...this.cityStatus() });
    }
    if (this.ticks % 25 === 0) this.botsGreet(now);
    if (!this.afkSent && now - this.lastMoveAt >= FAKE_AFK_MS) {
      this.afkSent = true;
      this.emit({ t: 'afk' });
    }
  }

  /**
      * 机器人互相打招呼（两个互相看见的，另一个在 1.6 s 后回应），有时也会向附近的
      * 人（我）打招呼，每人最多每 30 s 一次。
      */
  private botsGreet(now: number): void {
    const bots = this.walkers.filter((p) => !this.hidden.has(p.id));
    if (bots.length >= 2) {
      const a = bots[Math.floor(this.social() * bots.length)]!;
      const others = bots.filter((p) => p !== a).sort((x, y) => Math.hypot(x.pos.x - a.pos.x, x.pos.y - a.pos.y) - Math.hypot(y.pos.x - a.pos.x, y.pos.y - a.pos.y));
      const b = others[0]!;
      const g = GREETING_IDS[Math.floor(this.social() * GREETING_IDS.length)]!;
      this.emit({ t: 'greeting', from: a.id, to: b.id, greetingId: g, until: now + 5_000 });
      this.later.push({ at: now + 1_600, msg: { t: 'greeting', from: b.id, to: a.id, greetingId: REPLY[g], until: now + 6_600 } });
    }
    for (const p of bots) {
      if (Math.hypot(p.pos.x - this.me.x, p.pos.y - this.me.y) > 7 || now - (this.greetedMe.get(p.id) ?? -Infinity) < 30_000) continue;
      if (this.social() < 0.5) continue;
      this.greetedMe.set(p.id, now);
      const g: GreetingId = this.social() < 0.5 ? 'hello' : 'wave';
      this.emit({ t: 'greeting', from: p.id, to: FAKE_ME.id, greetingId: g, until: now + 5_000 });
      break;
    }
  }

  /** 一栋楼里的 agent 开始或停止工作并获得 like（area.patch，`rev` + 1）。 */
  private changeBuilding(n: number): void {
    const b = this.buildings[(n * 7) % this.buildings.length]!;
    if (!b.agents || b.state !== 'online') return;
    // 偶尔所有人同时停下（下班：立面上撒彩纸）
    const working = n % 4 === 0 && b.agents.working > 0 ? 0 : (b.agents.working + 1) % (b.agents.total + 1);
    const waiting = Math.min(b.agents.total - working, n % 2);
    b.agents = { total: b.agents.total, working, waiting, idle: b.agents.total - working - waiting };
    if (n % 3 === 0) b.likes++;
    b.rev++;
    const chunk = this.chunkOfBuilding(b);
    const rev = (this.revs.get(chunk) ?? 1) + 1;
    this.revs.set(chunk, rev);
    this.emit({ t: 'area.patch', chunk, rev, changes: [{ id: b.id, agents: { ...b.agents }, likes: b.likes, rev: b.rev }] });
  }

  private command(c: WorldSceneCommand): void {
    switch (c.t) {
      case 'move': {
        // 与服务器一致：目标可通行且靠近上一步（200 ms 奔跑的一步约 1.2 个 tile）。
        const far = Math.hypot(c.x - this.me.x, c.y - this.me.y) > 6;
        if (!isWalkable(c.x, c.y, () => true) || far) {
          this.pending.push({ t: 'pos', x: this.me.x, y: this.me.y });
          return;
        }
        const changed = c.x !== this.me.x || c.y !== this.me.y || c.dir !== this.me.dir || c.moving !== this.me.moving;
        this.me = { x: c.x, y: c.y, dir: c.dir, moving: c.moving };
        if (changed) {
          this.lastMoveAt = this.now();
          this.afkSent = false;
        }
        return;
      }
      case 'profile': {
        const p = this.walkers.find((w) => w.id === c.playerId);
        this.pending.push(p ? { t: 'profile', player: structuredClone(p) } : { t: 'notice', level: 'info', text: 'not_found' });
        return;
      }
      case 'like':
      case 'unlike': {
        // 与服务器一致：门口 4 步内，绝不在自己的楼
        const b = this.near(c.buildingId, 4);
        if (typeof b === 'string') return void this.pending.push({ t: 'notice', level: 'warn', text: b });
        const liked = c.t === 'like';
        if (!!b.likedByMe !== liked) b.likes += liked ? 1 : -1;
        b.likedByMe = liked;
        this.pending.push({ t: 'like.update', buildingId: b.id, likes: b.likes, likedByMe: liked });
        // 从内部：内部也可以（与服务器下一个 `building.patch` 的 `building` 一致）
        if (this.inside?.id === b.id) Object.assign(this.inside.detail.building, { likes: b.likes, likedByMe: liked });
        return;
      }
      case 'greet': {
        const to = this.walkers.find((p) => p.id === c.playerId && !this.hidden.has(p.id));
        if (!to) return void this.pending.push({ t: 'notice', level: 'info', text: 'not_found' });
        const now = this.now();
        this.pending.push({ t: 'greeting', from: FAKE_ME.id, to: c.playerId, greetingId: c.greetingId as GreetingId, until: now + 5_000 });
        // 机器人回复
        this.later.push({ at: now + 1_200, msg: { t: 'greeting', from: c.playerId, to: FAKE_ME.id, greetingId: REPLY[c.greetingId as GreetingId] ?? 'wave', until: now + 6_200 } });
        return;
      }
      case 'stamp': {
        const b = this.near(c.buildingId, 2);
        if (typeof b === 'string') return void this.pending.push({ t: 'notice', level: 'warn', text: b });
        if (this.stamped.has(b.id)) return void this.pending.push({ t: 'notice', level: 'info', text: 'already_done' });
        this.stamped.add(b.id);
        this.pending.push({ t: 'notice', level: 'info', text: 'stamped' });
        return;
      }
      case 'knock': {
        // 敲门者永远不知道房主是否在：没有回应，只有距离太远时的拒绝
        const b = this.near(c.buildingId, 2);
        if (typeof b === 'string') this.pending.push({ t: 'notice', level: 'warn', text: b });
        return;
      }
      case 'teleport': {
        const code = c.code === undefined ? null : normalizeCode(c.code);
        let target: WorldBuildingPublic | undefined;
        if (c.code !== undefined) target = code ? this.buildings.find((b) => b.code === code && !this.hidden.has(b.id)) : undefined;
        else {
          const lit = this.buildings.filter((b) => b.state === 'online' && b.id !== FAKE_ME.id && !this.hidden.has(b.id));
          target = lit[Math.floor(this.social() * lit.length)];
        }
        if (!target) return void this.pending.push({ t: 'notice', level: 'info', text: 'not_found' });
        const d = lotDoor(target.lot);
        this.me = { x: d.front.x, y: d.front.y, dir: d.side, moving: false };
        this.lastMoveAt = this.now();
        this.afkSent = false;
        this.pending.push({ t: 'pos', x: d.front.x, y: d.front.y });
        // 新位置周边的区域（场景只保留我周围的 3×3 个 chunk）
        for (const ch of this.snapshot().chunks) this.pending.push({ t: 'area', chunk: ch.chunk, rev: ch.rev, buildings: ch.buildings });
        return;
      }
      case 'block': {
        const p = this.walkers.find((x) => x.id === c.playerId);
        if (!p) return void this.pending.push({ t: 'notice', level: 'info', text: 'not_found' });
        this.hidden.add(p.id);
        this.pending.push({ t: 'player.leave', id: p.id }, { t: 'notice', level: 'info', text: 'blocked_ok' });
        return;
      }
      case 'unblock': {
        const p = this.walkers.find((x) => x.id === c.playerId);
        if (!p || !this.hidden.delete(p.id)) return;
        this.pending.push({ t: 'player.join', player: structuredClone(p) });
        return;
      }
      case 'resync':
        for (const ch of this.snapshot().chunks) {
          if (c.chunk === undefined || ch.chunk === c.chunk) this.pending.push({ t: 'area', chunk: ch.chunk, rev: ch.rev, buildings: ch.buildings });
        }
        return;
      case 'view':
        this.viewing = true;
        void Promise.resolve().then(() => !this.closed && this.listeners.emit({ type: 'snapshot', snapshot: this.snapshot() }));
        return;
      case 'view.off':
        this.remember();
        this.viewing = false;
        this.inside = null;
        return;
      case 'enter':
        this.enter(c.buildingId);
        return;
      case 'leave': {
        const b = this.inside ? this.buildings.find((x) => x.id === this.inside!.id) : undefined;
        this.inside = null;
        if (b) {
          const d = lotDoor(b.lot);
          this.me = { x: d.front.x, y: d.front.y, dir: d.side === 's' ? 's' : 'n', moving: false };
        }
        this.lastMoveAt = this.now();
        this.pending.push({ t: 'pos', x: this.me.x, y: this.me.y });
        for (const ch of this.snapshot().chunks) this.pending.push({ t: 'area', chunk: ch.chunk, rev: ch.rev, buildings: ch.buildings });
        return;
      }
      default:
        // report：`reported`；summary.seen：不返回任何内容（该摘要从快照中移除）。
        if (c.t === 'report') this.pending.push({ t: 'notice', level: 'info', text: 'reported' });
        if (c.t === 'summary.seen') this.summarySeen = true;
        return;
    }
  }

  /** `enter`：与服务器一致（不存在、太远、已关闭），以及依据楼的示例内部。 */
  private enter(id: string): void {
    const b = this.buildings.find((x) => x.id === id);
    if (!b) {
      this.pending.push({ t: 'notice', level: 'info', text: 'not_found' });
      return;
    }
    const mine = b.id === FAKE_ME.id;
    const d = lotDoor(b.lot).front;
    if (!mine && Math.hypot(this.me.x - d.x, this.me.y - d.y) > FAKE_ENTER_MAX) {
      this.pending.push({ t: 'notice', level: 'info', text: 'too_far' });
      return;
    }
    if (!mine && b.closed) {
      this.pending.push({ t: 'notice', level: 'info', text: 'closed' });
      return;
    }
    const mode = b.state === 'away' ? 'away' : b.agents ? 'live' : 'discreet';
    const detail = sampleBuildingDetail(mode);
    const { agents: _agents, ...pub } = b;
    detail.building = { ...pub, ...(detail.building.agents ? { agents: detail.building.agents } : {}), floors: detail.floors.length, ...(mode === 'discreet' ? { discreet: true } : {}) };
    detail.visitors = mine ? 0 : 2; // 房主查看自己的楼不计入
    this.inside = { id: b.id, rev: 1, detail, patches: 0 };
    this.pending.push({ t: 'building', rev: 1, detail: structuredClone(detail) });
  }

  /** 内部变化：agent 更换状态（实时），偶尔有人进出。 */
  private patchInside(): void {
    const ins = this.inside;
    if (!ins) return;
    ins.patches++;
    if (ins.patches % 4 === 0) {
      ins.detail.visitors = ins.detail.visitors >= 3 ? 2 : ins.detail.visitors + 1;
      ins.rev++;
      this.emit({ t: 'building.patch', rev: ins.rev, visitors: ins.detail.visitors });
      return;
    }
    if (ins.detail.building.state !== 'online' || ins.detail.building.discreet) return;
    const next = FAKE_STATUS_CYCLE[ins.patches % FAKE_STATUS_CYCLE.length]!;
    for (const f of ins.detail.floors) for (const a of f.agents) if (next[a.name]) a.status = next[a.name]!;
    ins.rev++;
    this.emit({ t: 'building.patch', rev: ins.rev, floors: structuredClone(ins.detail.floors) });
  }

  /**
      * 门口 `max` 步内的楼（与服务器校验一致）或我所在的楼（在内部时无需
      * 距离），或提示：太远、是我的、或没有。
      */
  private near(id: string, max: number): WorldBuildingPublic | 'too_far' | 'invalid' | 'not_found' {
    if (id === FAKE_ME.id) return 'invalid';
    const b = this.buildings.find((x) => x.id === id);
    if (!b) return 'not_found';
    if (this.inside?.id === id) return b;
    const f = lotDoor(b.lot).front;
    return Math.hypot(f.x - this.me.x, f.y - this.me.y) <= max + 1e-9 ? b : 'too_far';
  }

  private emit(msg: WorldSceneMessage): void {
    this.listeners.emit({ type: 'message', msg: structuredClone(msg) });
  }

  private chunkOfBuilding(b: WorldBuildingPublic): string {
    return chunkId(DISTRICT, chunkOf(blockOf(b.lot)));
  }

  private minimap(): Array<{ x: number; y: number; lit: number }> {
    const blocks = new Map<string, { x: number; y: number; lit: number }>();
    for (const b of this.buildings) {
      const bl = blockOf(b.lot);
      const key = `${bl.x},${bl.y}`;
      if (!blocks.has(key)) blocks.set(key, { x: bl.x, y: bl.y, lit: 0 });
      if (b.state === 'online') blocks.get(key)!.lit++;
    }
    return [...blocks.values()].sort((a, b) => a.y - b.y || a.x - b.x);
  }
}

// ------------------------------------------------------------------------------------------------ 工厂

/** 场景的 stream：演示模式下为假城市；否则为本地服务器。 */
export function createWorldStream(opts: { mock: boolean } & HttpWorldStreamOptions & FakeWorldStreamOptions): WorldStream {
  return opts.mock ? new FakeWorldStream(opts) : new HttpWorldStream(opts);
}

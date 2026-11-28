// 人物的钱包（虚拟小金币 🪙）。来到办公室时就带着一笔余额；
// 每完成一个任务就多赚一些，在和同事的赌注中有输有赢。
//
// 存在浏览器里（localStorage），按智能体区分：每个浏览器有自己的经济体系（赌注在
// 本地模拟中抽取）。没有 localStorage 时（测试、无痕模式被拦截），只存在内存里。
// 被访问的世界楼宇中的智能体（id 以 `world:` 开头，shared/world/office-from-world.ts）放在单独的键
// （WORLD_STORAGE_KEY）里，退出访问时清除：访问不会改动本地办公室的经济。
import { tr } from '../../../../shared/i18n';
import { isWorldId } from '../../../../shared/world/office-from-world';

/** 刚到办公室的人的余额。 */
export const START_COINS: Readonly<Record<'main' | 'sub', number>> = { main: 100, sub: 30 };
/** 任务清单中已完成的一项。 */
export const TASK_REWARD = 10;
/** 子智能体向调用它的智能体交付了结果（它的任务）。 */
export const DELIVERY_REWARD = 15;
/** 用户请求已完成（下班）。 */
export const TURN_REWARD = 5;

const STORAGE_KEY = 'officecrew.wallets.v1';
/** 访问世界楼宇的钱包（id 以 `world:` 开头）。 */
export const WORLD_STORAGE_KEY = 'officecrew:world-wallet';
const LEDGER_MAX = 12;
const PAID_MAX = 300;
/** 超过这个时长没出现的智能体的钱包会被遗忘。 */
const FORGET_MS = 3 * 24 * 3_600_000;
const MAX_WALLETS = 400;

export interface LedgerEntry {
  at: number;
  delta: number;
  icon: string;
  text: string;
}

export interface WalletEntry {
  name: string;
  coins: number;
  /** 工作总收入（初始余额、任务、交付、请求）。 */
  earned: number;
  wins: number;
  losses: number;
  /** 按对手（id）记录的战绩：[胜, 负]。 */
  vs: Record<string, [number, number]>;
  /** 已支付的任务（"id|标题"格式）。 */
  paid: string[];
  /** 账单：最近的活动排在前面。 */
  ledger: LedgerEntry[];
  createdAt: number;
  seenAt: number;
}

/** 钱包用到的最小 AgentInfo。 */
export interface WalletAgent {
  id: string;
  name: string;
  kind: 'main' | 'sub';
  tasks: readonly { id: string; title: string; status: string }[];
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

/** 钱包属于哪个经济体系：本地办公室，还是访问世界楼宇。 */
type Part = 'office' | 'world';
const PARTS: readonly Part[] = ['office', 'world'];
const KEYS: Readonly<Record<Part, string>> = { office: STORAGE_KEY, world: WORLD_STORAGE_KEY };
const partOf = (id: string): Part => (isWorldId(id) ? 'world' : 'office');

/**
 * 删除浏览器里保存的访问钱包（离开楼宇时）。要在丢弃访问的 `Sim` 之后调用，
 * 因为它被换掉时会保存钱包。
 */
export function clearWorldWallets(storage: StorageLike | null): void {
  if (!storage) return;
  try {
    if (storage.removeItem) storage.removeItem(WORLD_STORAGE_KEY);
    else storage.setItem(WORLD_STORAGE_KEY, '');
  } catch {
    // 被拦截时：留下的部分由 prune 遗忘（FORGET_MS）
  }
}

/** localStorage（如果存在且可用；无痕/被拦截时访问会抛错）。 */
export function browserStorage(): StorageLike | null {
  try {
    const s = (globalThis as { localStorage?: StorageLike }).localStorage;
    if (!s) return null;
    s.getItem(STORAGE_KEY);
    return s;
  } catch {
    return null;
  }
}

function taskKey(t: { id: string; title: string }): string {
  return `${t.id}|${t.title}`;
}

export class Wallets {
  private map = new Map<string, WalletEntry>();
  /** 自上次保存以来的变化，按经济体系区分：各自只重写自己的键。 */
  private dirty: Record<Part, boolean> = { office: false, world: false };

  constructor(private readonly storage: StorageLike | null) {
    this.load();
  }

  get(id: string): WalletEntry | undefined {
    return this.map.get(id);
  }

  coins(id: string): number {
    return this.map.get(id)?.coins ?? 0;
  }

  /**
   * 确保智能体的钱包。首次使用时：初始余额和此前已完成的任务静默入账
   * （页面打开前就工作过的人不会白干）。
   */
  ensure(a: WalletAgent, now: number): { entry: WalletEntry; created: boolean } {
    let w = this.map.get(a.id);
    if (w) {
      if (w.name !== a.name) w.name = a.name;
      if (now - w.seenAt > 60_000) {
        w.seenAt = now;
        this.touch(a.id);
      }
      return { entry: w, created: false };
    }
    const start = START_COINS[a.kind] ?? START_COINS.main;
    w = { name: a.name, coins: start, earned: start, wins: 0, losses: 0, vs: {}, paid: [], ledger: [], createdAt: now, seenAt: now };
    this.map.set(a.id, w);
    this.log(w, { at: now, delta: start, icon: '🏢', text: tr('Chegou ao escritório') });
    const done = a.tasks.filter((t) => t.status === 'completed');
    if (done.length) {
      for (const t of done) w.paid.push(taskKey(t));
      const v = done.length * TASK_REWARD;
      w.coins += v;
      w.earned += v;
      this.log(w, { at: now, delta: v, icon: '✅', text: done.length === 1 ? tr('1 tarefa já concluída') : tr('{0} tarefas já concluídas', [done.length]) });
    }
    this.touch(a.id);
    return { entry: w, created: true };
  }

  /** 支付尚未付款的已完成任务。返回本次支付的金额。 */
  payTasks(a: WalletAgent, now: number): number {
    const w = this.map.get(a.id);
    if (!w) return 0;
    let total = 0;
    for (const t of a.tasks) {
      if (t.status !== 'completed') continue;
      const k = taskKey(t);
      if (w.paid.includes(k)) continue;
      w.paid.push(k);
      if (w.paid.length > PAID_MAX) w.paid.splice(0, w.paid.length - PAID_MAX);
      w.coins += TASK_REWARD;
      w.earned += TASK_REWARD;
      total += TASK_REWARD;
      this.log(w, { at: now, delta: TASK_REWARD, icon: '✅', text: tr('Tarefa concluída: {0}', [t.title]) });
    }
    if (total) this.touch(a.id);
    return total;
  }

  /** 工作入账（完成的请求、子智能体交付）。 */
  credit(id: string, amount: number, icon: string, text: string, now: number): number {
    const w = this.map.get(id);
    if (!w || amount <= 0) return 0;
    w.coins += amount;
    w.earned += amount;
    this.log(w, { at: now, delta: amount, icon, text });
    this.touch(id);
    return amount;
  }

  /**
   * 赌注结算：从输家扣最多 `amount`（不扣成负数），给赢家。
   * 返回实际易手的金额。
   */
  transfer(fromId: string, toId: string, amount: number, icon: string, what: string, now: number): number {
    const from = this.map.get(fromId);
    const to = this.map.get(toId);
    if (!from || !to || fromId === toId) return 0;
    const v = Math.max(0, Math.min(Math.floor(amount), from.coins));
    if (!v) return 0;
    from.coins -= v;
    to.coins += v;
    this.log(from, { at: now, delta: -v, icon, text: tr('Perdeu {0} para {1}', [what, to.name]) });
    this.log(to, { at: now, delta: v, icon, text: tr('Ganhou {0} de {1}', [what, from.name]) });
    this.touch(fromId);
    this.touch(toId);
    return v;
  }

  /** 一局对局/赌注的比分（没有真钱时也适用）。 */
  recordMatch(winnerId: string, loserId: string): void {
    const w = this.map.get(winnerId);
    const l = this.map.get(loserId);
    if (!w || !l) return;
    w.wins++;
    l.losses++;
    (w.vs[loserId] ??= [0, 0])[0]++;
    (l.vs[winnerId] ??= [0, 0])[1]++;
    this.touch(winnerId);
    this.touch(loserId);
  }

  /**
   * 把变化写入浏览器（低频调用），每个经济体系写自己的键：访问世界楼宇
   * 绝不重写办公室的键（哪怕用它的旧副本），反之亦然。
   */
  save(now: number): void {
    for (const part of PARTS) {
      if (!this.dirty[part]) continue;
      this.dirty[part] = false;
      this.prune(now, part);
      if (!this.storage) continue;
      const wallets = Object.fromEntries([...this.map].filter(([id]) => partOf(id) === part));
      try {
        this.storage.setItem(KEYS[part], JSON.stringify({ v: 1, wallets }));
      } catch {
        // 配额满/被拦截：只在内存中继续
      }
    }
  }

  /** 遗忘多日未出现的智能体的钱包（并限制每个经济体系的总数）。 */
  prune(now: number, only?: Part): void {
    for (const part of only ? [only] : PARTS) {
      const entries = [...this.map].filter(([id]) => partOf(id) === part);
      for (const [id, w] of entries) if (now - w.seenAt > FORGET_MS) this.map.delete(id);
      const left = entries.filter(([id]) => this.map.has(id));
      if (left.length <= MAX_WALLETS) continue;
      const old = left.sort((a, b) => a[1].seenAt - b[1].seenAt);
      for (const [id] of old.slice(0, left.length - MAX_WALLETS)) this.map.delete(id);
    }
  }

  private touch(id: string): void {
    this.dirty[partOf(id)] = true;
  }

  private log(w: WalletEntry, e: LedgerEntry): void {
    w.ledger.unshift(e);
    if (w.ledger.length > LEDGER_MAX) w.ledger.length = LEDGER_MAX;
  }

  private load(): void {
    for (const part of PARTS) this.loadPart(part);
  }

  private loadPart(part: Part): void {
    if (!this.storage) return;
    try {
      const raw = this.storage.getItem(KEYS[part]);
      if (!raw) return;
      const j = JSON.parse(raw) as { v?: number; wallets?: Record<string, Partial<WalletEntry>> };
      for (const [id, w] of Object.entries(j.wallets ?? {})) {
        if (partOf(id) !== part) continue; // 每个键只放自己的经济体系
        if (!w || typeof w.coins !== 'number' || !Number.isFinite(w.coins)) continue;
        this.map.set(id, {
          name: typeof w.name === 'string' ? w.name : id,
          coins: Math.max(0, Math.floor(w.coins)),
          earned: typeof w.earned === 'number' ? w.earned : w.coins,
          wins: typeof w.wins === 'number' ? w.wins : 0,
          losses: typeof w.losses === 'number' ? w.losses : 0,
          vs: w.vs && typeof w.vs === 'object' ? w.vs : {},
          paid: Array.isArray(w.paid) ? w.paid.filter((p): p is string => typeof p === 'string') : [],
          ledger: Array.isArray(w.ledger) ? w.ledger.slice(0, LEDGER_MAX) : [],
          createdAt: typeof w.createdAt === 'number' ? w.createdAt : 0,
          seenAt: typeof w.seenAt === 'number' ? w.seenAt : 0,
        });
      }
    } catch {
      // 无法读取：从零开始
    }
  }
}

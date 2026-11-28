// “我的时间都去哪儿了”：每秒对办公室采样一次，累计统计（shared/daystats.ts）并
// 持久化到 ${dataDir}/stats/AAAA-MM-DD.json（服务器时区下每天一个文件），每 30 秒一次以及
// 关闭时一次。启动时重新加载最近的文件（当天数据能扛过重启），删除超过 30 天的，并
// 建立一个“有数据的时段”索引。磁盘错误只会变成日志警告：服务器绝不会因此崩溃。
//
// 演示 agent（"demo:" 前缀）永远不会进入真实数据：演示开启时它们喂给一个单独的
// 桶，只在内存中，并用虚构的历史（shared/demo/daystats.ts）作为初始值，供界面和截图使用。
import { mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentInfo, OfficeSnapshot } from '../../shared/types';
import {
  addDays,
  dayKeyOf,
  daysFromHours,
  DayData,
  fileDaysForQuery,
  parseDayFile,
  queryDay,
  RETENTION_DAYS,
  StatsBook,
  StatsTracker,
  systemTimeZone,
  type DayStatsResponse,
  type StatsDaysResponse,
  type StatsSource,
  type StatsView,
} from '../../shared/daystats';
import { seedDemoHistory } from '../../shared/demo/daystats';
import { errMsg, log } from '../log';
import { tr } from '../../shared/i18n';

/** 服务器上演示模式 agent id 的前缀（见 Office.setDemo）。 */
export const DEMO_ID_PREFIX = 'demo:';
const FILE_RE = /^(\d{4}-\d{2}-\d{2})\.json$/;

export interface DayStatsDeps {
  /** 文件的目录（`${dataDir}/stats`）；null = 只在内存中（测试）。 */
  dir: string | null;
  /** 办公室的当前状态（真实与演示 agent、房间和账号）。 */
  snapshot: () => Pick<OfficeSnapshot, 'agents' | 'rooms' | 'accounts' | 'meta'>;
  now?: () => number;
  /** 文件和跨天所用的时区（默认：进程的；在 Docker 中是 UTC）。 */
  tz?: string;
  sampleMs?: number;
  flushMs?: number;
}

export class DayStatsService {
  readonly tz: string;
  private readonly now: () => number;
  private readonly startedAt: number;
  private readonly book: StatsBook;
  private readonly tracker: StatsTracker;
  private demo: { book: StatsBook; tracker: StatsTracker } | null = null;
  /** 磁盘上每个文件中有数据的时段（用于列出日期而不必全部打开）。 */
  private readonly index = new Map<string, number[]>();
  private sampleTimer: ReturnType<typeof setInterval> | null = null;
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private retentionDay = '';

  constructor(private readonly deps: DayStatsDeps) {
    this.now = deps.now ?? Date.now;
    this.tz = deps.tz ?? systemTimeZone();
    this.startedAt = this.now();
    this.book = new StatsBook(
      (t) => dayKeyOf(t, this.tz),
      (key) => this.readDay(key),
    );
    this.tracker = new StatsTracker(this.book, { startedAt: this.startedAt });
  }

  /** 启动：删除超出保留期的，索引文件，并把昨天和今天载入内存。 */
  load(): void {
    const today = this.today();
    this.cleanup(today);
    if (this.deps.dir) {
      for (const name of this.listFiles()) {
        const key = FILE_RE.exec(name)![1];
        const d = this.readDay(key);
        if (d) this.index.set(key, d.hoursWithData());
      }
    }
    this.book.day(addDays(today, -1));
    this.book.day(today);
  }

  start(): void {
    this.sampleTimer = setInterval(() => this.safely('sample', () => this.sample()), this.deps.sampleMs ?? 1_000);
    this.flushTimer = setInterval(() => this.safely('flush', () => this.flush()), this.deps.flushMs ?? 30_000);
    this.sampleTimer.unref?.();
    this.flushTimer.unref?.();
  }

  /** 停止时钟，做最后一次采样并写入（在关闭 hub 之前调用）。 */
  stop(): void {
    if (this.sampleTimer) clearInterval(this.sampleTimer);
    if (this.flushTimer) clearInterval(this.flushTimer);
    this.sampleTimer = null;
    this.flushTimer = null;
    this.safely('sample', () => this.sample());
    this.flush();
  }

  /** 一次办公室采样（时钟每秒调用一次）。 */
  sample(now = this.now()): void {
    const snap = this.deps.snapshot();
    const realAgents: AgentInfo[] = [];
    const demoAgents: AgentInfo[] = [];
    // demo = id 和账号都带模拟器前缀（名为 "demo" 的账号目录不会变成 demo）。
    for (const a of snap.agents) (a.id.startsWith(DEMO_ID_PREFIX) && a.account.startsWith(DEMO_ID_PREFIX) ? demoAgents : realAgents).push(a);
    const real: StatsView = { agents: realAgents, rooms: snap.rooms, accounts: snap.accounts };
    const demo: StatsView = { agents: demoAgents, rooms: snap.rooms, accounts: snap.accounts };
    this.tracker.observe(real, now);
    if (snap.meta.demo) {
      if (!this.demo) {
        const book = new StatsBook((t) => dayKeyOf(t, this.tz));
        seedDemoHistory(book, { ...demo, accounts: snap.accounts.filter((a) => a.id.startsWith(DEMO_ID_PREFIX)) }, now, this.tz);
        this.demo = { book, tracker: new StatsTracker(book, { startedAt: now }) };
      }
      this.demo.tracker.observe(demo, now);
    } else {
      this.demo = null;
    }
  }

  /** 写入有变化的日期，在跨天时应用保留策略，并从内存中释放旧日期。 */
  flush(): void {
    const today = this.today();
    if (today !== this.retentionDay) this.cleanup(today);
    for (const d of this.book.list()) {
      if (!d.dirty) continue;
      if (this.writeDay(d)) {
        d.dirty = false;
        this.index.set(d.key, d.hoursWithData());
      }
    }
    // 没有磁盘时不会从内存中移除任何东西（标记为脏的会一直留到写入为止）。
    this.book.evictBefore(addDays(today, -1));
    this.demo?.book.evictBefore(addDays(today, -1));
  }

  isDemo(): boolean {
    return this.demo !== null;
  }

  /** `tz` 时区下的今天。 */
  today(tz = this.tz): string {
    return dayKeyOf(this.now(), tz);
  }

  /** 有数据的日期（在 `tz` 时区下），从最新到最旧，且在保留期内。 */
  days(tz: string): StatsDaysResponse {
    const today = this.today(tz);
    const oldest = addDays(today, -RETENTION_DAYS);
    const real = new Set<string>();
    for (const [key, hours] of this.index) if (!this.book.peek(key)) for (const d of daysFromHours(hours, tz)) real.add(d);
    for (const d of this.book.list()) for (const k of daysFromHours(d.hoursWithData(), tz)) real.add(k);
    real.add(today);
    const list = (set: Set<string>) => [...set].filter((d) => d >= oldest && d <= today).sort().reverse();
    const out: StatsDaysResponse = { tz, today, days: list(real), demoAvailable: this.demo !== null };
    if (this.demo) {
      const demoDays = new Set([today]);
      for (const d of this.demo.book.list()) for (const k of daysFromHours(d.hoursWithData(), tz)) demoDays.add(k);
      out.demoDays = list(demoDays);
    }
    return out;
  }

  /**
   * `day` 天的统计（`tz` 时区）。`source` 缺失时：演示开启且日期是今天就用演示，
   * 否则用真实数据。null = 该天没有数据（或请求的演示处于关闭状态）。
   */
  day(day: string, tz: string, source?: StatsSource): DayStatsResponse | null {
    const now = this.now();
    const today = this.today(tz);
    const src: StatsSource = source ?? (this.demo && day === today ? 'demo' : 'real');
    if (src === 'demo' && !this.demo) return null;
    const known = src === 'demo' ? this.days(tz).demoDays ?? [] : this.days(tz).days;
    if (day !== today && !known.includes(day)) return null;
    const book = src === 'demo' ? this.demo!.book : this.book;
    const datas: DayData[] = [];
    for (const key of fileDaysForQuery(day, tz, this.tz)) {
      const d = book.peek(key) ?? (src === 'real' && this.index.has(key) ? this.readDay(key) : null);
      if (d) datas.push(d);
    }
    return { source: src, demoAvailable: this.demo !== null, today, serverTime: now, stats: queryDay(datas, day, tz, now) };
  }

  // ---------------------------------------------------------------- 磁盘

  private file(key: string): string | null {
    return this.deps.dir ? join(this.deps.dir, `${key}.json`) : null;
  }

  private listFiles(): string[] {
    if (!this.deps.dir) return [];
    try {
      return readdirSync(this.deps.dir).filter((n) => FILE_RE.test(n));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') log.warnOnce('stats-dir', tr('Não foi possível ler {0} ({1}).', [this.deps.dir, errMsg(err)]));
      return [];
    }
  }

  /** 从磁盘读取一天；无法读取的文件被移到一边（`.corrupt`），该天从空开始。 */
  private readDay(key: string): DayData | null {
    const file = this.file(key);
    if (!file) return null;
    let raw: string;
    try {
      raw = readFileSync(file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') log.warnOnce(`stats-read:${key}`, tr('Não foi possível ler {0} ({1}).', [file, errMsg(err)]));
      return null;
    }
    let data: DayData | null = null;
    try {
      data = parseDayFile(JSON.parse(raw), key);
    } catch {
      data = null;
    }
    if (data) return data;
    log.warnOnce(`stats-corrupt:${key}`, tr('{0} está ilegível; guardado como .corrupt e o dia recomeça do zero.', [file]));
    try {
      renameSync(file, `${file}.corrupt`);
    } catch {
      // 没有权限：下次写入时会被覆盖
    }
    this.index.delete(key);
    return null;
  }

  private writeDay(d: DayData): boolean {
    const file = this.file(d.key);
    if (!file) return false;
    try {
      mkdirSync(this.deps.dir!, { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(d.toFile()));
      renameSync(tmp, file);
      log.clearOnce('stats-write');
      return true;
    } catch (err) {
      log.warnOnce('stats-write', tr('Não foi possível gravar {0} ({1}); as estatísticas seguem só na memória.', [file, errMsg(err)]));
      return false;
    }
  }

  /** 删除超过 RETENTION_DAYS 天的文件。 */
  private cleanup(today: string): void {
    this.retentionDay = today;
    const oldest = addDays(today, -RETENTION_DAYS);
    for (const key of [...this.index.keys()]) if (key < oldest) this.index.delete(key);
    for (const name of this.listFiles()) {
      const key = FILE_RE.exec(name)![1];
      if (key >= oldest) continue;
      try {
        unlinkSync(join(this.deps.dir!, name));
      } catch (err) {
        log.warnOnce(`stats-rm:${key}`, tr('Não foi possível apagar {0} ({1}).', [name, errMsg(err)]));
      }
    }
  }

  private safely(what: string, fn: () => void): void {
    try {
      fn();
      log.clearOnce(`stats-${what}-fail`);
    } catch (err) {
      log.warnOnce(`stats-${what}-fail`, tr('Falha nas estatísticas do dia ({0}): {1}', [what, errMsg(err)]));
    }
  }
}


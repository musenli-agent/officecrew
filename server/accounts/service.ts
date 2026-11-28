// 被观察的账号及各自的用量：statusline 采集器（推荐）和记录在 .claude.json 中的 /usage 缓存。
// 只使用本地文件：不涉及任何凭据，也不发起网络请求。
//
// Claude Code 的账号来自 config dir（detectAccounts）。其他工具（Codex）的账号由外部提供，
// 由各自的数据源发现（setProviderAccounts），id 在所有账号间唯一；它们的用量也由数据源
// 推送（setUsage），与 statusline 和 Claude Code 的 /usage 缓存并列。
import { basename, resolve } from 'node:path';
import type { AccountInfo, AccountUsage, Provider } from '../../shared/types';
import { log } from '../log';
import { detectAccounts, type DetectedAccount } from './detect';
import { StatuslineUsageReader, type StatuslineUsage } from './statusline';
import { usageFromCache, UsageStore, type UsageSource, type UsageView } from './usage';
import { tr } from '../../shared/i18n';

export interface AccountEntry {
  id: string;
  /** 账号所属工具。 */
  provider: Provider;
  /** 本进程读取的 config dir（在 Docker 中为挂载后的路径）。 */
  dir: string;
  detected: DetectedAccount;
}

/** 其他工具的账号（例如一个 CODEX_HOME），由该工具的数据源发现。 */
export interface ProviderAccountInput {
  /** 本进程读取的目录（在 Docker 中为挂载后的路径）。 */
  dir: string;
  /**
   * 用于展示的元数据。`id` 是期望值（例如 ".codex"）：若其他账号已使用该 id，则获得 "~2"、"~3"……
   * （最终 id 由 setProviderAccounts 返回）。`provider` 由服务填入。
   */
  detected: DetectedAccount;
}

export interface AccountsServiceOptions {
  dirs: string[];
  home: string;
  env: NodeJS.ProcessEnv;
  onChange: () => void;
  now?: () => number;
  /** 重新读取 .claude.json（用量缓存）的间隔。 */
  refreshMs?: number;
  /** 存放 statusline 采集到的用量的目录（scripts/statusline-tap.mjs）。没有它则该来源关闭。 */
  usageDir?: string;
  /** 重新读取 statusline 目录的间隔（默认 5 秒）。 */
  statuslineMs?: number;
}

export class AccountsService {
  readonly usage = new UsageStore();
  /** Claude Code 的账号（config dir）。 */
  private list_: AccountEntry[] = [];
  /** 其他工具的账号，按工具分组（setProviderAccounts）。 */
  private external = new Map<Provider, AccountEntry[]>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private statuslineTimer: ReturnType<typeof setInterval> | null = null;
  private readonly statusline: StatuslineUsageReader | null;
  /** 所展示用量的签名（状态会随时间自行变化：ok -> stale，时间窗口会重置）。 */
  private usageSig = '';
  private readonly now: () => number;

  constructor(private readonly opts: AccountsServiceOptions) {
    this.now = opts.now ?? Date.now;
    this.statusline = opts.usageDir ? new StatuslineUsageReader(opts.usageDir) : null;
    this.refresh();
    this.refreshStatusline();
  }

  /** 重新读取元数据和用量缓存（开销很小：两三个小 JSON）。 */
  refresh(): void {
    let detected: DetectedAccount[];
    try {
      detected = detectAccounts(this.opts.dirs, { home: this.opts.home, env: this.opts.env });
    } catch (err) {
      log.warnOnce('detect-accounts', tr('Falha ao detectar contas: {0}', [String(err).slice(0, 120)]));
      return;
    }
    const next = this.opts.dirs.map((dir, i): AccountEntry => ({ id: detected[i].id, provider: 'claude', dir, detected: detected[i] }));
    let changed = JSON.stringify(next.map((e) => ({ ...e.detected, cachedUsage: undefined }))) !==
      JSON.stringify(this.list_.map((e) => ({ ...e.detected, cachedUsage: undefined })));
    this.list_ = next;
    for (const e of next) {
      const cache = usageFromCache(e.detected.cachedUsage);
      if (cache) changed = this.usage.set(e.id, cache) || changed;
      else changed = this.usage.clear(e.id, 'cache') || changed;
    }
    if (this.usageViewChanged()) changed = true;
    if (changed) this.opts.onChange();
  }

  /**
   * 重新读取 statusline 采集器的文件，并为每个账号应用匹配到的最新一份
   * （先按 config dir；否则按 id/basename）。没有对应文件的账号会失去 'statusline' 来源。
   */
  refreshStatusline(): void {
    if (!this.statusline) return;
    let files: StatuslineUsage[];
    try {
      files = this.statusline.read(this.now());
    } catch (err) {
      log.warnOnce('statusline-read', tr('Falha ao ler o uso do statusline: {0}', [String(err).slice(0, 120)]));
      return;
    }
    let changed = false;
    for (const e of this.list_) {
      const mine = files.filter((f) => this.fileMatches(e, f));
      const best = mine.reduce<StatuslineUsage | undefined>((acc, f) => (!acc || f.usage.fetchedAt > acc.usage.fetchedAt ? f : acc), undefined);
      if (best) changed = this.usage.set(e.id, best.usage) || changed;
      else changed = this.usage.clear(e.id, 'statusline') || changed;
    }
    if (this.usageViewChanged()) changed = true;
    if (changed) this.opts.onChange();
  }

  private fileMatches(e: AccountEntry, f: StatuslineUsage): boolean {
    if (f.configDir) {
      const dir = resolve(f.configDir);
      if (dir === resolve(e.detected.configDir) || dir === resolve(e.dir)) return true;
      // 目录同名但路径不同：仅当没有其他账号使用该路径时才有效。
      if (this.list_.some((o) => resolve(o.detected.configDir) === dir || resolve(o.dir) === dir)) return false;
      return basename(dir) === e.id;
    }
    return !!f.accountId && f.accountId === e.id;
  }

  /**
   * 替换非 Claude Code 工具的账号（其数据源在每次发现时调用）。id 在所有账号间唯一：
   * 已被使用的 id（被 Claude Code 账号、其他工具账号或在列表中重复）会按列表顺序获得
   * "~2"、"~3"…… 返回带最终 id 的条目，顺序不变：这些 id 会写入 AgentInfo.account。
   * 已消失的账号会丢弃保存的用量。
   */
  setProviderAccounts(provider: Exclude<Provider, 'claude'>, list: readonly ProviderAccountInput[]): readonly AccountEntry[] {
    const taken = new Set(this.list_.map((e) => e.id));
    for (const [p, entries] of this.external) if (p !== provider) for (const e of entries) taken.add(e.id);
    const next = list.map((input): AccountEntry => {
      const base = input.detected.id || basename(input.dir) || input.dir;
      let id = base;
      for (let n = 2; taken.has(id); n++) id = `${base}~${n}`;
      taken.add(id);
      return { id, provider, dir: input.dir, detected: { ...input.detected, id, provider } };
    });
    const prev = this.external.get(provider) ?? [];
    let changed = JSON.stringify(prev) !== JSON.stringify(next);
    for (const e of prev) if (!next.some((n) => n.id === e.id)) changed = this.usage.forget(e.id) || changed;
    if (next.length) this.external.set(provider, next);
    else this.external.delete(provider);
    if (this.usageViewChanged()) changed = true;
    if (changed) this.opts.onChange();
    return next;
  }

  /**
   * 由数据源推送的用量（例如 Codex 从会话文件中读到的）：按来源（`usage.source`）保存，
   * 与其他来源并列；取最新的一份（fetchedAt 最大）。有变化则返回 true。
   */
  setUsage(accountId: string, usage: AccountUsage): boolean {
    const changed = this.usage.set(accountId, usage);
    const viewChanged = this.usageViewChanged();
    if (changed || viewChanged) this.opts.onChange();
    return changed;
  }

  /** 遗忘账号某个来源的用量（例如该数据源不再有数据）。有变化则返回 true。 */
  clearUsage(accountId: string, source: UsageSource): boolean {
    const changed = this.usage.clear(accountId, source);
    const viewChanged = this.usageViewChanged();
    if (changed || viewChanged) this.opts.onChange();
    return changed;
  }

  /** 所展示的用量是否变了（包括随时间自行变化：ok -> stale，时间窗口重置）？ */
  private usageViewChanged(): boolean {
    const now = this.now();
    const sig = JSON.stringify(this.allEntries().map((e) => this.usage.view(e.id, now)));
    if (sig === this.usageSig) return false;
    this.usageSig = sig;
    return true;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.refresh(), this.opts.refreshMs ?? 60_000);
    this.timer.unref?.();
    if (this.statusline) {
      this.statuslineTimer = setInterval(() => this.refreshStatusline(), this.opts.statuslineMs ?? 5_000);
      this.statuslineTimer.unref?.();
    }
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.statuslineTimer) clearInterval(this.statuslineTimer);
    this.timer = null;
    this.statuslineTimer = null;
  }

  /** Claude Code 的账号（watcher、历史记录和 statusline 只针对它们）。 */
  entries(): readonly AccountEntry[] {
    return this.list_;
  }

  /** 某个工具的账号。 */
  entriesOf(provider: Provider): readonly AccountEntry[] {
    return provider === 'claude' ? this.list_ : (this.external.get(provider) ?? []);
  }

  /** 所有工具的账号：Claude Code 的在前。 */
  allEntries(): readonly AccountEntry[] {
    if (!this.external.size) return this.list_;
    return [...this.list_, ...[...this.external.values()].flat()];
  }

  idForDir(dir: string): string | undefined {
    const abs = resolve(dir);
    return this.allEntries().find((e) => resolve(e.dir) === abs)?.id;
  }

  find(id: string): AccountEntry | undefined {
    return this.allEntries().find((e) => e.id === id);
  }

  usageView(id: string): UsageView {
    return this.usage.view(id, this.now());
  }

  /** 所有工具账号在协议中的格式；`sessions` = 每个账号已打开的会话数。 */
  list(sessions: ReadonlyMap<string, number>): AccountInfo[] {
    const now = this.now();
    return this.allEntries().map((e) => {
      const d = e.detected;
      const view = this.usage.view(e.id, now);
      const info: AccountInfo = {
        id: e.id,
        short: d.short,
        name: d.name,
        color: d.color,
        configDir: d.configDir,
        sessions: sessions.get(e.id) ?? 0,
        usageStatus: view.status,
      };
      // 缺省 = 'claude'（Claude Code 账号的快照保持不变）。
      if (e.provider !== 'claude') info.provider = e.provider;
      if (d.email) info.email = d.email;
      if (d.organization) info.organization = d.organization;
      if (d.plan) info.plan = d.plan;
      if (view.usage) info.usage = view.usage;
      return info;
    });
  }
}

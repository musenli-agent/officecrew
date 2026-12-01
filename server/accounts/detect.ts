// Claude Code 账号（每个账号一个 config dir）及其元数据的检测。
// 纯 Node、无依赖：宿主机的 scripts/docker-up.ts（通过 tsx）也会导入本文件。
// Codex 的目录（CODEX_HOME，例如 ~/.codex）同样有 `sessions/`，因此被排除（isCodexHome）：Codex 的
// 账号由 Codex 数据源发现，并以 `provider: 'codex'` 进入 AccountsService。
//
// 隐私：从 .claude.json 中只读取账号资料的邮箱与组织
// （oauthAccount.{emailAddress, organizationName}）以及用量缓存（cachedUsageUtilization）；
// 从 shell 文件中只读取 `alias X='... claude ...'` 这些行（以及 `alias X='... codex ...'`，用于
// Codex 账号：见 sources/codex/accounts.ts）。凭据永远不会被读取，这些内容也不会写入日志。
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { defaultClaudeAccountName } from '../../shared/account-name';
import type { Provider } from '../../shared/types';

export interface DetectedAccount {
  id: string;
  /** 账号所属工具；缺省 = 'claude'（detectAccounts 只返回 Claude Code 的账号）。 */
  provider?: Provider;
  configDir: string;
  short: string;
  name: string;
  email?: string;
  organization?: string;
  plan?: string;
  color: string;
  cachedUsage?: unknown;
}

/** 固定且区分度高的配色，按账号的稳定顺序分配。 */
export const ACCOUNT_COLORS = ['#f08a3c', '#4aa8e8', '#5cc97b', '#a77bf3', '#f06fa0'] as const;

const RC_FILES = ['.zshrc', '.bashrc', '.zprofile', '.bash_profile'];

/** 来自 OFFICECREW_ACCOUNTS 的覆盖值（宿主机把现成的元数据传给容器）。 */
export interface AccountOverride {
  id?: string;
  /** 账号所属工具；缺省 = 'claude'。Codex 的账号不参与 Claude Code 账号的发现。 */
  provider?: Provider;
  configDir?: string;
  mountDir?: string;
  short?: string;
  name?: string;
  email?: string;
  organization?: string;
  plan?: string;
  color?: string;
  cachedUsage?: unknown;
}

export interface ClaudeAlias {
  /** alias 名称，即 shell 中输入的形式（例如 "d"）。 */
  name: string;
  /**
   * alias 变量指定的绝对路径（CLAUDE_CONFIG_DIR；Codex 为 CODEX_HOME）；缺省 = 默认账号
   * （$HOME/.claude；Codex 为其默认目录）。
   */
  configDir?: string;
}

function splitList(v: string | undefined): string[] {
  return (v ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 展开 `~`、`$HOME`、`${HOME}` 和 `%USERPROFILE%`，返回不带结尾斜杠的绝对路径。 */
export function expandHome(p: string, home: string): string {
  const expanded = p
    .trim()
    .replace(/^~(?=[\\/]|$)/, home)
    .replace(/\$\{HOME\}|\$HOME\b/g, home)
    .replace(/%USERPROFILE%/gi, home);
  const abs = resolve(expanded);
  return abs.length > 1 ? abs.replace(/[\\/]+$/, '') : abs;
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/** sessions/ 下的年份目录（YYYY）：Codex 把 rollout 存在 sessions/YYYY/MM/DD/。 */
const YEAR_DIR = /^\d{4}$/;

/**
 * 该目录属于 Codex（一个 CODEX_HOME，例如 ~/.codex）吗？它同样有 `sessions/`；少了这项检查就会变成一个
 * 空的 Claude Code 账号，watcher 也会把 `sessions/` 当成会话记录来读。因此只认 Claude Code
 * 从不写入的标记，且仅检查其是否存在（不打开任何文件，包括 `auth.json` 和 `config.toml`）：
 * - `sessions/YYYY/`（按日期分组的 rollout；Claude Code 直接在 `sessions/` 下存 `sessions/<pid>.json`）；
 * - `thread-writer-locks/` 或 `archived_sessions/`；
 * - `config.toml` 或 `auth.json`。
 * 若含 `projects/`（Codex 不会创建）则一定属于 Claude Code：原先可用的账号不会失效。
 * 不存在或为空的目录不属于 Codex。
 */
export function isCodexHome(p: string): boolean {
  if (isDir(join(p, 'projects'))) return false;
  if (isDir(join(p, 'thread-writer-locks')) || isDir(join(p, 'archived_sessions'))) return true;
  if (isFile(join(p, 'config.toml')) || isFile(join(p, 'auth.json'))) return true;
  try {
    return readdirSync(join(p, 'sessions'), { withFileTypes: true }).some((e) => e.isDirectory() && YEAR_DIR.test(e.name));
  } catch {
    return false;
  }
}

/** 看起来像 Claude Code 的 config dir（含 `projects/` 或 `sessions/`），但不判断是否属于 Codex。 */
function hasClaudeLayout(p: string): boolean {
  return isDir(join(p, 'projects')) || isDir(join(p, 'sessions'));
}

/** Claude Code 的 config dir：含 `projects/` 或 `sessions/`，且不是 Codex 的目录。 */
export function isClaudeDir(p: string): boolean {
  return hasClaudeLayout(p) && !isCodexHome(p);
}

export function isDefaultDir(dir: string, home: string): boolean {
  return resolve(dir) === resolve(home, '.claude');
}

export function parseAccountOverrides(raw: string | undefined): AccountOverride[] {
  if (!raw?.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((o): o is AccountOverride => !!o && typeof o === 'object' && !Array.isArray(o));
  } catch {
    return [];
  }
}

/** Claude Code 账号的覆盖值（无 `provider` 或为 'claude'）；Codex 的由它自己的数据源处理。 */
function claudeOverrides(raw: string | undefined): AccountOverride[] {
  return parseAccountOverrides(raw).filter((o) => o.provider === undefined || o.provider === 'claude');
}

/**
 * 被观察的 config dir。OFFICECREW_CLAUDE_DIRS（逗号分隔列表）会覆盖全部其他来源；
 * 否则为：含 `projects/` 或 `sessions/` 的 `$HOME/.claude*` 目录，加上 CLAUDE_CONFIG_DIR
 * （同样接受列表）以及 OFFICECREW_ACCOUNTS 中实际存在的 `mountDir`。
 * 所有路径中，Codex 的目录都会被排除（isCodexHome；见 codexDirsRefused）。
 * 顺序稳定：默认账号在前，之后按字母序。
 */
export function discoverClaudeDirs(env: NodeJS.ProcessEnv = process.env, home: string = env.HOME || homedir()): string[] {
  return scanClaudeDirs(env, home).dirs;
}

/**
 * Claude Code 账号发现过程中找到（或从 OFFICECREW_CLAUDE_DIRS、CLAUDE_CONFIG_DIR 或
 * OFFICECREW_ACCOUNTS 收到）但因属于 Codex 而被拒绝的目录：用于提示列出它们的用户。
 */
export function codexDirsRefused(env: NodeJS.ProcessEnv = process.env, home: string = env.HOME || homedir()): string[] {
  return scanClaudeDirs(env, home).codex;
}

function scanClaudeDirs(env: NodeJS.ProcessEnv, home: string): { dirs: string[]; codex: string[] } {
  const codex: string[] = [];
  /** 若属于 Codex 则排除（记录在 `codex` 中）。 */
  const notCodex = (p: string) => {
    if (!isCodexHome(p)) return true;
    codex.push(p);
    return false;
  };
  const unique = (list: string[]) => [...new Set(list)];

  const override = splitList(env.OFFICECREW_CLAUDE_DIRS);
  if (override.length) {
    const dirs = unique(override.map((p) => expandHome(p, home)));
    return { dirs: dirs.filter(notCodex), codex };
  }

  const found: string[] = [];
  try {
    for (const ent of readdirSync(home, { withFileTypes: true })) {
      if (!ent.name.startsWith('.claude')) continue;
      if (!ent.isDirectory() && !ent.isSymbolicLink()) continue;
      const p = join(home, ent.name);
      if (hasClaudeLayout(p) && notCodex(p)) found.push(p);
    }
  } catch {
    // $HOME 不可读（例如没有 home 的容器）：继续使用其他来源
  }
  for (const p of splitList(env.CLAUDE_CONFIG_DIR)) {
    const abs = expandHome(p, home);
    if (isDir(abs) && notCodex(abs)) found.push(abs);
  }
  for (const o of claudeOverrides(env.OFFICECREW_ACCOUNTS)) {
    if (typeof o.mountDir !== 'string') continue;
    if (hasClaudeLayout(o.mountDir) && notCodex(o.mountDir)) found.push(expandHome(o.mountDir, home));
  }
  const dirs = unique(found.map((p) => expandHome(p, home)));
  dirs.sort((a, b) => {
    const da = isDefaultDir(a, home) ? 0 : 1;
    const db = isDefaultDir(b, home) ? 0 : 1;
    return da - db || a.localeCompare(b);
  });
  return { dirs, codex: unique(codex.map((p) => expandHome(p, home))) };
}

const ALIAS_RE = /^\s*alias\s+([A-Za-z0-9_][A-Za-z0-9_.-]*)=(?:'([^']*)'|"((?:[^"\\]|\\.)*)")\s*(?:#.*)?$/;
/** 各工具 alias 的识别依据：被调用的命令和指向账号目录的变量。 */
const ALIAS_TOOLS: Record<Extract<Provider, 'claude' | 'codex'>, { invokes: RegExp; dir: RegExp }> = {
  claude: {
    invokes: /(?:^|[\s;&|(])(?:[\w.~/-]*\/)?claude(?=$|[\s;&|)])/,
    dir: /\bCLAUDE_CONFIG_DIR=(?:"([^"]*)"|'([^']*)'|([^\s;&|]+))/,
  },
  codex: {
    invokes: /(?:^|[\s;&|(])(?:[\w.~/-]*\/)?codex(?=$|[\s;&|)])/,
    dir: /\bCODEX_HOME=(?:"([^"]*)"|'([^']*)'|([^\s;&|]+))/,
  },
};

/**
 * 提取调用该工具（`claude` 或 `codex`）的 shell alias，以及账号目录（CLAUDE_CONFIG_DIR
 * 或 CODEX_HOME）。只考虑 `alias NAME='...'`（或使用双引号）形式的行；其他任何行都被忽略。
 */
export function parseToolAliases(text: string, home: string, tool: Provider): ClaudeAlias[] {
  if (tool !== 'claude' && tool !== 'codex') return [];
  const { invokes, dir: dirRe } = ALIAS_TOOLS[tool];
  const out: ClaudeAlias[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = ALIAS_RE.exec(line);
    if (!m) continue;
    const body = m[2] ?? m[3]?.replace(/\\(.)/g, '$1') ?? '';
    if (!invokes.test(body)) continue;
    const dir = dirRe.exec(body);
    const raw = dir ? (dir[1] ?? dir[2] ?? dir[3]) : undefined;
    out.push(raw ? { name: m[1], configDir: expandHome(raw, home) } : { name: m[1] });
  }
  return out;
}

/** 调用 `claude` 的 shell alias（见 parseToolAliases）。 */
export function parseClaudeAliases(text: string, home: string): ClaudeAlias[] {
  return parseToolAliases(text, home, 'claude');
}

/** 从用户的 shell 启动文件中读取该工具（默认 `claude`）的 alias。 */
export function readShellAliases(home: string, tool: Provider = 'claude'): ClaudeAlias[] {
  const out: ClaudeAlias[] = [];
  for (const f of RC_FILES) {
    try {
      out.push(...parseToolAliases(readFileSync(join(home, f), 'utf8'), home, tool));
    } catch {
      // 文件不存在或不可读
    }
  }
  return out;
}

/**
 * 为每个账号选择短标识：最短的 alias（最多 3 个字符）；并列时取先声明的。不带目录的
 * alias 属于默认账号（`defaultDir`；默认 $HOME/.claude）。
 */
export function shortcutsByDir(aliases: ClaudeAlias[], home: string, defaultDir: string = resolve(home, '.claude')): Map<string, string> {
  const best = new Map<string, string>();
  for (const a of aliases) {
    if (a.name.length > 3) continue;
    const dir = a.configDir ?? defaultDir;
    const cur = best.get(dir);
    if (cur === undefined || a.name.length < cur.length) best.set(dir, a.name);
  }
  return new Map([...best].map(([dir, name]) => [dir, name.toUpperCase()]));
}

interface GlobalConfigInfo {
  email?: string;
  organization?: string;
  cachedUsage?: unknown;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

/**
 * 值得显示的组织名称。个人账号会得到一个自动生成的名称
 * （"<邮箱>'s Organization"），既无信息量又仍是英文：因此被排除。
 */
export function meaningfulOrganization(organization: string | undefined, email: string | undefined): string | undefined {
  if (!organization) return undefined;
  const generic = /^(.+?)['’]s organi[sz]ation$/i.exec(organization.trim());
  if (generic && (!email || generic[1].trim().toLowerCase() === email.trim().toLowerCase() || generic[1].includes('@'))) return undefined;
  return organization;
}

/**
 * 从 Claude Code 的全局配置（默认账号为 $HOME/.claude.json，其他账号为 <dir>/.claude.json）
 * 中只读取账号标识和用量缓存。
 */
export function readGlobalConfig(dir: string, home: string): GlobalConfigInfo {
  const candidates = isDefaultDir(dir, home) ? [join(home, '.claude.json'), join(dir, '.claude.json')] : [join(dir, '.claude.json')];
  let fallback: GlobalConfigInfo | undefined;
  for (const file of candidates) {
    if (!existsSync(file)) continue;
    try {
      const j = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      const profile = j.oauthAccount && typeof j.oauthAccount === 'object' ? (j.oauthAccount as Record<string, unknown>) : undefined;
      const cache = j.cachedUsageUtilization && typeof j.cachedUsageUtilization === 'object' ? j.cachedUsageUtilization : undefined;
      const email = str(profile?.emailAddress);
      const info: GlobalConfigInfo = {
        email,
        organization: meaningfulOrganization(str(profile?.organizationName), email),
        cachedUsage: cache,
      };
      if (profile) return info;
      fallback ??= info;
    } catch {
      // JSON 无效（可能正在写入？）：尝试下一个候选文件
    }
  }
  return fallback ?? {};
}

function matchOverride(overrides: AccountOverride[], id: string, dir: string, home: string): AccountOverride | undefined {
  const norm = (p: unknown) => (typeof p === 'string' && p.trim() ? expandHome(p, home) : undefined);
  return (
    overrides.find((o) => o.id === id) ??
    overrides.find((o) => norm(o.mountDir) === dir) ??
    overrides.find((o) => norm(o.configDir) === dir)
  );
}

/** 账号 id（目录的 basename），若两个目录同名则加以区分。 */
export function accountIds(dirs: string[]): string[] {
  const seen = new Map<string, number>();
  return dirs.map((d) => {
    const base = basename(d) || d;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base}~${n}`;
  });
}

/**
 * 每个 config dir 一个账号，顺序与 `dirs` 完全一致。
 * `configDir` 是用于显示的路径（在 Docker 中为宿主机的路径，来自 OFFICECREW_ACCOUNTS）。
 */
export function detectAccounts(dirs: string[], opts: { home?: string; env?: NodeJS.ProcessEnv } = {}): DetectedAccount[] {
  const env = opts.env ?? process.env;
  const home = opts.home ?? (env.HOME || homedir());
  const overrides = claudeOverrides(env.OFFICECREW_ACCOUNTS);
  const shortcuts = shortcutsByDir(readShellAliases(home), home);
  const ids = accountIds(dirs);

  const partial = dirs.map((dir, i) => {
    const id = ids[i];
    const ov = matchOverride(overrides, id, resolve(dir), home);
    const cfg = readGlobalConfig(dir, home);
    return { dir, id, ov, cfg, short: str(ov?.short)?.slice(0, 3) ?? shortcuts.get(resolve(dir)) };
  });

  // 没有别名时：默认 ~/.claude 优先 C（与 Codex 的 X 对称），其余 A、B……且不与已用字母冲突。
  const used = new Set(partial.map((p) => p.short).filter((s): s is string => !!s));
  const fallbackShort = (dir: string) => {
    const prefer = isDefaultDir(dir, home) ? ['C'] : [];
    for (const letter of [...prefer, ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ']) {
      if (!used.has(letter)) {
        used.add(letter);
        return letter;
      }
    }
    return '?';
  };

  return partial.map((p, i) => {
    const short = p.short ?? fallbackShort(p.dir);
    const acc: DetectedAccount = {
      id: p.id,
      configDir: str(p.ov?.configDir) ?? p.dir,
      short,
      name: str(p.ov?.name) ?? defaultClaudeAccountName(short, dirs.length),
      color: str(p.ov?.color) ?? ACCOUNT_COLORS[i % ACCOUNT_COLORS.length],
    };
    const email = str(p.ov?.email) ?? p.cfg.email;
    const organization = meaningfulOrganization(str(p.ov?.organization) ?? p.cfg.organization, email);
    const plan = str(p.ov?.plan);
    const cachedUsage = p.ov?.cachedUsage ?? p.cfg.cachedUsage;
    if (email) acc.email = email;
    if (organization) acc.organization = organization;
    if (plan) acc.plan = plan;
    if (cachedUsage !== undefined) acc.cachedUsage = cachedUsage;
    return acc;
  });
}

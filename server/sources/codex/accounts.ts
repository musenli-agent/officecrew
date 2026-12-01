// Codex 的账号：每个账号一个 CODEX_HOME 目录（~/.codex、~/.codex-trabalho……）。纯 Node，不依赖
// 服务器：宿主机的 scripts/docker-up.ts 也会导入它（通过 tsx）。
//
// 发现：OFFICECREW_CODEX_DIRS（逗号分隔的列表）会替换一切；否则用 CODEX_HOME 和看起来像 Codex 目录的
// `$HOME/.codex*`（isCodexHome）。账号字母：shell 别名 `alias x='CODEX_HOME=... codex'`
// （没有 CODEX_HOME = 默认目录）；没有别名时，用一个与 Claude Code 不冲突的推导字母。颜色：取自
// 账号调色板，不重复 Claude Code 的。名称："Codex"（多个账号时是 "Codex X"）。套餐稍后
// 从会话文件（rate_limits.plan_type）得到。
//
// 隐私：**绝不**读取 `auth.json` 或 `config.toml`（只在 isCodexHome 中检查是否存在）；shell 文件里
// 只读 `alias X='... codex ...'` 这些行。在 Docker 中，宿主机把一切准备好的内容通过 OFFICECREW_ACCOUNTS
// 传过来（`provider: 'codex'`，带宿主机的 `configDir`：`codex queue` 就在那里运行）。
import { readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import {
  ACCOUNT_COLORS,
  accountIds,
  expandHome,
  isCodexHome,
  parseAccountOverrides,
  readShellAliases,
  shortcutsByDir,
  type AccountOverride,
  type DetectedAccount,
} from '../../accounts/detect';

function splitList(v: string | undefined): string[] {
  return (v ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

/** Codex 的默认目录：CODEX_HOME 或 $HOME/.codex。 */
export function defaultCodexHome(env: NodeJS.ProcessEnv, home: string): string {
  const raw = env.CODEX_HOME?.trim();
  return raw ? expandHome(raw, home) : join(home, '.codex');
}

/**
 * 被观察的 Codex 目录。OFFICECREW_CODEX_DIRS（逗号分隔的列表）替换自动检测并按原样生效（只需存在：
 * 刚创建的账号还没有会话）。否则用 CODEX_HOME 和通过 isCodexHome 的 `$HOME/.codex*`。顺序稳定：
 * 默认的在前，然后按字母序。
 */
export function discoverCodexDirs(env: NodeJS.ProcessEnv = process.env, home: string = env.HOME || homedir()): string[] {
  const override = splitList(env.OFFICECREW_CODEX_DIRS);
  if (override.length) return [...new Set(override.map((p) => expandHome(p, home)))].filter(isDir);
  const found: string[] = [];
  const main = defaultCodexHome(env, home);
  if (isCodexHome(main)) found.push(main);
  try {
    for (const ent of readdirSync(home, { withFileTypes: true })) {
      if (!ent.name.startsWith('.codex')) continue;
      if (!ent.isDirectory() && !ent.isSymbolicLink()) continue;
      const p = join(home, ent.name);
      if (isCodexHome(p)) found.push(p);
    }
  } catch {
    // $HOME 无法读取（例如没有 home 的容器）
  }
  const dirs = [...new Set(found.map((p) => expandHome(p, home)))];
  dirs.sort((a, b) => (a === main ? 0 : 1) - (b === main ? 0 : 1) || a.localeCompare(b));
  return dirs;
}

/** OFFICECREW_ACCOUNTS 中 Codex 账号的覆盖值（在 Docker 中来自宿主机）。 */
export function codexOverrides(raw: string | undefined): AccountOverride[] {
  return parseAccountOverrides(raw).filter((o) => o.provider === 'codex');
}

function matchOverride(overrides: AccountOverride[], id: string, dir: string, home: string): AccountOverride | undefined {
  const norm = (p: unknown) => (typeof p === 'string' && p.trim() ? expandHome(p, home) : undefined);
  return overrides.find((o) => norm(o.mountDir) === dir) ?? overrides.find((o) => norm(o.configDir) === dir) ?? overrides.find((o) => o.id === id);
}

/** 没有别名的账号的候选字母：后缀首字母（".codex-trabalho" → T）、X、Y、Z……以及整个字母表。 */
function letterCandidates(dir: string): string[] {
  const suffix = /^\.?codex[-_.]+([A-Za-z])/i.exec(basename(dir))?.[1]?.toUpperCase();
  const out = suffix ? [suffix] : [];
  out.push('X', 'Y', 'Z', 'W', 'V', 'U');
  for (let i = 0; i < 26; i++) out.push(String.fromCharCode(65 + i));
  return out;
}

export interface CodexDetectOptions {
  home?: string;
  env?: NodeJS.ProcessEnv;
  /** Claude Code 各账号已用过的字母和颜色（不再重复）。 */
  taken?: { shorts?: Iterable<string>; colors?: Iterable<string> };
}

/**
 * 每个 Codex 目录一个账号，顺序与 `dirs` **相同**。`configDir` 是用于显示和供 `codex queue`
 * 使用的路径（在 Docker 中是宿主机的，来自 OFFICECREW_ACCOUNTS）。没有邮箱（不读凭据就得不到），也没有
 * 套餐（来自会话文件）。
 */
export function detectCodexAccounts(dirs: string[], opts: CodexDetectOptions = {}): DetectedAccount[] {
  const env = opts.env ?? process.env;
  const home = opts.home ?? (env.HOME || homedir());
  const overrides = codexOverrides(env.OFFICECREW_ACCOUNTS);
  const shortcuts = shortcutsByDir(readShellAliases(home, 'codex'), home, defaultCodexHome(env, home));
  const ids = accountIds(dirs);
  const usedShorts = new Set([...(opts.taken?.shorts ?? [])].map((s) => s.toUpperCase()));
  const usedColors = new Set(opts.taken?.colors ?? []);

  const partial = dirs.map((dir, i) => {
    const ov = matchOverride(overrides, ids[i], resolve(dir), home);
    const short = str(ov?.short)?.slice(0, 3) ?? shortcuts.get(resolve(dir));
    return { dir, id: str(ov?.id) ?? ids[i], ov, short: short && !usedShorts.has(short.toUpperCase()) ? short : undefined };
  });
  for (const p of partial) if (p.short) usedShorts.add(p.short.toUpperCase());

  return partial.map((p) => {
    const short = p.short ?? letterCandidates(p.dir).find((l) => !usedShorts.has(l)) ?? '?';
    usedShorts.add(short.toUpperCase());
    let color = str(p.ov?.color);
    if (!color) {
      color = ACCOUNT_COLORS.find((c) => !usedColors.has(c)) ?? ACCOUNT_COLORS[usedColors.size % ACCOUNT_COLORS.length];
      usedColors.add(color);
    }
    const acc: DetectedAccount = {
      id: p.id,
      provider: 'codex',
      configDir: str(p.ov?.configDir) ?? p.dir,
      short,
      name: str(p.ov?.name) ?? (dirs.length > 1 ? `Codex ${short}` : 'Codex'),
      color,
    };
    const plan = str(p.ov?.plan);
    if (plan) acc.plan = plan;
    return acc;
  });
}

const PLAN_NAMES: Record<string, string> = {
  free: 'Free',
  go: 'Go',
  plus: 'Plus',
  pro: 'Pro',
  prolite: 'Pro Lite',
  promax: 'Pro Max',
  team: 'Team',
  business: 'Business',
  enterprise: 'Enterprise',
  edu: 'Edu',
  edu_plus: 'Edu Plus',
  edu_pro: 'Edu Pro',
};

/** 用于显示的 Codex `rate_limits.plan_type`（"plus"、"pro"、"self_serve_business_usage_based"……）。 */
export function codexPlanLabel(raw: unknown): string | undefined {
  const v = str(raw)?.toLowerCase();
  if (!v || v === 'unknown') return undefined;
  if (PLAN_NAMES[v]) return PLAN_NAMES[v];
  return v
    .split(/[_\s]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ')
    .slice(0, 40);
}

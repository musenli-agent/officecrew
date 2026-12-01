// 为 OpenAI Codex（CLI `codex` 和桌面应用）安装（或移除）OfficeCrew 的 hook。在“宿主机”上用 tsx 运行：
//
//   npm run codex:install     # 在 <CODEX_HOME>/hooks.json 中加入 OfficeCrew 的组（写入前先备份）
//   npm run codex:uninstall   # 只移除 OfficeCrew 的组（其他 hook 保留）
//   npm run codex:status      # 按目录显示这些组是否存在，以及 OfficeCrew 是否在响应
//   （选项：--dry-run、--conta <id>、--port <n>、--espera <s>）
//
// 该 hook（mod/officecrew-codex/hook.mjs）把 Codex 会话在做什么发给办公室（SessionStart、
// UserPromptSubmit、PreToolUse、PostToolUse、Stop、SubagentStart、SubagentStop、SessionEnd），并让你通过办公室批准或拒绝
// 审批请求（PermissionRequest）：Codex 最多等这个 hook 到配置的等待时间
//（默认 25 秒），若没有决定，就按终端里的常规审批继续。
//
// 目录：与服务端跟踪的 Codex 账户相同：OFFICECREW_CODEX_DIRS（逗号分隔的列表；
// 会整体替换）或 CODEX_HOME 以及 Codex 的 ~/.codex* 目录（isCodexHome）。Claude Code 的目录绝不会被触碰。
//
// 在 <目录>/hooks.json（{description?, hooks: {<事件>: [{matcher?, hooks: [handler]}]}}）中只有上述
// 事件的列表会变：在每个列表的“末尾”加入一个不带 matcher 的组，其中 handler 为
// {type: "command", command: 'node "<OfficeCrew>/mod/officecrew-codex/hook.mjs"', ...}。文件其余部分保持
// 原样。写入之前，会复制一份到 hooks.json.officecrew-backup-<日期>。
//
// 信任：Codex 只在你于 /hooks 中批准之后才运行新的或修改过的 hook，并按组的“位置”以及
// 事件、matcher 和 handler（command、timeout、async、statusMessage）的 hash 保存该批准
//（config.toml，[hooks.state."<hooks.json>:<事件>:<组>:<handler>"].trusted_hash）。因此安装器：
// - 绝不写入信任状态，也不改动 config.toml（批准由你在 /hooks 中完成）；
// - 总是“追加到末尾”，更新时在“同一位置”替换 OfficeCrew 的 handler：其他应用的组
//  （例如 Orca）绝不会改变位置或内容；
// - 使用不带选项的命令和固定值（端口和等待时间放在 ~/.officecrew/codex-hook.json，由 hook 读取）：
//   改端口不需要新的批准；改等待时间会改变 PermissionRequest 的 timeout，则需要批准。
// 再次运行不会重复（OfficeCrew 的组通过命令识别）。
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isClaudeDir } from '../server/accounts/detect';
import { discoverCodexDirs } from '../server/sources/codex/accounts';
import { quotePath, readSettings, tildify, writeSettings, type Settings } from './statusline-install';
import { tr } from '../shared/i18n';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const HOOK_SCRIPT = join(ROOT, 'mod', 'officecrew-codex', 'hook.mjs');
/** OfficeCrew 的 hook 通过命令中的脚本路径识别（仓库中的任意目录）。 */
const HOOK_MARK = /officecrew-codex[\\/]+hook\.mjs/;
export const DEFAULT_PORT = 8181;
export const DEFAULT_WAIT_S = 25;
export const MIN_WAIT_S = 5;
export const MAX_WAIT_S = 120;
/** 仅观察的事件：在后台运行（async），不拖慢会话。 */
export const OBSERVE_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop', 'SubagentStart', 'SubagentStop'] as const;
/** OfficeCrew 介入的所有事件。 */
export const EVENTS = [...OBSERVE_EVENTS, 'SessionEnd', 'PermissionRequest'] as const;
/** 观察事件的超时（hook 发送事件时的超时为 1.5 秒）。 */
export const OBSERVE_TIMEOUT_S = 5;
/** SessionEnd：Codex 总是在前台运行它，默认 1 秒（最大 3）。 */
export const SESSION_END_TIMEOUT_S = 1;
/** PermissionRequest 超时相对等待时间的余量（node 启动、事件和登记；hook 总是先放弃）。 */
export const PERMISSION_SLACK_S = 10;
export const STATUS_MESSAGE = tr('等待在 OfficeCrew 中回答…');
/** hook 读取的配置（端口和等待时间），位于 ~/.officecrew。 */
export const CONFIG_NAME = 'codex-hook.json';

/** hook 所需的最低 Node 版本（与 OfficeCrew 的 `engines` 一致，只取相关的部分：fetch 和 AbortSignal）。 */
export const MIN_NODE_MAJOR = 22;

const USAGE = tr(`用法：npm run codex:<install|uninstall|status> [-- 选项]

  install     向各 Codex 文件夹的 hooks.json 添加 OfficeCrew hooks（先备份）
  uninstall   移除各文件夹中的 OfficeCrew hooks（保留其他 hooks）
  status      检查 hooks 和 OfficeCrew 的响应状态

选项：
  --dry-run        预览修改，不写入文件
  --conta <id>     仅处理此账号的文件夹（例如 .codex）
  --port <n>       OfficeCrew 端口（默认：OFFICECREW_PORT 或 {0}）
  --espera <s>     Codex 等待你在 OfficeCrew 中回答的秒数，之后转到终端审批
                   （默认 {1} 秒，范围 {2} 至 {3}）
  --node <path>    运行 hooks 的 Node {4}+ 路径（默认使用登录 shell 的 \`node\`，需 {5}+；
                   否则使用 /opt/homebrew/bin、/usr/local/bin 或当前命令中的首个 {6}+）
  -h, --help       显示此帮助

文件夹：OFFICECREW_CODEX_DIRS（逗号分隔），或 CODEX_HOME 及 ~/.codex*。
安装后请在 Codex 的 /hooks 中批准 OfficeCrew hooks。`, [DEFAULT_PORT, DEFAULT_WAIT_S, MIN_WAIT_S, MAX_WAIT_S, MIN_NODE_MAJOR, MIN_NODE_MAJOR, MIN_NODE_MAJOR]);

// ---------------------------------------------------------------------------------------------
// 纯函数（在 server/test/codex-install.test.ts 中测试）
// ---------------------------------------------------------------------------------------------

type Rec = Record<string, unknown>;

function rec(v: unknown): Rec | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : undefined;
}

/**
 * `node "<hook>"`（或指定 Node 时的 `"<node>" "<hook>"`，见 chooseNode），不带选项：该命令会进入 Codex 的
 * 信任 hash。
 */
export function hookCommand(scriptPath: string, nodeBin?: string): string {
  return `${nodeBin ? quotePath(nodeBin) : 'node'} ${quotePath(scriptPath)}`;
}

/** `node --version` 所打印版本的主版本号（"v24.17.0" → 24）。 */
export function nodeMajor(version: string | undefined): number | undefined {
  const m = /^v?(\d+)\./.exec(version?.trim() ?? '');
  return m ? Number(m[1]) : undefined;
}

/**
 * hook 使用的 Node。Codex 通过 `$SHELL -lc` 运行 hook：这是一个“登录”shell，在 zsh 中它不读取 .zshrc（nvm 通常
 * 装在那里），因此它的 `node` 可能是另一个，而且很旧。`probe(undefined)` = 该 shell 中 `node` 的版本；
 * `probe(路径)` = 该二进制的版本。登录 shell 有 Node 22+：用 `node`（命令短，能扛过版本
 * 切换）。否则用第一个 22+ 的绝对路径候选；都没有：仍用 `node`，并给出警告。
 */
export function chooseNode(probe: (bin: string | undefined) => string | undefined, candidates: readonly string[]): { bin?: string; login?: string; chosen?: string } {
  const login = probe(undefined);
  if ((nodeMajor(login) ?? 0) >= MIN_NODE_MAJOR) return { login };
  for (const bin of candidates) {
    const v = probe(bin);
    if ((nodeMajor(v) ?? 0) >= MIN_NODE_MAJOR) return { bin, login, chosen: v };
  }
  return { login };
}

/** 某次等待对应的 PermissionRequest 超时（秒）。 */
export function permissionTimeout(waitS: number): number {
  return waitS + PERMISSION_SLACK_S;
}

/** OfficeCrew 针对某个事件的 handler，即 Codex 在 hooks.<事件>[].hooks[] 中读取的形式。 */
export function handlerFor(event: string, command: string, waitS: number): Rec {
  if (event === 'PermissionRequest') return { type: 'command', command, timeout: permissionTimeout(waitS), statusMessage: STATUS_MESSAGE };
  if (event === 'SessionEnd') return { type: 'command', command, timeout: SESSION_END_TIMEOUT_S };
  return { type: 'command', command, async: true, timeout: OBSERVE_TIMEOUT_S };
}

export function isOurHandler(h: unknown): boolean {
  const r = rec(h);
  return !!r && typeof r.command === 'string' && HOOK_MARK.test(r.command);
}

/** 键已排序的 JSON（用于比较 handler，而不依赖写入时的顺序）。 */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  const r = rec(v);
  if (!r) return JSON.stringify(v) ?? 'null';
  return `{${Object.keys(r)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonical(r[k])}`)
    .join(',')}}`;
}

/** 已安装命令中的脚本路径（双引号、单引号或不加引号）。 */
export function scriptPathOf(command: string): string | undefined {
  const m = /("[^"]*officecrew-codex[\\/]+hook\.mjs"|'(?:[^']|'\\'')*officecrew-codex[\\/]+hook\.mjs'|\S*officecrew-codex[\\/]+hook\.mjs)/.exec(command);
  if (!m) return undefined;
  const q = m[1];
  if (q.startsWith('"')) return q.slice(1, -1);
  if (q.startsWith("'")) return q.slice(1, -1).replace(/'\\''/g, "'");
  return q;
}

export type PlanAction =
  | { action: 'install'; file: Settings; message: string; /** 有新的或已改动的 hook 的事件（需在 /hooks 中批准）。 */ approve: string[] }
  | { action: 'uninstall'; file: Settings; message: string; /** 其他应用的组位置发生变化的事件。 */ shifted: string[] }
  | { action: 'none'; message: string }
  | { action: 'skip'; message: string };

/** `hooks`，转换成可编辑的格式（或不能修改的原因）。 */
function hooksOf(file: Settings): Rec | string {
  if (file.hooks !== undefined && !rec(file.hooks)) return tr('"hooks" 格式未知，未做修改');
  const hooks = rec(file.hooks) ?? {};
  for (const [event, list] of Object.entries(hooks)) {
    if (!Array.isArray(list)) return tr('"hooks.{0}" 格式未知，未做修改', [event]);
  }
  return hooks;
}

/** 组列表中 OfficeCrew 的 handler 位置（组, handler），按顺序。 */
function ourPositions(list: unknown[]): Array<{ g: number; h: number }> {
  const out: Array<{ g: number; h: number }> = [];
  list.forEach((g, gi) => {
    const hooks = rec(g)?.hooks;
    if (Array.isArray(hooks)) hooks.forEach((h, hi) => isOurHandler(h) && out.push({ g: gi, h: hi }));
  });
  return out;
}

/** “其他”应用的 handler 位置（组:handler），按顺序：这就是它们在 Codex 中的信任键。 */
function otherPositions(list: unknown[]): string {
  const out: string[] = [];
  list.forEach((g, gi) => {
    const hooks = rec(g)?.hooks;
    if (Array.isArray(hooks)) hooks.forEach((h, hi) => !isOurHandler(h) && out.push(`${gi}:${hi}`));
  });
  return out.join(',');
}

/** 移除指定位置上的 handler（从后往前，不打乱索引）；因此变空的组会被删除。 */
function removeAt(list: unknown[], positions: Array<{ g: number; h: number }>): unknown[] {
  const out = [...list];
  const byGroup = new Map<number, number[]>();
  for (const p of positions) byGroup.set(p.g, [...(byGroup.get(p.g) ?? []), p.h]);
  for (const g of [...byGroup.keys()].sort((a, b) => b - a)) {
    const group = rec(out[g])!;
    const drop = new Set(byGroup.get(g));
    const kept = (group.hooks as unknown[]).filter((_, i) => !drop.has(i));
    if (kept.length) out[g] = { ...group, hooks: kept };
    else out.splice(g, 1);
  }
  return out;
}

/**
 * 针对已读取的 hooks.json 给出安装计划（不写入任何内容）。某事件还没有 OfficeCrew：在列表“末尾”新建一个组。
 * 已有：若发生变化（仓库路径、等待时间），在原地替换 handler；重复的副本会被移除。
 */
export function planInstall(file: Settings, command: string, waitS: number): PlanAction {
  const parsed = hooksOf(file);
  if (typeof parsed === 'string') return { action: 'skip', message: parsed };
  const hooks: Rec = { ...parsed };
  const added: string[] = [];
  const updated: string[] = [];
  for (const event of EVENTS) {
    const handler = handlerFor(event, command, waitS);
    let list = [...((hooks[event] as unknown[] | undefined) ?? [])];
    const found = ourPositions(list);
    if (!found.length) {
      list.push({ hooks: [handler] });
      added.push(event);
    } else {
      const first = found[0];
      const group = rec(list[first.g])!;
      const handlers = [...(group.hooks as unknown[])];
      let changed = false;
      if (canonical(handlers[first.h]) !== canonical(handler)) {
        handlers[first.h] = handler;
        list[first.g] = { ...group, hooks: handlers };
        changed = true;
      }
      // 重复的副本（手工编辑造成）：hook 会运行两次。
      if (found.length > 1) {
        list = removeAt(list, found.slice(1));
        changed = true;
      }
      if (changed) updated.push(event);
    }
    hooks[event] = list;
  }
  if (!added.length && !updated.length) return { action: 'none', message: tr('已安装') };
  const parts = [added.length ? (updated.length ? tr('已安装到 {0}', [added.join(', ')]) : tr('已安装（{0} 个事件）', [added.length])) : '', updated.length ? tr('已更新 {0}', [updated.join(', ')]) : ''].filter(Boolean);
  return { action: 'install', file: { ...file, hooks }, message: parts.join('; '), approve: [...added, ...updated] };
}

/**
 * 移除计划：只移除 OfficeCrew 的 handler（以及因此变空的组；某事件的列表变空则删除，`hooks` 变空也删除）。
 * 原先位于 OfficeCrew 组“之后”的其他应用的组会上移一位：Codex 会要求在 /hooks 中重新批准它们（`shifted`）。
 */
export function planUninstall(file: Settings): PlanAction {
  const parsed = hooksOf(file);
  if (typeof parsed === 'string') return { action: 'skip', message: parsed };
  const hooks: Rec = { ...parsed };
  let removed = 0;
  const shifted: string[] = [];
  for (const [event, raw] of Object.entries(hooks)) {
    const list = raw as unknown[];
    const found = ourPositions(list);
    if (!found.length) continue;
    const next = removeAt(list, found);
    removed += found.length;
    // 有其他应用的 handler 位置变了（原先排在某个 OfficeCrew handler 之后）？
    if (otherPositions(list) !== otherPositions(next)) shifted.push(event);
    if (next.length) hooks[event] = next;
    else delete hooks[event];
  }
  if (!removed) return { action: 'none', message: tr('尚未安装') };
  const next: Settings = { ...file };
  if (Object.keys(hooks).length) next.hooks = hooks;
  else delete next.hooks;
  return { action: 'uninstall', file: next, message: tr('OfficeCrew hooks 已移除'), shifted };
}

export interface InstallState {
  /** OfficeCrew 的 handler 与预期一致的事件。 */
  ok: string[];
  /** OfficeCrew 的 handler 与之不同（另一个路径或另一个等待时间）的事件。 */
  outdated: string[];
  missing: string[];
  /** 已安装 handler 中的脚本路径。 */
  paths: string[];
}

/** hooks.json 中安装了什么（供 status 使用）。 */
export function installState(file: Settings, command: string, waitS: number): InstallState {
  const parsed = hooksOf(file);
  const hooks = typeof parsed === 'string' ? {} : parsed;
  const state: InstallState = { ok: [], outdated: [], missing: [], paths: [] };
  for (const event of EVENTS) {
    const list = (hooks[event] as unknown[] | undefined) ?? [];
    const found = ourPositions(list);
    if (!found.length) {
      state.missing.push(event);
      continue;
    }
    const group = rec(list[found[0].g])!;
    const h = rec((group.hooks as unknown[])[found[0].h])!;
    const path = typeof h.command === 'string' ? scriptPathOf(h.command) : undefined;
    if (path && !state.paths.includes(path)) state.paths.push(path);
    (canonical(h) === canonical(handlerFor(event, command, waitS)) && found.length === 1 ? state.ok : state.outdated).push(event);
  }
  return state;
}

/**
 * Codex 的目录：与服务器跟踪的“相同”目录（来自 Codex 源的 discoverCodexDirs：OFFICECREW_CODEX_DIRS，它会
 * 整体替换，或 CODEX_HOME 以及看起来像 Codex 的 ~/.codex* 目录；~/.codex 优先）。被误列的 Claude Code
 * 目录会被排除（`refused`）。
 */
export function discoverCodexHomes(env: NodeJS.ProcessEnv, home: string): { dirs: string[]; refused: string[] } {
  const dirs: string[] = [];
  const refused: string[] = [];
  for (const p of discoverCodexDirs(env, home)) (isClaudeDir(p) ? refused : dirs).push(p);
  return { dirs, refused };
}

// ---------------------------------------------------------------------------------------------
// 副作用（文件以及 OfficeCrew 的 /api/health）
// ---------------------------------------------------------------------------------------------

export interface HookConfig {
  port: number;
  permissionTimeoutS: number;
}

export interface RunOptions {
  command: 'install' | 'uninstall' | 'status';
  dryRun: boolean;
  /** 只处理此账户的目录（basename）。 */
  account?: string;
  port: number;
  waitS: number;
  /** --node：hook 使用的 Node，需为绝对路径（不提供则用 chooseNode）。 */
  node?: string;
}

export interface Health {
  permissions?: boolean;
  messages?: boolean;
  codexEvents?: boolean;
}

export interface RunContext {
  env: NodeJS.ProcessEnv;
  home: string;
  now: Date;
  hookPath: string;
  out: (line: string) => void;
  /** 查询 OfficeCrew 的 /api/health（测试会注入一个假的）。 */
  health?: (port: number) => Promise<Health | undefined>;
  /** 某个 Node 的版本（见 chooseNode）；为空 = 不查询，直接用 `node`（测试不运行 shell）。 */
  nodeProbe?: (bin: string | undefined) => string | undefined;
  /** 登录 shell 的 Node 过旧时的 Node 候选。 */
  nodeCandidates?: readonly string[];
}

class FatalError extends Error {}

export function parseArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): RunOptions | 'help' {
  let command: RunOptions['command'] | undefined;
  let dryRun = false;
  let account: string | undefined;
  const envPort = Number.parseInt(env.OFFICECREW_PORT ?? '', 10);
  let port = Number.isInteger(envPort) && envPort > 0 && envPort < 65_536 ? envPort : DEFAULT_PORT;
  let waitS = DEFAULT_WAIT_S;
  let node: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') return 'help';
    if (a === '--dry-run') dryRun = true;
    else if (a === '--conta') {
      account = argv[++i];
      if (!account) throw new FatalError(tr('--conta 需要账号文件夹名称（例如 .codex）。'));
    } else if (a === '--port') {
      port = Number(argv[++i]);
      if (!Number.isInteger(port) || port <= 0 || port >= 65_536) throw new FatalError(tr('--port 需要 1 到 65535 之间的数字。'));
    } else if (a === '--espera') {
      waitS = Number(argv[++i]);
      if (!Number.isInteger(waitS) || waitS < MIN_WAIT_S || waitS > MAX_WAIT_S) throw new FatalError(tr('--espera 需要 {0} 到 {1} 之间的秒数。', [MIN_WAIT_S, MAX_WAIT_S]));
    } else if (a === '--node') {
      node = argv[++i];
      if (!node || !isAbsolute(node)) throw new FatalError(tr('--node 需要 Node 22+ 的绝对路径（例如 /opt/homebrew/bin/node）。'));
    } else if ((a === 'install' || a === 'uninstall' || a === 'status') && !command) command = a;
    else throw new FatalError(tr(`未知选项：{0}

{1}`, [a, USAGE]));
  }
  if (!command) throw new FatalError(tr(`请指定操作：install、uninstall 或 status。

{0}`, [USAGE]));
  return { command, dryRun, account, port, waitS, ...(node ? { node } : {}) };
}

export function configPath(home: string): string {
  return join(home, '.officecrew', CONFIG_NAME);
}

/** hook 写入的配置（undefined = 不存在或无法解析）。 */
export function readHookConfig(home: string): Partial<HookConfig> | undefined {
  try {
    const j = rec(JSON.parse(readFileSync(configPath(home), 'utf8')));
    if (!j) return undefined;
    const out: Partial<HookConfig> = {};
    if (typeof j.port === 'number') out.port = j.port;
    if (typeof j.permissionTimeoutS === 'number') out.permissionTimeoutS = j.permissionTimeoutS;
    return out;
  } catch {
    return undefined;
  }
}

/** 若发生变化，写入 hook 配置。写入则返回 true。 */
function writeHookConfig(home: string, cfg: HookConfig): boolean {
  const cur = readHookConfig(home);
  if (cur?.port === cfg.port && cur.permissionTimeoutS === cfg.permissionTimeoutS) return false;
  mkdirSync(join(home, '.officecrew'), { recursive: true });
  writeFileSync(configPath(home), `${JSON.stringify(cfg, null, 2)}\n`, { mode: 0o644 });
  return true;
}

async function fetchHealth(port: number): Promise<Health | undefined> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1_500) });
    if (!res.ok) return undefined;
    return (await res.json()) as Health;
  } catch {
    return undefined;
  }
}

/** 对所有 Codex 目录执行该命令。返回退出码。 */
export async function run(opts: RunOptions, ctx: RunContext): Promise<number> {
  const { env, home, out } = ctx;
  const found = discoverCodexHomes(env, home);
  for (const p of found.refused) out(tr('! {0} 是 Claude Code 文件夹，不是 Codex 文件夹，已跳过。', [tildify(p, home)]));
  const dirs = opts.account ? found.dirs.filter((d) => basename(d) === opts.account) : found.dirs;
  if (!dirs.length) {
    out(
      opts.account
        ? tr('未找到名为 {0} 的 Codex 文件夹（找到的文件夹：{1}）。', [opts.account, found.dirs.map((d) => basename(d)).join(', ') || tr('无｜nenhuma')])
        : tr('未找到 Codex 文件夹（~/.codex 或 CODEX_HOME），其他位置可通过 OFFICECREW_CODEX_DIRS 指定。'),
    );
    return 1;
  }
  let nodeBin = opts.node;
  if (!nodeBin && ctx.nodeProbe) {
    const pick = chooseNode(ctx.nodeProbe, ctx.nodeCandidates ?? []);
    nodeBin = pick.bin;
    const login = pick.login ? `Node ${pick.login}` : tr('无 Node');
    if (pick.bin) out(tr('i 登录 shell（Codex 运行 hooks 的环境）使用 {0}，hook 需要 {1}+，将改用 {2}（{3}）。', [login, MIN_NODE_MAJOR, tildify(pick.bin, home), pick.chosen]));
    else if ((nodeMajor(pick.login) ?? 0) < MIN_NODE_MAJOR)
      out(tr('! 登录 shell（Codex 运行 hooks 的环境）使用 {0}，且未找到 Node {1}+，hooks 可能失败。请使用 --node <Node {2}+ 路径>。', [login, MIN_NODE_MAJOR, MIN_NODE_MAJOR]));
  }
  const command = hookCommand(ctx.hookPath, nodeBin);
  let failures = 0;
  let changed = 0;
  const approve = new Set<string>();
  for (const dir of dirs) {
    const file = join(dir, 'hooks.json');
    const label = `${basename(dir)} (${tildify(file, home)})`;
    const read = readSettings(file);
    if ('error' in read) {
      out(`✗ ${label}: ${read.error}`);
      failures++;
      continue;
    }
    if (opts.command === 'status') {
      const cfgWait = readHookConfig(home)?.permissionTimeoutS;
      const st = installState(read.settings, command, typeof cfgWait === 'number' ? cfgWait : opts.waitS);
      if (!st.ok.length && !st.outdated.length) {
        out(tr('• {0}：未安装', [label]));
        continue;
      }
      for (const p of st.paths) {
        if (resolve(p) === resolve(ctx.hookPath)) continue;
        const gone = !existsSync(p) ? tr('（该文件已不存在，hooks 将失败，办公室无法收到事件）') : '';
        out(tr('! {0}：hooks 指向 {1}{2}；请运行 npm run codex:install 更新', [label, p, gone]));
      }
      if (st.outdated.length) out(tr('! {0}：{1} 中的配置不符合预期；请运行 npm run codex:install 更新', [label, st.outdated.join(', ')]));
      if (st.missing.length) out(tr('! {0}：{1} 中缺少 hooks，请运行 npm run codex:install', [label, st.missing.join(', ')]));
      out(tr('• {0}：已安装 {1}/{2} 个事件', [label, st.ok.length + st.outdated.length, EVENTS.length]));
      continue;
    }
    const plan = opts.command === 'install' ? planInstall(read.settings, command, opts.waitS) : planUninstall(read.settings);
    if (plan.action === 'none') {
      out(`= ${label}: ${plan.message}`);
      continue;
    }
    if (plan.action === 'skip') {
      out(`✗ ${label}: ${plan.message}`);
      failures++;
      continue;
    }
    if (opts.dryRun) {
      out(tr('~ {0}：{1}（预览：未写入）', [label, plan.message]));
      out(`    hooks → ${JSON.stringify(plan.file.hooks ?? null)}`);
      continue;
    }
    try {
      const backup = writeSettings(file, plan.file, read.raw, ctx.now);
      out(`✓ ${label}: ${plan.message}${backup ? tr('· 备份于 {0}', [tildify(backup, home)]) : ''}`);
      changed++;
      if (plan.action === 'install') for (const e of plan.approve) approve.add(e);
      if (plan.action === 'uninstall' && plan.shifted.length) {
        out(tr('   OfficeCrew hooks 之后的其他应用 hooks（{0}）顺序已改变：', [plan.shifted.join(', ')]));
        out(tr('   Codex 会要求你在 /hooks 中重新批准它们。'));
      }
    } catch (err) {
      out(tr('✗ {0}：无法写入（{1}）', [label, (err as Error).message]));
      failures++;
    }
  }
  const cfgFile = tildify(configPath(home), home);
  if (opts.command === 'install') {
    const cfg: HookConfig = { port: opts.port, permissionTimeoutS: opts.waitS };
    if (opts.dryRun) out(tr('~ hook 配置（{0}）：端口 {1}，等待 {2} 秒（预览：未写入）', [cfgFile, cfg.port, cfg.permissionTimeoutS]));
    else {
      try {
        if (writeHookConfig(home, cfg)) out(tr('✓ hook 配置已写入 {0}（端口 {1}，等待 {2} 秒）', [cfgFile, cfg.port, cfg.permissionTimeoutS]));
        else out(tr('= hook 配置（{0}）：端口 {1}，等待 {2} 秒', [cfgFile, cfg.port, cfg.permissionTimeoutS]));
      } catch (err) {
        out(tr('✗ 无法写入 {0}（{1}）：hook 使用端口 {2}，等待 {3} 秒', [cfgFile, (err as Error).message, DEFAULT_PORT, DEFAULT_WAIT_S]));
        failures++;
      }
    }
  }
  if (opts.command === 'status') {
    const cfg = readHookConfig(home);
    out(
      cfg
        ? tr('hook 配置（{0}）：端口 {1}，等待 {2} 秒。', [cfgFile, cfg.port ?? DEFAULT_PORT, cfg.permissionTimeoutS ?? DEFAULT_WAIT_S])
        : tr('hook 配置（{0}）：缺失（hook 使用 OFFICECREW_PORT 或端口 {1}，等待 {2} 秒）。', [cfgFile, DEFAULT_PORT, DEFAULT_WAIT_S]),
    );
    const port = cfg?.port ?? opts.port;
    const health = await (ctx.health ?? fetchHealth)(port);
    if (!health) out(tr('http://127.0.0.1:{0} 的 OfficeCrew 未运行（停止期间 hooks 会立即退出，Codex 正常工作）。', [port]));
    else {
      const events = health.codexEvents ? tr('正在接收 Codex 事件') : tr('已运行，但无 Codex 数据源（事件会被忽略）');
      const perms = health.permissions ? tr('办公室审批已开启（需打开页面）') : tr('办公室审批已关闭（端口暴露到网络或 OFFICECREW_TERMINAL=0）');
      out(tr('http://127.0.0.1:{0} 的 OfficeCrew：{1}；{2}。', [port, events, perms]));
    }
    out(tr('信任：新建或修改的 hook 需经你批准后 Codex 才会运行，请在 Codex 的 /hooks 中检查。'));
  }
  if (opts.command === 'install' && opts.account && !opts.dryRun) {
    // 等待时间只存放在一个文件里，但 PermissionRequest 的 timeout 保存在每个 hooks.json 中：使用另一个等待时间的
    // 其他目录会提前截断 OfficeCrew 的 hook。
    const behind = found.dirs.filter((d) => {
      if (dirs.includes(d)) return false;
      const r = readSettings(join(d, 'hooks.json'));
      return !('error' in r) && installState(r.settings, command, opts.waitS).outdated.includes('PermissionRequest');
    });
    if (behind.length) {
      out(tr('! {0}：此处的 OfficeCrew 等待时间不同，请运行不带 --conta 的 npm run codex:install 统一配置。', [behind.map((d) => basename(d)).join(', ')]));
    }
  }
  if (opts.command === 'install' && approve.size && !opts.dryRun) {
    out('');
    out(tr('完成。还差一步：打开 Codex，在 /hooks 中批准 OfficeCrew hooks（Codex 仅在你批准后'));
    out(tr('才会运行新建或修改的 hook）。在浏览器中打开 OfficeCrew 后，Codex 会话会显示在'));
    out(tr('办公室中，审批请求最多等待你 {0} 秒，然后交回终端。', [opts.waitS]));
    if (approve.has('PermissionRequest') && approve.size < EVENTS.length) {
      out(tr('（等待时间或 OfficeCrew 路径已变更：请在 /hooks 中重新批准修改后的 hooks。）'));
    }
    out(tr('撤销：npm run codex:uninstall'));
  }
  if (opts.command === 'uninstall' && changed) out(tr('~/.officecrew/codex-hook.json 配置将保留（仅 hook 读取）。'));
  return failures ? 1 : 0;
}

/** 某个 Node 的版本：Codex 登录 shell 的（`$SHELL -lc`，bin 为空）或某个路径的。失败 = undefined。 */
function probeNode(bin: string | undefined): string | undefined {
  try {
    const opts = { encoding: 'utf8' as const, timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] as ['ignore', 'pipe', 'ignore'] };
    const out = bin ? execFileSync(bin, ['--version'], opts) : execFileSync(process.env.SHELL || '/bin/sh', ['-lc', 'node --version'], opts);
    return out.trim().split('\n').pop();
  } catch {
    return undefined;
  }
}

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed === 'help') {
    console.log(USAGE);
    return;
  }
  const home = process.env.HOME || homedir();
  process.exitCode = await run(parsed, {
    env: process.env,
    home,
    now: new Date(),
    hookPath: HOOK_SCRIPT,
    out: (l) => console.log(l),
    nodeProbe: probeNode,
    nodeCandidates: ['/opt/homebrew/bin/node', '/usr/local/bin/node', process.execPath],
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err: unknown) => {
    console.error(err instanceof FatalError ? tr('[codex] 错误：{0}', [err.message]) : tr('[codex] 意外错误：{0}', [String(err)]));
    process.exitCode = 1;
  });
}

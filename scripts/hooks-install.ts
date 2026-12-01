// 为每个 Claude Code 账户安装（或移除）OfficeCrew 的权限 hook。在“宿主机”上用 tsx 运行：
//
//   npm run hooks:install     # 在 <账户>/settings.json 中加入 PermissionRequest hook（写入前先备份）
//   npm run hooks:uninstall   # 只移除 OfficeCrew 的 hook（你自己的 hook 保留）
//   npm run hooks:status      # 按账户显示是否已安装，以及 OfficeCrew 是否在响应请求
//   （选项：--dry-run、--node <路径>、--port <n>、--timeout <秒>）
//
// 在 Claude Code 2.1.287+ 中，同一个 hook 已随本仓库 marketplace 的 `officecrew-permissoes` 插件提供
//（mod/officecrew-permissoes，它运行“同一个”脚本）；这个安装器保留给更早的版本，
// 以及用于清除旧安装。
//
// 该 hook（mod/officecrew-permissoes/hooks/permission-hook.mjs）让你通过办公室批准或拒绝权限
// 请求（"Do you want to…"）：Claude Code 仍会在终端显示对话框，以你先回答的为准。OfficeCrew 未运行
// 或没有打开任何页面时，hook 会立刻退出，一切照旧。
//
// 在 <账户>/settings.json 中只有 hooks.PermissionRequest 列表会变：加入一个 {matcher: "*", hooks:
// [{type: "command", command: 'node "<OfficeCrew>/mod/officecrew-permissoes/hooks/permission-hook.mjs"', timeout,
// statusMessage}]} 组（其余 hook 和键保持原样）。写入之前，会复制一份到
// settings.json.officecrew-backup-<日期>。再次运行会更新路径/选项而不会重复（并替换
// 0.3 之前的旧路径 scripts/permission-hook.mjs，以及旧名称 mod/officecrew-permissoes/ 的路径）。
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { discoverClaudeDirs } from '../server/accounts/detect';
import { detectNodeCommand, quotePath, readSettings, tildify, writeSettings, type Settings } from './statusline-install';
import { tr } from '../shared/i18n';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const HOOK_SCRIPT = join(ROOT, 'mod', 'officecrew-permissoes', 'hooks', 'permission-hook.mjs');
/** 0.2 之前脚本所在的位置（旧安装指向这里；status 会提示并让你重新安装）。 */
export const LEGACY_HOOK_SCRIPT = join(ROOT, 'scripts', 'permission-hook.mjs');
/**
 * hook 通过“文件名”识别，与所在目录无关：这样旧路径（scripts/）、旧名称的路径
 *（mod/officecrew-permissoes/hooks/，已不存在）和新路径（mod/officecrew-permissoes/hooks/）都算作
 * “我们的”，install/uninstall 会替换或移除其中任意一个。
 */
const HOOK_NAME = 'permission-hook.mjs';
const EVENT = 'PermissionRequest';
export const DEFAULT_PORT = 8181;
export const DEFAULT_TIMEOUT_S = 300;
/** Claude Code 超时相对 hook 超时的余量（hook 总是先放弃）。 */
const TIMEOUT_SLACK_S = 30;
export const STATUS_MESSAGE = tr('等待在 OfficeCrew 中回答');

const USAGE = tr(`用法：npm run hooks:<install|uninstall|status> [-- 选项]

  install     为各账号添加 OfficeCrew 权限 hook（备份 settings.json）
  uninstall   移除 OfficeCrew hook（保留其他 hooks）
  status      检查 hook 安装状态和 OfficeCrew 请求处理状态

选项：
  --dry-run        预览修改，不写入文件
  --node <cmd>     hook 使用的 Node 命令（默认从 PATH 检测）
  --port <n>       OfficeCrew 端口（默认 OFFICECREW_PORT 或 {0}）
  --timeout <s>    hook 等待你在 OfficeCrew 中回答的时长，之后交回终端
                   （默认 {1} 秒）
  -h, --help       显示此帮助

账号：与服务器相同（包含 projects/ 或 sessions/ 的 ~/.claude*、CLAUDE_CONFIG_DIR 或
OFFICECREW_CLAUDE_DIRS）。`, [DEFAULT_PORT, DEFAULT_TIMEOUT_S]);

// ---------------------------------------------------------------------------------------------
// 纯函数（在 server/test/hooks-install.test.ts 中测试）
// ---------------------------------------------------------------------------------------------

export interface HookOptions {
  port: number;
  timeoutS: number;
}

type Rec = Record<string, unknown>;

function rec(v: unknown): Rec | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : undefined;
}

/** `node "<hook>"`，仅当与默认值不同时才带 --port/--timeout。 */
export function hookCommand(nodeCmd: string, scriptPath: string, o: HookOptions): string {
  const node = /^[\w@%+=:,./~-]+$/.test(nodeCmd) ? nodeCmd : quotePath(nodeCmd);
  let cmd = `${node} ${quotePath(scriptPath)}`;
  if (o.port !== DEFAULT_PORT) cmd += ` --port ${o.port}`;
  if (o.timeoutS !== DEFAULT_TIMEOUT_S) cmd += ` --timeout ${o.timeoutS}`;
  return cmd;
}

/** Claude Code 在 hooks.PermissionRequest[].hooks[] 中读取到的 hook 形式。 */
export function hookEntry(command: string, o: HookOptions): Rec {
  return { type: 'command', command, timeout: o.timeoutS + TIMEOUT_SLACK_S, statusMessage: STATUS_MESSAGE };
}

export function isOurHook(h: unknown): boolean {
  const r = rec(h);
  return !!r && typeof r.command === 'string' && r.command.includes(HOOK_NAME);
}

export type PlanAction =
  | { action: 'install'; settings: Settings; message: string }
  | { action: 'uninstall'; settings: Settings; message: string }
  | { action: 'none'; message: string }
  | { action: 'skip'; message: string };

/** hooks 和 hooks.PermissionRequest，转换成可编辑的格式（或不能修改的原因）。 */
function eventList(settings: Settings): { hooks: Rec; list: unknown[] } | string {
  if (settings.hooks !== undefined && !rec(settings.hooks)) return tr('"hooks" 格式未知，未做修改');
  const hooks = rec(settings.hooks) ?? {};
  if (hooks[EVENT] !== undefined && !Array.isArray(hooks[EVENT])) return tr('"hooks.{0}" 格式未知，未做修改', [EVENT]);
  return { hooks, list: (hooks[EVENT] as unknown[] | undefined) ?? [] };
}

/** 去掉 OfficeCrew 的 hook 之后的列表（变空的组会被移除）；`removed` = 移除了几个。 */
function withoutOurs(list: unknown[]): { list: unknown[]; removed: number } {
  let removed = 0;
  const out: unknown[] = [];
  for (const g of list) {
    const group = rec(g);
    if (!group || !Array.isArray(group.hooks)) {
      out.push(g);
      continue;
    }
    const kept = group.hooks.filter((h) => !isOurHook(h));
    removed += group.hooks.length - kept.length;
    if (kept.length === group.hooks.length) out.push(g);
    else if (kept.length) out.push({ ...group, hooks: kept });
  }
  return { list: out, removed };
}

/** 针对已读取的 settings.json 给出安装计划（不写入任何内容）。 */
export function planInstall(settings: Settings, entry: Rec): PlanAction {
  const ev = eventList(settings);
  if (typeof ev === 'string') return { action: 'skip', message: ev };
  const mine = ev.list.flatMap((g) => {
    const group = rec(g);
    return group && Array.isArray(group.hooks) ? group.hooks.filter(isOurHook).map((h) => ({ group, hook: h as Rec })) : [];
  });
  const matchAll = (m: unknown) => m === undefined || m === '' || m === '*';
  if (mine.length === 1 && matchAll(mine[0].group.matcher) && JSON.stringify(mine[0].hook) === JSON.stringify(entry)) {
    return { action: 'none', message: tr('已安装') };
  }
  const rest = withoutOurs(ev.list).list;
  const next: Settings = { ...settings, hooks: { ...ev.hooks, [EVENT]: [...rest, { matcher: '*', hooks: [entry] }] } };
  return { action: 'install', settings: next, message: mine.length ? tr('已更新（OfficeCrew 路径、Node 路径或选项变更）') : tr('已安装｜instalado') };
}

/** 移除计划：只移除 OfficeCrew 的 hook（以及因此变空的内容）。 */
export function planUninstall(settings: Settings): PlanAction {
  const ev = eventList(settings);
  if (typeof ev === 'string') return { action: 'skip', message: ev };
  const { list, removed } = withoutOurs(ev.list);
  if (!removed) return { action: 'none', message: tr('尚未安装') };
  const hooks: Rec = { ...ev.hooks };
  if (list.length) hooks[EVENT] = list;
  else delete hooks[EVENT];
  const next: Settings = { ...settings };
  if (Object.keys(hooks).length) next.hooks = hooks;
  else delete next.hooks;
  return { action: 'uninstall', settings: next, message: tr('OfficeCrew hook 已移除') };
}

/** 该账户中已安装的 OfficeCrew hook（第一个），或 undefined。 */
export function installedHook(settings: Settings): Rec | undefined {
  const ev = eventList(settings);
  if (typeof ev === 'string') return undefined;
  for (const g of ev.list) {
    const hooks = rec(g)?.hooks;
    if (!Array.isArray(hooks)) continue;
    const h = hooks.find(isOurHook);
    if (h) return h as Rec;
  }
  return undefined;
}

/** 已安装命令中的脚本路径（双引号、单引号或不加引号）。 */
export function scriptPathOf(command: string): string | undefined {
  const m = /("[^"]*permission-hook\.mjs"|'(?:[^']|'\\'')*permission-hook\.mjs'|\S*permission-hook\.mjs)/.exec(command);
  if (!m) return undefined;
  const q = m[1];
  if (q.startsWith('"')) return q.slice(1, -1);
  if (q.startsWith("'")) return q.slice(1, -1).replace(/'\\''/g, "'");
  return q;
}

// ---------------------------------------------------------------------------------------------
// 副作用（文件以及 OfficeCrew 的 /api/health）
// ---------------------------------------------------------------------------------------------

export interface RunOptions extends HookOptions {
  command: 'install' | 'uninstall' | 'status';
  dryRun: boolean;
  nodeCmd?: string;
}

export interface RunContext {
  env: NodeJS.ProcessEnv;
  home: string;
  now: Date;
  hookPath: string;
  out: (line: string) => void;
  /** 查询 OfficeCrew 的 /api/health（测试会注入一个假的）。 */
  health?: (port: number) => Promise<{ permissions?: boolean } | undefined>;
}

class FatalError extends Error {}

export function parseArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): RunOptions | 'help' {
  let command: RunOptions['command'] | undefined;
  let dryRun = false;
  let nodeCmd: string | undefined;
  const envPort = Number.parseInt(env.OFFICECREW_PORT ?? '', 10);
  let port = Number.isInteger(envPort) && envPort > 0 && envPort < 65_536 ? envPort : DEFAULT_PORT;
  let timeoutS = DEFAULT_TIMEOUT_S;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') return 'help';
    if (a === '--dry-run') dryRun = true;
    else if (a === '--node') {
      nodeCmd = argv[++i];
      if (!nodeCmd) throw new FatalError(tr('--node 需要路径。'));
    } else if (a === '--port') {
      port = Number(argv[++i]);
      if (!Number.isInteger(port) || port <= 0 || port >= 65_536) throw new FatalError(tr('--port 需要 1 到 65535 之间的数字。'));
    } else if (a === '--timeout') {
      timeoutS = Number(argv[++i]);
      if (!Number.isInteger(timeoutS) || timeoutS < 5 || timeoutS > 86_400) throw new FatalError(tr('--timeout 需要 5 至 86400 秒（24 小时）之间的数值。'));
    } else if ((a === 'install' || a === 'uninstall' || a === 'status') && !command) command = a;
    else throw new FatalError(tr(`未知选项：{0}

{1}`, [a, USAGE]));
  }
  if (!command) throw new FatalError(tr(`请指定操作：install、uninstall 或 status。

{0}`, [USAGE]));
  return { command, dryRun, nodeCmd, port, timeoutS };
}

async function fetchHealth(port: number): Promise<{ permissions?: boolean } | undefined> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1_500) });
    if (!res.ok) return undefined;
    return (await res.json()) as { permissions?: boolean };
  } catch {
    return undefined;
  }
}

/** 对所有账户执行该命令。返回退出码。 */
export async function run(opts: RunOptions, ctx: RunContext): Promise<number> {
  const { env, home, out } = ctx;
  const dirs = discoverClaudeDirs(env, home);
  if (!dirs.length) {
    out(tr('未找到 Claude Code 账号（包含 projects/ 或 sessions/ 的 ~/.claude*）。其他位置请使用 OFFICECREW_CLAUDE_DIRS。'));
    return 1;
  }
  const nodeCmd = opts.nodeCmd ?? detectNodeCommand(env, home);
  const entry = hookEntry(hookCommand(nodeCmd, ctx.hookPath, opts), opts);
  let failures = 0;
  let changed = 0;
  for (const dir of dirs) {
    const file = join(dir, 'settings.json');
    const label = `${basename(dir)} (${tildify(file, home)})`;
    const read = readSettings(file);
    if ('error' in read) {
      out(`✗ ${label}: ${read.error}`);
      failures++;
      continue;
    }
    if (opts.command === 'status') {
      const h = installedHook(read.settings);
      if (!h) {
        out(tr('• {0}：未安装', [label]));
        continue;
      }
      const path = typeof h.command === 'string' ? scriptPathOf(h.command) : undefined;
      if (path && resolve(path) !== resolve(ctx.hookPath)) {
        const gone = !existsSync(path) ? tr('（该文件已不存在，hook 将失败，仅以终端回答为准）') : '';
        out(tr('! {0}：hook 指向 {1}{2}；请运行 npm run hooks:install 更新', [label, path, gone]));
      }
      out(tr('• {0}：已安装（{1}；超时 {2} 秒）', [label, String(h.command), String(h.timeout ?? '?')]));
      continue;
    }
    const plan = opts.command === 'install' ? planInstall(read.settings, entry) : planUninstall(read.settings);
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
      out(`    hooks.${EVENT} → ${JSON.stringify(rec(plan.settings.hooks)?.[EVENT] ?? null)}`);
      continue;
    }
    try {
      const backup = writeSettings(file, plan.settings, read.raw, ctx.now);
      out(`✓ ${label}: ${plan.message}${backup ? tr('· 备份于 {0}', [tildify(backup, home)]) : ''}`);
      changed++;
    } catch (err) {
      out(tr('✗ {0}：无法写入（{1}）', [label, (err as Error).message]));
      failures++;
    }
  }
  if (opts.command === 'status') {
    const health = await (ctx.health ?? fetchHealth)(opts.port);
    if (!health) out(tr('http://127.0.0.1:{0} 的 OfficeCrew 未运行（停止期间 hook 立即退出，终端正常工作）。', [opts.port]));
    else if (health.permissions) out(tr('http://127.0.0.1:{0} 的 OfficeCrew 正在处理权限请求（需打开页面）。', [opts.port]));
    else out(tr('http://127.0.0.1:{0} 的 OfficeCrew 已运行，但办公室回复已关闭（端口暴露到网络或 OFFICECREW_TERMINAL=0）。', [opts.port]));
  }
  if (opts.command === 'install' && changed) {
    out('');
    out(tr('完成。在浏览器打开 OfficeCrew 后，权限请求将显示在办公室中，你可以'));
    out(tr('在此批准或拒绝；终端对话框仍然打开，以最先收到的回答为准。'));
    out(tr('已打开的会话通常会自动重新加载 settings.json，否则请重开会话。'));
    out(tr('撤销：npm run hooks:uninstall'));
  }
  return failures ? 1 : 0;
}

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed === 'help') {
    console.log(USAGE);
    return;
  }
  const home = process.env.HOME || homedir();
  process.exitCode = await run(parsed, { env: process.env, home, now: new Date(), hookPath: HOOK_SCRIPT, out: (l) => console.log(l) });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err: unknown) => {
    console.error(err instanceof FatalError ? tr('[hooks] 错误：{0}', [err.message]) : tr('[hooks] 意外错误：{0}', [String(err)]));
    process.exitCode = 1;
  });
}

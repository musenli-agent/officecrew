// 为每个 Claude Code 账户安装（或移除）OfficeCrew 的 mod。在“宿主机”上用 tsx 运行：
//
//   npm run mod:install      # marketplace "officecrew"（本目录）+ 插件 officecrew、officecrew-permissoes 和
//                            # officecrew-mensagens
//   npm run mod:uninstall    # 从每个账户移除这三个插件和 marketplace
//   npm run mod:status       # 按账户显示：marketplace、插件（及版本）以及旧方式的残留
//   （选项：--sem-permissoes、--sem-mensagens、--conta <目录>、--dry-run、--claude <命令>）
//
// 一切都通过 Claude Code 自己的 CLI（`claude plugin ...`），并在每个账户上带着该账户的
// CLAUDE_CONFIG_DIR 运行一次，与 shell 快捷方式（`alias d='CLAUDE_CONFIG_DIR=... claude'`）相同。这样
// 写入登记信息的是 Claude Code 本身（settings.json 中的 enabledPlugins 和 extraKnownMarketplaces、
// <账户>/plugins/*.json），使用它自己的格式：本脚本不修改这些字段。
//
// marketplace 就是“本”目录（仓库根目录的 .claude-plugin/marketplace.json），以本地目录方式
// 添加：Claude Code 直接从 mod/ 下的文件夹加载插件，不做复制。`git pull` 之后，新的
// 会话（或 /reload-plugins）就会运行新代码；`claude plugin update` 会修正登记的版本
//（`npm run docker:up` 会为已安装者自动完成这一步）。
//
// 通过办公室发消息（officecrew-mensagens，即以你的名义向会话输入的插件）：默认一起安装；
// 加 --sem-mensagens 则排除在外，已安装的会保留（就像权限插件在 --sem-permissoes 下那样）。
// docker:up 绝不自行安装它：在装有 mod 但没有它的账户上，只给出运行 mod:install 的提示。
//
// 旧方式的迁移：mod 把用量写入与 statusline tap（usage:install）相同的文件，而权限插件
// 做的事与 settings hook PermissionRequest（hooks:install）相同。安装时，两者都会通过旧安装器的函数
// 从账户的 settings.json 中移除（带备份），以免重复采集用量或重复应答同一个
// 请求。使用 --sem-permissoes 时，旧 hook 保持原样。
//
// 旧名称（OfficeCrew，直到 1.0.0）：install 会在添加 officecrew 之前，移除插件 officecrew 和 officecrew-permissoes
// 以及 marketplace officecrew（就是本目录，用的是清单中已不存在的名称），并把
// ~/.officecrew 迁移到 ~/.officecrew。uninstall 也会移除它们，status 会显示它们，docker:up 只做提示。
//
// 状态（以及每个账户的计划）：来自 `claude plugin list --json` 和 `claude plugin marketplace list --json`，
// 这些已文档化的输出已经处理了作用域、启用/禁用和 CLAUDE_CODE_PLUGIN_CACHE_DIR。
// <账户>/plugins/installed_plugins.json 和 known_marketplaces.json 是 Claude Code 的内部文件，格式
// 可能变化（前者已是版本 2）。
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { discoverClaudeDirs, expandHome, isDefaultDir } from '../server/accounts/detect';
import { LEGACY_NAME } from '../server/legacy';
import { DEFAULT_PORT, installedHook, planUninstall as planHookUninstall } from './hooks-install';
import {
  formatAge,
  isTapCommand,
  migrateLegacyState,
  planUninstall as planTapUninstall,
  readSettings,
  tildify,
  usageDirOf,
  writeSettings,
  type Settings,
} from './statusline-install';
import { tr } from '../shared/i18n';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** 市场名称，位于 .claude-plugin/marketplace.json（与 mod/ 的约定）。 */
export const MARKETPLACE = 'officecrew';
/** 该 mod：套餐用量、终端里“需要你处理”的提醒以及 /officecrew。 */
export const MOD_PLUGIN = `officecrew@${MARKETPLACE}`;
/** 通过办公室回答的 settings hook PermissionRequest，打包成插件。 */
export const PERMISSIONS_PLUGIN = `officecrew-permissoes@${MARKETPLACE}`;
/** 通过办公室发消息：把你输入的文本以你的身份送到会话。 */
export const MESSAGES_PLUGIN = `officecrew-mensagens@${MARKETPLACE}`;
/** OfficeCrew 的插件，按输出顺序（状态、移除、更新）。 */
export const PLUGINS = [MOD_PLUGIN, PERMISSIONS_PLUGIN, MESSAGES_PLUGIN] as const;
/** 旧名称的 marketplace（OfficeCrew，直到 1.0.0）：同一个目录，以它当时的名称注册。 */
export const LEGACY_MARKETPLACE = LEGACY_NAME;
/** 由它带来的插件（mod 和权限插件，使用旧名称）。 */
export const LEGACY_PLUGINS = [`${LEGACY_NAME}@${LEGACY_MARKETPLACE}`, `${LEGACY_NAME}-permissoes@${LEGACY_MARKETPLACE}`] as const;
/** 第一个会加载 mod 的 Claude Code（终端）版本。 */
export const MIN_CLAUDE_VERSION = '2.1.287';
/** 插件总是安装到用户作用域：在该账户的所有项目中都生效。 */
const SCOPE = 'user';
/** 每次调用 CLI 的最长时间（添加/更新一个本地目录只需几秒）。 */
const CLI_TIMEOUT_MS = 120_000;

const USAGE = tr('Uso: npm run mod:<install|uninstall|status> [-- opções]\n\n  install     instala o mod do OfficeCrew no Claude Code de cada conta (marketplace desta pasta + plugins)\n              e tira o que ele substitui: o tap de statusline e o hook de permissão antigos e o mod do\n              nome antigo (officecrew)\n  uninstall   tira os plugins e o marketplace do OfficeCrew de cada conta (e os do nome antigo, se sobraram)\n  status      mostra, por conta, o marketplace, os plugins (e versões) e o que sobrou do jeito antigo\n\nOpções:\n  --sem-permissoes   não instala o plugin de responder permissões pelo escritório (e mantém o hook antigo)\n  --sem-mensagens    não instala o plugin de mandar mensagens pelo escritório (um já instalado continua)\n  --conta <pasta>    só esta conta (ex.: --conta ~/.claude-conta2); pode repetir\n  --dry-run          mostra o que faria, sem instalar nem gravar nada\n  --claude <cmd>     comando do Claude Code (padrão: claude, do PATH)\n  -h, --help         mostra esta ajuda\n\nPrecisa do Claude Code {0} ou mais novo. Em versões anteriores, use o jeito antigo:\nnpm run usage:install (uso ao vivo) e npm run hooks:install (responder permissões); mandar mensagens pelo\nescritório só existe com o mod.\n\nContas: as mesmas do servidor (~/.claude* com projects/ ou sessions/, CLAUDE_CONFIG_DIR ou\nOFFICECREW_CLAUDE_DIRS). Uso capturado em OFFICECREW_USAGE_DIR (padrão ~/.officecrew/usage).', [MIN_CLAUDE_VERSION]);

// ---------------------------------------------------------------------------------------------
// Claude Code 的 CLI（可注入：测试从不调用真正的那个）
// ---------------------------------------------------------------------------------------------

export interface ClaudeResult {
  /** 退出码（连运行都没运行或被杀掉时为 null）。 */
  code: number | null;
  stdout: string;
  stderr: string;
  /** 启动进程时失败（例如 `claude` 不在 PATH 中）。 */
  error?: string;
}

/** 用给定的环境运行 `claude <args>`（账户的 CLAUDE_CONFIG_DIR 就放在其中）。 */
export type ClaudeRunner = (args: string[], env: NodeJS.ProcessEnv) => ClaudeResult;

/** 真正的 runner。stdin 已关闭：不会有什么在终端里等待回答。 */
export function makeClaudeRunner(cmd = 'claude'): ClaudeRunner {
  return (args, env) => {
    const r = spawnSync(cmd, args, { env, encoding: 'utf8', timeout: CLI_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'] });
    if (r.error) {
      const code = (r.error as NodeJS.ErrnoException).code;
      const error = code === 'ENOENT' ? tr('o comando "{0}" não foi encontrado no PATH', [cmd]) : code === 'ETIMEDOUT' ? tr('"{0} {1}" não terminou em {2} s', [cmd, args.join(' '), CLI_TIMEOUT_MS / 1000]) : r.error.message;
      return { code: null, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error };
    }
    return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };
}

/**
 * 账户的 CLI 环境。默认账户（~/.claude）运行时“不带”CLAUDE_CONFIG_DIR，与直接运行 `claude` 相同：
 * 若该变量指向 ~/.claude，Claude Code 就会改用 ~/.claude/.claude.json 而不是
 * ~/.claude.json。而继承来的变量（例如在另一个账户的会话里运行）绝不会泄漏出去。
 */
export function accountEnv(env: NodeJS.ProcessEnv, dir: string, home: string): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env };
  if (isDefaultDir(dir, home)) delete out.CLAUDE_CONFIG_DIR;
  else out.CLAUDE_CONFIG_DIR = dir;
  return out;
}

// ---------------------------------------------------------------------------------------------
// 纯函数（在 server/test/mod-install.test.ts 中测试）
// ---------------------------------------------------------------------------------------------

type Rec = Record<string, unknown>;

function rec(v: unknown): Rec | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : undefined;
}

/** "2.1.293 (Claude Code)" → [2, 1, 293]. */
export function parseVersion(text: string): [number, number, number] | undefined {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(text);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

export function versionAtLeast(version: string, min: string): boolean {
  const a = parseVersion(version);
  const b = parseVersion(min);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
}

/** 去掉终端的颜色代码。 */
function stripAnsi(s: string): string {
  return s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
}

/**
 * 宽松地解析 CLI 输出的 JSON：整段输出，或从第一个以 JSON 开头的行开始（它之前可能有警告），
 * 或只用最后一行（各操作的 `--json` 结果格式）。都不行则为 undefined。
 */
export function parseJsonOutput(stdout: string): unknown {
  const text = stripAnsi(stdout).trim();
  if (!text) return undefined;
  const tryParse = (s: string): unknown => {
    try {
      return JSON.parse(s) as unknown;
    } catch {
      return undefined;
    }
  };
  const whole = tryParse(text);
  if (whole !== undefined) return whole;
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^\s*[[{]/.test(l));
  if (start > 0) {
    const fromStart = tryParse(lines.slice(start).join('\n'));
    if (fromStart !== undefined) return fromStart;
  }
  return tryParse(lines[lines.length - 1]);
}

/** 一次插件安装，即 `claude plugin list --json` 显示的内容（只取我们用到的）。 */
export interface PluginInfo {
  id: string;
  version?: string;
  scope?: string;
  enabled: boolean;
  /** 从本地 marketplace 就地读取时，加载所在的目录（Claude Code 2.1.289+）。 */
  readFromFolder?: string;
  /** 该目录中清单的版本（可能比登记的新）。 */
  folderVersion?: string;
  errors: string[];
}

/** 已安装插件的列表；接受数组或 `--available` 的对象形式（{installed: [...]}）。 */
export function parsePluginList(stdout: string): PluginInfo[] | undefined {
  const raw = parseJsonOutput(stdout);
  const list = Array.isArray(raw) ? raw : rec(raw) && Array.isArray(rec(raw)!.installed) ? (rec(raw)!.installed as unknown[]) : undefined;
  if (!list) return undefined;
  const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
  const out: PluginInfo[] = [];
  for (const item of list) {
    const r = rec(item);
    const id = str(r?.id);
    if (!r || !id) continue;
    out.push({
      id,
      version: str(r.version),
      scope: str(r.scope),
      enabled: r.enabled !== false,
      readFromFolder: str(r.readFromFolder),
      folderVersion: str(r.folderVersion),
      errors: Array.isArray(r.errors) ? r.errors.filter((e): e is string => typeof e === 'string') : [],
    });
  }
  return out;
}

export interface MarketplaceInfo {
  name: string;
  source?: string;
  /** 目录（目录或本地文件形式的 marketplace）。 */
  path?: string;
}

export function parseMarketplaceList(stdout: string): MarketplaceInfo[] | undefined {
  const raw = parseJsonOutput(stdout);
  if (!Array.isArray(raw)) return undefined;
  const out: MarketplaceInfo[] = [];
  for (const item of raw) {
    const r = rec(item);
    if (!r || typeof r.name !== 'string') continue;
    const m: MarketplaceInfo = { name: r.name };
    if (typeof r.source === 'string') m.source = r.source;
    const path = typeof r.path === 'string' ? r.path : typeof r.installLocation === 'string' && r.source === 'directory' ? r.installLocation : undefined;
    if (path) m.path = path;
    out.push(m);
  }
  return out;
}

/** 某个账户在 Claude Code 中拥有的 OfficeCrew 内容。 */
export interface AccountState {
  marketplace?: MarketplaceInfo;
  /** 旧名称的 marketplace（officecrew），若仍注册着。 */
  legacyMarketplace?: MarketplaceInfo;
  plugins: PluginInfo[];
}

/** `id` 在用户作用域的安装（本脚本只管理这一个作用域）。 */
export function userInstall(state: AccountState, id: string): PluginInfo | undefined {
  return state.plugins.find((p) => p.id === id && (p.scope === SCOPE || p.scope === undefined));
}

/** 用户作用域中旧名称的插件（0.3 的 mod:install 放置它们的位置）。 */
export function legacyPlugins(state: AccountState): PluginInfo[] {
  return LEGACY_PLUGINS.map((id) => userInstall(state, id)).filter((p): p is PluginInfo => !!p);
}

/**
 * 用一句话描述旧名称的残留（"marketplace officecrew, officecrew@officecrew 0.3.2"），若什么都没
 * 剩下则 undefined。`where` 描述 marketplace 所在的目录（status 会说明是不是本目录）。
 */
export function legacySummary(state: AccountState, where?: (m: MarketplaceInfo) => string): string | undefined {
  const parts = legacyPlugins(state).map((p) => `${p.id}${p.version ? ` ${p.version}` : ''}`);
  const m = state.legacyMarketplace;
  if (m) parts.unshift(`marketplace ${LEGACY_MARKETPLACE}${where ? ` (${where(m)})` : ''}`);
  return parts.length ? parts.join(', ') : undefined;
}

/** 一次 CLI 调用，以及描述它做了什么的那句话。 */
export interface CliStep {
  args: string[];
  /** "officecrew: 已安装"（输出中显示为 ✓、~ 或 ✗）。 */
  message: string;
  /** 依赖此步骤的插件（失败 = 不算已安装）。 */
  plugin?: string;
  /** 即使它失败，后续的安装步骤仍会执行（失败仍计入最终结果）。 */
  keepGoing?: boolean;
}

/** 计划中的一项，按输出顺序：一次 CLI 调用，或已经就绪的内容（显示为 "="）。 */
export type PlanItem = CliStep | { unchanged: string };

export interface InstallPlan {
  items: PlanItem[];
  /** 不阻碍安装的提示。 */
  notes: string[];
  /** 若所有步骤都成功，将处于安装状态的插件。 */
  plugins: string[];
}

/** 计划中只有 CLI 调用的部分。 */
export function cliSteps(plan: InstallPlan): CliStep[] {
  return plan.items.filter((i): i is CliStep => 'args' in i);
}

export interface PlanOptions {
  /** 仓库根目录（.claude-plugin/marketplace.json 所在处）。 */
  root: string;
  /** package.json 中的版本（= 插件的版本）。 */
  version: string;
  /** 是否也安装权限插件。 */
  permissions: boolean;
  /** 是否也安装消息插件。 */
  messages: boolean;
  /** 比较目录（默认：真实路径）。 */
  sameDir?: (a: string, b: string) => boolean;
}

/** 两个路径是同一目录，尽可能解析符号链接。 */
export function sameDir(a: string, b: string): boolean {
  if (resolve(a) === resolve(b)) return true;
  const real = (p: string) => {
    try {
      return realpathSync(p);
    } catch {
      return resolve(p);
    }
  };
  return real(a) === real(b);
}

const shortName = (id: string) => id.split('@')[0];

/**
 * 移除旧名称残留的步骤：先插件（用户作用域），再 marketplace。移除不掉的插件不会
 * 阻塞后续步骤：移除 marketplace 会连带移除它带来的内容。
 */
function legacySteps(state: AccountState): CliStep[] {
  const steps: CliStep[] = legacyPlugins(state).map((p) => ({
    args: ['plugin', 'uninstall', p.id, '--scope', SCOPE],
    message: tr('{0} (nome antigo): removido', [shortName(p.id)]),
    keepGoing: true,
  }));
  if (state.legacyMarketplace) {
    steps.push({ args: ['plugin', 'marketplace', 'remove', LEGACY_MARKETPLACE], message: tr('marketplace {0} (nome antigo): removido', [LEGACY_MARKETPLACE]) });
  }
  return steps;
}

/**
 * 一个账户的安装步骤，基于它现有的内容。旧名称的残留最先被移除。这里会添加 marketplace
 *（若已存在，则重新读取目录；若它指向另一个目录，则改为指向本目录）。每个插件都会被安装、
 * 重新启用（若此前被禁用）或更新（若登记的版本与 package.json 不同）。
 */
export function planInstall(state: AccountState, o: PlanOptions): InstallPlan {
  const same = o.sameDir ?? sameDir;
  const plan: InstallPlan = { items: [], notes: [], plugins: [] };
  // marketplace officecrew 指向的就是本目录：它会在 officecrew 添加之前被移除，以免同一个目录
  // 同时登记两个名称（其中一个已不在清单中）。
  plan.items.push(...legacySteps(state));
  const m = state.marketplace;
  if (!m) {
    plan.items.push({ args: ['plugin', 'marketplace', 'add', o.root], message: tr('marketplace {0}: adicionado (esta pasta)', [MARKETPLACE]) });
  } else if (m.path && same(m.path, o.root)) {
    plan.items.push({ args: ['plugin', 'marketplace', 'update', MARKETPLACE], message: tr('marketplace {0}: catálogo relido desta pasta', [MARKETPLACE]) });
  } else {
    // 另一个目录（OfficeCrew 换了位置）或另一种来源：用同一个键执行 add 只会更换来源，并
    // 保留已安装的插件。
    plan.items.push({
      args: ['plugin', 'marketplace', 'add', o.root],
      message: tr('marketplace {0}: passou a apontar para esta pasta (antes: {1})', [MARKETPLACE, m.path ?? m.source ?? tr('outra origem')]),
    });
  }
  const wanted = [MOD_PLUGIN, ...(o.permissions ? [PERMISSIONS_PLUGIN] : []), ...(o.messages ? [MESSAGES_PLUGIN] : [])];
  for (const id of wanted) {
    const name = shortName(id);
    const cur = userInstall(state, id);
    if (!cur) {
      plan.items.push({ args: ['plugin', 'install', id, '--scope', SCOPE], message: tr('{0}: instalado', [name]), plugin: id });
      plan.plugins.push(id);
      continue;
    }
    plan.plugins.push(id);
    let touched = false;
    if (!cur.enabled) {
      plan.items.push({ args: ['plugin', 'enable', id, '--scope', SCOPE], message: tr('{0}: religado (estava desligado)', [name]), plugin: id });
      touched = true;
    }
    if (cur.version !== o.version) {
      plan.items.push({ args: ['plugin', 'update', id, '--scope', SCOPE], message: tr('{0}: atualizado de {1} para {2}', [name, cur.version ?? '?', o.version]), plugin: id });
      touched = true;
    }
    if (!touched) plan.items.push({ unchanged: tr('{0}: já instalado na versão {1}', [name, o.version]) });
  }
  // 使用 --sem-permissoes（或 --sem-mensagens）时，已安装的这类插件会保留（并跟随 mod 的版本）。
  const left: Array<[id: string, flag: string]> = [];
  if (!o.permissions) left.push([PERMISSIONS_PLUGIN, '--sem-permissoes']);
  if (!o.messages) left.push([MESSAGES_PLUGIN, '--sem-mensagens']);
  for (const [id, flag] of left) {
    const cur = userInstall(state, id);
    if (!cur) continue;
    if (cur.version !== o.version) {
      plan.items.push({ args: ['plugin', 'update', id, '--scope', SCOPE], message: tr('{0}: atualizado de {1} para {2}', [shortName(id), cur.version ?? '?', o.version]), plugin: id });
    }
    plan.plugins.push(id);
    plan.notes.push(tr('{0} já estava instalado e continua ({1} não o remove; para tirar: claude plugin uninstall {2})', [shortName(id), flag, id]));
  }
  return plan;
}

/**
 * 移除步骤：旧名称的残留（若有）、用户作用域的插件和 marketplace，只处理存在的。
 *（移除 marketplace 本就会卸载由它带来的插件，但逐个插件的步骤能让输出清楚地显示
 * 移除了什么。）
 */
export function planUninstall(state: AccountState): InstallPlan {
  const plan: InstallPlan = { items: [...legacySteps(state)], notes: [], plugins: [] };
  for (const id of PLUGINS) {
    const name = shortName(id);
    if (userInstall(state, id)) plan.items.push({ args: ['plugin', 'uninstall', id, '--scope', SCOPE], message: tr('{0}: removido', [name]), plugin: id });
    else plan.items.push({ unchanged: tr('{0}: não estava instalado', [name]) });
  }
  if (state.marketplace) plan.items.push({ args: ['plugin', 'marketplace', 'remove', MARKETPLACE], message: tr('marketplace {0}: removido', [MARKETPLACE]) });
  else plan.items.push({ unchanged: tr('marketplace {0}: não estava adicionado', [MARKETPLACE]) });
  return plan;
}

export interface MigrationPlan {
  /** 若有改动，则为新的 settings.json。 */
  settings?: Settings;
  /** 已移除的内容（显示为 ✓）。 */
  done: string[];
  /** 保留的内容及原因（显示为 "="）。 */
  kept: string[];
  /** 无法安全处理的格式（显示为 "!"）。 */
  warnings: string[];
}

/**
 * 从 settings.json 中移除被 mod 取代的内容：statusline tap（若 mod 已安装）和旧的权限
 * hook（若权限插件已安装）。只写一次，只留一份备份。
 */
export function planMigration(settings: Settings, o: { modInstalled: boolean; permissionsInstalled: boolean; permissions: boolean }): MigrationPlan {
  const out: MigrationPlan = { done: [], kept: [], warnings: [] };
  let next = settings;
  const sl = rec(settings.statusLine);
  if (sl && isTapCommand(sl.command)) {
    if (!o.modInstalled) out.kept.push(tr('tap de statusline antigo mantido (o mod não ficou instalado)'));
    else {
      const p = planTapUninstall(next);
      if (p.action === 'uninstall') {
        next = p.settings;
        out.done.push(tr('tap de statusline antigo removido: o mod grava o uso no lugar dele ({0})', [p.message]));
      } else if (p.action === 'skip') out.warnings.push(tr('tap de statusline antigo: {0} (rode npm run usage:uninstall depois de conferir)', [p.message]));
    }
  }
  if (installedHook(next)) {
    if (!o.permissions) out.kept.push(tr('hook de permissão antigo mantido (--sem-permissoes)'));
    else if (!o.permissionsInstalled) out.kept.push(tr('hook de permissão antigo mantido (o plugin de permissões não ficou instalado)'));
    else {
      const p = planHookUninstall(next);
      if (p.action === 'uninstall') {
        next = p.settings;
        out.done.push(tr('hook de permissão antigo removido: o plugin {0} responde no lugar dele', [shortName(PERMISSIONS_PLUGIN)]));
      } else if (p.action === 'skip') out.warnings.push(tr('hook de permissão antigo: {0} (rode npm run hooks:uninstall depois de conferir)', [p.message]));
    }
  }
  if (next !== settings) out.settings = next;
  return out;
}

/** 本应安装的内容与 Claude Code 在步骤执行后登记的内容之间的差异。 */
export function verifyInstall(after: AccountState, plugins: string[], version: string): string[] {
  const out: string[] = [];
  for (const id of plugins) {
    const p = userInstall(after, id);
    const name = shortName(id);
    if (!p) out.push(tr('{0}: não aparece instalado na lista do Claude Code', [name]));
    else if (!p.enabled) out.push(tr('{0}: instalado, mas desligado (claude plugin enable {1})', [name, id]));
    else if (p.version !== version) out.push(tr('{0}: o Claude Code registra a versão {1}, não a {2} (o manifesto em mod/ está com outra versão?)', [name, p.version ?? '?', version]));
    if (p?.errors.length) out.push(`${name}: ${p.errors.join('; ')}`);
  }
  return out;
}

/**
 * 供 docker:up 使用：只更新已安装的内容，绝不安装。`hint` 是给“有 mod 但没有消息
 * 插件（后者是后来才有的）”的人的建议：docker:up 不会自行安装它。
 */
export type UpdatePlan =
  | { action: 'none'; installed: boolean; hint?: string }
  | { action: 'update'; steps: CliStep[]; hint?: string }
  | { action: 'warn'; message: string };

/** 消息插件的提示，适用于“装有 mod 但没有它”的账户。 */
export const MESSAGES_HINT = tr('rode npm run mod:install para mandar mensagens pelo escritório (plugin {0})', [shortName(MESSAGES_PLUGIN)]);

export function planUpdate(state: AccountState, o: { root: string; version: string; sameDir?: (a: string, b: string) => boolean }): UpdatePlan {
  const same = o.sameDir ?? sameDir;
  // 旧名称：替换（移除 officecrew、安装 officecrew）由 mod:install 负责；这里只是警告。警告也算作
  // “已安装”，因此对于已经在用 mod 的人，不会再出现从头安装的提示。
  const legacy = legacySummary(state);
  if (legacy) return { action: 'warn', message: tr('ainda com o nome antigo ({0}); o docker:up não troca sozinho: rode npm run mod:install', [legacy]) };
  const installed = PLUGINS.map((id) => userInstall(state, id)).filter((p): p is PluginInfo => !!p);
  if (!installed.length) return { action: 'none', installed: false };
  const hint = userInstall(state, MOD_PLUGIN) && !userInstall(state, MESSAGES_PLUGIN) ? { hint: MESSAGES_HINT } : {};
  const stale = installed.filter((p) => p.version !== o.version);
  if (!stale.length) return { action: 'none', installed: true, ...hint };
  // 另一个目录中的 marketplace（另一个 clone、目录已移动）：从那里更新不会带来这个版本。
  const m = state.marketplace;
  if (!m) return { action: 'warn', message: tr('o mod está instalado, mas o marketplace {0} sumiu; rode npm run mod:install', [MARKETPLACE]) };
  if (!m.path || !same(m.path, o.root)) {
    return { action: 'warn', message: tr('o mod vem de outra pasta ({0}), então não foi atualizado; para usar esta: npm run mod:install', [m.path ?? m.source ?? '?']) };
  }
  return {
    action: 'update',
    steps: [
      { args: ['plugin', 'marketplace', 'update', MARKETPLACE], message: tr('marketplace {0}: catálogo relido', [MARKETPLACE]) },
      ...stale.map((p) => ({ args: ['plugin', 'update', p.id, '--scope', SCOPE], message: `${shortName(p.id)}: ${p.version ?? '?'} → ${o.version}`, plugin: p.id })),
    ],
    ...hint,
  };
}

/** CLI 输出中最后几行有用的内容（用于解释失败）。 */
export function cliMessage(r: ClaudeResult): string {
  if (r.error) return r.error;
  const lines = stripAnsi(`${r.stdout}\n${r.stderr}`)
    .split(/\r?\n/)
    .map((l) => l.replace(/^[\s✘✔✗✓×]+/, '').trim())
    .filter(Boolean);
  return lines.slice(-2).join(' · ') || tr('saiu com código {0}', [r.code ?? '?']);
}

/** 一个账户的状态行（不含标题）。 */
export function describeStatus(state: AccountState, settings: Settings, o: { root: string; version: string; home: string; sameDir?: (a: string, b: string) => boolean }): string[] {
  const same = o.sameDir ?? sameDir;
  const lines: string[] = [];
  const m = state.marketplace;
  if (!m) lines.push(tr('marketplace {0}: não adicionado', [MARKETPLACE]));
  else if (m.path && same(m.path, o.root)) lines.push(tr('marketplace {0}: esta pasta', [MARKETPLACE]));
  else lines.push(tr('marketplace {0}: outra origem ({1}); npm run mod:install aponta para esta pasta', [MARKETPLACE, m.path ? tildify(m.path, o.home) : (m.source ?? '?')]));
  for (const id of PLUGINS) {
    const name = shortName(id);
    const all = state.plugins.filter((p) => p.id === id);
    if (!all.length) {
      lines.push(tr('{0}: não instalado', [name]));
      continue;
    }
    for (const p of all) {
      const parts = [tr('instalado{0}', [p.scope && p.scope !== SCOPE ? tr(' (escopo {0})', [p.scope]) : '']), p.enabled ? tr('ligado') : tr('desligado')];
      parts.push(tr('versão {0}{1}', [p.version ?? '?', p.version === o.version ? '' : tr(' (esta pasta: {0}; npm run mod:install ou npm run docker:up atualiza)', [o.version])]));
      if (p.folderVersion && p.folderVersion !== p.version) parts.push(tr('carrega {0} de {1}', [p.folderVersion, tildify(p.readFromFolder ?? '?', o.home)]));
      if (p.errors.length) parts.push(`erro: ${p.errors.join('; ')}`);
      lines.push(`${name}: ${parts.join(', ')}`);
    }
  }
  const legacy = legacySummary(state, (lm) => (lm.path && same(lm.path, o.root) ? tr('esta pasta') : lm.path ? tildify(lm.path, o.home) : (lm.source ?? '?')));
  if (legacy) lines.push(tr('! nome antigo ainda registrado: {0}; npm run mod:install troca pelo officecrew', [legacy]));
  const sl = rec(settings.statusLine);
  const hook = installedHook(settings);
  const modOn = !!userInstall(state, MOD_PLUGIN);
  const permOn = !!userInstall(state, PERMISSIONS_PLUGIN);
  if (sl && isTapCommand(sl.command)) {
    lines.push(
      modOn
        ? tr('! tap de statusline antigo ainda instalado junto com o mod: npm run mod:install tira (ou npm run usage:uninstall)')
        : tr('tap de statusline antigo instalado (jeito antigo; o mod o substitui)'),
    );
  }
  if (hook) {
    lines.push(
      permOn
        ? tr('! hook de permissão antigo ainda no settings.json junto com o plugin: os dois respondem; npm run mod:install tira (ou npm run hooks:uninstall)')
        : tr('hook de permissão antigo instalado (jeito antigo; o plugin de permissões o substitui)'),
    );
  }
  if (settings.disableAllHooks === true) lines.push(tr('! disableAllHooks está ligado no settings.json desta conta: nenhum mod (nem hook) roda'));
  return lines;
}

// ---------------------------------------------------------------------------------------------
// 副作用（Claude Code 的 CLI 与 settings.json）
// ---------------------------------------------------------------------------------------------

export interface RunOptions {
  command: 'install' | 'uninstall' | 'status';
  dryRun: boolean;
  /** 使用 --sem-permissoes 时为 false。 */
  permissions: boolean;
  /** 使用 --sem-mensagens 时为 false。 */
  messages: boolean;
  /** --conta（为空 = 所有检测到的账户）。 */
  accounts: string[];
  claudeCmd?: string;
}

export interface RunContext {
  env: NodeJS.ProcessEnv;
  home: string;
  now: Date;
  /** 仓库根目录（marketplace）。 */
  root: string;
  /** package.json 的版本。 */
  version: string;
  claude: ClaudeRunner;
  out: (line: string) => void;
  /** 在 status 中查询 OfficeCrew 的 /api/health（测试会注入一个假的）。 */
  health?: (port: number) => Promise<HealthInfo | undefined>;
}

/** status 从 /api/health 中取用的内容（`messages` 只在带“通过办公室发消息”的 OfficeCrew 中才存在）。 */
export interface HealthInfo {
  permissions?: boolean;
  messages?: boolean;
}

class FatalError extends Error {}

async function fetchHealth(port: number): Promise<HealthInfo | undefined> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1_500) });
    if (!res.ok) return undefined;
    return (await res.json()) as HealthInfo;
  } catch {
    return undefined;
  }
}

/** OfficeCrew 的端口（OFFICECREW_PORT 或默认值）。 */
function officecrewPort(env: NodeJS.ProcessEnv): number {
  const p = Number.parseInt(env.OFFICECREW_PORT ?? '', 10);
  return Number.isInteger(p) && p > 0 && p < 65_536 ? p : DEFAULT_PORT;
}

export function parseArgs(argv: string[]): RunOptions | 'help' {
  let command: RunOptions['command'] | undefined;
  let dryRun = false;
  let permissions = true;
  let messages = true;
  let claudeCmd: string | undefined;
  const accounts: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') return 'help';
    if (a === '--dry-run') dryRun = true;
    else if (a === '--sem-permissoes') permissions = false;
    else if (a === '--sem-mensagens') messages = false;
    else if (a === '--conta') {
      const dir = argv[++i];
      if (!dir) throw new FatalError(tr('--conta precisa da pasta da conta (ex.: --conta ~/.claude-conta2).'));
      accounts.push(dir);
    } else if (a === '--claude') {
      claudeCmd = argv[++i];
      if (!claudeCmd) throw new FatalError(tr('--claude precisa de um comando ou caminho.'));
    } else if ((a === 'install' || a === 'uninstall' || a === 'status') && !command) command = a;
    else throw new FatalError(tr('opção desconhecida: {0}\n\n{1}', [a, USAGE]));
  }
  if (!command) throw new FatalError(tr('diga o que fazer: install, uninstall ou status.\n\n{0}', [USAGE]));
  return { command, dryRun, permissions, messages, accounts, claudeCmd };
}

/** 仓库根目录 package.json 的版本。 */
export function readPackageVersion(root: string): string {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version?: unknown };
  if (typeof pkg.version !== 'string' || !pkg.version) throw new FatalError(tr('package.json sem "version" em {0}', [root]));
  return pkg.version;
}

/** 通过 CLI 读取某账户的 marketplace 与插件（或读取失败的原因）。 */
export function readAccountState(claude: ClaudeRunner, env: NodeJS.ProcessEnv): AccountState | { error: string } {
  const mr = claude(['plugin', 'marketplace', 'list', '--json'], env);
  if (mr.error || mr.code !== 0) return { error: tr('não consegui listar os marketplaces ({0})', [cliMessage(mr)]) };
  const markets = parseMarketplaceList(mr.stdout);
  if (!markets) return { error: tr('não entendi a lista de marketplaces do Claude Code') };
  const pr = claude(['plugin', 'list', '--json'], env);
  if (pr.error || pr.code !== 0) return { error: tr('não consegui listar os plugins ({0})', [cliMessage(pr)]) };
  const plugins = parsePluginList(pr.stdout);
  if (!plugins) return { error: tr('não entendi a lista de plugins do Claude Code') };
  return { marketplace: markets.find((m) => m.name === MARKETPLACE), legacyMarketplace: markets.find((m) => m.name === LEGACY_MARKETPLACE), plugins };
}

/** 账户目录：--conta 指定的（必须存在）或自动检测到的。 */
function accountDirs(opts: RunOptions, env: NodeJS.ProcessEnv, home: string): string[] {
  if (!opts.accounts.length) return discoverClaudeDirs(env, home);
  return [...new Set(opts.accounts.map((a) => expandHome(a, home)))].map((dir) => {
    let ok = false;
    try {
      ok = statSync(dir).isDirectory();
    } catch {
      ok = false;
    }
    if (!ok) throw new FatalError(tr('--conta {0}: pasta não encontrada.', [dir]));
    return dir;
  });
}

/** 某账户最后一次采集到的用量（由 mod 或 tap），供 status 使用。 */
function lastCapture(dir: string, env: NodeJS.ProcessEnv, home: string, now: Date): string {
  const file = join(usageDirOf(env, home), `${basename(dir)}.json`);
  try {
    const j = JSON.parse(readFileSync(file, 'utf8')) as Rec;
    const at = typeof j.fetchedAt === 'number' ? j.fetchedAt : statSync(file).mtimeMs;
    return tr('último uso capturado há {0} ({1})', [formatAge(now.getTime() - at), j.source === 'mod' ? tr('pelo mod') : tr('pelo tap de statusline')]);
  } catch {
    return tr('nenhum uso capturado ainda (chega depois da próxima resposta numa sessão aberta desta conta)');
  }
}

/** 对所有账户执行该命令。返回退出码。 */
export async function run(opts: RunOptions, ctx: RunContext): Promise<number> {
  const { env, home, out } = ctx;
  const dirs = accountDirs(opts, env, home);
  if (!dirs.length) {
    out(tr('Nenhuma conta do Claude Code encontrada (~/.claude* com projects/ ou sessions/). Use --conta <pasta> ou OFFICECREW_CLAUDE_DIRS.'));
    return 1;
  }
  const manifest = join(ctx.root, '.claude-plugin', 'marketplace.json');
  if (opts.command === 'install' && !existsSync(manifest)) {
    out(tr('Não achei {0}: esta pasta não tem o mod (versão antiga do OfficeCrew? rode git pull).', [tildify(manifest, home)]));
    return 1;
  }

  // 只有一个版本：所有账户都用同一个可执行文件，只有 CLAUDE_CONFIG_DIR 不同。
  const vr = ctx.claude(['--version'], env);
  if (vr.error) {
    out(tr('Não consegui rodar o Claude Code: {0}.', [vr.error]));
    out(tr('Instale o Claude Code (https://code.claude.com) ou diga onde ele está: npm run mod:<comando> -- --claude <caminho>'));
    return 1;
  }
  const cliVersion = parseVersion(vr.stdout) ? parseVersion(vr.stdout)!.join('.') : undefined;
  if (opts.command === 'install') {
    if (!cliVersion) out(tr('! Não entendi a versão do Claude Code ("{0}"); sigo assim mesmo.', [cliMessage(vr)]));
    else if (!versionAtLeast(cliVersion, MIN_CLAUDE_VERSION)) {
      out(tr('O mod precisa do Claude Code {0} ou mais novo, e este é o {1}.', [MIN_CLAUDE_VERSION, cliVersion]));
      out(tr('Atualize o Claude Code (claude update) e rode de novo. Ou use o jeito antigo, que funciona em versões anteriores:'));
      out(tr('  npm run usage:install    # uso de 5h/semanal ao vivo (tap de statusline)'));
      out(tr('  npm run hooks:install    # responder pedidos de permissão pelo escritório'));
      return 1;
    }
  }
  if (opts.command === 'status') {
    out(tr('Claude Code {0}{1} · OfficeCrew {2} em {3}', [cliVersion ?? tr('(versão desconhecida)'), cliVersion && !versionAtLeast(cliVersion, MIN_CLAUDE_VERSION) ? tr(' — o mod precisa do {0}+', [MIN_CLAUDE_VERSION]) : '', ctx.version, tildify(ctx.root, home)]));
  }

  // 旧名称：在创建（或使用）用量目录之前，把 ~/.officecrew 迁移为 ~/.officecrew。
  if (opts.command === 'install') {
    const moved = migrateLegacyState(home, opts.dryRun);
    if (moved) out(moved);
  }
  // mod 把用量写入 ~/.officecrew/usage，但不会创建该目录（docker:up 也会把它挂载到容器里）。
  if (opts.command === 'install' && !opts.dryRun) {
    const usageDir = usageDirOf(env, home);
    try {
      if (!existsSync(usageDir)) {
        mkdirSync(usageDir, { recursive: true, mode: 0o700 });
        out(tr('✓ pasta do uso criada: {0}', [tildify(usageDir, home)]));
      }
    } catch (err) {
      out(tr('! não consegui criar {0} ({1}); o uso ao vivo não vai ser gravado', [tildify(usageDir, home), (err as Error).message]));
    }
  }

  let failures = 0;
  let changed = 0;
  for (const dir of dirs) {
    const label = `${basename(dir)} (${tildify(dir, home)})`;
    const cenv = accountEnv(env, dir, home);
    const state = readAccountState(ctx.claude, cenv);
    const file = join(dir, 'settings.json');
    if (opts.command === 'status') {
      out(`• ${label}`);
      const read = readSettings(file);
      const settings = 'error' in read ? {} : read.settings;
      if ('error' in read) out(tr('    ✗ settings.json: {0}', [read.error]));
      if ('error' in state) {
        out(`    ✗ ${state.error}`);
        failures++;
      } else for (const l of describeStatus(state, settings, { root: ctx.root, version: ctx.version, home })) out(`    ${l}`);
      out(`    ${lastCapture(dir, env, home, ctx.now)}`);
      continue;
    }

    out(`${label}:`);
    if ('error' in state) {
      out(`  ✗ ${state.error}`);
      failures++;
      continue;
    }
    const plan =
      opts.command === 'install' ? planInstall(state, { root: ctx.root, version: ctx.version, permissions: opts.permissions, messages: opts.messages }) : planUninstall(state);
    const failed = new Set<string>();
    let broken = false;
    let stepFailed = false;
    for (const item of plan.items) {
      if (!('args' in item)) {
        out(`  = ${item.unchanged}`);
        continue;
      }
      if (opts.dryRun) {
        out(tr('  ~ {0} (simulação: claude {1})', [item.message, item.args.join(' ')]));
        continue;
      }
      // 安装时，一旦某步失败，该账户的后续步骤就不再执行（没有 marketplace 就没有
      // 插件），例外是旧名称插件移除失败之后（它的 marketplace 会把它一起带走）。移除时
      // 则继续：能移除的都移除。
      if (broken && opts.command === 'install') {
        if (item.plugin) failed.add(item.plugin);
        continue;
      }
      const r = ctx.claude(item.args, cenv);
      if (!r.error && r.code === 0) {
        out(`  ✓ ${item.message}`);
        changed++;
      } else {
        out(tr('  ✗ {0}: falhou ({1})', [item.message.split(':')[0], cliMessage(r)]));
        if (item.plugin) failed.add(item.plugin);
        stepFailed = true;
        if (!item.keepGoing) broken = true;
      }
    }
    if (stepFailed) failures++;
    for (const n of plan.notes) out(`  ! ${n}`);
    if (opts.command !== 'install') continue;

    // 向 Claude Code 本身确认什么被安装了下来（没有实际效果的 update 也以 0 退出），并据此决定
    // 迁移。模拟运行时（或列表读取失败时），以计划减去出错的项为准。
    let ok = (id: string) => plan.plugins.includes(id) && !failed.has(id);
    if (!opts.dryRun) {
      const after = readAccountState(ctx.claude, cenv);
      if (!('error' in after)) {
        for (const w of verifyInstall(after, plan.plugins, ctx.version)) out(`  ! ${w}`);
        const legacy = legacySummary(after);
        if (legacy) out(tr('  ! nome antigo ainda registrado: {0}; rode npm run mod:install de novo (ou confira com npm run mod:status)', [legacy]));
        ok = (id: string) => userInstall(after, id)?.enabled === true;
      }
    }

    // 迁移：在 CLI 之后读取 settings.json（CLI 也会写它：enabledPlugins、marketplaces）。
    const read = readSettings(file);
    if ('error' in read) {
      out(tr('  ✗ settings.json: {0}; o tap e o hook antigos não foram conferidos', [read.error]));
      failures++;
      continue;
    }
    const mig = planMigration(read.settings, { modInstalled: ok(MOD_PLUGIN), permissionsInstalled: ok(PERMISSIONS_PLUGIN), permissions: opts.permissions });
    for (const k of mig.kept) out(`  = ${k}`);
    for (const w of mig.warnings) out(`  ! ${w}`);
    if (read.settings.disableAllHooks === true) out(tr('  ! disableAllHooks está ligado no settings.json desta conta: o mod não roda até você desligar'));
    if (!mig.settings) continue;
    if (opts.dryRun) {
      for (const d of mig.done) out(tr('  ~ {0} (simulação: nada gravado)', [d]));
      continue;
    }
    try {
      const backup = writeSettings(file, mig.settings, read.raw, ctx.now);
      for (const d of mig.done) out(`  ✓ ${d}`);
      if (backup) out(tr('    backup do settings.json em {0}', [tildify(backup, home)]));
      changed++;
    } catch (err) {
      out(tr('  ✗ não consegui gravar o settings.json ({0}); o tap e o hook antigos continuam', [(err as Error).message]));
      failures++;
    }
  }

  if (opts.command === 'install' && !opts.dryRun && !failures) {
    out('');
    out(tr('Pronto. Sessões novas do Claude Code já carregam o mod; nas que já estão abertas, rode /reload-plugins (ou'));
    out(tr('reabra a sessão). O uso de 5h/semanal chega ao OfficeCrew depois da próxima resposta de cada sessão.'));
    out(tr('Para conferir: npm run mod:status · Para desfazer: npm run mod:uninstall'));
  }
  if (opts.command === 'uninstall' && !opts.dryRun && changed) {
    out('');
    out(tr('Pronto. Sessões já abertas continuam com o mod até /reload-plugins (ou até reabrir a sessão).'));
    out(tr('Para voltar ao jeito antigo (Claude Code anterior ao 2.1.287): npm run usage:install e npm run hooks:install'));
  }
  if (opts.command === 'status') {
    // mod 与插件只与本地 OfficeCrew 通信：在这里说明它是否在线可以应答。
    const port = officecrewPort(env);
    const health = await (ctx.health ?? fetchHealth)(port);
    const at = tr('OfficeCrew em http://127.0.0.1:{0}', [port]);
    if (!health) out(tr('{0}: fora do ar (o mod segue gravando o uso; os pedidos de permissão ficam só no terminal).', [at]));
    else if (health.permissions) out(tr('{0}: no ar e respondendo pedidos de permissão (com alguma página aberta).', [at]));
    else out(tr('{0}: no ar, mas responder pelo escritório está desligado (porta exposta na rede ou OFFICECREW_TERMINAL=0).', [at]));
    // 早于“消息”功能的 OfficeCrew 不会对消息做任何说明。
    if (health && typeof health.messages === 'boolean') {
      out(
        health.messages
          ? tr('Mensagens pelo escritório: ligadas (chegam às sessões abertas com o plugin {0}).', [shortName(MESSAGES_PLUGIN)])
          : tr('Mensagens pelo escritório: desligadas no OfficeCrew (porta exposta na rede, OFFICECREW_TERMINAL=0 ou OFFICECREW_MENSAGENS=0).'),
      );
    }
  }
  return failures ? 1 : 0;
}

// ---------------------------------------------------------------------------------------------
// 供 docker:up 使用：更新已安装者的 mod
// ---------------------------------------------------------------------------------------------

export interface ModUpdateContext {
  env: NodeJS.ProcessEnv;
  home: string;
  root: string;
  version: string;
  claude: ClaudeRunner;
}

export interface ModUpdateResult {
  /** 有某个账户安装了 mod（或其他插件之一），即使使用的是旧名称。 */
  installed: boolean;
  /** 无法查询任何账户中的 Claude Code（例如 `claude` 不在 PATH 中）。 */
  unavailable: boolean;
  lines: Array<{ level: 'info' | 'warn'; text: string }>;
}

/**
 * 对每个装有与 package.json 不同版本 mod 的账户：重新读取目录并更新已安装的插件。
 * 有旧名称残留时只做提示（替换由 mod:install 负责）。有 mod 但没有消息插件时，
 * 给出运行 mod:install 的提示。绝不安装任何东西，也绝不抛出：任何失败都变成警告。
 */
export function updateInstalledMods(accounts: Array<{ dir: string; label: string }>, ctx: ModUpdateContext): ModUpdateResult {
  const res: ModUpdateResult = { installed: false, unavailable: false, lines: [] };
  if (!accounts.length) return res;
  // 一个从不抛出的 runner：任何异常都变成普通失败（docker:up 不能因此中断）。
  const claude: ClaudeRunner = (args, env) => {
    try {
      return ctx.claude(args, env);
    } catch (err) {
      return { code: null, stdout: '', stderr: '', error: (err as Error).message };
    }
  };
  // 没有 CLI 时，同一个失败会在每个账户上重复：只检查一次，只警告一次。
  const probe = claude(['--version'], ctx.env);
  if (probe.error || probe.code !== 0) {
    res.unavailable = true;
    res.lines.push({ level: 'warn', text: tr('não consegui consultar o Claude Code ({0}); o mod não foi conferido.', [cliMessage(probe)]) });
    return res;
  }
  for (const { dir, label } of accounts) {
    const env = accountEnv(ctx.env, dir, ctx.home);
    const state = readAccountState(claude, env);
    if ('error' in state) {
      res.lines.push({ level: 'warn', text: tr('mod na {0}: {1}', [label, state.error]) });
      continue;
    }
    const plan = planUpdate(state, { root: ctx.root, version: ctx.version });
    if (plan.action !== 'none' || plan.installed) res.installed = true;
    if (plan.action === 'warn') {
      res.lines.push({ level: 'warn', text: tr('mod na {0}: {1}', [label, plan.message]) });
      continue;
    }
    if (plan.action === 'update') res.lines.push(applyUpdate(plan.steps, { claude, env, version: ctx.version, label }));
    // 有 mod 但没有消息插件（后者是后来才有的）：docker:up 不会自行安装，只给提示。
    if (plan.hint) res.lines.push({ level: 'info', text: tr('Dica para a {0}: {1}', [label, plan.hint]) });
  }
  return res;
}

/** 执行某账户的更新步骤，并用一句话说明结果。 */
function applyUpdate(steps: CliStep[], o: { claude: ClaudeRunner; env: NodeJS.ProcessEnv; version: string; label: string }): ModUpdateResult['lines'][number] {
  for (const step of steps) {
    const r = o.claude(step.args, o.env);
    if (r.error || r.code !== 0) {
      return { level: 'warn', text: tr('não consegui atualizar o mod na {0}: {1} ({2}). Tente: npm run mod:install', [o.label, step.message.split(':')[0], cliMessage(r)]) };
    }
  }
  // 只有当 Claude Code 确实开始登记新版本时，才说“已更新”。
  const after = readAccountState(o.claude, o.env);
  const ids = steps.flatMap((s) => (s.plugin ? [s.plugin] : []));
  const issues = 'error' in after ? [after.error] : verifyInstall(after, ids, o.version);
  if (issues.length) return { level: 'warn', text: tr('mod na {0}: {1}', [o.label, issues.join('; ')]) };
  return { level: 'info', text: tr('Mod atualizado para {0} na {1}; sessões abertas: /reload-plugins', [o.version, o.label]) };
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
    root: ROOT,
    version: readPackageVersion(ROOT),
    claude: makeClaudeRunner(parsed.claudeCmd),
    out: (l) => console.log(l),
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err: unknown) => {
    console.error(err instanceof FatalError ? tr('[mod] Erro: {0}', [err.message]) : tr('[mod] Erro inesperado: {0}', [String(err)]));
    process.exitCode = 1;
  });
}

// 为每个 Claude Code 账户安装（或移除）OfficeCrew 的 statusline tap。在“宿主机”上用 tsx 运行：
//
//   npm run usage:install     # 用 tap 包裹每个账户的 statusLine.command（此前会备份）
//   npm run usage:uninstall   # 还原原始命令
//   npm run usage:status      # 按账户显示是否已安装，以及最后一次采集到的用量的时间
//   （选项：--dry-run 只显示会改什么而不写入；--node <路径> 指定 node）
//
// tap（scripts/statusline-tap.mjs）从 Claude Code 收到与 statusline 相同的 JSON，
// 只把 5 小时/每周的使用百分比保存到 ~/.officecrew/usage/<账户>.json，并把一切转发给
// 原 statusline。这样 OfficeCrew 无需读取凭证就能实时显示用量。
//
// 在 <账户>/settings.json 中只有 statusLine.command 字段会变（其他字段和键保持
// 原样）；写入之前，会复制一份到 settings.json.officecrew-backup-<日期>。
//
// 旧名称（OfficeCrew，直到 1.0.0）：install 会在一切之前把 ~/.officecrew 移到 ~/.officecrew，以便已
// 采集的用量继续有效。
import { accessSync, chmodSync, constants, existsSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { discoverClaudeDirs } from '../server/accounts/detect';
import { describeStateMigration, LEGACY_NAME, migrateLegacyStateDir } from '../server/legacy';
import { tr } from '../shared/i18n';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const TAP_SCRIPT = join(ROOT, 'scripts', 'statusline-tap.mjs');
const TAP_NAME = 'statusline-tap.mjs';

const USAGE = tr(`Uso: npm run usage:<install|uninstall|status> [-- opções]

  install     envolve o statusline de cada conta com o tap do OfficeCrew (faz backup do settings.json)
  uninstall   restaura o statusline original de cada conta
  status      mostra se o tap está instalado e quando chegou o último uso de cada conta

Opções:
  --dry-run        mostra o que mudaria, sem gravar nada
  --node <cmd>     comando do node usado no statusline (padrão: detectado no PATH)
  -h, --help       mostra esta ajuda

Contas: as mesmas do servidor (~/.claude* com projects/ ou sessions/, CLAUDE_CONFIG_DIR ou
OFFICECREW_CLAUDE_DIRS). Uso capturado em OFFICECREW_USAGE_DIR (padrão ~/.officecrew/usage).`);

// ---------------------------------------------------------------------------------------------
// 纯函数（在 server/test/statusline-install.test.ts 中测试）
// ---------------------------------------------------------------------------------------------

/** 在 shell 命令中无需加引号的字符。 */
const SAFE_WORD = /^[\w@%+=:,./~-]+$/;

/** shell 单引号（里面唯一的特殊字符就是单引号本身）。 */
export function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** 还原 shellQuote；若 `s` 并不恰好是由单引号包裹的单个词，则返回 undefined。 */
export function shellUnquote(s: string): string | undefined {
  const m = /^'((?:[^']|'\\'')*)'$/.exec(s);
  return m ? m[1].replace(/'\\''/g, "'") : undefined;
}

/**
 * 作为 tap 参数传入的原始命令。简单命令（只有“安全”的词，例如
 * `npx -y ccstatusline`）保持可读，不加引号；其余整体用单引号包起来，使
 * 管道、`&&`、引号和重定向只对原始命令生效。
 */
export function encodeOriginal(cmd: string): string {
  const words = cmd.trim().split(/\s+/);
  return words.every((w) => SAFE_WORD.test(w)) ? words.join(' ') : shellQuote(cmd.trim());
}

export function decodeOriginal(arg: string): string {
  const t = arg.trim();
  return shellUnquote(t) ?? t;
}

export function isTapCommand(cmd: unknown): cmd is string {
  return typeof cmd === 'string' && cmd.includes(TAP_NAME);
}

/** 用双引号包裹的路径（可读）；若含 `$`、反引号、`"` 或 `\\`，则用单引号。 */
export function quotePath(p: string): string {
  return /^[^"$`\\]*$/.test(p) ? `"${p}"` : shellQuote(p);
}

function unquotePath(q: string): string {
  if (q.startsWith('"')) return q.slice(1, -1);
  return shellUnquote(q) ?? q;
}

/** `node "<tap>" -- <原始命令>`（原先没有 statusline 时只用 `node "<tap>"`）。 */
export function wrapCommand(nodeCmd: string, tapPath: string, original?: string): string {
  const node = SAFE_WORD.test(nodeCmd) ? nodeCmd : quotePath(nodeCmd);
  const head = `${node} ${quotePath(tapPath)}`;
  return original?.trim() ? `${head} -- ${encodeOriginal(original)}` : head;
}

const WRAPPED =
  /^\s*(?:"[^"]*"|'(?:[^']|'\\'')*'|\S+)\s+("[^"]*statusline-tap\.mjs"|'(?:[^']|'\\'')*statusline-tap\.mjs'|\S*statusline-tap\.mjs)(?:\s+--(?:\s+([\s\S]*))?)?\s*$/;

/** 已包裹命令中保存的原始命令（'' = 原先没有 statusline）。 */
export function unwrapCommand(cmd: string): { tapPath: string; original: string } | undefined {
  const m = WRAPPED.exec(cmd);
  if (!m) return undefined;
  return { tapPath: unquotePath(m[1]), original: m[2] ? decodeOriginal(m[2]) : '' };
}

export type Settings = Record<string, unknown>;
export type StatusLine = Record<string, unknown> & { type?: unknown; command?: unknown };

export type PlanAction =
  | { action: 'install'; settings: Settings; message: string }
  | { action: 'uninstall'; settings: Settings; message: string }
  | { action: 'none'; message: string }
  | { action: 'skip'; message: string };

function statusLineOf(settings: Settings): StatusLine | undefined {
  const sl = settings.statusLine;
  return sl && typeof sl === 'object' && !Array.isArray(sl) ? (sl as StatusLine) : undefined;
}

/** 针对已读取的 settings.json 给出安装计划（不写入任何内容）。 */
export function planInstall(settings: Settings, nodeCmd: string, tapPath: string): PlanAction {
  const sl = statusLineOf(settings);
  if (settings.statusLine !== undefined && !sl) return { action: 'skip', message: tr('statusLine em formato desconhecido; nada foi alterado') };
  if (!sl) {
    return {
      action: 'install',
      settings: { ...settings, statusLine: { type: 'command', command: wrapCommand(nodeCmd, tapPath) } },
      message: tr('sem statusline antes: criado um que só captura o uso (não imprime nada)'),
    };
  }
  if (sl.type !== undefined && sl.type !== 'command') return { action: 'skip', message: tr('statusLine do tipo "{0}" não é suportado; nada foi alterado', [String(sl.type)]) };
  if (typeof sl.command !== 'string' || !sl.command.trim()) return { action: 'skip', message: tr('statusLine sem comando; nada foi alterado') };
  if (isTapCommand(sl.command)) {
    const cur = unwrapCommand(sl.command);
    if (!cur) return { action: 'skip', message: tr('o comando já menciona o tap, mas não no formato esperado; confira à mão') };
    const next = wrapCommand(nodeCmd, tapPath, cur.original);
    if (next === sl.command) return { action: 'none', message: tr('já instalado') };
    return { action: 'install', settings: { ...settings, statusLine: { ...sl, command: next } }, message: tr('atualizado (novo caminho do OfficeCrew ou do node)') };
  }
  return {
    action: 'install',
    settings: { ...settings, statusLine: { ...sl, command: wrapCommand(nodeCmd, tapPath, sl.command) } },
    message: tr('instalado na frente de: {0}', [sl.command]),
  };
}

/** 移除计划：还原原始命令（或删除 tap 自己创建的 statusLine）。 */
export function planUninstall(settings: Settings): PlanAction {
  const sl = statusLineOf(settings);
  if (!sl || !isTapCommand(sl.command)) return { action: 'none', message: tr('não estava instalado') };
  const cur = unwrapCommand(sl.command);
  if (!cur) return { action: 'skip', message: tr('o comando menciona o tap, mas não no formato esperado; confira à mão') };
  if (!cur.original) {
    const rest = { ...settings };
    delete rest.statusLine;
    return { action: 'uninstall', settings: rest, message: tr('statusline criado pelo OfficeCrew removido') };
  }
  return { action: 'uninstall', settings: { ...settings, statusLine: { ...sl, command: cur.original } }, message: `restaurado: ${cur.original}` };
}

/** 在版本管理器之外安装的 `node` 在升级之间保持稳定的目录。 */
function stableNode(p: string, home: string): boolean {
  const dir = dirname(p);
  const stable = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', join(home, '.volta', 'bin'), join(home, '.asdf', 'shims'), join(home, '.local', 'share', 'mise', 'shims')];
  return stable.includes(dir);
}

/**
 * statusline 使用的 node 命令：当 PATH 中的 `node` 位于稳定位置
 *（Homebrew、/usr/local……）时用绝对路径；否则只用 `node` —— nvm/fnm 的路径每个版本都会变，而原
 * statusline（npx...）本来也依赖 PATH 中的 node。
 */
export function detectNodeCommand(env: NodeJS.ProcessEnv, home: string, isExecutable: (p: string) => boolean = canExecute): string {
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    const p = join(dir, 'node');
    if (!isExecutable(p)) continue;
    return stableNode(p, home) ? p : 'node';
  }
  return 'node';
}

function canExecute(p: string): boolean {
  try {
    accessSync(p, constants.X_OK);
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

export function formatAge(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h`;
  return tr('{0} dias', [Math.round(h / 24)]);
}

// ---------------------------------------------------------------------------------------------
// 副作用（文件）
// ---------------------------------------------------------------------------------------------

export interface RunOptions {
  command: 'install' | 'uninstall' | 'status';
  dryRun: boolean;
  nodeCmd?: string;
}

export interface RunContext {
  env: NodeJS.ProcessEnv;
  home: string;
  now: Date;
  tapPath: string;
  out: (line: string) => void;
}

class FatalError extends Error {}

export function parseArgs(argv: string[]): RunOptions | 'help' {
  let command: RunOptions['command'] | undefined;
  let dryRun = false;
  let nodeCmd: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') return 'help';
    if (a === '--dry-run') dryRun = true;
    else if (a === '--node') {
      nodeCmd = argv[++i];
      if (!nodeCmd) throw new FatalError(tr('--node precisa de um caminho.'));
    } else if ((a === 'install' || a === 'uninstall' || a === 'status') && !command) command = a;
    else throw new FatalError(tr('opção desconhecida: {0}\n\n{1}', [a, USAGE]));
  }
  if (!command) throw new FatalError(tr('diga o que fazer: install, uninstall ou status.\n\n{0}', [USAGE]));
  return { command, dryRun, nodeCmd };
}

function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** 对 HOME 中的路径显示为 `~/...`；在 Windows 上也处理 `\`（其余用 `/`，与 Git Bash 的写法一致）。 */
export function tildify(p: string, home: string): string {
  if (p !== home && !p.startsWith(`${home}/`) && !p.startsWith(`${home}${sep}`)) return p;
  return `~${p.slice(home.length).split(sep).join('/')}`;
}

export function readSettings(file: string): { settings: Settings; raw?: string } | { error: string } {
  if (!existsSync(file)) return { settings: {} };
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (err) {
    return { error: tr('não consegui ler ({0})', [(err as Error).message]) };
  }
  if (!raw.trim()) return { settings: {}, raw };
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { error: tr('não é um objeto JSON; nada foi alterado') };
    return { settings: parsed as Settings, raw };
  } catch {
    return { error: tr('JSON inválido; nada foi alterado') };
  }
}

/** 备份 + 保留文件权限的原子写入。返回备份路径。 */
export function writeSettings(file: string, settings: Settings, raw: string | undefined, now: Date): string | undefined {
  let mode = 0o600;
  if (raw !== undefined) mode = statSync(file).mode & 0o777;
  const tmp = `${file}.officecrew-tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`, { mode });
  chmodSync(tmp, mode);
  // 现在重新读取：备份就是 rename 将替换掉的那个文件。若读取之后有变化，则中止（不做合并）。
  let current: string | undefined;
  try {
    current = readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      unlinkSync(tmp);
      throw err;
    }
  }
  if (current !== raw) {
    unlinkSync(tmp);
    throw new Error(tr('o arquivo mudou desde a leitura; nada foi alterado, rode o comando de novo'));
  }
  let backup: string | undefined;
  if (current !== undefined) {
    backup = `${file}.officecrew-backup-${stamp(now)}`;
    for (let i = 2; existsSync(backup); i++) backup = `${file}.officecrew-backup-${stamp(now)}-${i}`;
    writeFileSync(backup, current, { mode: 0o600 });
  }
  renameSync(tmp, file);
  return backup;
}

/** 采集到的用量目录（OFFICECREW_USAGE_DIR 或 ~/.officecrew/usage）；mod-install 也会用到。 */
export function usageDirOf(env: NodeJS.ProcessEnv, home: string): string {
  const d = env.OFFICECREW_USAGE_DIR?.trim();
  return d ? resolve(d.replace(/^~(?=\/|$)/, home)) : join(home, '.officecrew', 'usage');
}

/**
 * 在创建或使用用量目录之前，把 ~/.officecrew（旧名称）移到 ~/.officecrew；mod-install 也会用到。
 * 即使 OFFICECREW_USAGE_DIR 指向别处也同样有效（那里还存放名称和统计，Docker 之外的部分）。
 * 返回要输出的一行（undefined = 无需操作）；在模拟运行时，只说会做什么。
 */
export function migrateLegacyState(home: string, dryRun: boolean): string | undefined {
  if (dryRun) {
    let legacy = false;
    try {
      legacy = statSync(join(home, `.${LEGACY_NAME}`)).isDirectory();
    } catch {
      legacy = false;
    }
    return legacy ? tr('~ ~/.{0} (nome antigo) vai para ~/.officecrew (simulação: nada movido)', [LEGACY_NAME]) : undefined;
  }
  const r = migrateLegacyStateDir(home);
  const msg = describeStateMigration(r);
  return msg && `${r.error ? '!' : '✓'} ${msg}`;
}

/** 某账户最后一次采集到的用量的时间（tap 文件），或 undefined。 */
function lastCapture(dir: string, env: NodeJS.ProcessEnv, home: string): { at: number; five?: number; week?: number } | undefined {
  const file = join(usageDirOf(env, home), `${basename(dir)}.json`);
  try {
    const j = JSON.parse(readFileSync(file, 'utf8')) as Record<string, { utilization?: unknown } | unknown>;
    const at = typeof j.fetchedAt === 'number' ? j.fetchedAt : statSync(file).mtimeMs;
    const pct = (w: unknown) => (w && typeof w === 'object' && typeof (w as { utilization?: unknown }).utilization === 'number' ? ((w as { utilization: number }).utilization) : undefined);
    return { at, five: pct(j.five_hour), week: pct(j.seven_day) };
  } catch {
    return undefined;
  }
}

/** 对所有账户执行该命令。返回退出码。 */
export function run(opts: RunOptions, ctx: RunContext): number {
  const { env, home, out } = ctx;
  const dirs = discoverClaudeDirs(env, home);
  if (!dirs.length) {
    out(tr('Nenhuma conta do Claude Code encontrada (~/.claude* com projects/ ou sessions/). Use OFFICECREW_CLAUDE_DIRS se estiverem em outro lugar.'));
    return 1;
  }
  const nodeCmd = opts.nodeCmd ?? detectNodeCommand(env, home);
  // 旧名称：tap 现在写入 ~/.officecrew/usage；原先在 ~/.officecrew 的内容一并迁移。
  if (opts.command === 'install') {
    const moved = migrateLegacyState(home, opts.dryRun);
    if (moved) out(moved);
  }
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
      const sl = statusLineOf(read.settings);
      const wrapped = sl && isTapCommand(sl.command) ? unwrapCommand(sl.command) : undefined;
      const state = wrapped
        ? tr('instalado{0}', [wrapped.original ? tr(' (na frente de: {0})', [wrapped.original]) : tr(' (sem statusline original)')])
        : sl && typeof sl.command === 'string'
          ? tr('não instalado (statusline atual: {0})', [sl.command])
          : tr('não instalado (sem statusline)');
      if (wrapped?.tapPath && resolve(wrapped.tapPath) !== resolve(ctx.tapPath)) out(tr('! {0}: o tap aponta para {1}; rode npm run usage:install para atualizar', [label, wrapped.tapPath]));
      const cap = lastCapture(dir, env, home);
      const capText = cap
        ? tr('último uso capturado há {0}{1}{2}', [formatAge(ctx.now.getTime() - cap.at), cap.five !== undefined ? ` · 5h ${Math.round(cap.five)}%` : '', cap.week !== undefined ? tr(' · semana {0}%', [Math.round(cap.week)]) : ''])
        : wrapped
          ? tr('nenhum uso capturado ainda (o Claude Code envia os limites depois da primeira resposta numa sessão aberta)')
          : tr('nenhum uso capturado');
      out(`• ${label}: ${state}; ${capText}`);
      continue;
    }
    const plan = opts.command === 'install' ? planInstall(read.settings, nodeCmd, ctx.tapPath) : planUninstall(read.settings);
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
      out(tr('~ {0}: {1} (simulação: nada gravado)', [label, plan.message]));
      out(`    statusLine → ${JSON.stringify(plan.settings.statusLine ?? null)}`);
      continue;
    }
    try {
      const backup = writeSettings(file, plan.settings, read.raw, ctx.now);
      out(`✓ ${label}: ${plan.message}${backup ? tr(' · backup em {0}', [tildify(backup, home)]) : ''}`);
      changed++;
    } catch (err) {
      out(tr('✗ {0}: não consegui gravar ({1})', [label, (err as Error).message]));
      failures++;
    }
  }
  if (opts.command === 'install' && changed) {
    out('');
    out(tr('Pronto. Os números aparecem no OfficeCrew depois da próxima resposta de cada sessão. Sessões já'));
    out(tr('abertas costumam recarregar o settings.json sozinhas; se o uso não aparecer, reabra a sessão.'));
    out(tr('Uso capturado em {0}. Para desfazer: npm run usage:uninstall', [tildify(usageDirOf(env, home), home)]));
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
  process.exitCode = run(parsed, { env: process.env, home, now: new Date(), tapPath: TAP_SCRIPT, out: (l) => console.log(l) });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err: unknown) => {
    console.error(err instanceof FatalError ? tr('[usage] Erro: {0}', [err.message]) : tr('[usage] Erro inesperado: {0}', [String(err)]));
    process.exitCode = 1;
  });
}

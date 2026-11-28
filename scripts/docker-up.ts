// 在本地 Docker 中启动（或停止）OfficeCrew。在“宿主机”上用 tsx 运行：
//
//   npm run docker:up                 # 检测账户、生成 override、构建并启动
//   npm run docker:up -- --no-build   # 启动但不重新构建镜像
//   npm run docker:down               # 停止容器
//
// 启动时会做什么：
// 1. 发现宿主机上的 Claude Code 配置目录（规则与服务端相同：~/.claude*、
//    CLAUDE_CONFIG_DIR 或 OFFICECREW_CLAUDE_DIRS），并用 detectAccounts 读取账户元数据。
// 2. 生成 docker-compose.override.yml，只挂载 <账户>/projects 和 <账户>/sessions，
//    以只读方式挂到 /claude/<账户>/... —— 绝不挂整个账户目录（那里有凭证和配置）
//    —— 以及把 statusline 采集的用量目录
//   （~/.officecrew/usage，缺失时创建）以只读方式挂到 /usage。把
//    OFFICECREW_CLAUDE_DIRS、OFFICECREW_ACCOUNTS、OFFICECREW_USAGE_DIR 和宿主机时区（TZ）传给容器。
//    Codex 账户（~/.codex*、CODEX_HOME 或 OFFICECREW_CODEX_DIRS；OFFICECREW_CODEX=0 关闭）：只挂载每个账户的
//    sessions/、archived_sessions/ 和 thread-writer-locks/，以只读方式挂到 /codex/<账户>/... ——
//    绝不挂 auth.json、config.toml、shell_snapshots/、history.jsonl、日志和 SQLite。它们放入
//    OFFICECREW_CODEX_DIRS，并以 `provider: 'codex'` 和“宿主机”目录（`codex queue` 在那里运行）放入
//    OFFICECREW_ACCOUNTS。
// 3. 迁移旧名称（OfficeCrew，直到 0.3.2）遗留的内容：~/.officecrew 变为 ~/.officecrew，容器
//    `officecrew` 和网络 officecrew_default 被移除，若新卷还不存在，则把
//    officecrew_officecrew-data 的数据复制过去（旧的保留，需手动删除）。还会提示环境变量和 .env 中的 HABBLAUD_*
//    已不再生效。
// 4. 运行 `docker compose up -d --build`，等待 /api/health 并显示 URL。
// 5. 最后说明 OfficeCrew World 是否开启（OFFICECREW_WORLD_URL 来自环境变量或 .env，按服务端的方式
//    校验）以及指向哪个服务端；没有该变量时默认开启并指向 server.officecrew.com（"(默认)"），
//    OFFICECREW_WORLD=0 则全部关闭。
// 6. 在“已经”安装了其他版本 mod 的账户上更新 OfficeCrew 的 mod（在
//    更新 OfficeCrew 之后）：重新读取本目录的 marketplace，并用每个账户的
//    CLAUDE_CONFIG_DIR 运行 `claude plugin update`。绝不自行安装；若缺少 `claude` 或执行失败，只是一个提示。在有 mod
//    但没有消息插件的账户上（后者是后来才有的），只提示运行 npm run mod:install。
//
// 实时 5 小时/每周用量：OfficeCrew 的 mod（npm run mod:install；Claude Code 2.1.287+）或（在
// 更早版本中）statusline tap（npm run usage:install）。两者都把数字写入挂载到
// /usage 的目录。没有它们时，使用启动时从账户读取的 /usage 缓存。
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { AccountInfo, SourceInfo } from '../shared/types';
import { codexDirsRefused, detectAccounts, discoverClaudeDirs, type DetectedAccount } from '../server/accounts/detect';
import { detectCodexAccounts, discoverCodexDirs } from '../server/sources/codex/accounts';
import { describeStateMigration, LEGACY_NAME, legacyEnvWarning, migrateLegacyStateDir } from '../server/legacy';
import { makeClaudeRunner, MIN_CLAUDE_VERSION, readPackageVersion, updateInstalledMods, type ModUpdateResult } from './mod-install';
import { tr } from '../shared/i18n';
import { readEnvValue } from '../server/remote/envfile';
import { parseWorldConfig } from '../server/config';
import { ensureServerCert, remoteTargets, remoteTlsBase, tlsPaths } from '../server/remote/tls';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const HOME = process.env.HOME || homedir();
const STATE_DIR = join(HOME, '.officecrew');
const OVERRIDE_FILE = join(ROOT, 'docker-compose.override.yml');
/** 本目录的 .env，Compose 会自动读取。 */
const ENV_FILE = join(ROOT, '.env');
/** 由 OfficeCrew 的 mod 或 statusline tap（scripts/statusline-tap.mjs）在宿主机上采集的用量。 */
const USAGE_DIR = process.env.OFFICECREW_USAGE_DIR?.trim() ? resolve(process.env.OFFICECREW_USAGE_DIR.trim()) : join(STATE_DIR, 'usage');
/** 该目录在容器中显示的位置。 */
const CONTAINER_USAGE_DIR = '/usage';
/** 容器在哪里读取远程访问的证书（server/http/remote.ts）。 */
const CONTAINER_REMOTE_TLS_DIR = '/remote-tls';
const SERVICE = 'officecrew';
/** 容器内挂载的根目录：/claude/<账户>/{projects,sessions}。 */
const CONTAINER_ROOT = '/claude';
/** 每个账户只有这些子目录会进入容器。 */
const MOUNTED_SUBDIRS = ['projects', 'sessions'] as const;
/** 容器内 Codex 挂载的根目录：/codex/<账户>/{sessions,archived_sessions,thread-writer-locks}。 */
const CODEX_CONTAINER_ROOT = '/codex';
/**
 * 每个 Codex 目录中只有这些子目录会进入容器（对话和打开会话的锁）。
 * auth.json、config.toml、shell_snapshots/、history.jsonl、日志和 SQLite 都留在宿主机。
 */
export const CODEX_MOUNTED_SUBDIRS = ['sessions', 'archived_sessions', 'thread-writer-locks'] as const;
const DEFAULT_PORT = 4747;
const HEALTH_TIMEOUT_MS = 120_000;
/** 镜像和数据卷，按 Compose 的命名方式（docker-compose.yml 中的 `name: officecrew`）。 */
const IMAGE = 'officecrew:local';
const DATA_VOLUME = 'officecrew_officecrew-data';
/** OfficeCrew 中的同一套配置（直到 0.3.2），仅用于迁移：固定的 container_name、默认网络、数据卷和镜像。 */
const LEGACY_DOCKER = {
  container: LEGACY_NAME,
  network: `${LEGACY_NAME}_default`,
  volume: `${LEGACY_NAME}_${LEGACY_NAME}-data`,
  image: `${LEGACY_NAME}:local`,
} as const;

const USAGE = tr('Uso: npm run docker:up [-- opções]\n\nOpções:\n  --no-build   sobe sem reconstruir a imagem\n  --down       derruba o container (o mesmo que npm run docker:down)\n  -h, --help   mostra esta ajuda\n\nVariáveis: OFFICECREW_PORT (porta no host, padrão {0}), OFFICECREW_CLAUDE_DIRS\n(config dirs separados por vírgula, se as contas não estiverem em ~/.claude*), OFFICECREW_CODEX_DIRS\n(pastas do Codex, se não estiverem em ~/.codex* nem em CODEX_HOME) e OFFICECREW_CODEX=0 (sem o Codex).', [DEFAULT_PORT]);

// ---------------------------------------------------------------------------------------------
// 终端输出
// ---------------------------------------------------------------------------------------------

const say = (msg: string) => console.log(`[docker-up] ${msg}`);
const warn = (msg: string) => console.warn(tr('[docker-up] Atenção: {0}', [msg]));

class FatalError extends Error {}

function fail(msg: string): never {
  throw new FatalError(msg);
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

const USAGE_STATUS: Record<AccountInfo['usageStatus'], string> = {
  ok: tr('uso atualizado'),
  stale: tr('uso desatualizado'),
  disabled: tr('sem dados de uso'),
};

// ---------------------------------------------------------------------------------------------
// 参数
// ---------------------------------------------------------------------------------------------

export interface Options {
  down: boolean;
  build: boolean;
  help: boolean;
}

export function parseArgs(argv: string[]): Options {
  const opts: Options = { down: false, build: true, help: false };
  for (const arg of argv) {
    if (arg === '--down') opts.down = true;
    else if (arg === '--no-build') opts.build = false;
    else if (arg === '-h' || arg === '--help') opts.help = true;
    else fail(tr('opção desconhecida: {0}\n\n{1}', [arg, USAGE]));
  }
  return opts;
}

export function hostPort(env: NodeJS.ProcessEnv): number {
  const raw = env.OFFICECREW_PORT?.trim();
  if (!raw) return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port <= 0 || port >= 65536) fail(tr('OFFICECREW_PORT inválida: "{0}" (use um número de 1 a 65535).', [raw]));
  return port;
}

// ---------------------------------------------------------------------------------------------
// 挂载计划与 Compose override（纯函数，无副作用）
// ---------------------------------------------------------------------------------------------

export interface BindMount {
  /** 宿主机上的真实路径（符号链接已解析：Docker Desktop 不会跟随它们）。 */
  source: string;
  /** 容器内的路径。 */
  target: string;
}

export interface AccountMount {
  account: DetectedAccount;
  /** 账户在宿主机上的配置目录。 */
  hostDir: string;
  /** 账户在容器中的位置：/claude/<id>。 */
  mountDir: string;
  binds: BindMount[];
}

/** 服务端显示的用量窗口（缓存中的其他键会被忽略）。 */
const USAGE_WINDOWS = ['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet'] as const;

type CachedWindow = { utilization: unknown; resets_at?: unknown };
type CachedUsage = { fetchedAtMs: unknown; utilization: Partial<Record<(typeof USAGE_WINDOWS)[number], CachedWindow>> };

export interface AccountPayload {
  id: string;
  /** 仅用于 Codex 账户（为空 = Claude Code）。 */
  provider?: 'codex';
  configDir: string;
  mountDir: string;
  short: string;
  name: string;
  email?: string;
  organization?: string;
  plan?: string;
  color: string;
  cachedUsage?: CachedUsage;
}

/** 存在目录的真实路径，或 undefined。 */
function realDir(p: string): string | undefined {
  try {
    const real = realpathSync(p);
    return statSync(real).isDirectory() ? real : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 只挂载每个账户的 projects/ 和 sessions/（存在的那些）。`accounts` 来自
 * detectAccounts(dirs)，顺序与 `dirs` 相同；id（去重后的 basename）成为
 * 容器中的目录名，因此容器内的服务端推导出的 id 完全相同。
 */
export function planMounts(dirs: string[], accounts: DetectedAccount[], resolveDir: (p: string) => string | undefined = realDir): AccountMount[] {
  const out: AccountMount[] = [];
  dirs.forEach((hostDir, i) => {
    const account = accounts[i];
    const mountDir = posix.join(CONTAINER_ROOT, account.id);
    const binds: BindMount[] = [];
    for (const sub of MOUNTED_SUBDIRS) {
      const source = resolveDir(join(hostDir, sub));
      if (source) binds.push({ source, target: posix.join(mountDir, sub) });
    }
    if (binds.length) out.push({ account, hostDir, mountDir, binds });
  });
  return out;
}

/**
 * 只挂载每个 Codex 目录的 sessions/、archived_sessions/ 和 thread-writer-locks/（存在的那些），挂到
 * /codex/<id>。`accounts` 来自 detectCodexAccounts(dirs)，顺序与 `dirs` 相同；id 成为容器中的目录名，
 * 因此容器内的服务端推导出相同的 id。
 */
export function planCodexMounts(dirs: string[], accounts: DetectedAccount[], resolveDir: (p: string) => string | undefined = realDir): AccountMount[] {
  const out: AccountMount[] = [];
  dirs.forEach((hostDir, i) => {
    const account = accounts[i];
    const mountDir = posix.join(CODEX_CONTAINER_ROOT, account.id);
    const binds: BindMount[] = [];
    for (const sub of CODEX_MOUNTED_SUBDIRS) {
      const source = resolveDir(join(hostDir, sub));
      if (source) binds.push({ source, target: posix.join(mountDir, sub) });
    }
    if (binds.length) out.push({ account, hostDir, mountDir, binds });
  });
  return out;
}

/** Codex 账户供 OFFICECREW_ACCOUNTS 使用的元数据：`provider: 'codex'` 和 `configDir` 中的“宿主机”目录。 */
export function codexAccountsPayload(mounts: AccountMount[]): AccountPayload[] {
  return mounts.map(({ account: a, hostDir, mountDir }) => {
    const p: AccountPayload = { id: a.id, provider: 'codex', configDir: hostDir, mountDir, short: a.short, name: a.name, color: a.color };
    if (a.plan) p.plan = a.plan;
    return p;
  });
}

/** 运行 docker:up 的环境中 OFFICECREW_CODEX 已关闭（0、false、off、no）。 */
export function codexDisabled(env: NodeJS.ProcessEnv): boolean {
  const v = env.OFFICECREW_CODEX?.trim();
  return !!v && !/^(1|true|yes|sim|on)$/i.test(v);
}

/**
 * 从 Claude Code 的用量缓存（`cachedUsageUtilization`）中只保留采集时间和每个显示窗口的
 * 百分比与重置时间。账户标识、花费和其他字段一律排除（容器环境可通过 `docker inspect`
 * 看到）。
 */
export function sanitizeCachedUsage(raw: unknown): CachedUsage | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const c = raw as Record<string, unknown>;
  const fetchedAtMs = c.fetchedAtMs ?? c.fetchedAt;
  if (fetchedAtMs === undefined || !c.utilization || typeof c.utilization !== 'object') return undefined;
  const util = c.utilization as Record<string, unknown>;
  const out: CachedUsage = { fetchedAtMs, utilization: {} };
  for (const key of USAGE_WINDOWS) {
    const w = util[key];
    if (!w || typeof w !== 'object') continue;
    const { utilization, resets_at } = w as Record<string, unknown>;
    if (utilization === undefined || utilization === null) continue;
    out.utilization[key] = resets_at === undefined || resets_at === null ? { utilization } : { utilization, resets_at };
  }
  return Object.keys(out.utilization).length ? out : undefined;
}

/** 供 OFFICECREW_ACCOUNTS 使用的账户元数据（容器看不到宿主机上的 .claude.json）。 */
export function accountsPayload(mounts: AccountMount[]): AccountPayload[] {
  return mounts.map(({ account: a, mountDir }) => {
    const p: AccountPayload = { id: a.id, configDir: a.configDir, mountDir, short: a.short, name: a.name, color: a.color };
    if (a.email) p.email = a.email;
    if (a.organization) p.organization = a.organization;
    if (a.plan) p.plan = a.plan;
    const cached = sanitizeCachedUsage(a.cachedUsage);
    if (cached) p.cachedUsage = cached;
    return p;
  });
}

/**
 * 安全的 YAML 标量：JSON 字符串（作为双引号包裹的 YAML 字符串是有效的），并把 `$` 翻倍，
 * 这样 Compose 就不会尝试在值内部插值变量。
 */
export function yamlString(value: string): string {
  return JSON.stringify(value.replaceAll('$', '$$$$'));
}

/**
 * 宿主机的时区（TZ 或系统时区），传给容器：没有它，容器里的 Node 使用 UTC，timelapse 和当日面板的
 * “一天”就会在巴西利亚时间 21 点翻篇。无效则为 undefined。
 */
export function hostTimeZone(env: NodeJS.ProcessEnv = process.env): string | undefined {
  let tz = env.TZ?.trim().replace(/^:/, '');
  if (!tz) {
    try {
      tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      return undefined;
    }
  }
  return tz && /^[A-Za-z0-9_+\-]+(?:\/[A-Za-z0-9_+\-]+)*$/.test(tz) ? tz : undefined;
}

/**
 * `usageDir`：宿主机上存放 statusline tap 采集的用量的目录（已存在；真实路径），
 * 以只读方式挂载到 /usage。`timeZone`：宿主机时区，作为 TZ 传入。`codex`：Codex 账户的挂载
 *（planCodexMounts）。
 */
export function renderOverride(
  mounts: AccountMount[],
  generatedAt: Date = new Date(),
  usageDir?: string,
  timeZone?: string,
  codex: AccountMount[] = [],
  remoteTlsDir?: string,
  extraPorts: string[] = [],
): string {
  const env: Array<[string, string]> = [
    ['OFFICECREW_CLAUDE_DIRS', mounts.map((m) => m.mountDir).join(',')],
    ['OFFICECREW_ACCOUNTS', JSON.stringify([...accountsPayload(mounts), ...codexAccountsPayload(codex)])],
  ];
  if (codex.length) env.push(['OFFICECREW_CODEX_DIRS', codex.map((m) => m.mountDir).join(',')]);
  if (usageDir) env.push(['OFFICECREW_USAGE_DIR', CONTAINER_USAGE_DIR]);
  if (timeZone) env.push(['TZ', timeZone]);
  const lines = [
    `# Gerado por scripts/docker-up.ts em ${generatedAt.toISOString()} — não edite: é recriado a cada \`npm run docker:up\`.`,
    '# Contém caminhos do host e e-mails das contas: fica fora do git e com permissão 600.',
    '# Montagens: SOMENTE <conta>/projects, <conta>/sessions e a pasta do uso do statusline, todas somente leitura.',
    ...(codex.length ? ['# Codex: SOMENTE <pasta>/sessions, <pasta>/archived_sessions e <pasta>/thread-writer-locks, somente leitura.'] : []),
    'services:',
    `  ${SERVICE}:`,
    '    environment:',
    ...env.map(([k, v]) => `      ${k}: ${yamlString(v)}`),
  ];
  // Compose 会把这里的端口与 docker-compose.yml 中的合并。
  if (extraPorts.length) lines.push('    ports:', ...extraPorts.map((p) => `      - ${yamlString(p)}`));
  const binds = [...mounts, ...codex].flatMap((m) => m.binds);
  if (usageDir) binds.push({ source: usageDir, target: CONTAINER_USAGE_DIR });
  // 远程访问：只挂服务端证书所在的目录（CA 私钥留在宿主机上）。
  if (remoteTlsDir) binds.push({ source: remoteTlsDir, target: CONTAINER_REMOTE_TLS_DIR });
  if (binds.length) {
    lines.push('    volumes:');
    for (const b of binds) {
      lines.push(
        '      - type: bind',
        `        source: ${yamlString(b.source)}`,
        `        target: ${yamlString(b.target)}`,
        '        read_only: true',
        '        bind:',
        '          create_host_path: false',
      );
    }
  }
  return `${lines.join('\n')}\n`;
}

/**
 * docker:up 结尾关于 mod 的提示：只在没有任何账户安装 mod 时出现（已安装的人会收到
 * 自动更新或警告）。没有 Claude Code CLI 就无法判断：保持安静。
 */
export function modHint(mod: Pick<ModUpdateResult, 'installed' | 'unavailable'>): string[] {
  if (mod.installed || mod.unavailable) return [];
  return [
    tr('  Uso de 5h/semanal ao vivo, responder e mandar mensagens pelo escritório: npm run mod:install (uma vez; Claude Code {0}+).', [MIN_CLAUDE_VERSION]),
    tr('  Em versões anteriores do Claude Code: npm run usage:install e npm run hooks:install. Sem eles, vale o cache do /usage.'),
  ];
}

// ---------------------------------------------------------------------------------------------
// 旧名称（OfficeCrew，直到 0.3.2）：Docker 启动计划和 .env 中的名称（纯函数）
// ---------------------------------------------------------------------------------------------

/** 启动之前 Docker 中已经存在的内容。 */
export interface DockerState {
  /** OfficeCrew 的 `officecrew` 容器（固定 container_name：占住名称和端口）。 */
  legacyContainer: boolean;
  /** officecrew_default 网络。 */
  legacyNetwork: boolean;
  /** officecrew_officecrew-data 卷（角色名字、时间线、统计）。 */
  legacyVolume: boolean;
  /** officecrew:local 镜像。 */
  legacyImage: boolean;
  /** OfficeCrew 的数据卷（officecrew_officecrew-data）。 */
  dataVolume: boolean;
}

export type UpStep =
  | { kind: 'remove-container'; name: string }
  | { kind: 'remove-network'; name: string }
  | { kind: 'compose'; args: string[] }
  | { kind: 'copy-volume'; from: string; to: string };

export interface UpPlan {
  steps: UpStep[];
  /** 用于删除 OfficeCrew 残留的命令，在本次启动迁移了内容时于结尾显示。 */
  cleanup: string[];
}

/**
 * 启动 OfficeCrew 的步骤。启动前先移除 OfficeCrew 的容器及其网络。如果旧卷存在而新卷
 * 还不存在，则复制数据：Compose 先创建卷（带它自己的 labels；手工创建的卷会引发警告
 * 并要求重建）和容器，此时容器仍处于停止状态；复制完成之后它才启动。旧卷
 * 绝不会在这里被删除。
 */
export function planUp(state: DockerState, build: boolean): UpPlan {
  const steps: UpStep[] = [];
  if (state.legacyContainer) steps.push({ kind: 'remove-container', name: LEGACY_DOCKER.container });
  if (state.legacyNetwork) steps.push({ kind: 'remove-network', name: LEGACY_DOCKER.network });
  const copy = state.legacyVolume && !state.dataVolume;
  if (copy) {
    steps.push(
      { kind: 'compose', args: build ? ['up', '--no-start', '--build'] : ['up', '--no-start'] },
      { kind: 'copy-volume', from: LEGACY_DOCKER.volume, to: DATA_VOLUME },
      { kind: 'compose', args: ['up', '-d'] },
    );
  } else steps.push({ kind: 'compose', args: build ? ['up', '-d', '--build'] : ['up', '-d'] });

  const cleanup: string[] = [];
  if (state.legacyContainer || copy) {
    if (state.legacyVolume) cleanup.push(`docker volume rm ${LEGACY_DOCKER.volume}`);
    if (state.legacyImage) cleanup.push(`docker image rm ${LEGACY_DOCKER.image}`);
  }
  return { steps, cleanup };
}

/**
 * 一次性的 `docker run`，用 OfficeCrew 自己的镜像把卷 `from`（只读）复制到 `to`，以 root 身份
 *（该镜像以 `node` 运行）且不联网；`to` 的根目录保留 `from` 的所有者和权限。
 * 由于 `--rm`，镜像的 VOLUME /data 产生的匿名卷也会一并删除。
 */
export function copyVolumeArgs(from: string, to: string, image: string = IMAGE): string[] {
  const script = 'set -e; cp -a /from/. /to/; chown "$(stat -c %u:%g /from)" /to; chmod "$(stat -c %a /from)" /to';
  const flags = ['--rm', '--pull', 'never', '--network', 'none', '--no-healthcheck', '--user', '0:0', '--entrypoint', 'sh'];
  return ['run', ...flags, '-v', `${from}:/from:ro`, '-v', `${to}:/to`, image, '-c', script];
}

/** .env 中的变量名（`NAME=value` 行，可带 `export`）。值不在此列。 */
export function envFileKeys(text: string): string[] {
  const keys: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    if (m) keys.push(m[1]);
  }
  return keys;
}

/** docker-compose.yml 传给容器的 OfficeCrew World 变量。 */
const WORLD_ENV_KEYS = ['OFFICECREW_WORLD', 'OFFICECREW_WORLD_URL', 'OFFICECREW_WORLD_DEV'] as const;

/**
 * docker:up 结尾的 OfficeCrew World 这一行：容器将读取的内容（环境变量优先于 .env，与
 * Compose 一致），用服务端同一个 parseWorldConfig 校验（容器里没有 `--dev`：只有 OFFICECREW_WORLD_DEV）。
 * 只显示归一化之后的地址，绝不显示原始值（其中可能带有用户名和密码）。
 */
export function worldLine(env: NodeJS.ProcessEnv, envFile = ''): string {
  const vars: NodeJS.ProcessEnv = {};
  for (const key of WORLD_ENV_KEYS) {
    const value = key in env ? env[key] : readEnvValue(envFile, key);
    if (value !== undefined) vars[key] = value;
  }
  const world = parseWorldConfig(vars, []);
  if (world.url) return tr('OfficeCrew World: ligado: {0}', [world.url]);
  // 没有 URL（或 URL 被拒绝）时，警告的原因比变量值更有用。
  if (world.warning) return tr('OfficeCrew World: desligado ({0}).', [world.warning]);
  return tr('OfficeCrew World: desligado (OFFICECREW_WORLD={0}).', [vars.OFFICECREW_WORLD?.trim() ?? '0']);
}

// ---------------------------------------------------------------------------------------------
// 宿主机状态（~/.officecrew）
// ---------------------------------------------------------------------------------------------

/** 本目录的 .env（没有则为 ''）。 */
function readEnvFile(): string {
  try {
    return readFileSync(ENV_FILE, 'utf8');
  } catch {
    return '';
  }
}

/** 提示环境变量和本目录 .env 中的 HABBLAUD_*（旧名称，已不再生效）。 */
function warnLegacyEnv(): void {
  let fileKeys: string[] = [];
  try {
    fileKeys = envFileKeys(readFileSync(ENV_FILE, 'utf8'));
  } catch {
    // 没有 .env（常见情况）或无法读取：无需提示
  }
  for (const msg of [legacyEnvWarning(Object.keys(process.env)), legacyEnvWarning(fileKeys, tr('no .env'))]) {
    if (msg) warn(msg);
  }
}

/** 把 ~/.officecrew（旧名称）移到 ~/.officecrew；在创建用量目录之前运行，以便只是一次 rename。 */
function migrateStateDir(): void {
  const result = migrateLegacyStateDir(HOME);
  const msg = describeStateMigration(result);
  if (msg) (result.error ? warn : say)(msg);
}

/** 在缺失时创建 statusline 用量目录，并返回真实路径（失败则为 undefined）。 */
function ensureUsageDir(): string | undefined {
  try {
    mkdirSync(USAGE_DIR, { recursive: true, mode: 0o700 });
    return realDir(USAGE_DIR);
  } catch (err) {
    warn(tr('não consegui criar {0} ({1}); o uso do statusline não vai aparecer no container.', [tildify(USAGE_DIR), (err as Error).message]));
    return undefined;
  }
}

function tildify(p: string): string {
  return p === HOME || p.startsWith(`${HOME}/`) ? `~${p.slice(HOME.length)}` : p;
}

// ---------------------------------------------------------------------------------------------
// Docker
// ---------------------------------------------------------------------------------------------

function checkDocker(): void {
  const info = spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], { encoding: 'utf8' });
  if (info.error) fail(tr('o comando "docker" não foi encontrado. Instale o Docker Desktop: https://www.docker.com/products/docker-desktop/'));
  if (info.status !== 0) fail(tr('o Docker não está respondendo. Abra o Docker Desktop, espere ele terminar de iniciar e tente de novo.'));
  const compose = spawnSync('docker', ['compose', 'version'], { encoding: 'utf8' });
  if (compose.status !== 0) fail(tr('o Docker Compose v2 ("docker compose") não está disponível. Atualize o Docker Desktop.'));
}

function compose(args: string[], port: number): void {
  // 显式的 OFFICECREW_PORT：优先于项目目录中可能存在的 .env。
  const res = spawnSync('docker', ['compose', ...args], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, OFFICECREW_PORT: String(port) } });
  if (res.error) fail(tr('não consegui rodar "docker compose {0}": {1}', [args.join(' '), res.error.message]));
  if (res.status !== 0) fail(tr('"docker compose {0}" falhou (código {1}).', [args.join(' '), res.status ?? res.signal]));
}

/** `docker <args>` 不在终端显示任何内容：成功则返回输出，失败则返回错误的最后一行。 */
function dockerQuiet(args: string[]): { ok: boolean; out: string; error: string } {
  const res = spawnSync('docker', args, { encoding: 'utf8' });
  // docker 的最后一行通常只是 "Run 'docker run --help' for more information"。
  const lines = (res.stderr ?? '').split('\n').filter((l) => l.trim() && !/^Run '.*--help'/.test(l));
  const error = res.error?.message || lines.pop()?.trim() || tr('código {0}', [res.status ?? res.signal]);
  return { ok: res.status === 0, out: res.stdout ?? '', error };
}

/** OfficeCrew 和 OfficeCrew 的 Docker 中已经存在的内容（planUp 的输入）。 */
function inspectDocker(): DockerState {
  const exists = (kind: 'network' | 'volume' | 'image', name: string) => dockerQuiet([kind, 'inspect', name]).ok;
  // 只有确实是 OfficeCrew 的 `officecrew` 容器才移除：来自旧镜像，或旧的 Compose 项目。
  const { container, image } = LEGACY_DOCKER;
  const c = dockerQuiet(['container', 'inspect', '--format', '{{.Config.Image}} {{index .Config.Labels "com.docker.compose.project"}}', container]);
  const [cImage = '', cProject = ''] = c.out.trim().split(' ');
  const legacyContainer = c.ok && (cImage === image || cProject === LEGACY_NAME);
  if (c.ok && !legacyContainer) warn(tr('existe um container {0} que não é do OfficeCrew (imagem {1}); ele fica como está.', [container, cImage || '?']));
  return {
    legacyContainer,
    legacyNetwork: exists('network', LEGACY_DOCKER.network),
    legacyVolume: exists('volume', LEGACY_DOCKER.volume),
    legacyImage: exists('image', image),
    dataVolume: exists('volume', DATA_VOLUME),
  };
}

/** 把 OfficeCrew 卷中的数据复制到 OfficeCrew 的卷。失败只是一个警告：办公室会不带这些数据启动。 */
function copyVolume(from: string, to: string): boolean {
  // 新卷必须由 Compose 创建：`docker run -v` 会创建一个没有它 labels 的卷。
  if (!dockerQuiet(['volume', 'inspect', to]).ok) {
    warn(tr('o Compose não criou o volume {0}; os dados do OfficeCrew não foram copiados e continuam em {1}.', [to, from]));
    return false;
  }
  say(tr('Copiando os dados do OfficeCrew (nomes dos personagens, linha do tempo e estatísticas) de {0} para {1}…', [from, to]));
  const res = dockerQuiet(copyVolumeArgs(from, to));
  if (!res.ok) {
    warn(
      tr('não consegui copiar os dados do OfficeCrew ({0}). O escritório sobe sem eles; os dados continuam em {1}.\n', [res.error, from]) +
        tr('  Para tentar de novo: npm run docker:down && docker volume rm {0} && npm run docker:up', [to]),
    );
    return false;
  }
  say(tr('Dados copiados; o volume {0} ficou intacto.', [from]));
  return true;
}

/** 执行 planUp 的步骤。能让 docker:up 中止的只有 Compose，以及无法移除的旧容器。 */
function runPlan(plan: UpPlan, port: number, build: boolean): { copyFailed: boolean } {
  let copyFailed = false;
  let created = false;
  for (const step of plan.steps) {
    switch (step.kind) {
      case 'remove-container': {
        say(tr('Removendo o container {0} (OfficeCrew, o nome antigo)…', [step.name]));
        const res = dockerQuiet(['rm', '-f', step.name]);
        if (!res.ok) fail(tr('não consegui remover o container antigo {0} ({1}). Remova com docker rm -f {2} e rode de novo.', [step.name, res.error, step.name]));
        break;
      }
      case 'remove-network': {
        const res = dockerQuiet(['network', 'rm', step.name]);
        if (!res.ok) warn(tr('não consegui remover a rede antiga {0} ({1}); apague depois com docker network rm {2}.', [step.name, res.error, step.name]));
        break;
      }
      case 'copy-volume':
        copyFailed = !copyVolume(step.from, step.to);
        break;
      case 'compose':
        if (step.args.includes('--no-start')) {
          say(tr('{0} o container, ainda parado, para receber os dados do OfficeCrew…', [build ? tr('Construindo a imagem e criando') : tr('Criando')]));
          created = true;
        } else if (created) say(tr('Subindo o container…'));
        else say(build ? tr('Construindo a imagem e subindo o container…') : tr('Subindo o container (sem reconstruir a imagem)…'));
        compose(step.args, port);
        break;
    }
  }
  return { copyFailed };
}

interface Health {
  ok: boolean;
  version?: string;
  demo?: boolean;
  docker?: boolean;
  sources?: SourceInfo[];
  accounts?: Array<{ id: string; usageStatus: AccountInfo['usageStatus'] }>;
}

async function fetchHealth(baseUrl: string, timeoutMs: number): Promise<Health | undefined> {
  try {
    const res = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return undefined;
    const body = (await res.json()) as Health;
    return body?.ok ? body : undefined;
  } catch {
    return undefined;
  }
}

const sleep = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));

async function waitHealthy(baseUrl: string): Promise<Health | undefined> {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const health = await fetchHealth(baseUrl, 3_000);
    if (health) return health;
    await sleep(1_000);
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// 命令
// ---------------------------------------------------------------------------------------------

function down(port: number): void {
  checkDocker();
  say(tr('Derrubando o container…'));
  compose(['down'], port);
  say(tr('Pronto. Os nomes dos personagens continuam guardados no volume officecrew-data.'));
}

async function up(opts: Options, port: number): Promise<void> {
  checkDocker();
  warnLegacyEnv();
  const baseUrl = `http://127.0.0.1:${port}`;
  const publicUrl = `http://localhost:${port}`;

  // 端口被 Docker 之外运行的 OfficeCrew 占用了（npm run dev / npm start）？
  const existing = await fetchHealth(baseUrl, 1_500);
  if (existing && !existing.docker) {
    fail(
      tr('já existe um OfficeCrew rodando fora do Docker em {0} (npm run dev ou npm start?).\n', [publicUrl]) +
        tr(`Pare-o antes, ou use outra porta: OFFICECREW_PORT=4848 npm run docker:up`),
    );
  }

  const dirs = discoverClaudeDirs(process.env, HOME);
  const accounts = detectAccounts(dirs, { home: HOME, env: process.env });
  const mounts = planMounts(dirs, accounts);
  if (!mounts.length) {
    warn(
      tr('nenhuma pasta do Claude Code (com projects/ ou sessions/) foi encontrada em ~/.claude*.\n') +
        tr('  O escritório vai abrir vazio (dá para ligar o modo demonstração na interface).\n') +
        tr('  Se as contas estiverem em outro lugar: OFFICECREW_CLAUDE_DIRS=/caminho/conta1,/caminho/conta2 npm run docker:up'),
    );
  }
  for (const m of mounts) {
    const subdirs = m.binds.map((b) => posix.basename(b.target)).join(' e ');
    say(tr('Conta {0} ({1}): monta {2} de {3}, somente leitura.', [m.account.short, m.account.id, subdirs, tildify(m.hostDir)]));
  }
  for (const dir of dirs) {
    if (!mounts.some((m) => m.hostDir === dir)) warn(tr('{0} não tem projects/ nem sessions/; conta ignorada.', [tildify(dir)]));
  }
  // 被列为或识别为 Claude Code 账户的 Codex 目录（CODEX_HOME）：不会作为 Claude 账户挂载。
  // 它会在下面作为 Codex 账户进入（只有对话和锁文件）。
  const claudeRefused = codexDirsRefused(process.env, HOME);
  const codexDirs = codexDisabled(process.env) ? [] : discoverCodexDirs(process.env, HOME);
  for (const dir of claudeRefused) if (!codexDirs.includes(dir)) warn(tr('{0} é uma pasta do Codex, não do Claude Code; conta ignorada.', [tildify(dir)]));
  const codexAccounts = detectCodexAccounts(codexDirs, {
    home: HOME,
    env: process.env,
    taken: { shorts: accounts.map((a) => a.short), colors: accounts.map((a) => a.color) },
  });
  const codexMounts = planCodexMounts(codexDirs, codexAccounts);
  for (const m of codexMounts) {
    const subdirs = m.binds.map((b) => posix.basename(b.target)).join(', ');
    say(tr('Codex {0} ({1}): monta {2} de {3}, somente leitura.', [m.account.short, m.account.id, subdirs, tildify(m.hostDir)]));
    if (!m.binds.some((b) => b.target.endsWith('/thread-writer-locks'))) {
      warn(tr('{0} ainda não tem thread-writer-locks/: no container, sessão aberta = conversa modificada nos últimos 30 min (rode o docker:up de novo depois de usar o Codex).', [tildify(m.hostDir)]));
    }
  }

  migrateStateDir();
  const usageDir = ensureUsageDir();
  if (usageDir) say(tr('Uso ao vivo (mod ou tap de statusline): monta {0} em {1}, somente leitura.', [tildify(USAGE_DIR), CONTAINER_USAGE_DIR]));
  const remoteTlsDir = prepareRemoteTls();
  const remotePorts = remoteTlsDir || remoteInsecure() ? remotePortsToPublish() : [];
  const tmp = `${OVERRIDE_FILE}.tmp`;
  writeFileSync(tmp, renderOverride(mounts, new Date(), usageDir, hostTimeZone(), codexMounts, remoteTlsDir, remotePorts), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, OVERRIDE_FILE);
  say(tr('docker-compose.override.yml gerado.'));

  const plan = planUp(inspectDocker(), opts.build);
  const { copyFailed } = runPlan(plan, port, opts.build);

  say(tr('Aguardando o OfficeCrew responder em {0}…', [publicUrl]));
  const health = await waitHealthy(baseUrl);
  if (!health) fail(tr('o OfficeCrew não respondeu em {0} s. Veja o que aconteceu com: npm run docker:logs', [HEALTH_TIMEOUT_MS / 1000]));

  console.log('');
  say(tr('OfficeCrew{0} no ar: {1}', [health.version ? ` ${health.version}` : '', publicUrl]));
  for (const acc of accounts) {
    const src = health.sources?.find((s) => s.label === acc.id);
    if (!src) continue;
    const usage = health.accounts?.find((a) => a.id === acc.id)?.usageStatus;
    const state = src.ok ? plural(src.sessions, tr('sessão aberta'), tr('sessões abertas')) : tr('erro ao ler ({0})', [src.error ?? tr('desconhecido')]);
    say(tr('  Conta {0} ({1}): {2}{3}', [acc.short, acc.id, state, usage ? ` · ${USAGE_STATUS[usage]}` : '']));
  }
  for (const m of codexMounts) {
    const src = health.sources?.find((s) => s.label === m.account.id && s.provider === 'codex');
    if (!src) continue;
    const usage = health.accounts?.find((a) => a.id === m.account.id)?.usageStatus;
    const state = src.ok ? plural(src.sessions, tr('sessão aberta'), tr('sessões abertas')) : tr('erro ao ler ({0})', [src.error ?? tr('desconhecido')]);
    say(`  Codex ${m.account.short} (${m.account.id}): ${state}${usage ? ` · ${USAGE_STATUS[usage]}` : ''}`);
  }
  for (const line of modHint(updateMods(dirs, accounts))) say(line);
  // 复制失败时，数据只存在于旧卷中：不要建议删除它。
  if (plan.cleanup.length && !copyFailed) say(tr('  Sobrou do OfficeCrew; depois de conferir o escritório, apague com: {0}', [plan.cleanup.join(' · ')]));
  say(`  ${worldLine(process.env, readEnvFile())}`);
  say(tr('  Logs: npm run docker:logs · Parar: npm run docker:down'));
}

/**
 * .env 中已开启远程访问（npm run remote:setup）：检查服务端证书，并在 Wi-Fi 的 IP 变化
 * 或证书临近过期时重签（CA 保持不变，因此手机仍信任它）。返回要挂载的目录。
 */
function prepareRemoteTls(): string | undefined {
  let env = '';
  try {
    env = readFileSync(ENV_FILE, 'utf8');
  } catch {
    return undefined;
  }
  if (!readEnvValue(env, 'OFFICECREW_REMOTE_USER')) return undefined;
  const paths = tlsPaths(remoteTlsBase(HOME));
  if (!statOk(paths.caCert)) {
    warn(tr('acesso remoto configurado, mas sem a CA local: rode npm run remote:setup.'));
    return undefined;
  }
  try {
    const targets = remoteTargets({ name: readEnvValue(env, 'OFFICECREW_REMOTE_NAME'), domain: readEnvValue(env, 'OFFICECREW_REMOTE_DOMAIN') });
    const r = ensureServerCert(paths, targets);
    if (r.issued) say(tr('Acesso remoto: certificado do servidor renovado ({0}).', [r.reason]));
    say(tr('Acesso remoto: monta {0} em {1}, somente leitura.', [tildify(paths.serverDir), CONTAINER_REMOTE_TLS_DIR]));
    return paths.serverDir;
  } catch (err) {
    warn(tr('acesso remoto: não consegui conferir o certificado ({0}).', [(err as Error).message]));
    return statOk(paths.serverCert) ? paths.serverDir : undefined;
  }
}

/**
 * 手机访问的端口，仅在它已配置时（.env 中有 OFFICECREW_REMOTE_USER）：远程端口（OFFICECREW_REMOTE_PORT，
 * 默认 4748），以及（若存在）OFFICECREW_REMOTE_HTTP_PORT（远程端口为 443 时 setup 会写入 80），它落到容器
 * 的同一端口，并用 HTTP 返回 308 跳到 https:// —— 只输入 "meuclaude.local" 的人会直接进 HTTPS。没有
 * setup 时，除 4747 之外不发布任何端口。
 */
export function remotePortsFrom(env: string): string[] {
  if (!readEnvValue(env, 'OFFICECREW_REMOTE_USER')) return [];
  const bind = readEnvValue(env, 'OFFICECREW_REMOTE_BIND') || '127.0.0.1';
  const valid = (n: number) => Number.isInteger(n) && n > 0 && n < 65536;
  const raw = readEnvValue(env, 'OFFICECREW_REMOTE_PORT');
  const port = raw ? Number(raw) : 4748;
  const out = valid(port) ? [`${bind}:${port}:4748`] : [];
  const http = Number(readEnvValue(env, 'OFFICECREW_REMOTE_HTTP_PORT'));
  if (valid(http) && http !== port) out.push(`${bind}:${http}:4748`);
  return out;
}

function remoteInsecure(): boolean {
  try {
    const env = readFileSync(ENV_FILE, 'utf8');
    return !!readEnvValue(env, 'OFFICECREW_REMOTE_USER') && /^(1|true|yes|sim|on)$/i.test(readEnvValue(env, 'OFFICECREW_REMOTE_INSECURE_HTTP') ?? '');
  } catch {
    return false;
  }
}

function remotePortsToPublish(): string[] {
  try {
    const ports = remotePortsFrom(readFileSync(ENV_FILE, 'utf8'));
    for (const p of ports) say(tr('Acesso remoto: publica {0} (porta {1} do container).', [p.split(':').slice(0, 2).join(':'), 4748]));
    return ports;
  } catch {
    return [];
  }
}

function statOk(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

/** 更新已安装者的 mod（见 mod-install.ts）。这里的任何情况都不会让 docker:up 中止。 */
function updateMods(dirs: string[], accounts: DetectedAccount[]): Pick<ModUpdateResult, 'installed' | 'unavailable'> {
  try {
    const labels = dirs.map((dir, i) => ({ dir, label: tr('Conta {0}', [accounts[i]?.short ?? tildify(dir)]) }));
    const mod = updateInstalledMods(labels, { env: process.env, home: HOME, root: ROOT, version: readPackageVersion(ROOT), claude: makeClaudeRunner() });
    for (const l of mod.lines) {
      if (l.level === 'warn') warn(l.text);
      else say(`  ${l.text}`);
    }
    return mod;
  } catch (err) {
    warn(tr('não consegui conferir o mod do OfficeCrew ({0}).', [(err as Error).message]));
    return { installed: false, unavailable: true };
  }
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(USAGE);
    return;
  }
  const port = hostPort(process.env);
  if (opts.down) down(port);
  else await up(opts, port);
}

// 只在被直接调用时执行（import 该模块——例如在测试中——不会启动任何东西）。
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err: unknown) => {
    if (err instanceof FatalError) console.error(tr('[docker-up] Erro: {0}', [err.message]));
    else console.error(tr('[docker-up] Erro inesperado:'), err);
    process.exitCode = 1;
  });
}

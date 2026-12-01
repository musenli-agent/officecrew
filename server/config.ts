// 服务端配置，来自环境变量（详见 server/README.md）。
import { existsSync, readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverClaudeDirs } from './accounts/detect';
import { applyToolPathFile, readToolPathFile } from './sources/tool-paths';
import { parseAllowedHosts } from './http/guard';
import { parseRemoteConfig, type RemoteConfig } from './http/remote';
import { parseGithubRepo } from './updates/checker';
import { tr } from '../shared/i18n';

export interface ServerConfig {
  port: number;
  host: string;
  /** `--dev`：Vite 以 middleware 模式（HMR）跑在同一服务器上。 */
  dev: boolean;
  /** 启动时接入演示模拟器。 */
  demo: boolean;
  /** 运行在容器里（注册表中的 PID 属于宿主机：无法检查它们）。 */
  inDocker: boolean;
  home: string;
  /** 合并 ~/.officecrew/paths.json 后的环境，供工具目录发现使用。 */
  toolEnv: NodeJS.ProcessEnv;
  /** 被观察的 Claude Code config 目录（每个账号一个）。 */
  claudeDirs: string[];
  /** OfficeCrew 保存自身状态的位置（持久化的名字）。 */
  dataDir: string;
  /**
   * 存放 Claude Code statusline 捕获的用量的目录（scripts/statusline-tap.mjs）：
   * OFFICECREW_USAGE_DIR 或 ~/.officecrew/usage。在 Docker 里，docker-up 会把该目录挂载为 /usage。
   */
  usageDir: string;
  /** Host/Origin 头额外接受的名称（OFFICECREW_ALLOWED_HOSTS）；localhost 和 IP 始终有效。 */
  allowedHosts: Set<string>;
  /**
   * 终端（GET /api/agents/:id/terminal）已开启：仅限本地绑定，即 OfficeCrew 只能从本机访问
   * （见 terminalOffReason）。它是所有展示或作用于会话的功能的总开关。
   */
  terminal: boolean;
  /**
   * 通过办公室发消息（POST /api/messages 与 plugin officecrew-mensagens 的收件箱）已开启：终端的
   * 开关成立，且 OFFICECREW_MENSAGENS 没有关闭（见 messagesOffReason）。
   */
  messages: boolean;
  /** 记录办公室时间线供延时摄影使用（<dataDir>/timeline）；OFFICECREW_TIMELINE=0 关闭。 */
  timeline: boolean;
  /** 项目根目录（package.json 所在处）；从这里提供 dist/client。 */
  rootDir: string;
  version: string;
  /** GitHub 仓库（"owner/name"，取自 package.json 的 `repository` 字段），新版本从那里发布。 */
  repo?: string;
  /** 向 GitHub 查询新版本（server/updates/checker.ts）；OFFICECREW_UPDATE_CHECK=0 关闭。 */
  updateCheck: boolean;
  /** 观察 Codex 的会话（sources/codex/）；OFFICECREW_CODEX=0 关闭。 */
  codex: boolean;
  /** 第二个端口，带登录，供局域网里的手机使用（http/remote.ts）；缺省 = 关闭。 */
  remote?: RemoteConfig;
  /** 变量不完整时，远程访问为何处于关闭状态。 */
  remoteWarning?: string;
  /** OfficeCrew World（server/world/）：账号、角色，以及后续阶段里世界中的楼。 */
  world: WorldConfig;
}

export interface WorldConfig {
  /** OFFICECREW_WORLD=1（true、yes、on）：/api/world/* 路由存在，界面显示该区块。默认关闭。 */
  enabled: boolean;
  /**
   * 世界服务器的 HTTP(S) 基地址，末尾不带斜杠（来自 OFFICECREW_WORLD_URL；`wss://` 会变成 `https://`）。没有它时，
   * 即使 OFFICECREW_WORLD=1 该功能也保持关闭：不预置任何服务器，所以没有明确选择就不会有数据离开本机。
   * WebSocket 是同一来源加 /v1/socket。
   */
  url?: string;
  /**
   * `--dev` 或 OFFICECREW_WORLD_DEV=1：对 127.0.0.1 和 host.docker.internal 也接受 `http://` 与 `ws://`（本地的世界
   * 服务器；从 OfficeCrew 容器里看，那台主机就是 host.docker.internal）。
   */
  dev: boolean;
  /** OFFICECREW_WORLD_URL 被拒绝的原因（启动时写入日志）。 */
  warning?: string;
}

export function isTruthy(v: string | undefined): boolean {
  return !!v && /^(1|true|yes|sim|on)$/i.test(v.trim());
}

/** 从 `from` 开始向上查找项目的 package.json。 */
export function findRoot(from: string): string {
  let dir = from;
  for (let i = 0; i < 6; i++) {
    const pkg = join(dir, 'package.json');
    if (existsSync(pkg)) {
      try {
        const name = (JSON.parse(readFileSync(pkg, 'utf8')) as { name?: unknown }).name;
        if (name === 'officecrew') return dir;
      } catch {
        // package.json 读不出来：继续向上找
      }
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return resolve(from, '..');
}

/** package.json 中的版本与仓库。 */
function readPackage(rootDir: string): { version: string; repo?: string } {
  try {
    const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8')) as { version?: unknown; repository?: unknown };
    return { version: typeof pkg.version === 'string' ? pkg.version : '0.0.0', repo: parseGithubRepo(pkg.repository) };
  } catch {
    return { version: '0.0.0' };
  }
}

export function detectDocker(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.OFFICECREW_IN_DOCKER !== undefined) return isTruthy(env.OFFICECREW_IN_DOCKER);
  return existsSync('/.dockerenv');
}

/**
 * 只有本机能访问到的监听地址：127.0.0.0/8、`::1`（带或不带方括号）
 * 或 `localhost`。`0.0.0.0`、`::`、网络 IP 以及任意主机名都不算。
 */
export function isLoopbackBind(value: string | undefined): boolean {
  let v = value?.trim().toLowerCase() ?? '';
  if (v.startsWith('[') && v.endsWith(']')) v = v.slice(1, -1);
  if (v === 'localhost') return true;
  const family = isIP(v);
  if (family === 4) return v.startsWith('127.');
  if (family !== 6) return false;
  try {
    // 规范形式（0:0:0:0:0:0:0:1 -> [::1]）。
    return new URL(`http://[${v}]/`).hostname === '[::1]';
  } catch {
    return false;
  }
}

/**
 * 终端处于关闭状态的原因（undefined = 已开启）。transcript 里有整段对话，所以只有在 OfficeCrew 不暴露到
 * 本机之外时才开启：
 * - Node：OFFICECREW_HOST 必须是 loopback；
 * - Docker：进程在容器内总是监听 0.0.0.0，决定暴露面的是宿主机上发布的端口
 *   OFFICECREW_BIND（docker-compose.yml 把同一个值传给容器）。缺失
 *   或为空 = 关闭：没有它就无法判断端口是否暴露。
 * OFFICECREW_TERMINAL 取任何非“开启”的值（0、false、off……）都会关闭；端口暴露时
 * 没有开启的办法。
 */
export function terminalOffReason(env: NodeJS.ProcessEnv, host: string, inDocker: boolean): string | undefined {
  const flag = env.OFFICECREW_TERMINAL?.trim();
  if (flag && !isTruthy(flag)) return `OFFICECREW_TERMINAL=${flag}`;
  if (inDocker) {
    const bind = env.OFFICECREW_BIND?.trim();
    if (!bind) return tr('OFFICECREW_BIND 未传入容器，端口可能已暴露到网络');
    return isLoopbackBind(bind) ? undefined : tr('端口已暴露到网络：OFFICECREW_BIND={0}', [bind]);
  }
  return isLoopbackBind(host) ? undefined : tr('端口已暴露到网络：OFFICECREW_HOST={0}', [host]);
}

/**
 * 通过办公室发消息处于关闭状态的原因（undefined = 已开启）。它们像你自己输入的一样进入会话，
 * 所以遵循终端的开关；OFFICECREW_MENSAGENS 取任何非“开启”的值
 * （0、false、off、no……）只会关掉它们。
 */
export function messagesOffReason(env: NodeJS.ProcessEnv, host: string, inDocker: boolean): string | undefined {
  const flag = env.OFFICECREW_MENSAGENS?.trim();
  if (flag && !isTruthy(flag)) return `OFFICECREW_MENSAGENS=${flag}`;
  const terminal = terminalOffReason(env, host, inDocker);
  return terminal ? tr('与终端相同的访问限制：{0}', [terminal]) : undefined;
}

/**
 * 不预置任何世界服务器（商业发行版不能指向别人的服务器）：
 * 只有 OFFICECREW_WORLD=1 且定义了 OFFICECREW_WORLD_URL 时 World 才开启。没有 URL 时该功能关闭，`warning`
 * 说明原因。
 */
/** 开发模式下可以不带 TLS 接受的主机：本机，以及从 Docker 内部看到的宿主机。 */
const LOCAL_WORLD_HOSTS: readonly string[] = ['127.0.0.1', 'host.docker.internal'];

/**
 * 从环境变量解析 OfficeCrew World。默认关闭：OFFICECREW_WORLD 必须为 1（true、yes、on）。它开启但
 * 没有 OFFICECREW_WORLD_URL 时仍然关闭（没有默认地址）。URL 只在 `https://` 或 `wss://` 时有效（设备
 * token 绝不在没有 TLS 的情况下传输）；`http://` 与 `ws://` 只在开发模式下、且只对 127.0.0.1 或
 * host.docker.internal 有效（世界服务器跑在本机，从外部或从 Docker 内访问）。不允许
 * 路径、用户、密码或参数：只有服务器地址。
 */
export function parseWorldConfig(env: NodeJS.ProcessEnv, argv: string[]): WorldConfig {
  const enabled = isTruthy(env.OFFICECREW_WORLD);
  const dev = argv.includes('--dev') || isTruthy(env.OFFICECREW_WORLD_DEV);
  if (!enabled) return { enabled, dev };
  const raw = env.OFFICECREW_WORLD_URL?.trim();
  if (!raw) return { enabled: false, dev, warning: tr('未设置 OFFICECREW_WORLD_URL：OfficeCrew World 保持关闭') };
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { enabled, dev, warning: tr('OFFICECREW_WORLD_URL 不是有效地址') };
  }
  const secure = u.protocol === 'https:' || u.protocol === 'wss:';
  const local = (u.protocol === 'http:' || u.protocol === 'ws:') && LOCAL_WORLD_HOSTS.includes(u.hostname);
  if (!secure && !(local && dev)) {
    return {
      enabled,
      dev,
      warning: local
        ? tr('使用 http:// 的 OFFICECREW_WORLD_URL（127.0.0.1 或 host.docker.internal）仅在开发模式可用（--dev 或 OFFICECREW_WORLD_DEV=1）')
        : tr('OFFICECREW_WORLD_URL 必须以 https:// 或 wss:// 开头'),
    };
  }
  if (u.username || u.password || u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) {
    return { enabled, dev, warning: tr('OFFICECREW_WORLD_URL 只能包含服务器地址（不含路径、用户、密码或参数）') };
  }
  return { enabled, dev, url: `${secure ? 'https:' : 'http:'}//${u.host}` };
}

/** 由 HTTP(S) 基地址（ServerConfig.world.url）得到世界的 WebSocket 地址。 */
export function worldSocketUrl(base: string): string {
  return `${base.replace(/^http/, 'ws').replace(/\/+$/, '')}/v1/socket`;
}

/** 新版本所在的仓库：OFFICECREW_UPDATE_REPO（"owner/name"）优先于 package.json（商业构建）。 */
function updateRepo(env: NodeJS.ProcessEnv, fallback?: string): string | undefined {
  const raw = env.OFFICECREW_UPDATE_REPO?.trim();
  return raw && /^[\w.-]+\/[\w.-]+$/.test(raw) ? raw : fallback;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, argv: string[] = process.argv): ServerConfig {
  const home = env.HOME || env.USERPROFILE || homedir();
  const inDocker = detectDocker(env);
  const port = Number.parseInt(env.OFFICECREW_PORT ?? '', 10);
  const rootDir = findRoot(dirname(fileURLToPath(import.meta.url)));
  const host = env.OFFICECREW_HOST?.trim() || '127.0.0.1';
  const pkg = readPackage(rootDir);
  const remote = parseRemoteConfig(env, inDocker);
  const dataDir = resolve(env.OFFICECREW_DATA_DIR?.trim() || (inDocker ? '/data' : join(home, '.officecrew')));
  const toolEnv = applyToolPathFile(env, readToolPathFile(dataDir));
  return {
    port: Number.isFinite(port) && port > 0 && port < 65536 ? port : 8181,
    host,
    dev: argv.includes('--dev'),
    demo: isTruthy(env.OFFICECREW_DEMO),
    inDocker,
    home,
    toolEnv,
    claudeDirs: discoverClaudeDirs(toolEnv, home),
    dataDir,
    usageDir: resolve(env.OFFICECREW_USAGE_DIR?.trim() || join(home, '.officecrew', 'usage')),
    allowedHosts: parseAllowedHosts(env.OFFICECREW_ALLOWED_HOSTS),
    terminal: terminalOffReason(env, host, inDocker) === undefined,
    messages: messagesOffReason(env, host, inDocker) === undefined,
    timeline: !env.OFFICECREW_TIMELINE?.trim() || isTruthy(env.OFFICECREW_TIMELINE),
    rootDir,
    version: pkg.version,
    repo: updateRepo(env, pkg.repo),
    updateCheck: !env.OFFICECREW_UPDATE_CHECK?.trim() || isTruthy(env.OFFICECREW_UPDATE_CHECK),
    codex: !env.OFFICECREW_CODEX?.trim() || isTruthy(env.OFFICECREW_CODEX),
    remote: remote.config,
    remoteWarning: remote.warning,
    world: parseWorldConfig(env, argv),
  };
}

// npm run remote:setup — 一步开启带登录和 HTTPS 的手机访问。
//
// 询问（或通过选项传入）用户名、密码（隐藏输入，两次）、地址名称（<名称>.local）以及（可选的）
// 自有域名（例如 meuclaude.home）；然后：
//   1. 在 ~/.officecrew/remote-tls 中创建本地 CA 和服务端证书（server/remote/tls.ts）；
//   2. 在 .env 中“只”写入密码的 scrypt 哈希（绝不写密码）、名称、端口和 OFFICECREW_REMOTE_BIND=0.0.0.0；
//   3. 把 <名称>.local 的广播作为服务持续运行（npm run remote:mdns；LaunchAgent/systemd）；
//   4. 显示地址、CA 指纹和手机端的操作步骤。
// 之后：npm run docker:up。关闭：npm run remote:setup -- --off。
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { homedir, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { currentHost } from '../server/host/host';
import { addToList, readEnvValue, updateEnv } from '../server/remote/envfile';
import { hashPassword } from '../server/remote/password';
import { tr } from '../shared/i18n';
import { caFingerprint, ensureServerCert, isValidDomain, isValidName, primaryIp, remoteTargets, remoteTlsBase, tlsPaths } from '../server/remote/tls';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ENV_FILE = join(ROOT, '.env');
const HOME = process.env.HOME || homedir();
export const MIN_PASSWORD = 10;
const SERVICE_LABEL = 'com.officecrew.remote-mdns';
const REMOTE_KEYS = [
  'OFFICECREW_REMOTE_USER',
  'OFFICECREW_REMOTE_PASSWORD',
  'OFFICECREW_REMOTE_PASSWORD_HASH',
  'OFFICECREW_REMOTE_BIND',
  'OFFICECREW_REMOTE_PORT',
  'OFFICECREW_REMOTE_HTTP_PORT',
  'OFFICECREW_REMOTE_NAME',
  'OFFICECREW_REMOTE_DOMAIN',
  'OFFICECREW_REMOTE_ALLOW',
];

export interface SetupArgs {
  user?: string;
  name?: string;
  domain?: string;
  port?: number;
  allow?: string;
  passwordStdin: boolean;
  service: boolean;
  off: boolean;
  help: boolean;
}

const USAGE = tr(`用法：npm run remote:setup [-- 选项]

启用手机访问（https://<name>.local），使用用户名、密码和 HTTPS。

  --user <name>        登录用户名（默认系统用户名）
  --name <name>        地址 <name>.local（默认 officecrew）
  --domain <address>   自定义地址，如 myclaude.home（需添加路由器 DNS 记录）
  --port <n>           电脑端口（默认优先空闲的 443，否则 4748）
  --allow <list>       手机权限：permissions、messages、terminal、spawn、none（默认 permissions）
  --password-stdin     从标准输入读取密码（用于自动化）
  --no-service         不安装 <name>.local 广播服务（请自行运行 npm run remote:mdns）
  --off                关闭手机访问（移除 .env 配置和服务，保留 CA）`);

export function parseArgs(argv: string[]): SetupArgs {
  const out: SetupArgs = { passwordStdin: false, service: true, off: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(tr('{0} 缺少值', [a]));
      return v;
    };
    if (a === '--user') out.user = val();
    else if (a === '--name') out.name = val().toLowerCase();
    else if (a === '--domain') out.domain = val().toLowerCase();
    else if (a === '--port') out.port = Number(val());
    else if (a === '--allow') out.allow = val();
    else if (a === '--password-stdin') out.passwordStdin = true;
    else if (a === '--no-service') out.service = false;
    else if (a === '--off') out.off = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else throw new Error(tr('未知选项：{0}', [a]));
  }
  if (out.port !== undefined && !(Number.isInteger(out.port) && out.port > 0 && out.port < 65536)) throw new Error(tr('端口无效'));
  return out;
}

/** 密码为何不可用（undefined = 可用）。 */
export function passwordProblem(password: string, user: string): string | undefined {
  if (password.length < MIN_PASSWORD) return tr('至少使用 {0} 个字符', [MIN_PASSWORD]);
  if (password.trim() !== password) return tr('开头和结尾不能有空格');
  if (password.toLowerCase() === user.toLowerCase()) return tr('密码不能与用户名相同');
  return undefined;
}

/** 开启远程访问后的 .env（文件其余部分保持不变）。 */
export function remoteEnv(
  current: string,
  s: { user: string; hash: string; name: string; domain?: string; port: number; httpPort?: number; allow?: string },
): string {
  const hosts = addToList(readEnvValue(current, 'OFFICECREW_ALLOWED_HOSTS'), `${s.name}.local`, ...(s.domain ? [s.domain] : []));
  return updateEnv(current, {
    OFFICECREW_REMOTE_USER: s.user,
    OFFICECREW_REMOTE_PASSWORD: null,
    OFFICECREW_REMOTE_PASSWORD_HASH: s.hash,
    OFFICECREW_REMOTE_BIND: '0.0.0.0',
    OFFICECREW_REMOTE_PORT: String(s.port),
    OFFICECREW_REMOTE_HTTP_PORT: s.httpPort ? String(s.httpPort) : null,
    OFFICECREW_REMOTE_NAME: s.name,
    OFFICECREW_REMOTE_DOMAIN: s.domain ?? null,
    OFFICECREW_REMOTE_ALLOW: s.allow ?? readEnvValue(current, 'OFFICECREW_REMOTE_ALLOW') ?? null,
    OFFICECREW_ALLOWED_HOSTS: hosts,
  });
}

export function urlFor(host: string, port: number): string {
  return port === 443 ? `https://${host}` : `https://${host}:${port}`;
}

function portFree(port: number): Promise<boolean> {
  return new Promise((ok) => {
    const srv = net.createServer();
    srv.once('error', () => ok(false));
    srv.listen(port, '0.0.0.0', () => srv.close(() => ok(true)));
  });
}

function ask(question: string, fallback?: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((ok) =>
    rl.question(fallback ? `${question} [${fallback}]: ` : `${question}: `, (a) => {
      rl.close();
      ok(a.trim() || fallback || '');
    }),
  );
}

/** 提问时不回显输入内容（只在真正的终端中）。 */
function askHidden(question: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) throw new Error(tr('无终端可询问密码，请使用 --password-stdin'));
  return new Promise((ok) => {
    process.stdout.write(`${question}: `);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let buf = '';
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n' || ch === '\u0004') {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off('data', onData);
          process.stdout.write('\n');
          ok(buf);
          return;
        }
        if (ch === '\u0003') {
          stdin.setRawMode(false);
          process.stdout.write('\n');
          process.exit(130);
        }
        if (ch === '\u007f' || ch === '\b') buf = buf.slice(0, -1);
        else if (ch >= ' ') buf += ch;
      }
    };
    stdin.on('data', onData);
  });
}

function readStdinLine(): Promise<string> {
  return new Promise((ok) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c: string) => (data += c));
    process.stdin.on('end', () => ok(data.split(/\r?\n/)[0] ?? ''));
  });
}

function writeEnv(content: string): void {
  writeFileSync(ENV_FILE, content, { mode: 0o600 });
  chmodSync(ENV_FILE, 0o600);
}

function tsxCommand(): string[] {
  return [process.execPath, join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs'), join(ROOT, 'scripts', 'remote-mdns.ts')];
}

/** 把 <名称>.local 的广播安装（或重新安装）为服务。返回一行状态信息。 */
function installService(): string {
  const logDir = join(HOME, '.officecrew', 'logs');
  mkdirSync(logDir, { recursive: true });
  return currentHost().installService({ home: HOME, root: ROOT, cmd: tsxCommand(), logDir, label: SERVICE_LABEL });
}

function removeService(): void {
  currentHost().removeService({ home: HOME, label: SERVICE_LABEL });
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) return void console.log(USAGE);
  const current = existsSync(ENV_FILE) ? readFileSync(ENV_FILE, 'utf8') : '';

  if (args.off) {
    writeEnv(updateEnv(current, Object.fromEntries(REMOTE_KEYS.map((k) => [k, null]))));
    removeService();
    console.log(tr('[remote-setup] 手机访问已关闭（CA 保留在 ~/.officecrew/remote-tls）。现在请运行 npm run docker:up'));
    return;
  }

  const user = args.user ?? (args.passwordStdin ? undefined : await ask(tr('登录用户名'), readEnvValue(current, 'OFFICECREW_REMOTE_USER') ?? userInfo().username));
  if (!user || /\s/.test(user)) throw new Error(tr('用户名无效（不能有空格）'));

  let password: string;
  if (args.passwordStdin) {
    password = await readStdinLine();
    const problem = passwordProblem(password, user);
    if (problem) throw new Error(tr('密码被拒绝：{0}', [problem]));
  } else {
    for (;;) {
      password = await askHidden(tr('密码（至少 {0} 个字符，输入时隐藏）', [MIN_PASSWORD]));
      const problem = passwordProblem(password, user);
      if (problem) {
        console.log(`  ${problem}.`);
        continue;
      }
      if ((await askHidden(tr('再次输入密码'))) !== password) {
        console.log(tr('  两次不一致，请重试。'));
        continue;
      }
      break;
    }
  }

  const name = args.name ?? (args.passwordStdin ? 'officecrew' : await ask(tr('地址名称（生成 <name>.local）'), readEnvValue(current, 'OFFICECREW_REMOTE_NAME') ?? 'officecrew')).toLowerCase();
  if (!isValidName(name)) throw new Error(tr('名称无效：“{0}”（仅允许字母、数字和连字符）', [name]));
  const domainAnswer =
    args.domain ??
    (args.passwordStdin ? '' : await ask(tr('自定义地址，可选（如 myclaude.home，Enter 跳过）'), readEnvValue(current, 'OFFICECREW_REMOTE_DOMAIN') ?? ''));
  const domain = domainAnswer.trim().toLowerCase() || undefined;
  if (domain && !isValidDomain(domain)) throw new Error(tr('地址无效：“{0}”', [domain]));

  const existingPort = Number(readEnvValue(current, 'OFFICECREW_REMOTE_PORT'));
  const port = args.port ?? (Number.isInteger(existingPort) && existingPort > 0 ? existingPort : (await portFree(443)) ? 443 : 4748);

  // 在 443 上，80（若空闲）只用于重定向到 https://：这样只输入 "meuclaude.local"（不带 https://）也能用。
  const existingHttp = Number(readEnvValue(current, 'OFFICECREW_REMOTE_HTTP_PORT'));
  const httpPort = port !== 443 ? undefined : existingHttp === 80 || (await portFree(80)) ? 80 : undefined;

  console.log(tr('[remote-setup] 正在生成密码哈希…'));
  const hash = await hashPassword(password);
  const paths = tlsPaths(remoteTlsBase(HOME));
  const hadCa = caFingerprint(paths);
  const cert = ensureServerCert(paths, remoteTargets({ name, domain }), { force: true, newCa: true });
  writeEnv(remoteEnv(current, { user, hash, name, domain, port, httpPort, allow: args.allow }));
  const service = args.service ? installService() : tr('未安装服务（--no-service），请运行 npm run remote:mdns');

  const fp = caFingerprint(paths);
  // Wi-Fi/有线的 IP（默认路由），而不是也可能进入证书的 VPN 的 IP。
  const ip = primaryIp() ?? cert.targets.ips.find((i) => i !== '127.0.0.1');
  const caNote = !cert.createdCa ? '' : hadCa ? tr('新本地 CA（地址变更或原 CA 无名称约束）：请在手机上重新安装证书。') : tr('本地 CA 已创建。');
  const urls = [
    `${urlFor(`${name}.local`, port)}${ip ? tr('（或 {0}）', [urlFor(ip, port)]) : ''}`,
    ...(domain ? [tr('{0}（请先在路由器中创建记录：{1} -> {2}）', [urlFor(domain, port), domain, ip ?? tr('此电脑的 IP')])] : []),
  ];
  console.log(
    [
      '',
      tr('[remote-setup] 完成。{0}', [caNote]),
      tr('  .env：用户 "{0}"，密码仅保存为哈希（scrypt），端口 {1}', [user, port]),
      tr('  证书：{0}', [cert.targets.dns.concat(cert.targets.ips).join(', ')]),
      tr('  广播：{0}', [service]),
      '',
      tr('  现在运行：npm run docker:up'),
      '',
      tr('  手机上（同一 Wi-Fi）：'),
      ...urls.map((u) => `    ${u}`),
      tr('  首次使用：接受提示，点击“安装 OfficeCrew 证书”并信任'),
      tr('    iPhone：设置 > 已下载描述文件 > 安装；然后 设置 > 通用 > 关于本机 > 证书信任设置'),
      tr('    Android：设置 > 安全 > 加密与凭据 > 安装证书 > CA 证书'),
      tr('  CA 指纹（信任前请在手机上核对）：'),
      `    ${fp ?? tr('（不可用）')}`,
    ].join('\n'),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err: unknown) => {
    console.error(tr('[remote-setup] 错误：{0}', [(err as Error).message]));
    process.exitCode = 1;
  });
}

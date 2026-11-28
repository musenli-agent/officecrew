// 需认证的远程访问（同一网络里的手机）：第二个端口，带用户名、密码和 HTTPS。
//
// 主端口仍然只在 loopback 上（hook、插件和本机浏览器，无需登录）。远程端口接受任何
// 地址，但它的每个请求都会在进入 API 之前先经过这里：没有会话 cookie 时，页面变成
// 登录界面，API 返回 401。区分“本地”和“远程”的是连接到达的端口，绝不是 Host 头
// （网络里的客户端可以随意伪造它）。
//
// 配置（由 `npm run remote:setup` 写入，scripts/remote-setup.ts）：
//   OFFICECREW_REMOTE_USER + OFFICECREW_REMOTE_PASSWORD_HASH  开启该端口（hash 是 scrypt，见
//                                                         remote/password.ts；不接受明文密码）
//   OFFICECREW_REMOTE_ALLOW   远程会话除查看之外还能做什么：permissions、messages、terminal（"none" =
//                           只能查看）。默认：permissions。
//   OFFICECREW_REMOTE_TLS_DIR 存放 server.key、server.crt（以及 ca.crt，在 /remote/ca.crt 提供）的目录。默认：
//                           Docker 中为 /remote-tls，Node 中为 ~/.officecrew/remote-tls/server。没有证书时端口
//                           不会启动，除非 OFFICECREW_REMOTE_INSECURE_HTTP=1（纯 HTTP：密码和 cookie 在网络中可见）。
//   OFFICECREW_REMOTE_PORT / OFFICECREW_REMOTE_HOST  仅在 Node 中（默认 0.0.0.0:4748）；在 Docker 中容器始终监听
//                           0.0.0.0:4748，是否暴露由发布的端口决定（OFFICECREW_REMOTE_BIND）。
//
// 会话：HttpOnly + SameSite=Strict（HTTPS 时另加 Secure）的 cookie，用 HMAC 签名；密钥 = <dataDir>/remote-secret
// 中的随机密钥与用户名和密码 hash 混合：改密码会让所有会话失效。
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unwatchFile, watchFile, writeFileSync } from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { parsePasswordHash, verifyPassword, type PasswordHash } from '../remote/password';
import { hostAllowed } from './guard';
import { getLocale, tr } from '../../shared/i18n';

export type RemoteFeature = 'permissions' | 'messages' | 'terminal' | 'spawn';

const FEATURES: readonly RemoteFeature[] = ['permissions', 'messages', 'terminal', 'spawn'];

export interface RemoteTls {
  dir: string;
  keyFile: string;
  certFile: string;
  caFile: string;
}

export interface RemoteConfig {
  port: number;
  host: string;
  user: string;
  passwordHash: PasswordHash;
  /** hash 的原文，来自环境变量（参与会话密钥）。 */
  passwordHashText: string;
  allow: ReadonlySet<RemoteFeature>;
  /** 缺失 = 纯 HTTP（仅在 OFFICECREW_REMOTE_INSECURE_HTTP=1 时）。 */
  tls?: RemoteTls;
}

export const DEFAULT_REMOTE_PORT = 4748;
export const COOKIE = 'officecrew_remote';
export const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
/** 远程端口上一个连接的首字节期限（此时还不知道是不是 HTTPS）。 */
const FIRST_BYTE_MS = 15_000;

function truthy(v: string | undefined): boolean {
  return !!v && /^(1|true|yes|sim|on)$/i.test(v.trim());
}

export function defaultTlsDir(env: NodeJS.ProcessEnv, inDocker: boolean): string {
  if (env.OFFICECREW_REMOTE_TLS_DIR?.trim()) return env.OFFICECREW_REMOTE_TLS_DIR.trim();
  return inDocker ? '/remote-tls' : join(env.HOME || homedir(), '.officecrew', 'remote-tls', 'server');
}

/** 根据环境变量开启远程访问。当看起来是刻意配置却没有启用时，`warning` 说明原因。 */
export function parseRemoteConfig(
  env: NodeJS.ProcessEnv,
  inDocker: boolean,
  exists: (path: string) => boolean = existsSync,
): { config?: RemoteConfig; warning?: string } {
  const user = env.OFFICECREW_REMOTE_USER?.trim() ?? '';
  const hashText = env.OFFICECREW_REMOTE_PASSWORD_HASH?.trim() ?? '';
  const plain = env.OFFICECREW_REMOTE_PASSWORD ?? '';
  if (!user && !hashText && !plain) return {};
  if (plain && !hashText) return { warning: tr('acesso remoto desligado: senha em texto puro (OFFICECREW_REMOTE_PASSWORD) não é aceita; rode npm run remote:setup') };
  if (!user || !hashText) return { warning: tr('acesso remoto desligado: faltam OFFICECREW_REMOTE_USER e OFFICECREW_REMOTE_PASSWORD_HASH; rode npm run remote:setup') };
  const passwordHash = parsePasswordHash(hashText);
  if (!passwordHash) return { warning: tr('acesso remoto desligado: OFFICECREW_REMOTE_PASSWORD_HASH inválido; rode npm run remote:setup') };
  const dir = defaultTlsDir(env, inDocker);
  const tls: RemoteTls = { dir, keyFile: join(dir, 'server.key'), certFile: join(dir, 'server.crt'), caFile: join(dir, 'ca.crt') };
  const hasTls = exists(tls.keyFile) && exists(tls.certFile);
  const insecure = truthy(env.OFFICECREW_REMOTE_INSECURE_HTTP);
  if (!hasTls && !insecure) return { warning: tr('acesso remoto desligado: sem certificado em {0} (HTTPS é obrigatório); rode npm run remote:setup', [dir]) };
  const rawPort = Number.parseInt(env.OFFICECREW_REMOTE_PORT ?? '', 10);
  const port = inDocker ? DEFAULT_REMOTE_PORT : Number.isInteger(rawPort) && rawPort > 0 && rawPort < 65536 ? rawPort : DEFAULT_REMOTE_PORT;
  const host = inDocker ? '0.0.0.0' : env.OFFICECREW_REMOTE_HOST?.trim() || '0.0.0.0';
  return {
    config: { port, host, user, passwordHash, passwordHashText: hashText, allow: parseAllow(env.OFFICECREW_REMOTE_ALLOW), tls: hasTls ? tls : undefined },
  };
}

export function parseAllow(raw: string | undefined): Set<RemoteFeature> {
  if (raw === undefined || !raw.trim()) return new Set<RemoteFeature>(['permissions']);
  const out = new Set<RemoteFeature>();
  for (const part of raw.split(',')) {
    const p = part.trim().toLowerCase();
    if ((FEATURES as readonly string[]).includes(p)) out.add(p as RemoteFeature);
  }
  return out;
}

/** 签名密钥：从 `file` 读取或新建（32 字节，权限 600）。没有可写磁盘时，只在本次运行有效。 */
export function loadSecret(file: string): Buffer {
  try {
    if (existsSync(file)) {
      const hex = readFileSync(file, 'utf8').trim();
      if (/^[0-9a-f]{64}$/.test(hex)) return Buffer.from(hex, 'hex');
    }
    const secret = randomBytes(32);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, secret.toString('hex'), { mode: 0o600 });
    chmodSync(file, 0o600);
    return secret;
  } catch {
    return randomBytes(32);
  }
}

/** 常量时间比较（两侧都转成同样长度的 digest）。 */
export function safeEqual(a: string, b: string): boolean {
  const h = (s: string) => createHash('sha256').update(s, 'utf8').digest();
  return timingSafeEqual(h(a), h(b));
}

export class RemoteSessions {
  private readonly key: Buffer;
  /** 签名 -> 被“退出”提前终止、尚未到期的令牌的到期时间（只删 cookie 不够：副本在过期前仍然有效）。 */
  private readonly revoked = new Map<string, number>();

  constructor(
    secret: Buffer,
    cfg: Pick<RemoteConfig, 'user' | 'passwordHashText'>,
    private readonly now: () => number = Date.now,
    /** 已终止令牌列表在重启后仍然保存的位置（缺失 = 只在内存中）。 */
    private readonly revokedFile?: string,
  ) {
    this.key = createHmac('sha256', secret).update(`${cfg.user}\0${cfg.passwordHashText}`, 'utf8').digest();
    this.loadRevoked();
  }

  private sign(payload: string): string {
    return createHmac('sha256', this.key).update(payload, 'utf8').digest('base64url');
  }

  issue(): { token: string; maxAgeS: number } {
    const exp = this.now() + SESSION_MS;
    const payload = `v1.${exp}`;
    return { token: `${payload}.${this.sign(payload)}`, maxAgeS: Math.floor(SESSION_MS / 1000) };
  }

  verify(token: string | undefined): boolean {
    const parsed = this.parse(token);
    return !!parsed && !this.revoked.has(parsed.sig);
  }

  /** 终止这个令牌（“退出”按钮）；无效或已过期的令牌不会造成任何变化。 */
  revoke(token: string | undefined): void {
    const parsed = this.parse(token);
    if (!parsed) return;
    const now = this.now();
    for (const [sig, exp] of this.revoked) if (exp <= now) this.revoked.delete(sig);
    this.revoked.set(parsed.sig, parsed.exp);
    this.saveRevoked();
  }

  private parse(token: string | undefined): { exp: number; sig: string } | undefined {
    if (!token) return undefined;
    const m = /^v1\.(\d{10,16})\.([A-Za-z0-9_-]{43})$/.exec(token);
    if (!m) return undefined;
    const exp = Number(m[1]);
    if (exp <= this.now()) return undefined;
    const expected = Buffer.from(this.sign(`v1.${m[1]}`));
    const got = Buffer.from(m[2]);
    return expected.length === got.length && timingSafeEqual(expected, got) ? { exp, sig: m[2] } : undefined;
  }

  private loadRevoked(): void {
    if (!this.revokedFile) return;
    try {
      const data: unknown = JSON.parse(readFileSync(this.revokedFile, 'utf8'));
      const now = this.now();
      for (const [sig, exp] of Object.entries(data as Record<string, unknown>)) {
        if (/^[A-Za-z0-9_-]{43}$/.test(sig) && typeof exp === 'number' && exp > now) this.revoked.set(sig, exp);
      }
    } catch {
      // 没有文件（或无法读取）：还没有终止过任何令牌
    }
  }

  private saveRevoked(): void {
    if (!this.revokedFile) return;
    try {
      mkdirSync(dirname(this.revokedFile), { recursive: true });
      const tmp = `${this.revokedFile}.tmp`;
      writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.revoked)), { mode: 0o600 });
      renameSync(tmp, this.revokedFile);
    } catch {
      // 继续在内存中有效，直到下次重启
    }
  }
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

/**
 * 防爆破限速：连续 5 次失败后，每次新尝试要等 2^(n-5) 秒（最多 5 分钟）。
 * 全局而非按 IP：在 Docker 中，网络里所有客户端都以网关地址到达。同一时间只做一次密码校验
 * （begin/end），且一开始就计为失败：scrypt 运行期间并行的尝试也过不了这道闸。
 */
export class LoginThrottle {
  private failures = 0;
  private blockedUntil = 0;
  private busy = false;

  constructor(private readonly now: () => number = Date.now) {}

  /** 还要多少秒才能重试（0 = 可以；有另一次尝试在进行中时为 1）。 */
  retryAfter(): number {
    return Math.max(this.busy ? 1 : 0, Math.ceil((this.blockedUntil - this.now()) / 1000));
  }

  /** 开始一次尝试（已计为失败）；如果闸门或另一次尝试不允许则返回 false。 */
  begin(): boolean {
    if (this.retryAfter() > 0) return false;
    this.busy = true;
    this.fail();
    return true;
  }

  /** 结束 begin() 开始的尝试：成功则清零闸门；失败则保留已计入的失败。 */
  end(ok: boolean): void {
    this.busy = false;
    if (ok) this.succeed();
  }

  fail(): void {
    this.failures++;
    if (this.failures >= 5) this.blockedUntil = this.now() + Math.min(300, 2 ** (this.failures - 5)) * 1000;
  }

  succeed(): void {
    this.failures = 0;
    this.blockedUntil = 0;
  }
}

/** 从远程端口到达并通过登录的请求。 */
const remoteRequests = new WeakSet<IncomingMessage>();
/** 远程端口无需登录就提供的文件：manifest 和图标（手机会在登录前、还没有
 *  cookie 时请求它们）。不含任何 API 或办公内容。 */
const PUBLIC_STATIC = /^\/(manifest\.webmanifest|assets\/brand\/[\w.@-]+\.png)$/;

export function isRemoteRequest(req: IncomingMessage): boolean {
  return remoteRequests.has(req);
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string | string[]> = {}): void {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(data);
}

function readBody(req: IncomingMessage, max = 8 * 1024): Promise<string> {
  return new Promise((ok, fail) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size <= max) chunks.push(c);
    });
    req.on('end', () => (size > max ? fail(new Error(tr('corpo grande demais'))) : ok(Buffer.concat(chunks).toString('utf8'))));
    req.on('error', fail);
  });
}

export const CA_PATH = '/remote/ca.crt';

/** 把我们的文本（tr）嵌入 HTML：转义 HTML 会解释的字符。 */
function esc(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function loginPage(opts: { caDownload: boolean }): string {
  const ca = opts.caDownload
    ? `<p class="ca">${esc(tr('Primeira vez neste celular?'))} <a href="${CA_PATH}" download="officecrew-ca.crt">${esc(tr('Instale o certificado do OfficeCrew'))}</a> ${esc(tr('para tirar o aviso de segurança (confira a impressão digital que o npm run remote:setup mostrou).'))}</p>`
    : '';
  // 位于 <script> 内部：JSON 中 "<" 已转义，任何文本都无法闭合标签。
  const js = (text: string) => JSON.stringify(text).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="${getLocale()}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${esc(tr('OfficeCrew · entrar'))}</title>
<link rel="manifest" href="/manifest.webmanifest">
<link rel="apple-touch-icon" href="/assets/brand/apple-touch-icon.png">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="OfficeCrew">
<meta name="apple-mobile-web-app-status-bar-style" content="black">
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #14161f; color: #e8e6df;
         font: 16px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; padding: 16px; }
  form { width: 100%; max-width: 360px; background: #1e2130; border: 2px solid #3a3f58; border-radius: 10px; padding: 24px; }
  h1 { margin: 0 0 4px; font-size: 22px; color: #f4c95d; }
  p { margin: 0 0 20px; color: #9aa0b8; font-size: 13px; }
  p.ca { margin: 20px 0 0; }
  a { color: #f4c95d; }
  code { color: #e8e6df; }
  label { display: block; font-size: 13px; color: #9aa0b8; margin: 12px 0 6px; }
  input { width: 100%; padding: 12px; font: inherit; color: inherit; background: #14161f; border: 2px solid #3a3f58; border-radius: 6px; }
  input:focus { outline: none; border-color: #f4c95d; }
  button { width: 100%; margin-top: 20px; padding: 12px; font: inherit; font-weight: 700; color: #14161f; background: #f4c95d;
           border: 0; border-radius: 6px; cursor: pointer; }
  button:disabled { opacity: .6; cursor: wait; }
  #err { min-height: 20px; margin-top: 12px; color: #ff8a80; font-size: 13px; }
</style>
</head>
<body>
<form id="f" autocomplete="on">
  <h1>OfficeCrew</h1>
  <p>${esc(tr('Acesso pelo celular. Entre com o usuário e a senha que você escolheu no npm run remote:setup.'))}</p>
  <label for="u">${esc(tr('Usuário'))}</label>
  <input id="u" name="username" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required>
  <label for="p">${esc(tr('Senha'))}</label>
  <input id="p" name="password" type="password" autocomplete="current-password" required>
  <button id="b" type="submit">${esc(tr('Entrar'))}</button>
  <div id="err" role="alert"></div>
  ${ca}
</form>
<script>
  const f = document.getElementById('f'), b = document.getElementById('b'), err = document.getElementById('err');
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    b.disabled = true; err.textContent = '';
    try {
      const r = await fetch('/api/remote/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin', body: JSON.stringify({ user: f.username.value, password: f.password.value }) });
      if (r.ok) { location.replace('/'); return; }
      const body = await r.json().catch(() => ({}));
      err.textContent = body.error || ${js(tr('Não deu para entrar.'))};
    } catch { err.textContent = ${js(tr('Sem conexão com o OfficeCrew.'))}; }
    b.disabled = false;
  });
</script>
</body>
</html>
`;
}

function sendHtml(res: ServerResponse, html: string): void {
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(html),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(html);
}

function cookieHeader(value: string, maxAgeS: number, secure: boolean): string {
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeS}${secure ? '; Secure' : ''}`;
}

export interface RemoteGateDeps {
  config: Pick<RemoteConfig, 'user' | 'passwordHash'>;
  sessions: RemoteSessions;
  /** 带 Secure 的 cookie（该端口使用 HTTPS）。 */
  secure: boolean;
  /** 在 /remote/ca.crt 提供的公开 CA 文件（缺失 = 不提供下载）。 */
  caFile?: string;
  throttle?: LoginThrottle;
  /** 密码校验（可在测试中注入；默认：scrypt）。 */
  verify?: (password: string, hash: PasswordHash) => Promise<boolean>;
}

/**
 * 远程端口的过滤器，位于 guard（Host/Origin/JSON）之后、API 之前：已经响应（登录、
 * 登出、401、重定向、CA）时返回 true；请求已通过认证时返回 false——此时将其标记为远程请求。
 */
export function createRemoteGate(deps: RemoteGateDeps): (req: IncomingMessage, res: ServerResponse, url: URL) => boolean {
  const throttle = deps.throttle ?? new LoginThrottle();
  const verify = deps.verify ?? verifyPassword;
  const caAvailable = () => !!deps.caFile && existsSync(deps.caFile);
  return (req, res, url) => {
    const path = url.pathname;
    const method = req.method ?? 'GET';
    const authed = deps.sessions.verify(readCookie(req.headers.cookie, COOKIE));

    if (path === '/api/remote/login') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: tr('método não permitido') }, { Allow: 'POST' });
        return true;
      }
      const tooMany = () => {
        const wait = Math.max(1, throttle.retryAfter());
        sendJson(res, 429, { error: tr('Muitas tentativas. Tente de novo em {0} s.', [wait]) }, { 'Retry-After': String(wait) });
      };
      if (throttle.retryAfter() > 0) {
        req.resume();
        tooMany();
        return true;
      }
      // 只有请求体完整到手后才开始这次尝试（并占用闸门）：永不结束的请求体不会卡住
      // 其他人的登录。
      let begun = false;
      let ok = false;
      readBody(req)
        .then(async (raw) => {
          if (!throttle.begin()) return tooMany();
          begun = true;
          let body: { user?: unknown; password?: unknown } = {};
          try {
            body = JSON.parse(raw) as typeof body;
          } catch {
            // 请求体无效：落到下面的拒绝分支
          }
          const user = typeof body.user === 'string' ? body.user : '';
          const password = typeof body.password === 'string' ? body.password : '';
          // scrypt 总是执行（不做会暴露是用户名还是密码出错的捷径）。
          const okPassword = await verify(password, deps.config.passwordHash);
          const okUser = safeEqual(user.trim(), deps.config.user);
          if (!(okUser && okPassword)) return sendJson(res, 401, { error: tr('Usuário ou senha incorretos.') });
          ok = true;
          const { token, maxAgeS } = deps.sessions.issue();
          sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookieHeader(token, maxAgeS, deps.secure) });
        })
        .catch(() => {
          if (!res.headersSent) sendJson(res, 400, { error: tr('requisição inválida') });
        })
        .finally(() => {
          if (begun) throttle.end(ok);
        });
      return true;
    }

    if (path === '/api/remote/logout') {
      req.resume();
      if (method !== 'POST') sendJson(res, 405, { error: tr('método não permitido') }, { Allow: 'POST' });
      else {
        deps.sessions.revoke(readCookie(req.headers.cookie, COOKIE));
        sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookieHeader('', 0, deps.secure) });
      }
      return true;
    }

    if (path === CA_PATH) {
      // 故意公开：只有 CA 证书（私钥永不离开本机）。
      req.resume();
      if (!caAvailable()) sendJson(res, 404, { error: tr('sem certificado da CA') });
      else {
        const pem = readFileSync(deps.caFile!);
        res.writeHead(200, {
          'Content-Type': 'application/x-x509-ca-cert',
          'Content-Disposition': 'attachment; filename="officecrew-ca.crt"',
          'Content-Length': pem.length,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(pem);
      }
      return true;
    }

    if (path === '/login') {
      req.resume();
      if (authed) {
        res.writeHead(302, { Location: '/', 'Cache-Control': 'no-store' });
        res.end();
      } else sendHtml(res, loginPage({ caDownload: caAvailable() }));
      return true;
    }

    if (authed) {
      remoteRequests.add(req);
      return false;
    }
    // 应用图标和 manifest（主屏幕）：公开，手机会在登录前（且没有 cookie）请求它们。
    if ((method === 'GET' || method === 'HEAD') && PUBLIC_STATIC.test(path)) {
      remoteRequests.add(req);
      return false;
    }

    req.resume();
    if (path === '/api' || path.startsWith('/api/')) {
      sendJson(res, 401, { error: tr('faça login: abra o OfficeCrew por esta porta no navegador e entre com usuário e senha') });
    } else {
      res.writeHead(302, { Location: '/login', 'Cache-Control': 'no-store' });
      res.end();
    }
    return true;
  };
}

export interface RemoteListener {
  /** 监听该端口的东西（带 HTTPS + 重定向的 TCP，或纯 HTTP）。 */
  server: net.Server;
  close(): void;
}

/**
 * 启动远程端口。使用 HTTPS 时，一个 TCP 服务器查看每个连接的首字节：0x16（TLS ClientHello）交给
 * HTTPS；其他任何内容都是漏写 "s" 的 HTTP，收到 308 跳转到 https://。文件变化时证书会自动
 * 重新加载（npm run remote:setup 或 docker:up 的续期），不会断开已连接的客户端。
 */
export function startRemoteListener(
  cfg: Pick<RemoteConfig, 'port' | 'host' | 'tls'>,
  onRequest: (req: IncomingMessage, res: ServerResponse) => void,
  log: { info(m: string): void; warn(m: string): void; error(m: string): void },
  allowedHosts: ReadonlySet<string> = new Set(),
): RemoteListener {
  if (!cfg.tls) {
    const plain = http.createServer(onRequest);
    plain.on('error', (err) => log.error(tr('Acesso remoto: não deu para escutar na porta {0} ({1}).', [cfg.port, (err as Error).message])));
    plain.listen(cfg.port, cfg.host);
    return { server: plain, close: () => plain.close() };
  }
  const tls = cfg.tls;
  const read = () => ({ key: readFileSync(tls.keyFile), cert: readFileSync(tls.certFile) });
  const secure = https.createServer(read(), onRequest);
  secure.on('tlsClientError', () => {
    // 还不信任 CA 的手机会关闭握手：在安装证书之前这是正常的。
  });
  const reload = () => {
    try {
      secure.setSecureContext(read());
      log.info(tr('   Acesso remoto: certificado recarregado.'));
    } catch (err) {
      log.warn(tr('   Acesso remoto: certificado novo ilegível, mantendo o anterior ({0}).', [(err as Error).message]));
    }
  };
  watchFile(tls.certFile, { interval: 15_000 }, (cur, prev) => {
    if (cur.mtimeMs !== prev.mtimeMs || cur.ino !== prev.ino) reload();
  });
  const redirect = http.createServer((req, res) => {
    const host = req.headers.host;
    req.resume();
    if (!host || !hostAllowed(host, allowedHosts)) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`${tr('Use https://')}\n`);
      return;
    }
    res.writeHead(308, { Location: `https://${host}${req.url ?? '/'}`, 'Cache-Control': 'no-store' });
    res.end();
  });
  const tcp = net.createServer((socket) => {
    // 什么都不发送的连接不会一直挂着。
    socket.setTimeout(FIRST_BYTE_MS, () => socket.destroy());
    socket.once('data', (first: Buffer) => {
      socket.setTimeout(0);
      socket.pause();
      socket.unshift(first);
      (first[0] === 0x16 ? secure : redirect).emit('connection', socket);
      process.nextTick(() => socket.resume());
    });
    socket.on('error', () => socket.destroy());
  });
  tcp.on('error', (err) => log.error(tr('Acesso remoto: não deu para escutar na porta {0} ({1}).', [cfg.port, (err as Error).message])));
  tcp.listen(cfg.port, cfg.host);
  return {
    server: tcp,
    close: () => {
      unwatchFile(tls.certFile);
      tcp.close();
      secure.close();
      redirect.close();
    },
  };
}

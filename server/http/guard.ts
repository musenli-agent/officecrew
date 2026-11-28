// HTTP 服务器的边界防护（对 API、静态文件和 dev 模式的 Vite 都生效）。
//
// 1) DNS rebinding：恶意站点可以让自己的域名解析到 127.0.0.1，进而
//    以“同源”的身份读取 /api/snapshot。浏览器会带上攻击者域名的 Host 头，
//    因此只接受是 IP 字面量的 Host、`localhost`（或 `*.localhost`），
//    或 OFFICECREW_ALLOWED_HOSTS 中放开的名称。
// 2) CSRF：改变状态的请求（POST）要求 `Content-Type: application/json`——别的站点的
//    表单或“简单”fetch 无法在不触发 CORS 预检的情况下发出它，而本服务器
//    从不允许预检——并且带 `Origin` 时，它必须是同源或本机。
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import { tr } from '../../shared/i18n';

/** 由 OFFICECREW_ALLOWED_HOSTS 放开的名称（逗号分隔；端口被忽略）。 */
export function parseAllowedHosts(raw: string | undefined): Set<string> {
  const out = new Set<string>();
  for (const item of (raw ?? '').split(',')) {
    const name = hostnameOf(item.trim());
    if (name) out.add(name);
  }
  return out;
}

/**
 * 从 Host 头或 `host[:porta]` 得到主机名（小写、不含端口、IPv6 去掉方括号）。
 * 值无效时返回 undefined。
 */
export function hostnameOf(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const v = value.trim().toLowerCase();
  if (!v) return undefined;
  if (v.startsWith('[')) {
    const end = v.indexOf(']');
    if (end < 0) return undefined;
    const rest = v.slice(end + 1);
    if (rest && !/^:\d{1,5}$/.test(rest)) return undefined;
    return v.slice(1, end);
  }
  const m = /^([a-z0-9._-]+)(?::\d{1,5})?$/.exec(v);
  return m ? m[1].replace(/\.$/, '') : undefined;
}

function isLoopbackName(name: string): boolean {
  if (name === 'localhost' || name.endsWith('.localhost')) return true;
  if (name === '::1') return true;
  return isIP(name) === 4 && name.startsWith('127.');
}

/**
 * 是本地 Host 头（`localhost`、`*.localhost`、127.x 或 `[::1]`；端口忽略）吗？终端、权限
 * 和消息用它，它们只服务从本机打开 OfficeCrew 的人：网络 IP 或
 * OFFICECREW_ALLOWED_HOSTS 里的名称（代理、隧道）都不行。缺失或无效：false。
 */
export function isLoopbackHost(host: string | undefined): boolean {
  const name = hostnameOf(host);
  return !!name && isLoopbackName(name);
}

/**
 * Host 可以接受吗？IP 字面量（不涉及 DNS，因此没有 rebinding）、`localhost`/`*.localhost`
 * （浏览器总是解析到 loopback），或 OFFICECREW_ALLOWED_HOSTS 里的名称。
 * 没有 Host 头（HTTP/1.0、命令行工具）：接受——浏览器总会发送它。
 */
export function hostAllowed(host: string | undefined, allowed: ReadonlySet<string>): boolean {
  if (host === undefined) return true;
  const name = hostnameOf(host);
  if (!name) return false;
  return isIP(name) !== 0 || isLoopbackName(name) || allowed.has(name);
}

/**
 * 改变状态的请求可接受的 Origin：缺失（curl、脚本）、与请求的 Host 同源、
 * 本机（localhost/loopback），或 OFFICECREW_ALLOWED_HOSTS 里的名称。
 */
export function originAllowed(origin: string | undefined, host: string | undefined, allowed: ReadonlySet<string>): boolean {
  if (origin === undefined) return true;
  if (origin === 'null') return false;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (host !== undefined && url.host.toLowerCase() === host.trim().toLowerCase()) return true;
  const name = hostnameOf(url.host);
  return !!name && (isLoopbackName(name) || allowed.has(name));
}

export function isJsonContentType(value: string | undefined): boolean {
  return !!value && /^application\/json\s*(;|$)/i.test(value.trim());
}

function reject(res: ServerResponse, status: number, message: string): void {
  const body = `${message}\n`;
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

export interface GuardOptions {
  /** Host/Origin 额外接受的名称（OFFICECREW_ALLOWED_HOSTS）。 */
  allowedHosts?: ReadonlySet<string>;
}

/**
 * 返回一个用于每个请求开头的过滤器：请求应被拒绝时作出响应（并返回 true）；
 * 否则返回 false，且不碰响应。
 */
export function createRequestGuard(opts: GuardOptions = {}): (req: IncomingMessage, res: ServerResponse) => boolean {
  const allowed = opts.allowedHosts ?? new Set<string>();
  return (req, res) => {
    const host = req.headers.host;
    if (!hostAllowed(host, allowed)) {
      reject(
        res,
        403,
        tr('Host não permitido: {0}. Abra o OfficeCrew por http://localhost (ou pelo IP) ', [String(host).slice(0, 100)]) +
          tr('ou libere o nome em OFFICECREW_ALLOWED_HOSTS.'),
      );
      return true;
    }
    const method = req.method ?? 'GET';
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false;
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    if (!originAllowed(origin, host, allowed)) {
      reject(res, 403, tr('Origem não permitida.'));
      return true;
    }
    const path = (req.url ?? '/').split('?')[0];
    if (path.startsWith('/api/') && !isJsonContentType(req.headers['content-type'])) {
      reject(res, 415, tr('Envie o corpo como JSON (Content-Type: application/json).'));
      return true;
    }
    return false;
  };
}

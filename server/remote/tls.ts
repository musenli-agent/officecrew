// 远程端口的 HTTPS：每次安装时创建一次的本地证书颁发机构（CA），以及由它签名的服务器
// 证书。手机只需信任该 CA 一次（安装 ca.crt），此后连接就是加密的、不再弹警告。用系统的
// `openssl` 生成（macOS、Linux 和 WSL 的 Ubuntu 都已自带）。
//
// 目录（默认 ~/.officecrew/remote-tls，权限 700）：
//   ca/ca.key, ca/ca.crt            该 CA：私钥永不离开这里（不会进入容器）
//   ca/constraints.json             CA 可以签发的名字（见下）
//   server/server.key, server.crt   服务器证书（docker-up 只挂载这个目录，只读）
//   server/ca.crt                   CA 的公开副本，在 /remote/ca.crt 提供，用于安装到手机
//
// 服务器证书有效期 397 天（Apple 接受的上限），覆盖 localhost、<nome>.local 和本地网络的
// IP；缺少某个名字/IP（Wi-Fi 的 IP 变了）或剩余不足 30 天时，ensureServerCert 会重新生成。
//
// CA 是受限的（nameConstraints，critical）：只对 localhost、.local 名字、setup 中选定的自有
// 地址和私有网络 IP 有效。即使它的私钥泄露，为其他站点签发的证书也会被信任该 CA 的手机
// 拒绝。更换自有地址需要新建 CA（并在手机上重新安装证书）。
import { spawnSync } from 'node:child_process';
import { randomBytes, X509Certificate } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { tr } from '../../shared/i18n';

export const CA_DAYS = 3650;
export const SERVER_DAYS = 397;
export const RENEW_BEFORE_DAYS = 30;

export interface TlsPaths {
  base: string;
  caDir: string;
  caKey: string;
  caCert: string;
  serverDir: string;
  serverKey: string;
  serverCert: string;
  publicCa: string;
}

export function tlsPaths(base: string): TlsPaths {
  const caDir = join(base, 'ca');
  const serverDir = join(base, 'server');
  return {
    base,
    caDir,
    caKey: join(caDir, 'ca.key'),
    caCert: join(caDir, 'ca.crt'),
    serverDir,
    serverKey: join(serverDir, 'server.key'),
    serverCert: join(serverDir, 'server.crt'),
    publicCa: join(serverDir, 'ca.crt'),
  };
}

/** CA 可以签发的 IPv4 网段：loopback、私有网络，以及 100.64/10（CGNAT，Tailscale 用的那个）。 */
const PRIVATE_V4: ReadonlyArray<readonly [string, string]> = [
  ['127.0.0.0', '255.0.0.0'],
  ['10.0.0.0', '255.0.0.0'],
  ['172.16.0.0', '255.240.0.0'],
  ['192.168.0.0', '255.255.0.0'],
  ['100.64.0.0', '255.192.0.0'],
];

function v4(ip: string): number | undefined {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return undefined;
  const parts = m.slice(1).map(Number);
  return parts.some((n) => n > 255) ? undefined : (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}

/** 私有网络的 IPv4（CA 可以签发的）。 */
export function isPrivateIpv4(ip: string): boolean {
  const n = v4(ip);
  return n !== undefined && PRIVATE_V4.some(([net, mask]) => ((n & v4(mask)!) >>> 0) === v4(net));
}

/** 本地网络的 IPv4（不含 loopback、link-local 169.254 和公网地址）。 */
export function lanAddresses(ifaces = networkInterfaces()): string[] {
  const out = new Set<string>();
  for (const list of Object.values(ifaces)) {
    for (const a of list ?? []) {
      if (a.family === 'IPv4' && !a.internal && isPrivateIpv4(a.address)) out.add(a.address);
    }
  }
  return [...out].sort();
}

/** 电脑的 mDNS 名字（<nome>.local），即使 IP 变了手机也能找到它。 */
export function localDnsName(run = spawnSync): string | undefined {
  if (process.platform === 'darwin') {
    const r = run('scutil', ['--get', 'LocalHostName'], { encoding: 'utf8' });
    const name = typeof r.stdout === 'string' ? r.stdout.trim() : '';
    if (r.status === 0 && /^[A-Za-z0-9-]{1,63}$/.test(name)) return `${name.toLowerCase()}.local`;
  }
  const short = hostname().split('.')[0];
  return /^[A-Za-z0-9-]{1,63}$/.test(short) ? `${short.toLowerCase()}.local` : undefined;
}

export interface CertTargets {
  dns: string[];
  ips: string[];
}

export function defaultTargets(): CertTargets {
  const dns = ['localhost'];
  const local = localDnsName();
  if (local) dns.push(local);
  return { dns, ips: ['127.0.0.1', ...lanAddresses()] };
}

/** PEM 证书的名字和 IP（subjectAltName）。 */
export function certTargets(pem: string | Buffer): CertTargets {
  const san = new X509Certificate(pem).subjectAltName ?? '';
  const dns: string[] = [];
  const ips: string[] = [];
  for (const part of san.split(',')) {
    const [kind, ...rest] = part.trim().split(':');
    const value = rest.join(':');
    if (kind === 'DNS') dns.push(value.toLowerCase());
    else if (kind === 'IP Address') ips.push(value);
  }
  return { dns, ips };
}

export type CertStatus = { ok: true; expiresAt: Date } | { ok: false; reason: string };

/** 服务器证书能否直接使用？（存在、由本 CA 签发、覆盖全部名字且不接近过期） */
export function serverCertStatus(paths: TlsPaths, wanted: CertTargets, now = new Date()): CertStatus {
  if (!existsSync(paths.serverCert) || !existsSync(paths.serverKey)) return { ok: false, reason: tr('certificado do servidor ainda não existe') };
  if (!existsSync(paths.caCert)) return { ok: false, reason: tr('a CA local não existe') };
  let cert: X509Certificate;
  let ca: X509Certificate;
  try {
    cert = new X509Certificate(readFileSync(paths.serverCert));
    ca = new X509Certificate(readFileSync(paths.caCert));
  } catch {
    return { ok: false, reason: tr('certificado ilegível') };
  }
  if (!cert.verify(ca.publicKey)) return { ok: false, reason: tr('certificado não foi assinado pela CA atual') };
  const expiresAt = new Date(cert.validTo);
  if (expiresAt.getTime() - now.getTime() < RENEW_BEFORE_DAYS * 86_400_000) return { ok: false, reason: tr('certificado perto de vencer') };
  const have = certTargets(readFileSync(paths.serverCert));
  const missing = [...wanted.dns.filter((d) => !have.dns.includes(d.toLowerCase())), ...wanted.ips.filter((ip) => !have.ips.includes(ip))];
  if (missing.length) return { ok: false, reason: tr('faltam no certificado: {0}', [missing.join(', ')]) };
  return { ok: true, expiresAt };
}

type Run = typeof spawnSync;

function openssl(run: Run, args: string[]): void {
  const r = run('openssl', args, { encoding: 'utf8' });
  if (r.error) throw new Error(tr('não achei o openssl ({0}); instale-o e rode de novo', [r.error.message]));
  if (r.status !== 0) throw new Error(tr('openssl {0} falhou: {1}', [args[0], String(r.stderr).trim().split('\n').slice(-2).join(' ')]));
}

function ensureDir(dir: string, mode: number): void {
  mkdirSync(dir, { recursive: true, mode });
  chmodSync(dir, mode);
}

function constraintsFile(paths: TlsPaths): string {
  return join(paths.caDir, 'constraints.json');
}

/** CA 可以签发的名字（DNS）：localhost、所有以 .local 结尾的，以及 `domains`（含子域）。 */
export function caDomains(domains: readonly string[] = []): string[] {
  return [...new Set(['localhost', 'local', ...domains.map((d) => d.trim().toLowerCase()).filter(Boolean)])];
}

/** 这个目录中的 CA 能签发所有 `targets` 吗？（旧 CA 没有名字限制，不行。） */
export function caCovers(paths: TlsPaths, targets: CertTargets): boolean {
  let allowed: string[];
  try {
    const raw: unknown = JSON.parse(readFileSync(constraintsFile(paths), 'utf8'));
    allowed = Array.isArray((raw as { dns?: unknown }).dns) ? ((raw as { dns: unknown[] }).dns.filter((d) => typeof d === 'string') as string[]) : [];
  } catch {
    return false;
  }
  const okName = (name: string) => allowed.some((a) => name === a || name.endsWith(`.${a}`));
  return targets.dns.every((d) => okName(d.toLowerCase())) && targets.ips.every(isPrivateIpv4);
}

/** openssl.cnf 中带 CA 名字限制的那些行。 */
export function nameConstraintLines(dns: readonly string[]): string[] {
  return [
    'nameConstraints = critical,@name_constraints',
    '[name_constraints]',
    ...dns.map((d, i) => `permitted;DNS.${i} = ${d}`),
    ...PRIVATE_V4.map(([net, mask], i) => `permitted;IP.${i} = ${net}/${mask}`),
  ];
}

/**
 * 若本地 CA 还不存在就创建它。创建了返回 true。`domains`：它可以签发的自有地址
 * （除 localhost 和 .local 之外）。
 */
export function ensureCa(paths: TlsPaths, label: string, run: Run = spawnSync, domains: readonly string[] = []): boolean {
  if (existsSync(paths.caKey) && existsSync(paths.caCert)) return false;
  ensureDir(paths.base, 0o700);
  ensureDir(paths.caDir, 0o700);
  const dns = caDomains(domains);
  const work = join(tmpdir(), `officecrew-ca-${randomBytes(6).toString('hex')}`);
  mkdirSync(work, { mode: 0o700 });
  try {
    const cnf = join(work, 'ca.cnf');
    writeFileSync(
      cnf,
      [
        '[req]',
        'distinguished_name = dn',
        'prompt = no',
        'x509_extensions = v3_ca',
        '[dn]',
        `CN = OfficeCrew local CA (${label.replace(/[^A-Za-z0-9 .-]/g, '')})`,
        'O = OfficeCrew',
        '[v3_ca]',
        'basicConstraints = critical,CA:TRUE,pathlen:0',
        'keyUsage = critical,keyCertSign,cRLSign',
        'subjectKeyIdentifier = hash',
        ...nameConstraintLines(dns),
        '',
      ].join('\n'),
    );
    const key = join(work, 'ca.key');
    const crt = join(work, 'ca.crt');
    openssl(run, ['req', '-x509', '-new', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', String(CA_DAYS), '-keyout', key, '-out', crt, '-config', cnf]);
    chmodSync(key, 0o600);
    writeFileSync(constraintsFile(paths), `${JSON.stringify({ dns })}\n`, { mode: 0o600 });
    renameSync(key, paths.caKey);
    renameSync(crt, paths.caCert);
    return true;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** （重新）签发服务器证书，由 CA 签名，覆盖 `targets`。一次性替换文件。 */
export function issueServerCert(paths: TlsPaths, targets: CertTargets, run: Run = spawnSync): void {
  if (!existsSync(paths.caKey) || !existsSync(paths.caCert)) throw new Error(tr('a CA local não existe: rode npm run remote:setup'));
  ensureDir(paths.serverDir, 0o755);
  const work = join(tmpdir(), `officecrew-cert-${randomBytes(6).toString('hex')}`);
  mkdirSync(work, { mode: 0o700 });
  try {
    const key = join(work, 'server.key');
    const csr = join(work, 'server.csr');
    const crt = join(work, 'server.crt');
    const ext = join(work, 'server.ext');
    const cn = targets.dns.find((d) => d.endsWith('.local')) ?? 'localhost';
    writeFileSync(
      ext,
      [
        'basicConstraints = critical,CA:FALSE',
        'keyUsage = critical,digitalSignature,keyEncipherment',
        'extendedKeyUsage = serverAuth',
        'subjectKeyIdentifier = hash',
        'authorityKeyIdentifier = keyid,issuer',
        `subjectAltName = ${[...targets.dns.map((d) => `DNS:${d}`), ...targets.ips.map((ip) => `IP:${ip}`)].join(',')}`,
        '',
      ].join('\n'),
    );
    openssl(run, ['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-keyout', key, '-out', csr, '-subj', `/CN=${cn}/O=OfficeCrew`]);
    openssl(run, [
      'x509', '-req', '-in', csr, '-CA', paths.caCert, '-CAkey', paths.caKey, '-sha256', '-days', String(SERVER_DAYS),
      '-set_serial', `0x${randomBytes(16).toString('hex')}`, '-extfile', ext, '-out', crt,
    ]);
    // 容器用户可读（父目录 700，那才是保护主机上私钥的东西）。
    chmodSync(key, 0o644);
    chmodSync(crt, 0o644);
    // 原子替换（rename），顺序为私钥 -> 证书：看到新证书而重新加载的一方已经能拿到新私钥。
    renameSync(key, paths.serverKey);
    renameSync(crt, paths.serverCert);
    copyFileSync(paths.caCert, paths.publicCa);
    chmodSync(paths.publicCa, 0o644);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export interface EnsureResult {
  createdCa: boolean;
  issued: boolean;
  reason?: string;
  targets: CertTargets;
}

/** `targets` 中的自有地址（不是 localhost 也不是 .local 的那些），用于 CA 的名字限制。 */
function ownDomains(targets: CertTargets): string[] {
  return targets.dns.filter((d) => d !== 'localhost' && !d.endsWith('.local'));
}

/**
 * 确保 CA 和一张对当前名字/IP 有效的服务器证书（只在需要时重做）。私有网络之外的 IP
 * 会被排除。如果 CA 不覆盖这些名字（新的自有地址，或没有限制的旧 CA）：传了 `newCa`
 * （setup）就再建一个；没传则失败并提示运行 setup。
 */
export function ensureServerCert(paths: TlsPaths, wanted: CertTargets = defaultTargets(), opts: { force?: boolean; run?: Run; newCa?: boolean } = {}): EnsureResult {
  const run = opts.run ?? spawnSync;
  const targets: CertTargets = { dns: wanted.dns, ips: wanted.ips.filter(isPrivateIpv4) };
  if (existsSync(paths.caKey) && existsSync(paths.caCert) && !caCovers(paths, targets)) {
    if (!opts.newCa) throw new Error(tr('a CA local não cobre {0}: rode npm run remote:setup (ele cria uma CA nova)', [targets.dns.join(', ')]));
    rmSync(paths.caDir, { recursive: true, force: true });
    rmSync(paths.serverDir, { recursive: true, force: true });
  }
  const createdCa = ensureCa(paths, targets.dns.find((d) => d.endsWith('.local')) ?? 'officecrew', run, ownDomains(targets));
  const status = serverCertStatus(paths, targets);
  if (!opts.force && !createdCa && status.ok) return { createdCa, issued: false, targets };
  issueServerCert(paths, targets, run);
  return { createdCa, issued: true, reason: opts.force ? tr('pedido') : status.ok ? tr('CA nova') : status.reason, targets };
}

/** CA 的 SHA-256，供在手机上信任它之前核对。 */
export function caFingerprint(paths: TlsPaths): string | undefined {
  try {
    return new X509Certificate(readFileSync(paths.caCert)).fingerprint256;
  } catch {
    return undefined;
  }
}

/** 远程访问密钥的目录（~/.officecrew/remote-tls）。 */
export function remoteTlsBase(home: string): string {
  return join(home, '.officecrew', 'remote-tls');
}

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** 用于 <nome>.local 的短名字（字母、数字和连字符）。 */
export function isValidName(name: string): boolean {
  return LABEL.test(name);
}

/** 自有地址（例如 meuclaude.home）：至少 2 段且合法，没有结尾的点，也不是 IP。 */
export function isValidDomain(domain: string): boolean {
  const parts = domain.split('.');
  return parts.length >= 2 && parts.every((p) => LABEL.test(p)) && !/^\d+$/.test(parts[parts.length - 1]);
}

/** 证书的名字：默认项（localhost、<computador>.local、IP）+ <nome>.local + 自有地址。 */
export function remoteTargets(opts: { name?: string; domain?: string }, base: CertTargets = defaultTargets()): CertTargets {
  const dns = [...base.dns];
  for (const n of [opts.name ? `${opts.name}.local` : undefined, opts.domain]) {
    const v = n?.trim().toLowerCase();
    if (v && !dns.includes(v)) dns.push(v);
  }
  return { dns, ips: [...base.ips] };
}

/** 默认路由所在网卡的 IPv4（真正在用的 Wi-Fi/网线）；没有则用本地网络的第一个 IP。 */
export function primaryIp(platform: NodeJS.Platform = process.platform): string | undefined {
  let iface: string | undefined;
  if (platform === 'darwin') {
    const r = spawnSync('route', ['-n', 'get', 'default'], { encoding: 'utf8' });
    iface = /interface:\s*(\S+)/.exec(String(r.stdout))?.[1];
  } else if (platform === 'linux') {
    const r = spawnSync('ip', ['route', 'show', 'default'], { encoding: 'utf8' });
    iface = /\bdev\s+(\S+)/.exec(String(r.stdout))?.[1];
  }
  const addr = iface ? networkInterfaces()[iface]?.find((a) => a.family === 'IPv4' && !a.internal)?.address : undefined;
  return addr ?? lanAddresses()[0];
}

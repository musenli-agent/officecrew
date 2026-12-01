import { spawnSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { mdnsCommand } from '../../scripts/remote-mdns';
import { parseArgs, passwordProblem, remoteEnv, urlFor } from '../../scripts/remote-setup';
import { remotePortsFrom, renderOverride } from '../../scripts/docker-up';
import { startRemoteListener, type RemoteListener } from '../http/remote';
import { setQuiet } from '../log';
import { tempDir } from '../test/fixtures';
import { addToList, readEnvValue, updateEnv } from './envfile';
import { hashPassword, parsePasswordHash, verifyPassword } from './password';
import { caCovers, caFingerprint, certTargets, ensureServerCert, isPrivateIpv4, isValidDomain, isValidName, lanAddresses, remoteTargets, serverCertStatus, tlsPaths } from './tls';

setQuiet(true);

const HAS_OPENSSL = spawnSync('openssl', ['version']).status === 0;
const quiet = { info: () => {}, warn: () => {}, error: () => {} };

describe('senha (scrypt)', () => {
  it('gera hash sem "$" (o Compose interpola), confere a certa e recusa a errada', async () => {
    const text = await hashPassword('uma senha boa', 10);
    expect(text).toMatch(/^scrypt:10:8:1:/);
    expect(text).not.toContain('$');
    const parsed = parsePasswordHash(text)!;
    expect(await verifyPassword('uma senha boa', parsed)).toBe(true);
    expect(await verifyPassword('uma senha boA', parsed)).toBe(false);
    expect(await verifyPassword('', parsed)).toBe(false);
  });
  it('sal diferente a cada hash; formato ou parâmetros fora do razoável são recusados', async () => {
    expect(await hashPassword('x'.repeat(12), 10)).not.toBe(await hashPassword('x'.repeat(12), 10));
    expect(parsePasswordHash('scrypt:30:8:1:AAAAAAAAAAAAAAAAAAAAAA:' + 'A'.repeat(43))).toBeUndefined();
    expect(parsePasswordHash('plaintext')).toBeUndefined();
    expect(parsePasswordHash(undefined)).toBeUndefined();
  });
});

describe('.env', () => {
  it('troca só as chaves pedidas, remove com null e mantém comentários', () => {
    const before = '# meu .env\nOFFICECREW_PORT=4848\nOFFICECREW_REMOTE_PASSWORD=texto\nOFFICECREW_REMOTE_USER=a\nOFFICECREW_REMOTE_USER=b\n';
    const after = updateEnv(before, { OFFICECREW_REMOTE_USER: 'ana', OFFICECREW_REMOTE_PASSWORD: null, OFFICECREW_REMOTE_NAME: 'meuclaude' });
    expect(after).toBe('# meu .env\nOFFICECREW_PORT=4848\nOFFICECREW_REMOTE_USER=ana\nOFFICECREW_REMOTE_NAME=meuclaude\n');
    expect(readEnvValue(after, 'OFFICECREW_REMOTE_NAME')).toBe('meuclaude');
    expect(readEnvValue('X="a b"\n', 'X')).toBe('a b');
    expect(addToList('a.lan, b', 'b', 'c.local')).toBe('a.lan,b,c.local');
  });
  it('remoteEnv do setup: hash no lugar da senha, nomes liberados no Host, bind aberto', () => {
    const env = remoteEnv('OFFICECREW_REMOTE_PASSWORD=velha\nOFFICECREW_ALLOWED_HOSTS=casa.lan\n', {
      user: 'ana',
      hash: 'scrypt:15:8:1:sal:hash',
      name: 'myclaude',
      domain: 'myclaude.home',
      port: 443,
    });
    expect(env).not.toContain('OFFICECREW_REMOTE_PASSWORD=');
    expect(readEnvValue(env, 'OFFICECREW_REMOTE_PASSWORD_HASH')).toBe('scrypt:15:8:1:sal:hash');
    expect(readEnvValue(env, 'OFFICECREW_ALLOWED_HOSTS')).toBe('casa.lan,myclaude.local,myclaude.home');
    expect(readEnvValue(env, 'OFFICECREW_REMOTE_BIND')).toBe('0.0.0.0');
    expect(readEnvValue(env, 'OFFICECREW_REMOTE_PORT')).toBe('443');
  });
});

describe('setup e anúncio', () => {
  it('opções e regras da senha', () => {
    expect(parseArgs(['--name', 'MyClaude', '--domain', 'MyClaude.Home', '--port', '443', '--password-stdin', '--no-service'])).toMatchObject({
      name: 'myclaude',
      domain: 'myclaude.home',
      port: 443,
      passwordStdin: true,
      service: false,
    });
    expect(() => parseArgs(['--port', '99999'])).toThrow(/porta/);
    expect(() => parseArgs(['--bogus'])).toThrow(/desconhecida/);
    expect(passwordProblem('curta', 'ana')).toMatch(/10/);
    expect(passwordProblem(' com espaço no fim ', 'ana')).toMatch(/espaços/);
    expect(passwordProblem('ana1234567', 'ana1234567')).toMatch(/usuário/);
    expect(passwordProblem('uma senha boa', 'ana')).toBeUndefined();
    expect(urlFor('myclaude.local', 443)).toBe('https://myclaude.local');
    expect(urlFor('myclaude.local', 4748)).toBe('https://myclaude.local:4748');
  });
  it('nomes válidos e o comando do anúncio por sistema', () => {
    expect(isValidName('myclaude')).toBe(true);
    expect(isValidName('my_claude')).toBe(false);
    expect(isValidDomain('myclaude.home')).toBe(true);
    expect(isValidDomain('myclaude')).toBe(false);
    expect(isValidDomain('10.0.0.1')).toBe(false);
    expect(mdnsCommand('darwin', 'myclaude', '192.168.1.10', 443)).toEqual({
      cmd: 'dns-sd',
      args: ['-P', 'OfficeCrew (myclaude)', '_https._tcp', 'local', '443', 'myclaude.local', '192.168.1.10'],
    });
    expect(mdnsCommand('linux', 'myclaude', '192.168.1.10', 443)).toEqual({ cmd: 'avahi-publish', args: ['-a', '-R', 'myclaude.local', '192.168.1.10'] });
    expect(mdnsCommand('win32', 'myclaude', '192.168.1.10', 443)).toBeUndefined();
  });
  it('docker-up monta SÓ a pasta do certificado do servidor, somente leitura', () => {
    const yaml = renderOverride([], new Date(0), undefined, undefined, [], '/h/.officecrew/remote-tls/server');
    expect(yaml).toContain('source: "/h/.officecrew/remote-tls/server"');
    expect(yaml).toContain('target: "/remote-tls"');
    expect(yaml).not.toContain('remote-tls/ca');
  });
  it('só publica a porta remota (e a do redirecionamento http:// -> https://) com o acesso configurado', () => {
    expect(remotePortsFrom('')).toEqual([]);
    expect(remotePortsFrom('OFFICECREW_REMOTE_PORT=443\nOFFICECREW_REMOTE_HTTP_PORT=80\n')).toEqual([]);
    expect(remotePortsFrom('OFFICECREW_REMOTE_USER=ana\nOFFICECREW_REMOTE_PORT=443\nOFFICECREW_REMOTE_HTTP_PORT=80\nOFFICECREW_REMOTE_BIND=0.0.0.0\n')).toEqual([
      '0.0.0.0:443:4748',
      '0.0.0.0:80:4748',
    ]);
    expect(remotePortsFrom('OFFICECREW_REMOTE_USER=ana\n')).toEqual(['127.0.0.1:4748:4748']);
    const yaml = renderOverride([], new Date(0), undefined, undefined, [], undefined, ['0.0.0.0:80:4748']);
    expect(yaml).toMatch(/    ports:\n      - "0\.0\.0\.0:80:4748"/);
  });
});

const closers: Array<() => void> = [];
afterEach(() => {
  while (closers.length) closers.pop()!();
});

describe.skipIf(!HAS_OPENSSL)('certificados (openssl)', () => {
  const targets = remoteTargets({ name: 'myclaude', domain: 'myclaude.home' }, { dns: ['localhost'], ips: ['127.0.0.1', '192.168.1.10'] });

  it('cria a CA (chave 600) e um certificado de servidor assinado por ela com todos os nomes', () => {
    const tmp = tempDir();
    closers.push(tmp.cleanup);
    const paths = tlsPaths(join(tmp.dir, 'remote-tls'));
    const r = ensureServerCert(paths, targets);
    expect(r).toMatchObject({ createdCa: true, issued: true });
    expect(statSync(paths.caKey).mode & 0o777).toBe(0o600);
    expect(statSync(paths.base).mode & 0o777).toBe(0o700);
    const cert = new X509Certificate(readFileSync(paths.serverCert));
    const ca = new X509Certificate(readFileSync(paths.caCert));
    expect(cert.verify(ca.publicKey)).toBe(true);
    expect(ca.ca).toBe(true);
    expect(certTargets(readFileSync(paths.serverCert))).toEqual({ dns: ['localhost', 'myclaude.local', 'myclaude.home'], ips: ['127.0.0.1', '192.168.1.10'] });
    const days = (new Date(cert.validTo).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(395);
    expect(days).toBeLessThan(398);
    expect(caFingerprint(paths)).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
    expect(readFileSync(paths.publicCa, 'utf8')).toBe(readFileSync(paths.caCert, 'utf8'));
  });

  it('a CA só assina localhost, .local, o endereço próprio e IPs privados (um certificado para outro site falha)', () => {
    const tmp = tempDir();
    closers.push(tmp.cleanup);
    const paths = tlsPaths(join(tmp.dir, 'remote-tls'));
    ensureServerCert(paths, targets);
    const ok = spawnSync('openssl', ['verify', '-CAfile', paths.caCert, paths.serverCert], { encoding: 'utf8' });
    expect(ok.status, ok.stderr).toBe(0);
    // 用 CA 私钥为 example.com 签发的证书（就像偷到私钥的人会做的那样）无效。
    const key = join(tmp.dir, 'evil.key');
    const csr = join(tmp.dir, 'evil.csr');
    const crt = join(tmp.dir, 'evil.crt');
    const ext = join(tmp.dir, 'evil.ext');
    writeFileSync(ext, 'basicConstraints = critical,CA:FALSE\nsubjectAltName = DNS:example.com\n');
    expect(spawnSync('openssl', ['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', csr, '-subj', '/CN=example.com']).status).toBe(0);
    expect(spawnSync('openssl', ['x509', '-req', '-in', csr, '-CA', paths.caCert, '-CAkey', paths.caKey, '-days', '1', '-set_serial', '7', '-extfile', ext, '-out', crt]).status).toBe(0);
    const evil = spawnSync('openssl', ['verify', '-CAfile', paths.caCert, crt], { encoding: 'utf8' });
    expect(evil.status).not.toBe(0);
    expect(`${evil.stdout}${evil.stderr}`).toMatch(/subtree/i);
    // 新的自有地址不在这张 CA 的范围内：docker:up 会提示运行 setup；setup（newCa）会新建一个。
    const other = remoteTargets({ name: 'myclaude', domain: 'outro.lan' }, { dns: ['localhost'], ips: ['127.0.0.1'] });
    expect(caCovers(paths, other)).toBe(false);
    expect(() => ensureServerCert(paths, other)).toThrow(/remote:setup/);
    const fp = caFingerprint(paths);
    expect(ensureServerCert(paths, other, { newCa: true })).toMatchObject({ createdCa: true, issued: true });
    expect(caFingerprint(paths)).not.toBe(fp);
    expect(caCovers(paths, other)).toBe(true);
  });

  it('IPs: só redes privadas (e a 100.64/10 do Tailscale) entram no certificado', () => {
    expect(['127.0.0.1', '10.1.2.3', '172.16.0.9', '172.31.255.1', '192.168.0.10', '100.100.1.2'].every(isPrivateIpv4)).toBe(true);
    expect(['8.8.8.8', '172.32.0.1', '100.128.0.1', '169.254.1.1', '1.2.3', 'x'].some(isPrivateIpv4)).toBe(false);
    const ifaces = { en0: [{ family: 'IPv4', address: '192.168.1.5', internal: false }, { family: 'IPv4', address: '203.0.113.9', internal: false }] };
    expect(lanAddresses(ifaces as unknown as ReturnType<typeof import('node:os').networkInterfaces>)).toEqual(['192.168.1.5']);
  });

  it('não refaz à toa; refaz quando o IP muda, mantendo a mesma CA', () => {
    const tmp = tempDir();
    closers.push(tmp.cleanup);
    const paths = tlsPaths(join(tmp.dir, 'remote-tls'));
    ensureServerCert(paths, targets);
    const fp = caFingerprint(paths);
    expect(ensureServerCert(paths, targets)).toMatchObject({ createdCa: false, issued: false });
    const moved = { ...targets, ips: ['127.0.0.1', '10.0.0.7'] };
    expect(serverCertStatus(paths, moved)).toMatchObject({ ok: false, reason: expect.stringContaining('10.0.0.7') });
    expect(ensureServerCert(paths, moved)).toMatchObject({ createdCa: false, issued: true });
    expect(caFingerprint(paths)).toBe(fp);
    expect(serverCertStatus(paths, moved).ok).toBe(true);
  });

  it('a porta remota fala HTTPS com o certificado, manda http:// para https:// e recarrega o certificado novo', async () => {
    const tmp = tempDir();
    closers.push(tmp.cleanup);
    const paths = tlsPaths(join(tmp.dir, 'remote-tls'));
    ensureServerCert(paths, targets);
    const listener: RemoteListener = startRemoteListener(
      { port: 0, host: '127.0.0.1', tls: { dir: paths.serverDir, keyFile: paths.serverKey, certFile: paths.serverCert, caFile: paths.publicCa } },
      (_req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('ok-https');
      },
      quiet,
      new Set(['myclaude.local']),
    );
    closers.push(() => listener.close());
    await new Promise<void>((ok) => (listener.server.listening ? ok() : listener.server.once('listening', () => ok())));
    const port = (listener.server.address() as AddressInfo).port;
    const ca = readFileSync(paths.caCert);
    const get = (servername: string) =>
      new Promise<{ status: number; body: string; serial: string }>((ok, fail) => {
        const req = https.request({ host: '127.0.0.1', port, path: '/', ca, servername, headers: { Host: `${servername}:${port}` } }, (res) => {
          const serial = (res.socket as import('node:tls').TLSSocket).getPeerCertificate().serialNumber;
          let body = '';
          res.on('data', (c) => (body += c));
          res.on('end', () => ok({ status: res.statusCode ?? 0, body, serial }));
        });
        req.on('error', fail);
        req.end();
      });
    const first = await get('myclaude.local');
    expect(first).toMatchObject({ status: 200, body: 'ok-https' });
    // 不带 "s" 的 HTTP：308 跳转到 https://
    const redirect = await new Promise<{ status: number; location?: string }>((ok, fail) => {
      const req = http.request({ host: '127.0.0.1', port, path: '/x?y=1', headers: { Host: `myclaude.local:${port}` } }, (res) => {
        res.resume();
        ok({ status: res.statusCode ?? 0, location: res.headers.location });
      });
      req.on('error', fail);
      req.end();
    });
    expect(redirect).toEqual({ status: 308, location: `https://myclaude.local:${port}/x?y=1` });
    // OfficeCrew 不认识的名字不会触发重定向（绝不把浏览器送去别处）。
    const foreign = await new Promise<number>((ok, fail) => {
      const req = http.request({ host: '127.0.0.1', port, path: '/', headers: { Host: 'evil.example' } }, (res) => {
        res.resume();
        ok(res.statusCode ?? 0);
      });
      req.on('error', fail);
      req.end();
    });
    expect(foreign).toBe(400);
    // 新证书（续期）：服务器无需重启即可替换。
    ensureServerCert(paths, targets, { force: true });
    const future = new Date(Date.now() + 60_000);
    utimesSync(paths.serverCert, future, future);
    await new Promise((r) => setTimeout(r, 16_500));
    const second = await get('myclaude.local');
    expect(second.status).toBe(200);
    expect(second.serial).not.toBe(first.serial);
  }, 30_000);
});

describe('docker-compose.yml', () => {
  it('repassa ao container toda variável do acesso remoto que o servidor lê', () => {
    const compose = readFileSync(join(__dirname, '..', '..', 'docker-compose.yml'), 'utf8');
    const server = readFileSync(join(__dirname, '..', 'http', 'remote.ts'), 'utf8');
    // 在 Docker 中，端口、host 和证书目录是固定的（4748、0.0.0.0、/remote-tls）：其余必须来自 .env。
    const fixedInDocker = new Set(['OFFICECREW_REMOTE_PORT', 'OFFICECREW_REMOTE_HOST', 'OFFICECREW_REMOTE_TLS_DIR', 'OFFICECREW_REMOTE_PASSWORD']);
    const read = [...new Set([...server.matchAll(/env\.(OFFICECREW_REMOTE_[A-Z_]+)/g)].map((m) => m[1]))].filter((k) => !fixedInDocker.has(k));
    expect(read.sort()).toEqual(['OFFICECREW_REMOTE_ALLOW', 'OFFICECREW_REMOTE_INSECURE_HTTP', 'OFFICECREW_REMOTE_PASSWORD_HASH', 'OFFICECREW_REMOTE_USER']);
    for (const key of read) expect(compose, key).toMatch(new RegExp(`^\\s+${key}: \\$\\{${key}:-\\}$`, 'm'));
    expect(compose).not.toMatch(/OFFICECREW_REMOTE_PASSWORD: /);
    // 远程端口只由 docker:up 的 override 在 setup 之后发布。
    expect(compose).not.toMatch(/4748/);
  });
});

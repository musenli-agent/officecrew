// OfficeCrew World 的本地路由（/api/world/*），配合假的世界服务器（server/test/fake-world.ts）：开关、
// 校验以及完整的端到端流程（注册 → 验证 → 等候名单 → 登录 →
// 角色 → 退出），并确证设备 token 绝不会出现在 world.json 之外。
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountsService } from '../accounts/service';
import { parseWorldConfig, worldSocketUrl, type WorldConfig } from '../config';
import { createApiHandler } from '../http/app';
import { createRequestGuard } from '../http/guard';
import { Hub } from '../http/sse';
import { setQuiet } from '../log';
import { NameStore } from '../model/names';
import { Office } from '../model/office';
import { FAKE_CODE, startFakeWorld, type FakeWorld } from '../test/fake-world';
import { tempDir } from '../test/fixtures';
import { WorldClient } from './client';
import { createWorldRoutes } from './http';
import { WorldService } from './service';
import { WorldSettingsStore } from './settings';
import { BuildingUplink } from './uplink';
import { WorldViewer } from './viewer';

setQuiet(true);

const EMAIL = 'ana@exemplo.com';
const PASSWORD = 'uma senha bem comprida';
const NAME = 'Ana Pixel';
/** 注册：玩家名必填（会在等候名单中预留）。 */
const REGISTER = { email: EMAIL, password: PASSWORD, name: NAME };
const CHARACTER = {
  name: 'Ana Pixel',
  look: 'f',
  parts: { skin: '#e8b48c', hairStyle: 'bob' },
  traits: ['games', 'cafeina'],
  intro: 'coffee',
};

interface Harness {
  base: string;
  hub: Hub;
  office: Office;
  uplink?: BuildingUplink;
  viewer?: WorldViewer;
  lastFile: string;
  service?: WorldService;
  store: WorldSettingsStore;
  file: string;
  world?: FakeWorld;
}

const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!();
  setQuiet(true);
  vi.restoreAllMocks();
});

/** OfficeCrew 的本地端口（guard + API），世界部分与 server/index.ts 一致。 */
async function start(opts: { world?: 'off' | 'no-url' | 'on'; terminal?: boolean; meTtlMs?: number; uplink?: boolean } = {}): Promise<Harness> {
  const mode = opts.world ?? 'on';
  const tmp = tempDir();
  closers.push(tmp.cleanup);
  const fake = mode === 'on' ? await startFakeWorld() : undefined;
  if (fake) closers.push(fake.close);
  const config: WorldConfig = { enabled: mode !== 'off', dev: true, ...(fake ? { url: fake.base } : {}) };
  const file = join(tmp.dir, 'data', 'world.json');
  const store = new WorldSettingsStore(file);
  const terminal = opts.terminal ?? true;
  const late: { office?: Office } = {};
  const service = config.enabled
    ? new WorldService({
        config,
        terminal,
        store,
        client: fake ? new WorldClient({ baseUrl: fake.base, version: '9.9.9' }) : undefined,
        onChange: () => late.office?.markDirty(),
        meTtlMs: opts.meTtlMs,
      })
    : undefined;
  const accounts = new AccountsService({ dirs: [], home: tmp.dir, env: {}, onChange: () => {} });
  const office = new Office({
    names: new NameStore(null),
    version: '9.9.9',
    startedAt: Date.now(),
    accounts: (s) => accounts.list(s),
    sources: () => [],
    accountName: () => undefined,
    terminal,
    world: () => service?.meta() ?? { enabled: false, configured: false, state: 'off' },
  });
  late.office = office;
  const hub = new Hub(office, { throttleMs: 0 });
  hub.start();
  closers.push(() => hub.stop());
  // 建筑，与 server/index.ts 一致（使用较短的等待）。
  const lastFile = join(tmp.dir, 'data', 'world-last-uplink.json');
  const uplink =
    opts.uplink && service && fake
      ? new BuildingUplink({
          url: worldSocketUrl(fake.base),
          version: '9.9.9',
          build: () => ({ commit: 'unknown', dirty: false }),
          locale: () => 'pt-BR',
          store,
          canAct: () => terminal,
          agents: () => office.list(),
          subscribe: (cb) => office.onChange(cb),
          lastFile,
          onGoodbye: (r) => service.goodbye(r),
          onLeft: () => service.leftElsewhere(),
          onChange: () => office.markDirty(),
          timing: { debounceMs: 20, minGapMs: 60, pingMs: 5_000, backoffMinMs: 20, backoffMaxMs: 60, closeWaitMs: 500 },
        })
      : undefined;
  if (uplink && service) {
    service.attachUplink(uplink);
    uplink.start();
    closers.push(() => uplink.stop());
  }
  // Mundo 场景，与 server/index.ts 一致（只带 uplink）。
  const viewer = uplink ? new WorldViewer() : undefined;
  if (uplink && viewer) {
    viewer.attach(uplink);
    uplink.attachCity(viewer);
    closers.push(() => viewer.stop());
  }
  const api = createApiHandler({
    office,
    hub,
    accounts,
    sources: () => [],
    version: '9.9.9',
    inDocker: false,
    terminal,
    world: service ? createWorldRoutes(service, viewer) : undefined,
  });
  const guard = createRequestGuard({ allowedHosts: new Set(['meu-mac.local']) });
  const server = http.createServer((req, res) => {
    if (guard(req, res)) return;
    const url = new URL(req.url ?? '/', 'http://x');
    if (!api(req, res, url)) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  closers.push(() => new Promise<void>((ok) => server.close(() => ok())));
  closers.push(() => server.closeAllConnections());
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, hub, office, uplink, viewer, lastFile, service, store, file, world: fake };
}

/** 测试中所有的本地响应，用于确证 token 从不外泄。 */
const seen: string[] = [];

async function call(
  base: string,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: any; raw: string; headers: http.IncomingHttpHeaders }> {
  const data = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((ok, fail) => {
    const req = http.request(
      new URL(path, base),
      { method, headers: { ...(data !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          seen.push(raw);
          let parsed: unknown;
          try {
            parsed = raw ? JSON.parse(raw) : undefined;
          } catch {
            parsed = raw;
          }
          ok({ status: res.statusCode ?? 0, body: parsed, raw, headers: res.headers });
        });
      },
    );
    req.on('error', fail);
    req.end(data);
  });
}

describe('OFFICECREW_WORLD e OFFICECREW_WORLD_URL', () => {
  it('OFFICECREW_WORLD=0: 404 em todas as rotas e meta.world desligado', async () => {
    const s = await start({ world: 'off' });
    for (const [m, p] of [['GET', '/api/world/status'], ['POST', '/api/world/login'], ['PUT', '/api/world/character'], ['GET', '/api/world']]) {
      expect((await call(s.base, m, p, m === 'GET' ? undefined : {})).status, `${m} ${p}`).toBe(404);
    }
    expect(s.hub.current().meta.world).toEqual({ enabled: false, configured: false, state: 'off' });
    expect((await call(s.base, 'GET', '/api/access')).body.world).toBe(false);
  });

  it('sem URL (OFFICECREW_WORLD_URL recusada): recurso desligado (meta.world sem enabled), status off e o resto 409 not_configured', async () => {
    const s = await start({ world: 'no-url' });
    expect((await call(s.base, 'GET', '/api/world/status')).body).toEqual({ available: true, configured: false, state: 'off' });
    const r = await call(s.base, 'POST', '/api/world/register', REGISTER);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('not_configured');
    expect((await call(s.base, 'PUT', '/api/world/character', CHARACTER)).body.error.code).toBe('not_configured');
    expect((await call(s.base, 'GET', '/api/world/devices')).status).toBe(409);
    expect(s.hub.current().meta.world).toEqual({ enabled: false, configured: false, state: 'off' });
  });

  it('parseWorldConfig: desligado por padrão; só https/wss; http://127.0.0.1 no modo de desenvolvimento; só a origem', () => {
    const p = (url: string | undefined, extra: NodeJS.ProcessEnv = {}, argv: string[] = []) =>
      parseWorldConfig({ OFFICECREW_WORLD: '1', OFFICECREW_WORLD_URL: url, ...extra }, argv);
    // 没有预置服务器：没有 URL 时保持关闭（并给出原因），没有 OFFICECREW_WORLD=1 时也一样。
    expect(p(undefined).enabled).toBe(false);
    expect(p(undefined).url).toBeUndefined();
    expect(p(undefined).warning).toBeTruthy();
    expect(p('  ').enabled).toBe(false);
    expect(parseWorldConfig({}, [])).toEqual({ enabled: false, dev: false });
    expect(parseWorldConfig({ OFFICECREW_WORLD_URL: 'https://server.officecrew.com' }, [])).toEqual({ enabled: false, dev: false });
    expect(p('https://server.officecrew.com')).toEqual({ enabled: true, dev: false, url: 'https://server.officecrew.com' });
    expect(p('https://outro.exemplo.com')).toEqual({ enabled: true, dev: false, url: 'https://outro.exemplo.com' });
    expect(p('wss://server.officecrew.com/').url).toBe('https://server.officecrew.com');
    expect(p('https://server.officecrew.com:8443').url).toBe('https://server.officecrew.com:8443');
    expect(p('http://server.officecrew.com').warning).toMatch(/https/);
    expect(p('http://127.0.0.1:4848').url).toBeUndefined();
    expect(p('http://127.0.0.1:4848').warning).toMatch(/desenvolvimento/);
    expect(p('http://127.0.0.1:4848', {}, ['--dev']).url).toBe('http://127.0.0.1:4848');
    expect(p('ws://127.0.0.1:4848', { OFFICECREW_WORLD_DEV: '1' }).url).toBe('http://127.0.0.1:4848');
    expect(p('http://localhost:4848', {}, ['--dev']).url).toBeUndefined();
    expect(p('http://10.0.0.5:4848', {}, ['--dev']).url).toBeUndefined();
    // 从 OfficeCrew 容器内部看到的宿主机世界服务器（docker-compose.yml：extra_hosts）。
    expect(p('http://host.docker.internal:4848', { OFFICECREW_WORLD_DEV: '1' }).url).toBe('http://host.docker.internal:4848');
    expect(p('ws://host.docker.internal:4848', {}, ['--dev']).url).toBe('http://host.docker.internal:4848');
    expect(p('http://host.docker.internal:4848').url).toBeUndefined();
    expect(p('http://host.docker.internal:4848').warning).toMatch(/host\.docker\.internal.*desenvolvimento/);
    expect(p('http://x.host.docker.internal:4848', {}, ['--dev']).url).toBeUndefined();
    expect(p('http://host.docker.internal.evil.com:4848', {}, ['--dev']).url).toBeUndefined();
    expect(p('https://host.docker.internal:4848').url).toBe('https://host.docker.internal:4848');
    for (const bad of ['https://user:pw@server.officecrew.com', 'https://server.officecrew.com/v1', 'https://server.officecrew.com/?x=1', 'https://x/#a', 'nada']) {
      expect(p(bad).url, bad).toBeUndefined();
      expect(p(bad).warning, bad).toBeTruthy();
      // 警告中不重复 URL（其中可能有密码）。
      expect(p(bad).warning).not.toContain('pw@');
    }
    expect(p('https://server.officecrew.com', { OFFICECREW_WORLD: '0' })).toEqual({ enabled: false, dev: false });
    expect(p(undefined, { OFFICECREW_WORLD: 'off' })).toEqual({ enabled: false, dev: false });
    expect(worldSocketUrl('https://server.officecrew.com')).toBe('wss://server.officecrew.com/v1/socket');
    expect(worldSocketUrl('http://127.0.0.1:4848')).toBe('ws://127.0.0.1:4848/v1/socket');
    expect(worldSocketUrl('http://host.docker.internal:4848')).toBe('ws://host.docker.internal:4848/v1/socket');
  });
});

describe('docker-compose.yml', () => {
  it('repassa ao container toda variável do OfficeCrew World que o servidor lê', () => {
    const compose = readFileSync(join(import.meta.dirname, '..', '..', 'docker-compose.yml'), 'utf8');
    const config = readFileSync(join(import.meta.dirname, '..', 'config.ts'), 'utf8');
    const read = [...new Set([...config.matchAll(/env\.(OFFICECREW_WORLD[A-Z_]*)/g)].map((m) => m[1]))].sort();
    expect(read).toEqual(['OFFICECREW_WORLD', 'OFFICECREW_WORLD_DEV', 'OFFICECREW_WORLD_URL']);
    for (const key of read) expect(compose, key).toMatch(new RegExp(`^\\s+${key}: \\$\\{${key}:-\\}$`, 'm'));
  });

  it('o container acha o host em host.docker.internal (servidor do mundo local, também no Linux)', () => {
    const compose = readFileSync(join(import.meta.dirname, '..', '..', 'docker-compose.yml'), 'utf8');
    expect(compose).toMatch(/^ {4}extra_hosts:\n {6}- "host\.docker\.internal:host-gateway"$/m);
  });
});

describe('travas', () => {
  it('Host que não é local: 403 local_only (IP da rede ou nome de OFFICECREW_ALLOWED_HOSTS)', async () => {
    const s = await start();
    for (const host of ['192.168.0.10:4747', 'meu-mac.local:4747']) {
      const r = await call(s.base, 'GET', '/api/world/status', undefined, { Host: host });
      expect(r.status, host).toBe(403);
      expect(r.body.error.code).toBe('local_only');
    }
    expect((await call(s.base, 'GET', '/api/world/status', undefined, { Host: 'localhost:4747' })).status).toBe(200);
    expect((await call(s.base, 'GET', '/api/access', undefined, { Host: '192.168.0.10:4747' })).body.world).toBe(false);
    expect((await call(s.base, 'GET', '/api/access')).body.world).toBe(true);
  });

  it('trava do terminal desligada: status diz que não dá e as ações recebem 403 terminal_off', async () => {
    const s = await start({ terminal: false });
    expect((await call(s.base, 'GET', '/api/world/status')).body).toEqual({ available: false, configured: true, state: 'logged_out', lastError: 'terminal_off' });
    const r = await call(s.base, 'POST', '/api/world/login', { email: EMAIL, password: PASSWORD });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('terminal_off');
    expect(s.world!.requests).toEqual([]);
    expect((await call(s.base, 'GET', '/api/access')).body.world).toBe(false);
  });

  it('CSRF: corpo que não é JSON e outra origem são barrados antes da rota', async () => {
    const s = await start();
    const form = await call(s.base, 'POST', '/api/world/logout', undefined, { 'Content-Type': 'text/plain' });
    expect(form.status).toBe(415);
    const other = await call(s.base, 'POST', '/api/world/logout', {}, { Origin: 'https://site-malvado.com' });
    expect(other.status).toBe(403);
  });

  it('rota desconhecida 404 e método errado 405', async () => {
    const s = await start();
    expect((await call(s.base, 'GET', '/api/world/nada')).body.error.code).toBe('not_found');
    const r = await call(s.base, 'GET', '/api/world/login');
    expect(r.status).toBe(405);
    expect(r.headers.allow).toBe('POST');
    expect((await call(s.base, 'POST', '/api/world/status', {})).status).toBe(405);
  });
});

describe('validação antes de ir ao servidor do mundo', () => {
  it('e-mail, senha, código, idioma e personagem', async () => {
    const s = await start();
    const code = async (m: string, p: string, b: unknown) => {
      const r = await call(s.base, m, p, b);
      return `${r.status} ${r.body?.error?.code}`;
    };
    expect(await code('POST', '/api/world/register', { email: 'sem-arroba', password: PASSWORD, name: NAME })).toBe('400 invalid_email');
    expect(await code('POST', '/api/world/register', { email: EMAIL, password: 'curta', name: NAME })).toBe('400 password_invalid');
    // 玩家名必填，且先于密码校验，与世界服务器一致。
    expect(await code('POST', '/api/world/register', { email: EMAIL, password: 'curta' })).toBe('422 name_invalid');
    expect(await code('POST', '/api/world/register', { email: EMAIL, password: PASSWORD, name: 'Admin' })).toBe('422 name_blocked');
    expect(await code('POST', '/api/world/register', { email: EMAIL, password: PASSWORD, name: 'a!' })).toBe('422 name_invalid');
    expect(await code('POST', '/api/world/register', { ...REGISTER, locale: 'de' })).toBe('400 invalid');
    expect(await code('POST', '/api/world/register', { ...REGISTER, invite: '../x' })).toBe('400 invalid');
    expect(await code('POST', '/api/world/verify', { email: EMAIL, code: 'abc' })).toBe('400 invalid_code');
    expect(await code('POST', '/api/world/login', { email: EMAIL })).toBe('400 password_invalid');
    expect(await code('POST', '/api/world/register', [1, 2])).toBe('400 invalid');
    expect(await code('PUT', '/api/world/character', { ...CHARACTER, name: 'Admin' })).toBe('422 name_blocked');
    expect(await code('PUT', '/api/world/character', { ...CHARACTER, name: 'A​na' })).toBe('422 name_invalid');
    expect(await code('PUT', '/api/world/character', { ...CHARACTER, traits: ['timidez', 'piadas'] })).toBe('422 invalid');
    expect(await code('PUT', '/api/world/character', { ...CHARACTER, intro: 'emacs' })).toBe('422 invalid');
    expect(await code('PUT', '/api/world/character', { ...CHARACTER, parts: { skin: 'red' } })).toBe('422 invalid');
    expect(await code('PUT', '/api/world/visibility', { mode: 'live' })).toBe('422 invalid');
    // 格式有效，但尚未登录。
    expect(await code('PUT', '/api/world/character', CHARACTER)).toBe('401 not_logged_in');
    expect(await code('GET', '/api/world/devices', undefined)).toBe('401 not_logged_in');
    // 这些都没有到达世界服务器。
    expect(s.world!.requests).toEqual([]);
  });
});

describe('de ponta a ponta com o servidor do mundo de mentira', () => {
  it('cadastro → verificação → lista de espera → entrar → personagem → sair, sem o token sair do world.json', async () => {
    setQuiet(false);
    const logs: string[] = [];
    for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logs.push(a.join(' ')));
    seen.length = 0;
    const s = await start({ meTtlMs: 60_000 });
    const w = s.world!;
    const snapshots: string[] = [];
    const snap = () => {
      const cur = s.hub.current();
      snapshots.push(JSON.stringify(cur));
      return cur.meta.world;
    };
    expect(snap()).toEqual({ enabled: true, configured: true, state: 'logged_out' });
    expect((await call(s.base, 'GET', '/api/world/status')).body).toEqual({ available: true, configured: true, state: 'logged_out' });

    // 注册：本地服务器自行获取并求解 ALTCHA，并发送 tos 和语言。
    const reg = await call(s.base, 'POST', '/api/world/register', { ...REGISTER, name: '  Ana   Pixel ', locale: 'es', invite: 'convite_1' });
    expect(reg.status).toBe(202);
    expect(reg.body).toEqual({});
    const sent = w.requests.find((r) => r.path === '/v1/auth/register')!;
    expect(sent.body).toMatchObject({ email: EMAIL, password: PASSWORD, name: NAME, locale: 'es', tos: 'v1', invite: 'convite_1' });
    expect(w.accounts.get(EMAIL)?.verified).toBe(false);
    // 名称已被其他账号预留：409 name_taken，状态码和 code 与世界服务器一致。
    const taken = await call(s.base, 'POST', '/api/world/register', { ...REGISTER, email: 'bia@exemplo.com', name: 'ana pixel' });
    expect(taken.status).toBe(409);
    expect(taken.body).toEqual({ error: { code: 'name_taken' } });

    // 验证码错误：世界服务器的错误以相同状态码和 code 返回。
    const wrong = await call(s.base, 'POST', '/api/world/verify', { email: EMAIL, code: '000000' });
    expect(wrong.status).toBe(400);
    expect(wrong.body).toEqual({ error: { code: 'invalid_code' } });

    // 验证：登录、写入 world.json（600）并进入等候名单。
    const ver = await call(s.base, 'POST', '/api/world/verify', { email: EMAIL, code: `${FAKE_CODE.slice(0, 3)} ${FAKE_CODE.slice(3)}` });
    expect(ver.status).toBe(200);
    expect(ver.body).toMatchObject({ available: true, configured: true, state: 'waiting', account: { emailMasked: 'a***@exemplo.com', access: 'waiting' } });
    expect(statSync(s.file).mode & 0o777).toBe(0o600);
    const first = JSON.parse(readFileSync(s.file, 'utf8'));
    expect(first).toMatchObject({ deviceId: 'dev_1', email: EMAIL, access: 'waiting' });
    expect(snap()).toEqual({ enabled: true, configured: true, state: 'waiting' });

    const waiting = await call(s.base, 'GET', '/api/world/status');
    expect(waiting.body.state).toBe('waiting');
    expect(waiting.body.player).toBeUndefined();
    // 注册名，在还没有角色时处于预留状态。
    expect(waiting.body.account).toEqual({ emailMasked: 'a***@exemplo.com', access: 'waiting', reservedName: NAME });
    expect(waiting.body.devices).toEqual([{ id: 'dev_1', label: 'Dispositivo 1', createdAt: expect.any(String), lastSeenAt: expect.any(String), current: true }]);

    // 重新登录会更换设备，并在世界服务器上撤销之前的设备。
    const login = await call(s.base, 'POST', '/api/world/login', { email: EMAIL, password: PASSWORD });
    expect(login.status).toBe(200);
    expect(login.body.state).toBe('waiting');
    const second = JSON.parse(readFileSync(s.file, 'utf8'));
    expect(second.deviceId).toBe('dev_2');
    expect(second.token).not.toBe(first.token);
    expect(w.devices.has(first.token)).toBe(false);
    expect(w.devices.has(second.token)).toBe(true);

    // 角色（已在等候名单中）：名称取自注册时的预留，请求不带 `name`（请求体中的 name
    // 根本不会离开本机）；服务器多返回的内容不会通过。
    const { name: _unused, ...noName } = CHARACTER;
    const ch = await call(s.base, 'PUT', '/api/world/character', { ...noName, name: 'Outro Nome' });
    expect(ch.status).toBe(200);
    expect(ch.body).toEqual({ ...CHARACTER, visibility: expect.any(Object), updatedAt: '2026-10-15T12:00:00Z', country: 'BR' });
    expect(w.requests.filter((r) => r.path === '/v1/me/player').map((r) => 'name' in (r.body ?? {}))).toEqual([false]);
    expect(JSON.parse(readFileSync(s.file, 'utf8')).player.name).toBe('Ana Pixel');

    const vis = { mode: 'discreet', closed: true, hideCountry: true, tokensVisible: false, leaderboard: false, compactions: false };
    expect((await call(s.base, 'PUT', '/api/world/visibility', vis)).body).toEqual(vis);
    const st = await call(s.base, 'GET', '/api/world/status');
    expect(st.body.player).toMatchObject({ name: 'Ana Pixel', visibility: vis });
    expect(st.body.account).not.toHaveProperty('reservedName');
    // 编辑时：传入的名称会被整理，缺省则保持不变。
    const ed = await call(s.base, 'PUT', '/api/world/character', { ...CHARACTER, name: '  Ana   Nova ' });
    expect(ed.body.name).toBe('Ana Nova');
    expect((await call(s.base, 'PUT', '/api/world/character', noName)).body.name).toBe('Ana Nova');
    await call(s.base, 'PUT', '/api/world/character', CHARACTER);
    expect((await call(s.base, 'GET', '/api/world/devices')).body.devices.map((d: { id: string }) => d.id)).toEqual(['dev_2']);

    // 批次放行：下一次读取（refresh）会改变状态和快照。
    w.accounts.get(EMAIL)!.access = 'approved';
    expect((await call(s.base, 'GET', '/api/world/status?refresh=1')).body.state).toBe('approved');
    // 角色创建后，Mundo 场景变为可用（本测试中没有 uplink，因此没有 `building`）。
    expect(snap()).toEqual({ enabled: true, configured: true, state: 'approved', scene: { available: true } });

    // 退出：在服务器上撤销并删除 world.json。
    const out = await call(s.base, 'POST', '/api/world/logout', {});
    expect(out.status).toBe(200);
    expect(out.body).toEqual({ available: true, configured: true, state: 'logged_out' });
    expect(existsSync(s.file)).toBe(false);
    expect(w.devices.size).toBe(0);
    expect(snap()).toEqual({ enabled: true, configured: true, state: 'logged_out' });

    // Bearer 只出现在账号路由中，绝不在 URL 中，token 也从未出现在本地这一侧。
    for (const r of w.requests) {
      const needs = r.path.startsWith('/v1/me') || r.path === '/v1/auth/logout';
      expect(!!r.authorization, `${r.method} ${r.path}`).toBe(needs);
      expect(r.path).not.toMatch(/[A-Za-z0-9_-]{40,}/);
    }
    for (const token of [first.token, second.token]) {
      for (const text of [...seen, ...snapshots, ...logs]) expect(text).not.toContain(token);
    }
  });

  it('conta antiga, sem reserva: criar o personagem exige o name (e ele vai no pedido)', async () => {
    const s = await start();
    await call(s.base, 'POST', '/api/world/register', REGISTER);
    await call(s.base, 'POST', '/api/world/verify', { email: EMAIL, code: FAKE_CODE });
    delete s.world!.accounts.get(EMAIL)!.reservedName;
    expect((await call(s.base, 'GET', '/api/world/status?refresh=1')).body.account).not.toHaveProperty('reservedName');
    const { name: _unused, ...noName } = CHARACTER;
    const missing = await call(s.base, 'PUT', '/api/world/character', noName);
    expect(`${missing.status} ${missing.body.error.code}`).toBe('422 name_invalid');
    expect(s.world!.requests.some((r) => r.path === '/v1/me/player')).toBe(false);
    const ch = await call(s.base, 'PUT', '/api/world/character', CHARACTER);
    expect(ch.status).toBe(200);
    expect(s.world!.requests.find((r) => r.path === '/v1/me/player')!.body).toMatchObject({ name: NAME });
  });

  it('401 do servidor do mundo (token revogado em outro lugar): apaga a sessão daqui', async () => {
    const s = await start();
    await call(s.base, 'POST', '/api/world/register', REGISTER);
    await call(s.base, 'POST', '/api/world/verify', { email: EMAIL, code: FAKE_CODE });
    s.world!.devices.clear();
    const r = await call(s.base, 'PUT', '/api/world/character', CHARACTER);
    expect(r.status).toBe(401);
    expect(r.body.error.code).toBe('unauthorized');
    expect(existsSync(s.file)).toBe(false);
    expect((await call(s.base, 'GET', '/api/world/status')).body).toEqual({ available: true, configured: true, state: 'logged_out', lastError: 'session_expired' });
    expect(s.hub.current().meta.world?.state).toBe('logged_out');
  });

  it('servidor do mundo fora do ar: status com o que se sabe e lastError; sair apaga daqui mesmo assim', async () => {
    const s = await start({ meTtlMs: 0 });
    await call(s.base, 'POST', '/api/world/register', REGISTER);
    await call(s.base, 'POST', '/api/world/verify', { email: EMAIL, code: FAKE_CODE });
    await call(s.base, 'PUT', '/api/world/character', CHARACTER);
    await s.world!.close();
    const st = await call(s.base, 'GET', '/api/world/status?refresh=1');
    expect(st.body).toMatchObject({ state: 'waiting', account: { access: 'waiting' }, player: { name: 'Ana Pixel' }, lastError: 'network' });
    const out = await call(s.base, 'POST', '/api/world/logout', {});
    expect(out.body).toEqual({ available: true, configured: true, state: 'logged_out', lastError: 'network' });
    expect(existsSync(s.file)).toBe(false);
  });

  it('login que pede ALTCHA: resolve e tenta de novo; e-mail não verificado volta como 403', async () => {
    const s = await start();
    await call(s.base, 'POST', '/api/world/register', REGISTER);
    const unverified = await call(s.base, 'POST', '/api/world/login', { email: EMAIL, password: PASSWORD });
    expect(unverified.status).toBe(403);
    expect(unverified.body.error.code).toBe('email_not_verified');
    s.world!.accounts.get(EMAIL)!.verified = true;
    s.world!.options.loginNeedsAltcha = true;
    const r = await call(s.base, 'POST', '/api/world/login', { email: EMAIL, password: PASSWORD });
    expect(r.status).toBe(200);
    const logins = s.world!.requests.filter((q) => q.path === '/v1/auth/login');
    expect(logins.map((q) => typeof q.body?.altcha)).toEqual(['undefined', 'undefined', 'string']);
  });

  it('reenviar código e esqueci a senha resolvem o ALTCHA; trocar a senha desta conta sai daqui', async () => {
    const s = await start();
    await call(s.base, 'POST', '/api/world/register', REGISTER);
    expect((await call(s.base, 'POST', '/api/world/resend', { email: EMAIL })).status).toBe(202);
    await call(s.base, 'POST', '/api/world/verify', { email: EMAIL, code: FAKE_CODE });
    expect((await call(s.base, 'POST', '/api/world/password/forgot', { email: EMAIL })).status).toBe(202);
    const reset = await call(s.base, 'POST', '/api/world/password/reset', { email: EMAIL, code: FAKE_CODE, password: 'outra senha bem comprida' });
    expect(reset.status).toBe(204);
    expect(reset.raw).toBe('');
    expect(existsSync(s.file)).toBe(false);
    expect((await call(s.base, 'GET', '/api/world/status')).body.state).toBe('logged_out');
  });

  it('revogar o próprio dispositivo sai daqui; revogar outro só atualiza a lista', async () => {
    const s = await start();
    await call(s.base, 'POST', '/api/world/register', REGISTER);
    await call(s.base, 'POST', '/api/world/verify', { email: EMAIL, code: FAKE_CODE });
    // 同一账号的另一台电脑。
    await new WorldClient({ baseUrl: s.world!.base, version: '1' }).login({ email: EMAIL, password: PASSWORD });
    const ids = (await call(s.base, 'GET', '/api/world/devices')).body.devices.map((d: { id: string }) => d.id);
    expect(ids).toEqual(['dev_1', 'dev_2']);
    expect((await call(s.base, 'POST', '/api/world/devices/dev_2/revoke', {})).status).toBe(204);
    expect((await call(s.base, 'GET', '/api/world/status')).body.devices.map((d: { id: string }) => d.id)).toEqual(['dev_1']);
    expect((await call(s.base, 'POST', '/api/world/devices/nao-existe/revoke', {})).body.error.code).toBe('not_found');
    expect((await call(s.base, 'POST', '/api/world/devices/dev_1/revoke', {})).status).toBe(204);
    expect(existsSync(s.file)).toBe(false);
    expect((await call(s.base, 'GET', '/api/world/status')).body.state).toBe('logged_out');
  });

  it('duas abas entrando ao mesmo tempo: uma operação por vez (o segundo login revoga o primeiro)', async () => {
    const s = await start();
    await call(s.base, 'POST', '/api/world/register', REGISTER);
    await call(s.base, 'POST', '/api/world/verify', { email: EMAIL, code: FAKE_CODE });
    s.world!.options.delayMs = 20;
    const [a, b] = await Promise.all([
      call(s.base, 'POST', '/api/world/login', { email: EMAIL, password: PASSWORD }),
      call(s.base, 'POST', '/api/world/login', { email: EMAIL, password: PASSWORD }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    // 只有最后一次登录的设备仍然有效。
    expect(s.world!.devices.size).toBe(1);
    expect([...s.world!.devices.keys()][0]).toBe(s.store.get()?.token);
  });

  it('reinício do OfficeCrew: a sessão volta do world.json', async () => {
    const s = await start();
    await call(s.base, 'POST', '/api/world/register', REGISTER);
    await call(s.base, 'POST', '/api/world/verify', { email: EMAIL, code: FAKE_CODE });
    const again = new WorldSettingsStore(s.file);
    expect(again.load()).toMatchObject({ deviceId: 'dev_1', email: EMAIL, access: 'waiting' });
  });
});

async function waitFor(cond: () => boolean, what: string, ms = 3_000): Promise<void> {
  const until = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > until) throw new Error(`esperando: ${what}`);
    await new Promise((ok) => setTimeout(ok, 5));
  }
}

describe('o prédio no mundo (uplink) pelas rotas', () => {
  it('aprovado com personagem: o prédio sobe; status, snapshot, última remessa, tema, pausa e retomada', async () => {
    seen.length = 0;
    const s = await start({ uplink: true });
    const w = s.world!;
    s.office.addMain({ id: '.claude:4242', account: '.claude', sessionId: 'sess-x', cwd: '/Users/ana/projeto-secreto', role: 'Agente principal', startedAt: Date.now(), status: 'working' });
    await call(s.base, 'POST', '/api/world/register', REGISTER);
    await call(s.base, 'POST', '/api/world/verify', { email: EMAIL, code: FAKE_CODE });
    // 在等候名单中，无论有无角色：不涉及建筑。
    await call(s.base, 'PUT', '/api/world/character', CHARACTER);
    expect((await call(s.base, 'GET', '/api/world/status')).body.building).toBeUndefined();
    expect(w.ws.connections).toHaveLength(0);

    // 已获批：建筑自动连接并发送数据包。
    w.accounts.get(EMAIL)!.access = 'approved';
    expect((await call(s.base, 'GET', '/api/world/status?refresh=1')).body.state).toBe('approved');
    await waitFor(() => w.ws.uplinks.length === 1 && !!s.uplink!.status().lastAck, 'primeira remessa');
    const st = (await call(s.base, 'GET', '/api/world/status')).body;
    expect(st.building).toEqual({ connected: true, paused: false, floors: 1, agents: 1, lastUplinkAt: expect.any(Number), lastAck: { ok: true } });
    expect(s.hub.current().meta.world?.building).toEqual({ connected: true, paused: false, floors: 1, agents: 1, lastUplinkAt: st.building.lastUplinkAt });

    // 查看已发送内容：与到达服务器的对象相同。
    const last = (await call(s.base, 'GET', '/api/world/last-uplink')).body;
    expect(last).toEqual({ at: st.building.lastUplinkAt, bytes: w.ws.uplinks[0].bytes, uplink: w.ws.uplinks[0].uplink, ack: { ok: true, at: expect.any(Number), bytes: w.ws.uplinks[0].bytes } });
    expect(JSON.stringify(last)).not.toMatch(/projeto-secreto|Users|\.claude|sess-x/);
    expect(statSync(s.lastFile).mode & 0o777).toBe(0o600);

    // 主题：写入并发送带新主题的数据包；不在允许列表中则返回 422。
    expect((await call(s.base, 'PUT', '/api/world/theme', { theme: 'christmas' })).body).toEqual({ theme: 'christmas' });
    await waitFor(() => w.ws.uplinks.some((u) => u.uplink.theme === 'christmas'), 'tema no pacote');
    expect((await call(s.base, 'GET', '/api/world/status')).body.theme).toBe('christmas');
    expect(JSON.parse(readFileSync(s.file, 'utf8')).theme).toBe('christmas');
    const bad = await call(s.base, 'PUT', '/api/world/theme', { theme: 'pascoa' });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('invalid');

    // 暂停：响应到达时连接已关闭；世界服务器已被通知。
    const paused = await call(s.base, 'POST', '/api/world/pause', {});
    expect(paused.status).toBe(200);
    expect(w.ws.open).toHaveLength(0);
    expect(paused.body.building).toMatchObject({ connected: false, paused: true });
    expect(JSON.parse(readFileSync(s.file, 'utf8')).paused).toBe(true);
    await waitFor(() => w.requests.some((r) => r.path === '/v1/me/building/pause'), 'pause no servidor');
    expect(s.hub.current().meta.world?.building).toMatchObject({ connected: false, paused: true });

    // 恢复：通知服务器并重连，发送完整数据包。
    const sent = w.ws.uplinks.length;
    const resumed = await call(s.base, 'POST', '/api/world/resume', {});
    expect(resumed.status).toBe(200);
    expect(resumed.body.building.paused).toBe(false);
    await waitFor(() => w.ws.uplinks.length === sent + 1, 'de volta');
    expect(w.requests.map((r) => r.path)).toContain('/v1/me/building/resume');
    expect(w.ws.connections).toHaveLength(2);

    // token 绝不会出现在本地这一侧。
    const token = s.store.get()!.token;
    for (const text of [...seen, JSON.stringify(s.hub.current()), readFileSync(s.lastFile, 'utf8')]) expect(text).not.toContain(token);

    // 退出：关闭建筑，最后一次发送记录消失。
    await call(s.base, 'POST', '/api/world/logout', {});
    await waitFor(() => w.ws.open.length === 0, 'fechou');
    expect((await call(s.base, 'GET', '/api/world/last-uplink')).body).toEqual({});
    expect(existsSync(s.lastFile)).toBe(false);
    // 已选定的主题保留。
    expect(JSON.parse(readFileSync(s.file, 'utf8'))).toEqual({ theme: 'christmas' });
  });

  it('pausar e retomar em seguida: o servidor do mundo recebe na ordem, e o prédio fica aceso', async () => {
    const s = await start({ uplink: true });
    const w = s.world!;
    s.office.addMain({ id: '.claude:7', account: '.claude', sessionId: 'sess-7', cwd: '/p/a', role: 'Agente principal', startedAt: Date.now(), status: 'working' });
    await call(s.base, 'POST', '/api/world/register', REGISTER);
    await call(s.base, 'POST', '/api/world/verify', { email: EMAIL, code: FAKE_CODE });
    await call(s.base, 'PUT', '/api/world/character', CHARACTER);
    w.accounts.get(EMAIL)!.access = 'approved';
    await call(s.base, 'GET', '/api/world/status?refresh=1');
    await waitFor(() => w.ws.uplinks.length === 1, 'primeira remessa');
    // 暂停的响应很慢：没有队列时，resume 会先到，建筑就会在那边保持暂停。
    w.options.pauseDelayMs = 80;
    await call(s.base, 'POST', '/api/world/pause', {});
    await call(s.base, 'POST', '/api/world/resume', {});
    await waitFor(() => w.ws.uplinks.length === 2, 'de volta');
    // 等待延迟的暂停在服务器侧结束。
    await new Promise((ok) => setTimeout(ok, 150));
    const order = w.requests.filter((r) => r.path.startsWith('/v1/me/building/')).map((r) => r.path);
    expect(order).toEqual(['/v1/me/building/pause', '/v1/me/building/resume']);
    expect(w.accounts.get(EMAIL)!.buildingPaused).toBe(false);
  });

  it('sair do mundo: fecha o prédio antes de responder, o servidor retira o prédio e nada reconecta; voltar ao mundo (join) volta', async () => {
    const s = await start({ uplink: true });
    const w = s.world!;
    s.office.addMain({ id: '.claude:8', account: '.claude', sessionId: 'sess-8', cwd: '/p/b', role: 'Agente principal', startedAt: Date.now(), status: 'working' });
    await call(s.base, 'POST', '/api/world/register', REGISTER);
    await call(s.base, 'POST', '/api/world/verify', { email: EMAIL, code: FAKE_CODE });
    await call(s.base, 'PUT', '/api/world/character', CHARACTER);
    w.accounts.get(EMAIL)!.access = 'approved';
    await call(s.base, 'GET', '/api/world/status?refresh=1');
    await waitFor(() => w.ws.uplinks.length === 1, 'primeira remessa');

    const left = await call(s.base, 'POST', '/api/world/leave', {});
    expect(left.status).toBe(200);
    // 响应到达时，连接已关闭，DELETE 也已发出。
    expect(w.ws.open).toHaveLength(0);
    expect(w.accounts.get(EMAIL)!.buildingLeft).toBe(1);
    const del = w.requests.find((r) => r.method === 'DELETE');
    expect(del).toMatchObject({ path: '/v1/me/building', body: undefined });
    expect(left.body.building).toMatchObject({ connected: false, paused: true, left: true });
    expect(s.hub.current().meta.world?.building).toMatchObject({ connected: false, paused: true, left: true });
    expect(JSON.parse(readFileSync(s.file, 'utf8'))).toMatchObject({ paused: true, left: true });
    // 账号和角色保留；建筑不会自行回来（时间远超重连等待）。
    await new Promise((ok) => setTimeout(ok, 200));
    expect(w.ws.connections).toHaveLength(1);
    const st = (await call(s.base, 'GET', '/api/world/status')).body;
    expect(st).toMatchObject({ state: 'approved', player: { name: 'Ana Pixel' }, building: { left: true } });

    // 回到世界：join 在重连前响应，之后的数据包被接受（一个新建筑）。
    const back = await call(s.base, 'POST', '/api/world/join', {});
    expect(back.status).toBe(200);
    expect(w.requests.filter((r) => r.path === '/v1/me/building/join')).toHaveLength(1);
    expect(w.accounts.get(EMAIL)!.left).toBe(false);
    expect(back.body.building).toMatchObject({ paused: false });
    expect(back.body.building.left).toBeUndefined();
    await waitFor(() => w.ws.uplinks.length === 2, 'de volta ao mundo');
    await waitFor(() => existsSync(s.lastFile) && JSON.parse(readFileSync(s.lastFile, 'utf8')).ack?.ok === true, 'pacote aceito');
    expect(JSON.parse(readFileSync(s.file, 'utf8')).left).toBeUndefined();
  });

  it('voltar ao mundo sem resposta boa: o erro volta e nada muda (continua fora do mundo, sem conexão)', async () => {
    const s = await start({ uplink: true });
    const w = s.world!;
    await call(s.base, 'POST', '/api/world/register', REGISTER);
    await call(s.base, 'POST', '/api/world/verify', { email: EMAIL, code: FAKE_CODE });
    await call(s.base, 'PUT', '/api/world/character', CHARACTER);
    w.accounts.get(EMAIL)!.access = 'approved';
    await call(s.base, 'GET', '/api/world/status?refresh=1');
    await waitFor(() => w.ws.uplinks.length === 1, 'primeira remessa');
    expect((await call(s.base, 'POST', '/api/world/leave', {})).status).toBe(200);
    w.options.buildingFailures = 1;
    const r = await call(s.base, 'POST', '/api/world/join', {});
    expect(r.status).toBe(503);
    expect(r.body.error.code).toBe('unavailable');
    expect(JSON.parse(readFileSync(s.file, 'utf8'))).toMatchObject({ paused: true, left: true });
    await new Promise((ok) => setTimeout(ok, 120));
    expect(w.ws.connections).toHaveLength(1);
    // 旧页面在已退出世界时调用 /resume 也会走 join。
    const old = await call(s.base, 'POST', '/api/world/resume', {});
    expect(old.status).toBe(200);
    expect(w.requests.filter((q) => q.path === '/v1/me/building/join')).toHaveLength(2);
    expect(w.requests.filter((q) => q.path === '/v1/me/building/resume')).toHaveLength(0);
    await waitFor(() => w.ws.uplinks.length === 2, 'de volta ao mundo');
  });

  it('voltar ao mundo sem ter saído (só pausado) é retomar: avisa o /resume, não o /join, e reconecta', async () => {
    const s = await start({ uplink: true });
    const w = s.world!;
    await call(s.base, 'POST', '/api/world/register', REGISTER);
    await call(s.base, 'POST', '/api/world/verify', { email: EMAIL, code: FAKE_CODE });
    await call(s.base, 'PUT', '/api/world/character', CHARACTER);
    w.accounts.get(EMAIL)!.access = 'approved';
    await call(s.base, 'GET', '/api/world/status?refresh=1');
    await waitFor(() => w.ws.uplinks.length === 1, 'primeira remessa');
    await call(s.base, 'POST', '/api/world/pause', {});
    expect(w.ws.open).toHaveLength(0);
    const r = await call(s.base, 'POST', '/api/world/join', {});
    expect(r.status).toBe(200);
    expect(r.body.building).toMatchObject({ paused: false });
    await waitFor(() => w.ws.uplinks.length === 2, 'de volta');
    await waitFor(() => w.accounts.get(EMAIL)!.buildingPaused === false, 'retomado no servidor');
    expect(w.requests.filter((q) => q.path === '/v1/me/building/join')).toHaveLength(0);
    expect(w.requests.filter((q) => q.path === '/v1/me/building/resume')).toHaveLength(1);
  });

  it('saiu do mundo em outro computador: o pacote recusado com left grava a saída e a pausa e a conexão não volta', async () => {
    const s = await start({ uplink: true });
    const w = s.world!;
    s.office.addMain({ id: '.claude:9', account: '.claude', sessionId: 'sess-9', cwd: '/p/c', role: 'Agente principal', startedAt: Date.now(), status: 'working' });
    await call(s.base, 'POST', '/api/world/register', REGISTER);
    await call(s.base, 'POST', '/api/world/verify', { email: EMAIL, code: FAKE_CODE });
    await call(s.base, 'PUT', '/api/world/character', CHARACTER);
    w.accounts.get(EMAIL)!.access = 'approved';
    await call(s.base, 'GET', '/api/world/status?refresh=1');
    await waitFor(() => w.ws.uplinks.length === 1, 'primeira remessa');
    // 另一台电脑退出了世界；办公室的下一次变化发出后被拒绝返回。
    w.accounts.get(EMAIL)!.left = true;
    s.office.addMain({ id: '.claude:10', account: '.claude', sessionId: 'sess-10', cwd: '/p/d', role: 'Agente principal', startedAt: Date.now(), status: 'working' });
    await waitFor(() => w.ws.uplinks.length === 2, 'segunda remessa');
    await waitFor(() => w.ws.open.length === 0, 'conexão fechada');
    expect(JSON.parse(readFileSync(s.file, 'utf8'))).toMatchObject({ paused: true, left: true });
    const st = (await call(s.base, 'GET', '/api/world/status')).body;
    expect(st.building).toMatchObject({ connected: false, paused: true, left: true, lastAck: { ok: false, error: 'left' } });
    expect(s.hub.current().meta.world?.building).toMatchObject({ left: true });
    await new Promise((ok) => setTimeout(ok, 150));
    expect(w.ws.connections).toHaveLength(1);
  });

  it('o /v1/me com left: true (saiu em outro computador) também deixa este fora do mundo', async () => {
    const s = await start({ uplink: true });
    const w = s.world!;
    await call(s.base, 'POST', '/api/world/register', REGISTER);
    await call(s.base, 'POST', '/api/world/verify', { email: EMAIL, code: FAKE_CODE });
    await call(s.base, 'PUT', '/api/world/character', CHARACTER);
    w.accounts.get(EMAIL)!.access = 'approved';
    w.accounts.get(EMAIL)!.left = true;
    const st = (await call(s.base, 'GET', '/api/world/status?refresh=1')).body;
    expect(st.building).toMatchObject({ paused: true, left: true });
    await waitFor(() => w.ws.open.length === 0, 'sem conexão');
    expect(JSON.parse(readFileSync(s.file, 'utf8'))).toMatchObject({ paused: true, left: true });
  });

  it('sair do mundo sem resposta boa do servidor: o erro volta, o prédio fica só pausado e a pausa é avisada', async () => {
    const s = await start({ uplink: true });
    const w = s.world!;
    await call(s.base, 'POST', '/api/world/register', REGISTER);
    await call(s.base, 'POST', '/api/world/verify', { email: EMAIL, code: FAKE_CODE });
    await call(s.base, 'PUT', '/api/world/character', CHARACTER);
    w.accounts.get(EMAIL)!.access = 'approved';
    await call(s.base, 'GET', '/api/world/status?refresh=1');
    await waitFor(() => w.ws.uplinks.length === 1, 'primeira remessa');
    w.options.buildingFailures = 1;
    const r = await call(s.base, 'POST', '/api/world/leave', {});
    expect(r.status).toBe(503);
    expect(r.body.error.code).toBe('unavailable');
    expect(w.ws.open).toHaveLength(0);
    const st = (await call(s.base, 'GET', '/api/world/status')).body;
    expect(st.building).toMatchObject({ connected: false, paused: true });
    expect(st.building.left).toBeUndefined();
    await waitFor(() => w.accounts.get(EMAIL)!.buildingPaused === true, 'pausa no servidor');
    expect(w.accounts.get(EMAIL)!.buildingLeft).toBeUndefined();
  });

  it('sem conta: tema grava, pausa e retomada pedem a conta, última remessa vazia', async () => {
    const s = await start({ uplink: true });
    expect((await call(s.base, 'PUT', '/api/world/theme', { theme: 'halloween' })).body).toEqual({ theme: 'halloween' });
    expect(JSON.parse(readFileSync(s.file, 'utf8'))).toEqual({ theme: 'halloween' });
    for (const path of ['/api/world/pause', '/api/world/resume', '/api/world/leave', '/api/world/join']) {
      const r = await call(s.base, 'POST', path, {});
      expect(r.status, path).toBe(401);
      expect(r.body.error.code).toBe('not_logged_in');
    }
    expect((await call(s.base, 'GET', '/api/world/last-uplink')).body).toEqual({});
    expect((await call(s.base, 'GET', '/api/world/status')).body).toEqual({ available: true, configured: true, state: 'logged_out', theme: 'halloween' });
  });

  it('aprovada sem personagem: sem building no status nem no snapshot', async () => {
    const s = await start({ uplink: true });
    await call(s.base, 'POST', '/api/world/register', REGISTER);
    await call(s.base, 'POST', '/api/world/verify', { email: EMAIL, code: FAKE_CODE });
    s.world!.accounts.get(EMAIL)!.access = 'approved';
    const st = (await call(s.base, 'GET', '/api/world/status?refresh=1')).body;
    expect(st.state).toBe('approved');
    expect(st.building).toBeUndefined();
    expect(s.hub.current().meta.world?.building).toBeUndefined();
    expect(s.world!.ws.connections).toHaveLength(0);
  });

  it('sem a trava do terminal: tema, pausa e retomada recusam; status e última remessa respondem', async () => {
    const s = await start({ uplink: true, terminal: false });
    for (const [method, path] of [['PUT', '/api/world/theme'], ['POST', '/api/world/pause'], ['POST', '/api/world/resume'], ['POST', '/api/world/leave'], ['POST', '/api/world/join']] as const) {
      const r = await call(s.base, method, path, method === 'PUT' ? { theme: 'none' } : {});
      expect(r.status, path).toBe(403);
      expect(r.body.error.code).toBe('terminal_off');
    }
    expect((await call(s.base, 'GET', '/api/world/last-uplink')).status).toBe(200);
    expect((await call(s.base, 'GET', '/api/world/status')).status).toBe(200);
  });
});

// ------------------------------------------------------------------------------------------------ Mundo 场景（第 3 阶段）

interface SseClient {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
  events(): Array<{ event: string; data: any }>;
  close(): void;
}

/** 打开 SSE 并累积收到的内容（用于测试：Node 中没有 EventSource）。 */
function openStream(base: string, headers: Record<string, string> = {}): Promise<SseClient> {
  return new Promise((ok, fail) => {
    const req = http.request(new URL('/api/world/stream', base), { method: 'GET', headers }, (res) => {
      const c: SseClient = {
        status: res.statusCode ?? 0,
        headers: res.headers,
        body: '',
        events: () =>
          c.body
            .split('\n\n')
            .filter((b) => b.startsWith('event: '))
            .map((b) => {
              const [ev, data] = b.split('\n');
              return { event: ev.slice(7), data: JSON.parse(data.slice(6)) };
            }),
        close: () => req.destroy(),
      };
      res.setEncoding('utf8');
      res.on('data', (d: string) => (c.body += d));
      res.on('error', () => undefined);
      ok(c);
    });
    req.on('error', fail);
    req.end();
  });
}

describe('a cena Mundo pelas rotas (stream e comandos)', () => {
  async function approved() {
    const s = await start({ uplink: true });
    const w = s.world!;
    await call(s.base, 'POST', '/api/world/register', REGISTER);
    await call(s.base, 'POST', '/api/world/verify', { email: EMAIL, code: FAKE_CODE });
    await call(s.base, 'PUT', '/api/world/character', CHARACTER);
    w.accounts.get(EMAIL)!.access = 'approved';
    await call(s.base, 'GET', '/api/world/status?refresh=1');
    await waitFor(() => s.uplink!.connected, 'conexão aceita');
    return { s, w, conn: () => w.ws.open[0]! };
  }

  it('o stream manda o snapshot, liga a cidade (view), repassa o que vem do mundo e, fechado, manda view.off', async () => {
    const { s, conn } = await approved();
    expect(conn().messages.filter((m) => m.t === 'view')).toHaveLength(0);
    const sse = await openStream(s.base);
    expect(sse.status).toBe(200);
    expect(sse.headers['content-type']).toBe('text/event-stream; charset=utf-8');
    await waitFor(() => sse.events().length >= 1, 'snapshot');
    const snap = sse.events()[0];
    expect(snap.event).toBe('world.snapshot');
    expect(snap.data).toMatchObject({ connected: true, viewing: true, district: 'centro', me: { id: 'acc_1', name: 'Ana Pixel' }, chunks: [], players: [] });
    expect(typeof snap.data.stream).toBe('string');
    await waitFor(() => conn().messages.some((m) => m.t === 'view'), 'view no servidor do mundo');

    conn().send({ t: 'pos', x: 21, y: 15 });
    conn().send({ t: 'area', chunk: 'centro:0,0', rev: 1, buildings: [] });
    conn().send({ t: 'player.join', player: { id: 'p_2', name: 'Zeca', look: 'm', parts: {}, traits: ['games', 'cafeina'], likesReceived: 0, pos: { x: 25, y: 15, dir: 'w', moving: true }, where: 'street' } });
    conn().send({ t: 'area.patch', chunk: 'centro:0,0', rev: 3, changes: [] });
    await waitFor(() => conn().messages.some((m) => m.t === 'resync'), 'resync do salto');
    expect(conn().messages.find((m) => m.t === 'resync')).toEqual({ t: 'resync', chunk: 'centro:0,0' });
    expect(sse.events().filter((e) => e.event === 'world').map((e) => e.data.t)).toEqual(['pos', 'area', 'player.join']);
    // stream 中没有任何建筑内容（也没有 token）。
    expect(sse.body).not.toContain(s.store.get()!.token);
    expect(sse.body).not.toContain('uplink');

    // 命令：每批只有最后一个 move 会发往世界服务器。
    const stream = snap.data.stream;
    const r = await call(s.base, 'POST', '/api/world/cmd', {
      stream,
      cmds: [
        { t: 'move', x: 22, y: 15, dir: 'e', moving: true },
        { t: 'move', x: 23, y: 15, dir: 'e', moving: true, extra: 'não sobe' },
        { t: 'profile', playerId: 'p_2' },
      ],
    });
    expect(r.status).toBe(202);
    expect(r.body).toEqual({ sent: 2 });
    await waitFor(() => conn().messages.some((m) => m.t === 'profile'), 'comandos no servidor do mundo');
    const city = conn().messages.filter((m) => m.t === 'move' || m.t === 'profile');
    expect(city).toEqual([{ t: 'move', x: 23, y: 15, dir: 'e', moving: true }, { t: 'profile', playerId: 'p_2' }]);
    // 不属于场景的内容永远不会通过。
    for (const bad of [{ t: 'hello', v: 1, token: 'x' }, { t: 'uplink', uplink: {} }]) {
      const b = await call(s.base, 'POST', '/api/world/cmd', { stream, cmds: [bad] });
      expect(b.status).toBe(400);
      expect(b.body.error.code).toBe('invalid');
    }
    expect((await call(s.base, 'POST', '/api/world/cmd', { stream: 'nenhum', cmds: [{ t: 'view' }] })).body.error.code).toBe('no_stream');

    sse.close();
    await waitFor(() => conn().messages.some((m) => m.t === 'view.off'), 'view.off');
    expect(s.viewer!.size).toBe(0);
  });

  it('pausado e fora do mundo dá para andar na cidade: a conexão fica (ou volta) só com a cena aberta e sem nenhum uplink', async () => {
    const { s, w, conn } = await approved();
    await waitFor(() => w.ws.uplinks.length >= 1, 'primeira remessa');
    const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
    /** 建筑暂停或已退出世界时场景仍可发送的内容。 */
    const SCENE_ONLY = new Set(['hello', 'view', 'view.off', 'move', 'profile', 'ping', 'pong']);
    const sse = await openStream(s.base);
    await waitFor(() => conn().messages.some((m) => m.t === 'view'), 'view');
    const first = conn();
    const stream = sse.events()[0].data.stream;

    // 场景打开时暂停：连接保持，新主题（会改变数据包）不会上传。
    expect((await call(s.base, 'POST', '/api/world/pause', {})).status).toBe(200);
    const sent = w.ws.uplinks.length;
    const fromPause = first.messages.length;
    expect((await call(s.base, 'PUT', '/api/world/theme', { theme: 'christmas' })).status).toBe(200);
    s.office.markDirty();
    await sleep(250);
    expect(first.open).toBe(true);
    expect(w.ws.uplinks).toHaveLength(sent);
    const move = await call(s.base, 'POST', '/api/world/cmd', { stream, cmds: [{ t: 'move', x: 22, y: 15, dir: 'e', moving: true }] });
    expect(move.status).toBe(202);
    await waitFor(() => first.messages.some((m) => m.t === 'move'), 'move pausado');
    // 卡片和标记：已暂停且熄灯（场景的连接不会点亮建筑）。
    expect((await call(s.base, 'GET', '/api/world/status')).body.building).toMatchObject({ connected: false, paused: true });
    expect(s.service!.meta().scene).toEqual({ available: true });

    // 场景关闭：发送 `view.off`，暂停状态的连接关闭。
    sse.close();
    await waitFor(() => first.messages.some((m) => m.t === 'view.off'), 'view.off');
    await waitFor(() => !first.open, 'conexão fechada');
    expect(first.messages.slice(fromPause).every((m) => SCENE_ONLY.has(m.t as string))).toBe(true);

    // 再次打开场景，仍处暂停：新连接带 `hello` 和 `view`，但不发任何数据包（welcome 时也不发）。
    const sse2 = await openStream(s.base);
    await waitFor(() => w.ws.open.length === 1 && w.ws.open[0] !== first && w.ws.open[0]!.messages.some((m) => m.t === 'view'), 'view na conexão nova');
    const second = w.ws.open[0]!;
    await sleep(250);
    expect(w.ws.uplinks).toHaveLength(sent);
    expect(second.messages.map((m) => m.t)).toEqual(['hello', 'view']);

    // 场景打开时恢复：完整数据包经同一连接发出，且已带上新主题。
    expect((await call(s.base, 'POST', '/api/world/resume', {})).status).toBe(200);
    await waitFor(() => w.ws.uplinks.length > sent, 'pacote depois de retomar');
    expect(w.ws.uplinks.at(-1)).toMatchObject({ conn: second.id, uplink: { theme: 'christmas' } });
    expect(second.open).toBe(true);

    // 场景打开时退出世界：连接保持但不发数据包；命令仍会发出。
    expect((await call(s.base, 'POST', '/api/world/leave', {})).status).toBe(200);
    const atLeave = w.ws.uplinks.length;
    const fromLeave = second.messages.length;
    expect((await call(s.base, 'PUT', '/api/world/theme', { theme: 'halloween' })).status).toBe(200);
    await sleep(250);
    expect(w.ws.uplinks).toHaveLength(atLeave);
    expect(second.open).toBe(true);
    expect((await call(s.base, 'GET', '/api/world/status')).body.building).toMatchObject({ connected: false, paused: true, left: true });
    const stream2 = sse2.events()[0].data.stream;
    expect((await call(s.base, 'POST', '/api/world/cmd', { stream: stream2, cmds: [{ t: 'profile', playerId: 'p_2' }] })).status).toBe(202);
    await waitFor(() => second.messages.some((m) => m.t === 'profile'), 'profile fora do mundo');
    sse2.close();
    await waitFor(() => !second.open, 'conexão fechada fora do mundo');
    expect(second.messages.slice(fromLeave).every((m) => SCENE_ONLY.has(m.t as string))).toBe(true);
    expect(w.ws.open).toHaveLength(0);
  });

  it('banida ou suspensa: o botão Mundo some (scene.available false) e a cidade não abre', async () => {
    const { s, conn } = await approved();
    expect(s.service!.meta().scene).toEqual({ available: true });
    conn().send({ t: 'goodbye', reason: 'suspended' });
    await waitFor(() => !s.uplink!.connected, 'conexão fechada');
    expect(s.service!.meta().scene).toEqual({ available: false });
    expect((await call(s.base, 'GET', '/api/world/status')).body.building).toMatchObject({ stopped: 'suspended' });
  });

  it('o stream só abre pela própria página: Origin de outro site ou Sec-Fetch-Site cross-site recebem 403', async () => {
    const { s, conn } = await approved();
    const refused: Array<Record<string, string>> = [{ Origin: 'http://evil.example' }, { 'Sec-Fetch-Site': 'cross-site' }, { 'Sec-Fetch-Site': 'same-site' }, { Origin: 'null' }];
    for (const headers of refused) {
      const r = await call(s.base, 'GET', '/api/world/stream', undefined, headers);
      expect(r.status, JSON.stringify(headers)).toBe(403);
      expect(r.body.error.code).toBe('local_only');
    }
    expect(conn().messages.some((m) => m.t === 'view')).toBe(false);
    // 页面自身（同源）可以打开。
    const port = new URL(s.base).port;
    const ok = await openStream(s.base, { Origin: `http://127.0.0.1:${port}`, 'Sec-Fetch-Site': 'same-origin' });
    expect(ok.status).toBe(200);
    ok.close();
  });

  it('no máximo 4 streams; o quinto recebe 429 too_many_streams', async () => {
    const { s } = await approved();
    const open: SseClient[] = [];
    for (let i = 0; i < 4; i++) open.push(await openStream(s.base));
    expect(open.map((o) => o.status)).toEqual([200, 200, 200, 200]);
    const fifth = await call(s.base, 'GET', '/api/world/stream');
    expect(fifth.status).toBe(429);
    expect(fifth.body.error.code).toBe('too_many_streams');
    open.forEach((o) => o.close());
  });

  it('travas: sem a trava do terminal, 403; sem URL, 409; sem conta, o stream abre sem conexão', async () => {
    const off = await start({ uplink: true, terminal: false });
    for (const [method, path] of [['GET', '/api/world/stream'], ['POST', '/api/world/cmd']] as const) {
      const r = await call(off.base, method, path, method === 'GET' ? undefined : { stream: 'x', cmds: [{ t: 'view' }] });
      expect(r.status, path).toBe(403);
      expect(r.body.error.code).toBe('terminal_off');
    }
    const noUrl = await start({ world: 'no-url' });
    for (const [method, path] of [['GET', '/api/world/stream'], ['POST', '/api/world/cmd']] as const) {
      const r = await call(noUrl.base, method, path, method === 'GET' ? undefined : { stream: 'x', cmds: [{ t: 'view' }] });
      expect(r.status, path).toBe(409);
      expect(r.body.error.code).toBe('not_configured');
    }
    const none = await start({ uplink: true });
    const sse = await openStream(none.base);
    await waitFor(() => sse.events().length >= 1, 'snapshot');
    expect(sse.events()[0].data).toMatchObject({ connected: false, viewing: false });
    expect(none.world!.ws.connections).toHaveLength(0);
    sse.close();
  });
});

describe('a conta e os dados (Fase 6)', () => {
  async function approved(opts: { building?: Record<string, unknown> } = {}) {
    const s = await start({ uplink: true });
    const w = s.world!;
    if (opts.building) w.ws.options.building = opts.building;
    s.office.addMain({ id: '.claude:6', account: '.claude', sessionId: 'sess-6', cwd: '/p/f6', role: 'Agente principal', startedAt: Date.now(), status: 'working' });
    await call(s.base, 'POST', '/api/world/register', REGISTER);
    await call(s.base, 'POST', '/api/world/verify', { email: EMAIL, code: FAKE_CODE });
    await call(s.base, 'PUT', '/api/world/character', CHARACTER);
    w.accounts.get(EMAIL)!.access = 'approved';
    await call(s.base, 'GET', '/api/world/status?refresh=1');
    await waitFor(() => w.ws.uplinks.length === 1 && existsSync(s.lastFile), 'primeira remessa');
    return { s, w };
  }

  it('excluir conta: código pedido, código errado não apaga, o certo fecha o prédio e apaga o world.json inteiro antes de responder', async () => {
    seen.length = 0;
    const { s, w } = await approved();
    // 已选定主题：退出账号会把它留在 world.json 中；删除账号会删除整个文件。
    await call(s.base, 'PUT', '/api/world/theme', { theme: 'halloween' });
    const token = s.store.get()!.token;

    const asked = await call(s.base, 'POST', '/api/world/delete-account', {});
    expect(asked.status).toBe(202);
    expect(asked.body).toEqual({});
    expect(w.requests.find((r) => r.path === '/v1/me/delete')).toMatchObject({ method: 'POST', authorization: `Bearer ${token}` });

    // 格式不符的本地拒绝；内容错误由对面拒绝：什么都不变。
    expect((await call(s.base, 'POST', '/api/world/delete-account/confirm', { code: '12' })).body.error.code).toBe('invalid_code');
    expect(w.requests.filter((r) => r.path === '/v1/me/delete/confirm')).toHaveLength(0);
    const wrong = await call(s.base, 'POST', '/api/world/delete-account/confirm', { code: '000000' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.code).toBe('invalid_code');
    expect(s.store.get()?.token).toBe(token);
    expect(w.ws.open).toHaveLength(1);

    const done = await call(s.base, 'POST', '/api/world/delete-account/confirm', { code: '123 456' });
    expect(done.status).toBe(200);
    expect(done.body).toEqual({ available: true, configured: true, state: 'logged_out', lastError: 'account_deleted' });
    expect(w.requests.filter((r) => r.path === '/v1/me/delete/confirm').map((r) => r.body)).toEqual([{ code: '000000' }, { code: FAKE_CODE }]);
    // 响应到达时：连接已关闭，world.json（连同主题）和最后一次发送记录都已消失。
    expect(w.ws.open).toHaveLength(0);
    expect(existsSync(s.file)).toBe(false);
    expect(existsSync(s.lastFile)).toBe(false);
    expect(s.store.get()).toBeUndefined();
    expect((await call(s.base, 'GET', '/api/world/last-uplink')).body).toEqual({});
    expect(s.hub.current().meta.world).toEqual({ enabled: true, configured: true, state: 'logged_out' });
    // 不会重连，状态继续说明原因。
    await new Promise((ok) => setTimeout(ok, 200));
    expect(w.ws.open).toHaveLength(0);
    expect((await call(s.base, 'GET', '/api/world/status')).body.lastError).toBe('account_deleted');
    // 没有账号时，账号路由要求先登录。
    expect((await call(s.base, 'POST', '/api/world/delete-account', {})).body.error.code).toBe('not_logged_in');
    for (const text of seen) expect(text).not.toContain(token);
  });

  it('goodbye deleted (conta excluída em outro computador): a sessão e o world.json somem daqui', async () => {
    const { s, w } = await approved();
    w.ws.open[0].goodbye('deleted');
    await waitFor(() => !s.store.get() && !existsSync(s.file), 'sessão apagada');
    await waitFor(() => !existsSync(s.lastFile), 'última remessa apagada');
    const st = (await call(s.base, 'GET', '/api/world/status')).body;
    expect(st).toEqual({ available: true, configured: true, state: 'logged_out', lastError: 'account_deleted' });
    await new Promise((ok) => setTimeout(ok, 150));
    expect(w.ws.connections).toHaveLength(1);
  });

  it('baixar meus dados: o JSON como anexo, uma vez por dia; só pela própria página; HEAD não gasta a cota', async () => {
    const { s, w } = await approved();
    const head = await call(s.base, 'HEAD', '/api/world/export');
    expect(head.status).toBe(200);
    const refused: Array<Record<string, string>> = [{ Origin: 'http://evil.example' }, { 'Sec-Fetch-Site': 'cross-site' }];
    for (const headers of refused) {
      const r = await call(s.base, 'GET', '/api/world/export', undefined, headers);
      expect(r.status, JSON.stringify(headers)).toBe(403);
      expect(r.body.error.code).toBe('local_only');
    }
    expect(w.requests.filter((r) => r.path === '/v1/me/export')).toHaveLength(0);

    const r = await call(s.base, 'GET', '/api/world/export', undefined, { 'Sec-Fetch-Site': 'same-origin' });
    expect(r.status).toBe(200);
    expect(r.headers['content-disposition']).toBe('attachment; filename="officecrew-world-dados.json"');
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.body).toMatchObject({ format: 'officecrew-world-export', version: 1, account: { email: EMAIL }, player: { name: 'Ana Pixel' }, likesGiven: [], blocks: [], reportsMade: [] });
    expect(w.requests.find((q) => q.path === '/v1/me/export')?.method).toBe('GET');
    // 同一天第二次：429，并带等待时间。
    const again = await call(s.base, 'GET', '/api/world/export');
    expect(again.status).toBe(429);
    expect(again.body.error).toEqual({ code: 'rate_limited', retryAfter: 86400 });
    expect(again.headers['retry-after']).toBe('86400');
  });

  it('baixar meus dados e excluir: sem conta 401, sem a trava do terminal 403, sem URL 409', async () => {
    const s = await start();
    expect((await call(s.base, 'GET', '/api/world/export')).body.error.code).toBe('not_logged_in');
    expect((await call(s.base, 'POST', '/api/world/delete-account/confirm', { code: FAKE_CODE })).body.error.code).toBe('not_logged_in');
    const off = await start({ terminal: false });
    for (const [m, p] of [['GET', '/api/world/export'], ['POST', '/api/world/delete-account'], ['POST', '/api/world/delete-account/confirm']]) {
      const r = await call(off.base, m, p, m === 'GET' ? undefined : { code: FAKE_CODE });
      expect(r.status, p).toBe(403);
      expect(r.body.error.code).toBe('terminal_off');
    }
    const noUrl = await start({ world: 'no-url' });
    expect((await call(noUrl.base, 'GET', '/api/world/export')).body.error.code).toBe('not_configured');
    expect(s.world!.requests).toEqual([]);
    expect(off.world!.requests).toEqual([]);
  });

  it('aviso de inatividade: vai no PUT da visibilidade só quando mandado; fora do formato, 422', async () => {
    const { s, w } = await approved();
    const vis = { mode: 'live', closed: false, hideCountry: false, tokensVisible: true, leaderboard: false, compactions: false };
    expect((await call(s.base, 'PUT', '/api/world/visibility', { ...vis, notifyInactivity: 'sim' })).body.error.code).toBe('invalid');
    expect((await call(s.base, 'PUT', '/api/world/visibility', vis)).status).toBe(200);
    expect('notifyInactivity' in (w.requests.at(-1)!.body ?? {})).toBe(false);
    const off = await call(s.base, 'PUT', '/api/world/visibility', { ...vis, notifyInactivity: false });
    expect(off.body).toEqual({ ...vis, notifyInactivity: false });
    expect(w.requests.at(-1)!.body).toEqual({ ...vis, notifyInactivity: false });
    expect((await call(s.base, 'GET', '/api/world/status?refresh=1')).body.player.visibility.notifyInactivity).toBe(false);
  });

  it('manutenção: o status diz (503 maintenance), o prédio tenta de novo com espera e volta quando acaba', async () => {
    const { s, w } = await approved();
    w.options.maintenance = true;
    w.ws.open[0].goodbye('deploy');
    const st = await call(s.base, 'GET', '/api/world/status?refresh=1');
    expect(st.body.lastError).toBe('maintenance');
    expect((await call(s.base, 'POST', '/api/world/delete-account', {})).body.error.code).toBe('maintenance');
    // 每次 hello 都被拒绝，等待递增（测试中为 20、40、60 毫秒）：尝试次数少，绝不连发。
    await new Promise((ok) => setTimeout(ok, 400));
    const tries = w.ws.connections.length;
    expect(tries).toBeGreaterThan(2);
    expect(tries).toBeLessThan(15);
    w.options.maintenance = false;
    await waitFor(() => s.uplink!.connected, 'de volta');
    await waitFor(() => w.ws.uplinks.length >= 2, 'pacote de novo');
    expect((await call(s.base, 'GET', '/api/world/status?refresh=1')).body.lastError).toBeUndefined();
  });

  it('não verificado e o id da conta: do welcome para o status (nunca no snapshot); a cidade atualiza o selo', async () => {
    const { s, w } = await approved({ building: { id: 'acc_1', floors: 1, agents: { total: 1, working: 1, waiting: 0, idle: 0 }, unverified: true } });
    const st = (await call(s.base, 'GET', '/api/world/status')).body;
    expect(st.account).toEqual({ emailMasked: 'a***@exemplo.com', access: 'approved', id: 'acc_1' });
    expect(st.building.unverified).toBe(true);
    expect(JSON.stringify(s.hub.current().meta.world)).not.toMatch(/unverified|acc_1/);
    // 审核移除了标记：城市 patch（完整建筑，带 lot 且没有该字段）会更新它。
    w.ws.open[0].send({ t: 'area.patch', chunk: 'centro:0,0', rev: 1, changes: [{ id: 'acc_1', lot: { district: 'centro', x: 0, y: 0 }, floors: 1 }] });
    await waitFor(() => !s.uplink!.status().unverified, 'selo tirado');
    w.ws.open[0].send({ t: 'area.patch', chunk: 'centro:0,0', rev: 2, changes: [{ id: 'acc_1', unverified: true }] });
    await waitFor(() => s.uplink!.status().unverified === true, 'selo de volta');
    // 来自其他建筑时，什么都不变。
    w.ws.open[0].send({ t: 'area', chunk: 'centro:0,0', rev: 3, buildings: [{ id: 'acc_9', unverified: false }] });
    await new Promise((ok) => setTimeout(ok, 50));
    expect(s.uplink!.status().unverified).toBe(true);
  });
});

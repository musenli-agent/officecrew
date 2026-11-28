// 用于“通过办公室回答”的测试服务器：Office + Hub + 真实路由（guard、app 和
// /api/permissions），位于 127.0.0.1 的空闲端口，且会话 "sess-1" 中有一个主 agent。
// 供路由测试和 hook 测试使用（mod/officecrew-permissoes/hooks/permission-hook.mjs 作为进程运行）。
// 使用 `codex` 时，还会有一个 Codex 主 agent（账号 ".codex"，thread CODEX_THREAD）以及实时的 Codex 来源
// （`codexLive`，一个假实现），供 Codex 的 hook（mod/officecrew-codex/hook.mjs）使用。
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { AccountsService } from '../accounts/service';
import { createApiHandler } from '../http/app';
import { createRequestGuard } from '../http/guard';
import { Hub } from '../http/sse';
import { NameStore } from '../model/names';
import { Office } from '../model/office';
import { createPermissionRoutes } from '../permissions/http';
import { PermissionRegistry, type RegistryOptions } from '../permissions/registry';
import type { CodexLive } from '../sources/codex/live';
import { tempDir } from './fixtures';

export const MAIN = 'acc:1';
export const SESSION = 'sess-1';
/** 测试服务器中 Codex agent 的（合成）thread。 */
export const CODEX_THREAD = '0199b0c0-1234-7abc-8def-0123456789ab';
export const CODEX_MAIN = `.codex:${CODEX_THREAD}`;

export interface PermissionServer {
  base: string;
  port: number;
  office: Office;
  registry?: PermissionRegistry;
  /** “打开”的本地页面（Hub.localSize 会报告的数量）。 */
  setViewers(n: number): void;
  close(): Promise<void>;
}

export async function servePermissions(
  opts: { enabled?: boolean; viewers?: number; demo?: boolean; registry?: Partial<RegistryOptions>; codex?: boolean; codexLive?: CodexLive } = {},
): Promise<PermissionServer> {
  const tmp = tempDir();
  const enabled = opts.enabled ?? true;
  let viewers = opts.viewers ?? 1;
  const late: { registry?: PermissionRegistry } = {};
  const office = new Office({
    names: new NameStore(null),
    version: 't',
    startedAt: Date.now(),
    accounts: () => [],
    sources: () => [],
    accountName: () => undefined,
    terminal: enabled,
    permissions: () => late.registry?.snapshot() ?? new Map(),
  });
  const hub = new Hub(office, { throttleMs: 10 });
  const registry = enabled
    ? new PermissionRegistry({
        office,
        viewers: () => viewers,
        demoDecide: (id, d) => office.decideDemoPermission(id, d),
        demoDetail: (id) => office.demoPermission(id),
        tickMs: 50,
        ...opts.registry,
      })
    : undefined;
  late.registry = registry;
  registry?.start();
  const accounts = new AccountsService({ dirs: [], home: tmp.dir, env: {}, onChange: () => {} });
  const api = createApiHandler({
    office,
    hub,
    accounts,
    sources: () => [],
    version: 't',
    inDocker: false,
    terminal: enabled,
    permissions: registry ? createPermissionRoutes(registry) : undefined,
    codexLive: opts.codexLive,
  });
  const guard = createRequestGuard({ allowedHosts: new Set(['officecrew.lan']) });
  const server = http.createServer((req, res) => {
    if (guard(req, res)) return;
    if (!api(req, res, new URL(req.url ?? '/', 'http://x'))) res.writeHead(404).end();
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as AddressInfo).port;
  office.addMain({ id: MAIN, account: 'acc', sessionId: SESSION, cwd: '/p/loja', role: 'Agente principal', startedAt: Date.now(), status: 'working' });
  if (opts.codex) {
    office.addMain({ id: CODEX_MAIN, provider: 'codex', account: '.codex', sessionId: CODEX_THREAD, cwd: '/p/loja', role: 'Agente principal', startedAt: Date.now(), status: 'working' });
  }
  if (opts.demo) office.setDemo(true);
  return {
    base: `http://127.0.0.1:${port}`,
    port,
    office,
    registry,
    setViewers: (n) => (viewers = n),
    close: () =>
      new Promise((ok) => {
        registry?.stop();
        hub.stop();
        server.closeAllConnections();
        server.close(() => {
          tmp.cleanup();
          ok();
        });
      }),
  };
}

/** 原始请求（可以更换 Host、Origin 和 Content-Type）。 */
export function request(
  base: string,
  path: string,
  opts: { method?: string; headers?: Record<string, string>; body?: unknown } = {},
): Promise<{ status: number; json: unknown; text: string }> {
  const u = new URL(base);
  const data = opts.body === undefined ? undefined : typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
  const headers: Record<string, string> = { ...(data !== undefined ? { 'Content-Type': 'application/json' } : {}), ...opts.headers };
  return new Promise((ok, fail) => {
    const req = http.request({ host: u.hostname, port: u.port, path, method: opts.method ?? 'GET', headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => (text += c));
      res.on('end', () => {
        let json: unknown;
        try {
          json = JSON.parse(text);
        } catch {
          json = undefined;
        }
        ok({ status: res.statusCode ?? 0, json, text });
      });
    });
    req.on('error', fail);
    if (data !== undefined) req.write(data);
    req.end();
  });
}

/** 用于测试会话的（合成）PermissionRequest hook JSON。 */
export function hookJson(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    session_id: SESSION,
    transcript_path: '/tmp/x/projects/-p-loja/sess-1.jsonl',
    cwd: '/p/loja',
    permission_mode: 'default',
    hook_event_name: 'PermissionRequest',
    tool_name: 'Bash',
    tool_input: { command: 'npm test', description: 'Rodar os testes' },
    permission_suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }], behavior: 'allow', destination: 'localSettings' }],
    ...over,
  };
}

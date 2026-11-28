#!/usr/bin/env node
// OfficeCrew 面向 OpenAI Codex 的 hook（CLI `codex` 和桌面应用，二者写入同一个 CODEX_HOME）：在办公室里
// 展示 Codex 会话在做什么，并让你通过办公室批准或拒绝审批请求
//（PermissionRequest）。`npm run codex:install` 会把它加到 <CODEX_HOME>/hooks.json 的每个事件列表“末尾”，
// 作为一组运行以下命令的 hook：
//
//   node "/caminho/do/officecrew/mod/officecrew-codex/hook.mjs"
//
// 该命令永远不带参数：Codex 会把每个 hook 的信任状态（你在 /hooks 中批准过）保存在一个包含命令的
// hash 中。端口和等待时间放在 ~/.officecrew/codex-hook.json（{port, permissionTimeoutS}，由
// 安装器写入）；OFFICECREW_PORT 作为兜底（hook 的环境来自启动 Codex daemon 的进程，因此在你的
// shell 中 export 的变量并不总能传到这里）。
//
// 本 hook：
// 1. 从 stdin 读取事件 JSON（session_id、hook_event_name、cwd、transcript_path...）；
// 2. 把事件（文本已截断）发到 POST http://127.0.0.1:<端口>/api/codex/events（超时很短），并带上
//    账户（CODEX_HOME 的 basename，与服务端的计算方式一致）和 CODEX_HOME 路径；
// 3. 仅在 PermissionRequest 时：在 POST /api/permissions 登记请求（provider "codex"），并在
//    GET /api/permissions/:id/wait 等待决定，直到文件中配置的等待时间（默认 25 秒，范围 5 到 120）。批准：输出
//    allow 决定；拒绝：deny 并附原因。其他任何情况（“在终端回答”、超时、OfficeCrew 未运行
//    或没有打开的页面）：不输出任何内容就退出，Codex 按常规审批继续。注意：Codex 只有在 hook 结束后才会在
//    终端显示审批（在此期间，终端显示 hook 的 statusMessage）。
//
// 规则：纯 Node（22+），只用 `node:*`，无依赖；绝不卡住或破坏会话：任何错误 = 以 0 退出且
// 无输出（绝不用 2，在 Codex 中那会拒绝请求）。绝不输出 updatedInput、updatedPermissions 或 interrupt
//（Codex 不接受它们：hook 会“失败”而不做决定）。在观察类事件中，不向 stdout 输出任何内容（在
// UserPromptSubmit 和 SessionStart 中，那会变成模型的上下文）。只与 127.0.0.1 通信。
// OFFICECREW_HOOK_DEBUG=1 会把发生的事写到 stderr。
import { readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_PORT = 4747;
/** 在办公室等待决定的默认时间（秒）。 */
export const DEFAULT_WAIT_S = 25;
export const MIN_WAIT_S = 5;
export const MAX_WAIT_S = 120;
/** 配置文件，位于 ~/.officecrew（由安装器写入）。 */
export const CONFIG_FILE = 'codex-hook.json';
/** 发给 OfficeCrew 的事件（PermissionRequest 也在其中，它在登记请求之前发出）。 */
export const OBSERVED = new Set(['SessionStart', 'SessionEnd', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop', 'SubagentStart', 'SubagentStop', 'PermissionRequest']);
/** 发送一个事件的超时：OfficeCrew 会立即应答（而且 hook 不能拖慢 Codex）。 */
const EVENT_TIMEOUT_MS = 1_500;
/** SessionEnd 在 Codex 中只有 1 秒（而且始终在前台运行）。 */
const SESSION_END_TIMEOUT_MS = 600;
/** 登记请求：如果 OfficeCrew 在这段时间内没有应答，说明它未运行（或卡住了）。 */
const REGISTER_TIMEOUT_MS = 2_000;
/** 每次 long-poll 的最长等待（服务端返回 "pending" 后，hook 再问一次）。 */
const POLL_S = 25;
const STDIN_TIMEOUT_MS = 5_000;
const MAX_STDIN = 8 * 1024 * 1024;
/** 发给 OfficeCrew 的事件和参数文本（服务端只显示预览）。 */
const MAX_STRING = 8_000;
/** 请求体（超过 256 KB 服务端会拒绝）。 */
const MAX_BODY = 200_000;

const debug = process.env.OFFICECREW_HOOK_DEBUG === '1' ? (msg) => process.stderr.write(`[officecrew-codex] ${msg}\n`) : () => {};

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const validPort = (p) => Number.isInteger(p) && p > 0 && p < 65_536;

/** 绝对路径，展开 `~`/`$HOME`，并去掉末尾斜杠（与服务端归一化账户目录的方式一致）。 */
function expandHome(p, home) {
  const abs = resolve(p.trim().replace(/^~(?=[\\/]|$)/, home).replace(/\$\{HOME\}|\$HOME\b/g, home));
  return abs.length > 1 ? abs.replace(/[\\/]+$/, '') : abs;
}

/**
 * 端口与等待时间：~/.officecrew/codex-hook.json（{port, permissionTimeoutS}）；文件中没有端口时用 OFFICECREW_PORT；
 * 否则用默认值。文件不存在或无法解析 = 默认值。
 */
export function readConfig(env = process.env) {
  const home = env.HOME || homedir();
  let file;
  try {
    file = JSON.parse(readFileSync(join(home, '.officecrew', CONFIG_FILE), 'utf8'));
  } catch {
    file = undefined;
  }
  const f = isObject(file) ? file : {};
  const filePort = Number(f.port);
  const envPort = Number.parseInt(env.OFFICECREW_PORT ?? '', 10);
  const wait = Number(f.permissionTimeoutS);
  return {
    port: validPort(filePort) ? filePort : validPort(envPort) ? envPort : DEFAULT_PORT,
    waitMs: (Number.isFinite(wait) && wait > 0 ? Math.min(MAX_WAIT_S, Math.max(MIN_WAIT_S, wait)) : DEFAULT_WAIT_S) * 1_000,
  };
}

/**
 * 会话的 CODEX_HOME：若环境变量存在就用它；否则用 transcript_path 中 sessions/AAAA/MM/DD/ 之上（或
 * archived_sessions/ 之上）的目录；再否则用 ~/.codex。
 */
export function codexHomeOf(env, input) {
  const home = env.HOME || homedir();
  const fromEnv = typeof env.CODEX_HOME === 'string' ? env.CODEX_HOME.trim() : '';
  if (fromEnv) return expandHome(fromEnv, home);
  const t = typeof input?.transcript_path === 'string' ? input.transcript_path : '';
  const m = /^(.+)[\\/]sessions[\\/]\d{4}[\\/]\d{2}[\\/]\d{2}[\\/][^\\/]+$/.exec(t) ?? /^(.+)[\\/]archived_sessions[\\/][^\\/]+$/.exec(t);
  if (m && isAbsolute(m[1])) return expandHome(m[1], home);
  return join(home, '.codex');
}

/** 账户 id = CODEX_HOME 的 basename（服务端就是这样给账户取 id 的；重名时它按路径区分）。 */
export function accountOf(codexHome) {
  return basename(codexHome) || codexHome;
}

/** 截断过长的文本（命令输出、巨大的 patch……）。 */
export function trimInput(v, max = MAX_STRING, depth = 0) {
  if (typeof v === 'string') return v.length > max ? v.slice(0, max) : v;
  if (depth > 8 || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.slice(0, 200).map((x) => trimInput(x, max, depth + 1));
  const out = {};
  for (const [k, x] of Object.entries(v)) out[k] = trimInput(x, max, depth + 1);
  return out;
}

/** 文本已截断后的值；如果放进请求体后仍然太大，就截得更短。 */
function fitted(v, size) {
  let out = v;
  for (const max of [MAX_STRING, 1_000, 200]) {
    out = trimInput(v, max);
    if (size(out) <= MAX_BODY) break;
  }
  return out;
}

/** POST /api/codex/events 的请求体：hook 的整个 stdin，文本已截断。 */
export function eventBody(input, account, codexHome) {
  const body = { account, codexHome, event: input };
  body.event = fitted(input, (event) => JSON.stringify({ ...body, event }).length);
  return body;
}

/** POST /api/permissions 的请求体：只包含 OfficeCrew 用到的内容（不带 transcript_path）。 */
export function permissionBody(input, account, codexHome, timeoutMs) {
  const body = { provider: 'codex', account, codexHome, session_id: input.session_id, tool_name: input.tool_name, tool_input: {}, timeout_ms: timeoutMs };
  for (const k of ['agent_id', 'agent_type', 'cwd', 'turn_id']) if (typeof input[k] === 'string') body[k] = input[k];
  body.tool_input = fitted(isObject(input.tool_input) ? input.tool_input : {}, (toolInput) => JSON.stringify({ ...body, tool_input: toolInput }).length);
  return body;
}

/** 针对 OfficeCrew 的决定生成 hook 输出（undefined = 不做决定就退出）。只有 allow 和 deny（+ message）。 */
export function decisionOutput(result) {
  if (!result || result.status !== 'decided') return undefined;
  if (result.behavior === 'allow') return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } };
  if (result.behavior === 'deny') {
    const reason = typeof result.message === 'string' && result.message.trim() ? result.message.trim().slice(0, 1_000) : '';
    const message = reason ? `Recusado pelo usuário no OfficeCrew: ${reason}` : 'Recusado pelo usuário no OfficeCrew.';
    return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message } } };
  }
  return undefined;
}

function readStdin() {
  return new Promise((ok) => {
    const chunks = [];
    let size = 0;
    const finish = (text) => {
      clearTimeout(timer);
      ok(text);
    };
    const timer = setTimeout(() => finish(undefined), STDIN_TIMEOUT_MS);
    process.stdin.on('data', (c) => {
      size += c.length;
      if (size > MAX_STDIN) return finish(undefined);
      chunks.push(c);
    });
    process.stdin.on('end', () => finish(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', () => finish(undefined));
  });
}

/** 请求本地 OfficeCrew；null = 未运行、超时或应答无法解析。 */
async function call(base, method, path, body, timeoutMs) {
  try {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let json;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    return { status: res.status, json };
  } catch (err) {
    debug(`${method} ${path}: ${err?.name ?? 'erro'} ${err?.message ?? ''}`);
    return null;
  }
}

/** 发送事件，并在 PermissionRequest 时决定该请求（或不决定）。返回要输出的内容，或 undefined。从不抛出。 */
export async function run(env = process.env, stdinText) {
  const startedAt = Date.now();
  try {
    const raw = stdinText ?? (await readStdin());
    if (!raw) return undefined;
    let input;
    try {
      input = JSON.parse(raw);
    } catch {
      return undefined;
    }
    if (!isObject(input) || typeof input.hook_event_name !== 'string' || typeof input.session_id !== 'string' || !input.session_id) return undefined;
    const event = input.hook_event_name;
    if (!OBSERVED.has(event)) return undefined;

    const cfg = readConfig(env);
    const codexHome = codexHomeOf(env, input);
    const account = accountOf(codexHome);
    const base = `http://127.0.0.1:${cfg.port}`;
    const sent = await call(base, 'POST', '/api/codex/events', eventBody(input, account, codexHome), event === 'SessionEnd' ? SESSION_END_TIMEOUT_MS : EVENT_TIMEOUT_MS);
    debug(`${event}: ${sent ? `${sent.status} ${JSON.stringify(sent.json ?? null)}` : 'OfficeCrew fora do ar'}`);
    if (event !== 'PermissionRequest' || typeof input.tool_name !== 'string' || !input.tool_name) return undefined;
    // 连事件都得不到应答：OfficeCrew 未运行（或卡住）；审批继续在终端进行。
    if (!sent) return undefined;

    // 等待时间从 hook 开始时算起（Codex 只在 hook 结束时才在终端显示审批）。
    const deadline = startedAt + cfg.waitMs;
    const reg = await call(base, 'POST', '/api/permissions', permissionBody(input, account, codexHome, Math.max(0, deadline - Date.now())), REGISTER_TIMEOUT_MS);
    if (!reg || reg.status !== 201 || typeof reg.json?.id !== 'string') {
      debug(`sem desvio (${reg ? `${reg.status} ${JSON.stringify(reg.json ?? null)}` : 'OfficeCrew fora do ar'})`);
      return undefined;
    }
    const id = encodeURIComponent(reg.json.id);
    for (;;) {
      const left = deadline - Date.now();
      if (left <= 0) {
        debug('tempo esgotado: vale o terminal');
        return undefined;
      }
      const waitS = Math.max(0.05, Math.min(POLL_S, left / 1_000));
      const r = await call(base, 'GET', `/api/permissions/${id}/wait?timeout=${waitS}`, undefined, waitS * 1_000 + 5_000);
      if (!r || r.status !== 200) return undefined;
      if (r.json?.status === 'pending') continue;
      debug(`resposta: ${JSON.stringify(r.json)}`);
      return decisionOutput(r.json);
    }
  } catch (err) {
    debug(`erro: ${err?.message ?? err}`);
    return undefined;
  }
}

export async function main() {
  const { waitMs } = readConfig();
  // 安全网：除了等待时间之外，没有任何东西能让进程继续存活（Codex 也有 hook 超时）。
  setTimeout(() => process.exit(0), waitMs + 15_000).unref();
  const out = await run();
  // 不要在 fetch 之后立刻调用 process.exit()：在 Windows 上（Node 23 到 24.19），当 V8 仍在后台编译
  // fetch 的 parser 时，这会让进程以 0xC0000409 崩溃（nodejs/node#56645）。事件循环清空后进程会自行退出，
  // 这也会等待把决定写入管道；如果还有东西撑着事件循环，process.exit
  // 会在 1 秒后执行。
  const finish = () => setTimeout(() => process.exit(0), 1_000).unref();
  if (out) process.stdout.write(`${JSON.stringify(out)}\n`, finish);
  else finish();
}

function isMain() {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) main().catch(() => process.exit(0));

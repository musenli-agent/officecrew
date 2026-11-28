#!/usr/bin/env node
// OfficeCrew 的 PermissionRequest hook：让你通过办公室批准或拒绝 Claude Code 的权限请求
//（"Do you want to…"），并回答 AskUserQuestion 的提问。它通过以下方式之一接入会话
//（本文件是两者的唯一来源）：
//
// - 本仓库 marketplace 中的 `officecrew-permissoes` 插件（Claude Code 2.1.287+）：旁边的 hooks.json
//   运行 `node "${CLAUDE_PLUGIN_ROOT}/hooks/permission-hook.mjs"`，端口来自 OFFICECREW_PORT。
//   Claude Code 只把插件的文件夹复制到插件缓存：因此这里不能有 `node:*` 之外的 import；
// - `npm run hooks:install`（早期版本），它会写入每个 <账户>/settings.json：
//
//   node /caminho/do/officecrew/mod/officecrew-permissoes/hooks/permission-hook.mjs [--port 4747] [--timeout 300]
//
// Claude Code 在终端显示对话框，同时运行这个 hook（以先回答的为准）；在后台子代理中，
// 对话框只有在 hook 结束后才会出现。本 hook 会：
// 1. 从 stdin 读取请求 JSON（session_id、tool_name、tool_input、permission_suggestions...）；
// 2. 发给 POST http://127.0.0.1:<端口>/api/permissions。如果 OfficeCrew 没有应答、拒绝了
//   （功能关闭），或表示没有打开的页面、不认识该会话，就立刻退出，不做决定：终端照常继续；
// 3. 否则在 GET /api/permissions/:id/wait 上等待决定（每次应答最长 25 秒，循环进行）直到
//   超时（默认 5 分钟：--timeout <秒> 或 OFFICECREW_PERMISSION_TIMEOUT）；
// 4. 批准/拒绝：输出决定（hookSpecificOutput.decision）。问题已回答：用“原始”输入加上
//   `answers` 来批准该调用（{问题原文: 选中的选项标签}，这是 hooks 文档规定回答
//   AskUserQuestion 的方式）；页面按位置选择，文本来自 stdin。“在终端回答”、超时或任何错误：
//   不输出任何内容就退出，以你在终端里的回答为准。
//
// 规则：纯 Node（22+），无依赖；绝不卡住或破坏会话（任何错误 = 不做决定就退出）。
// 只与 127.0.0.1 通信。OFFICECREW_HOOK_DEBUG=1 会把发生的事写到 stderr。
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const DEFAULT_PORT = 4747;
export const DEFAULT_TIMEOUT_S = 300;
const MIN_TIMEOUT_S = 5;
const MAX_TIMEOUT_S = 86_400;
/** 每次 long-poll 的最长等待（服务端返回 "pending" 后，hook 再问一次）。 */
const WAIT_S = 25;
/** 登记请求：如果 OfficeCrew 在这段时间内没有应答，说明它未运行（或卡住了）。 */
const REGISTER_TIMEOUT_MS = 2_000;
const STDIN_TIMEOUT_MS = 5_000;
const MAX_STDIN = 8 * 1024 * 1024;
/** 发给 OfficeCrew 的参数文本（服务端只显示预览）。 */
const MAX_STRING = 8_000;
/** 请求体（超过 256 KB 服务端会拒绝）。 */
const MAX_BODY = 200_000;
/** 用于向用户提问的工具：答案是选项（`answer` 决定），而不是批准/拒绝。 */
const ASK_TOOL = 'AskUserQuestion';

const debug = process.env.OFFICECREW_HOOK_DEBUG === '1' ? (msg) => process.stderr.write(`[officecrew-hook] ${msg}\n`) : () => {};

/** 端口与超时：参数（--port、--timeout）或环境变量（OFFICECREW_PORT、OFFICECREW_PERMISSION_TIMEOUT）。 */
export function parseOptions(argv, env = process.env) {
  const arg = (name) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const port = Number.parseInt(arg('port') ?? env.OFFICECREW_PORT ?? '', 10);
  const timeout = Number(arg('timeout') ?? env.OFFICECREW_PERMISSION_TIMEOUT ?? '');
  return {
    port: Number.isInteger(port) && port > 0 && port < 65_536 ? port : DEFAULT_PORT,
    timeoutMs: (Number.isFinite(timeout) && timeout > 0 ? Math.min(MAX_TIMEOUT_S, Math.max(MIN_TIMEOUT_S, timeout)) : DEFAULT_TIMEOUT_S) * 1_000,
  };
}

/** 截断过长的参数文本（例如一个巨大的 Write 内容）。 */
export function trimInput(v, max = MAX_STRING, depth = 0) {
  if (typeof v === 'string') return v.length > max ? v.slice(0, max) : v;
  if (depth > 8 || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.slice(0, 200).map((x) => trimInput(x, max, depth + 1));
  const out = {};
  for (const [k, x] of Object.entries(v)) out[k] = trimInput(x, max, depth + 1);
  return out;
}

/**
 * 发给 OfficeCrew 的请求体：只包含它用到的内容（不带 transcript_path，也不带 stdin 的其余部分）。如果仍然
 * 太大（一次有很多编辑），就把文本截得更短。
 */
export function requestBody(input, timeoutMs) {
  const body = { session_id: input.session_id, tool_name: input.tool_name, tool_input: {}, timeout_ms: timeoutMs };
  for (const k of ['agent_id', 'agent_type', 'cwd']) if (typeof input[k] === 'string') body[k] = input[k];
  if (Array.isArray(input.permission_suggestions)) body.permission_suggestions = input.permission_suggestions;
  for (const max of [MAX_STRING, 1_000, 200]) {
    body.tool_input = trimInput(input.tool_input ?? {}, max);
    if (JSON.stringify(body).length <= MAX_BODY) break;
  }
  return body;
}

/** 非空文本（应答使用 stdin 中的原文，不做裁剪）。 */
const text = (v) => typeof v === 'string' && v.trim() !== '';

/**
 * 由 OfficeCrew 传来的按位置作答，拼出 AskUserQuestion 的 `answers`（{问题的“原始”文本: 所选选项的“原始”标签，
 * 按其顺序，自由文本放在最后，一起用 ", " 连接}）。
 * undefined = 无法回答（不做决定就退出，以终端为准）：输入没有 `questions`、问题
 * 没有答案或被回答两次、位置无效、非 multiSelect 却选了多个、问题
 * 文本重复。
 */
export function answersFor(answers, toolInput) {
  const questions = Array.isArray(toolInput?.questions) ? toolInput.questions : undefined;
  if (!questions || !Array.isArray(answers) || !answers.length) return undefined;
  const out = {};
  const done = new Set();
  for (const a of answers) {
    const q = a && Number.isInteger(a.question) ? questions[a.question] : undefined;
    if (!q || typeof q !== 'object' || !text(q.question) || done.has(a.question) || Object.hasOwn(out, q.question)) return undefined;
    done.add(a.question);
    const options = Array.isArray(q.options) ? q.options : [];
    const parts = [];
    for (const i of Array.isArray(a.options) ? a.options : []) {
      const label = Number.isInteger(i) && i >= 0 ? options[i]?.label : undefined;
      if (!text(label)) return undefined;
      parts.push(label);
    }
    if (text(a.other)) parts.push(a.other.trim());
    if (!parts.length || (q.multiSelect !== true && parts.length > 1)) return undefined;
    out[q.question] = parts.join(', ');
  }
  // 每个真实问题都必须有答案（无效的问题 OfficeCrew 根本没显示）。
  if (questions.some((q, i) => q && typeof q === 'object' && text(q.question) && !done.has(i))) return undefined;
  return out;
}

/**
 * 针对 OfficeCrew 的决定生成 hook 输出（undefined = 不做决定就退出）。页面上选择的“始终允许”规则
 * 只以“位置”返回：它会套用到 Claude Code 传来的原始建议上。
 * 提问（AskUserQuestion）：只有 `answer` 才算批准（没有 `answers` 就该调用无法回答）；拒绝也有效。
 */
export function decisionOutput(result, input) {
  if (!result || result.status !== 'decided') return undefined;
  const ask = input?.tool_name === ASK_TOOL;
  if (result.behavior === 'answer') {
    const answers = ask ? answersFor(result.answers, input.tool_input) : undefined;
    if (!answers) return undefined;
    const decision = { behavior: 'allow', updatedInput: { ...input.tool_input, answers } };
    return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } };
  }
  if (result.behavior === 'allow') {
    if (ask) return undefined;
    const decision = { behavior: 'allow' };
    const list = Array.isArray(input?.permission_suggestions) ? input.permission_suggestions : [];
    const chosen = Number.isInteger(result.suggestion) ? list[result.suggestion] : undefined;
    if (chosen && typeof chosen === 'object') decision.updatedPermissions = [chosen];
    return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } };
  }
  if (result.behavior === 'deny') {
    const reason = typeof result.message === 'string' && result.message.trim() ? result.message.trim().slice(0, 1_000) : '';
    const decision = { behavior: 'deny', message: reason ? `Recusado pelo usuário no OfficeCrew: ${reason}` : 'Recusado pelo usuário no OfficeCrew.' };
    if (result.interrupt === true) decision.interrupt = true;
    return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } };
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

/** 决定该请求（或不决定）。返回要输出的内容，或 undefined。从不抛出。 */
export async function run(argv = process.argv.slice(2), env = process.env, stdinText) {
  try {
    const opts = parseOptions(argv, env);
    const raw = stdinText ?? (await readStdin());
    if (!raw) return undefined;
    let input;
    try {
      input = JSON.parse(raw);
    } catch {
      return undefined;
    }
    if (!input || typeof input !== 'object' || typeof input.session_id !== 'string' || typeof input.tool_name !== 'string') return undefined;
    if (input.hook_event_name !== undefined && input.hook_event_name !== 'PermissionRequest') return undefined;

    const base = `http://127.0.0.1:${opts.port}`;
    const deadline = Date.now() + opts.timeoutMs;
    const reg = await call(base, 'POST', '/api/permissions', requestBody(input, opts.timeoutMs), REGISTER_TIMEOUT_MS);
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
      const waitS = Math.max(0.05, Math.min(WAIT_S, left / 1_000));
      const r = await call(base, 'GET', `/api/permissions/${id}/wait?timeout=${waitS}`, undefined, waitS * 1_000 + 5_000);
      if (!r || r.status !== 200) return undefined;
      const status = r.json?.status;
      if (status === 'pending') continue;
      debug(`resposta: ${JSON.stringify(r.json)}`);
      return decisionOutput(r.json, input);
    }
  } catch (err) {
    debug(`erro: ${err?.message ?? err}`);
    return undefined;
  }
}

/** 入口（导出给旧路径的入口脚本 scripts/permission-hook.mjs 使用）。 */
export async function main() {
  const { timeoutMs } = parseOptions(process.argv.slice(2));
  // 安全网：除了超时之外，没有任何东西能让进程继续存活。
  setTimeout(() => process.exit(0), timeoutMs + 15_000).unref();
  const out = await run();
  // 不要在 fetch 之后立刻调用 process.exit()：在 Windows 上（Node 23 到 24.19），当 V8 仍在后台编译
  // fetch 的 parser 时，这会让进程以 0xC0000409 崩溃（libuv 的 assert，
  // nodejs/node#56645）。事件循环清空后进程会自行退出，这也会等待把决定写入管道
  //（在 macOS 上是异步的）；如果还有东西撑着事件循环，process.exit 会在 1 秒后执行。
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

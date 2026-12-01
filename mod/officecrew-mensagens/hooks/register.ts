// 通过办公室发消息（Claude Code 2.1.287+）：把你在 OfficeCrew 中输入的内容（代理面板中或按 T 键
// 打开的终端中）送到会话，就像你亲自在终端里输入的一样。
//
// 它做什么，以及 `claude plugin validate` 精确列出模块调用了什么（输出见 mod/README.md）：
//
// 1. 每 2 秒一次，只在会话会绘制界面处（`$.session.surfaces()` 为空 = `claude -p`/SDK：什么都不做）或者
//    在桌面应用的会话中（CLAUDE_CODE_ENTRYPOINT=claude-desktop：底层是 SDK，屏幕外没有界面），向
//    本地 OfficeCrew 询问是否有发给它的消息：POST http://127.0.0.1:<OFFICECREW_PORT 或 8181>/api/mod/inbox，带上
//    {session, account}。这次询问同时标记会话在线：正是它在办公室里点亮该代理的
//    消息框。未运行，或返回任何不是 2xx 的应答（403 = OfficeCrew 中消息已关闭；
//    404 = 没有该路由的版本）时，改为每 30 秒询问一次，直到它恢复。
// 2. 每条消息按顺序通过 `$.prompt.submit({ text, asUser: true })` 送到会话：模型把它当作
//    你的输入来读，不带 "The officecrew-mensagens plugin sent a message"（会话记录仍会标明插件）。文本
//    完全按收到的内容送出。`{drop}`（某个 hook 拒绝）或异常 = 失败，并带上原因。
//    当会话正处于某个回合中时，Claude Code 会保存该提示直到它空闲，调用可能很久才
//    返回：每条消息的等待最多 2 秒。超过之后，消息已在会话的队列里并算作
//    已投递，同一轮的后续消息按顺序紧随其后，不再等待。这样一轮从来不会
//    超过几秒钟：在线状态（服务端 10 秒）和确认（30 秒）不会因为会话
//    忙碌而超时。代价是：这 2 秒之后才拒绝消息的 hook 不会传到办公室。
// 3. 只用一次 POST /api/mod/inbox/ack，带上 {session, results: [{id, ok, error?}]}。没有消息就不 ack。
//
// 为什么要把插件与 mod `officecrew` 分开：那个只观察（套餐用量、提示符下方提醒、
// /officecrew），从不改变会话的行为。这个会行动：以你的名义向会话输入。分开之后，可以不要
// 它（npm run mod:install -- --sem-mensagens），而且每个的静态分析都保持简短。
//
// 规则：任何 hook 都不抛出异常（抛异常的 hook 会被跳过，但它留下的半成品会保留）：每个步骤都有自己的
// try/catch，失败 = 静默。一次只跑一轮（OfficeCrew 慢时不会堆积询问）。不用 $.process、
// $.model、$.fs，不读取对话，也不做工具决策；网络只连 127.0.0.1。状态保存在模块的
// 变量里：一次热重载会从头开始（取出但未确认的消息会在 30 秒后由服务端判为失败）。
// Claude Code 可能从它自己的副本加载插件：因此路径辅助函数是
// mod/officecrew/hooks/register.ts 中那些的副本，而不是 import。
//
// Claude Code 的静态分析：每个调用都完整写出（$.noun.方法），事件名
// 始终是字符串字面量，并且 `$` 只会传给本文件顶部声明的函数。
import type { EngineInterface, HttpResponse, Register } from 'claude-code'

/** OfficeCrew 的默认端口（与服务端、mod 和 docker-compose 一致）。 */
export const DEFAULT_PORT = 8181
/** 向 OfficeCrew 询问的间隔；它未运行时退避到第二个值，直到它恢复。 */
export const POLL_MS = 2_000
export const OFFLINE_POLL_MS = 30_000
/** 等待本地 OfficeCrew 应答的时间（`$.http.fetch` 不接受 AbortSignal：用计时器与它竞速）。 */
export const FETCH_TIMEOUT_MS = 2_000
/** 等待 `$.prompt.submit` 返回多久之后，就把消息视为已在会话队列中。 */
export const SUBMIT_WAIT_MS = 2_000
/** 失败原因的最大长度（来自某个 hook 或异常；消息文本本身从不截断）。 */
export const MAX_REASON = 500

/** 消息，即 POST /api/mod/inbox 返回的内容（shared/types.ts，InboxMessage）。 */
export interface InboxMessage {
  id: string
  /** 输入时的原文；服务端发来的不是文本时为空。 */
  text: string
}

/** 一条消息的结果，即 POST /api/mod/inbox/ack 接收的内容。 */
export interface AckResult {
  id: string
  ok: boolean
  error?: string
}

/** 一次 `$.prompt.submit` 的结果。 */
type Submitted = { ok: true } | { ok: false; error: string }

interface ModEnv {
  /** 账户 id（文件夹名，与服务端的叫法一致）；没有 HOME（或 USERPROFILE）也没有 CLAUDE_CONFIG_DIR 时为空。 */
  accountId?: string
  port: number
  /** Claude 桌面应用的会话（CLAUDE_CODE_ENTRYPOINT=claude-desktop）：以 SDK 方式运行，只在应用
   *  处于前台时才有界面，但它仍是交互式的，依然能接收提示。 */
  desktop: boolean
}

// ---------------------------------------------------------------------------------------------
// 纯函数（在 tests/officecrew-mensagens.test.ts 中测试）
// ---------------------------------------------------------------------------------------------

/**
 * 归一化路径（重复的斜杠、`.`、`..` 以及末尾斜杠）：mod 环境里没有 node:path。这是
 * mod/officecrew 的副本：Windows 路径（带盘符或 UNC）输出时用 `/`，且盘符算作根；其余情况下 `\`
 * 是名字的一部分。
 */
export function normalizePath(p: string): string {
  const win = /^(?:[A-Za-z]:|\\\\)/.test(p)
  const slashed = win ? p.replace(/\\/g, '/') : p
  const drive = /^[A-Za-z]:(?=\/|$)/.exec(slashed)?.[0] ?? (win && slashed.startsWith('//') ? '/' : '')
  const rest = slashed.slice(drive.length)
  const abs = rest.startsWith('/')
  const out: string[] = []
  for (const seg of rest.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (out.length && out[out.length - 1] !== '..') out.pop()
      else if (!abs) out.push(seg)
      continue
    }
    out.push(seg)
  }
  const joined = out.join('/')
  return drive + (abs ? `/${joined}` : joined || (drive ? '' : '.'))
}

/** 开头的 `~` 会被替换为 HOME。 */
function expandHome(p: string, home: string | undefined): string {
  return home && /^~(?=[\\/]|$)/.test(p) ? home + p.slice(1) : p
}

/** 账户的配置目录：CLAUDE_CONFIG_DIR 的第一项（已展开 `~`）或 ~/.claude。 */
export function configDirOf(claudeConfigDir: string | undefined, home: string | undefined): string | undefined {
  const first = (claudeConfigDir ?? '').split(',')[0]?.trim() ?? ''
  if (first) return normalizePath(expandHome(first, home))
  return home ? normalizePath(`${home}/.claude`) : undefined
}

/** 账户 id = 文件夹名（服务端的 AccountInfo.id，例如 ".claude-conta2"）。 */
export function accountIdOf(configDir: string): string | undefined {
  const name = configDir.split('/').filter(Boolean).pop()
  return name && name !== '.' && name !== '..' ? name : undefined
}

export function portOf(raw: string | undefined): number {
  const n = Number.parseInt(raw ?? '', 10)
  return Number.isInteger(n) && n > 0 && n < 65_536 ? n : DEFAULT_PORT
}

/** POST /api/mod/inbox 的请求体：只有知道账户时才带上账户。 */
export function inboxBody(session: string, account: string | undefined): string {
  return JSON.stringify(account ? { session, account } : { session })
}

/** POST /api/mod/inbox/ack 的请求体。 */
export function ackBody(session: string, results: readonly AckResult[]): string {
  return JSON.stringify({ session, results })
}

/**
 * 读取 POST /api/mod/inbox 的应答；不符合格式 = undefined（按“未运行”处理）。没有 id 的项会被排除
 *（无法确认）；有 id 但没有文本的项以空文本进入，以便作为失败被确认，而不是让
 * 服务端等 30 秒。
 */
export function parseInbox(text: string): InboxMessage[] | undefined {
  let j: unknown
  try {
    j = JSON.parse(text)
  } catch {
    return undefined
  }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return undefined
  const list = (j as Record<string, unknown>).messages
  if (!Array.isArray(list)) return undefined
  const out: InboxMessage[] = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const m = item as Record<string, unknown>
    if (typeof m.id !== 'string' || !m.id) continue
    out.push({ id: m.id, text: typeof m.text === 'string' ? m.text : '' })
  }
  return out
}

/** 失败原因，压成一行并限制长度：`{drop}` 的文本或异常的 message。 */
export function reasonText(raw: unknown, fallback: string): string {
  const msg = typeof raw === 'string' ? raw : raw && typeof (raw as { message?: unknown }).message === 'string' ? (raw as { message: string }).message : ''
  const line = msg.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!line) return fallback
  return line.length > MAX_REASON ? `${line.slice(0, MAX_REASON - 1)}…` : line
}

// ---------------------------------------------------------------------------------------------
// 模块状态（热重载会丢失）以及与 Claude Code 通信的部分
// ---------------------------------------------------------------------------------------------

let env: ModEnv | undefined
let timer: { cancel: () => void } | undefined
let timerMs = 0
/** 一次只跑一轮：OfficeCrew 慢或会话忙碌时不会堆积轮次。 */
let polling = false

/** 会话环境，每次加载只读取一次（每个名字都完整写出，这是静态分析的要求）。 */
async function readEnv($: EngineInterface): Promise<ModEnv> {
  if (env) return env
  // 在 Windows 上，只有有人设置过 HOME 它才存在：这时用 USERPROFILE（与 mod officecrew 相同顺序）。
  const home = (await $.env.get('HOME'))?.trim() || (await $.env.get('USERPROFILE'))?.trim() || undefined
  const configDir = configDirOf(await $.env.get('CLAUDE_CONFIG_DIR'), home)
  const next: ModEnv = {
    port: portOf(await $.env.get('OFFICECREW_PORT')),
    desktop: (await $.env.get('CLAUDE_CODE_ENTRYPOINT'))?.trim() === 'claude-desktop',
  }
  const accountId = configDir ? accountIdOf(configDir) : undefined
  if (accountId) next.accountId = accountId
  env = next
  return next
}

/** `promise` 最多在 `ms` 内完成的结果；超过则为 undefined（该 promise 仍自行继续）。 */
async function waitAtMost<T>($: EngineInterface, promise: Promise<T>, ms: number): Promise<T | undefined> {
  let wait: { cancel: () => void } | undefined
  const timeout = new Promise<undefined>((resolve) => {
    wait = $.clock.after(ms, () => resolve(undefined))
  })
  try {
    return await Promise.race([promise, timeout])
  } finally {
    wait?.cancel()
  }
}

/** 把 JSON POST 到本地 OfficeCrew，超时 2 秒：返回应答，或 undefined（未运行、卡住）。从不抛出。 */
async function postJson($: EngineInterface, port: number, path: string, body: string): Promise<HttpResponse | undefined> {
  try {
    const request = $.http.fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      // 没有 Content-Type 时，服务端的守卫会拒绝该 POST（415）。
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body,
    })
    return await waitAtMost($, request, FETCH_TIMEOUT_MS)
  } catch {
    return undefined
  }
}

/** 送给会话的一条消息，就像你亲自输入的。从不抛出。 */
async function submitOne($: EngineInterface, text: string): Promise<Submitted> {
  try {
    const r = await $.prompt.submit({ text, asUser: true })
    if (typeof r?.drop === 'string') return { ok: false, error: reasonText(r.drop, 'um hook da sessão recusou a mensagem') }
    return { ok: true }
  } catch (err) {
    return { ok: false, error: reasonText(err, 'a sessão não aceitou a mensagem') }
  }
}

/** 按顺序把消息送给会话，并返回每一条的结果。从不抛出。 */
async function deliver($: EngineInterface, messages: readonly InboxMessage[]): Promise<AckResult[]> {
  const results: AckResult[] = []
  /** 有一次调用超时：会话忙碌，后续消息排在它后面进入队列，不再等待。 */
  let queued = false
  for (const m of messages) {
    if (!m.text.trim()) {
      results.push({ id: m.id, ok: false, error: 'mensagem vazia' })
      continue
    }
    const submitted = submitOne($, m.text)
    if (queued) {
      void submitted
      results.push({ id: m.id, ok: true })
      continue
    }
    const out = await waitAtMost($, submitted, SUBMIT_WAIT_MS)
    if (!out) {
      queued = true
      results.push({ id: m.id, ok: true })
    } else results.push(out.ok ? { id: m.id, ok: true } : { id: m.id, ok: false, error: out.error })
  }
  return results
}

/** (重新)安排轮次：OfficeCrew 在线时 2 秒一次，未运行时 30 秒一次。 */
function schedule($: EngineInterface, ms: number): void {
  if (timer && timerMs === ms) return
  timer?.cancel()
  timerMs = ms
  timer = $.clock.every(ms, () => {
    void round($)
  })
}

/** 一轮：获取本会话的消息，逐条送出并确认。从不抛出。 */
async function round($: EngineInterface): Promise<void> {
  if (polling) return
  polling = true
  try {
    const e = await readEnv($)
    const surfaces = await $.session.surfaces()
    if (!surfaces.length && !e.desktop) return
    const session = await $.session.id()
    const res = await postJson($, e.port, '/api/mod/inbox', inboxBody(session, e.accountId))
    const messages = res?.ok ? parseInbox(res.text) : undefined
    if (!messages) {
      schedule($, OFFLINE_POLL_MS)
      return
    }
    schedule($, POLL_MS)
    if (!messages.length) return
    const results = await deliver($, messages)
    // 确认失败：30 秒后服务端会把这些消息视为失败（"a sessão não confirmou a entrega"）。
    await postJson($, e.port, '/api/mod/inbox/ack', ackBody(session, results))
  } catch {
    // 静默：下一轮再试
  } finally {
    polling = false
  }
}

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    try {
      schedule($, POLL_MS)
    } catch {
      // 没有这些轮次，会话照常运行
    }
    return next(e)
  })
}

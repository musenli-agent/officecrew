// OfficeCrew 的 mod（Claude Code 2.1.287+）：在不读取对话的前提下把每个会话接入办公室。
//
// 它只做三件小事，而 `claude plugin validate` 会精确列出模块调用了什么（输出
// 见 mod/README.md）：
//
// 1. 套餐用量（取代 statusline tap）：在 `session.start` 以及每次 `session.measure` 时
//   （每个回合之后，以及某个限额推进一个整数刻度时）写入
//    <OFFICECREW_USAGE_DIR 或 ~/.officecrew/usage>/<账户>.json，格式与 scripts/statusline-tap.mjs 完全相同
//   （{accountId, configDir, fetchedAt, five_hour, seven_day}，`resets_at` 以秒为单位），再加
//   `source: "mod"`。服务端在 server/accounts/statusline.ts 中读取这些文件。
// 2. 当“另一个”会话需要你时，在提示符下方显示一行：每 5 秒向本地 OfficeCrew
//   询问一次（GET /api/mod/summary，它已把本会话及其子代理从列表中排除）。未运行时，
//   该行消失，询问改为每 30 秒一次，直到它恢复。只在会话会绘制界面处生效
//   （`$.session.surfaces()` 为空 = `claude -p`/SDK：没有可显示的，也没有可询问的）。
// 3. /officecrew：办公室摘要，由 mod 自身回答（不调用模型，不消耗用量）。
//
// 规则：任何 hook 都不抛出异常（抛异常的 hook 会被跳过，但它留下的半成品会保留）：每个
// 步骤都有自己的 try/catch，失败 = 静默。不用 $.process、$.model、$.prompt，不做工具
// 决策，也不读取对话；网络只连 127.0.0.1。状态保存在模块的变量里：一次
// 热重载会从头开始，而这里的代价最多是多写一次用量文件。
//
// Claude Code 的静态分析：每个调用都完整写出（$.noun.方法），事件名
// 始终是字符串字面量，并且 `$` 只会传给本文件顶部声明的函数。
import type { EngineInterface, Register, SessionRateLimit } from 'claude-code'

/** OfficeCrew 的默认端口（与服务端、权限 hook 和 docker-compose 一致）。 */
export const DEFAULT_PORT = 8181
/** 向 OfficeCrew 询问的间隔；它未运行时退避到第二个值，直到它恢复。 */
export const POLL_MS = 5_000
export const OFFLINE_POLL_MS = 30_000
/** 等待本地 OfficeCrew 应答的时间（`$.http.fetch` 不接受 AbortSignal：用计时器与它竞速）。 */
export const FETCH_TIMEOUT_MS = 2_000
/** 与之相同的数值若写入间隔短于此值，就不重复写入（与 tap 的规则相同）。 */
export const MIN_REWRITE_MS = 10_000
/** 提示符下方那一行中，出现“还有 N 个”之前显示的名字个数。 */
const MAX_NAMES = 3

/** 一个采用 tap 格式的窗口：百分比 0–100，重置时间为自纪元起的“秒”数。 */
export interface UsageWindow {
  utilization: number
  resets_at?: number
}

/** 用量文件：tap 的格式再加 `source`，以便知道是谁写入的。 */
export interface UsageRecord {
  accountId: string
  configDir: string
  fetchedAt: number
  five_hour?: UsageWindow
  seven_day?: UsageWindow
  source: 'mod'
}

/** 需要你处理的对象，即 GET /api/mod/summary 返回的内容（不含 demo 和本会话）。 */
export interface WaitingAgent {
  id: string
  name: string
  room: string
  account: string
  waitingFor: string
  since?: number
  /** 存在可通过办公室回答的权限请求。 */
  answerable: boolean
}

export interface Summary {
  version: string
  agents: number
  working: number
  waiting: WaitingAgent[]
}

/** 一次询问 OfficeCrew 的结果：有应答、未运行，或是缺少 mod 路由的旧版本。 */
type Asked = { kind: 'ok'; summary: Summary } | { kind: 'offline' } | { kind: 'outdated' }

interface ModEnv {
  /** 账户的配置目录及其 id（basename），按 tap 的方式计算；没有 HOME（或 USERPROFILE）也没有 CLAUDE_CONFIG_DIR 时为空。 */
  configDir?: string
  accountId?: string
  /** 用量目录；没有 HOME（或 USERPROFILE）也没有 OFFICECREW_USAGE_DIR 时为空。 */
  usageDir?: string
  port: number
}

// ---------------------------------------------------------------------------------------------
// 纯函数（在 tests/officecrew.test.ts 中测试）
// ---------------------------------------------------------------------------------------------

/**
 * 归一化路径（重复的斜杠、`.`、`..` 以及末尾斜杠）：mod 环境里没有 node:path。
 * Windows 路径（带盘符或 UNC）输出时用 `/`，Windows 也接受，并且盘符（`C:`）算作
 * 根：这样 Docker 里的 Linux 服务端仍能在记录的 configDir 中找到账户文件夹名。其余情况下，
 * `\` 是名字的一部分（Linux 和 macOS），保持原样。
 */
export function normalizePath(p: string): string {
  const win = /^(?:[A-Za-z]:|\\\\)/.test(p)
  const slashed = win ? p.replace(/\\/g, '/') : p
  // 根：盘符，或 UNC 的两条斜杠之一（`\\nas\share` 变成 `//nas/share`，必须保留两条）。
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

/** 开头的 `~` 会被替换为 HOME（与 tap 对 CLAUDE_CONFIG_DIR 和 OFFICECREW_USAGE_DIR 的处理相同）。 */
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

export function usageDirOf(officecrewUsageDir: string | undefined, home: string | undefined): string | undefined {
  const d = (officecrewUsageDir ?? '').trim()
  if (d) return normalizePath(expandHome(d, home))
  return home ? normalizePath(`${home}/.officecrew/usage`) : undefined
}

export function portOf(raw: string | undefined): number {
  const n = Number.parseInt(raw ?? '', 10)
  return Number.isInteger(n) && n > 0 && n < 65_536 ? n : DEFAULT_PORT
}

/**
 * `$.session.usage().rateLimits` 中一个窗口的 tap 格式。`percentUsed` 取值 0 到 100（只有在
 * spend limit 超限时才会超过 100，那种情况我们不记录）；`resetsAt` 是 ISO 8601，而 tap 记录“秒”。
 */
export function windowOf(rl: SessionRateLimit | undefined): UsageWindow | undefined {
  if (!rl || typeof rl.percentUsed !== 'number' || !Number.isFinite(rl.percentUsed)) return undefined
  const w: UsageWindow = { utilization: Math.min(100, Math.max(0, rl.percentUsed)) }
  const ms = typeof rl.resetsAt === 'string' ? Date.parse(rl.resetsAt) : Number.NaN
  if (Number.isFinite(ms)) w.resets_at = Math.round(ms / 1_000)
  return w
}

/**
 * 要写入的记录；若没有可用的窗口则为 undefined（不在订阅中，或在 API 首次应答之前，
 * `rateLimits` 都是空的）。只有 `five_hour` 和 `seven_day`：网关的 `spend_limit`
 * 不是套餐限额。
 */
export function usageRecord(rateLimits: readonly SessionRateLimit[], configDir: string, now: number): UsageRecord | undefined {
  const accountId = accountIdOf(configDir)
  if (!accountId) return undefined
  const five = windowOf(rateLimits.find((r) => r.kind === 'five_hour'))
  const week = windowOf(rateLimits.find((r) => r.kind === 'seven_day'))
  if (!five && !week) return undefined
  const rec: UsageRecord = { accountId, configDir, fetchedAt: now, source: 'mod' }
  if (five) rec.five_hour = five
  if (week) rec.seven_day = week
  return rec
}

/** 单行文本（名字和房间来自服务端；一个换行会破坏状态行）。 */
function oneLine(s: string): string {
  return s.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? oneLine(v) : undefined
}

function count(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0
}

/** 读取 GET /api/mod/summary 的应答；任何不符合格式的内容 = undefined（按“未运行”处理）。 */
export function parseSummary(text: string): Summary | undefined {
  let j: unknown
  try {
    j = JSON.parse(text)
  } catch {
    return undefined
  }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return undefined
  const r = j as Record<string, unknown>
  if (!Array.isArray(r.waiting)) return undefined
  const waiting: WaitingAgent[] = []
  for (const item of r.waiting) {
    if (!item || typeof item !== 'object') continue
    const w = item as Record<string, unknown>
    const name = str(w.name)
    if (!name) continue
    const agent: WaitingAgent = {
      id: str(w.id) ?? name,
      name,
      room: str(w.room) ?? '?',
      account: str(w.account) ?? '',
      waitingFor: str(w.waitingFor) ?? 'responder no terminal',
      answerable: w.answerable === true,
    }
    if (typeof w.since === 'number' && Number.isFinite(w.since)) agent.since = w.since
    waiting.push(agent)
  }
  return { version: str(r.version) ?? '?', agents: count(r.agents), working: count(r.working), waiting }
}

/** 提示符下方的那一行：当（除本会话外）没人需要你时为 undefined。 */
export function statusText(waiting: readonly WaitingAgent[]): string | undefined {
  const first = waiting[0]
  if (!first) return undefined
  if (waiting.length === 1) return `🏢 ${first.name} precisa de você em ${first.room}`
  const shown = waiting.slice(0, MAX_NAMES).map((w) => `${w.name} (${w.room})`)
  const rest = waiting.length - shown.length
  return `🏢 ${waiting.length} precisam de você: ${shown.join(', ')}${rest > 0 ? ` e mais ${rest}` : ''}`
}

/** OfficeCrew 在线时 /officecrew 的应答。 */
export function summaryText(s: Summary, url: string): string {
  const agents = s.agents === 1 ? '1 agente' : `${s.agents} agentes`
  const waiting = s.waiting.length === 0 ? 'ninguém precisa de você' : s.waiting.length === 1 ? '1 precisa de você' : `${s.waiting.length} precisam de você`
  const lines = [`OfficeCrew ${s.version} em ${url}`, `${agents} · ${s.working} trabalhando · ${waiting}`]
  for (const w of s.waiting) lines.push(`✋ ${w.name} (${w.room}): ${w.waitingFor}${w.answerable ? ' · dá para responder pelo escritório' : ''}`)
  return lines.join('\n')
}

export function offlineText(url: string): string {
  return `O OfficeCrew não respondeu em ${url}. Para subir: npm run docker:up na pasta do OfficeCrew.`
}

export function outdatedText(url: string): string {
  return `O OfficeCrew em ${url} está numa versão sem a rota do mod. Para atualizar: git pull e npm run docker:up na pasta do OfficeCrew.`
}

// ---------------------------------------------------------------------------------------------
// 模块状态（热重载会丢失）以及与 Claude Code 通信的部分
// ---------------------------------------------------------------------------------------------

let env: ModEnv | undefined
/** 用量文件的最后一次写入（键 = 文件 + 数值），避免 10 秒内重复写入相同内容。 */
let lastWrite: { key: string; at: number } | undefined
/** 状态行的文本；null = 本次加载中还没碰过它（第一次调用总会通过）。 */
let lastStatus: string | undefined | null = null
let timer: { cancel: () => void } | undefined
let timerMs = 0
/** 一次只发一个询问：OfficeCrew 响应慢时不会堆积请求。 */
let polling = false

/** 会话环境，每次加载只读取一次（每个名字都完整写出，这是静态分析的要求）。 */
async function readEnv($: EngineInterface): Promise<ModEnv> {
  if (env) return env
  // 在 Windows 上，只有有人设置过 HOME 它才存在：这时用 USERPROFILE（与服务端相同顺序，先 HOME 再 homedir()）。
  const home = (await $.env.get('HOME'))?.trim() || (await $.env.get('USERPROFILE'))?.trim() || undefined
  const configDir = configDirOf(await $.env.get('CLAUDE_CONFIG_DIR'), home)
  const next: ModEnv = {
    port: portOf(await $.env.get('OFFICECREW_PORT')),
    usageDir: usageDirOf(await $.env.get('OFFICECREW_USAGE_DIR'), home),
  }
  if (configDir) {
    next.configDir = configDir
    const accountId = accountIdOf(configDir)
    if (accountId) next.accountId = accountId
  }
  env = next
  return next
}

/** 写入本账户的用量（若有窗口且内容有变化，或已超过间隔）。可能抛出：由调用方吞掉。 */
async function writeUsage($: EngineInterface, rateLimits: readonly SessionRateLimit[]): Promise<void> {
  if (!rateLimits.length) return
  const e = await readEnv($)
  if (!e.configDir || !e.usageDir) return
  const now = await $.clock.now()
  const rec = usageRecord(rateLimits, e.configDir, now)
  if (!rec) return
  const file = `${e.usageDir}/${rec.accountId}.json`
  const key = JSON.stringify([file, rec.configDir, rec.five_hour, rec.seven_day])
  if (lastWrite && lastWrite.key === key && now - lastWrite.at >= 0 && now - lastWrite.at < MIN_REWRITE_MS) return
  // $.fs.write 会在目录缺失时创建它，并且“不是”原子操作：服务端的读取者会忽略读到一半的内容，
  // 继续沿用最后一条完整记录（server/accounts/statusline.ts）。
  await $.fs.write(file, `${JSON.stringify(rec)}\n`)
  lastWrite = { key, at: now }
}

/** 带 2 秒超时的 GET /api/mod/summary；从不抛出。 */
async function askOfficeCrew($: EngineInterface, port: number, query: string): Promise<Asked> {
  let wait: { cancel: () => void } | undefined
  const timeout = new Promise<undefined>((resolve) => {
    wait = $.clock.after(FETCH_TIMEOUT_MS, () => resolve(undefined))
  })
  try {
    const res = await Promise.race([$.http.fetch(`http://127.0.0.1:${port}/api/mod/summary${query}`, { headers: { accept: 'application/json' } }), timeout])
    if (!res) return { kind: 'offline' }
    // 404 JSON = mod 之前的 OfficeCrew（未知路由）；其他任何 404 = 不是 OfficeCrew。
    if (res.status === 404 && res.text.includes('rota desconhecida')) return { kind: 'outdated' }
    const summary = res.ok ? parseSummary(res.text) : undefined
    return summary ? { kind: 'ok', summary } : { kind: 'offline' }
  } catch {
    return { kind: 'offline' }
  } finally {
    wait?.cancel()
  }
}

/** 只在文本变化时切换状态行。 */
function setStatus($: EngineInterface, text: string | undefined): void {
  if (text === lastStatus) return
  lastStatus = text
  $.ui.status(text)
}

/** (重新)安排询问：OfficeCrew 在线时 5 秒一次，未运行时 30 秒一次。 */
function schedule($: EngineInterface, ms: number): void {
  if (timer && timerMs === ms) return
  timer?.cancel()
  timerMs = ms
  timer = $.clock.every(ms, () => {
    void poll($)
  })
}

/** 提示符下方提醒的一轮轮询。从不抛出。 */
async function poll($: EngineInterface): Promise<void> {
  if (polling) return
  polling = true
  try {
    const surfaces = await $.session.surfaces()
    if (!surfaces.length) {
      setStatus($, undefined)
      return
    }
    const e = await readEnv($)
    const params = new URLSearchParams()
    if (e.accountId) params.set('account', e.accountId)
    params.set('session', await $.session.id())
    const asked = await askOfficeCrew($, e.port, `?${params.toString()}`)
    if (asked.kind !== 'ok') {
      setStatus($, undefined)
      schedule($, OFFLINE_POLL_MS)
      return
    }
    schedule($, POLL_MS)
    setStatus($, statusText(asked.summary.waiting))
  } catch {
    // 静默：下一轮再试
  } finally {
    polling = false
  }
}

/** /officecrew 的文本：整个办公室（不筛选本会话，以便数字与屏幕一致）。 */
async function officecrewText($: EngineInterface): Promise<string> {
  const e = await readEnv($)
  const url = `http://localhost:${e.port}`
  const asked = await askOfficeCrew($, e.port, '')
  if (asked.kind === 'outdated') return outdatedText(url)
  if (asked.kind === 'offline') return offlineText(url)
  return summaryText(asked.summary, url)
}

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    try {
      await $.command.register({ name: 'officecrew', description: 'Resumo do OfficeCrew: quantos agentes, quem trabalha e quem precisa de você' })
    } catch {
      // 没有命令，其余功能继续
    }
    try {
      const usage = await $.session.usage()
      await writeUsage($, usage.rateLimits)
    } catch {
      // 写入失败 = 静默（OfficeCrew 继续保留上次的数字）
    }
    try {
      schedule($, POLL_MS)
    } catch {
      // 没有提示符下方的提醒，其余功能继续
    }
    return next(e)
  })

  // 每个回合之后，以及某个限额推进一个刻度时。`e` 带着那一刻与
  // `$.session.usage()` 相同的数字，因此没必要再问一次。
  on('session.measure', async ($, e, next) => {
    try {
      await writeUsage($, e.rateLimits)
    } catch {
      // 写入失败 = 静默
    }
    return next(e)
  })

  on('command.run', { command: 'officecrew' }, async ($) => {
    try {
      return { text: await officecrewText($) }
    } catch {
      return { text: offlineText(`http://localhost:${env?.port ?? DEFAULT_PORT}`) }
    }
  })
}

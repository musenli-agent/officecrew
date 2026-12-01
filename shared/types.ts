// 服务器（Node）和客户端（浏览器）共享的协议。
// 纯代码：不使用 Node 或 DOM 的 API。
//
// 演进规则：这里的改动必须是增量的（新增可选字段）。
// 重命名/删除字段会同时破坏服务器、世界和界面。

import type { AppearanceParts } from './appearance';
import type { WorldMeta } from './world/api';

export type AgentKind = 'main' | 'sub';

/**
 * agent（或账号、来源、会话、请求）来自哪个工具。协议类型中的 `provider` 字段是
 * 可选的，缺省表示 'claude'（在 Codex 之前就存在的一切保持不变）。
 * - claude: Claude Code;
 * - codex: OpenAI Codex（CLI `codex` 和桌面应用，二者写入同一个 CODEX_HOME）。
 * - workbuddy / trae / doubao / deepseek / cursor: 本机桌面或 CLI 工具，办公室只展示活动。
 */
export type Provider = 'claude' | 'codex' | 'workbuddy' | 'trae' | 'doubao' | 'deepseek' | 'cursor';

/**
 * agent 的高层状态——它决定了角色的行为。
 * - working: 正在处理一个回合（忙碌）。坐在桌前打字。
 * - waiting: 需要用户（授权、提问、对话）。坐在桌前举手。
 * - idle: 回合已结束，等待下一条指令。在办公室里走动（咖啡、饮水机……）。
 * - shell: 回合已结束，但仍有一个或多个 shell 在后台运行（见 `shells`）；正在等
 *   shell 结束。坐在桌前盯着终端。（Claude Code 的日志在会话空闲且后台还有 shell 时
 *   写入 "shell"。）
 * - done: 子 agent 已完成。把结果交给主 agent 后离开。
 * - offline: 会话已结束。离开（如果是房间里最后一个，就关灯）。
 */
export type AgentStatus = 'working' | 'waiting' | 'idle' | 'shell' | 'done' | 'offline';

/** agent 正在等待结束的一条 shell 命令。 */
export interface ShellJob {
  /** 后台任务的 id（例如 "bo0ov3q3l"），或前台情况下 tool_use 的 id。 */
  id: string;
  /** PT-BR 短文本：Bash 的描述或命令摘要（敏感信息已脱敏）。 */
  label: string;
  /** 完整命令（已脱敏，最多约 300 个字符），有时。 */
  command?: string;
  /** 命令开始时的 epoch ms。 */
  startedAt: number;
  /** true = run_in_background（agent 已结束回合并等待通知）；false = 前台命令还没有结果。 */
  background: boolean;
  /** 'monitor' = Monitor 工具（跟踪一个进程）；'shell' = Bash。 */
  kind: 'shell' | 'monitor';
}

export type ActivityKind =
  | 'prompt' // 收到用户的新指令
  | 'think' // 思考中（thinking 块）
  | 'respond' // 写文本回复
  | 'read'
  | 'search'
  | 'edit'
  | 'write'
  | 'run' // 终端命令
  | 'test'
  | 'git'
  | 'web'
  | 'browser'
  | 'plan' // 任务 / 规划
  | 'delegate' // 触发了子 agent
  | 'communicate' // 给其他 agent 的消息 / 通知
  | 'ask' // 向用户提问
  | 'mcp'
  | 'skill'
  | 'wait'
  | 'error'
  | 'compact' // 上下文压缩
  | 'done' // 回合结束
  | 'other';

export interface Activity {
  /** 每个活动唯一（例如 条目 uuid + 块索引）。 */
  id: string;
  kind: ActivityKind;
  /** 代表该活动的 Emoji。 */
  icon: string;
  /** PT-BR 短文本（最多约 46 个字符）。例如 "Editando App.tsx"。 */
  text: string;
  /** 可选详情（完整命令、路径、查询……），最多约 300 个字符。 */
  detail?: string;
  /** 原始工具名，有时。 */
  tool?: string;
  /** Epoch ms。 */
  at: number;
  durationMs?: number;
  error?: boolean;
  /** AskUserQuestion 的完整问题（kind 'ask'），供办公室显示选项。 */
  questions?: AskQuestion[];
}

/**
 * 一个 AskUserQuestion 问题，已脱敏并截断。若办公室里有该请求（PermissionRequestInfo.questions），
 * 就能在那里回答；否则在 Claude Code 里作答。
 */
export interface AskQuestion {
  /** 问题在 `tool_input.questions` 中的位置（无效项会被跳过，所以可能有跳号）。 */
  index: number;
  question: string;
  header?: string;
  multiSelect?: boolean;
  /** `index` = 该选项在原始 `options` 中的位置：回复时就返回它（PermissionAnswer）。 */
  options: Array<{ index: number; label: string; description?: string }>;
}

export type TaskStatus = 'pending' | 'in_progress' | 'completed';

export interface TaskItem {
  id: string;
  title: string;
  status: TaskStatus;
  /** 进行时形式（"Escrevendo testes"），可用时。 */
  activeForm?: string;
}

export interface AgentStats {
  toolCalls: number;
  /** 输入 token + 缓存读取 + 缓存创建。 */
  tokensIn: number;
  tokensOut: number;
  costUSD?: number;
  linesAdded?: number;
  linesRemoved?: number;
  /** 这个 agent 触发的子 agent 总数。 */
  subagents: number;
}

export interface AgentInfo {
  /**
   * 只要 agent 存在就保持不变。Claude Code：主 agent "<conta>:<pid>"、子 agent "<sessionId>:<agentId>"。
   * Codex：主 agent 和子 agent 都是 "<conta>:<threadId>"（子 agent 带 `parentId`）。
   */
  id: string;
  kind: AgentKind;
  /** agent 的工具；缺省 = 'claude'。 */
  provider?: Provider;
  /** 对子 agent：触发它的那个 agent 的 id。 */
  parentId?: string;
  roomId: string;
  /** 办公室里唯一的人名。例如 "晓雯"。 */
  name: string;
  /** 名字的展示提示（美术用它来变化外观）。 */
  look: 'f' | 'm';
  /** 角色。主 agent："Agente principal"。子 agent：子 agent 的类型（"Explore"、"Plan"、"fork"……）。 */
  role: string;
  /** 会话标题（主 agent）或任务描述（子 agent）。 */
  title?: string;
  sessionId: string;
  /** 来源账号 = AccountInfo.id（配置目录的 basename，例如 ".claude"、".claude-conta2"）。 */
  account: string;
  status: AgentStatus;
  /** 当 status === 'waiting' 时的 PT-BR 原因。例如 "aprovar uma permissão"。 */
  waitingFor?: string;
  /** 当前活动（或最近的一个）。 */
  activity?: Activity;
  /** 最近的活动，从旧到新（最多约 30 条）。 */
  recent: Activity[];
  tasks: TaskItem[];
  /** agent 正在等待的 shell：后台运行的，以及还没有结果的前台命令。 */
  shells?: ShellJob[];
  model?: string;
  gitBranch?: string;
  permissionMode?: string;
  startedAt: number;
  lastEventAt: number;
  /** 状态最后一次变化的时间（epoch ms）。 */
  statusSince: number;
  stats: AgentStats;
  /** 用于角色确定性外观的 32 位种子。 */
  seed: number;
  /** 角色编辑器里选中的部件，叠加在 `seed` 生成的外观之上（见 shared/appearance.ts）。 */
  parts?: AppearanceParts;
  /** 使用为该项目（房间）选定的角色：面板会提供"恢复随机"。 */
  custom?: true;
  /** 在后台运行的子 agent。 */
  background?: boolean;
  /**
   * 可以通过 OfficeCrew 回复的权限请求（PermissionRequest hook；若有多个，则是最早的那个）。
   * 只要它存在，agent 就显示为 'waiting'。见 PermissionRequestInfo。
   */
  permission?: PermissionRequestInfo;
  /**
   * 可以通过 OfficeCrew 给这个 agent 发消息（仅主 agent）：会话装有 officecrew-mensagens 插件
   * 并且最近查询过收件箱。见 POST /api/messages。
   */
  canMessage?: boolean;
}

export interface RoomInfo {
  /** 稳定键：项目规范化后的 cwd。 */
  id: string;
  /** 显示名（cwd 的 basename，重复时会加以区分）。 */
  name: string;
  /** 项目的完整路径。 */
  path: string;
  /**
   * 房间的到达顺序，由服务器分配，只要房间存在就保持不变（释放的 slot 只有在
   * 等过一段时间后才会被复用）。客户端只把它当作顺序：在大楼里，每个房间占用第一个
   * 空位，当房间之间空出一个位置时，最远的那间会搬过去（client/src/world/sim/sim.ts，
   * compact）。客户端中的位置：列 = floor(位置 / 2)；偶数 = 走廊北侧，奇数 = 南侧。
   */
  slot: number;
  /** 用于确定性颜色/装饰的种子。 */
  seed: number;
  createdAt: number;
  /** 房间的临时视觉效果（在 transcript 中发现的 GitHub 事件；见 shared/github.ts）。 */
  effect?: RoomEffect;
}

/**
 * 项目房间中的临时效果，由实时看到的 GitHub 事件触发：
 * - party: 庆祝（PR 打开或合并、release、警报后的 CI 通过）；持续约 12 s；
 * - alarm: CI 失败；持续到那个房间出现 CI 通过，或约 10 min 后过期。
 */
export interface RoomEffect {
  kind: 'party' | 'alarm';
  /** PT-BR 短横幅。例如 "PR #12 mergeado!"、"CI falhou (feat/x)"。 */
  text: string;
  /** 开始时间（epoch ms，服务器时钟）：新的效果会有另一个 `at`。 */
  at: number;
  /** 预计结束时间（epoch ms，服务器时钟）。 */
  until: number;
  /** 负责的 agent：打开/合并的人（庆祝）或看到 CI 失败的人（警报，气泡 "!"）。 */
  agentId?: string;
}

/**
 * 新版本检查：服务器查询 GitHub 上仓库最新的 release
 * （server/updates/checker.ts），并与当前使用的版本比较。
 */
export interface UpdateStatus {
  /**
   * - off: 检查已关闭（OFFICECREW_UPDATE_CHECK=0 或 package.json 中没有 GitHub 仓库）；
   * - pending: 还没有检查；
   * - ok: 已检查（无论有没有发布 release）；
   * - error: 上次尝试失败（没有网络、GitHub 查询次数受限……）。
   */
  state: 'off' | 'pending' | 'ok' | 'error';
  /** 查询的仓库，"owner/name"。 */
  repo?: string;
  /** 最后一次成功的查询（epoch ms）。 */
  checkedAt?: number;
  /** 最新 release 的版本号，不含 "v"（缺省：没有发布 release）。 */
  latest?: string;
  /** GitHub 上最新 release 的页面。 */
  url?: string;
  /** 最新 release 的发布时间（epoch ms）。 */
  publishedAt?: number;
  /** 最新的 release 比正在使用的版本更新。 */
  available: boolean;
  /** 失败原因（state "error"）。 */
  error?: string;
}

export interface SourceInfo {
  /** 账号标签（配置目录的 basename）。 */
  label: string;
  /** 来源的工具；缺省 = 'claude'。 */
  provider?: Provider;
  path: string;
  /** 在这个来源中发现的已打开会话。 */
  sessions: number;
  ok: boolean;
  error?: string;
}

/** 套餐用量的一个窗口（例如 5 小时会话、每周）。 */
export interface UsageWindow {
  /** 已使用百分比，0–100。 */
  utilization: number;
  /** 窗口重置的时间（epoch ms）。 */
  resetsAt?: number;
}

export interface AccountUsage {
  /** 5 小时会话。 */
  fiveHour?: UsageWindow;
  /** 每周限额（所有模型）。 */
  sevenDay?: UsageWindow;
  sevenDayOpus?: UsageWindow;
  sevenDaySonnet?: UsageWindow;
  /**
   * 数字的来源（都是工具自己写下的本地文件）：
   * - 'statusline': 实时捕获，由 OfficeCrew 的 mod 写入 ~/.officecrew/usage/<conta>.json
   *   （mod/officecrew，推荐）或由 scripts/statusline-tap.mjs 写入（statusline 的 rate_limits 字段）；
   * - 'cache': 由 Claude Code 自己写入的 `cachedUsageUtilization`（有人运行 /usage 时更新）；
   * - 'codex': Codex 会话文件中的 `rate_limits`（只有在某个会话运行时才会刷新）。
   */
  source: 'cache' | 'statusline' | 'codex';
  /** 谁实时写入了文件（'statusline'）：Claude Code 中的 OfficeCrew mod，或 statusline tap。 */
  via?: 'mod' | 'tap';
  /**
   * 账号现在既没有配额也没有可用额度（Codex：`rate_limits.primary` 为 null，例如 工作区额度
   * 用尽）。这不是"已用 0%"：各窗口都缺省。
   */
  noQuota?: boolean;
  /** 数字在源头获取的时间（epoch ms）。 */
  fetchedAt: number;
}

/** 一个 Claude 账号（一个配置目录：~/.claude、~/.claude-conta2……）或 Codex 账号（一个 CODEX_HOME：~/.codex）。 */
export interface AccountInfo {
  /** = AgentInfo.account（配置目录的 basename，例如 ".claude"）；在所有工具的账号之间唯一。 */
  id: string;
  /** 账号的工具；缺省 = 'claude'。 */
  provider?: Provider;
  /** 极短标签（1–3 个字符），例如 "C" 和 "D"——从 shell 中识别出的别名——或推导出来的。 */
  short: string;
  /** 友好名称。例如 "Claude Code"、"Claude Code D"、"Codex"。 */
  name: string;
  email?: string;
  organization?: string;
  /** 套餐，已知时（例如 "Max"、"Pro"）。 */
  plan?: string;
  /** 账号的识别颜色（hex）。 */
  color: string;
  configDir: string;
  /** 这个账号当前打开的会话。 */
  sessions: number;
  usage?: AccountUsage;
  /**
   * - ok: 最近的数字；
   * - stale: 过旧的数字（例如 几小时前的 /usage 缓存）；
   * - disabled: 没有数字（未安装 statusline tap，也没有 /usage 缓存）。
   */
  usageStatus: 'ok' | 'stale' | 'disabled';
}

export interface OfficeSnapshot {
  /** 每次变化都会自增。 */
  rev: number;
  serverTime: number;
  rooms: RoomInfo[];
  agents: AgentInfo[];
  /** OfficeCrew 打开的交互式终端（在浏览器里运行的 Claude Code）。 */
  ptys?: PtyInfo[];
  /** 检测到的 Claude 账号（可用时带 5 小时/每周用量）。 */
  accounts: AccountInfo[];
  meta: {
    demo: boolean;
    sources: SourceInfo[];
    startedAt: number;
    version: string;
    /**
     * 服务器正在提供的客户端构建标识（bundle 名，例如 "main-BFqheOCa"）。
     * 打开的页面若使用另一个构建就是过期的，需要重新加载。开发模式下缺省。
     */
    build?: string;
    /**
     * 终端（GET /api/agents/:id/terminal）是否可用：只有当 OfficeCrew 不
     * 暴露到本机之外（本地绑定）时。缺省/false = 该功能关闭。
     */
    terminal?: boolean;
    /**
     * 办公室消息已启用（POST /api/messages）：与终端相同的限制，并且 OFFICECREW_MENSAGENS 未
     * 关闭。现在谁能接收看 AgentInfo.canMessage。缺省/false = 该功能关闭。
     */
    messages?: boolean;
    /**
     * 交互式终端（通过办公室打开/接管会话并关闭 agent）：只在 Docker 之外，且具备
     * node-pty 和本地访问时可用。缺省 = 该功能关闭。
     */
    pty?: PtyStatus;
    /** GitHub 上的新版本检查（测试和 timelapse 中缺省）。 */
    updates?: UpdateStatus;
    /**
     * OfficeCrew World（server/world/）：`enabled` = 该区块会显示（OFFICECREW_WORLD 不为 0，且世界服务器
     * 被接受：默认的 server.officecrew.com，或一个有效的 OFFICECREW_WORLD_URL；被拒绝时功能关闭，World 的任何内容
     * 都不显示）；`configured` = 世界服务器已被接受；`state` = 本机上的
     * 账号；`building`（增量字段，仅在账号已批准且角色已创建时）= 世界中该建筑的摘要
     * ：是否已连接、是否已暂停、最近一次上报的楼层和 agent 及其时间、是否退出了世界、以及世界服务器
     * 是否让它停下（不含原因，原因只在 status 里）。除此之外没有任何账号信息（snapshot 也会发到手机
     * 和时间线）。测试和 timelapse 中缺省。
     */
    world?: WorldMeta;
  };
}

/**
 * 这个页面能做什么（GET /api/access）：本地端口通过本地 Host 放开一切；带登录的远程端口
 * （server/http/remote.ts）只放开 OFFICECREW_REMOTE_ALLOW 允许的内容。`local` = 由本机自己打开（编辑
 * 角色和重命名房间，这些在远程端口上永远无效）。
 */
export interface AccessInfo {
  remote: boolean;
  local: boolean;
  permissions: boolean;
  messages: boolean;
  terminal: boolean;
  /** 可以在 Claude 应用里打开新的 agent（POST /api/spawn）。 */
  spawn: boolean;
  /**
   * 可以使用 OfficeCrew World 账号（/api/world/*）：功能已开启（OFFICECREW_WORLD）、终端限制
   * 生效，且端口为本地、Host 为本地。旧版本服务器中缺省。
   */
  world?: boolean;
}

export interface FeedItem {
  id: string;
  agentId: string;
  roomId: string;
  agentName: string;
  roomName: string;
  /** agent 的账号（= AccountInfo.id）。 */
  account?: string;
  activity: Activity;
}

export type NoticeLevel = 'info' | 'success' | 'warn' | 'alert';

export interface Notice {
  id: string;
  level: NoticeLevel;
  text: string;
  agentId?: string;
  roomId?: string;
  at: number;
}

/**
 * 服务器通过 SSE 在 GET /api/stream 上发送的消息。
 * 每条消息都以命名的 SSE 事件到达（`event: snapshot|feed|notice`），其 `data` 是 `data` 的 JSON。
 * 连接时，服务器会发送一个完整的 `snapshot` 和一个包含最近条目的 `feed`。
 */
export type ServerMessage =
  | { type: 'snapshot'; data: OfficeSnapshot }
  | { type: 'feed'; data: FeedItem[] }
  | { type: 'notice'; data: Notice };

/** GET /api/agents/:id 的响应 */
export interface AgentDetail {
  agent: AgentInfo;
  /** 更长的历史（最多约 200 条），从旧到新。 */
  history: Activity[];
}

// ------------------------------------------------------------------ Claude Code 的 mod

/**
 * GET /api/mod/summary 的响应：Claude Code 的 mod（mod/officecrew）在提示符下方那行
 * "precisa de você" 和 /officecrew 命令所需的最少内容。只有真实 agent（演示模式除外）
 * 且在场的（不含已结束或已交付的）；带 `?session=`（和 `?account=`）时，不含提问者自己
 * 的会话：即它的主 agent 和各个子 agent。
 */
export interface ModSummary {
  /** 正在使用的 OfficeCrew 版本。 */
  version: string;
  /** 在场的 agent 数，以及其中有多少正在工作。 */
  agents: number;
  working: number;
  /** 需要你的人，从等得最久的到等得最短的。 */
  waiting: ModWaitingAgent[];
}

export interface ModWaitingAgent {
  /** = AgentInfo.id。 */
  id: string;
  name: string;
  /** 房间（项目）的显示名。 */
  room: string;
  /** = AccountInfo.id。 */
  account: string;
  /** PT-BR 原因（AgentInfo.waitingFor），例如 "aprovar uma permissão"。 */
  waitingFor: string;
  /** 从什么时候开始等待（epoch ms）。 */
  since?: number;
  /** 是否有可以通过办公室回复的权限请求（AgentInfo.permission）。 */
  answerable: boolean;
}

// ------------------------------------------------------------------ terminal

/**
 * 如何展示一次工具调用的 `input`：
 * - command: shell 命令；diff: "- 旧" / "+ 新" 行（Edit/Write）；json: 原始参数；text: 自由文本。
 */
export type TerminalInputKind = 'command' | 'diff' | 'json' | 'text';

/**
 * 终端里的一条记录：从 JSONL transcript 重建的会话对话，
 * 采用 Claude Code 显示它的格式。所有文本都已脱敏并截断。
 * 条目只会被追加（从不修改）：工具的结果稍后到达，成为一条通过 `toolUseId`
 * 指向对应 'tool' 的 'result' 条目。
 */
export type TerminalEntry =
  /** 用户提示词或斜杠命令（例如 "/model"）。 */
  | { kind: 'user'; id: string; at: number; text: string }
  /** agent 的回复文本（markdown）。 */
  | { kind: 'assistant'; id: string; at: number; text: string }
  /** 推理块；当 transcript 只保存签名时 `text` 缺省。 */
  | { kind: 'thinking'; id: string; at: number; text?: string }
  /**
   * 工具调用。`id` = tool_use 的 id。`title` 采用 Claude Code 风格："Bash(npm test)"、
   * "Read(server/index.ts)"。`input` = 相关参数（命令、diff……），有时。
   */
  | { kind: 'tool'; id: string; at: number; tool: string; title: string; input?: string; inputKind?: TerminalInputKind }
  /** 工具的结果。`truncated` = 文本被截断（结果太长）。 */
  | { kind: 'result'; id: string; at: number; toolUseId: string; text: string; error?: boolean; truncated?: boolean }
  /** 会话事件：压缩、中断、后台结果、API 错误…… */
  | { kind: 'system'; id: string; at: number; text: string; detail?: string; level?: 'info' | 'warn' | 'error' };

/** 终端流中的 `init` 事件：最近的对话（替换客户端已有的一切）。 */
export interface TerminalInit {
  agentId: string;
  /** 从旧到新。 */
  entries: TerminalEntry[];
  /** 还有更早的对话没有加载（transcript 比读取的窗口更大）。 */
  truncated: boolean;
}

/**
 * 终端流（Server-Sent Events）在 GET /api/agents/:id/terminal。
 * 连接时（以及每次重连，或 transcript 被截断/替换时）会收到一个 `init`；
 * 之后是带有新条目的 `append`。流建立前的错误用 JSON `{error}` 回复：
 * 403（功能关闭或访问不是本地），404（agent/transcript 未知），
 * 429（打开的终端过多）。
 */
export type TerminalMessage = { type: 'init'; data: TerminalInit } | { type: 'append'; data: TerminalEntry[] };

/**
 * 终端历史中的一个最近会话（打开或已结束），在
 * GET /api/sessions/recent。已结束会话的对话通过 GET /api/sessions/:conta/:sessionId/terminal
 * 以与 agent 终端相同的协议（TerminalMessage）获取。
 */
export interface RecentSession {
  /** = AccountInfo.id。 */
  account: string;
  /** 会话的工具；缺省 = 'claude'。 */
  provider?: Provider;
  sessionId: string;
  /** 项目路径（transcript 前几行的 `cwd`）；无法确定时缺省。 */
  project?: string;
  /** `projects/` 中项目文件夹的名称（编码后的 cwd），用于 `project` 缺失时。 */
  projectDir: string;
  /** 与 agent 相同的标题规则：/rename > agent 名 > 自动标题 > 最后一条提示词（或第一条）。 */
  title?: string;
  /** 第一条和最后一条带时间的活动（epoch ms）；末尾若没有时间，`lastAt` 取文件的 mtime。 */
  firstAt?: number;
  lastAt: number;
  /** transcript 大小（字节）。 */
  size: number;
  /** 会话仍然是打开的：`agentId` 是它在办公室里的主 agent。 */
  open: boolean;
  agentId?: string;
}

// ------------------------------------------------------------------ 交付

/** 交付附件的类型，用于选择查看器。 */
export type DeliveryAttachmentKind = 'image' | 'pdf' | 'video' | 'page' | 'text' | 'file';

/** agent 交付的文件（SendUserFile、回复中的链接），或工作结束时截取的屏幕截图。 */
export interface DeliveryAttachment {
  /** 用于 GET /api/deliveries/file/:id 的不透明 id（绝不是路径）。 */
  id: string;
  name: string;
  kind: DeliveryAttachmentKind;
  /** agent 的说明文字（SendUserFile）或 "Tela capturada"。 */
  caption?: string;
  /** 来自对话内部的屏幕截图（不是电脑上的文件）。 */
  capture?: boolean;
}

/**
 * 一次交付：agent 工作过（用过工具）并作答的一个请求的结束。由 transcript 拼装
 * （server/deliveries/deliveries.ts），按 BA 收到的方式呈现：标题、摘要、请求和附件。
 */
export interface DeliveryInfo {
  /** "<conta>:<sessão>:<请求条目>"。 */
  id: string;
  account: string;
  provider?: Provider;
  sessionId: string;
  /** agent 仍在办公室里（用于头像和"打开终端"）。 */
  agentId?: string;
  /** agent 的名字（办公室里的那个）或会话标题。 */
  agentName?: string;
  project?: string;
  /** 请求的内容（一行）。 */
  request: string;
  /** 回复的第一句，不含 markdown。 */
  headline: string;
  /** 通俗语言写的一段（回复的最后一段），有时。 */
  summary?: string;
  /** 完整回复（markdown）。 */
  text: string;
  startedAt: number;
  finishedAt: number;
  /** 该请求中使用的工具数和修改的文件数。 */
  tools: number;
  edited: number;
  attachments: DeliveryAttachment[];
}

export interface DeliveriesResponse {
  deliveries: DeliveryInfo[];
}

/** GET /api/sessions/recent 的响应：从最新活动到最旧的。 */
export interface RecentSessionsResponse {
  sessions: RecentSession[];
  /** 列表的时间窗口（天）和会话数上限。 */
  days: number;
  limit: number;
  /** 窗口起止（本地日历 `YYYY-MM-DD`）。缺省 = 最近 `days` 天。 */
  from?: string;
  to?: string;
}

// ------------------------------------------------------------------ 通过办公室回复

/** Claude Code 为一个请求建议的"始终允许"规则（hook 的 permission_suggestions）。 */
export interface PermissionSuggestionInfo {
  /** 在 hook 收到的列表中的位置：决策时就返回它（hook 会应用原来的建议）。 */
  index: number;
  /** Claude Code 权限格式的规则，例如 "Bash(npm test:*)"。 */
  rules: string[];
  /** 规则保存的位置：'session'、'localSettings'、'projectSettings' 或 'userSettings'。 */
  destination: string;
}

/**
 * 一个可以通过 OfficeCrew 回复的待处理权限请求：Claude Code 的 PermissionRequest hook
 * （mod/officecrew-permissoes/hooks/permission-hook.mjs）登记它并等待决策。只有在本地绑定（与终端相同的
 * 限制）且打开了某个 OfficeCrew 页面时才存在。
 * 放进 snapshot 时不带 `input`（完整参数只通过 GET /api/permissions/:id 输出，且需要本地
 * 访问）；演示模式的虚构请求则自带它。
 */
export interface PermissionRequestInfo {
  id: string;
  /** 发起请求的工具；缺省 = 'claude'。 */
  provider?: Provider;
  /** 原始工具名（例如 "Bash"、"Edit"、"mcp__github__create_issue"）。 */
  tool: string;
  /** Claude Code 风格的标题："Bash(npm test)"、"Edit(src/app.ts)"。已脱敏并截断。 */
  title: string;
  /** PT-BR 摘要（例如 "Rodando os testes"）以及活动的图标。 */
  text: string;
  icon: string;
  /** 参数（命令、diff、JSON……），已脱敏并截断。 */
  input?: string;
  inputKind?: TerminalInputKind;
  /** OfficeCrew 尚未显示的一个子 agent 的请求：它的类型（例如 "Explore"）。 */
  subagent?: string;
  /** 可以随批准一起应用的"始终允许"规则。 */
  suggestions?: PermissionSuggestionInfo[];
  /**
   * AskUserQuestion 请求：各个问题，用于通过办公室回答（决策 `answer`）。也会放进
   * snapshot（没有它们，卡片就没有内容可显示）。
   */
  questions?: AskQuestion[];
  /** 同一 agent 在这个请求之后排队的其他请求。 */
  queued?: number;
  createdAt: number;
  /** hook 放弃等待、请求只在终端里生效的时间。 */
  expiresAt: number;
}

/**
 * 对一个 AskUserQuestion 问题的回答，按位置（AskQuestion.index 和选项的 `index`）：hook 会把
 * 位置换回它从 Claude Code 收到的原始文本（页面只能看到脱敏并截断后的文本）。
 */
export interface PermissionAnswer {
  /** AskQuestion.index。 */
  question: number;
  /** 所选选项的位置（没有 multiSelect 时只有一个）。 */
  options?: number[];
  /** 自由文本（"Outro"）。没有 multiSelect 时，用它代替一个选项。 */
  other?: string;
}

/** POST /api/permissions/:id/decision 的请求体（来自页面）。 */
export interface PermissionDecision {
  /**
   * allow = 批准；deny = 拒绝；terminal = 把请求退回终端（hook 不做决策直接退出）；
   * answer = 回答 AskUserQuestion 的问题（`answers`）。
   */
  behavior: 'allow' | 'deny' | 'terminal' | 'answer';
  /** 拒绝：转交给 agent 的原因。 */
  message?: string;
  /** 拒绝：中断 agent（它会停下并等你）。 */
  interrupt?: boolean;
  /** 批准：同时应用这个位置对应的建议（PermissionSuggestionInfo.index）。 */
  suggestion?: number;
  /** 回答（`answer`）：每个问题一条。 */
  answers?: PermissionAnswer[];
}

// ------------------------------------------------------------------ 通过办公室发消息

/**
 * 页面发给 agent 的一条消息的状态（GET /api/messages/:id）：
 * queued = 等待会话拉取；sent = 会话已拉取并正在投递；delivered = 已进入会话（或
 * 进入它的队列，如果 agent 正忙）；failed = 没有进入（`error` 说明原因）。
 */
export type OutboxStatus = 'queued' | 'sent' | 'delivered' | 'failed';

export interface OutboxMessage {
  id: string;
  /** 收件人的 AgentInfo.id（始终是一个主 agent）。 */
  agentId: string;
  status: OutboxStatus;
  error?: string;
  createdAt: number;
  /** 最后一次状态变化。 */
  updatedAt: number;
}

/** 交互式终端的状态（OfficeSnapshot.meta.pty）。 */
export interface PtyStatus {
  enabled: boolean;
  /** 为什么被关闭。 */
  reason?: string;
}

/** OfficeCrew 打开的交互式终端（服务器端 node-pty，浏览器端 xterm.js）。 */
export interface PtyInfo {
  id: string;
  /** Claude Code 的 PID：对应的 agent 是 `${account}:${pid}`（= agentId）。 */
  pid: number;
  cwd: string;
  account: string;
  agentId: string;
  /** 接管的会话（`claude --resume`），当终端接管了一个已存在的会话时。 */
  resumed?: string;
  /** 这个终端接管的 agent（已结束进程的旧 id）。 */
  fromAgent?: string;
  startedAt: number;
  exitedAt?: number;
  exitCode?: number;
}

/** 投递给 officecrew-mensagens 插件的消息（POST /api/mod/inbox）。 */
export interface InboxMessage {
  id: string;
  /** 文本按输入时的样子：插件把它发给会话，就像你自己输入的一样。 */
  text: string;
}

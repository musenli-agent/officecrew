# OfficeCrew 服务器

纯 Node（无运行时依赖）。监视本机所有账户下 Claude Code **已打开**的会话，维护办公室模型并通过 SSE 广播全部内容。

```
npm run dev      # 服务器 + Vite（middleware，HMR），http://127.0.0.1:8181
npm run build && npm start   # 生产：提供 dist/client
```

## 数据源（只读）

| 内容 | 位置 |
| --- | --- |
| 已打开的会话和状态（忙/空闲/等待） | `<config>/sessions/<pid>.json`（+ PID 存活，Docker 之外） |
| 活动、任务、标题、数字 | `<config>/projects/<cwd>/<sessionId>.jsonl`（启动时读取最后约 1 MB；开头在后台读取） |
| 子 agent（包括 workflow 的） | `<config>/projects/<cwd>/<sessionId>/subagents/**/agent-*.jsonl` + `.meta.json` |
| 账户（邮箱、组织）和用量缓存 | `~/.claude.json`（默认账户）或 `<config>/.claude.json` —— 只读这些字段 |
| 实时用量（5 h 与每周） | `~/.officecrew/usage/<account>.json`，由 OfficeCrew 的 mod（`npm run mod:install`）或 `scripts/statusline-tap.mjs`（`npm run usage:install`）写入 |
| 账户快捷方式（`c`、`d`…） | `~/.zshrc`、`~/.bashrc`、`~/.zprofile`、`~/.bash_profile` 中的 `alias x='... claude ...'` 行 |

**Forks**（继承父级上下文的子 agent）：transcript 以一行 `fork-context-ref` 开头，其中包含父级 `Agent` 调用的副本
（与 `.meta.json` 相同的 `tool_use` id）及其结果（"Fork started…"），再加上 fork 的指令。解析器会忽略这份副本——否则
被继承的结果看起来就像子 agent 的结尾，fork 永远不会进入办公室——并把 `</fork-boilerplate>` 之后的文本作为它的需求。

## 等待 shell

状态 `shell`（见 `shared/types.ts`）指的是 agent 结束回合时仍有命令在后台运行。它来自登记项（`"status": "shell"`，
Claude Code 2.1.292+，不计 monitors）；在不写入 `shell` 的版本中，登记项为 `idle` 且存在后台 Bash、12 小时内无通知，
则变为 `shell`。

`sources/shells.ts` 按会话（主 agent 和子 agent）跟踪发布在 `AgentInfo.shells` 中的 `ShellJob`：带 `run_in_background`
的 Bash（其 id 变成 tool_result 的 `backgroundTaskId`）、仍无结果的前台 Bash（`background: false`；会话等待批准期间它会
从原地消失）和 `Monitor`（`kind: 'monitor'`）。终止：`<task-notification>`（`queue-operation`/`enqueue` 行、user 消息或
附件）匹配 `task-id` 或 `tool-use-id`；`TaskStop`/`KillShell`/`KillBash`；回合结束/中断（前台）；`/clear` 或会话关闭；
早于当前进程的 job（会话被恢复）或超过 24 h 的 job。后台 shell 的结束会变成活动 `tool: 'ShellDone'`（`error` = 失败/
被中断；世界会为此庆祝或惋惜）并产生一条提示；当状态为 `shell` 时，气泡是 "⏳ Esperando o shell: <rótulo>"
（`tool: 'ShellWait'`）。

## 办公室里的 GitHub

`sources/github.ts` 在 transcripts 中找出 GitHub 事件，不需要 token 也不需要网络（在 Docker 中可用）：解析器保存相关
调用（含 `git push`/`gh pr create|merge|checks`/`gh run watch|view`/`gh release create` 的 Bash，已去掉 heredoc 并
拆分串联命令，以及 GitHub 的 MCP 服务器工具）并读取它们的结果：

- **首选来源：** 由 Claude Code 自己写入的 `toolUseResult.gitOperation`（`{pr: {number, url, action:
  'created'|'merged'}, push: {branch}}`）；
- **命令输出：** `gh pr create` 的 URL `…/pull/<n>`；`gh pr merge` 既无错误也无失败迹象（且不带 `--auto`）；
  `To <远程>` 之后的 `abc..def  main -> main` / `* [new branch]` 行；`gh run watch|view` 的 `✓|X <branch> <workflow> · <id>`
  表头或 `completed with '<结论>'`，带结论的 `--json`/`--jq`，`gh pr checks`（tabs、摘要或 `--json`；挂起的不算）；
  `gh release create` 的 URL `…/releases/tag/<tag>`（草稿不算）；MCP 的 JSON；
- **退出码：** `gh run watch --exit-status` 或 `gh pr checks` 作为最后一条命令、无管道（否则退出码来自其他程序）—— 前台
  （"Exit code N"）或后台（`<task-notification>` 的摘要）。≥ 128（被杀）和 8（`gh pr checks` 挂起）不算。

出错、被阻止或被中断的命令不产生事件（只有红色的 CI 会用到错误）。信号 `github` 变成 `Office.githubEvent`：活动
`tool: 'GitHub'`（`shared/github.ts`），并且仅实时（初次加载从不，也不处理超过 2 分钟的行）产生提示和房间特效，发布在
`RoomInfo.effect`（`{kind: 'party'|'alarm', text, at, until, agentId}`）：庆祝（PR 打开/合并、release）持续 12 s；
警报（红色 CI）直到房间出现绿色 CI（会变成庆祝）或 10 分钟。Push 只提示。同一 CI 在 2 分钟内再次出现不会重复提示。

## API

| 路由 | 说明 |
| --- | --- |
| `GET /api/stream` | SSE：事件 `snapshot`、`feed`、`notice`（见 `shared/types.ts`）；每 15 s 一次 ping |
| `GET /api/snapshot` | 当前的 `OfficeSnapshot` |
| `GET /api/agents/:id` | `AgentDetail`（最多 200 条活动的历史） |
| `GET /api/agents/:id/terminal` | 终端 SSE：事件 `init` 和 `append`（`TerminalMessage`）；仅在本地绑定下可用（见下文） |
| `PUT /api/agents/:id/character` | 项目角色：`{name, seed, parts}`（见下文）；`200 {ok}`、`400`、`404`（不是已打开会话的主 agent）、`409`（名称已被占用）；仅本地访问可用 |
| `DELETE /api/agents/:id/character` | "回到随机抽取"：删除房间的角色；`200 {ok}` 或 `404`；仅本地访问可用 |
| `GET /api/sessions/recent` | `RecentSessionsResponse`：所有账户最近 7 天的会话（最多 150 个）；与终端相同的限制 |
| `GET /api/sessions/:conta/:sessionId/terminal` | 历史中某个会话对话的 SSE（与终端相同的协议）；同样的限制 |
| `GET /api/stats?day=AAAA-MM-DD&tz=<IANA>&source=real\|demo` | "Meu dia"的 `DayStatsResponse`（见下文）；默认：今天、服务器时区、演示已开启且当天是今天则用演示 |
| `GET /api/stats/days?tz=<IANA>` | `StatsDaysResponse`：有真实数据的天（以及演示的，若开启），最新的在前 |
| `GET /api/timeline/days` | `{recording, days:[{day, bytes, from, to}]}`：为 timelapse 录制过的天，从最新到最旧 |
| `GET /api/timeline/:dia` | 当天的文件（`AAAA-MM-DD`）以 JSONL 返回（`application/x-ndjson`，接受时压缩为 gzip）；日期无效 400，无录制 404 |
| `GET /api/health` | `{ok, version, demo, docker, terminal, permissions, messages, updates:{state, latest, available}, sources, accounts:[{id, usageStatus}]}` |
| `POST /api/demo` | `{enabled: boolean}` 开启/关闭模拟 agent（与真实 agent 混合） |
| `GET /api/mod/summary?account=&session=` | 供 Claude Code 的 mod 使用的 `ModSummary`：`{version, agents, working, waiting:[{id, name, room, account, waitingFor, since, answerable}]}`，不含演示，也不含提问者所在的会话（见下文） |
| `GET /api/updates` | `{version, ...UpdateStatus}`：使用中的版本以及新版本检查的结果（见下文） |
| `POST /api/updates/check` | "立即检查"：查询 GitHub（最多每 30 s 一次）并返回 `{version, ...UpdateStatus}` |
| `/api/world/*` | OfficeCrew World（账户、角色和楼宇；默认关闭，`OFFICECREW_WORLD=1` 与 `OFFICECREW_WORLD_URL` 开启）：仅通过本地端口且 `Host` 为本地；见下文 |
| `POST /api/permissions` | （hook）登记一个权限请求：`201 {id, expiresAt}` 或 `200 {skip}`；仅在本地绑定下可用（见下文） |
| `GET /api/permissions/:id/wait` | （hook）最长 25 s 的 long-poll（`?timeout=` 以秒为单位）：`{status: 'pending' \| 'decided' \| 'released', ...}` |
| `GET /api/permissions/:id` | （页面）带参数的请求详情（含 `input` 的 `PermissionRequestInfo`） |
| `POST /api/permissions/:id/decision` | （页面）`PermissionDecision`：`{behavior: 'allow' \| 'deny' \| 'terminal' \| 'answer', message?, interrupt?, suggestion?, answers?}` |
| `POST /api/messages` | （页面）`{agentId, text}`：向主 agent 发送一条消息；`201 OutboxMessage`；仅在本地绑定下可用（见下文） |
| `GET /api/messages/:id` | （页面）消息状态（`OutboxMessage`：`queued` \| `sent` \| `delivered` \| `failed`） |
| `POST /api/mod/inbox` | （plugin `officecrew-mensagens`）`{session, account?}`：标记会话在线并投递 `{messages: InboxMessage[]}` |
| `POST /api/mod/inbox/ack` | （plugin）`{session, results: [{id, ok, error?}]}`：确认每条消息已投递（或失败） |

快照（SSE 和 `GET /api/snapshot`）在 `recent` 中只带每个 agent 最近 8 条活动；最多 200 条的历史（包括长 transcript 的
开头，在后台读取）来自 `GET /api/agents/:id`。

边界（`http/guard.ts`，适用于 API、静态文件和 Vite）：`Host` 必须是 `localhost`/`*.localhost`、一个 IP 或
`OFFICECREW_ALLOWED_HOSTS` 中的名称（防止 DNS rebinding）→ 否则 403；`/api/*` 上的 `POST` 要求
`Content-Type: application/json`（415）以及同源或本地的 `Origin`（403），以防 CSRF。JSON 响应带 `nosniff` 和
`Cross-Origin-Resource-Policy: same-origin`，没有 CORS。

## 新版本

`updates/checker.ts` 查询 `GET https://api.github.com/repos/<所有者>/<名称>/releases/latest`，无 token，启动 5 s 后
查询，之后每 6 h 一次（失败后 1 h）。仓库来自 `package.json` 的 `repository` 字段（fork 只需改这个字段）。查询会把上一次的
ETag 作为 `If-None-Match` 带上，因为 304 响应不消耗无 token 时每小时 60 次的限额。结果（`repo`、`checkedAt`、`etag`、
`latest`、`url`、`publishedAt`）保存在 `<dataDir>/updates.json`，这样重启不会在时间到之前重复查询。tag 必须遵循 semver
（`v1.2.3` 或 `1.2.3-beta.1`）并与 `package.json` 的版本比较。响应：404 = 没有 release（`ok` 但无 `latest`）；
403/429 = GitHub 限额（`error`）。失败时，最后已知的 release 继续有效。状态进入快照的 `meta.updates`
（`shared/types.ts` 中的 `UpdateStatus`），并在变化时重新发布快照。release 链接只有在属于 GitHub 上的本仓库时才会通过。
发现新版本时在日志里提示一次。`OFFICECREW_UPDATE_CHECK=0` 关闭（`state: 'off'`，不查询）。

每个版本在 `CHANGELOG.md` 中都有自己的章节；如果 `package.json` 的版本没有对应章节，测试会失败，而 `npm run release`
（`scripts/release.ts`）会用该章节文本作为说明创建 tag 和 release。

## 终端

`GET /api/agents/:id/terminal`（`http/terminal.ts`）广播会话的对话——提示、回复、工具和结果，与 Claude Code 显示的一样
——由 `sources/terminal.ts` 从 transcript 组装，敏感信息打码、文本截断。连接时（以及每次重连）先发一个 `init`，含
transcript 最后约 4 MB 中最近 500 条记录（若有对话被排除则 `truncated: true`）；之后每 400 ms 轮询一次，发送带新记录的
`append`。transcript 被截断/替换或更换（同一进程中的 `/clear`）= 重新发 `init`；文件消失 = 继续尝试。演示的 agent 没有
transcript：虚构的对话来自 `shared/demo/terminal.ts`（每 500 ms 更新）。每 15 s 一次 ping，最多同时 8 个终端，累计超过
8 MB 的客户端会被断开。在终端底栏输入的内容会作为消息发送（见
[通过办公室发送消息](#mensagens-pelo-escritório)）；流本身仍然只读。

该功能只在**本地绑定**（`config.ts`、`terminalOffReason`）下存在，因为它显示整段对话：

- Node：`OFFICECREW_HOST` 为 loopback（127.0.0.0/8、`::1`、`localhost`）；`0.0.0.0`、`::` 或网络 IP 会关闭它；
- Docker：进程总是在容器内监听 `0.0.0.0`，所以起作用的是在宿主机上发布的端口 `OFFICECREW_BIND`
  （`docker-compose.yml` 会把同一个值传给容器）：loopback 则开启；缺失、为空或任何其他值则关闭；
- `OFFICECREW_TERMINAL=0` 始终关闭；端口暴露时没有任何变量能开启终端。

此外，每个请求都需要本地 `Host`（`localhost`、`*.localhost`、127.x 或 `[::1]`）：网络 IP 和 `OFFICECREW_ALLOWED_HOSTS`
中的名称（代理、隧道）会收到 403。状态出现在快照的 `meta.terminal` 和 `/api/health` 的 `terminal` 中。流开始前出错会
返回 JSON `{error}`：403（已关闭或访问不是本地）、404（agent 或 transcript 未知）、405（方法不是 `GET`）、429（终端过多）
和 500（transcript 无法读取）。

## 时间线（timelapse）

`history/timeline.ts` 把办公室录到 `<OFFICECREW_DATA_DIR>/timeline/AAAA-MM-DD.jsonl` 供客户端的 timelapse 使用
（服务器本地日；Docker 中为 `/data/timeline`）。格式与重建在 `shared/timeline.ts`；每行一条记录：

- `{"t":"k", at, v, every, boot?, rooms, agents, accounts}`：**关键帧**，完整状态。它开启每个文件，每 5 分钟重复一次
  （`every`），并标记服务器启动；
- `{"t":"d", at, rooms?, agents?, accounts?}`：**增量**，只含变化的部分（房间和账户为 `[id, 对象 | null]`；agent 为
  `[id, 变化的字段 | null]`，`null` = 离开的字段或 agent）；
- `{"t":"end", at, reason?}`：服务器停止（`SIGTERM`/`SIGINT`）或当天达到上限（`reason: "limit"`）。

`Hub` 的每个新快照（`hub.onSnapshot`，也就是 `Office` 每次有变化的 commit）都会进入，节流 1 s，且只在 player 绘制的
东西发生变化时才写。每个 agent：id、kind、parentId、房间、名称、look、角色、账户、状态（含 `statusSince`）、waitingFor、
活动（`kind`、`icon`、`text`、`at`、`tool`、`error`）、种子、background、标题和精简的 shells（不含命令）；演示模式
（`demo:`）的 agent、房间和账户带 `demo: true`。账户不含邮箱、组织和文件夹。不含 transcript：这与 `/api/snapshot` 的
暴露相同，因此这些路由在任何绑定下都可用。

- **限制：** 单日超过 20 MB 后，增量改为每 15 s、关键帧每 15 min；超过 30 MB 后，停止直到跨日。
- **保留：** 最近 7 天（含今天）；只删除 `AAAA-MM-DD.jsonl` 文件。
- **磁盘故障：** 绝不使服务器崩溃：日志一条提示，1 分钟后重试，以关键帧重新开始。
- **空缺：** 超过约 1.5× `every` 没有任何记录（或 `end` 之后），player 显示 "sem dados"。
- `OFFICECREW_TIMELINE=0` 关闭录制（路由仍会提供已录制的天）。

URL 中的日期只接受合法日期的 `AAAA-MM-DD`，文件路径只由它拼成（不允许 `..`、编码的斜杠或空字节）。
`scripts/demo-timeline.ts`（`npm run demo:timeline`）使用同一个录制器，带模拟时钟和 `DemoSimulator`，用来生成只有虚构
数据的整天。
## Meu dia（当天统计）

`history/daystats.ts` 每 1 s 采样一次办公室快照，并把 agent 交给 `shared/daystats.ts` 的纯跟踪器，它按 agent 累计从上
一次采样起处于当时状态（`working`、`waiting`、`shell`、`idle`；`done` 和 `offline` 不计）的时间，区间在 `statusSince`
处切分。两次采样间隔超过 2 分钟（服务器停止、电脑睡眠）不计。等你的时间是连续的 `waiting` 片段（少于 3 s 的不进入
排名）；"有人等待的墙钟时间"合并所有 agent 的区间。

- **计数：** `AgentStats` 按 agent 累计，所以只计超过已见最大值的部分（重读被重写的 transcript 不会重复计）。已存在的
  agent（启动、`/resume`）在前 20 s 内成为基线（启动时 90 s，此时长 transcript 的开头正在后台读取）；在观察期间诞生的
  子 agent 和新会话（或 `/clear`）从零开始计。单次采样中不可能的跳跃（超过 60 个工具或 5 M tokens）视为重读。出现在旧
  agent 上的成本是会话总量：只作为参考。Prompt 来自服务器启动之后的活动 `prompt`；任务来自已完成数量的增量。消失后
  又回来的 agent 保留基线 6 h。
- **按 UTC 对齐的 1 小时桶**（按房间、按账户以及在场者：会话和子 agent），按服务器时区的日期文件保存。请求的日期在
  查询时按浏览器的 `tz` 时区组装：在 Docker（UTC）中，面板的日期仍然从用户的午夜开始。
- **文件：** `<dataDir>/stats/AAAA-MM-DD.json`（`StatsDayFile`，版本 1），每 30 s 以及结束时写入（临时文件 + `rename`）；
  启动时加载昨天和今天，为其余文件建立索引，并删除超过 30 天的（每天跨日时再做一次）。无法读取的文件变成
  `.corrupt`，当天重新开始；磁盘错误只产生日志提示。
- **演示：** id 为 `demo:` 的 agent 从不进入真实数据。开启演示时有一个单独的桶，只在内存中，预置了从昨天到现在的虚构
  历史（`shared/demo/daystats.ts`）并实时更新。
- **暴露：** 只有聚合数字以及项目、账户和 agent 名称（与 `/api/snapshot` 相同），所以这条路由没有终端的本地绑定限制。
  错误：400（`day` 不符合 `AAAA-MM-DD` 格式、日期不存在、日期在未来、参数重复、`tz` 或 `source` 无效）、404（无数据、
  超出保留期或演示已关闭）、405。

静态文件（`http/static.ts`）：`/bundle/*`（带 hash 的 Vite 输出，`build.assetsDir`）使用 1 年的 `immutable` 缓存；
其余（`index.html`、`/assets/*` 下的 `client/public`）使用 `no-cache` + `ETag`/`Last-Modified`（304）。

## 会话历史

`sources/history.ts` 按需列出每个账户一级 transcript `<config>/projects/*/<sessionId>.jsonl`（文件名为 UUID 格式；子
agent 不在其中）中最近 7 天修改过的 150 个最新文件。每个文件只读前 64 KB（项目 = 第一行携带的 `cwd`、第一个活动、第一个
prompt）和后 64 KB（标题和最后一个活动；若那里没有任何标题行，则在最后 512 KB 中查找），异步读取，并按路径缓存直到
mtime 和大小变化。标题遵循 agent 的标题（`custom-title`/`custom-title.json` > `agent-name` > `ai-title` > `last-prompt`），
都没有时就是第一个 prompt。已打开的会话（办公室中该账户和 `sessionId` 的主 agent）返回时带 `open: true` 和 `agentId`；
没有任何带时间行的已结束会话会被省略。列表从最新活动到最旧。

`GET /api/sessions/:conta/:sessionId/terminal`（`http/sessions.ts`）使用与 agent 终端相同的读取器
（`TerminalStreams.attachSession`：`init` 含最后约 4 MB 中最近 500 条记录，之后 `append`，轮询 2 s 以防会话被恢复）并
计入 8 个终端的上限。校验：账户必须是已知的（404），id 必须是 UUID 格式（400），文件（解析链接后，`realpath`）必须位于该
账户的 `projects/` 文件夹内（404）；无法解码的片段返回 400。两条路由都需要与终端相同的限制（功能开启且 `Host` 为本地，
否则 403）且只接受 `GET`（列表也接受 `HEAD`；否则 405）。
## 通过办公室回复

Claude Code 的 `PermissionRequest` hook（`mod/officecrew-permissoes/hooks/permission-hook.mjs`，`matcher: "*"`：通过
Claude Code 2.1.287+ 的 `officecrew-permissoes` plugin，或由 `npm run hooks:install` 安装到 `<账户>/settings.json`）与
终端的权限对话框**同时**运行：先回复的生效。在后台子 agent 中，Claude Code 先运行 hook，只有它退出后才显示对话框。hook
发送请求（`session_id`、`agent_id`/`agent_type`、`cwd`、`tool_name`、文本被截断的 `tool_input`、`permission_suggestions`
以及 `timeout_ms` 本身）并等待；收到 `decided` 时打印 `hookSpecificOutput.decision`（`allow`，带
`updatedPermissions` = 所选的原建议，或带 `message`/`interrupt` 的 `deny`）；收到 `released`、错误或超时时，不打印任何
内容就退出（以终端为准）。

问题（`AskUserQuestion`）走同一条路径。请求带上 `questions`（打码并截断，每个问题和选项的原始位置在 `index` 中；也会
进入快照），页面按位置用 `{behavior: 'answer', answers: [{question, options?, other?}]}` 回复。登记处会对照保存的原始
格式校验（每个问题一次；没有 `multiSelect` 时，一个选项或自由文本；`other` 最多 2.000 字符）并返回
`{status: 'decided', behavior: 'answer', answers}`；hook 用 stdin 中的原文替换位置并打印 `allow`，其 `updatedInput` =
原始输入加上 `answers`（`{pergunta: "Rótulo A, Rótulo B, texto livre"}`，正如 hook 文档要求回答 `AskUserQuestion` 的
方式）。对问题返回简单的 `allow` 会被拒绝（400）；`deny` 有效。办公室无法完整显示的问题（超过 4 个，或没有有效的）不会
被改道（`unsupported-tool`）。

`permissions/registry.ts`（`PermissionRegistry`）：

- 只有在有页面通过本地 `Host` 连接（`Hub.localSize`）且会话已知时才接受请求（主 agent 通过 `session_id`；子 agent 通过
  `<session_id>:<agent_id>`，或带 `subagent` = 类型的主 agent）；否则
  `{skip: 'no-viewers' | 'unknown-session' | 'unsupported-tool' | 'too-many'}`（最多 32 个打开）；
- 在 `AgentInfo.permission` 中发布每个 agent 最旧的请求（不含 `input`，它只在详情中出现；`queued` = 后面还有多少在等待），
  并把 agent 置为 `waiting`；feed 中的活动 `PermissionRequest` 和"pede permissão"提示（与"precisa de você"去重）；
  批准/拒绝也会变成活动；
- 在以下情况释放 hook（`released`）：页面上的 `terminal`、hook 超时 + 5 s（`expired`）、8 s 内没有 hook 在等待
  （`orphan`）、agent 离开（`gone`）或直接在终端中回答（`answered`）：你在终端回答时 Claude Code 不会结束 hook，所以
  登记处会在 transcript 末尾找到该调用（`permissions/transcript.ts`：名称 + 参数签名，最近一条无结果的）并等待它的
  `tool_result`；找不到调用时，则是一个在会话登记处曾为 `waiting` 且已离开 3 s 的主 agent；
- 未被取走的决定保留 30 s；演示的请求（`demo:perm-…`）交给模拟器。

路由（`permissions/http.ts`）遵循终端的限制：没有 `ServerConfig.terminal` → 全部 403；`Host` 不是本地 → 403。guard 已经
要求 `POST` 带 JSON 和本地 `Origin`。错误：400（请求体、建议或回答无效）、404（请求未知、已交付或已过期）、405、409
（已回答）。

## 通过办公室发送消息

页面向主 agent 发送文本（`POST /api/messages`，通过 agent 抽屉或终端底栏），会话的 `officecrew-mensagens` plugin 取走它
（`POST /api/mod/inbox`，每 2 s）并用 `$.prompt.submit({ text, asUser: true })` 交付：模型读起来就像是你输入的一样。之后
它确认（`POST /api/mod/inbox/ack`）。plugin 细节见 [`mod/README.md`](../mod/README.md)。

`messages/registry.ts`（`MessageRegistry`）：

- **在线状态：** plugin 的每次提问都标记会话（具有该 `sessionId` 的主 agent，若带 `account` 则需相同）；在最多 10 s 内被
  看到过，agent 在快照中以 `canMessage: true` 出现。快照只在在线状态变化时改变；
- **队列：** 每个 agent 最多 5 条未完成消息（429）以及每条 20.000 字符；文本按输入原样传递，绝不出现在给页面的响应里，
  也不进日志，并在消息解决时丢弃；
- **状态：** `queued` → `sent`（plugin 取走）→ `delivered` 或 `failed`。`queued` 60 s 内未被取走、`sent` 30 s 内未确认
  或 agent 离开 = `failed`，并带原因。`delivered` = 已进入会话或其队列（agent 忙时，在它结束回合时进入）。已解决的保留
  10 分钟供 `GET` 使用；
- 已交付：agent 上出现活动 ✉️ "Mensagem pelo OfficeCrew"（详情打码并截断）；演示的 agent 收到虚构消息，约 1 s 内交付，
  没有真实会话。

路由（`messages/http.ts`）遵循终端的限制再加一把锁：`ServerConfig.messages` = 终端开启且 `OFFICECREW_MENSAGENS` 未关闭
（`0`、`false`、`off`、`no`）。关闭或 `Host` 不是本地 → 全部 403。`POST /api/messages` 的错误：400（请求体无效、文本为空
或过长）、404（agent 未知）、409（该 agent 无法接收：子 agent、已离开或会话未连接 plugin）和 429。状态进入快照的
`meta.messages` 和 `/api/health` 的 `messages`。

本机任何进程都能调用这些路由（和权限路由一样）：开启消息功能就等于接受本机上的程序可以向装有该 plugin 的会话输入内容。

## 项目角色

`PUT /api/agents/:id/character`（`http/app.ts`，规则在 `Office.setCharacter`）为主 agent `:id` 选择名称和外观，并保存为
它所在房间（规范化后的 cwd）的角色，在 `names.json` › `rooms` 中：`{name, look, seed, parts?, owner?, at}`。

请求体有三个字段：

- `name`：1 到 24 个字符，NFC，合并重复的空格，不含控制字符；
- `seed`：0 到 4294967295 的整数；
- `parts`：`shared/appearance.ts` 的部件，带枚举的样式和 `#rrggbb` 颜色。客户端在 `appearanceFromSeed(seed, {look})` 之上
  应用这些部件。

规则：

- 当主 agent 到达一个有角色的房间且名称空闲时，它以 `name`、`look`、`seed`、`parts` 和 `custom: true` 诞生。正在离开的
  不算，因为通常是同一个会话重新打开。如果名称不空闲，就照常随机抽取。
- 角色有所有者（`owner`，最后接收或保存它的 `sessionId`；`/clear` 会把所有者转给新会话）：不是所有者且已有保存名称的
  会话保留自己的名称，这样 OfficeCrew 重启不会更换身份，也不会在会话中途改变角色。
- 已选的名称会被保留：随机抽取不会分配它们，且不区分大小写。对在场者（包括演示的）的名字或其他房间的名字，`PUT`
  返回 `409`。
- `/clear` 保留角色，并且不会把所选名称写为新会话的随机名称。
- `DELETE` 删除房间的角色，agent 回到会话的随机名称和 id 对应的种子。
- 限制：与终端相同（本地绑定和本地 `Host`）。没有它则 `403`。子 agent、演示或未知 agent 返回 `404`。
- 60 天未使用的角色会消失，和名称一样。

## Codex

agent 来源（`sources/source.ts`）：`SourceSet` 合并 Claude Code 的（`ClaudeWatcher`）和——当存在 Codex 文件夹时——Codex
的（`sources/codex/`）；历史同理（`HistorySet`）。Codex 的 agent、账户、来源和历史会话带 `provider: 'codex'`（缺省 =
Claude Code）。Id：`<账户>:<threadId>`，`sessionId` = threadId。

- **账户**（`sources/codex/accounts.ts`）：`OFFICECREW_CODEX_DIRS`（替代）或 `CODEX_HOME` 和看起来像 Codex 的
  `~/.codex*`（`isCodexHome`：`thread-writer-locks/`、`archived_sessions/`、`config.toml`、`auth.json` 或 `sessions/AAAA/`，
  且没有 `projects/`，后者只有 Claude Code 会创建）。Codex 的文件夹永远不会变成 Claude Code 账户。`auth.json` 和
  `config.toml` 从不被读取；套餐来自 `rate_limits.plan_type`。
- **已打开的会话**（`sources/codex/files.ts`、`source.ts`）：`thread-writer-locks/<threadId>.lock` 存在 3 s 以上（快速的
  维护锁不算；锁从不被打开）。有锁无 rollout = 已打开但空的会话：锁不说明文件夹，所以主 agent 只有在 rollout（首个 prompt
  时创建）或 hook 给出 cwd 时才进入。锁和 rollout 均静止 8 h 且无 hook 事件 = 崩溃留下的锁。没有锁文件夹时：rollout 在
  最近 30 分钟内被修改。hook 事件可让在线状态保持 60 s。
- **Rollout**（`sources/codex/rollout.ts`）：`sessions/AAAA/MM/DD/rollout-*-<threadId>.jsonl`（文件夹是创建日期；恢复的
  会话继续写旧文件）和 `archived_sessions/`，用 `FileTail` 读取。"paginated"（默认）和"legacy"格式；`.zst` 会被忽略并
  给出提示。状态由 `task_started`/`task_complete`/`turn_aborted` 决定；活动由 `item_completed` 决定
  （`CommandExecution` 类似 Bash、`FileChange`、`McpToolCall`、消息和推理）；tokens 不再重复累加缓存（在 Codex 中它已在
  条目内）；无成本；套餐用量来自 `token_count.rate_limits`（300 分钟窗口 = 5 h，10080 = 一周；`primary` 为 null 且有
  `rate_limit_reached_type` = `noQuota`），通过 `accounts.setUsage` 推送。子 agent = 带
  `source.subagent.thread_spawn.parent_thread_id` 的 thread；内部 thread（guardian、review、compact、memory）不在其中。
- **终端和历史**（`sources/codex/terminal.ts`、`history.ts`）：终端解析器按 agent 选择（`SourceSet.parserFor`）。
- **hook 事件**（`POST /api/codex/events`、`codex/http.ts`；hook 是 `mod/officecrew-codex/hook.mjs`）：仅限本地 `Host` 且
  通过 loopback 连接（Docker 之外）。它们进入来源的 `CodexLive.applyHookEvent`：按账户（通过 `codexHome` 文件夹）和
  `agent_id ?? session_id` 匹配（在 Codex 中，`session_id` 是**根** thread）。SessionStart 让 agent 出现，
  UserPromptSubmit/PreToolUse = 工作中（带当前活动），PermissionRequest = 等待（"aprovar um comando"），Stop = 空闲，
  SessionEnd 关闭。
- **通过办公室批准**（`permissions/*`、`permissions/codex.ts`）：同一个 `POST /api/permissions`，带 `provider: 'codex'`、
  `account` 和 `codexHome`；没有建议、没有问题、不查 transcript；Codex 请求中的 `interrupt` 或 `suggestion` = 400。hook
  最多等待 `~/.officecrew/codex-hook.json` 中的 `permissionTimeoutS`（默认 25 s），只打印 `allow` 或 `deny`（+`message`）。
  Codex 只在 hook 结束后才在终端显示批准。
- **消息**（`messages/*`、`messages/codex.ts`）：对 Codex 的 agent，用 `codex queue --thread=<id> --message=<texto>`，
  `CODEX_HOME` = 账户文件夹（在宿主机上）。Docker 之外由服务器运行该命令（`OFFICECREW_CODEX_BIN` 或 PATH 中的 `codex`）；
  在 Docker 中，宿主机的辅助程序（`npm run codex:bridge`）在 `POST /api/codex/bridge/poll` 取走并在 `/ack` 确认（与消息
  相同的限制）。`canMessage` = 有投递者（找到二进制，或最多 10 s 内见过辅助程序）。返回 0 = 进入会话队列
  （`delivered`）；Codex 在会话空闲时大约每 10 s 消费一次队列。

## OfficeCrew World

默认关闭且没有预置服务器：`OFFICECREW_WORLD=1` 与 `OFFICECREW_WORLD_URL` 一起才会开启（在你创建账户并进入之前，什么都
不会离开计算机）（离开计算机的内容：
`docs/world/privacidade.md`；如何改动：`shared/world/README.md`）。与 world 服务器的协议是 `shared/world/protocol.ts`
（唯一事实来源，含 `schema.json`）。这一侧在 `world/`：

- `settings.ts`：`<dataDir>/world.json` `{deviceId, token, email, access, player?, paused?, left?, updatedAt, theme?}`，
  模式 600 且原子写入。设备 token 只从这里出去，出现在调用 world 服务器时的 `Authorization: Bearer` 头和 WebSocket 的
  `hello` 中：绝不出现在浏览器、快照、日志或 URL 中。`theme`（"外观"中的选择，默认 `auto`）即使没有会话也保留（文件
  变成只有 `{theme}`）；`paused` 和 `left`（退出世界，总是伴随 `paused`）属于会话。
- `client.ts`：`/v1/*` 路由使用原生 `fetch`（15 s 超时，不跟随重定向，最多 256 KB 的响应逐字段拷贝；数据导出最多 8 MB
  且原样返回）。world 服务器的错误以 `{status, code}` 返回（维护期为 `503 maintenance`）；网络、超时和格式不符的响应
  分别得到 `world_unreachable`、`world_timeout` 和 `world_bad_response`。
- `altcha.ts`：注册和邮件请求的反机器人挑战，在这里用暴力方式（SHA-256）解决，每批 5.000 次尝试，并在这之后把执行权
  交还事件循环。
- `service.ts`：账户（一次一个操作）。`/v1/me` 最多每 30 s 重读一次（或带 `?refresh=1`），在等待名单中则每 30 分钟自动
  重读一次（`waitingPollMs`；不阻止进程退出的 timer），好让批准无需点击就能到达快照；带 token 的路由收到 world 服务器
  的 401 会删除这里的会话（`lastError: session_expired`）；重新登录会撤销前一个设备；退出即使服务器无响应也会删除
  `world.json`。`lastError` 只带已知代码（`shared/world/api.ts` 中的 `worldLastError`）：网络和超时变成 `network`，
  界面不认识的其余错误变成 `unknown`。暂停、恢复和退出世界在一个队列中发往 world 服务器（按请求顺序）；无响应的恢复
  （网络、超时、429、5xx）会按上行重连的等待时间（2 s 到 60 s）重试，直到成功或楼宇再次被暂停。删除账户（阶段 6）：
  代码来自 `POST /v1/me/delete`；`POST /v1/me/delete/confirm` 被接受后（或收到 `goodbye: deleted`），关闭上行并等待，
  删除整个 `world.json`（连同主题，`store.erase`）和最后一次发送，状态变为无账户且 `lastError: account_deleted`。导出
  数据（`GET /v1/me/export`）只转发 JSON。
- `uplink.ts`：世界中的楼宇，通过 WebSocket（Node 的全局 `WebSocket`）在 `<OFFICECREW_WORLD_URL>/v1/socket`
  （`wss://`；`ws://127.0.0.1` 和 `ws://host.docker.internal` 仅限开发模式）。只有在账户已批准、角色已创建且终端限制
  开启时才连接；暂停或退出世界时，仅在 Mundo 场景打开期间（viewer 通过 `cityChanged` 通知）且不带任何 `uplink`（连
  `welcome` 的也不带）：只有 `hello`、`ping`/`pong` 和场景命令。发送 `hello`（`{v, version, build: {commit, dirty},
  locale, token}`），并在每次 `welcome` 时发送整个包；之后在办公室每次变化（`Office.onChange`）或每分钟投影
  （`shared/world/projection.ts`）并在有变化时发送：自首次变化起 3 s，每 5 s 最多一次发送。`{t: 'ping'}` 每 30 s
  （75 s 无响应则重连）。重连 2 s 到 60 s（翻倍，±25 %）。`goodbye`：`deploy` 重连（world 维护期间，每次 `hello` 都发
  `deploy`：等待增长到上限，只有 `welcome` 才归零）；`banned`、`suspended`、`update` 和 `other-device` 保持停止直到恢复
  （或重新打开）；`waiting`、`no_player` 和 `unauthorized` 保持停止直到会话变化，并通知账户（`service.goodbye`）；
  `deleted` 停止且账户删除会话。从 `welcome` 中只在内存中、且只用于状态地保存账户 id（`me.id`，按邮箱取资源时的
  subject）和楼宇自己的"未验证"标记（`building.unverified`，场景的 `area`/`area.patch` 也会更新它）。`uplink.ack
  {error: 'left'}`（账户已退出世界，在这里或在另一台电脑上）和 `/v1/me` 的 `left: true` 会写入 `left` 和 `paused`
  （`service.leftElsewhere`）：在 join 之前不发送任何包（连接只在场景打开时保留）。最后一次发送
  `{at, bytes, uplink, ack}` 保存在内存和 `<dataDir>/world-last-uplink.json` 中（模式 600；仅同一会话，退出时删除）。
  在连接、断开、暂停、恢复以及每次 ack 时通知快照（`markDirty`）。任务和压缩（`signals.ts`）由同一个 `Office.onChange`
  观察，每秒最多一次，无论是否连接；在办公室启动期间（`Office.isBooting`）不观察也不发送。
- `ids.ts`：世界的 id，只在内存中（每个房间 `f_` + 10 位十六进制，每个 agent `a_` + 8 位十六进制，`crypto.randomBytes`），
  每个 id 的生命周期为随机的 24 h ± 6 h；消失又回来（或 OfficeCrew 重启）会得到新 id。
- `tokens.ts`：楼宇今天和最近 7 个自然日的 tokens（输入 + 输出），来自 `real` 来源的"Meu dia"（演示从不进入），四舍五入
  到 2 位数字；过去的天保留，今天的每 15 s 重读。
- `theme.ts`：把所选主题解析为给包的取值（自动跟随办公室的日历，按服务器本地日期：Docker 中为 UTC）。`signals.ts`：
  每个 agent 当天完成的任务和新的压缩（`/clear` 不计）。
- `http.ts`：`/api/world/*` 路由（列表和格式在 `shared/world/api.ts`）。`http/app.ts` 只在本地端口且 `Host` 为本地的
  条件下提供它们（手机端口收到 403 `local_only`，即使登录也不行）；除 `status` 外，全部需要终端限制
  （403 `terminal_off`）；`OFFICECREW_WORLD_URL` 被拒绝时 409 `not_configured`；`OFFICECREW_WORLD=0` 时 404。错误：
  `{error: {code, message?, retryAfter?}}`，来自 world 服务器时带上它的状态和代码。楼宇相关：`PUT /api/world/theme`
  `{theme}`（有账户或没有都可以）、`POST /api/world/pause`（在响应前停止发送，如果 Mundo 场景未打开则关闭上行，并通知
  `POST /v1/me/building/pause`）、`POST /api/world/resume`（通知 `/resume` 并重连，或通过场景的连接发送整个包）、
  `POST /api/world/leave`（"退出世界"：写入 `left` 和 `paused`，像暂停一样停止发送，并在
  `DELETE /v1/me/building` 之后响应；若响应不好，则只保持暂停并返回该错误）、`POST /api/world/join`（"回到世界"：
  `POST /v1/me/building/join`，只有响应良好时才去掉 `left` 和 `paused` 并重开上行；这里的 404 不算完成；世界之外的
  `/resume` 会经过它，若未曾退出，它就是 `/resume`）以及 `GET /api/world/last-uplink`（`{at, bytes, uplink, ack?}` 或
  `{}`，和状态一样没有终端限制）。`GET /api/world/status` 增加 `building`（账户已批准且有角色）和 `theme`；不带
  `?refresh=1` 时从内存作答，并在过期后在后台重读 `/v1/me`。账户相关（阶段 6）：`POST /api/world/delete-account`
  （`202 {}`：代码发到邮箱）、`POST /api/world/delete-account/confirm` `{code}`（关闭楼宇并删除 `world.json` 后返回无
  账户状态）、`GET /api/world/export`（JSON 作为附件 `officecrew-world-dados.json`；和流一样只能通过自己的页面，因为会
  消耗当天配额；`HEAD` 不调用 world 服务器）以及 `PUT /api/world/visibility` 中可选的 `notifyInactivity`。

状态进入快照的 `meta.world`（`{enabled, configured, state, building?, scene?}`，不含账户信息；`building` =
`{connected, paused, floors, agents, lastUplinkAt?, left?, stopped?}`，其中 `connected` = 已点亮并在发送（仅场景的连接、暂停
状态不算），`stopped: true` 不带原因，原因只出现在状态里；`scene` = 有已批准账户和角色时为 `{available}`，在有终端限制且
没有 `banned`、`suspended`、`update`、`other-device` 或 `deleted` 导致的停止时 `available` 为真：即工具栏的 Mundo 按钮）
以及 `GET /api/access`（`world`）。构建会写入 `dist/build.json`（`{commit, dirty, builtAt}`，`scripts/build-info.mjs`；没有
git 时为 `unknown`；`OFFICECREW_BUILD_COMMIT`/`OFFICECREW_BUILD_DIRTY` 替代 git），由 `readBuildInfo()`（`build.ts`）在每次
上行连接时读取：`hello` 只带 `{commit, dirty}`。

### 世界场景：流与命令

城市（阶段 3）通过楼宇的同一条连接下发，且仅在浏览器打开 Mundo 场景时。`world/viewer.ts` 是 "viewer"；状态和规则在
`shared/world/scene.ts`（纯函数，浏览器可以使用同一份），几何在 `shared/world/city.ts`（唯一事实来源；world 服务器保存
精确副本）。

- `GET /api/world/stream`（SSE，与账户路由相同的限制，且只能通过自己的页面：来自其他主机的 `Origin` 或
  cross-site/same-site 的 `Sec-Fetch-Site` 收到 403 `local_only`）。最多 4 个打开（429 `too_many_streams`）。事件：连接时
  以及每次重新开始时（连接打开或断开、再次 `view`）发 `world.snapshot`（`shared/world/api.ts` 中的
  `WorldSceneSnapshot`：`{stream, connected, viewing, district?, me?, pos?, afk, chunks: [{chunk, rev, buildings}], players,
  minimap}`）：浏览器替换整个状态；之后 `world` 带城市每条消息的原样内容（`area`、`area.patch`、`players`、
  `player.join`、`player.leave`、`pos`、`minimap`、`afk`、`profile`、`notice`、`like.update`、`greeting`、`building`、
  `building.patch`），按顺序且已无 `rev` 跳跃；每 15 s `: ping`。累计超过 1 MB 的客户端会被断开（EventSource 会重连）。
- 第一个流（且连接已被接受）发送 `view`；最后一个关闭的流发送 `view.off`。每次在有打开的流时收到 `welcome`，再次发送
  `view`；每次掉线，本地的城市被遗忘并发出 `connected: false` 的快照。暂停或退出世界时，连接只在场景打开时存在：打开
  第一个流即连接（`hello`、`view`），关闭最后一个发送 `view.off` 并关闭；不会有任何 `uplink` 通过它发出。
- 状态规则：`area` 替换 chunk 和 `rev`（即使更小）；`area.patch` 仅在 `rev` = 上一个 + 1 时接受（带 `lot` 的项替换楼宇，
  不带 `lot` 的合并，`removed` 移除）；跳跃、未知 chunk 或不在本地的楼宇的部分项会请求 `resync {chunk}`（每个 chunk 最多
  每 5 s 一次）且该 patch 不通过；只保留我位置周围的 3×3 个 chunk（最后一个 `pos`、某个 `players` 中我的 id 或最后一个
  `move`）；`players` 只改动已存在的人（按 id）；`player.join` 替换资料；`afk` 持续到移动或转向、`view` 或 `profile`。
  全部只在内存中，日志里什么都没有。
- `POST /api/world/cmd` `{stream, cmds}` → `202 {sent}`：1 到 20 条命令，只有 `move`、`profile`、`resync`、`view`、
  `view.off`、`enter`、`leave`、`like`、`unlike`、`greet`、`block`、`unblock` 和 `report`，逐字段重建
  （`parseSceneCommand`；`hello`、`uplink` 和 `ping` 永不接受：400 `invalid`）；每个批次只保留最后一条 `move`。每个流每秒
  最多 5 个批次（桶容量 5，每秒补充 5：每 200 ms 一个批次永远不会被拒绝；429 `rate_limited` 带 `Retry-After: 1`）。流
  未打开：409 `no_stream`；没有连接：409 `not_connected`。`view` 和 `view.off` 表示该流是否需要城市（viewer 决定什么发往
  世界；在城市打开时 `view` 会重新开始一切）。
- 在浏览器中，`client/src/net/world-stream.ts`：`createWorldStream({mock})` 带 `on`、`send`（队列，每 200 ms 一个批次）和
  `close`；在演示模式中，`FakeWorldStream`（20 栋楼，我的在 (3,1) 号地块，5 个人在人行道上走动，一个坐在广场长椅上，
  小地图，60 s 后 `afk`；`?perf=N` 填满 N 个地块）。

## 环境变量

| 变量 | 默认值 | 用途 |
| --- | --- | --- |
| `OFFICECREW_PORT` | `8181` | HTTP 端口 |
| `OFFICECREW_HOST` | `127.0.0.1` | 接口（Docker 使用 `0.0.0.0`）；在 loopback 之外，终端（以及权限和消息）关闭 |
| `OFFICECREW_BIND` | —（Compose：`127.0.0.1`） | 仅 Docker：发布端口所在的宿主机接口，会传给容器；只有 loopback 才开启终端 |
| `OFFICECREW_TERMINAL` | — | `0` 关闭终端、权限和通过办公室发送的消息（端口暴露时也无法开启） |
| `OFFICECREW_CODEX` | 开启 | `0` 关闭 Codex 来源 |
| `OFFICECREW_CODEX_DIRS` | — | 以逗号分隔的 Codex 文件夹；替代自动检测（`CODEX_HOME` 和 `~/.codex*`） |
| `OFFICECREW_WORKBUDDY_DIR` | `~/.workbuddy` | WorkBuddy 数据根（需含 `projects/`）；不存在时不注册 |
| `OFFICECREW_CODEX_BIN` | PATH 中的 `codex` | 用于 `codex queue` 的 Codex 二进制（Node 模式和 `npm run codex:bridge`） |
| `OFFICECREW_MENSAGENS` | 开启（随终端） | `0`、`false`、`off` 或 `no` 只关闭通过办公室发送的消息 |
| `OFFICECREW_CLAUDE_DIRS` | — | 以逗号分隔的 config dir；替代自动检测（带 `projects/` 或 `sessions/` 的 `~/.claude*` + `CLAUDE_CONFIG_DIR`） |
| `OFFICECREW_TRAE_DIR` | `~/.trae-cn` | TRAE CN 主目录；不存在时不注册该来源 |
| `OFFICECREW_TRAE_WORKSPACES` | 按平台自动 | TRAE 的 workspaceStorage（macOS：`~/Library/Application Support/Trae CN/...`；Linux：`$XDG_CONFIG_HOME` 或 `~/.config`；Windows：`%APPDATA%`） |
| `OFFICECREW_TRAE_EVENTS` | `~/.officecrew/trae-events` | TRAE hook 事件目录；兼容仓库内 `.trae/office-events` |
| `OFFICECREW_DOUBAO_DIR` | 按平台自动 | 豆包工作数据目录（同上的应用配置根目录下 `DoubaoWork`）；不存在时不注册该来源 |
| `OFFICECREW_DEEPSEEK_DIR` | `~/.dsh` | DeepSeek Harness 数据根（需含 `sessions/`）；也认 `DSH_HOME`；不存在时不注册 |
| `OFFICECREW_DATA_DIR` | `~/.officecrew`（Docker：`/data`） | OfficeCrew 的状态（项目名称和角色持久化在 `names.json`，时间线在 `timeline/`，Meu dia 统计在 `stats/`，工具目录覆盖在 `paths.json`，最近一次版本检查在 `updates.json`） |
| `OFFICECREW_TIMELINE` | 开启 | `0` 关闭 timelapse 时间线的录制 |
| `OFFICECREW_UPDATE_CHECK` | 开启 | `0` 关闭新版本检查（`package.json` 中仓库在 GitHub 的 releases，每 6 h 一次） |
| `OFFICECREW_LANG` | 系统语言（`LC_ALL`/`LANG`/Intl） | 服务器生成的文本的语言：`pt-BR` 或 `fr`（shared/i18n.ts） |
| `OFFICECREW_DEMO` | 关闭 | `1` 在启动时开启演示模式 |
| `OFFICECREW_IN_DOCKER` | 自动（`/.dockerenv`） | `1` = 不核对 PID（它们属于宿主机） |
| `OFFICECREW_ACCOUNTS` | — | 来自宿主机（Docker）的账户元数据 JSON：`[{id, configDir, mountDir, short, name, email, organization, plan, color, cachedUsage}]`，按 `id`、`mountDir` 或 `configDir` 匹配 |
| `OFFICECREW_USAGE_DIR` | `~/.officecrew/usage`（Docker：`/usage`） | 由 statusline tap 或 Claude Code 的 mod 捕获的用量文件夹，每 5 s 重读 |
| `OFFICECREW_ALLOWED_HOSTS` | — | `Host`/`Origin` 额外接受的名字（逗号分隔）；`localhost`、`*.localhost` 和 IP 始终有效 |
| `OFFICECREW_WORLD_URL` | — | OfficeCrew World 的服务器（必填）：只有 `https://` 或 `wss://`，不带路径；`http://127.0.0.1:*` 仅在开发模式（被拒绝时 World 关闭）。楼宇通过同一来源的 WebSocket（`/v1/socket`）上线 |
| `OFFICECREW_WORLD` | 关闭 | `1`（`true`、`yes`、`on`）开启 OfficeCrew World；`0` 让路由保持 404，界面中什么都没有，也不会发送任何东西 |
| `OFFICECREW_WORLD_DEV` | 关闭（`--dev` 开启） | `1` 接受 `http://127.0.0.1` 或 `ws://127.0.0.1` 上的 world 服务器 |

在权限 hook 中（Claude Code 的环境；安装器写入的 `--port`/`--timeout` 参数优先）：`OFFICECREW_PORT`（OfficeCrew 的端口，
默认 `8181`）、`OFFICECREW_PERMISSION_TIMEOUT`（在 OfficeCrew 中等待回复的秒数，默认 `300`，介于 5 和 1800 之间）以及
`OFFICECREW_HOOK_DEBUG=1`（在 stderr 记录它做了什么）。

## 套餐用量（5h 与每周）

两个来源，都是本地文件（不用凭据，也不发网络请求）；以数字更新的那个（`fetchedAt`）为准：

- `statusline`（**推荐**，`accounts/statusline.ts`）：Claude Code 向 statusline 命令发送一个带 `rate_limits` 的 JSON
  （`five_hour`/`seven_day`：`used_percentage` 和以秒计的 `resets_at`）。`scripts/statusline-tap.mjs` 由
  `npm run usage:install` 安装到每个账户的 statusline 前面，只把这些数字写入 `~/.officecrew/usage/<account>.json`
  （按 `configDir` 匹配账户；否则按 `accountId`）。在 Claude Code 2.1.287+ 中，OfficeCrew 的 mod 写入同一个文件
  （见下文）；
- `cache`：Claude Code 自己在运行 `/usage` 时写入的 `cachedUsageUtilization`，每 60 s 重读。

两个来源都没有时，账户为 `disabled`（"sem dados de uso"）。超过 30 分钟的数字显示为 `stale`。自采集以来已经重启过的
窗口会被省略（界面显示 "—"），直到有新的数字到来——绝不编造一个 0%。

## Claude Code mod

本仓库同时也是一个 Claude Code 的 plugin marketplace（`.claude-plugin/marketplace.json`，细节见
[`mod/README.md`](../mod/README.md)）。在服务器这一侧，`officecrew` mod 使用两样东西：

- **用量文件：** 在每个 `session.start` 和 `session.measure` 中，它把 `<OFFICECREW_USAGE_DIR>/<账户>.json` 按 tap 的格式
  写入（`{accountId, configDir, fetchedAt, five_hour, seven_day}`，`resets_at` 以秒计，来自
  `$.session.usage().rateLimits`）外加 `source: "mod"`，读取器会忽略它：对服务器来说仍然是 `statusline` 来源。mod 用
  `$.fs.write` 写入，它不是原子的；因此 `StatuslineUsageReader` 会忽略空或只写了一半的读取，保留该文件最后一次好的记录，
  并在下一个周期重读；
- **`GET /api/mod/summary`**（`http/app.ts` 中的 `modSummary`），由每个会绘制的会话每 5 s 询问一次（OfficeCrew 不在线时
  30 s），以及 `/officecrew` 命令。只包含计数和谁在等待，从当前快照组装。不在其中：演示的 agent（只存在于快照而不在
  `Office` 中）、已结束或已交付的，以及带 `?session=`（若来 `?account=` 也带上）时提问者自己的会话：具有该 `sessionId`
  的主 agent 及其子 agent（它们的 `sessionId` 是触发它们的会话的；为保险起见，任何以它为祖先的也排除）。
  `answerable` = 有可通过办公室回答的权限请求（`AgentInfo.permission`）。无参数时什么都不排除（`/officecrew` 就是这样
  用的，让数字与屏幕一致）。只接受 `GET`/`HEAD`（否则 405）。

## 结构

- `config.ts`、`log.ts`、`index.ts` —— 配置、简短日志（绝不含对话内容）和入口。
- `accounts/` —— 账户检测（`detect.ts`，也被 `docker-up` 使用）、用量（`usage.ts`）、statusline tap（`statusline.ts`）、
  服务（`service.ts`）。
- `sources/` —— 会话登记、增量读取（`tail.ts`）、transcript 解析器（活动在 `transcript.ts`；终端对话在 `terminal.ts`；
  GitHub 事件在 `github.ts`）、子 agent、会话历史（`history.ts`）和编排器（`watcher.ts`）。
- `model/` —— 办公室（`office.ts`）、房间/工位（`rooms.ts`）、持久化的名称（`names.ts`）。
- `http/` —— 边界防护（`guard.ts`）、路由（`app.ts`）、SSE（`sse.ts`）、终端（`terminal.ts`）及其历史（`sessions.ts`）、
  timelapse（`timeline.ts`）、Meu dia（`stats.ts`）、静态文件（`static.ts`）。
- `history/` —— timelapse 时间线录制器（`timeline.ts`）和 Meu dia 的统计：采样、持久化和保留（`daystats.ts`；纯累加器
  在 `shared/daystats.ts`）。
- `permissions/` —— 通过办公室回复（权限和问题）：请求登记（`registry.ts`）、路由（`http.ts`）和在 transcript 中查找
  调用（`transcript.ts`）。
- `messages/` —— 通过办公室发送消息：队列、会话在线状态和时限（`registry.ts`）以及路由（`http.ts`）。
- `updates/` —— 在 GitHub 的 releases 中检查新版本（`checker.ts`）。
- `world/` —— OfficeCrew World：`world.json` 中的会话（`settings.ts`）、world 服务器客户端（`client.ts`）、ALTCHA
  （`altcha.ts`）、账户（`service.ts`）、`/api/world/*` 路由（`http.ts`）和世界中的楼宇（`uplink.ts`，含 `ids.ts`、
  `tokens.ts`、`theme.ts` 和 `signals.ts`）。

测试：`npx vitest run server shared`（`server/test/fixtures.ts` 中的合成 fixtures；宿主机脚本——statusline tap、权限 hook
（作为进程针对测试服务器运行）、安装器和 `docker-up`——在 `server/test/` 中用假的 HOME 和 config dir 测试）。

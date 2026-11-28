# OfficeCrew 的 Claude Code plugin

本仓库同时也是一个 Claude Code 的 plugin marketplace：`.claude-plugin/marketplace.json`（在根目录）列出 marketplace
`officecrew`，含三个 plugin，各自位于这里的每个文件夹：`officecrew` mod（只观察）、`officecrew-permissoes`（通过办公室
回答权限）和 `officecrew-mensagens`（通过办公室发送消息）。`npm run mod:install` 安装这三个；`--sem-permissoes` 和
`--sem-mensagens` 会把对应的那个排除在外。版本跟随 `package.json`（如果两者不一致，测试 `server/test/mod.test.ts`
会失败）。

已在 **Claude Code 2.1.293** 上测试（`officecrew-mensagens` 目前只通过 2.1.295 的 `claude plugin test` 测过）。Mods
（由 Claude Code 自己加载的 TypeScript hook）从 2.1.287 起存在；该 API 仍是 "early access"，可能在版本之间变化。在更早
的版本中，请使用一直以来的安装器（`npm run usage:install` 和 `npm run hooks:install`）；通过办公室发送消息只有在 mod
下才存在。安装说明在主 README 中。

## `officecrew` —— mod

`officecrew/hooks/register.ts`，单个模块，无需构建。它把每个会话接入办公室，而不读取对话：

- **套餐用量（5h 与每周）：** 在会话开始时以及每次 `session.measure` 时（每个回合之后以及某个限额移动一个点
  时）读取 `$.session.usage().rateLimits`，并按 statusline tap 的相同格式写入
  `~/.officecrew/usage/<account>.json`（或 `OFFICECREW_USAGE_DIR` 中），外加 `"source": "mod"`。它替代
  `npm run usage:install`：你的 statusline 保持原样。账户是 `CLAUDE_CONFIG_DIR` 中的文件夹（第一项）或
  `~/.claude`（`~` 即 `HOME`；Windows 上没有它时用 `USERPROFILE`）。与 10 s 内已写入的相同值不会重写；写入失败
  = 静默。
- **提示符下方的"需要你"：** 每 5 s 询问本地 OfficeCrew
  （`GET http://127.0.0.1:<OFFICECREW_PORT 或 4747>/api/mod/summary`）谁在等待，已排除本会话及其
  子 agent，并显示 `🏢 Valentina precisa de você em loja-virtual` 或
  `🏢 2 precisam de você: Valentina (loja-virtual), Elias (app-mobile)`（最多 3 个名字，之后是"以及另外 N 个"）。
  无人等待或 OfficeCrew 不在线：该行消失；不在线时，询问改为每 30 s 一次，直到它回来。只在会绘制的会话中
  （在 `claude -p` 中不做任何询问）。
- **`/officecrew`：** 整个办公室的摘要，由 mod 自己回答（不调用模型，不消耗用量）：

  ```
  OfficeCrew 0.3.0，运行于 http://localhost:4747
  7 个智能体 · 3 个工作中 · 2 个需要你处理
  ✋ Valentina（loja-virtual）：批准权限 · 可以在办公室里回答
  ✋ Elias（app-mobile）：在终端回答
  ```

  不在线时：`OfficeCrew 未在 http://localhost:4747 响应。要启动它，请在 OfficeCrew 目录中运行 npm run docker:up。`

### 它访问什么

`claude plugin validate --strict mod/officecrew` 的输出（Claude Code 在加载模块之前做的静态分析；此列表之外的
内容都不会被调用）：

```
❯ ./register.ts hooks: session.start, session.measure, command.run{command=officecrew}
❯ ./register.ts answers its own command: command.run{command=officecrew}
❯ ./register.ts calls: $.clock.after (via askOfficeCrew), $.clock.every (via schedule), $.clock.now (via writeUsage), $.command.register, $.env.get (via readEnv), $.fs.write (via writeUsage), $.http.fetch (via askOfficeCrew), $.session.id (via poll), $.session.surfaces (via poll), $.session.usage, $.ui.status (via setStatus)
❯ ./register.ts env writes: nothing
❯ ./register.ts env reads: CLAUDE_CONFIG_DIR, OFFICECREW_PORT, OFFICECREW_USAGE_DIR, HOME, USERPROFILE
```

用白话说：它只观察（没有任何 hook 决定什么：不批准工具、不修改 prompt、不读消息），只写一个文件（用量文件），
只与 `127.0.0.1` 通信，并读取五个环境变量。`$.clock.after` 是每次询问 OfficeCrew 的 2 s 时限
（`$.http.fetch` 不接受 AbortSignal）。

## `officecrew-permissoes` —— 通过办公室回答权限

一个普通的 `PermissionRequest` hook（不是 mod），位于 `officecrew-permissoes/hooks/hooks.json`：

```json
{ "matcher": "*", "hooks": [{ "type": "command", "command": "node \"${CLAUDE_PLUGIN_ROOT}/hooks/permission-hook.mjs\"", "timeout": 86430, "statusMessage": "Aguardando resposta no OfficeCrew" }] }
```

`hooks/permission-hook.mjs` 脚本与 `npm run hooks:install` 安装的是同一个（唯一来源；纯 Node，只用 `node:*`，
因为 Claude Code 只把 plugin 文件夹复制到缓存）。它把请求发给本地 OfficeCrew 并最多等待 5 分钟回复；终端中的
对话框仍然存在，谁先回答就以谁为准。OfficeCrew 未运行或没有任何页面打开时，它会立即退出。端口：`OFFICECREW_PORT`
（默认 4747）；等待：`OFFICECREW_PERMISSION_TIMEOUT`（默认 300 s，最多 86400 s = 24 h；plugin 中 hook 的超时是 86430 s）。
要在远离电脑时用手机批准，请在账户的 `settings.json` 中加入
`"env": { "OFFICECREW_PERMISSION_TIMEOUT": "86400" }`：它对之后打开的会话生效。后台子 agent 只在 hook 结束时才显示
对话框，所以默认值仍是 5 分钟。会话的 `PATH` 中需要 `node` 22+。

`claude plugin validate --strict mod/officecrew-permissoes`：`✔ Validation passed`（校验器也会检查 `hooks.json`
的 schema）。

## `officecrew-mensagens` —— 通过办公室发送消息

`officecrew-mensagens/hooks/register.ts`，单个模块，无需构建。它把你在办公室里输入的内容（在 agent 面板中或按 T 键的
终端中）带到会话，就像你在终端里输入的一样：

- **拉取：** 每 2 s，只在会绘制的会话中（在 `claude -p` 中不做任何询问），
  `POST http://127.0.0.1:<OFFICECREW_PORT 或 4747>/api/mod/inbox`，带 `{session, account}`。该询问同时把
  会话标记为在线：正是它让页面显示 agent 的消息框（没有 plugin 时，页面会给出安装提示）。不在线，或回答的是
  其他内容（消息关闭时 403，在没有该路由的版本中 404），则改为每 30 s 询问一次，直到它回来。
- **投递：** 每条消息按顺序通过 `$.prompt.submit({ text, asUser: true })` 发送。模型把这个文本当作你的，不带
  "The officecrew-mensagens plugin sent a message"（会话记录仍然说明它来自 plugin），文本与你输入的完全一致。会话
  处于回合中时，Claude Code 会保存该 prompt，并在当前回合结束后用它自己的回合运行（plugin 的 prompt 从不进入
  回合中间，而手动输入的可以）。拒绝该消息的 hook（`{drop}`）或异常会在页面上变成带原因的失败。
- **确认：** 一个 `POST /api/mod/inbox/ack`，带上每一条的结果（`{session, results: [{id, ok, error?}]}`）。
  每条消息的等待最多 2 s：超过后，会话是忙碌的，消息在其队列中，并算作已投递（后续消息按顺序紧接着发送）。
  这样一轮从不超过几秒，服务器的在线状态（10 s）和确认（30 s）在会话忙碌时也不会过期；代价是这 2 s 之后的
  拒绝不会到达页面。

它故意与 `officecrew` mod 分开：那个只观察；这个会行动，以你的名义在会话中输入。要不用它：
`npm run mod:install -- --sem-mensagens`（已安装的会保留；要移除：
`claude plugin uninstall officecrew-mensagens@officecrew`）。`npm run docker:up` 会更新已安装它的人，但不会自动安装：
在只有 mod 而没有它的账户上，只会提示运行 `npm run mod:install`。

### 它访问什么

`claude plugin validate --strict mod/officecrew-mensagens` 的输出：

```
❯ ./register.ts hooks: session.start
❯ ./register.ts calls: $.clock.after (via waitAtMost), $.clock.every (via schedule), $.env.get (via readEnv), $.http.fetch (via postJson), $.prompt.submit (via submitOne), $.session.id (via round), $.session.surfaces (via round)
❯ ./register.ts env writes: nothing
❯ ./register.ts env reads: CLAUDE_CODE_ENTRYPOINT, CLAUDE_CONFIG_DIR, OFFICECREW_PORT, HOME, USERPROFILE
```

用白话说：只有一个 hook（`session.start`，它启动轮次的时钟）；它在会话中的唯一动作是消息的 `$.prompt.submit`；它不读
对话、不写任何文件、只与 `127.0.0.1` 通信，并读取四个环境变量（账户来自 `CLAUDE_CONFIG_DIR`，与 mod 一样）。
`$.clock.after` 是每次请求 OfficeCrew 以及每次 `$.prompt.submit` 的 2 s 时限。

端口：`OFFICECREW_PORT`（默认 4747）。需要 Claude Code 2.1.287+ 以及开启了消息功能的 OfficeCrew：与终端和权限相同的
限制（端口绑定到 `127.0.0.1` 且 Host 头为本地）并且 `OFFICECREW_MENSAGENS` 未关闭（`0`、`false`、`off` 或 `no` 会关闭）。
本机任何与 OfficeCrew 通信的进程都能向装有该 plugin 的会话发送消息：这就是本地限制的原因。

## 开发

```bash
claude --plugin-dir mod/officecrew                     # 在会话中加载 mod，不安装（保存后重新加载）
claude -p "/officecrew" --plugin-dir mod/officecrew      # 不带交互会话测试该命令（不调用模型）
cd mod/officecrew && claude plugin test                # mod 的测试（tests/*.test.ts），无需会话、登录或网络
cd mod/officecrew-mensagens && claude plugin test      # 消息 plugin 同上
claude plugin validate --strict mod/officecrew         # 静态分析 + manifest（其他文件夹和 . 同理）
npx tsc -p mod/officecrew                              # 类型（先用 --plugin-dir 加载一次 mod）
```

加载 mod 时，Claude Code 会把已安装版本的类型写入 `<文件夹>/.claude-plugin/types/`，并写入一个继承它们的
`<文件夹>/tsconfig.json`；两者都是生成的，且不在 git 中（`mod/.gitignore`）。mod 的测试导入 `claude-code/testing`，只能
通过 `claude plugin test` 运行：`npm test`（vitest）和 `npm run typecheck` 都不查看这个文件夹。

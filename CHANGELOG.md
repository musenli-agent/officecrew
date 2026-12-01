# 更新日志

这里记录 OfficeCrew 每个版本更新了什么（从 1.0.0 起）。每个版本在本文件中都有对应的章节，章节内容会成为
[GitHub release](https://github.com/musenli-agent/officecrew/releases) 的发布说明（`npm run release`），OfficeCrew 会在
**设置 › 关于 › 查看更新内容** 中打开它。上游 Habblaud 的版本记录见 [CHANGELOG.habblaud.md](CHANGELOG.habblaud.md)。

格式遵循 [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/)，版本号遵循
[语义化版本](https://semver.org/lang/pt-BR/)：修复问题升最后一位（0.2.**1**），新增功能升中间一位（0.**3**.0）。

## [未发布]

- 有人需要你时，窗口不在前台也会发系统通知（仍需在设置里打开「浏览器通知」并允许权限）。正在看办公室时只在页面里提示。
- 「我的一天」可以导出当天的站会稿（Markdown）和按项目的 CSV。
- 顶栏可以在办公室和看板之间切换。看板显示此刻的工作、等待、空闲和等待命令人数，各工具是否能看用量，以及今天各项目的时间。没有记录时不画比例环。

- 会话历史改成日历图标，可以按日期查询（最近 7 / 30 / 90 天，或自选起止），默认仍是最近 7 天。
- 接入 Cursor（`~/.cursor/projects` 的 agent transcripts）：每个近期会话一个同事，房间用解得出的本机项目目录；终端只读查看对话。桌面与 Cursor Agent CLI 共用同一个 **Cursor** 账号。
- WorkBuddy / TRAE / 豆包若存在独立 CLI 数据目录，会再接入 **WorkBuddy CLI**、**TRAE CLI**、**豆包 CLI**（与桌面版同一目录时不重复员工）。
- 设置页改成分组卡片；新增「显示办公室与员工」，可关掉指定房间或某位员工（画面、侧栏、动态和计数一起隐藏，不改发给 World 的数据）。
- 设置 › 工具目录：每行显示实际路径和「已找到」徽章，有改动才可保存，不必再把同一路径抄在输入框下面。
- WorkBuddy / TRAE / 豆包 / DeepSeek / Cursor 的顶栏账号弹层改成身份卡（工具、文件夹、打开的会话），不再误用 Claude Code 的用量安装步骤。

- 办公室与小人改成科技风，但房间保持舒适：浅色地砖和墙面、彩色灯带与浅青玻璃、夜间室内暖白灯光；工位显示器仍发蓝光，戴眼镜或耳机的小人带一点青光。绘制仍是程序化像素，没有换成 3D。

- WorkBuddy / TRAE CN / 豆包工作 / DeepSeek 的终端窗口改为只读查看本机对话（不再整页报错）；底部仍不能发消息，请到各自工具里继续。DeepSeek 读会话标题和回合；WorkBuddy / 豆包读 JSONL；TRAE 优先读 `session_memory_*.jsonl`，Agent 窗口没有这份文件时改读当天的 `topics.md` 会话摘要，并附上该会话在 `command-execution` 里留下的命令输出（例如查端口、打包日志）。TRAE 把完整逐句对话放在加密库里，办公室读不到原文。

- 接入 DeepSeek Harness：读取 `~/.dsh`（或 `DSH_HOME` / `OFFICECREW_DEEPSEEK_DIR`）里 8 小时内有活动的会话，每个对话一个同事，房间用项目目录，名字用会话标题。办公室只能查看，请到 DeepSeek 里继续。

- WorkBuddy / TRAE CN / 豆包工作不再误提示去装 Claude 插件：办公室只能查看，发消息请到各自工具里继续。能从办公室指挥的仍是 Claude Code（`npm run mod:install`）和 Codex（`npm run codex:install`）。

- 顶栏版本号悬停只显示「OfficeCrew v…。点击查看详情」；GitHub 上还没有正式发布时，设置 › 关于 改成「你正在使用最新版本」，不再写「尚未发布」。检查时间改为「已检查 …前」，不再夹一句葡语 verificado。README 去掉许可证短注（`LICENSE` / `NOTICE` 文件仍在）。

- 员工连续 8 小时没有新聊天或任务就会离开办公室；离开后再聊或再跑任务，同一个人会回来（豆包原先一周才离开，WorkBuddy / TRAE 原先 30 分钟，Codex 旧锁原先 12 小时）。

- 点智能体即可指挥：详情底部始终停着发消息框，不能发送时直接说明原因；子智能体可跳到主智能体。需要你处理时，点顶栏举手数字打开名单再选人。设置 › 操作 列出本机发消息、审批、会话终端等是否可用（不新开能力）。

- 顶栏右侧图标按钮悬停立刻显示中文说明（全景、我的一天、会话历史、回放、活动动态、设置、帮助）。顶栏「演示」可直接点掉；关掉后虚构房间和小人马上离开，只留下本机已有的真实办公室。

- 办公室角色改用两字中文名（晓雯、浩然、佳宁…），随机外观更常见黑发、偏分/短发/波波头/马尾、浅黄肤色和眼镜；演示房间改成商城、支付、员工端、数仓、官网、客服。角色编辑器里「双马尾」「Polo 衫」不再留葡语原文。

- `npm run demo` 叠到本机办公室上时，不再重复出现 WorkBuddy / TRAE CN / 豆包工作：本机已有该工具就只保留真账号。
  Claude / Codex 仍用独立的 Demo P、Demo Y、Demo Codex（字母避开本机常见的 C、X）。纯 `?mock=1` 仍展示全套虚构账号。

- Claude Code 账号不再显示成「账号 A」这类占位名。没有 shell 别名时，默认 `~/.claude` 用字母 C、名称
  **Claude Code**；多个账号则是 **Claude Code C**、**Claude Code D**（与 Codex 的命名方式一致）。演示、帮助、
  启动日志和 Docker 挂载说明都走同一套名字。桌面版不再靠注入 `OFFICECREW_ACCOUNTS` 来绕过这个问题。

- 各 AI 工具的数据目录可以配置：设置 › 工具目录 写入 `~/.officecrew/paths.json`（环境变量仍优先）。WorkBuddy
  补上 `OFFICECREW_WORKBUDDY_DIR`；TRAE 的 hook 事件改写到 `~/.officecrew/trae-events`（可用
  `OFFICECREW_TRAE_EVENTS` 覆盖），不再绑在进程工作目录上。演示模式会派出 WorkBuddy / TRAE CN / 豆包工作的同事，
  空办公室提示也提到这些工具。不会扫描整台电脑。

- 界面源语言改为简体中文：`tr()` 写中文，`shared/locales/` 提供英/葡/西/法译文；同一句中文对应多条外文时用
  `中文｜context` 区分，界面只显示竖线左边。测试默认语言仍是葡语，避免上千条旧断言一起改。

- 项目身份归到 musenli：`package.json`、Claude 插件和 marketplace 的作者改为 musenli；桌面包版权与「设置 › 关于」同步。
  README 按 OfficeCrew 自己的产品来写；Habblaud 迁移说明挪到 `docs/from-habblaud.md`，上游版本记录归档到
  `CHANGELOG.habblaud.md`。`LICENSE` / `NOTICE` 里的 Habblaud MIT 署名保持不变。

- `LICENSE` / `NOTICE` 只保留合规必须的声明：Apache-2.0 全文、上游 Habblaud 的 MIT 版权与许可原文，以及打进发行包的
  xterm / Pixelify Sans 署名。去掉「非官方」「商标」「fork 基线」以及本机读取目录等不属于许可证要求的段落。

- 修复桌面版在 Windows 上启动立刻退出：`utilityProcess` 拉起服务器时不能带 `ELECTRON_RUN_AS_NODE`，
  否则子进程把 `--type=utility` 当成 Node 参数（日志里的 `bad option`），与是否跑在虚拟机无关。
  随后 `shell.cjs` 打进 ESM 后 `require("node:fs")` 会变成不支持的动态 require；Git Bash 探测改成 TypeScript，
  打包产物可被 Node 直接跑起来。

- Windows 安装包改为向导安装（不再一键装完）：可勾选桌面快捷方式、选择安装目录，结束时询问是否启动。
  内置服务器改由 Electron 的 `utilityProcess` 拉起，启动失败时把日志写到 `~/.officecrew/desktop.log` 并在对话框里显示。

- 修复桌面版启动时报找不到 `../server/host/policy.cjs`：关窗是否退出的规则改由安装包内的
  `electron/policy.cjs` 提供（asar 只包含 `electron/`），Windows 安装后可以正常打开。

- 桌面版打包按系统分目录：`release/mac`（macOS arm64 的 dmg 与 zip）、`release/win`（Windows x64 的 NSIS 安装包）、
  `release/linux`（Linux x64 的 AppImage）。`npm run electron:package` 三个都打；也可以只打一个：
  `electron:package:mac`、`electron:package:win`、`electron:package:linux`。

- 「设置 › 提醒 › 显示会话历史」控制顶栏时钟按钮：开启则显示并可浏览最近 7 天的会话，关闭则不显示。
  桌面版默认关闭（会话内容等同于本机对话记录），打开开关即可，不必再改 `desktop.json` 或重启。
  交互式终端依旧不可用（`node-pty` 不在打包内）。

- 修复杂项持久化：桌面版内置服务的子进程里 `rename` 会返回 `EPERM`，此前角色名（`names.json`）与
  「我的一天」统计（`stats/*.json`）只能留在内存、重启即丢，日志还会重复告警。新增 `server/fs-write.ts`
  统一做原子写入（临时文件 + `rename`，被拒时回退为直接覆盖），并顺手清理此前堆积的陈旧 `.tmp`。
  启动日志里的账号标签也改用账号名（不再显示「账号 A」这类字母占位）。

- 桌面版修正账号名称：启动时传入中文语言与默认账号名，顶栏不再把 Claude Code 显示成葡语占位名「Conta A」。

- 新增 **Electron 桌面版**（ macOS arm64）：App 内置服务器与前端产物，双击打开即用，无需另装 Node 或先启动终端服务；
  默认只监听 `127.0.0.1:8181`，并沿用本机脚本的安全默认（关闭终端、办公室发消息、新建智能体、World 与版本检查）。
  `npm run electron:dev` 用于开发调试，`npm run electron:package` 产出 `release/` 下的 dmg 与 zip。
  打包时由 `scripts/electron-runtime-package.mjs` 生成一份精简的运行时 `package.json` 放进资源目录，供服务器识别项目根目录与版本号；
  打包输出目录改为 `release/`，避免 `extraResources` 把中间产物重复拷进 App。图标换成项目自己的像素图标。
  首次运行若被 macOS 拦截，右键选「打开」。

- 新增 `start-clean.sh`：在 WorkBuddy / CodeBuddy 等沙箱环境里启动服务时，清掉注入的 `NODE_OPTIONS`
  （node-language-shim）和一次性的 `CODEBUDDY_SANDBOX_BROKER_CAPABILITY` 等变量。此前从 AI 会话后台任务
  启动的进程会继承这些凭证，跨天过期后仍在监听但所有文件读取报 `execution capability 已过期`，页面打不开。
  README 启动章节补充了说明。

- 新增中国节日主题：**春节**（春联、鞭炮、福字斗方，日期按 2026–2035 预计算表，自除夕至正月初六）、
  **中秋节**（灯笼、月饼、窗外圆月，日期按预计算表及其前后各一天）和
  **国庆节**（国旗、红灯笼、节庆彩灯，10 月 1 日至 7 日）。三种主题均可手动选择，也纳入「自动」按日历切换；
  「自动」模式下依次按春节、国庆、中秋、万圣节、圣诞节的优先级判定，日期重叠时优先级高者优先。
  「无」模式始终使用默认外观。客户端绘制与服务端世界数据包共用同一份日期规则，世界协议 `theme` 枚举相应扩展，
  World 服务端默认关闭不受影响。

- 主仓库迁至 GitHub：`github.com/musenli-agent/officecrew`。项目文件里的仓库、克隆、issues 和发布链接已同步更新；
  Gitee 的 `gitee.com/anonymous-zero/officecrew` 保留为镜像，两边都会推送。

- 项目协议从 MIT 改为 **Apache-2.0**（针对本分支的修改与新增部分）；上游 Habblaud 代码仍按 MIT 授权，
  MIT 全文与版权声明原样保留在 `LICENSE` 附录，`NOTICE`、`package.json` 及各插件的 license 字段同步更新。

- 路径处理改成跨平台：Windows 的反斜杠、盘符（`C:\`）和 UNC 路径在房间 id、相对路径显示、交付物敏感文件
  检测、目录穿越检测、临时/项目文件夹判定等处都能正确处理。此前这些地方把 `/` 写死，导致 Windows 上
  房间重复、路径显示成绝对路径，以及 `.ssh\id_rsa` 等敏感文件绕过检测。新增 `server/path-key.ts` 与
  `shared/paths.ts` 集中处理，并补了 Windows 路径的单元测试。

- TRAE CN 和豆包工作的数据目录改成跨平台探测：macOS 沿用 `~/Library/Application Support`，Linux 走
  `$XDG_CONFIG_HOME`/`~/.config`，Windows 走 `%APPDATA%`；目录不存在时静默跳过，和之前一样。新增
  `OFFICECREW_TRAE_DIR`、`OFFICECREW_TRAE_WORKSPACES`、`OFFICECREW_DOUBAO_DIR` 覆盖变量，方便自定义安装
  或多台电脑同步。`NOTICE` 里本机读取清单同步更新。

- TRAE CN 里已经不存在的项目不再出现在办公室：项目文件夹改名或删除后，旧的工作区记录和监控事件仍指向老路径，
  现在这些房间直接跳过，不会再显示一个打不开的"幽灵项目"。

- TRAE CN 只靠对话回合快照认出的会话不再堆进一个叫 "TRAE CN" 的房间：房间现在取这个会话实际执行命令的项目
  文件夹（最近几分钟里命令最多的那个），和同一项目的其他员工在一起；认不出项目的会话不显示，不编造房间。

## [1.0.0] - 2026-11-29

- **README 改成中文主文档**：`README.md` 现在是简体中文的完整首页（支持的工具、安装三步、常用操作、配置表、
  隐私与合规、World、开发与常见问题）；原英文长文移到 `README.en.md`，葡/西/法版本保留并更新语言切换与仓库链接。

- **项目更名为 OfficeCrew**：界面、启动日志、四语言文案、包名和插件市场都换成新名字，mod 目录改为 `mod/officecrew*`。
  环境变量前缀改为 `OFFICECREW_*`（旧的 `HABBLAUD_*` 不再生效，启动时会提示对应的新名字）；数据目录改为
  `~/.officecrew`，启动时自动从 `~/.habblaud` 迁移；浏览器里的偏好和金币也从旧键自动迁移。`LICENSE`、`NOTICE`
  和上游历史段落保持原样。

- **OfficeCrew World 归到自己的服务名下**：界面、四语言文案、文档和协议说明里的世界服务名统一改成 OfficeCrew World；
  服务器地址、隐私与条款页面、申诉邮箱和 `schema.json` 的 `$id` 暂时指向 `officecrew.com` 占位，等自有服务端部署好后
  再换成正式域名。仓库链接改为 Gitee（`gitee.com/anonymous-zero/officecrew`）。`NOTICE` 里对上游 Habblaud 的署名、
  `LICENSE` 和 `CHANGELOG` 的上游历史段落保持不变。

- 合规改造：新增 `NOTICE` 和 `licenses/`（上游 MIT、xterm MIT、Pixelify Sans 的 OFL 全文），写清本机读取哪些目录、
  哪些内容从不外传，并声明 Habblaud 名称与 logo 属上游、本副本不再分发官方品牌，便于用自己的品牌再分发。

- OfficeCrew World 改成默认关闭且不预置服务器地址：要 `OFFICECREW_WORLD=1` 和 `OFFICECREW_WORLD_URL` 同时设置才启用，
  避免把数据默认发往第三方；新版本检查可用 `OFFICECREW_UPDATE_REPO`（`owner/name`）指向自己的仓库。

- WorkBuddy 删除对话后，员工立即离开办公室：读取 `workbuddy.db` 中已删除的会话，不再停留在“休息中”直到
  30 分钟窗口过期。

- WorkBuddy 的房间名改成有意义的名字：不再显示 `2026_11_29_00-15-19` 这种时间戳目录，而是按 `workbuddy.db`
  的 `spaces` 表取——有主目录的用项目目录（如 `upay`），没有的用空间名（如 `WorkBuddy任务测试`）。

- TRAE CN 同时识别本地对话回合快照，覆盖没有产生项目 Hook 事件的近期会话。

- TRAE CN 工作区 Hook 将会话生命周期事件同步到本机办公室。

- 豆包工作改成会话级接入：每个走过工作台的对话在办公室里是一个员工，名字用对话标题，历史里能看到你和豆包的
  原文；会话按豆包里的项目分房间（房间名就是项目名），会话目录最近 2 分钟有写入算工作中。没有会话文件时退回
  App 级（app 打开就有员工），关闭 app 即离开。

- 新增 TRAE CN 近期会话来源与豆包工作来源状态提示。

- WorkBuddy 通过现有账号筛选、项目房间和像素角色显示本机近期会话。

- 中文开发版首次打开时使用简体中文。可在设置中选择其他语言或跟随浏览器。

### 新增

- **简体中文：** 界面、活动、帮助和服务端消息均已翻译；可在设置中选择，自动识别 `zh-CN`/`zh-SG`/`zh-Hans`，日期和数字采用中文格式。服务端可通过
  `OFFICECREW_LANG=zh-CN` 设置。World 使用公共协议接受的语言（中文界面对应英文）。

上游 Habblaud 的版本记录见 [CHANGELOG.habblaud.md](CHANGELOG.habblaud.md)。

[未发布]: https://github.com/musenli-agent/officecrew/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/musenli-agent/officecrew/releases/tag/v1.0.0

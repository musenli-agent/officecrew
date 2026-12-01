<p align="center">
  <img src="client/public/assets/brand/logo-mark@4x.png" width="96" alt="OfficeCrew 图标：一栋像素风小楼" />
</p>

<h1 align="center">OfficeCrew</h1>

<p align="center">
  <b>你的 AI 编程助手，在这间科技风办公室里上班。</b><br />
  每个项目是一间房，每个会话是一个小人，实时显示它正在做什么。
</p>

<p align="center"><b>简体中文</b> · <a href="README.en.md">English</a> · <a href="README.pt-BR.md">Português</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a></p>

<p align="center">
  <img alt="Node.js 22.12+" src="https://img.shields.io/badge/node-%E2%89%A522.12-5fa04e?logo=node.js&logoColor=white" />
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-7-3178c6?logo=typescript&logoColor=white" />
  <img alt="Docker" src="https://img.shields.io/badge/Docker-ready-2496ed?logo=docker&logoColor=white" />
  <img alt="零运行时依赖" src="https://img.shields.io/badge/%E8%BF%90%E8%A1%8C%E6%97%B6%E4%BE%9D%E8%B5%96-0-f08a3c" />
  <img alt="界面语言：中文、英文、葡萄牙文、西班牙文、法文" src="https://img.shields.io/badge/%E7%95%8C%E9%9D%A2-%E4%B8%AD%20%C2%B7%20EN%20%C2%B7%20PT%20%C2%B7%20ES%20%C2%B7%20FR-4aa8e8" />
</p>

<p align="center">
  <img src="docs/screenshots/office.gif" width="820" alt="OfficeCrew 的房间动画：小人在工位上打字，子智能体带着标记和气泡活动" />
</p>

---

你在好几个项目里开着 AI 编程助手，派出子任务，然后就走开了 —— 之后就不知道谁在干什么。**OfficeCrew** 把这一切变成一眼能看完的办公室：谁在打字、谁举手**在等你**、谁交付完走了、谁在等指令时去喝咖啡，以及每个账号在 5 小时和本周的额度用了多少。

办公室还顺带有**社交生活**：空闲的同事各有性格，会一起去休息室看球、打游戏、打乒乓，在厨房八卦，照镜子补妆，用石头剪刀布赌金币。

**全部在本机运行**：只读取这些工具自己写下的会话文件，不读凭据、不联网（OfficeCrew World 默认关闭）。

## 支持哪些工具

| 工具 | 识别方式 | 说明 |
|---|---|---|
| **Claude Code** | 自动发现 `~/.claude`、`~/.claude-*` 等账号目录 | 主力支持：房间、子智能体、权限请求、用量、终端 |
| **Codex** | `~/.codex`、`CODEX_HOME` 或 `~/.codex*` | 同一间办公室，带 CODEX 标记；装 hook 后可以看到实时动作 |
| **WorkBuddy** | `~/.workbuddy` 与 `workbuddy.db` | 按项目分房间，房间名取项目目录或空间名；终端只读查看对话 |
| **TRAE CN** | `~/.trae-cn` 的会话与工作区记录 | 包括没有产生 Hook 事件的近期会话；终端只读查看对话 |
| **豆包工作** | `Application Support/DoubaoWork` 的会话与 IndexedDB | 会话级接入：一个对话就是一个同事，房间按豆包里的项目分；终端只读查看对话 |
| **DeepSeek** | `~/.dsh`（DeepSeek Harness / `dsh` 共用） | 每个近期会话一个同事，房间用项目目录；终端只读查看对话 |
| **Cursor** | `~/.cursor/projects/<slug>/agent-transcripts` | 解得出本机目录的会话才进办公室；终端只读。桌面与 Cursor Agent CLI 共用这一账号 |
| **WorkBuddy CLI / TRAE CLI / 豆包 CLI** | 独立数据目录（如 `~/.workbuddy-cli`） | 仅当与桌面版目录不同才接入，避免同一批员工出现两次 |

## 安装

### 环境要求

- macOS（实测）、Linux 或 Windows（路径已按三平台适配；macOS 之外未在本项目实测）
- **Node.js 22.12+** 与 npm
- **Claude Code** 已安装并可登录账号（装 mod 需要 2.1.287 或更新）
- 想常驻后台的话，装 **Docker Desktop**（或带 Compose v2 的 Docker Engine）

### 1. 拿到代码

```bash
git clone https://github.com/musenli-agent/officecrew.git
cd officecrew
npm install
```

镜像地址（内容同步）：`https://gitee.com/anonymous-zero/officecrew.git`，网络不通 GitHub 时可用它克隆。

`npm install` 只装构建工具（Vite、TypeScript、tsx…）。服务端**零运行时依赖**，只用 Node 自带模块。

### 2. 启动

**方式 A：本机脚本（最简单）**

```bash
npm run build
./start-local.command
```

打开 **<http://127.0.0.1:8181>**。脚本只监听本机，并关闭终端、办公室发消息、新建智能体这几个会“操作会话”的功能。

**方式 B：Node 直接跑**

```bash
npm run build
npm start
```

开发时用 `npm run dev`（服务端 + Vite 热更新）。

> **在 WorkBuddy / CodeBuddy 等带沙箱的 AI 工具里启动**：不要用后台任务直接跑 `start-local.command`。
> 那样进程会继承沙箱注入的 `NODE_OPTIONS`（node-language-shim）和一次性的
> `CODEBUDDY_SANDBOX_BROKER_CAPABILITY`，跨天或会话结束后凭证过期，进程虽然还在监听，但所有文件读取
> 都会报 `execution capability 已过期`，页面打不开。用 `./start-clean.sh` 启动——它会清掉这些沙箱变量，
> 让 Node 用真实的文件访问，可长期稳定运行。在自己的终端里手动启动则不受影响。

**方式 C：Docker（适合长期常驻）**

```bash
npm run docker:up
```

脚本会自动发现本机的 Claude Code 账号，只挂载需要的目录（只读），构建镜像并启动容器，跟着 Docker 一起自启。打开 **<http://localhost:8181>**。

**方式 D：桌面应用（macOS，免装 Node）**

```bash
npm run electron:dev            # 开发调试：构建后打开桌面窗口
npm run electron:package        # 三个系统都打，按目录分开
npm run electron:package:mac    # 只打 macOS arm64
npm run electron:package:win    # 只打 Windows x64
npm run electron:package:linux  # 只打 Linux x64
```

桌面版把内置服务器和前端产物一起打进 App，双击即开，不用另外启动终端服务；默认只监听 `127.0.0.1:8181`，
并关闭终端、办公室发消息、新建智能体、World 联网和版本检查（与本机脚本相同的安全默认）。
产物按系统分开放，避免混在一起：

| 系统 | 目录 | 文件 |
|---|---|---|
| macOS arm64 | `release/mac/` | `OfficeCrew-1.0.0-arm64.dmg`、`OfficeCrew-1.0.0-arm64-mac.zip` |
| Windows x64 | `release/win/` | `OfficeCrew-1.0.0-x64-setup.exe`（向导安装：可勾选桌面快捷方式，结束时询问是否启动） |
| Linux x64 | `release/linux/` | `OfficeCrew-1.0.0-x86_64.AppImage` |

macOS 首次运行若被拦截，右键选「打开」。Windows 与 Linux 的包可以在这台 Mac 上打出来；安装包本身尚未在对应系统上实测。

桌面版默认不显示「会话历史」（会话内容等同于本机对话记录）。需要时在应用里打开
「设置 › 提醒 › 显示会话历史」，顶栏会出现日历按钮，可按日期查看会话（默认最近 7 天）并按标题/项目搜索，无需改配置文件或重启。
交互式终端仍不可用（`node-pty` 不在打包内），所以「新建智能体」保持隐藏；已结束的会话会用原始输出回放。

### 3. 在 Claude Code 里装 OfficeCrew 插件（推荐）

```bash
npm run mod:install                        # 主插件 + 权限插件 + 消息插件，装到每个账号
npm run mod:install -- --sem-permissoes    # 不装“在办公室批准权限”
npm run mod:install -- --sem-mensagens     # 不装“在办公室发消息”
npm run mod:status                         # 看装没装
```

装上之后：

- 每个账号的 **5 小时 / 本周用量**实时显示
- 别的会话**需要你**时，终端里会有一行提醒
- Claude Code 里多一个 **`/officecrew`** 命令
- 可以在办公室里**批准/拒绝权限请求**、**回答智能体的问题**
- 可以从办公室**给智能体发消息**，就像你在它的终端里打字

已经开着的会话用 `/reload-plugins` 加载，或者重开一次。插件从当前文件夹加载，**移动目录后要重跑 `npm run mod:install`**。

### 4. 接入 Codex（可选）

不装任何东西就能看到 Codex 的历史会话（按项目分房间，带 CODEX 标记）。想看到**实时动作**并在办公室里批准命令：

```bash
npm run codex:install    # 写入 ~/.codex/hooks.json（先备份，别的 hook 保留）
npm run codex:status     # 检查
```

然后**打开 Codex，在 `/hooks` 里批准 OfficeCrew 的 hook** —— Codex 只运行你亲手批准的 hook，OfficeCrew 不会替你点这个同意。

### 在手机上打开（可选）

默认只接受本机连接。同一个 Wi-Fi 下要用手机看，用 Docker：

```bash
printf 'OFFICECREW_BIND=0.0.0.0\n' > .env
npm run docker:up -- --no-build
```

注意：一旦对外暴露，终端、在办公室批准权限、发消息这些会**自动关掉**（没法再打开），因为会话内容很敏感。需要带登录的第二端口，用 `npm run remote:setup`。

## 常用操作

- **看谁在做什么**：房间里的气泡显示当前动作，头顶的标记表示“在等你”
- **点开一个同事**：看它的工具调用、对话原文、用量
- **主题**：设置里有几套办公室主题（含春节、国庆节、中秋节），换主题不影响数据
- **语言**：界面跟随浏览器，也可以在 设置 › 语言 里选；本分支默认简体中文
- **白天黑夜与音效**：跟随系统时间，可调音量与分类
- **回放**：一天结束时可以看当天的延时摄影
- **演示模式**：`OFFICECREW_DEMO=1`，没有真实会话也能看效果

## 配置

常用环境变量（全部带 `OFFICECREW_` 前缀，也可以写在 `.env` 里）：

| 变量 | 默认 | 作用 |
|---|---|---|
| `OFFICECREW_PORT` | `8181` | HTTP 端口 |
| `OFFICECREW_HOST` | `127.0.0.1` | Node 模式监听地址；不是本机回环就会关掉终端等“操作会话”的功能 |
| `OFFICECREW_BIND` | `127.0.0.1` | 仅 Docker：端口发布到哪；`0.0.0.0` 会开到局域网 |
| `OFFICECREW_DATA_DIR` | `~/.officecrew` | 自身数据（名字、回放时间线、每日统计） |
| `OFFICECREW_CLAUDE_DIRS` | 自动发现 | 账号目录，逗号分隔；也可用设置 › 工具目录 |
| `OFFICECREW_CODEX_DIRS` | 自动发现 | Codex 目录，逗号分隔；也可用设置 › 工具目录 |
| `OFFICECREW_WORKBUDDY_DIR` | `~/.workbuddy` | WorkBuddy 数据根（需含 `projects/`） |
| `OFFICECREW_TRAE_DIR` | `~/.trae-cn` | TRAE CN 主目录 |
| `OFFICECREW_DOUBAO_DIR` | 按平台自动 | 豆包工作数据目录 |
| `OFFICECREW_DEEPSEEK_DIR` | `~/.dsh`（或 `DSH_HOME`） | DeepSeek Harness 数据根（需含 `sessions/`） |
| `OFFICECREW_CURSOR_DIR` | `~/.cursor` | Cursor 数据根（需含 `projects/`） |
| `OFFICECREW_WORKBUDDY_CLI_DIR` | `~/.workbuddy-cli` | WorkBuddy CLI 数据根（需与桌面版不同） |
| `OFFICECREW_TRAE_CLI_DIR` | `~/.trae-cli` | TRAE CLI 数据根 |
| `OFFICECREW_DOUBAO_CLI_DIR` | `~/.doubao-cli` | 豆包 CLI 数据根 |
| `OFFICECREW_ACCOUNTS` | — | 自定义账号名、缩写、颜色（JSON） |
| `OFFICECREW_LANG` | 跟随系统 | 服务端生成的文字语言：`zh-CN`、`en`、`pt-BR`、`es`、`fr` |
| `OFFICECREW_TERMINAL` | 开（仅本机） | `0` 关掉终端、在办公室批准和发消息 |
| `OFFICECREW_PTY` | 关 | `1` 打开交互式终端与“新建智能体” |
| `OFFICECREW_MENSAGENS` | 开 | `0` 只关掉“在办公室发消息” |
| `OFFICECREW_CODEX` | 开 | `0` 关掉 Codex 会话 |
| `OFFICECREW_TIMELINE` | 开 | `0` 不录回放 |
| `OFFICECREW_UPDATE_CHECK` | 开 | `0` 关闭新版本检查 |
| `OFFICECREW_UPDATE_REPO` | 取自 `package.json` | 检查哪个仓库的版本（`owner/name`） |
| `OFFICECREW_WORLD` | **关** | `1` 开启 OfficeCrew World |
| `OFFICECREW_WORLD_URL` | **空** | World 服务端地址（`https://` 或 `wss://`），不填则 World 保持关闭 |

完整列表和细节见 [英文完整说明](README.en.md#configuration)。

## 隐私与安全

- **只读本机**：读取上述工具的会话文件，**不读取凭据**，不上传任何内容
- **默认只听本机**：服务绑定 `127.0.0.1`；一旦对外暴露，会直接关掉所有“操作会话”的功能
- **World 默认关闭**：没有 `OFFICECREW_WORLD=1` 和 `OFFICECREW_WORLD_URL` 时，一个字节都不会出去

## OfficeCrew World

线上世界：每个办公室在服务器上是一栋楼，灯跟着智能体亮灭，你还能用一个人物在城里逛、去别人办公室串门。

**默认关闭，且不预置服务器地址** —— 必须同时设置：

```bash
OFFICECREW_WORLD=1 OFFICECREW_WORLD_URL=https://你的服务端地址
```

本地调试服务端时用 `OFFICECREW_WORLD_DEV=1` 允许 `http://127.0.0.1:<端口>`。协议与字段定义在 `shared/world/`，[`schema.json`](shared/world/schema.json) 是唯一事实来源。

> 服务端目前还没部署，代码里的域名、条款页、申诉邮箱和 schema 的 `$id` 都是 `officecrew.com` 占位值。

## 开发

```bash
npm run dev         # 服务端 + Vite 热更新
npm run typecheck   # 类型检查
npm test            # 单元测试
npm run i18n:check  # 检查五种语言的文案是否齐全
npm run build       # 构建 dist/
```

- 服务端 `server/`，前端 `client/`，共用代码 `shared/`
- 界面文字一律走 `tr('中文原文')`，译文放在 `shared/locales/`
- 任何可见改动都要在 `CHANGELOG.md` 的「未发布」里写一条

## 常见问题

- **看不到任何同事**：先在某个项目里开一次已支持的工具；或在 **设置 › 工具目录** 填写实际安装路径（写入
  `~/.officecrew/paths.json`）。环境变量 `OFFICECREW_*_DIRS` / `OFFICECREW_*_DIR` 优先于该文件。OfficeCrew
  只看这些路径和用户主目录下的常见文件夹，不会扫描整台电脑。
- **用量不显示**：跑过 `npm run mod:install`，并确认 Claude Code ≥ 2.1.287
- **移动了项目目录**：重跑 `npm run mod:install`（Docker 下重跑 `npm run docker:up`）
- **终端/批准是灰的**：说明端口不在本机回环地址上，这是有意为之

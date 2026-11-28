<p align="center">
  <img src="client/public/assets/brand/logo-mark@4x.png" width="96" alt="OfficeCrew 图标：一栋像素风小楼" />
</p>

<h1 align="center">OfficeCrew</h1>

<p align="center">
  <b>你的 AI 编程助手，在这间像素办公室里上班。</b><br />
  每个项目是一间房，每个会话是一个像素小人，实时显示它正在做什么。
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
| **WorkBuddy** | `~/.workbuddy` 与 `workbuddy.db` | 按项目分房间，房间名取项目目录或空间名 |
| **TRAE CN** | `~/.trae-cn` 的会话与工作区记录 | 包括没有产生 Hook 事件的近期会话 |
| **豆包工作** | `Application Support/DoubaoWork` 的会话与 IndexedDB | 会话级接入：一个对话就是一个同事，房间按豆包里的项目分 |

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

打开 **<http://127.0.0.1:4747>**。脚本只监听本机，并关闭终端、办公室发消息、新建智能体这几个会“操作会话”的功能。

**方式 B：Node 直接跑**

```bash
npm run build
npm start
```

开发时用 `npm run dev`（服务端 + Vite 热更新）。

**方式 C：Docker（适合长期常驻）**

```bash
npm run docker:up
```

脚本会自动发现本机的 Claude Code 账号，只挂载需要的目录（只读），构建镜像并启动容器，跟着 Docker 一起自启。打开 **<http://localhost:4747>**。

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
- **主题**：设置里有几套办公室主题，换主题不影响数据
- **语言**：界面跟随浏览器，也可以在 设置 › 语言 里选；本分支默认简体中文
- **白天黑夜与音效**：跟随系统时间，可调音量与分类
- **回放**：一天结束时可以看当天的延时摄影
- **演示模式**：`OFFICECREW_DEMO=1`，没有真实会话也能看效果

## 配置

常用环境变量（全部带 `OFFICECREW_` 前缀，也可以写在 `.env` 里）：

| 变量 | 默认 | 作用 |
|---|---|---|
| `OFFICECREW_PORT` | `4747` | HTTP 端口 |
| `OFFICECREW_HOST` | `127.0.0.1` | Node 模式监听地址；不是本机回环就会关掉终端等“操作会话”的功能 |
| `OFFICECREW_BIND` | `127.0.0.1` | 仅 Docker：端口发布到哪；`0.0.0.0` 会开到局域网 |
| `OFFICECREW_DATA_DIR` | `~/.officecrew` | 自身数据（名字、回放时间线、每日统计） |
| `OFFICECREW_CLAUDE_DIRS` | 自动发现 | 账号目录，逗号分隔 |
| `OFFICECREW_CODEX_DIRS` | 自动发现 | Codex 目录，逗号分隔 |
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
- 读取哪些目录、从不外传哪些内容，写在 [`NOTICE`](NOTICE) 里；如果新增或删除数据来源，同一处要同步更新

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
- 界面文字一律走 `tr('葡萄牙语原文')`，译文放在 `shared/locales/`
- 任何可见改动都要在 `CHANGELOG.md` 的「未发布」里写一条

## 常见问题

- **看不到任何同事**：先在某个项目里开一次 Claude Code 会话；确认 `OFFICECREW_CLAUDE_DIRS` 指向的账号目录正确
- **用量不显示**：跑过 `npm run mod:install`，并确认 Claude Code ≥ 2.1.287
- **移动了项目目录**：重跑 `npm run mod:install`（Docker 下重跑 `npm run docker:up`）
- **终端/批准是灰的**：说明端口不在本机回环地址上，这是有意为之
- **从旧版 habblaud 升级**：数据目录、浏览器偏好、插件和 Docker 卷会自动迁移，详见 [英文说明](README.en.md#coming-from-habblaud)

## 许可与来源

本项目采用 **Apache-2.0** 协议（本分支的修改与新增部分）。本仓库是基于
[Habblaud](https://github.com/marmottajr/habblaud) 的独立分支，现以自己的名字分发：
上游代码仍按 **MIT** 协议授权，其版权声明与 MIT 全文原样保留在 [`LICENSE`](LICENSE) 的附录中；
归属与第三方许可见 [`NOTICE`](NOTICE)，`CHANGELOG.md` 里的上游历史段落保持原样。
Habblaud 名称与 logo 属于上游项目，与本分支无关。简体中文界面起步于上游贡献 #194。

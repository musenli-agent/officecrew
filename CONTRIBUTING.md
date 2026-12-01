# 如何贡献

感谢你愿意为 OfficeCrew 做贡献！欢迎报告 bug、提出想法和改进建议。

## 开始之前

- 对于 bug 和想法，请先在 [issues](https://github.com/musenli-agent/officecrew/issues) 里查找该问题是否已被登记。
- 对于较大的改动或会改变 OfficeCrew 行为的改动，请先开一个 issue 讨论方案，然后再动手实现。
- 优先选择小而聚焦的改动。如果改动会改变办公室里显示的内容或发生的事情，请在 pull request 中描述这一行为。

## 准备环境

OfficeCrew 需要 Node.js 22.12 或更高版本以及 npm。克隆仓库之后：

```sh
npm install
npm run dev
```

开发用的办公室位于 <http://localhost:8181>。

## 文案与翻译

OfficeCrew 的界面有简体中文、英语、葡萄牙语、西班牙语和法语。简体中文是源语言：

- 所有面向使用者的文本（界面、错误、日志、安装脚本）都以中文写在 `tr()`（`shared/i18n.ts`）里。取值通过编号的
  空位传入：`tr('读取 {0}', [file])`。同一句中文需要区分外文时写成 `tr('智能体｜Agentes')`，界面只显示竖线左边。
- 翻译的键就是中文原文本身：改动文本就改动了键。请到 `shared/locales/`（`en.ts`、`es.ts`、`fr.ts`、`pt-BR.ts`）
  更新它的译文，或者留空：没有译文的文本会以中文显示。
- `npm run i18n:check` 会列出没有译文的文本以及多余的译文。

## 验证改动

在提交 pull request 之前，请运行：

```sh
npm run typecheck
npm test
npm run build
```

如果改动涉及某个 Claude Code plugin，还要验证受影响的 plugin：

```sh
claude plugin validate mod/officecrew
claude plugin test mod/officecrew
```

适用时使用被改动 plugin 的路径（`mod/officecrew-permissoes` 或 `mod/officecrew-mensagens`）。

## 提交 pull request

- 使用清晰的标题，并说明问题、改动内容以及是如何验证的。
- 如果有关联的 issue，请引用它。
- 对于视觉改动，如果有助展示结果，请附上截图或 GIF。请在演示模式（URL 加 `?mock=1` 或 `npm run demo`）下截图，
  该模式只显示虚构的 agent。
- 当改动给 OfficeCrew 使用者带来可见变化时，请更新 `CHANGELOG.md` 的 **未发布** 一节。
- 触及 `shared/world/` 或 `server/world/`（OfficeCrew World）的 PR 需要说明离开计算机的数据有什么变化，评审时会
  对照代码检查 [`docs/world/privacidade.md`](docs/world/privacidade.md) 的清单。请先阅读
  [`shared/world/README.md`](shared/world/README.md)。
- 不要在截图、示例或日志中包含个人数据、凭据或会话的私密内容。

如果有不清楚的地方，请先在相关 issue 里提问，然后再朝可能改变项目行为的方向推进。

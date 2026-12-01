# 从 Habblaud 迁到 OfficeCrew

OfficeCrew 基于 [Habblaud](https://github.com/marmottajr/habblaud)（MIT）。如果你本地还装着旧名字的副本，拉代码后跑一次：

```bash
npm install
npm run mod:install
npm run docker:up
```

- **插件：** `mod:install` 会把 Claude Code 里的 `habblaud` marketplace 换成 `officecrew`。只跑 `docker:up` 不会换插件。
- **Docker：** 旧卷 `habblaud_habblaud-data` 不会自动删。确认角色名已经过来后：`docker volume rm habblaud_habblaud-data`，`docker image rm habblaud:local`。
- **数据目录：** `~/.habblaud` 会在启动、`docker:up` 和 `mod:install` 时迁到 `~/.officecrew`。
- **浏览器：** 偏好和金币在第一次打开页面时迁到新键。
- **环境变量：** `HABBLAUD_*` 无效，改成 `OFFICECREW_*`。
- **远程：** `git remote set-url origin https://github.com/musenli-agent/officecrew.git`
- 更名之前的 `settings.json` 备份文件名仍带 `habblaud-backup`。

上游版本记录见 [CHANGELOG.habblaud.md](../CHANGELOG.habblaud.md)。许可证署名见 [LICENSE](../LICENSE) 与 [NOTICE](../NOTICE)。

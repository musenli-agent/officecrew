#!/usr/bin/env node
// 权限 hook 的旧路径。到 0.2.0 为止，`npm run hooks:install` 都把这个文件写入账户的
// settings.json；后来脚本移到了 mod/officecrew-permissoes/hooks/permission-hook.mjs（即 officecrew-permissoes 插件）。
// 这个快捷方式让那些安装在执行 `git pull` 之后继续可用，直到 `npm run mod:install`（会移除旧的
// hook）或重新执行 `npm run hooks:install` 将其替换。纯 Node，无依赖。
import { main } from '../mod/officecrew-permissoes/hooks/permission-hook.mjs';

main().catch(() => process.exit(0));

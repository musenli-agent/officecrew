#!/bin/zsh
set -eu
cd -- "${0:A:h}"
umask 077
# 如果通过 nvm 安装了项目指定的 Node 版本，优先使用它。
runtime_dir="${NVM_DIR:-$HOME/.nvm}/versions/node/v$(<.nvmrc)/bin"
if [[ -x "$runtime_dir/node" ]]; then export PATH="$runtime_dir:$PATH"; fi
exec env OFFICECREW_ACCOUNTS='[{"id":".claude","name":"Claude"}]' OFFICECREW_LANG=zh-CN OFFICECREW_HOST=127.0.0.1 OFFICECREW_PORT=8181 OFFICECREW_REMOTE_USER='' OFFICECREW_REMOTE_ALLOW=none OFFICECREW_WORLD=0 OFFICECREW_TERMINAL=0 OFFICECREW_MENSAGENS=0 OFFICECREW_PTY=0 OFFICECREW_UPDATE_CHECK=0 OFFICECREW_DEMO=0 node dist/server/index.js

# syntax=docker/dockerfile:1
#
# OfficeCrew 容器版：Claude Code 代理的虚拟办公室。
#
# 使用 `npm run docker:up`（scripts/docker-up.ts）：它会检测宿主机上的 Claude Code 账户，
# 生成 docker-compose.override.yml，以只读方式挂载 <账户>/projects、
# <账户>/sessions 和 ~/.officecrew/usage，然后启动服务。单用这个 Dockerfile 不会挂载宿主机上的任何内容。

# ---------------------------------------------------------------------------------------------
# 阶段 1：编译客户端（Vite），并把服务端（esbuild）打包到 dist/。
# ---------------------------------------------------------------------------------------------
# 基础镜像由 digest 固定（两个阶段用同一个），以保证构建可复现；新版本发布时，Dependabot
#（.github/dependabot.yml，docker 生态）会同时更换 tag 和 digest。
FROM node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS builder
WORKDIR /app

# 先装依赖：只要 lockfile 不变，这一层就会命中缓存。
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY . .
RUN npm run build

# ---------------------------------------------------------------------------------------------
# 阶段 2：精简的运行时。服务端没有运行时依赖（只用 node:* 模块），
# 所以只需要 dist/ 和 package.json（名称、版本和 "type": "module"）。
# ---------------------------------------------------------------------------------------------
FROM node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS runtime

# OFFICECREW_USAGE_DIR：docker-up 在这里以只读方式挂载由 statusline tap 采集到的用量数据。
ENV NODE_ENV=production \
    OFFICECREW_HOST=0.0.0.0 \
    OFFICECREW_PORT=4747 \
    OFFICECREW_IN_DOCKER=1 \
    OFFICECREW_DATA_DIR=/data \
    OFFICECREW_USAGE_DIR=/usage

WORKDIR /app

COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/dist ./dist

# OfficeCrew 状态（持久化的名称）。命名卷在首次挂载时继承这个所有者。
RUN mkdir -p /data && chown node:node /data

# 无特权用户（官方 Node 镜像里已存在）。代码的所有者是 root，
# 因此进程无法修改它；只有 /data 可写。
USER node

EXPOSE 4747
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:4747/api/health',{signal:AbortSignal.timeout(4000)}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

CMD ["node", "dist/server/index.js"]

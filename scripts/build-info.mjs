// 写入 dist/build.json，记录 OfficeCrew 的 commit 以及该副本是否被修改（由 `npm run build:server` 调用）。
// server/build.ts 会读取该文件（readBuildInfo），OfficeCrew World 的 `hello` 会发送 {commit, dirty}，让服务端
// 知道这是不是官方发布（shared/world/protocol.ts，BuildInfo）。
//
// - commit: `git rev-parse HEAD`；没有 git（以 .zip 下载的目录、不带 .git 的 Docker 构建）= "unknown"。
// - dirty: 有“已纳入版本控制”的文件被修改（`git status --porcelain --untracked-files=no`）。不在 git 中的文件
//  （.env、作为符号链接的 node_modules、草稿）不算：构建只包含版本控制代码 import 的内容。
// - OFFICECREW_BUILD_COMMIT 和 OFFICECREW_BUILD_DIRTY（1/true）会替代 git 读取（供没有 .git 的构建使用）。
//
// 直接用法：node scripts/build-info.mjs [文件]   （默认：当前目录下的 dist/build.json）
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const COMMIT_RE = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

/** `cwd` 目录的 {commit, dirty}。 */
export function gitBuildInfo(cwd = process.cwd(), env = process.env) {
  const fromEnv = env.OFFICECREW_BUILD_COMMIT?.trim().toLowerCase();
  if (fromEnv) return { commit: COMMIT_RE.test(fromEnv) ? fromEnv : 'unknown', dirty: /^(1|true)$/i.test(env.OFFICECREW_BUILD_DIRTY?.trim() ?? '') };
  const git = (args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }).trim();
  try {
    const commit = git(['rev-parse', 'HEAD']);
    if (!COMMIT_RE.test(commit)) return { commit: 'unknown', dirty: false };
    return { commit, dirty: git(['status', '--porcelain', '--untracked-files=no']).length > 0 };
  } catch {
    return { commit: 'unknown', dirty: false };
  }
}

/** 写入文件（{commit, dirty, builtAt}）并返回写入的内容。 */
export function writeBuildInfo(file, cwd = process.cwd(), now = new Date()) {
  const info = { ...gitBuildInfo(cwd), builtAt: now.toISOString() };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(info, null, 2)}\n`);
  return info;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const info = writeBuildInfo(resolve(process.argv[2] ?? 'dist/build.json'));
  console.log(JSON.stringify(info));
}

// 编译后的客户端（dist/client）的 build 标识：主 bundle 的名字，每次
// `npm run build` 都会变。它随快照下发，让更新前打开的页面能察觉并重新加载。
// 还有服务端 build 的标记（dist/build.json：commit 与“修改过的副本”），供 OfficeCrew World 使用。
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { BuildInfo } from '../shared/world/protocol';

const BUNDLE = /bundle\/(main-[\w-]+)\.js/;

/** 从编译后的 index.html 读出 build id（按修改时间做缓存）。 */
export function createBuildReader(rootDir: string): () => string | undefined {
  const file = join(rootDir, 'dist', 'client', 'index.html');
  let mtime = -1;
  let id: string | undefined;
  return () => {
    try {
      const m = statSync(file).mtimeMs;
      if (m !== mtime) {
        mtime = m;
        id = BUNDLE.exec(readFileSync(file, 'utf8'))?.[1];
      }
    } catch {
      mtime = -1;
      id = undefined;
    }
    return id;
  };
}

/** scripts/build-server.mjs 写进 dist/build.json 的内容（scripts/build-info.mjs）。 */
export interface BuildStamp extends BuildInfo {
  /** build 发生的时间（ISO）；没有该文件时缺省。 */
  builtAt?: string;
}

const UNKNOWN: BuildStamp = { commit: 'unknown', dirty: false };

/**
 * 从 dist/build.json 读取正在使用的 build 的 commit 以及副本是否被修改过。它随 OfficeCrew World 的 `hello` 一起发送。
 * 没有该文件（用 tsx 的 dev 模式，或旧 build）或文件损坏时：commit 为 "unknown"。
 */
export function readBuildInfo(rootDir: string): BuildStamp {
  try {
    const raw = JSON.parse(readFileSync(join(rootDir, 'dist', 'build.json'), 'utf8')) as Record<string, unknown>;
    if (typeof raw.commit !== 'string' || !/^([0-9a-f]{40}([0-9a-f]{24})?|unknown)$/.test(raw.commit) || typeof raw.dirty !== 'boolean') return { ...UNKNOWN };
    const stamp: BuildStamp = { commit: raw.commit, dirty: raw.dirty };
    if (typeof raw.builtAt === 'string' && raw.builtAt.length <= 40) stamp.builtAt = raw.builtAt;
    return stamp;
  } catch {
    return { ...UNKNOWN };
  }
}

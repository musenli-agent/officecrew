// DeepSeek Harness（桌面端 / CLI `dsh`）把会话写在 $DSH_HOME，默认 ~/.dsh：
//   sessions/<slug>/<session-uuid>/session.v4.jsonl.zstd（及更早的 vN / 未压缩 jsonl）
//   storages/workspace.json → 工作区路径和会话列表
//   storages/session_projcache/sessions/<id>.json → 标题和 identity.cwd
// slug 是工作目录的编码（去掉开头的 / 和盘符冒号，其余分隔符变成 -，空格是 ~0020）。
// 办公室只看目录 mtime 和这三份明文元数据：不解压 zstd，也不读凭据。
import { constants, existsSync } from 'node:fs';
import { open, readdir, readFile, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

const SESSION_DIR = /^session-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const PAYLOAD = /^session(?:\.v\d+)?\.jsonl(?:\.zstd)?$/i;
const MAX_JSON_BYTES = 1024 * 1024;

export interface DeepSeekSession {
  /** 目录名，形如 session-<uuid>，和 workspace.json 里的 sessionIds 一致。 */
  id: string;
  /** 本机项目目录（房间）。 */
  cwd: string;
  /** session_projcache 里的标题，没有就用工作区名。 */
  title?: string;
  /** 会话目录里最新一次写入（用来判断工作中 / 休息中 / 离开）。 */
  updatedAt: number;
}

/** DeepSeek 把绝对路径编成 `--Users-me-proj--` 这种 slug。解不出来就返回 undefined。 */
export function decodeDeepseekSlug(slug: string): string | undefined {
  if (slug === '_no-cwd') return undefined;
  const m = /^--(.+)--$/.exec(slug);
  if (!m) return undefined;
  const inner = m[1].replace(/~([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)));
  if (/^[A-Za-z]-/.test(inner)) return `${inner[0].toUpperCase()}:\\${inner.slice(2).replace(/-/g, '\\')}`;
  return `/${inner.replace(/-/g, '/')}`;
}

/**
 * `cutoff` 之后有写入、且还能对应到本机真实目录的会话。
 * 已归档（workspace.json 的 archivedSessionIds）或项目文件夹已经不在的会话不算在场。
 */
export async function deepseekSessions(root: string, cutoff: number): Promise<Map<string, DeepSeekSession>> {
  const out = new Map<string, DeepSeekSession>();
  const { cwdOf, titleOf, archived } = await loadMeta(root);
  const sessionsRoot = join(root, 'sessions');
  const slugs = await readdir(sessionsRoot, { withFileTypes: true }).catch(() => []);
  for (const slug of slugs) {
    if (!slug.isDirectory()) continue;
    const slugCwd = decodeDeepseekSlug(slug.name);
    const slugDir = join(sessionsRoot, slug.name);
    for (const entry of await readdir(slugDir, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory() || !SESSION_DIR.test(entry.name) || archived.has(entry.name)) continue;
      const dir = join(slugDir, entry.name);
      const updatedAt = await sessionMtime(dir);
      if (updatedAt < cutoff) continue;
      const cwd = pickExisting(cwdOf.get(entry.name), slugCwd);
      if (!cwd) continue;
      const title = titleOf.get(entry.name);
      out.set(entry.name, { id: entry.name, cwd, updatedAt, ...(title ? { title } : {}) });
    }
  }
  return out;
}

function pickExisting(...candidates: Array<string | undefined>): string | undefined {
  for (const cwd of candidates) {
    if (cwd && isAbsolute(cwd) && existsSync(cwd)) return cwd;
  }
  return undefined;
}

async function sessionMtime(dir: string): Promise<number> {
  let newest = 0;
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isFile()) continue;
    if (entry.name !== 'session.lock' && !PAYLOAD.test(entry.name)) continue;
    const handle = await open(join(dir, entry.name), constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => undefined);
    if (!handle) continue;
    try {
      const info = await handle.stat();
      if (info.isFile() && info.mtimeMs > newest) newest = info.mtimeMs;
    } finally {
      await handle.close();
    }
  }
  return newest;
}

async function loadMeta(root: string): Promise<{
  cwdOf: Map<string, string>;
  titleOf: Map<string, string>;
  archived: Set<string>;
}> {
  const cwdOf = new Map<string, string>();
  const titleOf = new Map<string, string>();
  const archived = new Set<string>();
  const ws = await readJson(join(root, 'storages', 'workspace.json'));
  const global = asRecord(ws?.global);
  const ids = Array.isArray(global?.archivedSessionIds) ? global.archivedSessionIds : [];
  for (const id of ids) if (typeof id === 'string') archived.add(id);
  const workspaces = asRecord(asRecord(ws?.tables)?.workspaces);
  if (workspaces) {
    for (const value of Object.values(workspaces)) {
      const row = asRecord(value);
      if (!row) continue;
      const path = typeof row.path === 'string' ? row.path : undefined;
      const title = typeof row.title === 'string' && row.title.trim() ? row.title.trim() : undefined;
      const sessionIds = Array.isArray(row.sessionIds) ? row.sessionIds : [];
      for (const id of sessionIds) {
        if (typeof id !== 'string') continue;
        if (path) cwdOf.set(id, path);
        if (title) titleOf.set(id, title);
      }
    }
  }
  const cacheDir = join(root, 'storages', 'session_projcache', 'sessions');
  for (const entry of await readdir(cacheDir, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const id = entry.name.slice(0, -5);
    const rec = asRecord((await readJson(join(cacheDir, entry.name)))?.record);
    const cwd = asRecord(rec?.identity)?.cwd;
    if (typeof cwd === 'string') cwdOf.set(id, cwd);
    const titleVal = asRecord(asRecord(rec?.rows)?.title)?.val;
    const title = typeof titleVal === 'string' ? titleVal.trim() : '';
    if (title) titleOf.set(id, title);
  }
  return { cwdOf, titleOf, archived };
}

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

async function readJson(path: string): Promise<Record<string, unknown> | undefined> {
  const info = await stat(path).catch(() => undefined);
  if (!info?.isFile() || info.size > MAX_JSON_BYTES) return undefined;
  try {
    return asRecord(JSON.parse(await readFile(path, 'utf8')));
  } catch {
    return undefined;
  }
}

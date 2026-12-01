// Cursor 桌面与 Cursor Agent CLI 的会话：~/.cursor/projects/<slug>/agent-transcripts/<uuid>/<uuid>.jsonl
// slug 是工作区路径把 `/` 换成 `-`（开头的 `/` 去掉）。解得出来且文件夹还在，才进办公室。
// 不解出真实目录的（临时目录、纯数字）跳过。kind 只标记来源，办公室里都算同一个 Cursor 账号。
import { constants, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { open, readdir, readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const TITLE_MAX = 90;
const HEAD_BYTES = 32 * 1024;

export type CursorKind = 'ide' | 'cli';

export interface CursorSession {
  id: string;
  cwd: string;
  path: string;
  updatedAt: number;
  size: number;
  kind: CursorKind;
  title?: string;
}

export function decodeCursorProjectSlug(slug: string, home = homedir()): string | undefined {
  if (!slug || slug === 'empty-window') return undefined;
  if (/^\d+$/.test(slug)) return undefined;
  if (slug.startsWith('var-folders-') || slug.startsWith('tmp-')) return undefined;
  const unix = `/${slug.replace(/-/g, '/')}`;
  if (isAbsolute(unix) && existsSync(unix)) return unix;
  const underHome = join(home, slug.replace(/-/g, '/'));
  if (existsSync(underHome)) return underHome;
  if (/^[A-Za-z]-/.test(slug)) {
    const win = `${slug[0].toUpperCase()}:\\${slug.slice(2).replace(/-/g, '\\')}`;
    if (existsSync(win)) return win;
  }
  return undefined;
}

function looksCliSlug(slug: string): boolean {
  return /^\d+$/.test(slug) || slug.startsWith('var-folders-') || slug.startsWith('tmp-') || UUID.test(slug);
}

function stripQuery(text: string): string {
  return text
    .replace(/<timestamp>[\s\S]*?<\/timestamp>/gi, '')
    .replace(/<\/?user_query>/gi, '')
    .replace(/<\/?[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function titleOf(path: string): Promise<string | undefined> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => undefined);
  if (!handle) return undefined;
  try {
    const buf = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    for (const line of buf.toString('utf8', 0, bytesRead).split('\n')) {
      if (!line.trim()) continue;
      let row: Record<string, unknown>;
      try {
        row = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (row.role !== 'user') continue;
      const message = row.message && typeof row.message === 'object' ? (row.message as { content?: unknown }) : undefined;
      const content = message?.content;
      let raw = '';
      if (typeof content === 'string') raw = content;
      else if (Array.isArray(content)) {
        for (const part of content) {
          if (part && typeof part === 'object' && (part as { type?: string }).type === 'text') {
            const t = (part as { text?: unknown }).text;
            if (typeof t === 'string') raw += t;
          }
        }
      }
      const title = stripQuery(raw);
      if (title) return title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1)}…` : title;
    }
  } finally {
    await handle.close();
  }
  return undefined;
}

function cliCwds(state: unknown, home: string): string[] {
  if (!state || typeof state !== 'object') return [];
  const map = (state as { workerIdsByDisplayName?: unknown }).workerIdsByDisplayName;
  if (!map || typeof map !== 'object') return [];
  const out: string[] = [];
  for (const key of Object.keys(map as Record<string, unknown>)) {
    const name = key.split(' @ ')[0]?.trim() ?? '';
    const expanded = name.replace(/^~(?=\/|$)/, home);
    if (isAbsolute(expanded) && existsSync(expanded)) out.push(expanded);
  }
  return out;
}

export async function cursorSessions(
  root: string,
  cutoff: number,
  home = homedir(),
): Promise<Map<string, CursorSession>> {
  const out = new Map<string, CursorSession>();
  const projects = join(root, 'projects');
  const entries = await readdir(projects, { withFileTypes: true }).catch(() => []);
  let cliMapped: string[] = [];
  try {
    const raw = await readFile(join(root, 'agent-cli-state.json'), 'utf8');
    cliMapped = cliCwds(JSON.parse(raw), home);
  } catch {
    /* 没有 CLI 状态文件就算没有映射。 */
  }
  for (const proj of entries) {
    if (!proj.isDirectory()) continue;
    const cwd = decodeCursorProjectSlug(proj.name, home);
    // 解不出本机目录就不进办公室（不编造房间）。CLI 临时 slug 也跳过。
    if (!cwd) continue;
    const transcripts = join(projects, proj.name, 'agent-transcripts');
    const sessions = await readdir(transcripts, { withFileTypes: true }).catch(() => []);
    for (const session of sessions) {
      if (!session.isDirectory() || !UUID.test(session.name)) continue;
      const file = join(transcripts, session.name, `${session.name}.jsonl`);
      const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => undefined);
      if (!handle) continue;
      try {
        const info = await handle.stat();
        if (!info.isFile() || !info.size || info.mtimeMs < cutoff) continue;
        const kind: CursorKind = cliMapped.includes(cwd) || looksCliSlug(proj.name) ? 'cli' : 'ide';
        const title = await titleOf(file);
        out.set(session.name, {
          id: session.name,
          cwd,
          path: file,
          updatedAt: info.mtimeMs,
          size: info.size,
          kind,
          ...(title ? { title } : {}),
        });
      } finally {
        await handle.close();
      }
    }
  }
  return out;
}


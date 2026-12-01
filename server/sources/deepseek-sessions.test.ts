// DeepSeek Harness：~/.dsh/sessions/<slug>/<session-id>/ 加 workspace.json / projcache。
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../test/fixtures';
import { decodeDeepseekSlug, deepseekSessions } from './deepseek-sessions';

const SID = 'session-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const OTHER = 'session-bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

async function writeHarness(root: string, opts: {
  cwd: string;
  title?: string;
  archived?: boolean;
  sessionId?: string;
  slug?: string;
  workspacePath?: string;
}): Promise<void> {
  const sessionId = opts.sessionId ?? SID;
  const slug = opts.slug ?? `--${opts.cwd.replace(/^\//, '').replace(/\//g, '-')}--`;
  const dir = join(root, 'sessions', slug, sessionId);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'session.v4.jsonl.zstd'), 'payload');
  await writeJson(join(root, 'storages', 'workspace.json'), {
    global: { archivedSessionIds: opts.archived ? [sessionId] : [] },
    tables: {
      workspaces: {
        w1: {
          path: opts.workspacePath ?? opts.cwd,
          title: 'proj',
          sessionIds: [sessionId],
        },
      },
    },
  });
  if (opts.title) {
    await writeJson(join(root, 'storages', 'session_projcache', 'sessions', `${sessionId}.json`), {
      record: {
        identity: { cwd: opts.cwd },
        rows: { title: { val: opts.title } },
      },
    });
  }
}

describe('deepseek-sessions', () => {
  it('decodeDeepseekSlug 还原 Unix / Windows 路径（目录名里的连字符无法区分）', () => {
    expect(decodeDeepseekSlug('--Users-me-workCoding-EPCC-app--')).toBe('/Users/me/workCoding/EPCC/app');
    expect(decodeDeepseekSlug('--C-Users-you-my~0020project--')).toBe('C:\\Users\\you\\my project');
    expect(decodeDeepseekSlug('_no-cwd')).toBeUndefined();
    expect(decodeDeepseekSlug('not-a-slug')).toBeUndefined();
  });

  it('读出近期会话的目录、标题，归档和失踪的项目不算', async () => {
    const tmp = tempDir();
    try {
      await writeHarness(tmp.dir, { cwd: tmp.dir, title: '你好' });
      const recent = await deepseekSessions(tmp.dir, Date.now() - 60_000);
      expect([...recent.keys()]).toEqual([SID]);
      expect(recent.get(SID)).toMatchObject({ cwd: tmp.dir, title: '你好' });
      expect(recent.get(SID)!.updatedAt).toBeGreaterThan(0);

      expect((await deepseekSessions(tmp.dir, Date.now() + 60_000)).size).toBe(0);

      const missing = tempDir();
      try {
        await writeHarness(missing.dir, { cwd: join(missing.dir, 'gone'), title: 'x' });
        expect((await deepseekSessions(missing.dir, Date.now() - 60_000)).size).toBe(0);
      } finally {
        missing.cleanup();
      }

      await writeHarness(tmp.dir, { cwd: tmp.dir, title: '归档', archived: true, sessionId: OTHER });
      expect((await deepseekSessions(tmp.dir, Date.now() - 60_000)).has(OTHER)).toBe(false);
    } finally {
      tmp.cleanup();
    }
  });

  it('没有 workspace.json 时用 projcache 的 cwd', async () => {
    const tmp = tempDir();
    try {
      const dir = join(tmp.dir, 'sessions', '--no-workspace--', SID);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'session.lock'), '');
      await writeJson(join(tmp.dir, 'storages', 'session_projcache', 'sessions', `${SID}.json`), {
        record: { identity: { cwd: tmp.dir }, rows: { title: { val: '无工作区' } } },
      });
      const sessions = await deepseekSessions(tmp.dir, Date.now() - 60_000);
      expect(sessions.get(SID)).toMatchObject({ cwd: tmp.dir, title: '无工作区' });
    } finally {
      tmp.cleanup();
    }
  });
});

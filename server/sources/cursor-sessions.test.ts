import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../test/fixtures';
import { cursorSessions, decodeCursorProjectSlug } from './cursor-sessions';

const SID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

describe('cursor sessions', () => {
  it('decodeCursorProjectSlug recusa slug que não é pasta real', () => {
    expect(decodeCursorProjectSlug('empty-window')).toBeUndefined();
    expect(decodeCursorProjectSlug('1778081136082')).toBeUndefined();
    expect(decodeCursorProjectSlug('var-folders-abc')).toBeUndefined();
  });

  it('lista jsonl recente com cwd em $home/proj e título da primeira pergunta', async () => {
    const tmp = tempDir();
    const proj = join(tmp.dir, 'proj');
    mkdirSync(proj);
    const cursorRoot = join(tmp.dir, '.cursor');
    const dir = join(cursorRoot, 'projects', 'proj', 'agent-transcripts', SID);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, `${SID}.jsonl`),
      `${JSON.stringify({ role: 'user', message: { content: [{ type: 'text', text: '<user_query>把办公室改亮一点</user_query>' }] } })}\n`,
    );
    const found = await cursorSessions(cursorRoot, Date.now() - 60_000, tmp.dir);
    expect([...found.values()]).toEqual([
      expect.objectContaining({ id: SID, cwd: proj, kind: 'ide', title: '把办公室改亮一点' }),
    ]);
    expect(decodeCursorProjectSlug('proj', tmp.dir)).toBe(proj);
    tmp.cleanup();
  });
});

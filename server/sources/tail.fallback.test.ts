// 使用帮不上忙的 stat 的 FileTail：没有 statx 的 Linux（WSL1、旧的 seccomp），在那里 Node 会把 ctime 当作
// birthtime 返回；以及一个会复用已删除文件 inode 的文件系统（ext4）。node:fs 只在这个
// 文件中被替换，以便在任何系统上模拟这两种情况。
import { appendFileSync, rmSync, writeFileSync, type Stats } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tempDir } from '../test/fixtures';
import { FileTail } from './tail';

const sim = vi.hoisted(() => ({ birthIsCtime: false, sameIno: false }));

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  const fake = (st: Stats): Stats => {
    if (sim.birthIsCtime) st.birthtimeMs = st.ctimeMs;
    if (sim.sameIno) st.ino = 1;
    return st;
  };
  return { ...fs, fstatSync: (fd: number) => fake(fs.fstatSync(fd)), statSync: (path: string) => fake(fs.statSync(path)) };
});

/** 等待文件系统时钟走动（ext4 以几毫秒的 tick 记录时间）。 */
const tick = () => new Promise((ok) => setTimeout(ok, 15));

describe('FileTail com stat que não ajuda', () => {
  let tmp: ReturnType<typeof tempDir>;
  let file: string;
  beforeEach(() => {
    tmp = tempDir();
    file = join(tmp.dir, 'a.jsonl');
  });
  afterEach(() => {
    sim.birthIsCtime = false;
    sim.sameIno = false;
    tmp.cleanup();
  });

  it('Linux sem statx (birthtime = ctime): linhas acrescentadas não contam como troca', async () => {
    sim.birthIsCtime = true;
    writeFileSync(file, '{"a":1}\n');
    const t = new FileTail(file);
    t.seekTail(1024);
    expect(t.read().lines).toEqual(['{"a":1}']);
    for (const n of [2, 3]) {
      await tick();
      appendFileSync(file, `{"a":${n}}\n`);
      expect(t.read()).toMatchObject({ reset: false, lines: [`{"a":${n}}`] });
    }
  });

  it('inode reaproveitado: a troca aparece pelo começo do arquivo, com ou sem birthtime de verdade', async () => {
    sim.sameIno = true;
    // 在 NTFS 上，同名文件在 15 秒内重建会继承被删除文件的 birthtime（“tunneling”）：由于
    // 模拟的 inode 相同，FileTail 无从察觉这次更换。那里 inode 不会重复（文件 id 会变），
    // 所以只有 birthtime = ctime 的变体有效。
    for (const birthIsCtime of process.platform === 'win32' ? [true] : [false, true]) {
      sim.birthIsCtime = birthIsCtime;
      writeFileSync(file, 'velho-1\n');
      const t = new FileTail(file);
      t.read();
      await tick();
      rmSync(file);
      writeFileSync(file, 'novo-1\nnovo-2\n');
      expect(t.read()).toMatchObject({ reset: true, lines: ['novo-1', 'novo-2'] });
    }
  });
});

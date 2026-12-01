// 原子写入的回退路径：桌面版 Electron 子进程里 rename 会返回 EPERM，
// 这里用替换过的 node:fs 复现该错误，确认写入仍然成功、不留临时文件。
import { readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tempDir } from './test/fixtures';
import { renameIsBlocked, resetRenameBlocked, sweepStaleTmpSync, writeFileAtomicSync } from './fs-write';

const sim = vi.hoisted(() => ({ denyRename: false, renames: 0 }));

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return {
    ...fs,
    renameSync: (from: string, to: string) => {
      sim.renames++;
      if (sim.denyRename) {
        const err = new Error('EPERM: operation not permitted') as NodeJS.ErrnoException;
        err.code = 'EPERM';
        throw err;
      }
      return fs.renameSync(from, to);
    },
  };
});

describe('writeFileAtomicSync', () => {
  let tmp: ReturnType<typeof tempDir>;
  let file: string;

  beforeEach(() => {
    sim.denyRename = false;
    sim.renames = 0;
    resetRenameBlocked();
    tmp = tempDir();
    file = join(tmp.dir, 'names.json');
  });

  afterEach(() => {
    sim.denyRename = false;
    resetRenameBlocked();
    tmp.cleanup();
  });

  it('grava pelo caminho atômico e não deixa temporários', () => {
    writeFileAtomicSync(file, '{"a":1}');
    expect(readFileSync(file, 'utf8')).toBe('{"a":1}');
    expect(sim.renames).toBe(1);
    expect(renameIsBlocked()).toBe(false);
    expect(readdirSync(tmp.dir)).toEqual(['names.json']);
  });

  it('quando o rename dá EPERM, cai para sobrescrita direta e limpa o temporário', () => {
    sim.denyRename = true;
    writeFileAtomicSync(file, '{"b":2}');
    expect(readFileSync(file, 'utf8')).toBe('{"b":2}');
    expect(renameIsBlocked()).toBe(true);
    expect(readdirSync(tmp.dir)).toEqual(['names.json']);
  });

  it('depois da primeira recusa não tenta mais rename nas gravações seguintes', () => {
    sim.denyRename = true;
    writeFileAtomicSync(file, '{"c":3}');
    expect(sim.renames).toBe(1);
    writeFileAtomicSync(file, '{"d":4}');
    expect(sim.renames).toBe(1);
    expect(readFileSync(file, 'utf8')).toBe('{"d":4}');
  });

  it('cria o diretório que ainda não existe', () => {
    const nested = join(tmp.dir, 'stats', '2026-11-30.json');
    writeFileAtomicSync(nested, '{"e":5}');
    expect(readFileSync(nested, 'utf8')).toBe('{"e":5}');
  });
});

describe('sweepStaleTmpSync', () => {
  let tmp: ReturnType<typeof tempDir>;

  beforeEach(() => {
    tmp = tempDir();
  });

  afterEach(() => {
    tmp.cleanup();
  });

  it('remove temporários antigos e preserva o arquivo e os recentes', () => {
    const file = join(tmp.dir, 'names.json');
    const oldTmp = join(tmp.dir, 'names.json.111.tmp');
    const freshTmp = join(tmp.dir, 'names.json.222.tmp');
    writeFileSync(file, '{}');
    writeFileSync(oldTmp, 'old');
    writeFileSync(freshTmp, 'fresh');
    const twoHoursAgo = new Date(Date.now() - 2 * 3_600_000);
    utimesSync(oldTmp, twoHoursAgo, twoHoursAgo);

    sweepStaleTmpSync(file);

    expect(readdirSync(tmp.dir).sort()).toEqual(['names.json', 'names.json.222.tmp']);
  });

  it('ignora arquivos que não são temporários deste arquivo', () => {
    const file = join(tmp.dir, 'names.json');
    writeFileSync(file, '{}');
    writeFileSync(join(tmp.dir, 'stats.333.tmp'), 'x');
    writeFileSync(join(tmp.dir, 'names.json.444.bak'), 'x');

    sweepStaleTmpSync(file, 0);

    expect(readdirSync(tmp.dir).sort()).toEqual(['names.json', 'names.json.444.bak', 'stats.333.tmp']);
  });
});

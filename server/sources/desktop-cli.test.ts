import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../test/fixtures';
import { binOnPath, discoverDesktopCliDir } from './desktop-cli';

describe('desktop CLI', () => {
  it('binOnPath 只认 PATH 里的可执行名', () => {
    const tmp = tempDir();
    try {
      writeFileSync(join(tmp.dir, 'workbuddy-cli'), '');
      expect(binOnPath(['workbuddy-cli'], { PATH: tmp.dir }, 'darwin')).toBe(true);
      expect(binOnPath(['workbuddy-cli'], { PATH: join(tmp.dir, 'missing') }, 'darwin')).toBe(false);
    } finally {
      tmp.cleanup();
    }
  });

  it('discoverDesktopCliDir 只要与桌面版不同的目录', () => {
    const tmp = tempDir();
    try {
      const desktop = join(tmp.dir, '.workbuddy');
      const cli = join(tmp.dir, '.workbuddy-cli');
      mkdirSync(join(desktop, 'projects'), { recursive: true });
      mkdirSync(join(cli, 'projects'), { recursive: true });
      expect(discoverDesktopCliDir('workbuddy', {}, tmp.dir, desktop)).toBe(cli);
      expect(discoverDesktopCliDir('workbuddy', { OFFICECREW_WORKBUDDY_CLI_DIR: desktop }, tmp.dir, desktop)).toBeUndefined();
    } finally {
      tmp.cleanup();
    }
  });
});

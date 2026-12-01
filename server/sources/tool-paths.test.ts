import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../test/fixtures';
import {
  applyToolPathFile,
  discoverDeepseekDir,
  discoverWorkbuddyDir,
  inspectToolPaths,
  parseToolPathFile,
  readToolPathFile,
  writeToolPathFile,
} from './tool-paths';

describe('tool-paths', () => {
  it('parseToolPathFile 丢掉空值和未知键', () => {
    expect(parseToolPathFile(null)).toEqual({});
    expect(parseToolPathFile({ claudeDirs: ' ~/a , /b ', extra: 1, workbuddyDir: '  ' })).toEqual({
      claudeDirs: ['~/a', '/b'],
    });
    expect(parseToolPathFile({ claudeDirs: [], doubaoDir: '/d', deepseekDir: '/s' })).toEqual({ doubaoDir: '/d', deepseekDir: '/s' });
  });

  it('applyToolPathFile 只填环境变量里还没有的项', () => {
    const file = { claudeDirs: ['/from-file'], workbuddyDir: '/wb', doubaoDir: '/db' };
    const env = applyToolPathFile({ OFFICECREW_CLAUDE_DIRS: '/from-env' }, file);
    expect(env.OFFICECREW_CLAUDE_DIRS).toBe('/from-env');
    expect(env.OFFICECREW_WORKBUDDY_DIR).toBe('/wb');
    expect(env.OFFICECREW_DOUBAO_DIR).toBe('/db');
  });

  it('discoverWorkbuddyDir 默认 ~/.workbuddy，可用环境变量改', () => {
    const tmp = tempDir();
    try {
      expect(discoverWorkbuddyDir({}, tmp.dir)).toBeUndefined();
      mkdirSync(join(tmp.dir, '.workbuddy', 'projects'), { recursive: true });
      expect(discoverWorkbuddyDir({}, tmp.dir)).toBe(join(tmp.dir, '.workbuddy'));
      const custom = join(tmp.dir, 'alt-wb');
      mkdirSync(join(custom, 'projects'), { recursive: true });
      expect(discoverWorkbuddyDir({ OFFICECREW_WORKBUDDY_DIR: custom }, tmp.dir)).toBe(custom);
    } finally {
      tmp.cleanup();
    }
  });

  it('discoverDeepseekDir 默认 ~/.dsh，可用环境变量改', () => {
    const tmp = tempDir();
    try {
      expect(discoverDeepseekDir({}, tmp.dir)).toBeUndefined();
      mkdirSync(join(tmp.dir, '.dsh', 'sessions'), { recursive: true });
      expect(discoverDeepseekDir({}, tmp.dir)).toBe(join(tmp.dir, '.dsh'));
      const custom = join(tmp.dir, 'alt-dsh');
      mkdirSync(join(custom, 'sessions'), { recursive: true });
      expect(discoverDeepseekDir({ OFFICECREW_DEEPSEEK_DIR: custom }, tmp.dir)).toBe(custom);
      const dshHome = join(tmp.dir, 'dsh-home');
      mkdirSync(join(dshHome, 'sessions'), { recursive: true });
      expect(discoverDeepseekDir({ DSH_HOME: dshHome }, tmp.dir)).toBe(dshHome);
    } finally {
      tmp.cleanup();
    }
  });

  it('paths.json 覆盖自动发现，环境变量再盖过文件', () => {
    const tmp = tempDir();
    try {
      const dataDir = join(tmp.dir, '.officecrew');
      mkdirSync(dataDir, { recursive: true });
      const custom = join(tmp.dir, 'my-wb');
      mkdirSync(join(custom, 'projects'), { recursive: true });
      writeToolPathFile(dataDir, { workbuddyDir: custom });
      expect(readToolPathFile(dataDir)).toEqual({ workbuddyDir: custom });
      const fromFile = inspectToolPaths({ env: {}, home: tmp.dir, dataDir });
      expect(fromFile.resolved.workbuddyDir).toBe(custom);
      expect(fromFile.envLocked.workbuddyDir).toBe(false);

      const envDir = join(tmp.dir, 'env-wb');
      mkdirSync(join(envDir, 'projects'), { recursive: true });
      const locked = inspectToolPaths({
        env: { OFFICECREW_WORKBUDDY_DIR: envDir },
        home: tmp.dir,
        dataDir,
      });
      expect(locked.resolved.workbuddyDir).toBe(envDir);
      expect(locked.envLocked.workbuddyDir).toBe(true);
      expect(JSON.parse(readFileSync(join(dataDir, 'paths.json'), 'utf8'))).toEqual({ workbuddyDir: custom });
    } finally {
      tmp.cleanup();
    }
  });

  it('损坏的 paths.json 当成没有覆盖', () => {
    const tmp = tempDir();
    try {
      const dataDir = join(tmp.dir, '.officecrew');
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(join(dataDir, 'paths.json'), '{not json');
      expect(readToolPathFile(dataDir)).toEqual({});
    } finally {
      tmp.cleanup();
    }
  });
});

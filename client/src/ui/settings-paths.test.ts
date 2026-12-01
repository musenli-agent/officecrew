import { describe, expect, it } from 'vitest';
import { fileValue, pathBadgeKind, pathFound, pathPlaceholder, type PathStatus } from './settings-paths';

const status = (over: Partial<PathStatus> = {}): PathStatus => ({
  file: {},
  resolved: {
    claudeDirs: ['/Users/a/.claude'],
    codexDirs: [],
    traeEvents: '/e',
    cursorDir: '/Users/a/.cursor',
  },
  exists: {
    claudeDirs: [true],
    codexDirs: [],
    workbuddyDir: false,
    traeDir: false,
    traeWorkspaces: false,
    traeEvents: true,
    doubaoDir: false,
    deepseekDir: false,
    cursorDir: true,
  },
  envLocked: {},
  ...over,
});

describe('工具目录行', () => {
  it('留空覆盖时输入框用已解析路径做占位，不把路径再写进输入值', () => {
    const s = status();
    expect(fileValue(s, { key: 'cursorDir' })).toBe('');
    expect(pathPlaceholder(s, { key: 'cursorDir', placeholder: '~/.cursor' })).toBe('/Users/a/.cursor');
    expect(pathFound(s, { key: 'cursorDir' })).toBe(true);
    expect(pathBadgeKind(s, { key: 'cursorDir' }, false)).toBe('found');
    expect(pathBadgeKind(s, { key: 'workbuddyDir' }, false)).toBe('missing');
  });

  it('环境变量锁定优先于已找到', () => {
    expect(pathBadgeKind(status(), { key: 'cursorDir' }, true)).toBe('locked');
  });

  it('已写入的覆盖显示在输入值里；列表用逗号拼接', () => {
    const s = status({
      file: { cursorDir: '/custom/.cursor', claudeDirs: ['/a/.claude', '/b/.claude'] },
    });
    expect(fileValue(s, { key: 'cursorDir' })).toBe('/custom/.cursor');
    expect(fileValue(s, { key: 'claudeDirs', list: true })).toBe('/a/.claude, /b/.claude');
    expect(pathPlaceholder(s, { key: 'claudeDirs', list: true, placeholder: '~/.claude' })).toBe('/Users/a/.claude');
  });
});

// TRAE CN 和豆包工作目录探测：按平台给出候选、环境变量覆盖、只返回实际存在的目录。
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../test/fixtures';
import { configRoot, discoverDesktopDirs, expandDesktopPath, firstExisting } from './desktop-dirs';

describe('desktop-dirs', () => {
  it('configRoot 按平台给出三套布局', () => {
    const home = '/home/u';
    expect(configRoot('darwin', {}, home)).toBe(join(home, 'Library', 'Application Support'));
    expect(configRoot('linux', {}, home)).toBe(join(home, '.config'));
    expect(configRoot('win32', { APPDATA: 'C:\\Users\\u\\AppData\\Roaming' }, home)).toBe('C:\\Users\\u\\AppData\\Roaming');
    expect(configRoot('linux', { XDG_CONFIG_HOME: '/xdg' }, home)).toBe('/xdg');
  });

  it('expandDesktopPath 展开 ~、HOME 和各平台的变量', () => {
    const home = '/home/u';
    expect(expandDesktopPath('~/x', {}, home)).toBe(join(home, 'x'));
    expect(expandDesktopPath('$HOME/x', {}, home)).toBe(join(home, 'x'));
    expect(expandDesktopPath('%APPDATA%/DoubaoWork', { APPDATA: '/roaming' }, home)).toBe('/roaming/DoubaoWork');
    expect(expandDesktopPath('%LOCALAPPDATA%/x', { LOCALAPPDATA: '/local' }, home)).toBe('/local/x');
  });

  it('macOS：命中 Application Support 下的目录', () => {
    const tmp = tempDir();
    try {
      const support = join(tmp.dir, 'Library', 'Application Support');
      const doubao = join(support, 'DoubaoWork');
      const traeWs = join(support, 'Trae CN', 'User', 'workspaceStorage');
      const trae = join(tmp.dir, '.trae-cn');
      mkdirSync(doubao, { recursive: true });
      mkdirSync(traeWs, { recursive: true });
      mkdirSync(trae, { recursive: true });
      const d = discoverDesktopDirs({}, 'darwin', tmp.dir, tmp.dir);
      expect(d.doubao).toBe(doubao);
      expect(d.trae).toBe(trae);
      expect(d.traeWorkspaces).toBe(traeWs);
      expect(d.traeEvents).toBe(join(tmp.dir, '.trae', 'office-events'));
    } finally {
      tmp.cleanup();
    }
  });

  it('Linux：命中 XDG_CONFIG_HOME（环境变量）下的目录', () => {
    const tmp = tempDir();
    try {
      const xdg = join(tmp.dir, 'config');
      const doubao = join(xdg, 'DoubaoWork');
      const traeWs = join(xdg, 'Trae CN', 'User', 'workspaceStorage');
      mkdirSync(doubao, { recursive: true });
      mkdirSync(traeWs, { recursive: true });
      mkdirSync(join(tmp.dir, '.trae-cn'), { recursive: true });
      const d = discoverDesktopDirs({ XDG_CONFIG_HOME: xdg }, 'linux', tmp.dir, tmp.dir);
      expect(d.doubao).toBe(doubao);
      expect(d.traeWorkspaces).toBe(traeWs);
      expect(d.trae).toBe(join(tmp.dir, '.trae-cn'));
    } finally {
      tmp.cleanup();
    }
  });

  it('Windows：命中 APPDATA 下的目录', () => {
    const tmp = tempDir();
    try {
      const roaming = join(tmp.dir, 'Roaming');
      const doubao = join(roaming, 'DoubaoWork');
      const traeWs = join(roaming, 'Trae CN', 'User', 'workspaceStorage');
      mkdirSync(doubao, { recursive: true });
      mkdirSync(traeWs, { recursive: true });
      mkdirSync(join(tmp.dir, '.trae-cn'), { recursive: true });
      const d = discoverDesktopDirs({ APPDATA: roaming }, 'win32', tmp.dir, tmp.dir);
      expect(d.doubao).toBe(doubao);
      expect(d.traeWorkspaces).toBe(traeWs);
    } finally {
      tmp.cleanup();
    }
  });

  it('TRAE 事件目录：覆盖 > dataDir > 仓库内旧路径', () => {
    const tmp = tempDir();
    try {
      const dataDir = join(tmp.dir, 'data');
      const cwd = join(tmp.dir, 'repo');
      const legacy = join(cwd, '.trae', 'office-events');
      mkdirSync(legacy, { recursive: true });
      expect(discoverDesktopDirs({}, 'darwin', tmp.dir, cwd).traeEvents).toBe(legacy);
      expect(discoverDesktopDirs({}, 'darwin', tmp.dir, cwd, dataDir).traeEvents).toBe(legacy);
      const canonical = join(dataDir, 'trae-events');
      mkdirSync(canonical, { recursive: true });
      expect(discoverDesktopDirs({}, 'darwin', tmp.dir, cwd, dataDir).traeEvents).toBe(canonical);
      const custom = join(tmp.dir, 'events');
      expect(discoverDesktopDirs({ OFFICECREW_TRAE_EVENTS: custom }, 'darwin', tmp.dir, cwd, dataDir).traeEvents).toBe(custom);
    } finally {
      tmp.cleanup();
    }
  });

  it('环境变量覆盖优先于平台候选', () => {
    const tmp = tempDir();
    try {
      const custom = join(tmp.dir, 'my-doubao');
      mkdirSync(custom, { recursive: true });
      const d = discoverDesktopDirs({ OFFICECREW_DOUBAO_DIR: custom }, 'darwin', tmp.dir, tmp.dir);
      expect(d.doubao).toBe(custom);
    } finally {
      tmp.cleanup();
    }
  });

  it('目录不存在时不注册数据源', () => {
    const tmp = tempDir();
    try {
      const d = discoverDesktopDirs({}, 'linux', tmp.dir, tmp.dir);
      expect(d.doubao).toBeUndefined();
      expect(d.trae).toBeUndefined();
      expect(d.traeWorkspaces).toBeUndefined();
    } finally {
      tmp.cleanup();
    }
  });

  it('firstExisting 取第一个存在的路径', () => {
    const tmp = tempDir();
    try {
      const existing = join(tmp.dir, 'exists');
      mkdirSync(existing);
      expect(firstExisting([join(tmp.dir, 'nope'), existing])).toBe(existing);
      expect(firstExisting([join(tmp.dir, 'nope')])).toBeUndefined();
    } finally {
      tmp.cleanup();
    }
  });
});

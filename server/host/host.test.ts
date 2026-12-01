import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { quitWhenLastWindowCloses } from './policy.cjs';
import { hostFor } from './host';

describe('host', () => {
  it('darwin：Application Support、open、dns-sd，关窗不退出', () => {
    const host = hostFor('darwin');
    const home = '/home/u';
    expect(host.id).toBe('darwin');
    expect(host.quitWhenLastWindowCloses).toBe(false);
    expect(host.quitWhenLastWindowCloses).toBe(quitWhenLastWindowCloses('darwin'));
    expect(host.configRoot({}, home)).toBe(join(home, 'Library', 'Application Support'));
    expect(host.openCommand()).toEqual({ file: 'open', args: [] });
    expect(host.binName('codex')).toBe('codex');
    expect(host.shell({})).toBe(true);
    expect(host.probePty).toBe(true);
    expect(host.mdnsCommand('myclaude', '192.168.1.10', 443)).toEqual({
      cmd: 'dns-sd',
      args: ['-P', 'OfficeCrew (myclaude)', '_https._tcp', 'local', '443', 'myclaude.local', '192.168.1.10'],
    });
  });

  it('win32：APPDATA、cmd start、codex.exe、关窗即退出、没有 mDNS', () => {
    const host = hostFor('win32');
    const home = '/home/u';
    expect(host.quitWhenLastWindowCloses).toBe(true);
    expect(host.configRoot({ APPDATA: 'C:\\Users\\u\\AppData\\Roaming' }, home)).toBe('C:\\Users\\u\\AppData\\Roaming');
    expect(host.configRoot({}, home)).toBe(join(home, 'AppData', 'Roaming'));
    expect(host.openCommand()).toEqual({ file: 'cmd', args: ['/c', 'start', '""'] });
    expect(host.binName('codex')).toBe('codex.exe');
    expect(host.probePty).toBe(false);
    expect(host.mdnsCommand('myclaude', '192.168.1.10', 443)).toBeUndefined();
    expect(host.shell({})).toBe(true);
  });

  it('linux：XDG、xdg-open、avahi', () => {
    const host = hostFor('linux');
    const home = '/home/u';
    expect(host.configRoot({}, home)).toBe(join(home, '.config'));
    expect(host.configRoot({ XDG_CONFIG_HOME: '/xdg' }, home)).toBe('/xdg');
    expect(host.openCommand()).toEqual({ file: 'xdg-open', args: [] });
    expect(host.mdnsCommand('myclaude', '192.168.1.10', 443)).toEqual({
      cmd: 'avahi-publish',
      args: ['-a', '-R', 'myclaude.local', '192.168.1.10'],
    });
    expect(host.quitWhenLastWindowCloses).toBe(true);
  });

  it('其余 Unix 打开用 xdg-open，但没有 mDNS', () => {
    const host = hostFor('freebsd');
    expect(host.openCommand().file).toBe('xdg-open');
    expect(host.configRoot({}, '/home/u')).toBe(join('/home/u', '.config'));
    expect(host.mdnsCommand('a', '1.1.1.1', 1)).toBeUndefined();
    expect(host.quitWhenLastWindowCloses).toBe(true);
  });

  it('可执行文件：Windows 不要求执行位，并按 .exe 查找', () => {
    const dir = mkdtempSync(join(tmpdir(), 'officecrew-host-'));
    try {
      const file = join(dir, 'claude');
      writeFileSync(file, '');
      chmodSync(file, 0o644);
      expect(hostFor('darwin').isExecutable(file)).toBe(false);
      expect(hostFor('win32').isExecutable(file)).toBe(true);
      writeFileSync(join(dir, 'claude.exe'), '');
      expect(hostFor('win32').findExecutable('claude', { PATH: dir })).toBe(join(dir, 'claude.exe'));
      expect(hostFor('darwin').findExecutable('claude', { PATH: dir })).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('Windows 的 shell 沿着 git.exe 找到 Git Bash', () => {
    const root = mkdtempSync(join(tmpdir(), 'officecrew-bash-'));
    try {
      const cmd = join(root, 'cmd');
      mkdirSync(cmd);
      writeFileSync(join(cmd, 'git.exe'), '');
      const bash = join(root, 'bin', 'bash.exe');
      mkdirSync(join(root, 'bin'));
      writeFileSync(bash, '');
      expect(hostFor('win32').shell({ PATH: cmd })).toBe(bash);
      expect(hostFor('win32').shell({ PATH: cmd, CLAUDE_CODE_GIT_BASH_PATH: bash })).toBe(bash);
      expect(hostFor('darwin').shell({ PATH: cmd })).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('无效 pid 不查进程', async () => {
    expect(await hostFor('win32').readProc(0)).toBeUndefined();
    expect(await hostFor('darwin').readProc(-1)).toBeUndefined();
  });
});

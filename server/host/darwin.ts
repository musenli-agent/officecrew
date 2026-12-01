// macOS：Application Support、open、scutil、dns-sd、LaunchAgent。
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { tr } from '../../shared/i18n';
import { macConfigRoot } from './paths';
import { createPosixHost, type HostBody } from './posix';
import { escapeXml, servicePathEnv } from './service';
import type { BackgroundService, RunSync } from './types';

function plistPath(home: string, label: string): string {
  return join(home, 'Library', 'LaunchAgents', `${label}.plist`);
}

function uid(): number {
  return process.getuid?.() ?? userInfo().uid;
}

export function installLaunchd(spec: BackgroundService): string {
  const xml = escapeXml;
  const pathEnv = servicePathEnv();
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${spec.label}</string>
  <key>WorkingDirectory</key><string>${xml(spec.root)}</string>
  <key>ProgramArguments</key>
  <array>${spec.cmd.map((c) => `<string>${xml(c)}</string>`).join('')}</array>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>${xml(pathEnv)}</string><key>HOME</key><string>${xml(spec.home)}</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>${xml(join(spec.logDir, 'remote-mdns.log'))}</string>
  <key>StandardErrorPath</key><string>${xml(join(spec.logDir, 'remote-mdns.log'))}</string>
</dict>
</plist>
`;
  const file = plistPath(spec.home, spec.label);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, plist);
  const domain = `gui/${uid()}`;
  spawnSync('launchctl', ['bootout', `${domain}/${spec.label}`], { stdio: 'ignore' });
  const r = spawnSync('launchctl', ['bootstrap', domain, file], { encoding: 'utf8' });
  return r.status === 0
    ? tr('服务 {0} 已启用（日志：~/.officecrew/logs/remote-mdns.log）', [spec.label])
    : tr('无法启用服务：{0}', [String(r.stderr).trim()]);
}

export function removeLaunchd(spec: Pick<BackgroundService, 'home' | 'label'>): void {
  const file = plistPath(spec.home, spec.label);
  if (!existsSync(file)) return;
  spawnSync('launchctl', ['bootout', `gui/${uid()}/${spec.label}`], { stdio: 'ignore' });
  rmSync(file, { force: true });
}

function localHostName(run: RunSync): string | undefined {
  const r = run('scutil', ['--get', 'LocalHostName'], { encoding: 'utf8' });
  const name = typeof r.stdout === 'string' ? r.stdout.trim() : '';
  if (r.status === 0 && /^[A-Za-z0-9-]{1,63}$/.test(name)) return `${name.toLowerCase()}.local`;
  return undefined;
}

function defaultRouteInterface(): string | undefined {
  const r = spawnSync('route', ['-n', 'get', 'default'], { encoding: 'utf8' });
  return /interface:\s*(\S+)/.exec(String(r.stdout))?.[1];
}

export const darwinHost: HostBody = createPosixHost('darwin', {
  configRoot: macConfigRoot,
  openCommand: () => ({ file: 'open', args: [] }),
  localHostName,
  mdnsCommand: (name, ip, port) => ({
    cmd: 'dns-sd',
    args: ['-P', `OfficeCrew (${name})`, '_https._tcp', 'local', String(port), `${name}.local`, ip],
  }),
  defaultRouteInterface,
  installService: installLaunchd,
  removeService: removeLaunchd,
});

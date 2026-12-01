// Linux：XDG、xdg-open、avahi、systemd 用户服务。
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tr } from '../../shared/i18n';
import { xdgConfigRoot } from './paths';
import { createPosixHost, type HostBody } from './posix';
import { servicePathEnv } from './service';
import type { BackgroundService } from './types';

const UNIT = 'officecrew-remote-mdns.service';

function unitPath(home: string): string {
  return join(home, '.config', 'systemd', 'user', UNIT);
}

export function installSystemd(spec: BackgroundService): string {
  const pathEnv = servicePathEnv();
  const unit = `[Unit]
Description=${tr('OfficeCrew：广播供手机访问的 .local 地址')}
After=network-online.target

[Service]
WorkingDirectory=${spec.root}
Environment=PATH=${pathEnv}
ExecStart=${spec.cmd.map((c) => (/\s/.test(c) ? `"${c}"` : c)).join(' ')}
Restart=always
RestartSec=10

[Install]
WantedBy=default.target
`;
  const file = unitPath(spec.home);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, unit);
  spawnSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore' });
  const r = spawnSync('systemctl', ['--user', 'enable', '--now', UNIT], { encoding: 'utf8' });
  return r.status === 0
    ? tr('officecrew-remote-mdns 服务已启用（退出登录后保持运行：loginctl enable-linger）')
    : tr('无法启用服务：{0}', [String(r.stderr).trim()]);
}

export function removeSystemd(spec: Pick<BackgroundService, 'home' | 'label'>): void {
  const file = unitPath(spec.home);
  if (!existsSync(file)) return;
  spawnSync('systemctl', ['--user', 'disable', '--now', UNIT], { stdio: 'ignore' });
  rmSync(file, { force: true });
}

function defaultRouteInterface(): string | undefined {
  const r = spawnSync('ip', ['route', 'show', 'default'], { encoding: 'utf8' });
  return /\bdev\s+(\S+)/.exec(String(r.stdout))?.[1];
}

export const linuxHost: HostBody = createPosixHost('linux', {
  configRoot: xdgConfigRoot,
  openCommand: () => ({ file: 'xdg-open', args: [] }),
  localHostName: () => undefined,
  mdnsCommand: (name, ip) => ({ cmd: 'avahi-publish', args: ['-a', '-R', `${name}.local`, ip] }),
  defaultRouteInterface,
  installService: installSystemd,
  removeService: removeSystemd,
});

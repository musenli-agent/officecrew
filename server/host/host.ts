// 选一次适配器，业务代码不再自己判断操作系统。
// 三个一等适配器：darwin、win32、linux。其余 Unix 走与以前 else 分支相同的行为
//（xdg-open、XDG、ps、SIGTERM），但没有 mDNS 和开机服务。
import { tr } from '../../shared/i18n';
import { darwinHost } from './darwin';
import { linuxHost } from './linux';
import { hostHome, xdgConfigRoot } from './paths';
import { quitWhenLastWindowCloses } from './policy.cjs';
import { createPosixHost, type HostBody } from './posix';
import { originalShell } from './shell';
import type { Host } from './types';
import { win32Host } from './win32';

function bind(body: HostBody): Host {
  return {
    ...body,
    home: hostHome,
    shell: (env) => originalShell(body.id, env),
    quitWhenLastWindowCloses: quitWhenLastWindowCloses(body.id),
  };
}

const darwin = bind(darwinHost);
const linux = bind(linuxHost);
const win32 = bind(win32Host);
const other = new Map<string, Host>();

function unixFallback(id: string): Host {
  return bind(
    createPosixHost(id, {
      configRoot: xdgConfigRoot,
      openCommand: () => ({ file: 'xdg-open', args: [] }),
      localHostName: () => undefined,
      mdnsCommand: () => undefined,
      defaultRouteInterface: () => undefined,
      installService: () => tr('{0}：无自动服务，请持续运行 npm run remote:mdns 或使用 IP', [id]),
      removeService: () => undefined,
    }),
  );
}

/** 按平台取适配器。缺省是当前进程。 */
export function hostFor(platform: string = process.platform): Host {
  if (platform === 'darwin') return darwin;
  if (platform === 'win32') return win32;
  if (platform === 'linux') return linux;
  let host = other.get(platform);
  if (!host) {
    host = unixFallback(platform);
    other.set(platform, host);
  }
  return host;
}

/** 当前进程的适配器。 */
export function currentHost(): Host {
  return hostFor();
}

export type { BackgroundService, Host, MdnsAnnounce, OpenCommand } from './types';
export type { ProcInfo } from './proc';

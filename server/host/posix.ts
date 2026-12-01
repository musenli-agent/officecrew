// macOS 与 Linux 共用的部分：执行位、ps、SIGTERM、spawn-helper 的执行权限。
// 各系统仍各自决定配置目录、打开方式、mDNS 和开机服务。
import { chmodSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileIsExecutable, findOnPath } from './exec';
import { readProcPs } from './proc';
import type { Host } from './types';

export type HostBody = Omit<Host, 'home' | 'shell' | 'quitWhenLastWindowCloses'>;

/** node-pty 的 spawn-helper 有时没有执行位（1.1.0 的 macOS 预编译就是这样）。补上，缺文件就跳过。 */
export function chmodSpawnHelper(platform: string, ptyDir: string, arch: string): void {
  for (const sub of ['build/Release', 'build/Debug', `prebuilds/${platform}-${arch}`]) {
    const file = join(ptyDir, sub, 'spawn-helper');
    try {
      const mode = statSync(file).mode;
      if (!(mode & 0o100)) chmodSync(file, (mode & 0o777) | 0o111);
    } catch {
      // 不存在（或无法修改）：打开测试会说明终端能否用
    }
  }
}

export function createPosixHost(id: string, parts: Pick<HostBody, 'configRoot' | 'openCommand' | 'localHostName' | 'mdnsCommand' | 'defaultRouteInterface' | 'installService' | 'removeService'>): HostBody {
  const executable = (file: string) => fileIsExecutable(file, true);
  return {
    id,
    configRoot: parts.configRoot,
    isExecutable: executable,
    findExecutable: (name, env) => findOnPath(name, env, { sep: ':', exts: [''], executable }),
    binName: (stem) => stem,
    openCommand: parts.openCommand,
    readProc: readProcPs,
    stopProc: async (pid) => {
      process.kill(pid, 'SIGTERM');
    },
    probePty: true,
    preparePty: (ptyDir, arch) => chmodSpawnHelper(id, ptyDir, arch),
    localHostName: parts.localHostName,
    mdnsCommand: parts.mdnsCommand,
    defaultRouteInterface: parts.defaultRouteInterface,
    installService: parts.installService,
    removeService: parts.removeService,
  };
}

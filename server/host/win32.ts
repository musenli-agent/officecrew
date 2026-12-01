// Windows：%APPDATA%、PATHEXT、cmd start、PowerShell 进程、Git Bash、没有 mDNS 服务。
import { tr } from '../../shared/i18n';
import { fileIsExecutable, findOnPath, winPathExts } from './exec';
import { winConfigRoot } from './paths';
import { readProcWindows } from './proc';
import { chmodSpawnHelper, type HostBody } from './posix';
import { killWithConsoleReset } from './win-kill';

export const win32Host: HostBody = {
  id: 'win32',
  configRoot: winConfigRoot,
  isExecutable: (file) => fileIsExecutable(file, false),
  findExecutable: (name, env) => findOnPath(name, env, { sep: ';', exts: winPathExts(name, env), executable: (file) => fileIsExecutable(file, false) }),
  binName: (stem) => (stem.toLowerCase().endsWith('.exe') ? stem : `${stem}.exe`),
  openCommand: () => ({ file: 'cmd', args: ['/c', 'start', '""'] }),
  readProc: readProcWindows,
  stopProc: (pid, proc, stillSame) => killWithConsoleReset(pid, proc.fileTime ?? '', stillSame),
  probePty: false,
  preparePty: (ptyDir, arch) => chmodSpawnHelper('win32', ptyDir, arch),
  localHostName: () => undefined,
  mdnsCommand: () => undefined,
  defaultRouteInterface: () => undefined,
  installService: () => tr('{0}：无自动服务，请持续运行 npm run remote:mdns 或使用 IP', ['win32']),
  removeService: () => undefined,
};

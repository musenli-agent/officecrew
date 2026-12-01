// 本机操作系统能做的事。调用方只认识这个接口；darwin / win32 / linux 各有一份实现。
import type { ProcInfo } from './proc';

export interface OpenCommand {
  file: string;
  args: string[];
}

export interface MdnsAnnounce {
  cmd: string;
  args: string[];
}

/** 把 <名称>.local 的广播装成开机服务时，适配器需要的材料。 */
export interface BackgroundService {
  home: string;
  root: string;
  cmd: string[];
  logDir: string;
  label: string;
}

/** spawnSync 里 localDnsName 用到的那一部分。 */
export interface RunSync {
  (file: string, args: readonly string[], opts: { encoding: 'utf8' }): { status: number | null; stdout: string | Buffer };
}

export interface Host {
  readonly id: string;
  home(env: NodeJS.ProcessEnv): string;
  /** 应用配置根：Application Support、%APPDATA% 或 XDG。 */
  configRoot(env: NodeJS.ProcessEnv, home: string): string;
  isExecutable(file: string): boolean;
  findExecutable(name: string, env: NodeJS.ProcessEnv): string | undefined;
  /** PATH 上的原生二进制名（Windows 上是 `codex.exe`）。 */
  binName(stem: string): string;
  openCommand(): OpenCommand;
  readProc(pid: number): Promise<ProcInfo | undefined>;
  stopProc(pid: number, proc: ProcInfo, stillSame: () => Promise<boolean>): Promise<void>;
  /** true = Node 的默认 shell；字符串 = 明确的 shell 可执行文件。 */
  shell(env: NodeJS.ProcessEnv): string | true;
  /** macOS 为 false：关掉最后一个窗口后应用继续活着。 */
  readonly quitWhenLastWindowCloses: boolean;
  /** Windows 上 node-pty 没有 spawn-helper，也不做打开测试。 */
  readonly probePty: boolean;
  preparePty(ptyDir: string, arch: string): void;
  /** 系统报告的 `<名字>.local`；没有则 undefined，由调用方用 hostname 兜底。 */
  localHostName(run: RunSync): string | undefined;
  mdnsCommand(name: string, ip: string, port: number): MdnsAnnounce | undefined;
  /** 默认路由所在网卡；没有对应命令时 undefined。 */
  defaultRouteInterface(): string | undefined;
  /** 安装局域网名字的常驻服务。返回一行给用户看的状态。 */
  installService(spec: BackgroundService): string;
  removeService(spec: Pick<BackgroundService, 'home' | 'label'>): void;
}
